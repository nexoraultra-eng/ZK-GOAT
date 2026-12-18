"use strict";

/**
 * ZK FCA — Messenger music search + music sticker send
 * Original code by ZK Zihad for ZK Bot (v2.8.0).
 *
 * searchMusic(query, { limit }):
 *   1. Best-effort Facebook GraphQL music search (the web
 *      music picker surface). Persisted-doc shapes change
 *      often, so results are extracted generically and any
 *      failure falls through instead of breaking the command.
 *   2. iTunes Search API fallback for track metadata
 *      (title/artist/album/duration/cover/preview).
 *   Resolves { tracks, source, rateLimited } — a Facebook
 *   rate limit is mapped to rateLimited:true while the
 *   iTunes fallback still answers.
 *
 * sendMusicSticker(track, threadID, opts):
 *   - Tracks carrying an fbMusicId first attempt the native
 *     Messenger music-sticker payload (best effort; the
 *     exact live payload is unverified until deploy test).
 *   - Any native failure (or no fbMusicId) falls back to a
 *     cover image + preview audio attachment send, so the
 *     user always receives something musical.
 *
 * All errors are classified (zkErrorClass); Facebook rate
 * limits map to class "rate-limit" with code "RATE_LIMITED".
 */

const zkErrors = require("../src/zkErrors");
const { buildCommonForm } = require("./http");

const SEND_URL = "https://www.facebook.com/messaging/send/";
const ITUNES_URL = "https://itunes.apple.com/search";
const MUSIC_FRIENDLY_NAME = "ZKMusicSearchQuery";

function dual(promise, callback) {
  if (typeof callback === "function") {
    promise.then((v) => callback(null, v), (e) => callback(e));
  }
  return promise;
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

function validationError(message) {
  const err = new Error(message);
  err.zkErrorClass = "validation";
  return err;
}

function isRateLimited(err) {
  if (!err) return false;
  if (err.zkErrorClass === "rate-limit") return true;
  const text = `${err.message || ""} ${err.code || ""} ${err.error || ""}`;
  return /rate.?limit|too many requests|temporarily blocked|RATE_LIMITED/i.test(text) || Number(err.code) === 32;
}

function rateLimitedError(message) {
  const err = new Error(message || "Facebook music search is rate limited — try again shortly");
  err.zkErrorClass = "rate-limit";
  err.code = "RATE_LIMITED";
  return err;
}

function normalizeTrack(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  const title = raw.title || raw.trackName || raw.name || raw.song_title || "";
  const artist = raw.artist || raw.artistName || raw.artist_name || raw.singer || "";
  if (!title && !artist) return null;
  const coverRaw = raw.coverUrl || raw.artworkUrl600 || raw.artworkUrl100 || raw.cover || raw.image || "";
  return {
    id: String(raw.id || raw.trackId || raw.fbMusicId || raw.musicId || ""),
    fbMusicId: raw.fbMusicId ? String(raw.fbMusicId) : null,
    title: String(title || "Unknown title"),
    artist: String(artist || "Unknown artist"),
    album: String(raw.album || raw.collectionName || ""),
    durationMs: Number(raw.durationMs || raw.trackTimeMillis || raw.duration_ms || 0) || 0,
    coverUrl: String(coverRaw || "").replace("100x100bb", "600x600bb"),
    previewUrl: String(raw.previewUrl || raw.preview_url || raw.audioUrl || ""),
    url: String(raw.url || raw.trackViewUrl || raw.link || ""),
    source: source || raw.source || "unknown"
  };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (!totalSec) return "";
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function buildMusicCaption(track) {
  const t = normalizeTrack(track, track && track.source) || track || {};
  const lines = [`🎵 ${t.title || "Unknown title"}`, `🎤 ${t.artist || "Unknown artist"}`];
  if (t.album) lines.push(`💿 ${t.album}`);
  const dur = formatDuration(t.durationMs);
  if (dur) lines.push(`⏱️ ${dur}`);
  // v2.8.9: no "ZK Bot • by ZK Zihad" footer in replies (ZK Zihad).
  return lines.join("\n");
}

/** Fallback send form: caption + cover/preview attachments. */
function buildMusicFallbackMessage(track) {
  const t = normalizeTrack(track, track && track.source) || {};
  const attachment = [];
  if (t.coverUrl) attachment.push(t.coverUrl);
  if (t.previewUrl) attachment.push(t.previewUrl);
  const form = { body: buildMusicCaption(t) };
  if (attachment.length) form.attachment = attachment;
  return form;
}

const ITUNES_TIMEOUT_MS = 8000;

async function searchMusicItunes(query, { limit = 5, fetchImpl, timeoutMs = ITUNES_TIMEOUT_MS } = {}) {
  const fetchFn = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    const err = new Error("fetch is not available for iTunes music search");
    err.zkErrorClass = "network";
    throw err;
  }
  const url = `${ITUNES_URL}?${new URLSearchParams({
    term: String(query || ""),
    media: "music",
    entity: "song",
    limit: String(Math.min(Math.max(Number(limit) || 5, 1), 25))
  }).toString()}`;
  // v2.9.1: hard timeout — a hung iTunes request must never
  // leave _music silent (the command wraps this too, but the
  // abort also frees the socket).
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller && timeoutMs > 0
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  let res;
  try {
    res = await fetchFn(url, {
      headers: { "User-Agent": "ZKBot/2.8" },
      signal: controller ? controller.signal : undefined
    });
  } catch (err) {
    if (controller && controller.signal.aborted) {
      const timeoutErr = new Error(`iTunes music search timed out after ${timeoutMs}ms`);
      timeoutErr.zkErrorClass = "network";
      timeoutErr.code = "ZK_TIMEOUT";
      throw timeoutErr;
    }
    throw classifiedError(err);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res || !res.ok) {
    const err = new Error(`iTunes music search failed (HTTP ${res ? res.status : "no response"})`);
    err.zkErrorClass = res && res.status === 429 ? "rate-limit" : "network";
    if (err.zkErrorClass === "rate-limit") err.code = "RATE_LIMITED";
    err.statusCode = res ? res.status : null;
    throw err;
  }
  const data = typeof res.json === "function" ? await res.json() : res.json;
  const results = data && Array.isArray(data.results) ? data.results : [];
  return results.map((r) => normalizeTrack(r, "itunes")).filter(Boolean);
}

function extractFbTracks(parsed, limit) {
  const tracks = [];
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 8 || tracks.length >= limit) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      const title = node.title || node.song_title || node.track_title;
      const artist = node.artist || node.artist_name || node.singer;
      const fbId = node.music_id || node.song_id || node.audio_id;
      if (title && (artist || fbId)) {
        const track = normalizeTrack(
          {
            id: fbId || node.id,
            fbMusicId: fbId || null,
            title,
            artist,
            album: node.album || node.album_title,
            durationMs: node.duration_ms || node.durationMs,
            coverUrl: node.cover_url || node.image_url || node.artwork_url,
            previewUrl: node.preview_url || node.audio_url
          },
          "facebook"
        );
        if (track) tracks.push(track);
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
}

function createMusic(session, http, graphql, sender, deps = {}) {
  const fetchImpl = deps.fetchImpl || null;

  async function searchMusicImpl(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) throw validationError("Please pass a song name to search");
    const limit = Math.min(Math.max(Number(opts.limit) || 5, 1), 25);
    let rateLimited = false;

    // 1) Facebook GraphQL music search (best effort).
    if (graphql && typeof graphql.postGraphql === "function" && !opts.itunesOnly) {
      try {
        const parsed = await graphql.postGraphql({
          friendlyName: MUSIC_FRIENDLY_NAME,
          docId: deps.musicSearchDocId || "",
          variables: { query: q, count: limit },
          query:
            "query ZKMusicSearchQuery($query: String, $count: Int) { music_search(query: $query, count: $count) { results { music_id title artist album duration_ms cover_url preview_url } } }"
        });
        const tracks = extractFbTracks(parsed, limit);
        if (tracks.length) return { tracks, source: "facebook", rateLimited: false };
      } catch (err) {
        if (isRateLimited(err)) rateLimited = true;
        // Session-dead verdicts are authoritative: do not mask
        // a dead session behind a public API answer.
        if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
        // otherwise fall through to iTunes
      }
    }

    // 2) iTunes fallback.
    try {
      const tracks = await searchMusicItunes(q, { limit, fetchImpl });
      return { tracks, source: "itunes", rateLimited };
    } catch (err) {
      if (rateLimited && !isRateLimited(err)) throw rateLimitedError();
      throw classifiedError(err);
    }
  }

  function searchMusic(query, opts, callback) {
    if (typeof opts === "function") {
      callback = opts;
      opts = {};
    }
    return dual(searchMusicImpl(query, opts || {}).catch((e) => { throw classifiedError(e); }), callback);
  }

  async function sendNativeMusicSticker(track, threadID, opts) {
    if (!http || typeof http.postForm !== "function") {
      const err = new Error("HTTP layer unavailable for music sticker send");
      err.zkErrorClass = "network";
      throw err;
    }
    const offlineId = `${Date.now()}${Math.floor(Math.random() * 100000)}`;
    const form = buildCommonForm(session, {
      client: "mercury",
      action_type: "ma-type:user-generated-message",
      message_id: offlineId,
      offline_threading_id: offlineId,
      source: "source:chat:web",
      body: "",
      has_attachment: "false",
      timestamp: String(Date.now()),
      // Best-effort native music sticker payload (unverified
      // live; any rejection degrades to the fallback send).
      music_sticker_id: String(track.fbMusicId),
      song_id: String(track.fbMusicId),
      sticker_id: String(track.fbMusicId)
    });
    if (opts && opts.isSingleUser) form.other_user_fbid = String(threadID);
    else form.thread_fbid = String(threadID);
    if (opts && opts.replyToMessage) form.replied_to_message_id = String(opts.replyToMessage);
    const res = await http.postForm(SEND_URL, form);
    let parsed = null;
    try {
      parsed = typeof res.json === "function" ? res.json() : null;
    } catch (_) {
      parsed = null;
    }
    const fbError =
      parsed && (parsed.error || parsed.errorSummary)
        ? parsed.errorSummary || `Facebook error ${parsed.error}`
        : null;
    if (fbError || (res && res.status >= 400)) {
      const err = new Error(fbError || `Music sticker send failed (HTTP ${res && res.status})`);
      err.zkErrorClass = isRateLimited({ message: fbError }) ? "rate-limit" : "unknown";
      if (err.zkErrorClass === "rate-limit") err.code = "RATE_LIMITED";
      throw err;
    }
    return { threadID: String(threadID), messageID: offlineId, timestamp: Date.now(), via: "music-sticker" };
  }

  async function sendMusicStickerImpl(track, threadID, opts = {}) {
    if (threadID == null || String(threadID).trim() === "") {
      throw validationError("Please pass a threadID to send the music sticker to");
    }
    const normalized = normalizeTrack(track, track && track.source);
    if (!normalized) throw validationError("Please pass a track from searchMusic");
    const tid = String(threadID);

    if (normalized.fbMusicId && !opts.forceFallback) {
      try {
        return await sendNativeMusicSticker(normalized, tid, opts);
      } catch (err) {
        if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
        // fall through to cover + preview fallback
      }
    }

    if (!sender || typeof sender.sendMessage !== "function") {
      const err = new Error("Sender unavailable for music fallback send");
      err.zkErrorClass = "network";
      throw err;
    }
    const form = buildMusicFallbackMessage(normalized);
    try {
      const result = await sender.sendMessage(form, tid, null, opts.replyToMessage || null, opts.isSingleUser);
      return { ...result, via: "fallback" };
    } catch (err) {
      if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
      if (!form.attachment) throw err;
      // v2.9.1: attachment send failed (bad cover/preview URL
      // is the usual cause) — the caption alone must still go
      // out so _music never ends in silence.
      const result = await sender.sendMessage(
        { body: form.body },
        tid,
        null,
        opts.replyToMessage || null,
        opts.isSingleUser
      );
      return { ...result, via: "fallback-text" };
    }
  }

  function sendMusicSticker(track, threadID, opts, callback) {
    if (typeof opts === "function") {
      callback = opts;
      opts = {};
    }
    return dual(
      sendMusicStickerImpl(track, threadID, opts || {}).catch((e) => { throw classifiedError(e); }),
      callback
    );
  }

  return { searchMusic, sendMusicSticker };
}

module.exports = {
  createMusic,
  normalizeTrack,
  formatDuration,
  buildMusicCaption,
  buildMusicFallbackMessage,
  searchMusicItunes,
  extractFbTracks,
  isRateLimited,
  ITUNES_TIMEOUT_MS
};
