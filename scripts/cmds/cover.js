"use strict";

// ZK Bot _cover — by ZK Zihad (2026-12-24)
// Reply / tag / mention a user to get their Facebook cover photo.
// Plain _cover sends your own. Locked or unlocked profile: tries
// FCA ZK getUserInfo cover fields, then the public graph cover
// field. If Facebook hides it, honest ❌ only — no token, no fake.

const https = require("https");
const { fireReaction } = require("./assets/zkFca.js");
const { hdUrl, hdVariants, firstRealImage, isPlaceholderUrl } = require("./assets/zkPic.js");

const MAX_PICS = 3;
const CACHE_TTL_MS = 10 * 60 * 1000;
const STREAM_TIMEOUT_MS = 8000;
const coverCache = new Map(); // uid -> { url, name, expiresAt }
function graphCoverUrl(uid) {
	return `https://graph.facebook.com/${encodeURIComponent(uid)}?fields=cover`;
}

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
	return new Promise((resolve) => {
		try {
			api.getUserInfo([uid], (err, info) => resolve(err ? null : info));
		} catch (e) { resolve(null); }
	});
}

function coverUrlOf(user) {
	if (!user || typeof user !== "object") return null;
	const raw = user.coverPhoto || user.cover_photo || user.cover
		|| user.coverPicture || user.cover_picture || user.coverUrl || null;
	if (!raw) return null;
	if (typeof raw === "string") return raw.startsWith("http") ? raw : null;
	const url = raw.source || raw.url || raw.uri || raw.src
		|| (raw.photo && (raw.photo.source || raw.photo.url)) || null;
	return url && String(url).startsWith("http") ? String(url) : null;
}

function fetchJson(url) {
	return new Promise((resolve) => {
		const req = https.get(url, { timeout: STREAM_TIMEOUT_MS }, (res) => {
			let body = "";
			res.on("data", (c) => { body += c; if (body.length > 65536) req.destroy(); });
			res.on("end", () => {
				try { resolve(JSON.parse(body)); } catch (e) { resolve(null); }
			});
		});
		req.on("timeout", () => { req.destroy(); resolve(null); });
		req.on("error", () => resolve(null));
	});
}

async function coverFor(api, uid, deps = {}) {
	const hit = coverCache.get(uid);
	if (hit && hit.expiresAt > Date.now()) return hit;
	let name = null;
	const urls = [];
	try {
		const info = await userInfo(api, uid);
		const user = info && (info[uid] || info[String(uid)]);
		if (user) {
			const raw = coverUrlOf(user);
			if (raw && !isPlaceholderUrl(raw)) urls.push(raw, ...hdVariants(raw, [2048, 1600]));
			if (user.name && user.name !== "Facebook User") name = user.name;
		}
	} catch (e) { /* graph fallback in run */ }
	const entry = { urls: [...new Set(urls)], name, expiresAt: Date.now() + CACHE_TTL_MS };
	if (urls.length) coverCache.set(uid, entry);
	return entry;
}

async function graphCoverUrls(uid, deps = {}) {
	try {
		const data = await (deps.fetchJson || fetchJson)(graphCoverUrl(uid));
		const raw = coverUrlOf(data);
		if (raw && !isPlaceholderUrl(raw)) return [raw, ...hdVariants(raw, [2048, 1600])];
	} catch (e) { /* honest fail below */ }
	return [];
}

async function run({ api, message, event, args }, deps = {}) {
	const targets = await resolveTargets({ api, event, args });
	if (!targets.length)
		return fireReaction(message, api, event, "❌");

	const pics = [];
	const names = [];
	for (const uid of targets) {
		const { urls, name } = await coverFor(api, uid, deps);
		let stream = await firstRealImage(urls, deps);
		if (!stream)
			stream = await firstRealImage(await graphCoverUrls(uid, deps), deps);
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
		name: "cover",
		aliases: ["coverphoto"],
		version: "1.2",
		author: "ZK Zihad",
		countDown: 5,
		role: 0,
		description: { en: "Cover photo by reply, tag or mention" },
		category: "info",
		guide: {
			en: "   {pn}: your cover photo"
				+ "\n   {pn} @tag: cover photo of tagged people"
				+ "\n   Reply to a message with {pn}: cover photo of that sender"
		}
	},
	onStart: run,
	_test: { resolveTargets, coverFor, coverUrlOf, graphCoverUrl, hdUrl, clearCache: () => coverCache.clear(), run }
};
