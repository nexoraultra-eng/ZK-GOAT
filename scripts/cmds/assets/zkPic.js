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
	// WEBP (RIFF): VP8X canvas, VP8L packed, VP8 frame header
	if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
		const kind = buf.toString("ascii", 12, 16);
		if (kind === "VP8X" && buf.length >= 30)
			return { type: "webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
		if (kind === "VP8L" && buf.length >= 25) {
			const bits = buf.readUInt32LE(21);
			return { type: "webp", width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
		}
		if (kind === "VP8 " && buf.length >= 30)
			return { type: "webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
		return { type: "webp", width: 0, height: 0 };
	}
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
	// Exact silhouette only: a real small profile pic can be a
	// tiny square JPEG; size alone must never reject it.
	return buf.length < 300;
}

function fetchImage(url, deps = {}, redirects = 0) {
	if (deps.fetchImage) return deps.fetchImage(url);
	return new Promise((resolve) => {
		let target;
		try { target = new URL(url); } catch (e) { return resolve(null); }
		const lib = target.protocol === "http:" ? http : https;
		const authHost = /(^|\.)(facebook\.com|fbcdn\.net)$/i.test(target.hostname);
		const req = lib.get(target, {
			timeout: deps.timeoutMs || DEFAULT_TIMEOUT_MS,
			headers: {
				...(authHost && deps.cookieHeader ? { Cookie: deps.cookieHeader } : {}),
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

function streamFromBuffer(buffer, finalUrl, info) {
	const stream = Readable.from([buffer]);
	stream.path = "zk-pic.jpg";
	stream.zkUrl = finalUrl || "";
	stream.zkBytes = buffer.length;
	stream.zkBuffer = buffer;
	stream.zkWidth = (info && info.width) || 0;
	stream.zkHeight = (info && info.height) || 0;
	return stream;
}

// HD variants of a CDN URL. Signed params (oh=/oe=/_nc_*) are
// kept untouched; only the size token changes. A variant may
// 403 if the signature covers it — caller keeps the original
// in the candidate list and bestRealImage picks what worked.
function hdVariants(url, sizes = [1080, 720]) {
	if (!url || typeof url !== "string") return [];
	const out = [];
	for (const size of sizes) {
		const v = hdUrl(url, size);
		if (v && v !== url && !out.includes(v)) out.push(v);
	}
	// Dropping the stp size token sometimes returns full size.
	try {
		const u = new URL(url);
		if (/s\d+x\d+|p\d+x\d+/.test(u.searchParams.get("stp") || "")) {
			u.searchParams.delete("stp");
			if (!out.includes(u.toString())) out.push(u.toString());
		}
	} catch (e) { /* keep variants above */ }
	return out;
}

function withTimeout(promise, ms) {
	let timer;
	return Promise.race([
		Promise.resolve(promise).catch(() => null),
		new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })
	]).finally(() => clearTimeout(timer));
}

// Download candidates and pick the LARGEST real image by
// dimensions (area, then min side, then bytes). The untouched
// original CDN pic is often a blurry thumbnail; HD variants
// and graph sizes compete with it, and a <400px thumbnail
// only wins when nothing larger downloaded. Exact silhouette
// always rejected. Parallel with per-candidate + total caps;
// every candidate logged with dimensions. No signed URLs logged.
async function firstRealImage(urls, deps = {}) {
	const seen = new Set();
	const list = [];
	const sources = [];
	(urls || []).forEach((url, idx) => {
		if (!url || seen.has(url) || isPlaceholderUrl(url) || list.length >= (deps.maxCandidates || 10)) return;
		seen.add(url);
		list.push(url);
		sources.push((deps.sources && deps.sources[idx]) || "candidate");
	});
	const perMs = deps.timeoutMs || DEFAULT_TIMEOUT_MS;
	const totalMs = deps.totalMs || DEFAULT_TOTAL_MS;
	const results = await Promise.all(list.map(async (url, i) => {
		const host = (() => { try { return new URL(url).hostname; } catch (e) { return "?"; } })();
		const got = await withTimeout(fetchImage(url, deps), Math.min(perMs, totalMs));
		const info = got && got.buffer ? imageInfo(got.buffer) : null;
		const placeholder = !!(got && got.buffer && isPlaceholderImage(got.buffer, got.finalUrl || url, got.contentType));
		const minDim = deps.minDimension || 0;
		const measured = info && info.width && info.height;
		const tooSmall = !!(minDim && measured && Math.min(info.width, info.height) < minDim);
		const accept = !!(got && got.buffer && got.buffer.length > 300 && !placeholder && !tooSmall &&
			(info || /^image\//i.test(got.contentType || "")));
		const width = (info && info.width) || 0;
		const height = (info && info.height) || 0;
		console.log(`[ZK Pic] candidate=${i} source=${sources[i] || "candidate"} host=${host} auth=${deps.cookieHeader && /(^|\.)(facebook\.com|fbcdn\.net)$/i.test(host) ? "yes" : "no"} status=${got && got.status ? got.status : (got && got.buffer ? 200 : 0)} bytes=${got && got.buffer ? got.buffer.length : 0} dim=${width}x${height} type=${got && got.contentType ? got.contentType.split(";")[0] : "none"} reject=${accept ? "none" : (placeholder ? "placeholder" : (tooSmall ? "too-small" : ((got && got.reason) || "empty")))}`);
		if (!accept) return null;
		// Unknown dimensions (avif/heic): score by bytes below
		// any measured image, above nothing.
		const area = width && height ? width * height : 0;
		const score = area ? area * 1000 + Math.min(width, height) : Math.min(got.buffer.length, 999999);
		return { buffer: got.buffer, finalUrl: got.finalUrl || url, info, width, height, score, index: i };
	}));
	const real = results.filter(Boolean).sort((a, b) => b.score - a.score || a.index - b.index);
	if (!real.length) return null;
	const best = real[0];
	console.log(`[ZK Pic] best candidate=${best.index} source=${sources[best.index] || "candidate"} dim=${best.width}x${best.height} bytes=${best.buffer.length} of=${real.length}`);
	return streamFromBuffer(best.buffer, best.finalUrl, best.info);
}

module.exports = { hdUrl, hdVariants, isPlaceholderUrl, isPlaceholderImage, imageInfo, fetchImage, firstRealImage, streamFromBuffer };
