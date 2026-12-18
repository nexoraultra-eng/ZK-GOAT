"use strict";

/**
 * ZK FCA engine — user & thread info (original ZK code, Part A)
 *
 * Implements the GoatBot-facing read surface: getUserInfo,
 * getThreadList, getThreadInfo, getEmojiUrl, resolvePhotoUrl.
 * Every method supports callback/promise duality. Non-auth failures
 * degrade to placeholders / minimal shapes instead of crashing the
 * bot; auth and checkpoint failures always surface classified so
 * ZK recovery can act.
 */

const { createHttpClient, buildCommonForm } = require("./http");
const { createGraphql, findFirstValue } = require("./graphql");

let zkErrors = null;
try {
	zkErrors = require("../src/zkErrors");
} catch (_) {
	zkErrors = null;
}

const USER_INFO_URL = "https://www.facebook.com/chat/user_info/";
const THREAD_INFO_DOC_ID = "1849319283407383";
const PHOTO_PAGE_URL = "https://www.facebook.com/photo/?fbid=";

function classify(err) {
	if (zkErrors && typeof zkErrors.classifyError === "function") {
		try {
			return zkErrors.classifyError(err);
		} catch (_) {
			/* fall through */
		}
	}
	return { class: "unknown", message: "Unexpected error", code: null, statusCode: null };
}

function isSessionDead(err) {
	if (!err) return false;
	if (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint") return true;
	const cls = classify(err).class;
	return cls === "auth" || cls === "checkpoint";
}

function classifiedError(message, zkErrorClass, details = {}) {
	const err = new Error(message);
	err.error = message;
	err.zkErrorClass = zkErrorClass || "unknown";
	err.zkSessionDead = err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint";
	err.code = details.code != null ? details.code : null;
	err.statusCode = details.statusCode != null ? details.statusCode : null;
	err.status = err.statusCode;
	return err;
}

/** Attach an optional node-style callback to a promise; returns it. */
function withCallback(promise, callback) {
	if (typeof callback === "function") {
		promise.then((value) => callback(null, value), (err) => callback(err));
	}
	return promise;
}

function mapGender(raw) {
	if (raw == null || raw === "") return "unknown";
	if (typeof raw === "number") {
		if (raw === 1) return "female";
		if (raw === 2) return "male";
		return "unknown";
	}
	const str = String(raw).trim();
	if (/^\d+$/.test(str)) {
		if (str === "1") return "female";
		if (str === "2") return "male";
		return "unknown";
	}
	// preserve a meaningful raw string (e.g. "FEMALE", "female")
	return str;
}

function pictureUrl(value) {
	if (!value) return null;
	if (typeof value === "string") return value;
	if (typeof value === "object") return value.uri || value.url || value.src || null;
	return null;
}

function normalizeType(raw) {
	if (!raw) return "User";
	const str = String(raw);
	return str.charAt(0).toUpperCase() + str.slice(1);
}

function normalizeUser(profile, fallbackId) {
	const p = profile && typeof profile === "object" ? profile : {};
	const id = String(p.id || p.fbid || p.user_id || p.uid || fallbackId || "");
	const firstName = p.firstName || p.first_name || p.first_name_text || null;
	const lastName = p.lastName || p.last_name || null;
	const name = p.name || p.full_name || p.fullName
		|| [firstName, lastName].filter(Boolean).join(" ")
		|| "Facebook User";
	const profilePicture = pictureUrl(
		p.profilePicture || p.profile_picture || p.profile_picture_url
		|| p.picture || p.thumbSrc || p.thumb_src || p.avatar || p.image
	);
	const thumbSrc = pictureUrl(p.thumbSrc || p.thumb_src) || profilePicture;
	const vanity = p.vanity || p.username || p.user_name || null;
	return {
		id,
		name,
		firstName: firstName || String(name).split(" ")[0] || name,
		gender: mapGender(p.gender != null ? p.gender : (p.gender_code != null ? p.gender_code : p.sex)),
		vanity,
		username: vanity,
		profilePicture,
		thumbSrc,
		type: normalizeType(p.type || p.__typename || p.profile_type),
		isFriend: Boolean(p.isFriend || p.is_friend || p.friend_status === "FRIENDS" || p.friendStatus === "FRIENDS"),
		isBirthday: Boolean(p.isBirthday || p.is_birthday || p.isBirthdayToday || p.is_birthday_today)
	};
}

function placeholderUser(id) {
	return {
		id: String(id),
		name: "Facebook User",
		firstName: "Facebook",
		gender: "unknown",
		vanity: null,
		username: null,
		profilePicture: null,
		thumbSrc: null,
		type: "User",
		isFriend: false,
		isBirthday: false
	};
}

function toMillis(value) {
	if (value == null || value === "") return 0;
	const n = Number(value);
	if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
	const parsed = Date.parse(String(value));
	return Number.isNaN(parsed) ? 0 : parsed;
}

function unwrapNode(item) {
	if (!item || typeof item !== "object") return item;
	if (item.node && typeof item.node === "object") return item.node;
	if (item.messaging_actor && typeof item.messaging_actor === "object") return item.messaging_actor;
	if (item.participant && typeof item.participant === "object") return item.participant;
	if (item.actor && typeof item.actor === "object") return item.actor;
	if (item.user && typeof item.user === "object") return item.user;
	return item;
}

function edgesToArray(container) {
	if (!container) return [];
	if (Array.isArray(container)) return container.map(unwrapNode);
	if (Array.isArray(container.edges)) return container.edges.map(unwrapNode);
	if (Array.isArray(container.nodes)) return container.nodes.map(unwrapNode);
	if (Array.isArray(container.data)) return container.data.map(unwrapNode);
	return [];
}

function extractParticipants(thread) {
	let raw = [];
	raw = raw.concat(edgesToArray(thread.all_participants));
	raw = raw.concat(edgesToArray(thread.participants));
	raw = raw.concat(edgesToArray(thread.participant_list));
	const seen = new Set();
	const participants = [];
	for (const item of raw) {
		const p = unwrapNode(item);
		if (!p || typeof p !== "object") continue;
		const id = p.id || p.fbid || p.user_id || p.uid;
		if (id == null || id === "") continue;
		const idStr = String(id);
		if (seen.has(idStr)) continue;
		seen.add(idStr);
		participants.push({
			id: idStr,
			name: p.name || p.full_name || p.short_name || "Facebook User",
			gender: mapGender(p.gender != null ? p.gender : p.gender_code),
			type: normalizeType(p.type || p.__typename),
			nickname: p.nickname || p.custom_nickname || null,
			profilePicture: pictureUrl(p.profile_picture || p.profilePicture || p.picture || p.thumb_src || p.thumbSrc)
		});
	}
	if (!participants.length && Array.isArray(thread.participant_ids)) {
		for (const id of thread.participant_ids) {
			const idStr = String(id);
			if (seen.has(idStr)) continue;
			seen.add(idStr);
			participants.push({ id: idStr, name: "Facebook User", gender: "unknown", type: "User", nickname: null, profilePicture: null });
		}
	}
	return participants;
}

function extractAdminIDs(thread) {
	const ids = new Set();
	const collect = (value) => {
		if (value == null) return;
		if (Array.isArray(value)) return value.forEach(collect);
		if (typeof value === "object") {
			const node = unwrapNode(value);
			const id = node.id || node.fbid || node.user_id;
			if (id != null) ids.add(String(id));
			if (Array.isArray(value.edges)) value.edges.forEach(collect);
			return;
		}
		ids.add(String(value));
	};
	collect(thread.admin_ids);
	collect(thread.adminIds);
	collect(thread.admins);
	collect(thread.thread_admins);
	if (thread.customization) {
		collect(thread.customization.admin_ids);
		collect(thread.customization.admins);
	}
	return [...ids].map((id) => ({ id }));
}

function extractNicknames(thread, participants) {
	const nicknames = {};
	if (thread.nicknames && typeof thread.nicknames === "object" && !Array.isArray(thread.nicknames)) {
		for (const [k, v] of Object.entries(thread.nicknames)) {
			if (v) nicknames[String(k)] = String(v);
		}
	}
	for (const p of participants) {
		if (p.nickname) nicknames[p.id] = String(p.nickname);
	}
	const customization = thread.customization_info || thread.customization || {};
	const customizations = edgesToArray(
		customization.participant_customizations || customization.participantCustomizations
		|| thread.participant_customizations || thread.participantCustomizations
	);
	for (const item of customizations) {
		const node = unwrapNode(item) || {};
		const id = node.participant_id || node.participantId || node.id
			|| (node.participant && (node.participant.id || node.participant.fbid));
		const nickname = node.nickname || node.custom_nickname || node.name;
		if (id != null && nickname) nicknames[String(id)] = String(nickname);
	}
	return nicknames;
}

function folderOf(thread, fallbackTags) {
	const candidates = [
		thread.folder, thread.folder_name, thread.folderName,
		thread.thread_folder, thread.tag
	];
	for (const c of candidates) {
		if (typeof c === "string" && c) return c.toUpperCase();
	}
	if (Array.isArray(thread.tags)) {
		for (const tag of thread.tags) {
			const t = String(typeof tag === "object" ? (tag.name || tag.tag || "") : tag).toUpperCase();
			if (["INBOX", "PENDING", "OTHER", "SPAM", "ARCHIVED"].includes(t)) return t;
		}
	}
	if (Array.isArray(fallbackTags) && fallbackTags.length) {
		const t = String(fallbackTags[0]).toUpperCase();
		if (t) return t;
	}
	return "INBOX";
}

function threadIdOf(thread) {
	const key = thread.thread_key || {};
	const id = key.thread_fbid || key.other_user_id || thread.thread_fbid
		|| thread.other_user_id || thread.thread_id || thread.id || thread.threadID;
	return id == null ? null : String(id);
}

function isThreadObject(node) {
	if (!node || typeof node !== "object" || Array.isArray(node)) return false;
	if (node.thread_key || node.thread_fbid || node.thread_type != null) return true;
	if (typeof node.__typename === "string" && /thread/i.test(node.__typename)) return true;
	if (node.id != null && (node.all_participants || node.participants)
		&& (node.name !== undefined || node.customization || node.unread_count !== undefined
			|| node.message_count !== undefined || node.last_message || node.folder || node.updated_time)) return true;
	return false;
}

function collectThreadNodes(root) {
	const found = [];
	const seenObjects = new WeakSet();
	const seenIds = new Set();
	(function walk(node, depth) {
		if (node == null || typeof node !== "object" || depth > 12) return;
		if (seenObjects.has(node)) return;
		seenObjects.add(node);
		if (isThreadObject(node)) {
			const id = threadIdOf(node);
			if (id && !seenIds.has(id)) {
				seenIds.add(id);
				found.push(node);
			}
		}
		const children = Array.isArray(node) ? node : Object.values(node);
		for (const child of children) walk(child, depth + 1);
	})(root, 0);
	return found;
}

function normalizeThread(thread, session, fallbackTags) {
	const selfID = session && typeof session.getCurrentUserID === "function"
		? session.getCurrentUserID()
		: (session && session.userID) || "";
	const threadID = threadIdOf(thread) || "";
	const participantsRaw = extractParticipants(thread);
	const participantIDs = participantsRaw.map((p) => p.id);
	const participants = participantsRaw.map((p) => ({ id: p.id, name: p.name }));
	const userInfo = participantsRaw.map((p) => ({
		id: p.id, name: p.name, gender: p.gender, type: p.type
	}));
	const key = thread.thread_key || {};
	const typeRaw = thread.thread_type;
	const isGroup = (typeof typeRaw === "string" && /group/i.test(typeRaw))
		|| typeRaw === 2
		|| Boolean(key.thread_fbid)
		|| participantIDs.length > 2;
	const others = participantsRaw.filter((p) => p.id !== String(selfID));
	const customName = (thread.customization_info && (thread.customization_info.custom_name || thread.customization_info.name))
		|| (thread.customization && (thread.customization.custom_name || thread.customization.name));
	let name = thread.name || thread.thread_name || thread.title || customName || "";
	if (!name) {
		name = isGroup
			? others.map((p) => p.name).join(", ")
			: (others[0] ? others[0].name : (participantsRaw[0] ? participantsRaw[0].name : ""));
	}
	const customization = {
		...(thread.customization || {}),
		...(thread.customization_info || {}),
		...(thread.thread_customization || {})
	};
	const theme = customization.theme || thread.theme || {};
	const color = customization.color || customization.outgoing_bubble_color
		|| customization.bubble_color || theme.color || theme.id || thread.color || null;
	const emoji = customization.emoji || customization.thread_icon || thread.emoji || thread.thread_icon || null;
	const imageSrc = pictureUrl(
		thread.image_src || thread.imageSrc || thread.image || thread.group_image
		|| customization.image || customization.group_image || thread.thread_image
	);
	const timestamp = toMillis(
		thread.updated_time_precise || thread.updated_time || thread.timestamp
		|| (thread.last_message && (thread.last_message.timestamp_precise || thread.last_message.timestamp))
		|| thread.last_message_timestamp || thread.lastMessageTimestamp
	);
	const approvalQueueRaw = edgesToArray(thread.approval_queue || thread.approvalQueue || customization.approval_queue);
	return {
		threadID,
		threadName: name,
		name,
		isGroup,
		threadType: isGroup ? 2 : 1,
		folder: folderOf(thread, fallbackTags),
		participantIDs,
		participants,
		userInfo,
		adminIDs: extractAdminIDs(thread),
		nicknames: extractNicknames(thread, participantsRaw),
		emoji,
		color,
		threadTheme: { id: theme.id || theme.theme_id || color || null },
		imageSrc,
		unreadCount: Number(thread.unread_count != null ? thread.unread_count : (thread.unreadCount || 0)) || 0,
		messageCount: Number(thread.message_count != null ? thread.message_count : (thread.messages_count != null ? thread.messages_count : (thread.messageCount || 0))) || 0,
		timestamp,
		lastMessageTimestamp: timestamp,
		approvalMode: Boolean(thread.approval_mode || customization.approval_mode || thread.approvalMode),
		approvalQueue: approvalQueueRaw.map((item) => {
			const node = unwrapNode(item);
			return node && node.id != null ? { id: String(node.id) } : node;
		}).filter(Boolean),
		snippet: thread.snippet || (thread.last_message && thread.last_message.snippet) || null
	};
}

function minimalThread(threadID) {
	return {
		threadID: String(threadID),
		threadName: "",
		name: "",
		participantIDs: [],
		userInfo: [],
		participants: [],
		adminIDs: [],
		nicknames: {},
		emoji: null,
		color: null,
		threadTheme: { id: null },
		imageSrc: null,
		approvalMode: false,
		approvalQueue: [],
		isGroup: false,
		threadType: 1,
		folder: "INBOX",
		unreadCount: 0,
		messageCount: 0,
		timestamp: 0,
		lastMessageTimestamp: 0
	};
}

function normalizeTags(tags) {
	if (typeof tags === "string") tags = [tags];
	if (!Array.isArray(tags) || !tags.length) return ["INBOX"];
	const out = tags
		.map((t) => String(t || "").trim().toUpperCase())
		.map((t) => (t === "" ? "INBOX" : t));
	return [...new Set(out)];
}

function createInfo(session, http, graphql, deps = {}) {
	const client = http || (session && session.http) || createHttpClient(session, deps);
	const gql = graphql || createGraphql(session, client, deps);

	async function fetchUserInfoPrimary(ids) {
		const fields = buildCommonForm(session, {});
		ids.forEach((id, i) => {
			fields[`ids[${i}]`] = String(id);
		});
		const res = await client.postForm(deps.userInfoUrl || USER_INFO_URL, fields);
		if (res.status >= 400) {
			const cls = res.status === 401 ? "auth" : res.status >= 500 ? "network" : "unknown";
			throw classifiedError(`User info request failed (HTTP ${res.status})`, cls, { statusCode: res.status });
		}
		const parsed = res.json();
		const payload = (parsed && parsed.payload) || parsed || {};
		const profiles = payload.profiles || parsed.profiles || payload;
		const byId = new Map();
		if (Array.isArray(profiles)) {
			for (const p of profiles) {
				const node = unwrapNode(p);
				if (node && (node.id || node.fbid)) byId.set(String(node.id || node.fbid), node);
			}
		} else if (profiles && typeof profiles === "object") {
			for (const [k, v] of Object.entries(profiles)) {
				if (v && typeof v === "object") byId.set(String((v.id || v.fbid || k)), v);
			}
		}
		return byId;
	}

	async function fetchUserInfoGraphql(ids) {
		const query = "query ZKUserInfoQuery($ids: [ID!]!) { nodes(ids: $ids) { id name "
			+ "... on User { first_name gender username profile_picture { uri } } "
			+ "... on Page { username profile_picture { uri } } } }";
		const parsed = await gql.postGraphql({
			docId: null,
			query,
			friendlyName: "ZKUserInfoQuery",
			variables: { ids: ids.map(String) }
		});
		const byId = new Map();
		const wanted = new Set(ids.map(String));
		const seen = new WeakSet();
		(function walk(node, depth) {
			if (node == null || typeof node !== "object" || depth > 10) return;
			if (seen.has(node)) return;
			seen.add(node);
			if (!Array.isArray(node) && node.id != null && wanted.has(String(node.id)) && (node.name || node.first_name)) {
				byId.set(String(node.id), node);
			}
			const children = Array.isArray(node) ? node : Object.values(node);
			for (const child of children) walk(child, depth + 1);
		})(parsed, 0);
		return byId;
	}

	function getUserInfo(ids, callback) {
		const promise = (async () => {
			const idList = (Array.isArray(ids) ? ids : [ids])
				.filter((id) => id != null && String(id) !== "")
				.map(String);
			if (!idList.length) throw classifiedError("getUserInfo requires at least one id", "validation");
			let byId = new Map();
			try {
				byId = await fetchUserInfoPrimary(idList);
			} catch (err) {
				if (isSessionDead(err)) throw err;
				byId = new Map(); // fall through to GraphQL, then placeholders
			}
			const missing = idList.filter((id) => !byId.has(id));
			if (missing.length) {
				try {
					const gqlById = await fetchUserInfoGraphql(missing);
					for (const [k, v] of gqlById.entries()) byId.set(k, v);
				} catch (err) {
					if (isSessionDead(err)) throw err;
					// placeholders below keep the bot alive on transient failures
				}
			}
			const out = {};
			for (const id of idList) {
				out[id] = byId.has(id) ? normalizeUser(byId.get(id), id) : placeholderUser(id);
			}
			return out;
		})();
		return withCallback(promise, callback);
	}

	function getThreadList(limit, timestamp, tags, callback) {
		if (typeof timestamp === "function") {
			callback = timestamp;
			timestamp = null;
		}
		if (typeof tags === "function") {
			callback = tags;
			tags = undefined;
		}
		const promise = (async () => {
			const cappedLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
			const normalizedTags = normalizeTags(tags);
			const before = timestamp ? timestamp : null;
			const { raw } = await gql.getSeqIDWithRaw({
				limit: cappedLimit,
				tags: normalizedTags,
				before
			});
			const nodes = collectThreadNodes(raw);
			const threads = nodes.map((node) => normalizeThread(node, session, normalizedTags));
			threads.sort((a, b) => b.timestamp - a.timestamp);
			return threads;
		})();
		return withCallback(promise, callback);
	}

	function getThreadInfo(threadID, callback) {
		const promise = (async () => {
			if (threadID == null || String(threadID) === "") {
				throw classifiedError("getThreadInfo requires a threadID", "validation");
			}
			const id = String(threadID);
			try {
				const parsed = await gql.postGraphql({
					docId: THREAD_INFO_DOC_ID,
					friendlyName: "ZKThreadInfoQuery",
					variables: {
						thread_id: id,
						message_limit: 0,
						load_messages: false,
						load_read_receipts: false,
						before: null
					}
				});
				const nodes = collectThreadNodes(parsed);
				const match = nodes.find((n) => threadIdOf(n) === id);
				if (match) return normalizeThread(match, session, null);
				// accept an id-less thread node (some payloads omit
				// thread_key) but never a different thread's data
				const idless = nodes.find((n) => !threadIdOf(n));
				if (idless) {
					const normalized = normalizeThread(idless, session, null);
					normalized.threadID = id;
					return normalized;
				}
			} catch (err) {
				if (isSessionDead(err)) throw err;
				// fall through to the thread-list lookup
			}
			try {
				const list = await getThreadList(100, null, ["INBOX", "PENDING", "OTHER"]);
				const found = list.find((t) => t.threadID === id);
				if (found) return found;
			} catch (err) {
				if (isSessionDead(err)) throw err;
			}
			return minimalThread(id);
		})();
		return withCallback(promise, callback);
	}

	/**
	 * Emoji image URL. ZK fallback: Facebook's emoji CDN paths are
	 * versioned and not derivable from the glyph, so the ZK engine
	 * serves the equivalent Twemoji asset (same codepoints) instead
	 * of guessing a facebook.com URL that would 404.
	 */
	function getEmojiUrl(emoji, callback) {
		let url = "";
		if (emoji) {
			const codepoints = [...String(emoji)]
				.map((ch) => ch.codePointAt(0).toString(16))
				.filter((cp) => cp !== "fe0f");
			if (codepoints.length) {
				url = `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${codepoints.join("-")}.png`;
			}
		}
		if (typeof callback === "function") callback(null, url);
		return url;
	}

	function resolvePhotoUrl(photo, callback) {
		const promise = (async () => {
			if (photo && typeof photo === "object") {
				const direct = pictureUrl(photo);
				if (direct) return direct;
				if (photo.id != null) photo = photo.id;
			}
			const raw = String(photo == null ? "" : photo).trim();
			if (!raw) throw classifiedError("resolvePhotoUrl requires a photo id or url", "validation");
			if (/^https?:\/\//i.test(raw) && !/[?&]fbid=/.test(raw) && !/\/photo\//.test(raw)) return raw;
			let id = raw;
			const fbidMatch = /[?&]fbid=(\d+)/.exec(raw) || /\/photos\/[^/]+\/(\d+)/.exec(raw);
			if (fbidMatch) id = fbidMatch[1];
			try {
				const res = await client.get(`${PHOTO_PAGE_URL}${encodeURIComponent(id)}`);
				if (res.status < 400) {
					const og = /property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(res.text)
						|| /content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(res.text);
					if (og && og[1]) return og[1].replace(/&amp;/gi, "&");
				}
			} catch (_) {
				// graceful fallback below
			}
			return `https://graph.facebook.com/${encodeURIComponent(id)}/picture?type=large`;
		})();
		return withCallback(promise, callback);
	}

	return {
		getUserInfo,
		getThreadList,
		getThreadInfo,
		getEmojiUrl,
		resolvePhotoUrl
	};
}

module.exports = {
	createInfo,
	withCallback,
	mapGender,
	normalizeUser,
	normalizeThread,
	collectThreadNodes,
	minimalThread,
	placeholderUser,
	USER_INFO_URL,
	THREAD_INFO_DOC_ID
};
