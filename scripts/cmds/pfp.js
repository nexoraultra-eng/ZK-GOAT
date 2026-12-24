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
const STREAM_TIMEOUT_MS = 8000;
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
				const found = await api.getMessage(event.threadID, replyId);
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
	if (result && typeof result.then === "function") return result;
	// Callback-style engines.
	return new Promise((resolve) => {
		try {
			api.getUserInfo([uid], (err, info) => resolve(err ? null : info));
		} catch (e) { resolve(null); }
	});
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
	const targets = await resolveTargets({ api, event, args });
	if (!targets.length)
		return fireReaction(message, api, event, "❌");

	const pics = [];
	const names = [];
	for (const uid of targets) {
		const { urls, name } = await pictureFor(api, uid);
		const stream = await firstRealImage(urls, deps);
		if (stream) {
			pics.push(stream);
			if (name) names.push(name);
		}
	}
	if (!pics.length)
		return fireReaction(message, api, event, "❌");

	return message.reply({
		body: names.length ? `📷 ${names.join("\n📷 ")}` : "",
		attachment: pics.length === 1 ? pics[0] : pics
	});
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
