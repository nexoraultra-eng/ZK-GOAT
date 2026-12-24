"use strict";

// ZK Bot picture helper — by ZK Zihad (2026-12-24)
// Downloads a candidate image, rejects Facebook's grey silhouette
// placeholder, and returns a sendable stream. Graph picture URLs
// redirect to the silhouette for many users (even with a real
// profile pic), so callers must prefer the real CDN URL from
// getUserInfo and walk a fallback chain. No token, no watermark.

const http = require("http");
const https = require("https");
const { Readable } = require("stream");

const MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 4000;
const DEFAULT_TOTAL_MS = 10000;

// Known Facebook default-avatar (silhouette) markers. Verified
// 2026-12-24: graph.facebook.com/<uid>/picture?width=1080
// redirects to .../v/t1.30497-1/84628273_176159830277856_
// 972693363922829312_n.jpg for a user whose real pic exists.
// Exact silhouette only (2026-12-24: broad t1.30497-1 /
// "placeholder" matching over-rejected real graph-512 pics).
const PLACEHOLDER_URL_RE = /84628273_176159830277856_972693363922829312/i;

function hdUrl(url, size = 1080) {
	if (!url || typeof url !== "string") return url;
	return url
		.replace(/([?&])width=\d+/g, `$1width=${size}`)
		.replace(/([?&])height=\d+/g, `$1height=${size}`)
		.replace(/([?&])type=(?:small|normal|large|square)/g, `$1width=${size}&height=${size}`)
		.replace(/stp=dst-jpg_s\d+x\d+/g, `stp=dst-jpg_s${size}x${size}`)
		.replace(/stp=dst-jpg_p\d+x\d+/g, `stp=dst-jpg_p${size}x${size}`)
		.replace(/_s\d+x\d+/g, `_s${size}x${size}`)
		.replace(/\/s\d+x\d+\//g, `/s${size}x${size}/`);
}

function isPlaceholderUrl(url) {
	return !!url && PLACEHOLDER_URL_RE.test(String(url));
}

// Minimal dimension sniffing (PNG / JPEG / GIF) — no deps.
function imageInfo(buf) {
	if (!buf || buf.length < 10) return null;
	// PNG: IHDR width/height at bytes 16..24
	if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
		return { type: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
	// GIF: logical screen size at bytes 6..10
	if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46)
		return { type: "gif", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
	// JPEG: walk segments to SOF0/SOF2
	if (buf[0] === 0xff && buf[1] === 0xd8) {
		let off = 2;
		while (off + 9 < buf.length) {
			if (buf[off] !== 0xff) { off++; continue; }
			const marker = buf[off + 1];
			if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
				return { type: "jpeg", height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
			const len = buf.readUInt16BE(off + 2);
			if (len < 2) break;
			off += 2 + len;
		}
		return { type: "jpeg", width: 0, height: 0 };
	}
	// WEBP (RIFF)
	if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP")
		return { type: "webp", width: 0, height: 0 };
	// AVIF / HEIC (ftyp box) — CDN may serve these for real pics
	if (buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis|heic|heix|mif1/.test(buf.toString("ascii", 8, 12)))
		return { type: "avif", width: 0, height: 0 };
	return null;
}

function isPlaceholderImage(buf, finalUrl, contentType) {
	if (isPlaceholderUrl(finalUrl)) return true;
	if (!buf || !buf.length) return true;
	const info = imageInfo(buf);
	if (!info) {
		// Unknown sniff but server says image/* -> accept (real
		// graph/CDN pic in a format we do not sniff).
		return !(contentType && /^image\//i.test(contentType));
	}
	// Tiny square = default avatar thumbnail, never a real HD pic.
	if (buf.length < 2500 && info.width && info.width === info.height && info.width <= 200)
		return true;
	return false;
}

function fetchImage(url, deps = {}, redirects = 0) {
	if (deps.fetchImage) return deps.fetchImage(url);
	return new Promise((resolve) => {
		let target;
		try { target = new URL(url); } catch (e) { return resolve(null); }
		const lib = target.protocol === "http:" ? http : https;
		const req = lib.get(target, {
			timeout: deps.timeoutMs || DEFAULT_TIMEOUT_MS,
			headers: {
				"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
				Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
				"Accept-Language": "en-US,en;q=0.9",
				Referer: "https://www.facebook.com/"
			}
		}, (res) => {
			if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
				res.resume();
				const next = new URL(res.headers.location, target).toString();
				return resolve(fetchImage(next, deps, redirects + 1));
			}
			if (res.statusCode !== 200) { res.resume(); return resolve({ status: res.statusCode, finalUrl: target.toString(), reason: "http" }); }
			const chunks = [];
			let total = 0;
			res.on("data", (c) => {
				total += c.length;
				if (total > MAX_BYTES) { req.destroy(); resolve(null); return; }
				chunks.push(c);
			});
			res.on("end", () => resolve({
				buffer: Buffer.concat(chunks),
				finalUrl: target.toString(),
				contentType: res.headers["content-type"] || ""
			}));
			res.on("error", () => resolve(null));
		});
		req.on("timeout", () => { req.destroy(); resolve({ status: 0, finalUrl: target.toString(), reason: "timeout" }); });
		req.on("error", (e) => resolve({ status: 0, finalUrl: target.toString(), reason: e.code || "error" }));
	});
}

function streamFromBuffer(buffer, finalUrl) {
	const stream = Readable.from([buffer]);
	stream.path = "zk-pic.jpg";
	stream.zkUrl = finalUrl || "";
	stream.zkBytes = buffer.length;
	stream.zkBuffer = buffer;
	return stream;
}

function withTimeout(promise, ms) {
	let timer;
	return Promise.race([
		Promise.resolve(promise).catch(() => null),
		new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })
	]).finally(() => clearTimeout(timer));
}

// Candidates race in parallel (2026-12-24 live: sequential chain
// hung with no reply). First real image wins, with a short grace
// for a higher-priority (HD) candidate still in flight. Hard caps:
// per-candidate timeout + total deadline, even if a fetch hangs.
async function firstRealImage(urls, deps = {}) {
	const seen = new Set();
	const list = [];
	for (const url of urls || []) {
		if (!url || seen.has(url) || isPlaceholderUrl(url)) continue;
		seen.add(url);
		list.push(url);
	}
	if (!list.length) return null;
	const perMs = deps.timeoutMs || DEFAULT_TIMEOUT_MS;
	const totalMs = deps.totalMs || DEFAULT_TOTAL_MS;
	const graceMs = deps.graceMs == null ? 800 : deps.graceMs;
	const deadline = Date.now() + totalMs;
	const results = new Array(list.length).fill(undefined);
	let notify;
	let changed = new Promise((resolve) => { notify = resolve; });
	const signal = () => { const n = notify; changed = new Promise((resolve) => { notify = resolve; }); n(); };
	let pending = list.length;
	const staggerMs = deps.staggerMs == null ? 600 : deps.staggerMs;
	list.forEach((url, i) => {
		// Staggered race: HD candidate first, fallbacks join
		// only if it has not produced a real image yet.
		const launch = i === 0 ? Promise.resolve()
			: new Promise((r) => { const t = setTimeout(r, staggerMs * i); if (t.unref) t.unref(); });
		launch.then(() => {
			if (results.some((r) => r)) { results[i] = null; pending--; signal(); return null; }
			return withTimeout(fetchImage(url, deps), perMs);
		}).then((got) => {
			if (results[i] !== undefined) return;
			const host = (() => { try { return new URL(url).hostname; } catch (e) { return "?"; } })();
			const placeholder = !!(got && got.buffer && isPlaceholderImage(got.buffer, got.finalUrl || url, got.contentType));
			console.log(`[ZK Pic] candidate=${i} host=${host} status=${got && got.status ? got.status : (got && got.buffer ? 200 : 0)} bytes=${got && got.buffer ? got.buffer.length : 0} reject=${placeholder ? "placeholder" : (got && got.buffer ? "none" : ((got && got.reason) || "empty"))}`);
			results[i] = (got && got.buffer && !placeholder)
				? streamFromBuffer(got.buffer, got.finalUrl || url) : null;
			pending--;
			signal();
		});
	});
	let firstRealAt = 0;
	while (pending > 0 && Date.now() < deadline) {
		const best = results.findIndex((r) => r);
		if (best === 0) break;
		if (best > 0) {
			if (!firstRealAt) firstRealAt = Date.now();
			// Higher-priority candidates all settled, or grace over.
			if (results.slice(0, best).every((r) => r !== undefined)) break;
			if (Date.now() - firstRealAt >= graceMs) break;
		}
		const waitMs = Math.max(1, Math.min(100, deadline - Date.now()));
		await Promise.race([changed, new Promise((r) => setTimeout(r, waitMs))]);
	}
	return results.find((r) => r) || null;
}

module.exports = { hdUrl, isPlaceholderUrl, isPlaceholderImage, imageInfo, fetchImage, firstRealImage, streamFromBuffer };
