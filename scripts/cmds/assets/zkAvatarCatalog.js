// ============================================
//  ZKAVATARCATALOG.JS — captured native avatar
//  effects (SelfieSticker) catalog
//  Author : ZK Zihad
//  v2.9.96: a real Messenger avatar effect lands
//  as a SelfieSticker attachment (history typename
//  SelfieSticker; mautrix-meta AttachmentType
//  SelfieSticker=10). FCA ZK has no wire shape for
//  creating one from scratch — the composited
//  animated WebP in avatarEffect.js is a lookalike,
//  not native rendering. So native avatar sends
//  re-share a captured SelfieSticker: this module
//  captures { stickerId, attachmentFbid } from
//  incoming messages into
//  database/zk-avatar-catalog.json, and
//  _nativetest avatar re-shares the latest entry
//  over LS (send_type 2 / 3, fetch-back verified
//  as SelfieSticker in history). The capture also
//  records sanitized shape keys (names only) so a
//  future live capture can teach the create shape.
// ============================================

"use strict";

const fs = require("fs");
const path = require("path");

const CATALOG_VERSION = 1;
const MAX_ENTRIES = 200;
const SEEN_TTL_MS = 60 * 1000;
const SEEN_CAP = 200;
const LOG_JSON_CAP = 4000;

// Keys whose values must never reach a log line or the
// catalog file (shape keys are names only, but the
// verbose capture log prints structures).
const SENSITIVE_KEY = /(cookie|token|session|password|passwd|secret|auth|xs|datr|sb|fr|c_user|dtsg|fb_dtsg|appstate|credential)/i;

// LSInsertStickerAttachment field indexes (v2.9.98,
// mautrix-meta table package, pkg.go.dev read
// 2026-12-21): a received SelfieSticker carries its
// avatar presentation in these fields. Captures record
// them so a future create-shape round has the exact
// presentation values a real VN/US client produced.
const STICKER_ATTACHMENT_FIELD_INDEX = Object.freeze({
  PlayableUrl: 0,
  PreviewUrl: 4,
  PreviewWidth: 9,
  PreviewHeight: 10,
  AttachmentIndex: 12,
  ThreadKey: 14,
  TimestampMs: 17,
  MessageId: 18,
  AttachmentFbid: 19,
  ImageUrl: 20,
  AvatarViewSize: 25,
  AvatarCount: 26,
  TargetId: 27,
  MustacheText: 30,
  AuthorityLevel: 31
});

function catalogPath() {
  if (process.env.ZK_AVATAR_CATALOG_PATH) return process.env.ZK_AVATAR_CATALOG_PATH;
  return path.join(process.cwd(), "database", "zk-avatar-catalog.json");
}

// ---------- emotion mapping (v3.0.0) ----------
// No structured emotion field exists in any public
// sticker shape; emotion comes from label text. This
// matcher mirrors fb-chat-api/fca-zk/avatarPack.js
// (the engine copy); a unit test asserts both agree on
// fixture labels so the vocabularies cannot drift.
const EMOTION_PHRASES = {
  love: ["in love", "love you", "miss you", "thinking of you"],
  anger: ["so mad", "very angry"],
  laugh: ["ha ha", "can't stop laughing", "cant stop laughing"],
  cry: ["so sad", "miss you so much"]
};
const EMOTION_WORDS = {
  love: ["love", "heart", "hearts", "kiss", "hug", "hugs", "adore", "crush", "romantic", "sweetheart", "blush", "xoxo"],
  anger: ["angry", "anger", "mad", "rage", "furious", "annoyed", "grr", "fuming"],
  laugh: ["laugh", "laughing", "haha", "hahaha", "lol", "funny", "joy", "happy", "hilarious", "giggle", "rofl", "lmao", "cheerful", "excited", "yay"],
  cry: ["cry", "crying", "sad", "tears", "tear", "sob", "sobbing", "unhappy", "depressed", "heartbroken", "weep", "wail"]
};
const AVATAR_EMOTIONS = ["love", "anger", "laugh", "cry"];

function emotionOfLabel(label) {
  const text = String(label == null ? "" : label)
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  for (const emotion of AVATAR_EMOTIONS) {
    for (const phrase of EMOTION_PHRASES[emotion]) {
      if (text.includes(phrase)) return emotion;
    }
  }
  const words = new Set(text.split(" "));
  for (const emotion of AVATAR_EMOTIONS) {
    if (words.has(emotion)) return emotion;
  }
  for (const emotion of AVATAR_EMOTIONS) {
    for (const word of EMOTION_WORDS[emotion]) {
      if (words.has(word)) return emotion;
    }
  }
  return null;
}

function firstString(raw, keys) {
  for (const key of keys) {
    const value = raw && raw[key];
    if (value != null && String(value).trim() !== "") return String(value);
  }
  return "";
}

// ---------- incoming SelfieSticker extraction ----------

const SELFIE_HINT = /selfie/i;

function isSelfieNode(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  const type = String(
    node.type || node.__typename || node.typename || node.attach_type || node.attachType || node.content_type || ""
  );
  if (SELFIE_HINT.test(type)) return true;
  // mautrix-meta AttachmentType SelfieSticker = 10.
  const numericType = node.attachment_type != null ? node.attachment_type : node.attachmentType;
  if (Number(numericType) === 10) return true;
  return false;
}

function shapeKeysOf(node, depth = 0, prefix = "", out = []) {
  if (!node || typeof node !== "object" || depth > 3 || out.length >= 60) return out;
  if (Array.isArray(node)) {
    if (node.length) shapeKeysOf(node[0], depth + 1, `${prefix}[]`, out);
    return out;
  }
  for (const key of Object.keys(node)) {
    const p = prefix ? `${prefix}.${key}` : key;
    out.push(p);
    if (out.length >= 60) return out;
    const value = node[key];
    if (value && typeof value === "object") shapeKeysOf(value, depth + 1, p, out);
  }
  return out;
}

function entryFromNode(node, attachment) {
  const merged = { ...(attachment && typeof attachment === "object" ? attachment : {}), ...node };
  const stickerId = firstString(merged, [
    "stickerId", "sticker_id", "stickerID"
  ]) || firstString(merged.sticker && typeof merged.sticker === "object" ? merged.sticker : {}, ["id", "stickerId", "sticker_id"]) || null;
  const attachmentFbid = firstString(merged, [
    "attachment_fbid", "attachmentFbid", "attachmentFBID",
    "legacy_attachment_id", "fbid", "ID", "id", "attachmentId", "attachment_id"
  ]) || null;
  if (!stickerId && !attachmentFbid) return null;
  // Effect-ish fields, when a capture carries them (the
  // create-shape evidence a future round needs).
  const effectHint = firstString(merged, [
    "effect_id", "effectId", "selfie_effect", "selfieEffect",
    "avatar_effect", "avatarEffect", "power_up_style", "text_effect_id"
  ]) || null;
  // SelfieSticker presentation fields (v2.9.98;
  // LSInsertStickerAttachment indexes 25/26/27/30).
  const avatarViewSize = firstString(merged, ["avatarViewSize", "avatar_view_size", "AvatarViewSize"]) || null;
  const avatarCount = firstString(merged, ["avatarCount", "avatar_count", "AvatarCount"]) || null;
  const targetId = firstString(merged, ["targetId", "target_id", "TargetId"]) || null;
  const mustacheText = firstString(merged, ["mustacheText", "mustache_text", "MustacheText"]) || null;
  // v3.0.0: pack + label capture. The pack id from one
  // captured SelfieSticker identifies the account's
  // avatar pack for the GraphQL pack fetch (strongest
  // identification); the label text drives the emotion
  // map (no structured emotion field exists publicly).
  const packNode = merged.pack && typeof merged.pack === "object" ? merged.pack : {};
  const packId = firstString(merged, ["packID", "packId", "pack_id"])
    || firstString(packNode, ["id", "pack_id", "packId"]) || null;
  const packName = firstString(merged, ["packName", "pack_name"])
    || firstString(packNode, ["name", "title"]) || null;
  const label = firstString(merged, [
    "label", "description", "caption",
    "accessibilitySummaryText", "accessibility_summary_text"
  ]) || null;
  const emotion = emotionOfLabel(label || effectHint || mustacheText);
  return {
    stickerId,
    attachmentFbid: attachmentFbid && attachmentFbid !== stickerId ? attachmentFbid : attachmentFbid,
    effectHint,
    avatarViewSize,
    avatarCount,
    targetId,
    mustacheText,
    packId,
    packName,
    label,
    emotion,
    shapeKeys: shapeKeysOf(attachment && typeof attachment === "object" ? attachment : node)
  };
}

function extractSelfieSticker(event) {
  const attachments = event && Array.isArray(event.attachments) ? event.attachments : [];
  let selfieish = false;
  for (const attachment of attachments) {
    if (!attachment || typeof attachment !== "object") continue;
    // Normalized events (events.js) mark type
    // "selfie_sticker" and keep typename; raw shapes are
    // walked for nested selfie nodes too.
    if (isSelfieNode(attachment)) {
      selfieish = true;
      const entry = entryFromNode(attachment, attachment);
      if (entry) return { entry, selfieish };
      continue;
    }
    let found = null;
    const seen = new WeakSet();
    (function walk(node, depth) {
      if (found || !node || typeof node !== "object" || depth > 6) return;
      if (seen.has(node)) return;
      seen.add(node);
      if (!Array.isArray(node) && isSelfieNode(node)) {
        selfieish = true;
        found = entryFromNode(node, attachment);
        return;
      }
      const children = Array.isArray(node) ? node : Object.values(node);
      for (const child of children) walk(child, depth + 1);
    })(attachment, 0);
    if (found) return { entry: found, selfieish: true };
  }
  return { entry: null, selfieish };
}

function sanitizeForLog(value, depth = 0) {
  if (depth > 6) return "[depth]";
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => sanitizeForLog(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : sanitizeForLog(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  return value;
}

// ---------- catalog store ----------

let catalogState = null; // { path, data: { version, entries: {} } }
const seenMessages = new Map(); // messageID -> ts

function loadCatalog() {
  const file = catalogPath();
  if (catalogState && catalogState.path === file) return catalogState.data;
  let data = { version: CATALOG_VERSION, entries: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object") {
      data = { version: CATALOG_VERSION, entries: parsed.entries };
    }
  } catch (_) {
    // missing/corrupt catalog -> start empty
  }
  catalogState = { path: file, data };
  return data;
}

function saveCatalog() {
  if (!catalogState) return;
  const file = catalogState.path;
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(catalogState.data, null, 2));
  fs.renameSync(tmp, file);
}

function entryKey(entry) {
  return String(entry.stickerId || entry.attachmentFbid || "");
}

function recordEntry(entry, meta = {}) {
  if (!entry || !entryKey(entry)) return null;
  const data = loadCatalog();
  const key = entryKey(entry);
  const now = Number(meta.now) > 0 ? Number(meta.now) : Date.now();
  const existing = data.entries[key];
  const record = {
    stickerId: entry.stickerId || (existing && existing.stickerId) || null,
    attachmentFbid: entry.attachmentFbid || (existing && existing.attachmentFbid) || null,
    effectHint: entry.effectHint || (existing && existing.effectHint) || null,
    avatarViewSize: entry.avatarViewSize || (existing && existing.avatarViewSize) || null,
    avatarCount: entry.avatarCount || (existing && existing.avatarCount) || null,
    targetId: entry.targetId || (existing && existing.targetId) || null,
    mustacheText: entry.mustacheText || (existing && existing.mustacheText) || null,
    packId: entry.packId || (existing && existing.packId) || null,
    packName: entry.packName || (existing && existing.packName) || null,
    label: entry.label || (existing && existing.label) || null,
    emotion: entry.emotion
      || (existing && existing.emotion)
      || emotionOfLabel(entry.label || (existing && existing.label) || entry.effectHint || (existing && existing.effectHint))
      || null,
    shapeKeys: entry.shapeKeys && entry.shapeKeys.length
      ? entry.shapeKeys
      : (existing && existing.shapeKeys) || [],
    senderID: meta.senderID != null ? String(meta.senderID) : (existing && existing.senderID) || "",
    threadID: meta.threadID != null ? String(meta.threadID) : (existing && existing.threadID) || "",
    capturedAt: existing ? existing.capturedAt : now,
    lastSeenAt: now,
    seenCount: (existing ? Number(existing.seenCount) || 0 : 0) + 1
  };
  data.entries[key] = record;
  const keys = Object.keys(data.entries);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => (data.entries[a].lastSeenAt || 0) - (data.entries[b].lastSeenAt || 0))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => { delete data.entries[k]; });
  }
  saveCatalog();
  return record;
}

function listEntries() {
  const data = loadCatalog();
  return Object.values(data.entries).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
}

function latestEntry() {
  const entries = listEntries();
  return entries.length ? entries[0] : null;
}

/** Newest captured entry matching an emotion (label-derived). */
function entryByEmotion(emotion) {
  const wanted = String(emotion || "").toLowerCase();
  if (!AVATAR_EMOTIONS.includes(wanted)) return null;
  for (const entry of listEntries()) {
    const entryEmotion = entry.emotion || emotionOfLabel(entry.label || entry.effectHint || entry.mustacheText);
    if (entryEmotion === wanted) return entry;
  }
  return null;
}

/**
 * The avatar pack id captured from received
 * SelfieStickers (most frequent packId wins). This is
 * the strongest identification for the GraphQL pack
 * fetch: one avatar sticker sent from the bot account
 * reveals its pack id directly.
 */
function knownAvatarPackId() {
  const counts = new Map();
  for (const entry of listEntries()) {
    if (!entry.packId) continue;
    counts.set(String(entry.packId), (counts.get(String(entry.packId)) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [packId, count] of counts) {
    if (count > bestCount) { best = packId; bestCount = count; }
  }
  return best;
}

function seenRecently(messageID, now = Date.now()) {
  if (!messageID) return false;
  const last = seenMessages.get(String(messageID)) || 0;
  if (now - last < SEEN_TTL_MS) return true;
  seenMessages.set(String(messageID), now);
  if (seenMessages.size > SEEN_CAP) {
    for (const [id, ts] of seenMessages) {
      if (now - ts >= SEEN_TTL_MS) seenMessages.delete(id);
    }
  }
  return false;
}

/**
 * Capture entry point for incoming events. Cataloging
 * runs whenever a SelfieSticker is detected; the verbose
 * full-structure [ZK AvatarCap] log is gated behind
 * ZK_AVATAR_CAPTURE=1, with one compact "cataloged" line
 * always. Never throws into the event path.
 */
function captureFromEvent(event, opts = {}) {
  try {
    if (!event || !Array.isArray(event.attachments) || !event.attachments.length) {
      return { captured: false, entry: null };
    }
    const botID = opts.botID != null ? String(opts.botID) : "";
    if (botID && String(event.senderID || "") === botID) return { captured: false, entry: null };
    if (seenRecently(event.messageID)) return { captured: false, entry: null };
    const { entry, selfieish } = extractSelfieSticker(event);
    const captureOn = process.env.ZK_AVATAR_CAPTURE === "1" || opts.capture === true;
    const log = typeof opts.log === "function" ? opts.log : ((line) => console.log(line));
    if (captureOn && selfieish) {
      const safe = sanitizeForLog({
        threadID: event.threadID,
        senderID: event.senderID,
        messageID: event.messageID,
        attachments: event.attachments
      });
      let json = "";
      try { json = JSON.stringify(safe); } catch (_) { json = "[unserializable]"; }
      log(`[ZK AvatarCap] ${json.slice(0, LOG_JSON_CAP)}`);
    }
    if (!entry) return { captured: false, entry: null, selfieish };
    const record = recordEntry(entry, {
      threadID: event.threadID,
      senderID: event.senderID,
      now: opts.now
    });
    log(
      `[ZK AvatarCap] cataloged stickerId=${record.stickerId ? "yes" : "no"} ` +
        `attachmentFbid=${record.attachmentFbid ? "yes" : "no"} ` +
        `effectHint=${record.effectHint || "none"} ` +
        `pack=${record.packId ? "yes" : "no"} emotion=${record.emotion || "none"} ` +
        `view=${record.avatarViewSize || "none"} count=${record.avatarCount || "none"} ` +
        `seen=${record.seenCount}`
    );
    return { captured: true, entry: record, selfieish: true };
  } catch (_) {
    return { captured: false, entry: null };
  }
}

module.exports = {
  STICKER_ATTACHMENT_FIELD_INDEX,
  captureFromEvent,
  extractSelfieSticker,
  isSelfieNode,
  recordEntry,
  listEntries,
  latestEntry,
  entryByEmotion,
  knownAvatarPackId,
  emotionOfLabel,
  AVATAR_EMOTIONS,
  loadCatalog,
  catalogPath,
  entryKey
};
