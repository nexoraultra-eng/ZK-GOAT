"use strict";

/**
 * ZK FCA — true Messenger avatar effects (original, by ZK Zihad, v2.9.5)
 *
 * Research finding (2026-12-18): Messenger avatar effects have NO
 * numeric text_effect_id. fca-nx's AVATAR_* ids 1000-1003 are
 * flagged unverified in its own source and produced no animation
 * live; no public source (Nexus-FCA, mautrix-meta/Lightspeed,
 * taha-fca) documents avatar wire ids. A real avatar effect
 * arrives as a transparent animated 400x400 WebP attachment with
 * an empty body: the Messenger app composites the sender's
 * avatar, animated style decorations and a text bubble on-device
 * (community-captured send_type 9 / source 65556). Server-side
 * proxy FCAs (neokex-fca — a malicious session proxy, never used
 * here) do the same compositing on their server.
 *
 * So ZK FCA composites it locally: canvas renders the bot avatar
 * + per-style animated decorations + the message text in a
 * style-colored bubble across 12 frames, sharp encodes each
 * frame to WebP, and a small original muxer wraps the frames
 * into one animated WebP (VP8X + ANIM + ANMF). The send layers
 * (zk-fca/send.js, zkEngine nx adapter) upload it as the
 * message attachment; the verified text effect remains only as
 * a failure fallback.
 */

const { resolveEffectInfo } = require("./zkTextEffects");

const WIDTH = 400;
const MIN_HEIGHT = 400;
const MAX_HEIGHT = 820;
const FRAMES = 12;
const FRAME_DELAY_MS = 90;
const MAX_WEBP_BYTES = 8 * 1024 * 1024;
const AVATAR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const AVATAR_CACHE_MAX = 20;

const STYLES = Object.freeze({
  love: { bubble: "#ff5d8f", ring: "#ff8fab", accent: "#ffb3c6", deco: "hearts" },
  anger: { bubble: "#d7263d", ring: "#ff5964", accent: "#ffb703", deco: "embers" },
  laugh: { bubble: "#f59e0b", ring: "#fbbf24", accent: "#fde68a", deco: "laughs" },
  cry: { bubble: "#3b82f6", ring: "#60a5fa", accent: "#bfdbfe", deco: "drops" }
});

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

// Deterministic PRNG so a given effect+text always renders the
// same decoration layout (stable across retries and tests).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(text) {
  let h = 2166136261;
  const s = String(text || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------- animated WebP muxer (original) ----------

function readChunks(buf) {
  const out = [];
  let off = 12;
  while (off + 8 <= buf.length) {
    const tag = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    out.push({ tag, data: buf.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size % 2);
  }
  return out;
}

function writeChunk(tag, data) {
  const header = Buffer.alloc(8);
  header.write(tag, 0, "ascii");
  header.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}

function u24le(n) {
  const b = Buffer.alloc(3);
  b[0] = n & 255;
  b[1] = (n >> 8) & 255;
  b[2] = (n >> 16) & 255;
  return b;
}

/**
 * Wrap single-frame WebP buffers (as produced by sharp/libwebp)
 * into one animated WebP: VP8X (alpha+animation flags) + ANIM
 * (transparent background, loop forever) + one ANMF per frame
 * carrying that frame's ALPH/VP8 bitstream, disposed to the
 * transparent background each frame so decorations never smear.
 */
function muxAnimatedWebp(frameWebps, { width, height, delayMs }) {
  const frameDatas = frameWebps.map((webp) => {
    const parts = readChunks(webp)
      .filter((c) => c.tag === "ALPH" || c.tag === "VP8 " || c.tag === "VP8L")
      .map((c) => writeChunk(c.tag, c.data));
    if (!parts.length) throw new Error("frame WebP has no VP8 bitstream");
    return Buffer.concat(parts);
  });
  // VP8X flags byte: alpha (0x10) | animation (0x02).
  const vp8x = Buffer.concat([Buffer.from([0x12, 0, 0, 0]), u24le(width - 1), u24le(height - 1)]);
  const anim = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from([0, 0])]);
  const anmfs = frameDatas.map((data) => {
    const header = Buffer.concat([
      u24le(0), u24le(0), u24le(width - 1), u24le(height - 1), u24le(delayMs),
      Buffer.from([1]) // disposal: restore to background color
    ]);
    return writeChunk("ANMF", Buffer.concat([header, data]));
  });
  const body = Buffer.concat([
    Buffer.from("WEBP", "ascii"),
    writeChunk("VP8X", vp8x),
    writeChunk("ANIM", anim),
    ...anmfs
  ]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function isAnimatedWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 21) return false;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WEBP")
    return false;
  return readChunks(buffer).some((c) => c.tag === "ANIM");
}

// ---------- avatar image fetch (cached) ----------

const avatarCache = new Map();

function looksLikeImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return true; // JPEG
  if (buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") return true;
  if (buffer.toString("ascii", 0, 4) === "GIF8") return true;
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP")
    return true;
  return false;
}

async function fetchAvatarBuffer(userID, opts = {}) {
  const id = userID == null ? "" : String(userID);
  if (!id) return null;
  const cached = avatarCache.get(id);
  if (cached && Date.now() - cached.at < AVATAR_CACHE_TTL_MS) return cached.buffer;
  const fetchImpl = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return null;
  const timeoutMs = opts.timeoutMs || 8000;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof timer.unref === "function") timer.unref();
  try {
    const url = `https://graph.facebook.com/${encodeURIComponent(id)}/picture?type=large&width=720&height=720`;
    const res = await fetchImpl(url, {
      headers: { "User-Agent": "ZKBot/2.9" },
      redirect: "follow",
      signal: controller ? controller.signal : undefined
    });
    if (!res || !res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!looksLikeImage(buffer)) return null;
    if (avatarCache.size >= AVATAR_CACHE_MAX) avatarCache.clear();
    avatarCache.set(id, { buffer, at: Date.now() });
    return buffer;
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------- frame rendering ----------

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function heartPath(ctx, cx, cy, size) {
  const s = size / 32;
  ctx.beginPath();
  ctx.moveTo(cx, cy + 10 * s);
  ctx.bezierCurveTo(cx - 18 * s, cy - 4 * s, cx - 10 * s, cy - 16 * s, cx, cy - 7 * s);
  ctx.bezierCurveTo(cx + 10 * s, cy - 16 * s, cx + 18 * s, cy - 4 * s, cx, cy + 10 * s);
  ctx.closePath();
}

function laughFace(ctx, cx, cy, r, tilt) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.fillStyle = "#ffd93d";
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#8a6d00";
  ctx.lineWidth = Math.max(1.5, r * 0.08);
  // Closed laughing eyes (arcs).
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(side * r * 0.38, -r * 0.18, r * 0.16, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
  }
  // Open laughing mouth.
  ctx.fillStyle = "#7c2d12";
  ctx.beginPath();
  ctx.arc(0, r * 0.18, r * 0.42, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function dropPath(ctx, cx, cy, size) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - size);
  ctx.bezierCurveTo(cx + size * 0.7, cy - size * 0.1, cx + size * 0.55, cy + size * 0.6, cx, cy + size * 0.75);
  ctx.bezierCurveTo(cx - size * 0.55, cy + size * 0.6, cx - size * 0.7, cy - size * 0.1, cx, cy - size);
  ctx.closePath();
}

function drawDecorations(ctx, style, items, t, height) {
  for (const item of items) {
    const phase = (t + item.phase) % 1;
    ctx.save();
    if (style.deco === "hearts") {
      const y = height - phase * (height + 60);
      const x = item.x + Math.sin((phase * 4 + item.phase) * Math.PI) * 10;
      ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.95;
      ctx.fillStyle = item.alt ? style.accent : style.ring;
      heartPath(ctx, x, y, item.size);
      ctx.fill();
    } else if (style.deco === "embers") {
      const y = height - phase * (height + 40);
      const x = item.x + Math.sin(phase * 9 + item.phase * 6) * 8;
      ctx.globalAlpha = (1 - phase) * 0.95;
      ctx.fillStyle = item.alt ? style.accent : style.ring;
      ctx.beginPath();
      ctx.arc(x, y, item.size * 0.16 * (1 - phase * 0.5), 0, Math.PI * 2);
      ctx.fill();
    } else if (style.deco === "laughs") {
      const bounce = Math.abs(Math.sin((t * 2 + item.phase) * Math.PI)) * 26;
      const y = item.y - bounce;
      ctx.globalAlpha = 0.95;
      laughFace(ctx, item.x, y, item.size * 0.55, Math.sin((t + item.phase) * Math.PI * 2) * 0.18);
    } else if (style.deco === "drops") {
      const y = phase * (height + 40) - 20;
      ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.9;
      ctx.fillStyle = item.alt ? style.accent : style.ring;
      dropPath(ctx, item.x, y, item.size * 0.5);
      ctx.fill();
    }
    ctx.restore();
  }
  if (style.deco === "embers") {
    // Crack lines radiating from the avatar ring, pulsing.
    ctx.save();
    ctx.strokeStyle = style.ring;
    ctx.globalAlpha = 0.35 + 0.3 * Math.abs(Math.sin(t * Math.PI * 2));
    ctx.lineWidth = 2.5;
    const cx = WIDTH / 2;
    const cy = 112;
    for (let i = 0; i < 7; i++) {
      const angle = (i / 7) * Math.PI * 2 + 0.4;
      const r0 = 84;
      const r1 = 108 + (i % 3) * 14;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
      ctx.lineTo(
        cx + Math.cos(angle + 0.16) * ((r0 + r1) / 2),
        cy + Math.sin(angle + 0.16) * ((r0 + r1) / 2)
      );
      ctx.lineTo(cx + Math.cos(angle - 0.08) * r1, cy + Math.sin(angle - 0.08) * r1);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function wrapBubbleText(ctx, text, maxWidth) {
  const lines = [];
  for (const rawLine of String(text || "").split("\n")) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        // Hard-split a single word wider than the bubble.
        if (!line && ctx.measureText(word).width > maxWidth) {
          let chunk = "";
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
        } else {
          line = test;
        }
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.length ? lines : [""];
}

function fitBubbleText(ctx, text) {
  const maxWidth = WIDTH - 80;
  const bubbleTop = 228;
  const fontSizes = [44, 40, 36, 32, 28, 24, 21, 18];
  for (const size of fontSizes) {
    ctx.font = `bold ${size}px sans-serif`;
    const lines = wrapBubbleText(ctx, text, maxWidth);
    const lineHeight = Math.round(size * 1.28);
    const height = Math.max(MIN_HEIGHT, bubbleTop + lines.length * lineHeight + 52);
    if (height <= MAX_HEIGHT) {
      return { lines, fontSize: size, lineHeight, height, truncated: false };
    }
  }
  const size = 18;
  ctx.font = `bold ${size}px sans-serif`;
  const lineHeight = Math.round(size * 1.28);
  const maxLines = Math.max(1, Math.floor((MAX_HEIGHT - bubbleTop - 52) / lineHeight));
  const all = wrapBubbleText(ctx, text, maxWidth);
  const lines = all.slice(0, maxLines);
  if (all.length > maxLines && lines.length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].replace(/\s*\S*$/, "")}…`;
  }
  return { lines, fontSize: size, lineHeight, height: MAX_HEIGHT, truncated: all.length > maxLines };
}

function drawAvatar(ctx, avatarImage, style, t) {
  const cx = WIDTH / 2;
  const cy = 112;
  const pulse = 1 + 0.025 * Math.sin(t * Math.PI * 4);
  const r = 72 * pulse;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImage) {
    const side = Math.min(avatarImage.width, avatarImage.height);
    const sx = (avatarImage.width - side) / 2;
    const sy = (avatarImage.height - side) / 2;
    ctx.drawImage(avatarImage, sx, sy, side, side, cx - r, cy - r, r * 2, r * 2);
  } else {
    const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    grad.addColorStop(0, style.ring);
    grad.addColorStop(1, style.bubble);
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.round(r * 0.62)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("ZK", cx, cy + 2);
  }
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = style.ring;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawBubble(ctx, style, fitted) {
  const bubbleTop = 228;
  const x = 20;
  const w = WIDTH - 40;
  const h = fitted.lines.length * fitted.lineHeight + 36;
  ctx.save();
  // Tail pointing up at the avatar.
  ctx.fillStyle = style.bubble;
  ctx.beginPath();
  ctx.moveTo(WIDTH / 2 - 16, bubbleTop + 4);
  ctx.lineTo(WIDTH / 2 + 16, bubbleTop + 4);
  ctx.lineTo(WIDTH / 2, bubbleTop - 18);
  ctx.closePath();
  ctx.fill();
  roundRectPath(ctx, x, bubbleTop, w, h, 22);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `bold ${fitted.fontSize}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  fitted.lines.forEach((line, i) => {
    ctx.fillText(line, WIDTH / 2, bubbleTop + 18 + i * fitted.lineHeight);
  });
  ctx.restore();
}

/**
 * Build the animated WebP for one avatar effect. Returns
 * { buffer, width, height, frames, truncated, style, effect }
 * or null when canvas/sharp are unavailable or rendering fails
 * (callers then fall back to the verified text effect — the
 * message itself is never lost). `truncated` means the bubble
 * could not hold the full text, so the send layer should keep
 * the original text as the message body/caption.
 */
async function buildAvatarEffectWebp(args = {}) {
  const deps = args.deps || {};
  try {
    const info = args.effect ? resolveEffectInfo(args.effect) : null;
    const styleKey = args.style || (info && info.style) || "love";
    const style = STYLES[styleKey] || STYLES.love;
    const text = args.text == null ? "" : String(args.text);

    let Canvas = deps.canvasImpl || null;
    if (!Canvas) {
      try { Canvas = require("canvas"); } catch (_) { return null; }
    }
    let sharp = deps.sharpImpl || null;
    if (!sharp) {
      try { sharp = require("sharp"); } catch (_) { return null; }
    }

    let avatarBuffer = args.avatarBuffer || null;
    if (!avatarBuffer && args.userID) {
      avatarBuffer = await fetchAvatarBuffer(args.userID, { fetchImpl: deps.fetchImpl });
    }
    let avatarImage = null;
    if (avatarBuffer) {
      try { avatarImage = await Canvas.loadImage(avatarBuffer); } catch (_) { avatarImage = null; }
    }

    const measureCanvas = Canvas.createCanvas(WIDTH, MIN_HEIGHT);
    const fitted = fitBubbleText(measureCanvas.getContext("2d"), text || (info ? info.emoji : ""));
    const height = fitted.height;

    const rand = mulberry32(hashSeed(`${styleKey}:${text}`));
    const items = [];
    for (let i = 0; i < 14; i++) {
      items.push({
        x: 24 + rand() * (WIDTH - 48),
        y: 30 + rand() * 170,
        phase: rand(),
        size: 18 + rand() * 26,
        alt: rand() > 0.5
      });
    }

    const frameWebps = [];
    for (let f = 0; f < FRAMES; f++) {
      await yieldToLoop();
      const canvas = Canvas.createCanvas(WIDTH, height);
      const ctx = canvas.getContext("2d");
      const t = f / FRAMES;
      drawDecorations(ctx, style, items, t, height);
      drawAvatar(ctx, avatarImage, style, t);
      drawBubble(ctx, style, fitted);
      const png = await new Promise((resolve, reject) => {
        canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/png");
      });
      const webp = await sharp(png).webp({ quality: 82, alphaQuality: 90, effort: 4 }).toBuffer();
      frameWebps.push(webp);
    }

    let buffer = muxAnimatedWebp(frameWebps, { width: WIDTH, height, delayMs: FRAME_DELAY_MS });
    if (buffer.length > MAX_WEBP_BYTES) {
      const smaller = [];
      for (const webp of frameWebps) {
        smaller.push(await sharp(webp).webp({ quality: 55, alphaQuality: 70, effort: 4 }).toBuffer());
      }
      buffer = muxAnimatedWebp(smaller, { width: WIDTH, height, delayMs: FRAME_DELAY_MS });
      if (buffer.length > MAX_WEBP_BYTES) return null;
    }
    if (!isAnimatedWebp(buffer)) return null;
    return {
      buffer,
      width: WIDTH,
      height,
      frames: FRAMES,
      truncated: fitted.truncated,
      style: styleKey,
      effect: info ? info.name : `avatar_${styleKey}`
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  STYLES,
  WIDTH,
  FRAMES,
  FRAME_DELAY_MS,
  buildAvatarEffectWebp,
  fetchAvatarBuffer,
  muxAnimatedWebp,
  isAnimatedWebp,
  _avatarCache: avatarCache
};
