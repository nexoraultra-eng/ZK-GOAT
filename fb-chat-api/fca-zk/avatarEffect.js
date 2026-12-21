"use strict";

/**
 * FCA ZK — avatar effects (original code by ZK Zihad, v2.9.36)
 *
 * v2.9.96 classification (ZK Zihad: the composited result
 * looks like a GIF, not a native effect): this module is
 * IMAGE COMPOSITING — canvas frames + sharp animated
 * WebP with the avatar baked in — presented with the
 * unverified send_type 9 / source 65556 pair. It is NOT
 * Messenger-native rendering. True-native avatar sends
 * live in nativeEffects.js (captured SelfieSticker
 * re-share over LS); opts.nativeOnly here throws
 * ZK_NATIVE_NEEDS_CAPTURE instead of compositing.
 *
 * Wire-format facts this module is built on (researched
 * 2026-12-18/19 from public sources — facts only, all code
 * here is original):
 *   - There is no numeric avatar wire id. The 1000-1003 ids
 *     in some FCA forks are unverified text_effect_id
 *     candidates that never animated live. A real Messenger
 *     avatar effect is an animated transparent WebP
 *     attachment composited ON THE SENDING DEVICE: the
 *     sender's avatar image + animated decorations + an
 *     optional text bubble are baked into the frames, and
 *     the message body stays empty. Receiving clients just
 *     play the attachment — they do NOT composite the
 *     sender's current profile pic themselves. Two
 *     consequences: (1) the attachment must contain the
 *     avatar image, and (2) the sending account must HAVE a
 *     real profile photo, or there is nothing honest to
 *     composite (the v2.9.5 silhouette failure).
 *   - The send is a Lightspeed label-"46" task like every
 *     other send (mautrix-meta SendMessageTask: thread_id,
 *     otid, source, send_type, attachment_fbids, sync_group,
 *     text, reply_metadata, initiating_source,
 *     skip_url_preview_gen, text_has_links, multitab_env).
 *     The avatar presentation uses the community-captured
 *     send_type 9 / source 65556 with attachment_fbids and
 *     empty text (full text only when the bubble had to
 *     truncate). mautrix-meta's published SendType enum
 *     (TEXT=1, STICKER=2, MEDIA=3, FORWARD=5,
 *     EXTERNAL_MEDIA=7) does not list 9 and its
 *     ThreadSourceType list does not list 65556, so 9/65556
 *     stays a captured-but-unpublished pair: this module
 *     tries it first, fetch-back verifies, and falls back
 *     to a normal attachment send, then a verified text
 *     effect, so a rejected or invisible native attempt can
 *     never end in silence. Received-side, mautrix-meta's
 *     AttachmentType enum carries a dedicated
 *     SelfieSticker value (10), which is consistent with
 *     avatar sends landing as their own attachment kind.
 *   - attachment_fbids are sent as string ids, matching
 *     the former nx engine's live-proven media send payload.
 *
 * sendAvatarEffect(effect, threadID, opts) chain:
 *   1. Fetch the bot account's profile picture
 *      (getUserInfo). No picture — or Facebook's default
 *      silhouette — rejects with code ZK_AVATAR_NO_PIC and
 *      a clear English message; a silhouette is never sent.
 *   2. Composite a 12-frame animated WebP (canvas frames,
 *      sharp per-frame encode, original RIFF muxer below).
 *   3. Upload the WebP, then the native LS avatar task
 *      (nx: api.lsTask; FCA ZK: sender.sendAvatarAttachment
 *      over its MQTT send path), fetch-back verified.
 *   4. Fallbacks: normal attachment send of the same WebP,
 *      then the verified text effect (love->LOVE,
 *      anger->FIRE, laugh/cry->CELEBRATION). Auth,
 *      checkpoint and rate-limit failures never fall back
 *      (extra traffic against a refusing session helps
 *      nobody).
 *
 * SECURITY: profile-picture URLs and cookie values are
 * never logged — only effect names, byte counts, wire
 * kinds and verify verdicts.
 */

const zkErrors = require("../src/zkErrors");

const LS_SEND_LABEL = "46";
const LS_SEND_TASK_ID = 400;
const LS_SEND_VERSION_ID = "24804310205905615";
const SEND_TYPE_AVATAR = 9;
const AVATAR_SOURCE = 65556;
const LS_TASK_TIMEOUT_MS = 8000;
const AVATAR_FETCH_TIMEOUT_MS = 8000;
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const AVATAR_CACHE_TTL_MS = 10 * 60 * 1000;

const NO_PIC_MESSAGE =
	"Bot account has no profile picture. Set a profile photo on the bot account, then try again.";

const AVATAR_EFFECTS = Object.freeze([
	{
		name: "love",
		emoji: "😍",
		label: "Love",
		ring: "#ff5c8a",
		bubble: "#ff5c8a",
		fallbackTextEffect: "love",
		aliases: ["heart", "hearts", "avatar_love", "1000"]
	},
	{
		name: "anger",
		emoji: "😡",
		label: "Anger",
		ring: "#ff6b35",
		bubble: "#e63b2e",
		fallbackTextEffect: "fire",
		aliases: ["angry", "avatar_anger", "1001"]
	},
	{
		name: "laugh",
		emoji: "😂",
		label: "Laugh",
		ring: "#ffc93c",
		bubble: "#f5a623",
		fallbackTextEffect: "celebration",
		aliases: ["haha", "funny", "avatar_laugh", "1002"]
	},
	{
		name: "cry",
		emoji: "😢",
		label: "Cry",
		ring: "#4da3ff",
		bubble: "#3b82f6",
		fallbackTextEffect: "celebration",
		aliases: ["sad", "avatar_cry", "1003"]
	}
]);

const EFFECT_BY_KEY = new Map();
for (const entry of AVATAR_EFFECTS) {
	EFFECT_BY_KEY.set(entry.name, entry);
	for (const alias of entry.aliases) EFFECT_BY_KEY.set(alias, entry);
}

function resolveAvatarEffect(value) {
	if (value == null) return null;
	const key = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (!key) return null;
	if (EFFECT_BY_KEY.has(key)) return EFFECT_BY_KEY.get(key);
	if (/^[1-4]$/.test(key)) return AVATAR_EFFECTS[Number(key) - 1];
	return null;
}

function listAvatarEffects() {
	return AVATAR_EFFECTS.map((e, i) => ({
		number: i + 1,
		name: e.name,
		emoji: e.emoji,
		label: e.label
	}));
}

function dual(promise, callback) {
	if (typeof callback === "function") {
		promise.then((v) => callback(null, v), (e) => callback(e));
	}
	return promise;
}

function validationError(message) {
	const err = new Error(message);
	err.zkErrorClass = "validation";
	return err;
}

function noPicError() {
	const err = new Error(NO_PIC_MESSAGE);
	err.zkErrorClass = "validation";
	err.code = "ZK_AVATAR_NO_PIC";
	return err;
}

function classifiedError(err) {
	if (err && typeof err === "object" && !err.zkErrorClass) {
		try {
			err.zkErrorClass = zkErrors.classifyError(err).class;
		} catch (_) {
			/* frozen error object */
		}
	}
	return err;
}

function isSessionDead(err) {
	return Boolean(err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint"));
}

function isRateLimited(err) {
	if (!err) return false;
	if (err.zkErrorClass === "rate-limit") return true;
	const text = `${err.message || ""} ${err.code || ""} ${err.error || ""}`;
	return /rate.?limit|too many requests|temporarily blocked|RATE_LIMITED/i.test(text) || Number(err.code) === 32;
}

function errorText(err) {
	if (!err) return "";
	return String(err.message || err.error || err || "");
}

function generateOtid() {
	const high = BigInt(Date.now()) << 22n;
	const low = BigInt(Math.floor(Math.random() * 4194304));
	return String(high | low);
}

function withTimeout(promise, ms, label) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			const err = new Error(`${label} timed out after ${ms}ms`);
			err.zkErrorClass = "network";
			err.code = "ZK_TIMEOUT";
			reject(err);
		}, ms);
		if (timer && typeof timer.unref === "function") timer.unref();
		Promise.resolve(promise).then(
			(v) => { clearTimeout(timer); resolve(v); },
			(e) => { clearTimeout(timer); reject(e); }
		);
	});
}

// ---------- profile picture ----------

function pictureUrlOf(value) {
	if (!value) return "";
	if (typeof value === "string") return value;
	if (typeof value === "object") return String(value.uri || value.url || value.src || "");
	return "";
}

/** Best profile-picture URL from a getUserInfo result. */
function avatarUrlFromUserInfo(info, userID) {
	if (!info || typeof info !== "object") return "";
	const entry = (userID != null && info[String(userID)]) || info;
	if (!entry || typeof entry !== "object") return "";
	const candidates = [
		entry.profilePicture,
		entry.thumbSrc,
		entry.profilePicUrl,
		entry.profile_picture,
		entry.big_image_src,
		entry.picture,
		entry.avatar,
		entry.image
	];
	for (const candidate of candidates) {
		const url = pictureUrlOf(candidate).trim();
		if (/^https?:\/\//i.test(url)) return url;
	}
	return "";
}

/**
 * True for Facebook's generated picture endpoint
 * (graph.facebook.com/<id>/picture). That endpoint serves
 * the default silhouette for accounts without a photo, so
 * it is never proof of a real picture by itself — the
 * fetched bytes still have to pass the silhouette check.
 */
function isGeneratedPictureUrl(url) {
	try {
		const u = new URL(String(url || ""));
		return /(^|\.)graph\.facebook\.com$/i.test(u.hostname) && /\/picture\/?$/i.test(u.pathname);
	} catch (_) {
		return false;
	}
}

function urlLooksLikeDefaultSilhouette(url) {
	return /silhouette|default[_-]?profile|profile[_-]?pic[_-]?default/i.test(String(url || ""));
}

/**
 * Detect Facebook's default profile silhouette in fetched
 * bytes. The default image is a flat two-tone graphic:
 * light background, a darker head-and-shoulders blob, no
 * color. A real photo (even a black-and-white one) has
 * gradients and many more tones. All four signals must
 * agree before bytes are called a silhouette.
 */
async function looksLikeDefaultSilhouette(buffer) {
	if (!Buffer.isBuffer(buffer) || !buffer.length) return false;
	let sharp;
	try {
		sharp = require("sharp");
	} catch (_) {
		return false;
	}
	try {
		const { data, info } = await sharp(buffer)
			.resize(24, 24, { fit: "fill" })
			.removeAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		const channels = info.channels || 3;
		let saturationSum = 0;
		const lum = [];
		const lumBins = new Map();
		for (let i = 0; i < 24 * 24; i++) {
			const r = data[i * channels];
			const g = data[i * channels + 1];
			const b = data[i * channels + 2];
			saturationSum += Math.max(r, g, b) - Math.min(r, g, b);
			const l = 0.299 * r + 0.587 * g + 0.114 * b;
			lum.push(l);
			const bin = Math.round(l / 16);
			lumBins.set(bin, (lumBins.get(bin) || 0) + 1);
		}
		const at = (x, y) => lum[y * 24 + x];
		const cornerLum = (at(1, 1) + at(22, 1) + at(1, 22) + at(22, 22)) / 4;
		const meanSaturation = saturationSum / (24 * 24);
		// Two-tone dominance: the two most common luminance
		// bins (background + silhouette body) cover nearly
		// the whole image. Edge antialiasing pixels are the
		// small remainder.
		const topTwo = [...lumBins.values()].sort((a, b) => b - a).slice(0, 2)
			.reduce((sum, n) => sum + n, 0);
		const twoToneRatio = topTwo / (24 * 24);
		return (
			twoToneRatio >= 0.85 &&
			meanSaturation <= 12 &&
			cornerLum >= 190 &&
			at(12, 2) >= 190 &&
			at(12, 10) <= cornerLum - 25 &&
			at(12, 20) <= cornerLum - 25
		);
	} catch (_) {
		return false;
	}
}

async function fetchAvatarBuffer(url, fetchImpl) {
	const fetchFn = fetchImpl || (typeof fetch === "function" ? fetch : null);
	if (!fetchFn) {
		const err = new Error("fetch is not available for avatar download");
		err.zkErrorClass = "network";
		throw err;
	}
	const controller = typeof AbortController === "function" ? new AbortController() : null;
	const timer = controller ? setTimeout(() => controller.abort(), AVATAR_FETCH_TIMEOUT_MS) : null;
	if (timer && typeof timer.unref === "function") timer.unref();
	let res;
	try {
		res = await fetchFn(url, {
			headers: { "User-Agent": "ZKBot/2.9" },
			redirect: "follow",
			signal: controller ? controller.signal : undefined
		});
	} catch (err) {
		if (controller && controller.signal.aborted) {
			const timeoutErr = new Error(`Avatar download timed out after ${AVATAR_FETCH_TIMEOUT_MS}ms`);
			timeoutErr.zkErrorClass = "network";
			timeoutErr.code = "ZK_TIMEOUT";
			throw timeoutErr;
		}
		throw classifiedError(err);
	} finally {
		if (timer) clearTimeout(timer);
	}
	if (!res || !res.ok) {
		const err = new Error(`Avatar download failed (HTTP ${res ? res.status : "no response"})`);
		err.zkErrorClass = res && res.status === 429 ? "rate-limit" : "network";
		err.statusCode = res ? res.status : null;
		throw err;
	}
	const declared = Number(
		res.headers && typeof res.headers.get === "function" ? res.headers.get("content-length") : 0
	);
	if (declared && declared > AVATAR_MAX_BYTES) {
		const err = new Error("Profile picture is too large to composite");
		err.zkErrorClass = "validation";
		throw err;
	}
	const buffer = Buffer.from(await res.arrayBuffer());
	if (!buffer.length || buffer.length > AVATAR_MAX_BYTES) {
		const err = new Error("Profile picture download was empty or too large");
		err.zkErrorClass = "network";
		throw err;
	}
	return buffer;
}

// ---------- animated WebP compositing ----------

const FRAME_COUNT = 12;
// v2.9.39: 100ms/frame (~10fps) matches Messenger's own
// avatar-effect cadence; the ANIM chunk loops forever.
const FRAME_DELAY_MS = 100;
const CANVAS_WIDTH = 400;
const MAX_CANVAS_HEIGHT = 820;

// One render at a time: canvas surfaces + sharp encodes on
// a 512MB host must never stack (same discipline as the
// music cover card renderer).
let renderQueue = Promise.resolve();
function enqueueRender(fn) {
	const run = () => fn();
	renderQueue = renderQueue.then(run, run);
	return renderQueue;
}

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

let fontRegistered = false;
function registerAvatarFont(Canvas) {
	if (fontRegistered) return;
	fontRegistered = true;
	try {
		const path = require("path");
		const fs = require("fs");
		const fontPath = path.join(__dirname, "..", "..", "scripts", "cmds", "assets", "font", "BeVietnamPro-Bold.ttf");
		if (fs.existsSync(fontPath) && typeof Canvas.registerFont === "function")
			Canvas.registerFont(fontPath, { family: "ZKAvatarFont" });
	} catch (_) {
		/* sans-serif fallback is fine */
	}
}

function roundRectPath(ctx, x, y, w, h, r) {
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
}

function drawHeart(ctx, cx, cy, size, color, alpha) {
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.fillStyle = color;
	ctx.beginPath();
	ctx.moveTo(cx, cy + size * 0.85);
	ctx.bezierCurveTo(cx - size * 1.3, cy + size * 0.1, cx - size * 0.7, cy - size * 0.95, cx, cy - size * 0.25);
	ctx.bezierCurveTo(cx + size * 0.7, cy - size * 0.95, cx + size * 1.3, cy + size * 0.1, cx, cy + size * 0.85);
	ctx.fill();
	ctx.restore();
}

function drawDrop(ctx, cx, cy, size, color, alpha) {
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.fillStyle = color;
	ctx.beginPath();
	ctx.moveTo(cx, cy - size);
	ctx.bezierCurveTo(cx + size * 0.75, cy + size * 0.15, cx + size * 0.55, cy + size * 0.8, cx, cy + size * 0.8);
	ctx.bezierCurveTo(cx - size * 0.55, cy + size * 0.8, cx - size * 0.75, cy + size * 0.15, cx, cy - size);
	ctx.fill();
	ctx.restore();
}

function drawLaughFace(ctx, cx, cy, size, alpha) {
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.fillStyle = "#ffd93c";
	ctx.beginPath();
	ctx.arc(cx, cy, size, 0, Math.PI * 2);
	ctx.fill();
	ctx.strokeStyle = "#8a5a00";
	ctx.lineWidth = Math.max(2, size * 0.09);
	ctx.beginPath();
	ctx.arc(cx - size * 0.35, cy - size * 0.15, size * 0.16, Math.PI * 1.05, Math.PI * 1.95);
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(cx + size * 0.35, cy - size * 0.15, size * 0.16, Math.PI * 1.05, Math.PI * 1.95);
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(cx, cy + size * 0.05, size * 0.55, Math.PI * 0.15, Math.PI * 0.85);
	ctx.stroke();
	ctx.restore();
}

function drawEmber(ctx, cx, cy, size, phase, alpha) {
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.fillStyle = phase < 0.5 ? "#ff8c42" : "#e63b2e";
	ctx.beginPath();
	ctx.moveTo(cx, cy - size);
	ctx.quadraticCurveTo(cx + size * 0.8, cy + size * 0.2, cx + size * 0.35, cy + size * 0.8);
	ctx.quadraticCurveTo(cx, cy + size * 0.45, cx - size * 0.35, cy + size * 0.8);
	ctx.quadraticCurveTo(cx - size * 0.8, cy + size * 0.2, cx, cy - size);
	ctx.fill();
	ctx.restore();
}

// Fixed decoration anchors around the avatar circle:
// [angleRadians, distanceScale, sizeScale, speed]
const DECORATIONS = [
	[-2.6, 1.18, 0.16, 1.0],
	[-1.9, 1.28, 0.12, 1.4],
	[-1.2, 1.16, 0.2, 0.8],
	[-0.5, 1.3, 0.13, 1.2],
	[0.2, 1.18, 0.17, 0.9],
	[0.9, 1.27, 0.12, 1.5],
	[1.6, 1.15, 0.19, 0.85],
	[2.3, 1.29, 0.13, 1.1],
	[3.0, 1.17, 0.15, 1.3]
];

function drawDecorations(ctx, effect, cx, cy, radius, phase) {
	for (let i = 0; i < DECORATIONS.length; i++) {
		const [angle, distScale, sizeScale, speed] = DECORATIONS[i];
		const local = (phase * speed + i / DECORATIONS.length) % 1;
		const bob = Math.sin(local * Math.PI * 2) * 8;
		const x = cx + Math.cos(angle) * radius * distScale;
		const y = cy + Math.sin(angle) * radius * distScale + bob;
		const size = radius * sizeScale * (0.85 + 0.3 * Math.sin(local * Math.PI * 2));
		const alpha = 0.55 + 0.45 * Math.sin(local * Math.PI);
		// v2.9.39: love hearts float upward and fade, like
		// Messenger's own avatar effect, instead of bobbing
		// in place.
		if (effect.name === "love") drawHeart(ctx, x, y - local * 36, size, "#ff5c8a", alpha * (1 - local * 0.35));
		else if (effect.name === "cry") drawDrop(ctx, x, y + local * 26, size * 0.8, "#4da3ff", alpha);
		else if (effect.name === "laugh") drawLaughFace(ctx, x, y, size * 0.85, alpha);
		else drawEmber(ctx, x, y - local * 18, size, local, alpha);
	}
	if (effect.name === "anger") {
		// Crack lines across the ring, pulsing with the phase.
		ctx.save();
		ctx.strokeStyle = "#e63b2e";
		ctx.lineWidth = 4;
		ctx.globalAlpha = 0.5 + 0.5 * Math.abs(Math.sin(phase * Math.PI * 2));
		for (const a of [-2.2, -0.9, 0.6, 2.0]) {
			const x1 = cx + Math.cos(a) * radius * 0.82;
			const y1 = cy + Math.sin(a) * radius * 0.82;
			const x2 = cx + Math.cos(a + 0.18) * radius * 1.02;
			const y2 = cy + Math.sin(a + 0.18) * radius * 1.02;
			const x3 = cx + Math.cos(a - 0.1) * radius * 1.16;
			const y3 = cy + Math.sin(a - 0.1) * radius * 1.16;
			ctx.beginPath();
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			ctx.lineTo(x3, y3);
			ctx.stroke();
		}
		ctx.restore();
	}
}

function wrapBubbleText(ctx, text, maxWidth) {
	const words = String(text || "").split(/\s+/).filter(Boolean);
	const lines = [];
	let line = "";
	for (const word of words) {
		const test = line ? `${line} ${word}` : word;
		if (ctx.measureText(test).width > maxWidth && line) {
			lines.push(line);
			line = word;
		} else {
			line = test;
		}
	}
	if (line) lines.push(line);
	return lines;
}

function layoutAvatarCanvas(ctx, text) {
	const clean = String(text || "").trim();
	if (!clean) {
		return { width: CANVAS_WIDTH, height: 400, lines: [], truncated: false, avatarCy: 200, avatarR: 120 };
	}
	ctx.font = 'bold 30px "ZKAvatarFont", sans-serif';
	let lines = wrapBubbleText(ctx, clean, 316);
	const lineHeight = 37;
	const bubbleTop = 282;
	let height = bubbleTop + lines.length * lineHeight + 52;
	let truncated = false;
	if (height > MAX_CANVAS_HEIGHT) {
		const maxLines = Math.max(1, Math.floor((MAX_CANVAS_HEIGHT - bubbleTop - 52) / lineHeight));
		lines = lines.slice(0, maxLines);
		lines[lines.length - 1] = `${lines[lines.length - 1].replace(/\s*\S*$/, "")}…`;
		height = bubbleTop + lines.length * lineHeight + 52;
		truncated = true;
	}
	return { width: CANVAS_WIDTH, height, lines, truncated, avatarCy: 150, avatarR: 110, bubbleTop, lineHeight };
}

function drawAvatarFrame(ctx, img, effect, layout, phase) {
	const { width, height, avatarCy, avatarR } = layout;
	const cx = width / 2;
	ctx.clearRect(0, 0, width, height);

	// Soft halo behind the avatar.
	ctx.save();
	ctx.globalAlpha = 0.16 + 0.05 * Math.sin(phase * Math.PI * 2);
	ctx.fillStyle = effect.ring;
	ctx.beginPath();
	ctx.arc(cx, avatarCy, avatarR * 1.22, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();

	// Avatar photo, circular center-crop.
	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, avatarCy, avatarR, 0, Math.PI * 2);
	ctx.clip();
	const side = Math.min(img.width, img.height);
	const sx = (img.width - side) / 2;
	const sy = (img.height - side) / 2;
	ctx.drawImage(img, sx, sy, side, side, cx - avatarR, avatarCy - avatarR, avatarR * 2, avatarR * 2);
	ctx.restore();

	// Ring + decorations.
	ctx.save();
	ctx.strokeStyle = effect.ring;
	ctx.lineWidth = 7;
	ctx.beginPath();
	ctx.arc(cx, avatarCy, avatarR + 4, 0, Math.PI * 2);
	ctx.stroke();
	ctx.restore();
	drawDecorations(ctx, effect, cx, avatarCy, avatarR, phase);

	// Text bubble.
	if (layout.lines.length) {
		const bubbleX = 32;
		const bubbleW = width - 64;
		const bubbleH = layout.lines.length * layout.lineHeight + 30;
		ctx.save();
		roundRectPath(ctx, bubbleX, layout.bubbleTop, bubbleW, bubbleH, 22);
		ctx.fillStyle = effect.bubble;
		ctx.fill();
		ctx.fillStyle = "#ffffff";
		ctx.font = 'bold 30px "ZKAvatarFont", sans-serif';
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		layout.lines.forEach((line, i) => {
			ctx.fillText(line, cx, layout.bubbleTop + 15 + layout.lineHeight * (i + 0.5));
		});
		ctx.restore();
	}
}

function parseRiffChunks(buffer, start, end) {
	const chunks = [];
	let off = start;
	while (off + 8 <= end) {
		const type = buffer.toString("ascii", off, off + 4);
		const size = buffer.readUInt32LE(off + 4);
		if (off + 8 + size > end) break;
		chunks.push({ type, data: buffer.subarray(off + 8, off + 8 + size) });
		off += 8 + size + (size % 2);
	}
	return chunks;
}

/**
 * Frame bitstream chunks for one static WebP: the VP8L
 * chunk for lossless frames, or ALPH + VP8 for lossy
 * frames with alpha. Throws on anything else.
 */
function extractWebpFrameChunks(staticWebp) {
	if (!Buffer.isBuffer(staticWebp) || staticWebp.length < 20 ||
		staticWebp.toString("ascii", 0, 4) !== "RIFF" ||
		staticWebp.toString("ascii", 8, 12) !== "WEBP") {
		throw new Error("Static frame is not a WebP buffer");
	}
	const chunks = parseRiffChunks(staticWebp, 12, staticWebp.length);
	const vp8l = chunks.find((c) => c.type === "VP8L");
	if (vp8l) return [vp8l];
	const vp8 = chunks.find((c) => c.type === "VP8 ");
	if (vp8) {
		const alph = chunks.find((c) => c.type === "ALPH");
		return alph ? [alph, vp8] : [vp8];
	}
	throw new Error("Static WebP frame has no VP8/VP8L bitstream");
}

function riffChunk(type, data) {
	const header = Buffer.alloc(8);
	header.write(type, 0, 4, "ascii");
	header.writeUInt32LE(data.length, 4);
	const pad = data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
	return Buffer.concat([header, data, pad]);
}

function writeU24LE(value) {
	const b = Buffer.alloc(3);
	b[0] = value & 0xff;
	b[1] = (value >> 8) & 0xff;
	b[2] = (value >> 16) & 0xff;
	return b;
}

/**
 * Original animated-WebP muxer: VP8X (alpha + animation
 * flags, canvas size), ANIM (transparent background,
 * infinite loop), then one ANMF per frame (full-canvas,
 * replace blending so frames never ghost). Frame data is
 * the static frame's VP8L (or ALPH+VP8) subchunks.
 */
function muxAnimatedWebp(frameChunksList, { width, height, delayMs = FRAME_DELAY_MS } = {}) {
	if (!Array.isArray(frameChunksList) || !frameChunksList.length)
		throw new Error("muxAnimatedWebp needs at least one frame");
	const vp8x = Buffer.concat([
		Buffer.from([0x12, 0x00, 0x00, 0x00]), // alpha (0x10) + animation (0x02), reserved
		writeU24LE(Math.max(0, width - 1)),
		writeU24LE(Math.max(0, height - 1))
	]);
	const anim = Buffer.concat([
		Buffer.from([0x00, 0x00, 0x00, 0x00]), // BGRA background: transparent
		Buffer.from([0x00, 0x00]) // loop count 0 = forever
	]);
	const parts = [riffChunk("VP8X", vp8x), riffChunk("ANIM", anim)];
	for (const frameChunks of frameChunksList) {
		const header = Buffer.concat([
			writeU24LE(0), // frame X / 2
			writeU24LE(0), // frame Y / 2
			writeU24LE(Math.max(0, width - 1)),
			writeU24LE(Math.max(0, height - 1)),
			writeU24LE(Math.max(0, Math.min(delayMs, 0xffffff))),
			Buffer.from([0x02]) // blending: replace (no ghosting between frames)
		]);
		const body = Buffer.concat([header, ...frameChunks.map((c) => riffChunk(c.type, c.data))]);
		parts.push(riffChunk("ANMF", body));
	}
	const payload = Buffer.concat([Buffer.from("WEBP", "ascii"), ...parts]);
	const riffHeader = Buffer.alloc(8);
	riffHeader.write("RIFF", 0, 4, "ascii");
	riffHeader.writeUInt32LE(payload.length, 4);
	return Buffer.concat([riffHeader, payload]);
}

/**
 * Composite the animated avatar-effect WebP.
 * Resolves { buffer, width, height, frames, truncated }.
 */
async function buildAnimatedWebp(avatarBuffer, effectInput, text, opts = {}) {
	const effect = resolveAvatarEffect(effectInput && effectInput.name ? effectInput.name : effectInput);
	if (!effect) throw validationError("Unknown avatar effect");
	if (!Buffer.isBuffer(avatarBuffer) || !avatarBuffer.length)
		throw validationError("Avatar image buffer is required");
	const frames = Math.max(2, Math.min(Number(opts.frames) || FRAME_COUNT, 24));
	const delayMs = Math.max(20, Math.min(Number(opts.delayMs) || FRAME_DELAY_MS, 1000));
	return enqueueRender(async () => {
		let Canvas;
		let sharp;
		try {
			Canvas = require("canvas");
			sharp = require("sharp");
		} catch (_) {
			const err = new Error("Avatar compositing is unavailable on this host (canvas/sharp missing)");
			err.zkErrorClass = "unknown";
			throw err;
		}
		registerAvatarFont(Canvas);
		const img = await Canvas.loadImage(avatarBuffer);
		const probe = Canvas.createCanvas(CANVAS_WIDTH, 400);
		const layout = layoutAvatarCanvas(probe.getContext("2d"), text);
		const canvas = Canvas.createCanvas(layout.width, layout.height);
		const ctx = canvas.getContext("2d");
		const frameChunksList = [];
		for (let i = 0; i < frames; i++) {
			drawAvatarFrame(ctx, img, effect, layout, i / frames);
			// Raw pixels straight into sharp (no PNG round
			// trip) and a lossy VP8 encode: ~10x faster than
			// lossless on the small Render CPU, which keeps
			// _avt inside its reply budget. Alpha stays at
			// full quality so the transparent edges stay clean.
			const pixels = ctx.getImageData(0, 0, layout.width, layout.height);
			const staticWebp = await sharp(Buffer.from(pixels.data), {
				raw: { width: layout.width, height: layout.height, channels: 4 }
			}).webp({ quality: 88, alphaQuality: 100, effort: 3 }).toBuffer();
			frameChunksList.push(extractWebpFrameChunks(staticWebp));
			await yieldToLoop();
		}
		const buffer = muxAnimatedWebp(frameChunksList, {
			width: layout.width,
			height: layout.height,
			delayMs
		});
		return {
			buffer,
			width: layout.width,
			height: layout.height,
			frames,
			truncated: layout.truncated
		};
	});
}

// ---------- Lightspeed send payload ----------

/**
 * Label-46 avatar send payload. send_type 9 / source
 * 65556 is the captured avatar presentation pair (see
 * header); text stays null unless the bubble truncated,
 * in which case the full text rides as the body so
 * nothing is lost.
 */
function buildAvatarLsPayload(attachmentId, threadID, { otid, text, truncated, replyToMessage } = {}) {
	const payload = {
		thread_id: String(threadID),
		otid: String(otid || generateOtid()),
		source: AVATAR_SOURCE,
		send_type: SEND_TYPE_AVATAR,
		sync_group: 1,
		attachment_fbids: [String(attachmentId)],
		text: truncated && text ? String(text) : null,
		initiating_source: 0,
		skip_url_preview_gen: 1,
		text_has_links: 0,
		multitab_env: 0,
		metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
	};
	if (replyToMessage) {
		payload.reply_metadata = {
			reply_source_id: String(replyToMessage),
			reply_source_type: 1,
			reply_type: 0
		};
	}
	return payload;
}

function buildAvatarLsTask(attachmentId, threadID, opts = {}) {
	const otid = String(opts.otid || generateOtid());
	const payload = buildAvatarLsPayload(attachmentId, threadID, { ...opts, otid });
	return {
		otid,
		lsTaskOpts: {
			taskType: "send_message_mqtt",
			versionId: LS_SEND_VERSION_ID,
			tasks: [{
				label: LS_SEND_LABEL,
				payload: JSON.stringify(payload),
				queue_name: String(threadID),
				task_id: LS_SEND_TASK_ID,
				failure_count: null
			}]
		}
	};
}

function extractUploadId(uploaded) {
	const found = [];
	const seen = new Set();
	(function walk(node, depth) {
		if (!node || typeof node !== "object" || depth > 5 || seen.has(node)) return;
		seen.add(node);
		if (Array.isArray(node)) {
			for (const item of node) walk(item, depth + 1);
			return;
		}
		const keys = [
			["image_id", "image"], ["gif_id", "image"], ["video_id", "video"],
			["audio_id", "audio"], ["file_id", "file"], ["fbid", "file"],
			["attachmentID", "file"], ["attachment_id", "file"],
			["ID", "file"], ["id", "file"]
		];
		for (const [key, kind] of keys) {
			const value = node[key];
			if (value != null && String(value).trim() !== "" && /^\d+$/.test(String(value).trim())) {
				found.push({ id: String(value).trim(), kind: node.kind || kind });
			}
		}
		for (const value of Object.values(node)) walk(value, depth + 1);
	})(uploaded, 0);
	if (!found.length) return null;
	return found.find((f) => f.kind === "image") || found[0];
}

// ---------- engine core ----------

function createAvatarEffect(session, http, graphql, sender, deps = {}) {
	void http;
	void graphql;
	const fetchImpl = deps.fetchImpl || null;
	const lsTask = typeof deps.lsTask === "function" ? deps.lsTask : null;
	const sendAvatarNative = typeof deps.sendAvatarNative === "function" ? deps.sendAvatarNative : null;
	const verifySent = typeof deps.verifySent === "function" ? deps.verifySent : null;
	// v2.9.39: history scan fallback. A native LS send can
	// be accepted by Facebook while its ack is unusable
	// (the former nx engine rejects when its ack extraction finds no ids
	// at the expected step positions), and the landed
	// message id is then unknown. scanSent(threadID,
	// sinceMs) looks for a recent bot-sent message with a
	// renderable attachment and resolves { messageID } or
	// null — it never throws into the send path.
	const scanSent = typeof deps.scanSent === "function" ? deps.scanSent : null;
	const buildWebp = typeof deps.buildWebp === "function" ? deps.buildWebp : buildAnimatedWebp;
	const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
	const alog = (line) => { try { log(`[ZK Avatar] ${line}`); } catch (_) { /* logging must never break a send */ } };
	const verifyDelayMs = Number(deps.verifyDelayMs) >= 0 ? Number(deps.verifyDelayMs) : 1500;
	const cacheTtlMs = Number(deps.avatarCacheTtlMs) >= 0 ? Number(deps.avatarCacheTtlMs) : AVATAR_CACHE_TTL_MS;

	let avatarCache = null; // { userID, url, buffer, at }

	function currentUserID() {
		if (typeof deps.getCurrentUserID === "function") {
			try {
				const id = deps.getCurrentUserID();
				if (id != null && String(id) !== "") return String(id);
			} catch (_) { /* fall through */ }
		}
		if (session && typeof session.getCurrentUserID === "function") {
			try {
				const id = session.getCurrentUserID();
				if (id != null && String(id) !== "") return String(id);
			} catch (_) { /* fall through */ }
		}
		if (session && session.userID != null) return String(session.userID);
		return "";
	}

	async function fetchBotAvatar() {
		const userID = currentUserID();
		if (!userID) {
			const err = new Error("Bot account id is unavailable for avatar lookup");
			err.zkErrorClass = "unknown";
			throw err;
		}
		const getUserInfo = typeof deps.getUserInfo === "function"
			? deps.getUserInfo
			: sender && typeof sender.getUserInfo === "function"
				? sender.getUserInfo
				: null;
		if (!getUserInfo) {
			const err = new Error("getUserInfo is unavailable for avatar lookup");
			err.zkErrorClass = "unknown";
			throw err;
		}
		let info;
		try {
			info = await getUserInfo(userID);
		} catch (err) {
			throw classifiedError(err);
		}
		const url = avatarUrlFromUserInfo(info, userID);
		if (!url || urlLooksLikeDefaultSilhouette(url)) {
			alog(`pic=missing user=${userID}`);
			throw noPicError();
		}
		if (avatarCache && avatarCache.userID === userID && avatarCache.url === url &&
			Date.now() - avatarCache.at < cacheTtlMs) {
			alog("pic=ok source=cache");
			return avatarCache.buffer;
		}
		const buffer = await fetchAvatarBuffer(url, fetchImpl);
		if (await looksLikeDefaultSilhouette(buffer)) {
			alog(`pic=default-silhouette user=${userID} generated=${isGeneratedPictureUrl(url) ? "yes" : "no"}`);
			throw noPicError();
		}
		avatarCache = { userID, url, buffer, at: Date.now() };
		alog(`pic=ok source=${isGeneratedPictureUrl(url) ? "generated" : "profile"} bytes=${buffer.length}`);
		return buffer;
	}

	async function verifyVisible(threadID, messageID, stage) {
		if (!verifySent || !messageID) return null;
		for (let attempt = 0; attempt < 2; attempt++) {
			if (attempt > 0 && verifyDelayMs > 0)
				await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
			let verdict;
			try {
				verdict = await withTimeout(verifySent(String(threadID), String(messageID)), 6000, "Avatar send verify");
			} catch (err) {
				alog(`${stage} verify unavailable reason=${errorText(err).slice(0, 80)}`);
				return null;
			}
			if (verdict === true) {
				alog(`${stage} verify=visible messageID=${messageID}`);
				return true;
			}
			if (verdict === null) {
				alog(`${stage} verify=unavailable messageID=${messageID}`);
				return null;
			}
			alog(`${stage} verify=not-visible attempt=${attempt + 1} messageID=${messageID}`);
		}
		return false;
	}

	function notVisibleError(stage) {
		const err = new Error(`Avatar ${stage} acked but not visible in thread`);
		err.zkErrorClass = "network";
		err.code = "ZK_NOT_VISIBLE";
		return err;
	}

	// v2.9.39: scan thread history for the landed native
	// message when the ack carried no usable id or the
	// by-id verify came back negative. Two attempts with
	// the verify delay between them (history can lag the
	// ack by a beat). Resolves { messageID } or null.
	async function scanLanded(threadID, sinceMs) {
		if (!scanSent) return null;
		for (let attempt = 0; attempt < 2; attempt++) {
			if (attempt > 0 && verifyDelayMs > 0)
				await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
			let hit = null;
			try {
				hit = await withTimeout(scanSent(String(threadID), sinceMs), 6000, "Avatar send scan");
			} catch (err) {
				alog(`native scan unavailable reason=${errorText(err).slice(0, 80)}`);
				return null;
			}
			if (hit && hit.messageID) {
				alog(`native wire=ls-avatar verify=scan-visible messageID=${hit.messageID}`);
				return hit;
			}
			alog(`native scan miss attempt=${attempt + 1}`);
		}
		return null;
	}

	async function sendNative(attachmentId, threadID, opts) {
		if (lsTask) {
			const startedAt = Date.now();
			const { otid, lsTaskOpts } = buildAvatarLsTask(attachmentId, threadID, opts);
			let ack;
			try {
				ack = await withTimeout(lsTask(lsTaskOpts), LS_TASK_TIMEOUT_MS, "Avatar LS task");
			} catch (err) {
				if (isSessionDead(err) || isRateLimited(err)) throw err;
				// v2.9.39: an unusable/rejected ack does not
				// prove the send failed — Facebook may have
				// accepted it (the former nx engine rejects when its ack
				// extraction finds no ids). Scan history
				// before giving up on the native shape, so
				// a landed native effect is never duplicated
				// by the attachment fallback.
				alog(`native ack FAIL reason=${errorText(err).slice(0, 80)} — scanning history`);
				const hit = await scanLanded(threadID, startedAt);
				if (hit) {
					return {
						threadID: String(threadID),
						messageID: String(hit.messageID),
						timestamp: Date.now(),
						via: "avatar-ls",
						verified: true
					};
				}
				throw err;
			}
			const ackMessageID = ack && (ack.messageID || ack.messageId || ack.mid);
			const messageID = ackMessageID || otid;
			alog(`native ack messageID=${messageID} ackId=${ackMessageID ? "real" : "otid-fallback"} wire=ls-avatar send_type=${SEND_TYPE_AVATAR}`);
			const verdict = await verifyVisible(threadID, messageID, "native");
			if (verdict === true) {
				alog(`native wire=ls-avatar verify=visible messageID=${messageID}`);
			} else if (verdict === false) {
				// By-id verify negative: the ack id may be
				// an otid (history keys on mid.$ ids) or the
				// landed attachment may format as an
				// unknown type. Scan before falling back.
				alog(`native wire=ls-avatar verify=invisible messageID=${messageID} — scanning history`);
				const hit = await scanLanded(threadID, startedAt);
				if (hit) {
					return {
						threadID: String(threadID),
						messageID: String(hit.messageID),
						timestamp: Date.now(),
						via: "avatar-ls",
						verified: true
					};
				}
				throw notVisibleError("native");
			} else {
				alog(`native wire=ls-avatar verify=unavailable messageID=${messageID}`);
			}
			return {
				threadID: String(threadID),
				messageID: String(messageID),
				timestamp: Date.now(),
				via: "avatar-ls",
				verified: verdict === true
			};
		}
		if (sendAvatarNative) {
			const startedAt = Date.now();
			let result;
			try {
				result = await sendAvatarNative({
					attachmentId: String(attachmentId),
					threadID: String(threadID),
					text: opts.truncated && opts.text ? String(opts.text) : "",
					replyToMessage: opts.replyToMessage || null,
					isSingleUser: opts.isSingleUser
				});
			} catch (err) {
				if (isSessionDead(err) || isRateLimited(err)) throw err;
				alog(`native ack FAIL reason=${errorText(err).slice(0, 80)} — scanning history`);
				const hit = await scanLanded(threadID, startedAt);
				if (hit) {
					return {
						threadID: String(threadID),
						messageID: String(hit.messageID),
						timestamp: Date.now(),
						via: "avatar-zk-mqtt",
						verified: true
					};
				}
				throw err;
			}
			const messageID = result && result.messageID;
			alog(`native ack messageID=${messageID || "?"} wire=zk-mqtt-avatar send_type=${SEND_TYPE_AVATAR}`);
			const verdict = await verifyVisible(threadID, messageID, "native");
			if (verdict === true) {
				alog(`native wire=zk-mqtt-avatar verify=visible messageID=${messageID}`);
			} else if (verdict === false) {
				alog(`native wire=zk-mqtt-avatar verify=invisible messageID=${messageID} — scanning history`);
				const hit = await scanLanded(threadID, startedAt);
				if (hit) {
					return {
						threadID: String(threadID),
						messageID: String(hit.messageID),
						timestamp: Date.now(),
						via: "avatar-zk-mqtt",
						verified: true
					};
				}
				throw notVisibleError("native");
			} else {
				alog(`native wire=zk-mqtt-avatar verify=unavailable messageID=${messageID || "?"}`);
			}
			return {
				...result,
				threadID: String(threadID),
				messageID: messageID ? String(messageID) : messageID,
				via: "avatar-zk-mqtt",
				verified: verdict === true
			};
		}
		return null;
	}

	async function sendAvatarEffectImpl(effectInput, threadID, opts = {}) {
		const effect = resolveAvatarEffect(
			effectInput && typeof effectInput === "object" ? (effectInput.name || effectInput.effect) : effectInput
		);
		if (!effect) {
			throw validationError(
				`Unknown avatar effect. Use one of: ${AVATAR_EFFECTS.map((e) => e.name).join(", ")}`
			);
		}
		if (threadID == null || String(threadID).trim() === "")
			throw validationError("Please pass a threadID to send the avatar effect to");
		const tid = String(threadID);
		const text = String(opts.text != null ? opts.text : (opts.body || "")).trim().slice(0, 500);
		// v2.9.96: nativeOnly callers (true-native tests)
		// must never receive the composited lookalike —
		// fail honestly until a SelfieSticker capture
		// exists (nativeEffects.sendAvatarNative).
		// v2.9.99 (ZK Zihad: "shudu native gula thakbe" —
		// only native features stay): compositing is OFF
		// by default on every surface. The composited
		// WebP path below runs only for an explicit
		// internal allowCompositing opt-in (research);
		// public callers get the honest capture error.
		if (opts.allowCompositing !== true) {
			const err = new Error(
				"Native avatar effect needs a captured SelfieSticker; compositing is not native rendering"
			);
			err.code = "ZK_NATIVE_NEEDS_CAPTURE";
			err.zkErrorClass = "validation";
			throw err;
		}
		alog(`send start effect=${effect.name} text=${text ? "yes" : "no"}`);

		const avatarBuffer = await fetchBotAvatar();

		let built;
		try {
			built = await buildWebp(avatarBuffer, effect, text, opts);
		} catch (err) {
			if (isSessionDead(err) || isRateLimited(err)) throw err;
			alog(`composite FAIL reason=${errorText(err).slice(0, 80)} — text effect fallback`);
			return sendTextEffectFallback(effect, tid, text, opts);
		}
		alog(`composite ok frames=${built.frames} size=${built.width}x${built.height} bytes=${built.buffer.length} truncated=${built.truncated ? "yes" : "no"}`);

		if (!sender || typeof sender.uploadAttachment !== "function" || typeof sender.sendMessage !== "function") {
			const err = new Error("Sender unavailable for avatar effect send");
			err.zkErrorClass = "network";
			throw err;
		}

		let upload;
		try {
			upload = extractUploadId(await sender.uploadAttachment({
				buffer: built.buffer,
				filename: "zk-avatar.webp",
				contentType: "image/webp"
			}));
		} catch (err) {
			if (isSessionDead(err) || isRateLimited(err)) throw err;
			alog(`upload FAIL reason=${errorText(err).slice(0, 80)} — text effect fallback`);
			return sendTextEffectFallback(effect, tid, text, opts);
		}
		if (!upload || !upload.id) {
			alog("upload FAIL reason=no-attachment-id — text effect fallback");
			return sendTextEffectFallback(effect, tid, text, opts);
		}
		alog(`upload ok kind=${upload.kind}`);

		const nativeOpts = {
			text,
			truncated: built.truncated,
			replyToMessage: opts.replyToMessage || null,
			isSingleUser: opts.isSingleUser
		};
		try {
			const native = await sendNative(upload.id, tid, nativeOpts);
			if (native) return { ...native, effect: effect.name, truncated: built.truncated };
			alog("native unavailable (no lsTask/native transport) — attachment fallback");
		} catch (err) {
			if (isSessionDead(err) || isRateLimited(err)) throw err;
			alog(`native FAIL reason=${errorText(err).slice(0, 80)} — attachment fallback`);
		}

		// Attachment fallback: the same animated WebP as a
		// normal media send (Messenger plays it inline).
		try {
			const result = await sender.sendMessage(
				{ body: built.truncated ? text : "", attachment: built.buffer },
				tid,
				null,
				opts.replyToMessage || null,
				opts.isSingleUser
			);
			alog(`attachment ack messageID=${(result && result.messageID) || "?"}`);
			const verdict = await verifyVisible(tid, result && result.messageID, "attachment");
			if (verdict === false) throw notVisibleError("attachment");
			return {
				...result,
				threadID: tid,
				effect: effect.name,
				via: "avatar-attachment",
				verified: verdict === true,
				truncated: built.truncated
			};
		} catch (err) {
			if (isSessionDead(err) || isRateLimited(err)) throw err;
			alog(`attachment FAIL reason=${errorText(err).slice(0, 80)} — text effect fallback`);
		}
		return sendTextEffectFallback(effect, tid, text, opts);
	}

	async function sendTextEffectFallback(effect, threadID, text, opts) {
		const result = await sender.sendMessage(
			{ body: text || effect.emoji, effect: effect.fallbackTextEffect },
			threadID,
			null,
			opts.replyToMessage || null,
			opts.isSingleUser
		);
		alog(`text-fallback sent effect=${effect.fallbackTextEffect} messageID=${(result && result.messageID) || "?"}`);
		return {
			...result,
			threadID: String(threadID),
			effect: effect.name,
			via: "avatar-text-fallback",
			verified: false
		};
	}

	function sendAvatarEffect(effect, threadID, opts, callback) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}
		return dual(
			sendAvatarEffectImpl(effect, threadID, opts || {}).catch((e) => { throw classifiedError(e); }),
			callback
		);
	}

	return {
		sendAvatarEffect,
		listAvatarEffects,
		resolveAvatarEffect
	};
}

module.exports = {
	createAvatarEffect,
	AVATAR_EFFECTS,
	resolveAvatarEffect,
	listAvatarEffects,
	avatarUrlFromUserInfo,
	isGeneratedPictureUrl,
	urlLooksLikeDefaultSilhouette,
	looksLikeDefaultSilhouette,
	fetchAvatarBuffer,
	buildAnimatedWebp,
	muxAnimatedWebp,
	extractWebpFrameChunks,
	buildAvatarLsPayload,
	buildAvatarLsTask,
	extractUploadId,
	NO_PIC_MESSAGE,
	SEND_TYPE_AVATAR,
	AVATAR_SOURCE,
	LS_SEND_LABEL,
	FRAME_COUNT,
	FRAME_DELAY_MS
};
