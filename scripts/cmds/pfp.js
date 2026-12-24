"use strict";

// ZK Bot _pfp — by ZK Zihad (2026-12-24)
// Reply / tag / mention a user to get their profile picture.
// Plain _pfp sends your own. No token, no watermark.
// Picture URL comes from FCA ZK getUserInfo, with the public
// graph picture endpoint as fallback. Failure = ❌ only.

const { fireReaction } = require("./assets/zkFca.js");
const { hdUrl, firstRealImage, isPlaceholderUrl } = require("./assets/zkPic.js");

const MAX_PICS = 3;
const CACHE_TTL_MS = 10 * 60 * 1000;
const TOTAL_TIMEOUT_MS = 12000;
const INFO_TIMEOUT_MS = 4000;

function withTimeout(promise, ms, fallback = null) {
	let timer;
	return Promise.race([
		Promise.resolve(promise).catch(() => fallback),
		new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })
	]).finally(() => clearTimeout(timer));
}
const picCache = new Map(); // uid -> { url, name, expiresAt }
function graphPictureUrls(uid) {
	const id = encodeURIComponent(uid);
	return [
		`https://graph.facebook.com/${id}/picture?width=720&height=720`,
		`https://graph.facebook.com/${id}/picture?type=large`
	];
}

// Same target resolution as _uid: reply first (Lightspeed reply
// events can carry only the replied message id, so fall back to
// api.getMessage), then mentions, then a numeric uid argument,
// then the sender.
async function resolveTargets({ api, event, args }) {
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
	if (args && /^\d{5,}$/.test(String(args[0] || "")))
		return [String(args[0])];
	return event.senderID ? [String(event.senderID)] : [];
}

async function userInfo(api, uid) {
	if (!api || typeof api.getUserInfo !== "function") return null;
	const result = api.getUserInfo([uid]);
	if (result && typeof result.then === "function")
		return withTimeout(result, INFO_TIMEOUT_MS);
	// Callback-style engines.
	return withTimeout(new Promise((resolve) => {
		try {
			api.getUserInfo([uid], (err, info) => resolve(err ? null : info));
		} catch (e) { resolve(null); }
	}), INFO_TIMEOUT_MS);
}

async function pictureFor(api, uid) {
	const hit = picCache.get(uid);
	if (hit && hit.expiresAt > Date.now()) return hit;
	let name = null;
	const cdn = [];
	try {
		const info = await userInfo(api, uid);
		const user = info && (info[uid] || info[String(uid)]);
		if (user) {
			// Real CDN pic first, HD-upgraded, then original.
			// Graph width=1080 redirects to the grey silhouette
			// for many users, so graph is only a late fallback.
			for (const raw of [user.profilePicture, user.thumbSrc]) {
				if (!raw || isPlaceholderUrl(raw)) continue;
				cdn.push(hdUrl(raw, 1080), raw);
			}
			if (user.name && user.name !== "Facebook User") name = user.name;
		}
	} catch (e) { /* graph fallback below */ }
	const entry = { urls: [...new Set([...cdn, ...graphPictureUrls(uid)])], name, expiresAt: Date.now() + CACHE_TTL_MS };
	picCache.set(uid, entry);
	return entry;
}

async function run({ api, message, event, args }, deps = {}) {
	const startedAt = Date.now();
	const totalMs = deps.totalMs || TOTAL_TIMEOUT_MS;
	console.log("[ZK Pfp] start");
	try {
		const work = (async () => {
			const targets = await resolveTargets({ api, event, args });
			if (!targets.length) return null;
			const found = await Promise.all(targets.map(async (uid) => {
				const { urls, name } = await pictureFor(api, uid);
				const stream = await firstRealImage(urls, deps);
				return stream ? { stream, name } : null;
			}));
			const pics = found.filter(Boolean);
			if (!pics.length) return null;
			const names = pics.map((p) => p.name).filter(Boolean);
			await message.reply({
				body: names.length ? `📷 ${names.join("\n📷 ")}` : "",
				attachment: pics.length === 1 ? pics[0].stream : pics.map((p) => p.stream)
			});
			return pics.length;
		})();
		const sent = await withTimeout(work, totalMs, null);
		console.log(`[ZK Pfp] result sent=${sent || 0} ms=${Date.now() - startedAt}`);
		if (!sent)
			return fireReaction(message, api, event, "❌");
		return sent;
	} catch (e) {
		console.log(`[ZK Pfp] result sent=0 ms=${Date.now() - startedAt} error=${e && e.message ? e.message : "unknown"}`);
		return fireReaction(message, api, event, "❌");
	}
}

module.exports = {
	config: {
		name: "pfp",
		aliases: ["dp"],
		version: "1.1",
		author: "ZK Zihad",
		countDown: 5,
		role: 0,
		description: { en: "Profile picture by reply, tag or mention" },
		category: "info",
		guide: {
			en: "   {pn}: your profile picture"
				+ "\n   {pn} @tag: profile picture of tagged people"
				+ "\n   Reply to a message with {pn}: profile picture of that sender"
		}
	},
	onStart: run,
	_test: { resolveTargets, pictureFor, graphPictureUrls, hdUrl, clearCache: () => picCache.clear(), run }
};
