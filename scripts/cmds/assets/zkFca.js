"use strict";

/**
 * FCA ZK helper — by ZK Zihad
 * Messenger send effects, stickers, human-like typing delay,
 * music cover sticker cards and session safety helpers for ZK Bot.
 */

const fs = require("fs-extra");
const path = require("path");

// FCA ZK hardening: shared error classification lives in the FCA layer
// so send/listen/script paths all classify identically. The fallback
// stub keeps this helper loadable even if the FCA file moves.
let zkErrors;
try {
  zkErrors = require(path.join(__dirname, "..", "..", "..", "fb-chat-api", "src", "zkErrors.js"));
} catch (_) {
  zkErrors = {
    classifyError: () => ({ class: "unknown", retryable: false, message: "Unexpected error" }),
    validateAttachments: () => ({ ok: true }),
    ATTACHMENT_LIMITS: { audio: 26 * 1024 * 1024, video: 83 * 1024 * 1024, image: 25 * 1024 * 1024, file: 25 * 1024 * 1024 },
    getSessionState: () => ({ state: "unknown", errorClass: null }),
    setSessionState: () => {}
  };
}

const classifyError = zkErrors.classifyError;

// v2.8.0: the effect catalog lives in fb-chat-api/src/
// zkTextEffects.js (single source of truth for ids, kinds
// and honest verified/fallback mapping). This helper mirrors
// it for command-layer use.
let zkTextEffects = null;
try {
  zkTextEffects = require(path.join(__dirname, "..", "..", "..", "fb-chat-api", "src", "zkTextEffects.js"));
} catch (_) {
  zkTextEffects = null;
}

const FALLBACK_CATALOG = [
  { name: "love", kind: "text", id: "1", fallbackId: "1", verified: true, emoji: "❤️", label: "Hearts / Love" },
  { name: "gift_wrap", kind: "text", id: "2", fallbackId: "2", verified: true, emoji: "🎁", label: "Gift Wrap" },
  { name: "celebration", kind: "text", id: "3", fallbackId: "3", verified: true, emoji: "🎉", label: "Celebration / Confetti" },
  { name: "fire", kind: "text", id: "4", fallbackId: "4", verified: true, emoji: "🔥", label: "Fire" },
  { name: "magic", kind: "text", id: "5", fallbackId: "3", verified: false, emoji: "✨", label: "Sparkles / Magic" }
];

const EFFECT_CATALOG =
  zkTextEffects && Array.isArray(zkTextEffects.EFFECT_CATALOG)
    ? zkTextEffects.EFFECT_CATALOG
    : FALLBACK_CATALOG;

const EFFECTS = {};
for (const entry of EFFECT_CATALOG) {
  EFFECTS[entry.name] = {
    id: entry.id || entry.fallbackId,
    fallbackId: entry.fallbackId,
    kind: entry.kind,
    verified: entry.verified,
    emoji: entry.emoji,
    label: entry.label
  };
}
// Friendly aliases kept for existing command wording.
Object.assign(EFFECTS, {
  hearts: EFFECTS.love,
  heart: EFFECTS.love,
  gift: EFFECTS.gift_wrap,
  present: EFFECTS.gift_wrap,
  flame: EFFECTS.fire,
  confetti: EFFECTS.celebration,
  party: EFFECTS.celebration,
  celebrate: EFFECTS.celebration,
  sparkles: EFFECTS.magic,
  sparkle: EFFECTS.magic,
  star: EFFECTS.magic
});

const EFFECT_LIST = EFFECT_CATALOG.map((e) => ({
  name: e.name,
  emoji: e.emoji,
  label: e.label,
  kind: e.kind
}));

function resolveEffect(name) {
  if (name == null || String(name).trim() === "") return null;
  if (zkTextEffects && typeof zkTextEffects.resolveEffectInfo === "function") {
    const info = zkTextEffects.resolveEffectInfo(name);
    if (info) {
      return {
        name: info.name,
        id: info.id || info.fallbackId,
        fallbackId: info.fallbackId,
        kind: info.kind,
        verified: info.verified,
        emoji: info.emoji,
        label: info.label
      };
    }
    return null;
  }
  const key = String(name).trim().toLowerCase();
  if (EFFECTS[key]) return { name: key, ...EFFECTS[key] };
  return null;
}

function randomEffect(kind, randomFn) {
  const pool = EFFECT_CATALOG.filter((e) => !kind || e.kind === kind);
  const pick = typeof randomFn === "function" ? randomFn : Math.random;
  const entry = pool[Math.floor(pick() * pool.length)] || pool[0];
  return entry ? resolveEffect(entry.name) : null;
}

function randomTextEffect(randomFn) {
  return randomEffect("text", randomFn);
}

// v2.9.7: avatar effects removed — null stub for compat.
function randomAvatarEffect() {
  return null;
}

/**
 * Reaction feedback: ⏳ while work runs, ✅ on success,
 * ❌ on failure. Reactions are cosmetic — every failure is
 * swallowed so feedback can never break a command.
 */
async function setReactionSafe(message, api, event, emoji) {
  try {
    if (message && typeof message.reaction === "function" && event && event.messageID) {
      await message.reaction(emoji, event.messageID);
      return true;
    }
    if (api && typeof api.setMessageReaction === "function" && event && event.messageID) {
      await api.setMessageReaction(emoji, event.messageID);
      return true;
    }
  } catch (_) {
    /* cosmetic only */
  }
  return false;
}

// v2.9.9 speed rework: reactions are fire-and-forget. The ⏳
// must never delay the work it announces (a slow reaction call
// used to sit in front of every download), and the ✅/❌ must
// never delay the reply that follows. setReactionSafe already
// swallows every failure, so dropping the awaits is safe; the
// returned promise still settles in call order for tests that
// flush microtasks.
function fireReaction(message, api, event, emoji) {
  const p = setReactionSafe(message, api, event, emoji);
  if (p && typeof p.catch === "function") p.catch(() => {});
  return p;
}

async function withReactionFeedback({ message, api, event }, fn) {
  fireReaction(message, api, event, "⏳");
  try {
    const result = await fn();
    fireReaction(message, api, event, "✅");
    return result;
  } catch (err) {
    fireReaction(message, api, event, "❌");
    throw err;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ZK Bot v2.4.0: shared anti-suspension pacing helpers (reply
// jitter 200-800ms, config.antiSuspend.humanDelay). Fallback
// stub keeps this helper loadable if the module moves.
let zkAntiSuspend;
try {
  zkAntiSuspend = require(path.join(__dirname, "..", "..", "..", "bot", "login", "zkAntiSuspend.js"));
} catch (_) {
  zkAntiSuspend = {
    humanJitterMs: () => 0,
    isHumanDelayEnabled: () => false,
    HUMAN_JITTER_MIN_MS: 0,
    HUMAN_JITTER_MAX_MS: 150
  };
}

function humanJitterMs(randomFn) {
  try {
    return zkAntiSuspend.humanJitterMs(global.GoatBot?.config, randomFn);
  } catch (_) {
    return 0;
  }
}

// ---------- HTTP helpers (fetch first, axios fallback) ----------
// fetch works reliably behind proxies and on modern Node; axios is the
// fallback for very old Node versions.

const UA = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36";

// v2.9.9: every fetch helper carries a hard socket timeout
// (default 15s). Before this, a hung upstream socket could stall
// a command forever — fetch has no built-in timeout. Callers may
// pass { timeoutMs } (and a signal, which is combined with the
// timeout so either one aborts).
const HTTP_TIMEOUT_MS = 15000;

function timeoutSignal(timeoutMs, callerSignal) {
  const signals = [];
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) signals.push(AbortSignal.timeout(timeoutMs));
  if (callerSignal) signals.push(callerSignal);
  if (!signals.length) return undefined;
  if (signals.length === 1) return signals[0];
  return typeof AbortSignal.any === "function" ? AbortSignal.any(signals) : signals[0];
}

async function httpGetJson(url, params, opts = {}) {
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  const timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
  if (typeof fetch === "function") {
    const res = await fetch(url + qs, {
      headers: { "User-Agent": UA, ...(opts.headers || {}) },
      signal: timeoutSignal(timeoutMs, opts.signal)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }
  const axios = require("axios");
  const res = await axios.get(url, { params, timeout: timeoutMs, headers: { "User-Agent": UA } });
  return res.data;
}

async function httpGetBuffer(url, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 30000;
  if (typeof fetch === "function") {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, ...(opts.headers || {}) },
      redirect: "follow",
      signal: timeoutSignal(timeoutMs, opts.signal)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const axios = require("axios");
  const res = await axios.get(url, { responseType: "arraybuffer", timeout: timeoutMs, headers: { "User-Agent": UA } });
  return Buffer.from(res.data);
}

async function httpGetText(url, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
  if (typeof fetch === "function") {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, ...(opts.headers || {}) },
      redirect: "follow",
      signal: timeoutSignal(timeoutMs, opts.signal)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  }
  const axios = require("axios");
  const res = await axios.get(url, { timeout: timeoutMs, headers: { "User-Agent": UA } });
  return String(res.data);
}

async function httpPostJson(url, body, headers = {}, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 30000;
  if (typeof fetch === "function") {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA, ...headers },
      body: JSON.stringify(body),
      signal: timeoutSignal(timeoutMs, opts.signal)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }
  const axios = require("axios");
  const res = await axios.post(url, body, { headers, timeout: timeoutMs });
  return res.data;
}

/**
 * Safe typing indicator. FCA's sendTypingIndicator(threadID, callback)
 * STARTS typing and returns an end(cb) function — the old code passed a
 * boolean and never actually stopped typing. These helpers use the real
 * contract, tolerate promise-style apis, time out instead of hanging,
 * and NEVER throw: typing is cosmetic and must not break a command.
 * safeTyping(api, threadID) resolves to the end function (or null).
 */
async function safeTyping(api, threadID, timeoutMs = 1500) {
  try {
    if (!api || typeof api.sendTypingIndicator !== "function" || !threadID) return null;
    let endFn = null;
    const result = api.sendTypingIndicator(threadID, () => {});
    if (typeof result === "function") {
      endFn = result;
    } else if (result && typeof result.then === "function") {
      const settled = await Promise.race([
        result.then((v) => (typeof v === "function" ? v : null)).catch(() => null),
        sleep(timeoutMs).then(() => null)
      ]);
      endFn = settled;
    }
    return endFn;
  } catch (_) {
    return null;
  }
}

async function safeTypingEnd(endFn, timeoutMs = 1500) {
  try {
    if (typeof endFn !== "function") return;
    const result = endFn(() => {});
    if (result && typeof result.then === "function") {
      await Promise.race([result.catch(() => {}), sleep(timeoutMs)]);
    }
  } catch (_) {}
}

/**
 * Human-like delay: show typing indicator briefly before sending,
 * so the account behaves less like a spam bot (anti-suspend help).
 * Always resolves — even if the api throws.
 */
async function typingDelay(api, threadID, textLength = 0) {
  let endFn = null;
  try {
    endFn = await safeTyping(api, threadID);
    // v2.9.9 speed rework: typing pause shrunk from 400-2200ms
    // (+200-800ms jitter) to 120-500ms (+0-150ms jitter, 0 for
    // fast local commands). Still human-looking, no longer the
    // slowest part of a reply.
    const delay = Math.min(120 + Math.floor(textLength / 20) * 30, 500) + humanJitterMs();
    await sleep(delay);
  } catch (_) {
    // typingDelay must never throw into a command
  } finally {
    await safeTypingEnd(endFn);
  }
}

function tagErrorClass(err) {
  const classified = classifyError(err);
  if (err && typeof err === "object" && !err.zkErrorClass) {
    try {
      err.zkErrorClass = classified.class;
    } catch (_) {}
  }
  return classified;
}

// A plain fallback only helps when the effect/sticker itself was the
// problem. On auth/checkpoint/rate-limit it would just add traffic
// against a session Facebook is already rejecting — rethrow instead.
function fallbackHelps(classified) {
  return (
    classified.class !== "auth" &&
    classified.class !== "checkpoint" &&
    classified.class !== "rate-limit"
  );
}

function logEffectInfo(text) {
  try { global.utils?.log?.info("FCA ZK", text); } catch (_) {}
}

/**
 * Send a message with a Messenger effect. Falls back to a plain
 * message automatically if the effect send fails. (Transient network
 * retries happen inside fb-chat-api's sendMessage, so they are not
 * duplicated here.)
 *
 * Effects only animate on plain-text sends (the former nx engine drops them on
 * attachment/sticker/emoji/location sends). With an explicit
 * attachment the attachment is sent plain and the effect is skipped
 * (info log), unless the caller opts in with `effectFollowUp: true`
 * — then a short follow-up text carries the effect after the
 * attachment lands.
 */
async function sendWithEffect({ api, message, event, body, effect, attachment, effectFollowUp, followUpBody }) {
  if (attachment) {
    const validation = zkErrors.validateAttachments(attachment);
    if (!validation.ok) {
      const err = new Error(validation.error);
      err.zkErrorClass = "validation";
      throw err;
    }
  }

  const resolved = resolveEffect(effect);
  const engine = api && typeof api.zkEngine === "string" ? api.zkEngine : null;
  const form = { body };
  if (attachment) form.attachment = attachment;
  const effectOnAttachment = Boolean(resolved && attachment);
  // v2.9.7: avatar effects removed. resolveEffect returns
  // null for avatar_* names, so such sends fall through to
  // a plain send below (defensive: no compositing, no ids).
  if (resolved && !attachment) {
    form.effect = resolved.name;
    form.text_effect_id = resolved.id;
    form.text_effect_ids = [resolved.id];
  }

  if (api && event?.threadID) await typingDelay(api, event.threadID, (body || "").length);

  const sendForm = async (f) => {
    if (message && typeof message.reply === "function") return await message.reply(f);
    return await api.sendMessage(f, event.threadID, null, event.messageID);
  };

  try {
    const result = await sendForm(form);
    if (effectOnAttachment) {
      logEffectInfo(`[ZK Send] effect skipped (attachment send) effect=${resolved.name}`);
      if (effectFollowUp) {
        const followForm = {
          body: followUpBody || resolved.emoji || body || "",
          effect: resolved.name
        };
        followForm.text_effect_id = resolved.id;
        followForm.text_effect_ids = [resolved.id];
        try {
          await sendForm(followForm);
        } catch (followErr) {
          // The attachment already landed; a failed effect
          // follow-up must not fail the command.
          logEffectInfo(`[ZK Send] effect follow-up failed effect=${resolved.name} class=${tagErrorClass(followErr).class}`);
        }
      }
    }
    return result;
  } catch (err) {
    const classified = tagErrorClass(err);
    if (!resolved || !fallbackHelps(classified)) throw err;
    // Fallback: plain message without effect fields. v2.3.7: go
    // straight to the adapter's HTTP send when available — a plain
    // retry through sendMessage would re-enter the MQTT ack chain
    // (18s + retry) that just failed.
    const plain = { body: form.body || body || (resolved ? resolved.emoji : "") };
    if (attachment) plain.attachment = attachment;
    try {
      if (api && typeof api.zkSendHttp === "function" && event?.threadID) {
        const result = await api.zkSendHttp(plain, event.threadID, event.messageID);
        try { global.utils?.log?.info("FCA ZK", `[ZK Send] effect fallback via=http class=${classified.class}`); } catch (_) {}
        return result;
      }
      if (message && typeof message.reply === "function") return await message.reply(plain);
      return await api.sendMessage(plain, event.threadID, null, event.messageID);
    } catch (plainErr) {
      tagErrorClass(plainErr);
      throw plainErr;
    }
  }
}

/**
 * Send a Facebook sticker by sticker ID. Falls back to emoji text.
 */
async function sendSticker({ api, message, event, stickerId, fallbackEmoji }) {
  // v2.4.0: stickers get the same human-like pacing as text
  // replies (typing indicator + jitter) instead of firing
  // instantly.
  if (api && event?.threadID) await typingDelay(api, event.threadID, 0);
  try {
    if (message && typeof message.reply === "function") {
      return await message.reply({ sticker: String(stickerId) });
    }
    return await api.sendMessage({ sticker: String(stickerId) }, event.threadID, null, event.messageID);
  } catch (err) {
    const classified = tagErrorClass(err);
    if (!fallbackHelps(classified)) throw err;
    const body = fallbackEmoji || "🎵";
    try {
      if (api && typeof api.zkSendHttp === "function" && event?.threadID)
        return await api.zkSendHttp({ body }, event.threadID, event.messageID);
      if (message && typeof message.reply === "function") return await message.reply(body);
      return await api.sendMessage(body, event.threadID, null, event.messageID);
    } catch (fallbackErr) {
      tagErrorClass(fallbackErr);
      throw fallbackErr;
    }
  }
}

// ---------- Music cover sticker card ----------

function wrapText(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "") + "…";
  }
  return lines.length ? lines : [String(text || "Unknown title")];
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Build a Messenger-style music cover sticker card (JPEG buffer):
 * album cover + title + artist + duration + ZK Bot branding.
 * Returns null if canvas is unavailable (caller falls back to thumbnail).
 *
 * v2.3.7 stability: 720x416 (was 900x520) + JPEG encode (was PNG)
 * cuts both the synchronous encode block and the buffer size on a
 * 512MB host; renders are serialized through a 1-deep queue so
 * parallel /sing calls can't stack canvas surfaces, and the encode
 * yields to the event loop first so /healthz stays responsive.
 */
let renderQueue = Promise.resolve();
function enqueueRender(fn) {
  const run = () => fn();
  renderQueue = renderQueue.then(run, run);
  return renderQueue;
}

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

async function buildMusicCoverCard(args) {
  return enqueueRender(() => renderMusicCoverCard(args || {}));
}

async function renderMusicCoverCard({ title, channel, duration, thumbnailBuffer }) {
  let Canvas;
  try {
    Canvas = require("canvas");
  } catch (_) {
    return null;
  }

  let canvas = null;
  try {
    // Never start synchronous draw work in the caller's tick, and
    // yield between draw phases below: each chunk stays a few ms
    // so /healthz and MQTT acks are never starved by a render.
    await yieldToLoop();
    const W = 720;
    const H = 416;
    const S = W / 900; // layout scale vs the original 900x520 card
    const px = (n) => Math.round(n * S);
    canvas = Canvas.createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    // Background gradient (deep purple -> blue, Messenger vibe)
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, "#1b1035");
    grad.addColorStop(0.55, "#3b1d6e");
    grad.addColorStop(1, "#0b3d91");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Decorative circles
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath(); ctx.arc(W - px(90), px(60), px(130), 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(px(60), H - px(40), px(90), 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    // Cover art (left, rounded)
    const coverSize = px(360);
    const coverX = px(50);
    const coverY = px(80);
    ctx.save();
    roundRect(ctx, coverX, coverY, coverSize, coverSize, px(28));
    ctx.clip();
    if (thumbnailBuffer) {
      const img = await Canvas.loadImage(thumbnailBuffer);
      await yieldToLoop();
      // center-crop square
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, coverX, coverY, coverSize, coverSize);
    } else {
      ctx.fillStyle = "#241047";
      ctx.fillRect(coverX, coverY, coverSize, coverSize);
      ctx.font = `${px(150)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText("🎵", coverX + coverSize / 2, coverY + coverSize / 2 + px(55));
    }
    ctx.restore();
    await yieldToLoop();

    // Play badge on cover
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.arc(coverX + coverSize / 2, coverY + coverSize / 2, px(46), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(coverX + coverSize / 2 - px(14), coverY + coverSize / 2 - px(22));
    ctx.lineTo(coverX + coverSize / 2 - px(14), coverY + coverSize / 2 + px(22));
    ctx.lineTo(coverX + coverSize / 2 + px(24), coverY + coverSize / 2);
    ctx.closePath();
    ctx.fill();

    // Text block (right)
    const textX = coverX + coverSize + px(45);
    const textW = W - textX - px(45);
    ctx.textAlign = "left";

    ctx.fillStyle = "#c9b8ff";
    ctx.font = `bold ${px(26)}px sans-serif`;
    ctx.fillText("🎧 NOW PLAYING", textX, px(130));

    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${px(40)}px sans-serif`;
    const titleLines = wrapText(ctx, title, textW, 3);
    let y = px(185);
    for (const line of titleLines) {
      ctx.fillText(line, textX, y);
      y += px(48);
    }

    ctx.fillStyle = "#d7d2ff";
    ctx.font = `${px(28)}px sans-serif`;
    if (channel) {
      const chLines = wrapText(ctx, channel, textW, 1);
      ctx.fillText("🎤 " + chLines[0], textX, y + px(6));
      y += px(44);
    }
    if (duration) {
      ctx.fillText("⏱️ " + duration, textX, y + px(6));
      y += px(44);
    }

    // Waveform bars
    const bars = 26;
    const barW = px(9);
    const gap = px(6);
    const baseY = H - px(72);
    ctx.fillStyle = "#8f7bff";
    for (let i = 0; i < bars; i++) {
      const h = px(14) + Math.round(Math.abs(Math.sin(i * 1.7)) * px(42)) + (i % 5 === 0 ? px(12) : 0);
      const x = textX + i * (barW + gap);
      if (x + barW > W - px(45)) break;
      roundRect(ctx, x, baseY - h, barW, h, 4);
      ctx.fill();
    }

    // v2.8.9: no footer branding text on cover cards (ZK Zihad
    // asked to drop "ZK Bot • by ZK Zihad" from command replies).

    // Async encode (callback form) so health checks and MQTT acks
    // are never queued behind a synchronous JPEG encode.
    await yieldToLoop();
    const buffer = await new Promise((resolve, reject) => {
      canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/jpeg", { quality: 0.85 });
    });
    return buffer;
  } catch (_) {
    return null;
  } finally {
    // Drop the surface promptly; the returned Buffer is a copy.
    canvas = null;
  }
}

/**
 * Prime node-canvas + fontconfig once at boot. The first text
 * render in a process pays a one-off fontconfig scan (~100-200ms
 * of synchronous work); doing it at startup keeps that cost out
 * of the first user command — and out of hosting health checks.
 * Fire-and-forget: never throws.
 */
async function warmUpCanvas() {
  try {
    const Canvas = require("canvas");
    const canvas = Canvas.createCanvas(64, 64);
    const ctx = canvas.getContext("2d");
    ctx.font = "bold 20px sans-serif";
    ctx.fillText("ZK", 4, 32);
    ctx.font = "16px sans-serif";
    ctx.fillText("warmup 🎵", 4, 54);
    await new Promise((resolve, reject) => {
      canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/jpeg", { quality: 0.8 });
    });
    return true;
  } catch (_) {
    return false;
  }
}

// ---------- Session safety ----------

const BACKUP_DIR = path.join(__dirname, "..", "..", "..", "database", "zk-session-backups");
const BACKUP_KEEP = 5;

/**
 * Back up the current appState (keep latest 5). Writes atomically
 * (temp file + rename) so a crash mid-write cannot corrupt the newest
 * backup, and refuses to back up an empty appState over good history.
 * Cookie values are written to the backup file only — never logged.
 */
async function backupAppState(api, options = {}) {
  try {
    if (!api || typeof api.getAppState !== "function") return null;
    const appState = api.getAppState();
    if (!Array.isArray(appState) || !appState.length) return null;
    const keep = Number.isFinite(options.keep) && options.keep > 0 ? Math.floor(options.keep) : BACKUP_KEEP;
    const dir = options.dir || BACKUP_DIR;
    await fs.ensureDir(dir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `appstate-${stamp}.json`);
    const tmpFile = `${file}.tmp`;
    await fs.writeJson(tmpFile, appState, { spaces: 2 });
    await fs.rename(tmpFile, file);
    // v2.4.0: also refresh latest.json — bot/login/login.js
    // prefers it on boot when it is newer/valid, so a restart
    // reuses this session instead of re-logging in.
    try {
      const latestFile = path.join(dir, "latest.json");
      const latestTmp = `${latestFile}.tmp`;
      await fs.writeJson(latestTmp, appState, { spaces: 2 });
      await fs.rename(latestTmp, latestFile);
    } catch (_) { /* timestamped backup already saved */ }
    // keep latest N timestamped backups (latest.json excluded)
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith("appstate-") && f.endsWith(".json")).sort();
    while (files.length > keep) {
      await fs.remove(path.join(dir, files.shift())).catch(() => {});
    }
    return file;
  } catch (_) {
    return null;
  }
}

/**
 * Check whether the Facebook session is still live.
 * Returns { live, reason, class } — `class` is the zkErrors class:
 * "checkpoint" when the classifying cookie probe (checkLiveCookie)
 * sees a checkpoint, "auth" when Facebook serves the login form,
 * "network" when the probe is inconclusive, so the guard can avoid
 * false dead-alerts on transient network trouble. Also folds in the
 * FCA layer's shared session state (a checkpoint seen by
 * listenMqtt/sendMessage).
 */
async function checkSessionLive(api) {
  try {
    if (!api || typeof api.getAppState !== "function") {
      return { live: false, reason: "no api", class: "auth", conclusive: true };
    }
    const appState = api.getAppState();
    if (!Array.isArray(appState) || !appState.length) {
      return { live: false, reason: "empty appState", class: "auth", conclusive: true };
    }
    const cookie = appState.map((c) => `${c.key}=${c.value}`).join("; ");
    const checkLiveCookie = require(path.join(__dirname, "..", "..", "..", "bot", "login", "checkLiveCookie.js"));
    const ua = global.GoatBot?.config?.facebookAccount?.userAgent;
    const probe = await checkLiveCookie(cookie, ua);
    if (probe.status === "valid") {
      zkErrors.setSessionState("live", null);
      return { live: true, reason: "cookie valid", class: null, conclusive: true };
    }
    if (probe.status === "checkpoint") {
      return { live: false, reason: "checkpoint detected (cookie pre-check)", class: "checkpoint", conclusive: true };
    }
    if (probe.status === "unknown") {
      // Inconclusive probe (network/odd markup — mbasic answers
      // datacenter IPs with HTTP 400s even for healthy sessions).
      // v2.8.9: this is NOT failure evidence. If the FCA layer
      // itself reports a live session (MQTT healthy / sends
      // succeeding), that outweighs the mbasic probe entirely;
      // otherwise report inconclusive so callers neither count
      // it toward session-death nor warn repeatedly.
      const shared = zkErrors.getSessionState();
      if (shared.state === "live") {
        return { live: true, reason: `FCA session live (cookie probe inconclusive: ${probe.detail})`, class: null, conclusive: false };
      }
      return { live: false, reason: `session check inconclusive: ${probe.detail}`, class: "network", conclusive: false };
    }
    const shared = zkErrors.getSessionState();
    const cls = shared.state === "dead" && shared.errorClass === "checkpoint" ? "checkpoint" : "auth";
    return {
      live: false,
      reason: cls === "checkpoint" ? "checkpoint detected by FCA layer" : "cookie invalid or logged out",
      class: cls,
      conclusive: true
    };
  } catch (err) {
    const classified = classifyError(err);
    return {
      live: false,
      reason: classified.class === "network" ? "session check failed (network)" : "check failed",
      class: classified.class === "network" ? "network" : classified.class,
      conclusive: classified.class === "auth" || classified.class === "checkpoint"
    };
  }
}

module.exports = {
  EFFECTS,
  EFFECT_LIST,
  EFFECT_CATALOG,
  resolveEffect,
  randomEffect,
  randomTextEffect,
  randomAvatarEffect,
  setReactionSafe,
  fireReaction,
  withReactionFeedback,
  sleep,
  httpGetJson,
  httpGetBuffer,
  httpGetText,
  httpPostJson,
  typingDelay,
  sendWithEffect,
  sendSticker,
  buildMusicCoverCard,
  warmUpCanvas,
  backupAppState,
  checkSessionLive,
  // FCA ZK hardening (additive — existing exports unchanged)
  classifyError,
  safeTyping,
  safeTypingEnd,
  // ZK Bot v2.4.0 anti-suspension pacing
  humanJitterMs,
  isHumanDelayEnabled: () => {
    try {
      return zkAntiSuspend.isHumanDelayEnabled(global.GoatBot?.config);
    } catch (_) {
      return false;
    }
  },
  validateAttachment: zkErrors.validateAttachment,
  validateAttachments: zkErrors.validateAttachments,
  ATTACHMENT_LIMITS: zkErrors.ATTACHMENT_LIMITS,
  getFcaSessionState: zkErrors.getSessionState,
  BACKUP_KEEP
};
