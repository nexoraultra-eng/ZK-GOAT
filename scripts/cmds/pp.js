"use strict";

// _pp — by Zihad (2026-12-25), pasted file system:
// usersData.getAvatarUrl stream, caption name + uid.
// Mention/tag, reply, profile link, numeric uid, or plain
// (your own) -> profile picture. Original token-free system:
// real CDN pic from FCA ZK getUserInfo first (HD upgraded),
// public graph picture (512/720/large) only as fallback, and
// Facebook's grey silhouette placeholder is always rejected.
// Reactions: ⏳ working, ✅ sent, ❌ failed. No watermark.

const { fireReaction } = require("./assets/zkFca.js");
const { hdUrl, hdVariants, firstRealImage, isPlaceholderUrl } = require("./assets/zkPic.js");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_PICS = 5;
const CACHE_TTL_MS = 10 * 60 * 1000;
const TOTAL_TIMEOUT_MS = 90000;
const INFO_TIMEOUT_MS = 4000;
const REPLY_TIMEOUT_MS = 45000; // pacing (>=3s/thread) + upload + delivery verify + mercury retry can exceed 6s; a short cap faked failure (2026-12-25 live sent=0 at best 240x240)

function withTimeout(promise, ms, fallback = null) {
	let timer;
	return Promise.race([
		Promise.resolve(promise).catch(() => fallback),
		new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })
	]).finally(() => clearTimeout(timer));
}

const picCache = new Map(); // uid -> { urls, name, expiresAt }

function graphPictureUrls(id) {
	const key = encodeURIComponent(id);
	return [
		`https://graph.facebook.com/${key}/picture?width=1080&height=1080`,
		`https://graph.facebook.com/${key}/picture?width=720&height=720`,
		`https://graph.facebook.com/${key}/picture?width=512&height=512`,
		`https://graph.facebook.com/${key}/picture?type=large`
	];
}

// Parse a Facebook profile link (original parser):
//   facebook.com/profile.php?id=100012345  -> { uid }
//   facebook.com/people/Name/100012345     -> { uid }
//   facebook.com/some.username             -> { username }
//   m./www./fb.com hosts accepted; anything else -> null.
function parseProfileLink(text) {
	let url;
	try { url = new URL(String(text || "").trim()); } catch (e) { return null; }
	const host = url.hostname.toLowerCase().replace(/^www\./, "");
	if (!["facebook.com", "m.facebook.com", "fb.com", "mbasic.facebook.com"].includes(host))
		return null;
	const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
	if (parts[0] === "profile.php") {
		const id = url.searchParams.get("id") || "";
		return /^\d{5,}$/.test(id) ? { uid: id } : null;
	}
	if (parts[0] === "people" && parts.length >= 3 && /^\d{5,}$/.test(parts[2]))
		return { uid: parts[2] };
	if (parts.length === 1 && /^\d{5,}$/.test(parts[0]))
		return { uid: parts[0] };
	const reserved = ["groups", "pages", "watch", "marketplace", "events", "photo", "photos", "videos", "reel", "share", "story.php", "login", "help", "settings"];
	if (parts.length === 1 && /^[A-Za-z0-9.]{3,}$/.test(parts[0]) && !reserved.includes(parts[0].toLowerCase()))
		return { username: parts[0] };
	return null;
}

async function userInfo(api, id) {
	if (!api || typeof api.getUserInfo !== "function") return null;
	const result = api.getUserInfo([id]);
	if (result && typeof result.then === "function")
		return withTimeout(result, INFO_TIMEOUT_MS);
	return withTimeout(new Promise((resolve) => {
		try {
			api.getUserInfo([id], (err, info) => resolve(err ? null : info));
		} catch (e) { resolve(null); }
	}), INFO_TIMEOUT_MS);
}

// Username -> uid via getUserInfo when the engine can resolve
// it; otherwise keep the username as the picture key (graph
// picture accepts usernames, placeholder still rejected).
async function resolveUsername(api, username) {
	try {
		const info = await userInfo(api, username);
		const user = info && (info[username] || Object.values(info)[0]);
		if (user && user.id && /^\d{5,}$/.test(String(user.id)))
			return String(user.id);
		if (user && (user.profilePicture || user.thumbSrc))
			return username;
	} catch (e) { /* graph-by-username fallback */ }
	return username;
}

// ---- target resolution: reply / mention / link / uid / plain ----
// Live 2026-12-25: _pp @mention gave targets=none (event.mentions
// empty on that path, args carried "@Name...") and reply resolved
// but no clear candidate. So read EVERY mention shape the fork/FCA
// can emit, and when only "@Name" text survives, match it against
// thread participants (name/nickname) before giving up.

function parseMaybeJson(value) {
	if (typeof value !== "string" || !value.trim()) return value;
	try { return JSON.parse(value); } catch (e) { return value; }
}

function mentionIdOf(item) {
	if (item == null) return "";
	if (typeof item === "string" || typeof item === "number") return String(item);
	if (typeof item !== "object") return "";
	const v = item.id || item.uid || item.userId || item.userID || item.fbid || item.i
		|| (item.entity && item.entity.id) || (item.user && item.user.id)
		|| (item.profile && item.profile.id) || (item.participant && item.participant.id);
	return v == null ? "" : String(v);
}

function idsFromMentionSource(src) {
	src = parseMaybeJson(src);
	if (!src) return [];
	if (Array.isArray(src)) return src.map(mentionIdOf).filter((id) => /^\d{5,}$/.test(id));
	if (typeof src === "object")
		return Object.keys(src).filter((id) => /^\d{5,}$/.test(String(id))).map(String);
	if (typeof src === "number") src = String(src);
	if (typeof src === "string")
		return src.split(/[,\s]+/).filter((id) => /^\d{5,}$/.test(id));
	return [];
}

function mentionIdsFromEvent(event) {
	const data = parseMaybeJson(event.data);
	const sources = [
		event.mentions, event.mentionsData, event.mentionData, event.mention_data,
		event.prng, data && typeof data === "object" ? data.prng : null,
		event.ranges, event.message && event.message.ranges,
		event.mention_ids, event.mentionIds,
		event.messageMetadata && event.messageMetadata.mentions
	];
	for (const src of sources) {
		const ids = idsFromMentionSource(src);
		if (ids.length) return [...new Set(ids)];
	}
	return [];
}

function senderIdOf(obj) {
	if (!obj || typeof obj !== "object") return "";
	const v = obj.senderID || obj.senderId || obj.sender_id || obj.sender_fbid
		|| obj.actorFbId || obj.actor_fbid || obj.authorID || obj.authorId
		|| (obj.from && obj.from.id) || (obj.sender && obj.sender.id)
		|| (obj.message_sender && obj.message_sender.id)
		|| (obj.author && typeof obj.author === "object" ? obj.author.id : obj.author)
		|| (obj.messageMetadata && (obj.messageMetadata.actorFbId || obj.messageMetadata.actor_fbid));
	return v == null ? "" : String(v);
}

function replyIdOfEvent(event) {
	const reply = event.messageReply || event.replyToMessage || event.repliedToMessage || null;
	const raw = (reply && (reply.messageID || reply.messageId || reply.message_id || reply.id || reply.mid))
		|| event.replyToMessageId || event.replyToMessageID || event.repliedToMessageId
		|| event.replySourceId || event.quotedMessageId || "";
	return raw && typeof raw === "object" ? String(raw.id || raw.messageId || "") : String(raw || "");
}

function normalizeName(text) {
	return String(text || "").toLowerCase().replace(/^@+/, "").replace(/\s+/g, " ").trim();
}

// "@Zobaer Hossain Zihad" in body/args -> participant id by
// exact name/nickname, else unique prefix match. Never guesses
// between two people.
async function mentionByName(api, event, args, deps = {}) {
	const bodyText = String(event.body || "");
	const argText = (args || []).join(" ");
	const at = bodyText.includes("@") ? bodyText.slice(bodyText.indexOf("@") + 1)
		: argText.includes("@") ? argText.slice(argText.indexOf("@") + 1) : "";
	const wanted = normalizeName(at);
	if (!wanted) return [];
	let participants = deps.participants || null;
	let nicknames = {};
	if (!participants && api && typeof api.getThreadInfo === "function" && event.threadID) {
		try {
			const thread = await withTimeout(api.getThreadInfo(event.threadID), INFO_TIMEOUT_MS);
			if (thread) {
				participants = thread.participants || thread.userInfo || [];
				nicknames = thread.nicknames || {};
				if ((!participants || !participants.length) && Array.isArray(thread.participantIDs))
					participants = thread.participantIDs.map((id) => ({ id: String(id), name: "" }));
			}
		} catch (e) { /* participantIDs fallback below */ }
	}
	if ((!participants || !participants.length) && Array.isArray(event.participantIDs))
		participants = event.participantIDs.map((id) => ({ id: String(id), name: "" }));
	if (!participants || !participants.length) return [];
	// Fill missing names from getUserInfo in one call.
	const unnamed = participants.filter((x) => x && x.id && !x.name).map((x) => String(x.id));
	if (unnamed.length && api && typeof api.getUserInfo === "function") {
		try {
			const info = await userInfo(api, unnamed[0]); // shape probe / cache warm
			const bulk = unnamed.length > 1 && typeof api.getUserInfo === "function"
				? await withTimeout(Promise.resolve(api.getUserInfo(unnamed)).catch(() => null), INFO_TIMEOUT_MS)
				: info;
			for (const part of participants) {
				const u = bulk && (bulk[String(part.id)] || bulk[part.id]);
				if (u && u.name) part.name = u.name;
			}
		} catch (e) { /* names stay empty */ }
	}
	const rows = participants.filter((x) => x && x.id).map((x) => ({
		id: String(x.id),
		names: [x.name, x.nickname, nicknames[String(x.id)]].filter(Boolean).map(normalizeName)
	}));
	const exact = rows.filter((r) => r.names.includes(wanted));
	if (exact.length === 1) return [exact[0].id];
	const prefix = rows.filter((r) => r.names.some((n) => n && (wanted.startsWith(n) || n.startsWith(wanted))));
	if (prefix.length === 1) return [prefix[0].id];
	return [];
}

async function resolveTargetsDetailed({ api, event, args }, deps = {}) {
	const reply = event.messageReply || event.replyToMessage || event.repliedToMessage || null;
	const replyId = replyIdOfEvent(event);
	if (reply || replyId || event.type === "message_reply") {
		let senderID = senderIdOf(reply);
		if (!senderID && replyId && api && typeof api.getMessage === "function") {
			try {
				const found = await withTimeout(api.getMessage(event.threadID, replyId), INFO_TIMEOUT_MS);
				senderID = senderIdOf(found) || senderIdOf(found && found.message);
			} catch (e) { /* no target below */ }
		}
		if (senderID) return { ids: [senderID], source: reply && senderIdOf(reply) ? "reply" : "reply-getMessage" };
		// Reply relation present but sender unread: fall through to
		// mention/plain instead of dead-ending (screenshot ❌).
		console.log("[ZK Pfp] stage=targets reply-sender=none fallback=mention");
	}
	const mentionIds = mentionIdsFromEvent(event);
	if (mentionIds.length)
		return { ids: mentionIds.slice(0, MAX_PICS), source: "mention" };
	const byName = await mentionByName(api, event, args, deps);
	if (byName.length)
		return { ids: byName.slice(0, MAX_PICS), source: "mention-name" };
	const arg = String((args && args[0]) || "").trim();
	if (/^\d{5,}$/.test(arg)) return { ids: [arg], source: "uid" };
	if (/(facebook|fb)\.com/i.test(arg)) {
		const findUid = deps.findUid || (global.utils && global.utils.findUid);
		if (typeof findUid === "function") {
			try { const id = await withTimeout(findUid(arg), INFO_TIMEOUT_MS); if (id) return { ids: [String(id)], source: "link" }; } catch (e) {}
		}
		const parsed = parseProfileLink(/^https?:\/\//i.test(arg) ? arg : `https://${arg}`);
		if (!parsed) return { ids: [], source: "link-none" };
		if (parsed.uid) return { ids: [parsed.uid], source: "link" };
		return { ids: [await resolveUsername(api, parsed.username)], source: "link" };
	}
	if (arg) return { ids: [], source: "invalid" }; // invalid input -> ❌ only
	return event.senderID ? { ids: [String(event.senderID)], source: "plain" } : { ids: [], source: "none" };
}

async function resolveTargets(ctx, deps = {}) {
	return (await resolveTargetsDetailed(ctx, deps)).ids;
}

// Authenticated sized profile_picture via the same doc_id
// usersData.getAvatarUrl uses — but through FCA ZK GraphQL
// (cookie + fb_dtsg). The usersData call is unauthenticated, so
// it falls back to a silhouette host we reject: that is why the
// reply uid had no clear candidate. 1080 + 720 compete; the
// largest real download wins, >=200px accepted.
const AVATAR_DOC_ID = "5341536295888250";
function profilePictureUri(parsed) {
	let uri = "";
	(function walk(node, depth) {
		if (uri || node == null || typeof node !== "object" || depth > 8) return;
		if (node.profile_picture && typeof node.profile_picture === "object" && node.profile_picture.uri) {
			uri = String(node.profile_picture.uri); return;
		}
		for (const v of Object.values(node)) walk(v, depth + 1);
	})(parsed, 0);
	return uri;
}

async function avatarGraphqlUrls(api, uid, deps = {}) {
	const post = deps.postGraphql || (api && api.zkPostGraphql);
	if (typeof post !== "function" || !/^\d+$/.test(String(uid))) return [];
	const sizes = deps.avatarSizes || [1080, 720];
	const got = await Promise.all(sizes.map(async (size) => {
		try {
			const parsed = await withTimeout(post({
				docId: AVATAR_DOC_ID,
				friendlyName: "ZKProfilePictureQuery",
				variables: { height: size, scale: 1, userID: String(uid), width: size }
			}), INFO_TIMEOUT_MS);
			const uri = parsed ? profilePictureUri(parsed) : "";
			return uri && !isPlaceholderUrl(uri) ? { url: uri, source: `gql${size}` } : null;
		} catch (e) { return null; }
	}));
	return got.filter(Boolean);
}

async function pictureFor(api, uid, usersData, force = false, deps = {}) {
	const hit = picCache.get(uid);
	if (!force && hit && hit.expiresAt > Date.now()) { console.log(`[ZK Pfp] cache=hit uid=${uid}`); return hit; }
	let name = null;
	const entries = []; // {url, source}
	const add = (url, source) => {
		if (url && typeof url === "string" && !isPlaceholderUrl(url) && !/i\.ibb\.co/i.test(url))
			entries.push({ url, source });
	};
	// Clear first: authenticated GraphQL 1080/720.
	for (const e of await avatarGraphqlUrls(api, uid, deps)) add(e.url, e.source);
	// Pasted system: usersData.getAvatarUrl(uid) (500).
	if (usersData && typeof usersData.getAvatarUrl === "function" && /^\d+$/.test(String(uid))) {
		try {
			const avatar = await withTimeout(usersData.getAvatarUrl(uid), INFO_TIMEOUT_MS);
			if (avatar && typeof avatar === "string") {
				add(avatar, "avatarUrl");
				for (const v of hdVariants(avatar, [1080, 720])) add(v, "avatarUrl-hd");
			}
		} catch (e) {}
		try { if (typeof usersData.getName === "function") name = await withTimeout(usersData.getName(uid), INFO_TIMEOUT_MS); } catch (e) {}
	}
	try {
		const info = await userInfo(api, uid);
		const user = info && (info[uid] || info[String(uid)] || Object.values(info)[0]);
		if (user) {
			const rawFields = [user.profilePicture, user.thumbSrc,
				user.profile_pic_url, user.profilePictureUrl, user.profile_picture_url,
				user.avatar, user.avatar_url, user.photo, user.picture, user.image];
			for (let raw of rawFields) {
				if (raw && typeof raw === "object") raw = raw.uri || raw.url || raw.src || (raw.data && raw.data.url);
				if (!raw || typeof raw !== "string") continue;
				add(raw, "userInfo");
				for (const v of hdVariants(raw, [1080, 720])) add(v, "userInfo-hd");
			}
			if (!name && user.name && user.name !== "Facebook User") name = user.name;
		}
	} catch (e) { /* graph fallback below */ }
	if (deps.participantPic) add(deps.participantPic, "participant");
	for (const u of graphPictureUrls(uid)) add(u, "graph");
	const seen = new Set();
	const urls = [], sources = [];
	for (const e of entries) {
		if (seen.has(e.url)) continue;
		seen.add(e.url); urls.push(e.url); sources.push(e.source);
	}
	const entry = { urls, sources, name, expiresAt: Date.now() + CACHE_TTL_MS };
	const hosts = [...new Set(urls.map((u) => { try { return new URL(u).hostname; } catch (e) { return "?"; } }))];
	const bySource = {};
	for (const src of sources) bySource[src] = (bySource[src] || 0) + 1;
	console.log(`[ZK Pfp] candidates uid=${uid} count=${urls.length} sources=${Object.entries(bySource).map(([k, v]) => `${k}:${v}`).join(",")} hosts=${hosts.join(",")} name=${name ? "yes" : "no"}`);
	picCache.set(uid, entry);
	return entry;
}

function cookieHeaderFromApi(api) {
	try {
		const state = api && typeof api.getAppState === "function" ? api.getAppState() : null;
		if (!Array.isArray(state)) return "";
		return state.filter((c) => c && c.key && c.value != null)
			.map((c) => `${c.key}=${c.value}`).join("; ");
	} catch (e) { return ""; }
}

async function run({ api, message, event, args, usersData }, deps = {}) {
	const cookieHeader = deps.cookieHeader || cookieHeaderFromApi(api);
	console.log(`[ZK Pfp] auth=${cookieHeader ? "yes" : "no"}`);
	const startedAt = Date.now();
	const totalMs = deps.totalMs || TOTAL_TIMEOUT_MS;
	console.log("[ZK Pfp] start");
	fireReaction(message, api, event, "⏳");
	try {
		const work = (async () => {
			const { ids: targets, source: targetSource } = await resolveTargetsDetailed({ api, event, args }, deps);
			if (!targets.length) { console.log(`[ZK Pfp] stage=targets result=none source=${targetSource}`); return null; }
			console.log(`[ZK Pfp] targets=${targets.length} source=${targetSource}`);
			const found = await Promise.all(targets.map(async (uid) => {
				let pic = await pictureFor(api, uid, usersData, false, deps);
				let stream = await firstRealImage(pic.urls, { ...deps, sources: pic.sources, cookieHeader, minDimension: deps.minDimension == null ? 200 : deps.minDimension });
				if (!stream) { // stale cached signed URLs can all 403 -> refetch once
					console.log(`[ZK Pfp] stage=candidates uid=${uid} result=none retry=fresh`);
					pic = await pictureFor(api, uid, usersData, true, deps);
					stream = await firstRealImage(pic.urls, { ...deps, sources: pic.sources, cookieHeader, minDimension: deps.minDimension == null ? 200 : deps.minDimension });
				}
				const name = pic.name;
				return stream ? { stream, name, uid } : null;
			}));
			const pics = found.filter(Boolean);
			if (!pics.length) { console.log("[ZK Pfp] stage=candidates result=none"); return null; }
			// Proven send shape (imagine/tiktok): real temp file +
			// untouched fs.createReadStream. Never overwrite
			// stream.path (uploaders may open it); filename via
			// .filename/.contentType props instead.
			let sentCount = 0;
			for (let i = 0; i < pics.length; i++) {
				const pic = pics[i];
				const body = `🖼️ ${pic.name || "Facebook User"}\n🆔 ${pic.uid}`;
				const makeAttachment = () => {
					if (pic.stream.zkBuffer) {
						const f = path.join(os.tmpdir(), `pp_${pic.uid}_${Date.now()}-${i}.jpg`);
						try { fs.writeFileSync(f, pic.stream.zkBuffer); } catch (e) {
							return { att: { buffer: pic.stream.zkBuffer, filename: `pp_${pic.uid}.jpg`, contentType: "image/jpeg" }, file: null };
						}
						const st = fs.createReadStream(f);
						st.on("error", () => {});
						st.filename = `pp_${pic.uid}.jpg`; st.contentType = "image/jpeg"; st.zkUrl = pic.stream.zkUrl; st.zkBytes = pic.stream.zkBytes; st.zkBuffer = pic.stream.zkBuffer;
						return { att: st, file: f };
					}
					return { att: pic.stream, file: null };
				};
				let ok = false;
				for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
					const { att, file } = makeAttachment();
					const sendStarted = Date.now();
					console.log(`[ZK Pfp] stage=send uid=${pic.uid} attempt=${attempt} dim=${pic.stream.zkWidth || 0}x${pic.stream.zkHeight || 0} bytes=${pic.stream.zkBytes || 0}`);
					try {
						const res = await Promise.race([
							Promise.resolve(message.reply({ body, attachment: att })),
							new Promise((_, reject) => { const t = setTimeout(() => { const e = new Error("reply timeout"); e.code = "ZK_PP_REPLY_TIMEOUT"; reject(e); }, deps.replyMs || REPLY_TIMEOUT_MS); if (t.unref) t.unref(); })
						]);
						ok = true; sentCount++;
						console.log(`[ZK Pfp] stage=send-ok uid=${pic.uid} attempt=${attempt} ms=${Date.now() - sendStarted} messageID=${res && res.messageID ? "yes" : "no"}`);
					} catch (e) {
						console.log(`[ZK Pfp] stage=send-fail uid=${pic.uid} attempt=${attempt} ms=${Date.now() - sendStarted} code=${(e && e.code) || "none"} class=${(e && e.zkErrorClass) || "none"} error=${String((e && e.message) || e).slice(0, 160)}`);
						// Unverified may already have landed: never resend a duplicate.
						if (e && e.code === "ZK_ATTACH_UNVERIFIED") break;
						if (attempt === 1) await new Promise((r) => setTimeout(r, deps.retryDelayMs == null ? 1500 : deps.retryDelayMs));
					} finally {
						if (file) { const t = setTimeout(() => fs.unlink(file, () => {}), 60000); if (t.unref) t.unref(); }
					}
				}
			}
			return sentCount || null;
		})();
		const sent = await withTimeout(work, totalMs, null);
		console.log(`[ZK Pfp] result sent=${sent || 0} ms=${Date.now() - startedAt}`);
		if (!sent) {
			fireReaction(message, api, event, "❌");
			return 0;
		}
		fireReaction(message, api, event, "✅");
		return sent;
	} catch (e) {
		console.log(`[ZK Pfp] result sent=0 ms=${Date.now() - startedAt} error=${e && e.message ? e.message : "unknown"}`);
		fireReaction(message, api, event, "❌");
		return 0;
	}
}

module.exports = {
	config: {
		name: "pp",
		aliases: ["pfp", "dp"],
		version: "1.0",
		author: "Zihad",
		countDown: 5,
		role: 0,
		shortDescription: { en: "Get a profile picture" },
		category: "image",
		guide: { en: "{pn} | {pn} @mention | reply + {pn} | {pn} <uid or profile link>" }
	},
	onStart: run,
	_test: { resolveTargets, resolveTargetsDetailed, mentionIdsFromEvent, mentionByName, avatarGraphqlUrls, pictureFor, cookieHeaderFromApi, graphPictureUrls, parseProfileLink, hdUrl, clearCache: () => picCache.clear(), run }
};
