// ============================================
//  ZKMUSICCATALOG.JS — captured native music
//  stickers catalog (capture + re-share source)
//  Author : ZK Zihad
//  v2.9.33: Facebook's catalog search has no public
//  doc_id and the v2.9.32 probe returned tracks=0
//  live, so _music cannot obtain native music ids by
//  searching. But every native music sticker anyone
//  sends in a chat the bot can see already carries
//  the ids a re-share needs (media_content_fbid /
//  audio_asset_id / attachment fbid — mautrix-meta
//  MessageContentMusicSticker shape). This module
//  captures those ids from incoming messages into
//  database/zk-music-catalog.json; _music then
//  re-shares the captured sticker natively (LS
//  send_type 3 / 2, fetch-back verified) instead of
//  falling back to cover + preview. The catalog
//  grows on its own: the more native stickers flow
//  through the bot's groups, the more songs _music
//  can send natively.
// ============================================

"use strict";

const fs = require("fs");
const path = require("path");

const CATALOG_VERSION = 1;
const MAX_TRACKS = 1000;
const MAX_THREAD_IDS_PER_TRACK = 20;
const SEEN_TTL_MS = 60 * 1000;
const SEEN_CAP = 200;
const LOG_JSON_CAP = 4000;

// Keys whose values must never reach a log line. Captured
// attachment structures should not carry session material,
// but the capture log prints whole structures, so redact
// defensively (cookie/session values stay out of logs).
const SENSITIVE_KEY = /(cookie|token|session|password|passwd|secret|auth|xs|datr|sb|fr|c_user|dtsg|fb_dtsg|appstate|credential)/i;

function catalogPath() {
  if (process.env.ZK_MUSIC_CATALOG_PATH) return process.env.ZK_MUSIC_CATALOG_PATH;
  return path.join(process.cwd(), "database", "zk-music-catalog.json");
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function catalogKey(title, artist) {
  return `${normalizeText(title)}|${normalizeText(artist)}`;
}

function firstString(raw, keys) {
  for (const key of keys) {
    const value = raw[key];
    if (value != null && String(value).trim() !== "") return String(value);
  }
  return "";
}

function imageUrlOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") return String(value.uri || value.url || value.src || "");
  return "";
}

// ---------- incoming music-sticker extraction ----------

const MUSIC_TYPE_HINT = /music/i;

function hasMusicIds(node) {
  return Boolean(
    node.media_content_fbid || node.mediaContentFBID || node.mediaContentFbid ||
    node.audio_asset_id || node.audioAssetId || node.audio_id || node.audioId ||
    node.music_id || node.musicId || node.song_id || node.songId ||
    (node.audio_track && typeof node.audio_track === "object")
  );
}

function isMusicishNode(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  if (hasMusicIds(node)) return true;
  const type = String(node.type || node.__typename || node.content_type || "");
  if (MUSIC_TYPE_HINT.test(type)) return true;
  // XMA music cards: a playable audio URL plus a title and
  // an artist-ish subtitle, under a share/xma/sticker type.
  const playable = firstString(node, [
    "web_30s_preview_download_url", "playable_url", "audio_url",
    "preview_download_url", "fast_start_progressive_download_url"
  ]);
  const title = firstString(node, ["title", "text", "name"]);
  const artist = firstString(node, ["display_artist", "artist", "subtitle", "description"]);
  return Boolean(playable && title && artist && /share|xma|sticker|audio/i.test(type));
}

function trackFromNode(node, attachment) {
  const nested = node.audio_track && typeof node.audio_track === "object" ? node.audio_track : {};
  const merged = { ...nested, ...node };
  const title = firstString(merged, ["title", "trackName", "song_title", "track_title", "name", "text"]);
  const artist = firstString(merged, [
    "display_artist", "artist", "artistName", "artist_name", "singer", "subtitle", "description"
  ]);
  const mediaContentFbid = firstString(merged, [
    "media_content_fbid", "mediaContentFBID", "mediaContentFbid", "media_content_id"
  ]) || null;
  const audioAssetId = firstString(merged, [
    "audio_asset_id", "audioAssetId", "audio_id", "audioId"
  ]) || null;
  // The attachment-level id: on a received XMA/sticker this
  // is the attachment fbid a send_type 3 re-share carries.
  let attachmentFbid = firstString(merged, ["attachment_fbid", "attachmentFbid", "attachmentFBID"]) || null;
  if (!attachmentFbid && attachment && typeof attachment === "object") {
    attachmentFbid = firstString(attachment, ["attachment_fbid", "attachmentFbid", "ID", "id", "fbid"]) || null;
  }
  const fbMusicId = mediaContentFbid || audioAssetId || firstString(merged, [
    "fbMusicId", "music_id", "song_id", "songId", "musicId"
  ]) || null;
  const coverUrl =
    imageUrlOf(merged.cover_artwork_thumbnail_uri) ||
    imageUrlOf(merged.cover_artwork_uri) ||
    imageUrlOf(merged.cover_url) ||
    imageUrlOf(merged.preview_url) ||
    imageUrlOf(merged.previewUrl) ||
    imageUrlOf(merged.image) ||
    imageUrlOf(merged.thumbnail) ||
    imageUrlOf(merged.url && /image|photo|sticker/i.test(String(merged.type || "")) ? merged.url : "");
  const previewUrl = firstString(merged, [
    "web_30s_preview_download_url", "previewUrl", "preview_url",
    "preview_download_url", "playable_url", "download_url",
    "audio_url", "fast_start_progressive_download_url"
  ]);
  const durationRaw = Number(merged.duration_in_ms || merged.duration_ms || merged.durationMs || 0);
  return {
    title: String(title || ""),
    artist: String(artist || ""),
    album: String(merged.album || merged.album_title || ""),
    mediaContentFbid,
    audioAssetId,
    attachmentFbid,
    fbMusicId,
    coverUrl: String(coverUrl || ""),
    previewUrl,
    durationMs: durationRaw > 0 ? durationRaw : 0,
    url: String(merged.attribution_link || merged.link || ""),
    vinylEligible: merged.is_eligible_for_vinyl_sticker === true,
    source: "catalog"
  };
}

/**
 * Walk an incoming event's attachments for a music sticker.
 * Returns { track, musicish } — track is null when the
 * sticker carries no re-shareable id (still logged under
 * ZK_MUSIC_CAPTURE so the live shape can be diagnosed).
 */
function extractMusicSticker(event) {
  const attachments = event && Array.isArray(event.attachments) ? event.attachments : [];
  let musicish = false;
  for (const attachment of attachments) {
    const seen = new WeakSet();
    let found = null;
    (function walk(node, depth) {
      if (found || !node || typeof node !== "object" || depth > 8) return;
      if (seen.has(node)) return;
      seen.add(node);
      if (!Array.isArray(node) && isMusicishNode(node)) {
        musicish = true;
        const track = trackFromNode(node, attachment);
        if (track.fbMusicId || track.attachmentFbid) {
          found = track;
          return;
        }
      }
      const children = Array.isArray(node) ? node : Object.values(node);
      for (const child of children) walk(child, depth + 1);
    })(attachment, 0);
    if (found) return { track: found, musicish: true };
  }
  return { track: null, musicish };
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

let catalogState = null; // { path, data: { version, tracks: {} } }
const seenMessages = new Map(); // messageID -> ts

function loadCatalog() {
  const file = catalogPath();
  if (catalogState && catalogState.path === file) return catalogState.data;
  let data = { version: CATALOG_VERSION, tracks: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.tracks && typeof parsed.tracks === "object") {
      data = { version: CATALOG_VERSION, tracks: parsed.tracks };
    }
  } catch (_) {
    // missing/corrupt catalog -> start empty; the next
    // recordTrack rewrites the file atomically.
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

function recordTrack(track, meta = {}) {
  const incomingId = track && (track.fbMusicId || track.mediaContentFbid || track.audioAssetId || track.attachmentFbid);
  if (!track || !incomingId) return null;
  const data = loadCatalog();
  const key = catalogKey(track.title, track.artist);
  const now = Number(meta.now) > 0 ? Number(meta.now) : Date.now();
  const existing = data.tracks[key];
  const record = {
    title: track.title || (existing && existing.title) || "Unknown title",
    artist: track.artist || (existing && existing.artist) || "Unknown artist",
    album: track.album || (existing && existing.album) || "",
    mediaContentFbid: track.mediaContentFbid || (existing && existing.mediaContentFbid) || null,
    audioAssetId: track.audioAssetId || (existing && existing.audioAssetId) || null,
    attachmentFbid: track.attachmentFbid || (existing && existing.attachmentFbid) || null,
    coverUrl: track.coverUrl || (existing && existing.coverUrl) || "",
    previewUrl: track.previewUrl || (existing && existing.previewUrl) || "",
    durationMs: track.durationMs || (existing && existing.durationMs) || 0,
    url: track.url || (existing && existing.url) || "",
    vinylEligible: Boolean(track.vinylEligible || (existing && existing.vinylEligible)),
    source: "catalog",
    capturedAt: existing ? existing.capturedAt : now,
    lastSeenAt: now,
    seenCount: (existing ? Number(existing.seenCount) || 0 : 0) + 1,
    threadIDs: existing && Array.isArray(existing.threadIDs) ? [...existing.threadIDs] : []
  };
  record.fbMusicId = record.mediaContentFbid || record.audioAssetId || track.fbMusicId || null;
  if (meta.threadID && !record.threadIDs.includes(String(meta.threadID))) {
    record.threadIDs.push(String(meta.threadID));
    if (record.threadIDs.length > MAX_THREAD_IDS_PER_TRACK) {
      record.threadIDs = record.threadIDs.slice(-MAX_THREAD_IDS_PER_TRACK);
    }
  }
  data.tracks[key] = record;
  const keys = Object.keys(data.tracks);
  if (keys.length > MAX_TRACKS) {
    // Drop the least-recently-seen records past the cap.
    keys
      .sort((a, b) => (data.tracks[a].lastSeenAt || 0) - (data.tracks[b].lastSeenAt || 0))
      .slice(0, keys.length - MAX_TRACKS)
      .forEach((k) => { delete data.tracks[k]; });
  }
  saveCatalog();
  return record;
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[a.length][b.length];
}

function tokenFuzzyHit(token, bothTokens) {
  if (bothTokens.has(token)) return true;
  for (const candidate of bothTokens) {
    if (token.length >= 4 && candidate.startsWith(token)) return true;
    if (candidate.length >= 4 && token.startsWith(candidate)) return true;
    // Near-spellings: "saiyara" vs "saiyaara".
    if (token.length >= 5 && editDistance(token, candidate) <= 2) return true;
  }
  return false;
}

function scoreMatch(queryNorm, record) {
  const titleN = normalizeText(record.title);
  const artistN = normalizeText(record.artist);
  const bothN = `${titleN} ${artistN}`.trim();
  if (!queryNorm || !titleN) return 0;
  if (titleN === queryNorm) return 100;
  if (bothN === queryNorm) return 95;
  if (titleN.startsWith(queryNorm) || queryNorm.startsWith(titleN)) return 85;
  // Whole-title near-spelling (single-token titles mostly).
  if (queryNorm.length >= 5 && editDistance(queryNorm, titleN) <= 2) return 85;
  const qTokens = queryNorm.split(" ").filter(Boolean);
  const bothTokens = new Set(bothN.split(" ").filter(Boolean));
  const hits = qTokens.filter((t) => tokenFuzzyHit(t, bothTokens)).length;
  const ratio = qTokens.length ? hits / qTokens.length : 0;
  if (hits === qTokens.length && qTokens.length > 0) return 70 + Math.round(ratio * 10);
  if (bothN.includes(queryNorm)) return 65;
  if (ratio >= 0.5) return 50 + Math.round(ratio * 10);
  return 0;
}

function findMatches(query, limit = 5) {
  const q = normalizeText(query);
  if (!q) return [];
  const data = loadCatalog();
  const scored = [];
  for (const record of Object.values(data.tracks)) {
    const score = scoreMatch(q, record);
    if (score >= 50) scored.push({ ...record, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.seenCount || 0) - (a.seenCount || 0));
  return scored.slice(0, Math.max(1, Number(limit) || 5));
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
 * Capture entry point for incoming events. Cataloging runs
 * whenever a music sticker is detected; the verbose
 * full-structure [ZK MusicCap] log is gated behind
 * ZK_MUSIC_CAPTURE=1 (like the old bump capture), with one
 * compact "cataloged" line always so growth is visible.
 * Never throws into the event path.
 */
function captureFromEvent(event, opts = {}) {
  try {
    if (!event || !Array.isArray(event.attachments) || !event.attachments.length) {
      return { captured: false, track: null };
    }
    const botID = opts.botID != null ? String(opts.botID) : "";
    if (botID && String(event.senderID || "") === botID) return { captured: false, track: null };
    if (seenRecently(event.messageID)) return { captured: false, track: null };
    const { track, musicish } = extractMusicSticker(event);
    const captureOn = process.env.ZK_MUSIC_CAPTURE === "1" || opts.capture === true;
    const log = typeof opts.log === "function" ? opts.log : ((line) => console.log(line));
    if (captureOn && musicish) {
      const safe = sanitizeForLog({
        threadID: event.threadID,
        senderID: event.senderID,
        messageID: event.messageID,
        attachments: event.attachments
      });
      let json = "";
      try { json = JSON.stringify(safe); } catch (_) { json = "[unserializable]"; }
      log(`[ZK MusicCap] ${json.slice(0, LOG_JSON_CAP)}`);
    }
    if (!track) return { captured: false, track: null, musicish };
    const record = recordTrack(track, { threadID: event.threadID, now: opts.now });
    log(`[ZK MusicCap] cataloged title="${record.title}" artist="${record.artist}" mediaFbid=${record.mediaContentFbid ? "yes" : "no"} audioAsset=${record.audioAssetId ? "yes" : "no"} attachmentFbid=${record.attachmentFbid ? "yes" : "no"} seen=${record.seenCount}`);
    return { captured: true, track: record, musicish: true };
  } catch (_) {
    return { captured: false, track: null };
  }
}

module.exports = {
  captureFromEvent,
  extractMusicSticker,
  recordTrack,
  findMatches,
  loadCatalog,
  catalogPath,
  catalogKey,
  normalizeText,
  scoreMatch,
  sanitizeForLog,
  CATALOG_VERSION,
  _test: {
    reset(file) {
      catalogState = null;
      seenMessages.clear();
      if (file) process.env.ZK_MUSIC_CATALOG_PATH = file;
    },
    seenRecently,
    seenMessages
  }
};
