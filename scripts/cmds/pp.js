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

// Same target resolution as _uid: reply first (Lightspeed reply
// events can carry only the replied message id, so fall back to
// api.getMessage), then mentions, then profile link / numeric
// uid argument, then the sender.
async function resolveTargets({ api, event, args }, deps = {}) {
	const reply = event.messageReply || null;
	const replyId = (reply && reply.messageID) || event.replyToMessageId || "";
	if (reply || replyId) {
		let senderID = reply && reply.senderID ? String(reply.senderID) : "";
		if (!senderID && replyId && api && typeof api.getMessage === "function") {
			try {
				const found = await withTimeout(api.getMessage(event.threadID, replyId), INFO_TIMEOUT_MS);
				if (found && found.senderID) senderID = String(found.senderID);
			} catch (e) { /* no target below */ }
		}
		return senderID ? [senderID] : [];
	}
	const mentionIds = Object.keys(event.mentions || {}).filter(Boolean).map(String);
	if (mentionIds.length)
		return [...new Set(mentionIds)].slice(0, MAX_PICS);
	const arg = String((args && args[0]) || "").trim();
	if (/^\d{5,}$/.test(arg)) return [arg];
	if (/(facebook|fb)\.com/i.test(arg)) {
		const findUid = deps.findUid || (global.utils && global.utils.findUid);
		if (typeof findUid === "function") {
			try { const id = await withTimeout(findUid(arg), INFO_TIMEOUT_MS); if (id) return [String(id)]; } catch (e) {}
		}
		const parsed = parseProfileLink(/^https?:\/\//i.test(arg) ? arg : `https://${arg}`);
		if (!parsed) return [];
		if (parsed.uid) return [parsed.uid];
		return [await resolveUsername(api, parsed.username)];
	}
	if (arg) return []; // invalid input -> ❌ only
	return event.senderID ? [String(event.senderID)] : [];
}

async function pictureFor(api, uid, usersData, force = false) {
	const hit = picCache.get(uid);
	if (!force && hit && hit.expiresAt > Date.now()) { console.log(`[ZK Pfp] cache=hit uid=${uid}`); return hit; }
	let name = null;
	const cdn = [];
	// Pasted system first: usersData.getAvatarUrl(uid).
	if (usersData && typeof usersData.getAvatarUrl === "function" && /^\d+$/.test(String(uid))) {
		try {
			const avatar = await withTimeout(usersData.getAvatarUrl(uid), INFO_TIMEOUT_MS);
			if (avatar && typeof avatar === "string" && !/i\.ibb\.co/i.test(avatar) && !isPlaceholderUrl(avatar))
				cdn.push(avatar, ...hdVariants(avatar, [1080, 720]));
		} catch (e) {}
		try { if (typeof usersData.getName === "function") name = await withTimeout(usersData.getName(uid), INFO_TIMEOUT_MS); } catch (e) {}
	}
	try {
		const info = await userInfo(api, uid);
		const user = info && (info[uid] || info[String(uid)] || Object.values(info)[0]);
		if (user) {
			// Real CDN pic first, HD-upgraded, then original.
			// Graph width=1080 redirects to the grey silhouette
			// for many users, so graph is only a late fallback.
			const rawFields = [user.profilePicture, user.thumbSrc,
				user.profile_pic_url, user.profilePictureUrl, user.profile_picture_url,
				user.avatar, user.avatar_url, user.photo, user.picture, user.image];
			for (let raw of rawFields) {
				if (raw && typeof raw === "object") raw = raw.uri || raw.url || raw.src || (raw.data && raw.data.url);
				if (!raw || typeof raw !== "string" || isPlaceholderUrl(raw)) continue;
				cdn.push(raw, ...hdVariants(raw, [1080, 720])); // original + HD variants compete; largest wins
			}
			if (!name && user.name && user.name !== "Facebook User") name = user.name;
		}
	} catch (e) { /* graph fallback below */ }
	const entry = { urls: [...new Set([...cdn, ...graphPictureUrls(uid)])], name, expiresAt: Date.now() + CACHE_TTL_MS };
	// Hosts/count only — never full URLs (signed CDN params).
	const hosts = [...new Set(entry.urls.map((u) => { try { return new URL(u).hostname; } catch (e) { return "?"; } }))];
	console.log(`[ZK Pfp] candidates uid=${uid} count=${entry.urls.length} cdn=${cdn.length} hosts=${hosts.join(",")} name=${name ? "yes" : "no"}`);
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
			const targets = await resolveTargets({ api, event, args }, deps);
			if (!targets.length) { console.log("[ZK Pfp] stage=targets result=none"); return null; }
			console.log(`[ZK Pfp] targets=${targets.length}`);
			const found = await Promise.all(targets.map(async (uid) => {
				let { urls, name } = await pictureFor(api, uid, usersData);
				let stream = await firstRealImage(urls, { ...deps, cookieHeader, minDimension: deps.minDimension == null ? 200 : deps.minDimension });
				if (!stream) { // stale cached signed URLs can all 403 -> refetch once
					console.log(`[ZK Pfp] stage=candidates uid=${uid} result=none retry=fresh`);
					({ urls, name } = await pictureFor(api, uid, usersData, true));
					stream = await firstRealImage(urls, { ...deps, cookieHeader, minDimension: deps.minDimension == null ? 200 : deps.minDimension });
				}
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
	_test: { resolveTargets, pictureFor, cookieHeaderFromApi, graphPictureUrls, parseProfileLink, hdUrl, clearCache: () => picCache.clear(), run }
};
