"use strict";

// ZK Bot _pfp — by ZK Zihad (2026-12-24)
// Reply / tag / mention a user to get their profile picture.
// Plain _pfp sends your own. No token, no watermark.
// Picture URL comes from FCA ZK getUserInfo, with the public
// graph picture endpoint as fallback. Failure = ❌ only.

const { getStreamFromURL } = global.utils || {};
const { fireReaction } = require("./assets/zkFca.js");

const MAX_PICS = 3;
const CACHE_TTL_MS = 10 * 60 * 1000;
const STREAM_TIMEOUT_MS = 8000;
const picCache = new Map(); // uid -> { url, name, expiresAt }
function hdUrl(url, size = 1080) {
	if (!url || typeof url !== "string") return url;
	let u = url
		.replace(/([?&])width=\d+/g, `$1width=${size}`)
		.replace(/([?&])height=\d+/g, `$1height=${size}`)
		.replace(/([?&])type=(?:small|normal|large|square)/g, `$1width=${size}&height=${size}`)
		.replace(/stp=dst-jpg_s\d+x\d+/g, `stp=dst-jpg_s${size}x${size}`)
		.replace(/stp=dst-jpg_p\d+x\d+/g, `stp=dst-jpg_p${size}x${size}`)
		.replace(/_s\d+x\d+/g, `_s${size}x${size}`)
		.replace(/\/s\d+x\d+\//g, `/s${size}x${size}/`);
	return u;
}


function graphPictureUrl(uid) {
	return `https://graph.facebook.com/${encodeURIComponent(uid)}/picture?width=1080&height=1080`;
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
	let url = null;
	let name = null;
	try {
		const info = await userInfo(api, uid);
		const user = info && (info[uid] || info[String(uid)]);
		if (user) {
			url = hdUrl(user.profilePicture || user.thumbSrc || null);
			if (user.name && user.name !== "Facebook User") name = user.name;
		}
	} catch (e) { /* graph fallback below */ }
	const entry = { url: graphPictureUrl(uid), fallbackUrl: url, name, expiresAt: Date.now() + CACHE_TTL_MS };
	picCache.set(uid, entry);
	return entry;
}

async function streamFor(url, deps) {
	const getStream = deps.getStreamFromURL || getStreamFromURL;
	if (typeof getStream !== "function") return null;
	let timer = null;
	try {
		return await Promise.race([
			Promise.resolve().then(() => getStream(url)).catch(() => null),
			new Promise((resolve) => { timer = setTimeout(() => resolve(null), deps.timeoutMs || STREAM_TIMEOUT_MS); })
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function run({ api, message, event, args }, deps = {}) {
	const targets = await resolveTargets({ api, event, args });
	if (!targets.length)
		return fireReaction(message, api, event, "❌");

	const pics = [];
	const names = [];
	for (const uid of targets) {
		const { url, fallbackUrl, name } = await pictureFor(api, uid);
		let stream = await streamFor(url, deps);
		if (!stream && fallbackUrl)
			stream = await streamFor(fallbackUrl, deps);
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
		version: "1.0",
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
	_test: { resolveTargets, pictureFor, graphPictureUrl, hdUrl, clearCache: () => picCache.clear(), run }
};
