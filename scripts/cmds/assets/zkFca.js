"use strict";

/**
 * ZK FCA helper — by ZK Zihad
 * Messenger send effects, stickers, human-like typing delay,
 * music cover sticker cards and session safety helpers for ZK Bot.
 */

const fs = require("fs-extra");
const path = require("path");

// ZK FCA hardening: shared error classification lives in the FCA layer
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

const EFFECTS = {
  hearts: { id: "1", emoji: "❤️", label: "Hearts / Love" },
  heart: { id: "1", emoji: "❤️", label: "Hearts / Love" },
  love: { id: "1", emoji: "❤️", label: "Hearts / Love" },
  gift: { id: "2", emoji: "🎁", label: "Gift Box" },
  present: { id: "2", emoji: "🎁", label: "Gift Box" },
  fire: { id: "3", emoji: "🔥", label: "Fire" },
  flame: { id: "3", emoji: "🔥", label: "Fire" },
  confetti: { id: "4", emoji: "🎉", label: "Confetti / Party" },
  party: { id: "4", emoji: "🎉", label: "Confetti / Party" },
  celebrate: { id: "4", emoji: "🎉", label: "Confetti / Party" },
  sparkles: { id: "5", emoji: "✨", label: "Sparkles / Magic" },
  sparkle: { id: "5", emoji: "✨", label: "Sparkles / Magic" },
  star: { id: "5", emoji: "✨", label: "Sparkles / Magic" },
  magic: { id: "5", emoji: "✨", label: "Sparkles / Magic" }
};

const EFFECT_LIST = [
  { name: "love", emoji: "❤️", label: "Hearts / Love" },
  { name: "gift", emoji: "🎁", label: "Gift Box" },
  { name: "fire", emoji: "🔥", label: "Fire" },
  { name: "confetti", emoji: "🎉", label: "Confetti / Party" },
  { name: "magic", emoji: "✨", label: "Sparkles / Magic" }
];

function resolveEffect(name) {
  if (!name) return null;
  const key = String(name).trim().toLowerCase();
  if (EFFECTS[key]) return { name: key, ...EFFECTS[key] };
  if (/^[1-5]$/.test(key)) {
    const found = EFFECT_LIST[Number(key) - 1];
    return found ? { name: found.name, id: key, emoji: found.emoji, label: found.label } : null;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP helpers (fetch first, axios fallback) ----------
// fetch works reliably behind proxies and on modern Node; axios is the
// fallback for very old Node versions.

const UA = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36";

async function httpGetJson(url, params) {
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  if (typeof fetch === "function") {
    const res = await fetch(url + qs, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }
  const axios = require("axios");
  const res = await axios.get(url, { params, timeout: 30000, headers: { "User-Agent": UA } });
  return res.data;
}

async function httpGetBuffer(url) {
  if (typeof fetch === "function") {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const axios = require("axios");
  const res = await axios.get(url, { responseType: "arraybuffer", timeout: 60000, headers: { "User-Agent": UA } });
  return Buffer.from(res.data);
}

async function httpGetText(url) {
  if (typeof fetch === "function") {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  }
  const axios = require("axios");
  const res = await axios.get(url, { timeout: 30000, headers: { "User-Agent": UA } });
  return String(res.data);
}

async function httpPostJson(url, body, headers = {}) {
  if (typeof fetch === "function") {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA, ...headers },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }
  const axios = require("axios");
  const res = await axios.post(url, body, { headers, timeout: 90000 });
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
    const delay = Math.min(400 + Math.floor(textLength / 12) * 60, 2200);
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

/**
 * Send a message with a Messenger effect. Falls back to a plain
 * message automatically if the effect send fails. (Transient network
 * retries happen inside fb-chat-api's sendMessage, so they are not
 * duplicated here.)
 */
async function sendWithEffect({ api, message, event, body, effect, attachment }) {
  if (attachment) {
    const validation = zkErrors.validateAttachments(attachment);
    if (!validation.ok) {
      const err = new Error(validation.error);
      err.zkErrorClass = "validation";
      throw err;
    }
  }

  const resolved = resolveEffect(effect);
  const form = { body };
  if (attachment) form.attachment = attachment;
  if (resolved) {
    form.effect = resolved.name;
    form.text_effect_id = resolved.id;
    form.text_effect_ids = [resolved.id];
  }

  if (api && event?.threadID) await typingDelay(api, event.threadID, (body || "").length);

  try {
    if (message && typeof message.reply === "function") return await message.reply(form);
    return await api.sendMessage(form, event.threadID, null, event.messageID);
  } catch (err) {
    const classified = tagErrorClass(err);
    if (!resolved || !fallbackHelps(classified)) throw err;
    // Fallback: plain message without effect fields
    const plain = { body };
    if (attachment) plain.attachment = attachment;
    try {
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
 * Build a Messenger-style music cover sticker card (PNG buffer):
 * album cover + title + artist + duration + ZK Bot branding.
 * Returns null if canvas is unavailable (caller falls back to thumbnail).
 */
async function buildMusicCoverCard({ title, channel, duration, thumbnailBuffer }) {
  let Canvas;
  try {
    Canvas = require("canvas");
  } catch (_) {
    return null;
  }

  try {
    const W = 900;
    const H = 520;
    const canvas = Canvas.createCanvas(W, H);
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
    ctx.beginPath(); ctx.arc(W - 90, 60, 130, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(60, H - 40, 90, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    // Cover art (left, rounded)
    const coverSize = 360;
    const coverX = 50;
    const coverY = 80;
    ctx.save();
    roundRect(ctx, coverX, coverY, coverSize, coverSize, 28);
    ctx.clip();
    if (thumbnailBuffer) {
      const img = await Canvas.loadImage(thumbnailBuffer);
      // center-crop square
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, coverX, coverY, coverSize, coverSize);
    } else {
      ctx.fillStyle = "#241047";
      ctx.fillRect(coverX, coverY, coverSize, coverSize);
      ctx.font = "150px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🎵", coverX + coverSize / 2, coverY + coverSize / 2 + 55);
    }
    ctx.restore();

    // Play badge on cover
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.arc(coverX + coverSize / 2, coverY + coverSize / 2, 46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(coverX + coverSize / 2 - 14, coverY + coverSize / 2 - 22);
    ctx.lineTo(coverX + coverSize / 2 - 14, coverY + coverSize / 2 + 22);
    ctx.lineTo(coverX + coverSize / 2 + 24, coverY + coverSize / 2);
    ctx.closePath();
    ctx.fill();

    // Text block (right)
    const textX = coverX + coverSize + 45;
    const textW = W - textX - 45;
    ctx.textAlign = "left";

    ctx.fillStyle = "#c9b8ff";
    ctx.font = "bold 26px sans-serif";
    ctx.fillText("🎧 NOW PLAYING", textX, 130);

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 40px sans-serif";
    const titleLines = wrapText(ctx, title, textW, 3);
    let y = 185;
    for (const line of titleLines) {
      ctx.fillText(line, textX, y);
      y += 48;
    }

    ctx.fillStyle = "#d7d2ff";
    ctx.font = "28px sans-serif";
    if (channel) {
      const chLines = wrapText(ctx, channel, textW, 1);
      ctx.fillText("🎤 " + chLines[0], textX, y + 6);
      y += 44;
    }
    if (duration) {
      ctx.fillText("⏱️ " + duration, textX, y + 6);
      y += 44;
    }

    // Waveform bars
    const bars = 26;
    const barW = 9;
    const gap = 6;
    const baseY = H - 72;
    ctx.fillStyle = "#8f7bff";
    for (let i = 0; i < bars; i++) {
      const h = 14 + Math.round(Math.abs(Math.sin(i * 1.7)) * 42) + (i % 5 === 0 ? 12 : 0);
      const x = textX + i * (barW + gap);
      if (x + barW > W - 45) break;
      roundRect(ctx, x, baseY - h, barW, h, 4);
      ctx.fill();
    }

    // Footer branding
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("ZK Bot • by ZK Zihad", textX, H - 45);

    return canvas.toBuffer("image/png");
  } catch (_) {
    return null;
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
    // keep latest N backups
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
      return { live: false, reason: "no api", class: "auth" };
    }
    const appState = api.getAppState();
    if (!Array.isArray(appState) || !appState.length) {
      return { live: false, reason: "empty appState", class: "auth" };
    }
    const cookie = appState.map((c) => `${c.key}=${c.value}`).join("; ");
    const checkLiveCookie = require(path.join(__dirname, "..", "..", "..", "bot", "login", "checkLiveCookie.js"));
    const ua = global.GoatBot?.config?.facebookAccount?.userAgent;
    const probe = await checkLiveCookie(cookie, ua);
    if (probe.status === "valid") {
      zkErrors.setSessionState("live", null);
      return { live: true, reason: "cookie valid", class: null };
    }
    if (probe.status === "checkpoint") {
      return { live: false, reason: "checkpoint detected (cookie pre-check)", class: "checkpoint" };
    }
    if (probe.status === "unknown") {
      // Inconclusive probe (network/odd markup) — not proof the
      // session died, so report it as network to avoid false alerts.
      return { live: false, reason: `session check inconclusive: ${probe.detail}`, class: "network" };
    }
    const shared = zkErrors.getSessionState();
    const cls = shared.state === "dead" && shared.errorClass === "checkpoint" ? "checkpoint" : "auth";
    return {
      live: false,
      reason: cls === "checkpoint" ? "checkpoint detected by FCA layer" : "cookie invalid or logged out",
      class: cls
    };
  } catch (err) {
    const classified = classifyError(err);
    return {
      live: false,
      reason: classified.class === "network" ? "session check failed (network)" : "check failed",
      class: classified.class === "network" ? "network" : classified.class
    };
  }
}

module.exports = {
  EFFECTS,
  EFFECT_LIST,
  resolveEffect,
  sleep,
  httpGetJson,
  httpGetBuffer,
  httpGetText,
  httpPostJson,
  typingDelay,
  sendWithEffect,
  sendSticker,
  buildMusicCoverCard,
  backupAppState,
  checkSessionLive,
  // ZK FCA hardening (additive — existing exports unchanged)
  classifyError,
  safeTyping,
  safeTypingEnd,
  validateAttachment: zkErrors.validateAttachment,
  validateAttachments: zkErrors.validateAttachments,
  ATTACHMENT_LIMITS: zkErrors.ATTACHMENT_LIMITS,
  getFcaSessionState: zkErrors.getSessionState,
  BACKUP_KEEP
};
