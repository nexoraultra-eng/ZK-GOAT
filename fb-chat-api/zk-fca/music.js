"use strict";

/**
 * ZK FCA — Messenger music search + music sticker send
 * Original code by ZK Zihad for ZK Bot (v2.8.0, deep-fixed v2.9.8).
 *
 * Wire-format facts this module is built on (researched
 * 2026-12-18, facts only — all code here is original):
 *   - Lightspeed sends are label-"46" tasks. The send payload
 *     carries thread_id, otid (string), source, send_type,
 *     sync_group, text, sticker_id, attachment_fbids,
 *     reply_metadata, initiating_source, skip_url_preview_gen,
 *     text_has_links and multitab_env (mautrix-meta's public
 *     SendMessageTask shape; fca-nx's own MQTT send builds the
 *     same payload).
 *   - SendType: TEXT=1, STICKER=2, MEDIA=3, FORWARD=5,
 *     EXTERNAL_MEDIA=7 (mautrix-meta table.SendType).
 *   - A music sticker reaches clients as a server-built XMA
 *     attachment (title/subtitle texts, preview image and a
 *     playable audio URL); there is no music-specific send
 *     field. The client asks for it with a STICKER send
 *     (send_type 2 + sticker_id) or a MEDIA re-share
 *     (send_type 3 + attachment_fbids) of the music content
 *     id. fca-nx exposes api.lsTask for raw LS tasks and its
 *     ack router understands the send_message_mqtt task type,
 *     which yields the real messageID as proof of creation.
 *   - Meta's audio-asset shape (Instagram Audio API docs):
 *     audio_id, title, display_artist,
 *     cover_artwork_thumbnail_uri, duration_in_ms. Facebook
 *     music-search results are extracted against these keys
 *     plus the older music_id/song_id spellings.
 *   - A received music sticker's content (mautrix-meta
 *     slidetypes.MessageContentMusicSticker, read
 *     2026-12-19) carries BOTH ids: media_content_fbid and
 *     audio_asset_id, plus audio_track {
 *     web_30s_preview_download_url, title, display_artist },
 *     attribution_link and preview_url. The send side
 *     therefore tries the media-content id first (the
 *     server-built XMA's own id), then the audio-asset id,
 *     as sticker_id (send_type 2) and as attachment_fbids
 *     (send_type 3), each fetch-back verified.
 *   - No public Facebook GraphQL music-search doc_id exists
 *     (re-searched 2026-12-19: mautrix-meta, fca forks and
 *     Meta's own Audio API docs publish asset fields but no
 *     Messenger catalog-search document). The FB search
 *     below is therefore a bounded multi-strategy probe:
 *     a persisted doc when ZK_MUSIC_SEARCH_DOC_ID is set,
 *     then non-persisted query texts against the likely
 *     catalog fields, each logged with its outcome, then
 *     the iTunes fallback. ZK_MUSIC_SEARCH_QUERY /
 *     ZK_MUSIC_SEARCH_FRIENDLY_NAME override the text
 *     strategies when a real capture becomes available.
 *   - v2.9.33: the probe returned tracks=0 live, so
 *     native ids now also come from CAPTURE: incoming
 *     music stickers are cataloged (scripts/cmds/assets/
 *     zkMusicCatalog.js) with their media/audio/
 *     attachment ids, and _music re-shares catalog hits
 *     natively — MEDIA shape (send_type 3 +
 *     attachment_fbids) first for captured tracks, then
 *     the sticker shapes, all fetch-back verified.
 *   - v2.9.35 research (2026-12-19, public sources):
 *     Facebook's music catalog search is mobile-app-only
 *     (Messenger music stickers, profile music and story
 *     music all live in the apps; facebook.com has no
 *     music picker), and no Messenger music-search
 *     doc_id is published anywhere clean (mautrix-meta's
 *     GraphQL package, fca-nx docs and Comet query-name
 *     searches all come up empty; Meta's GraphQL is
 *     persisted-query only and doc_ids rotate roughly
 *     monthly, so a hardcoded id would rot anyway). The
 *     one documented catalog-search wire in Meta's
 *     stack is Instagram's private music API
 *     (i.instagram.com/api/v1/music/search/,
 *     music/audio_global_search/, music/search_v2/ —
 *     instagrapi's search_music, instagram-private-api's
 *     MusicRepository, WIMN's measured chain): tracks
 *     carry audio_asset_id, audio_cluster_id,
 *     is_eligible_for_vinyl_sticker,
 *     cover_artwork_thumbnail_uri, duration_in_ms and
 *     progressive_download_url — the same Alacorn
 *     catalog fields a received Messenger music sticker
 *     carries, so an IG audio_asset_id is the best
 *     public candidate for the LS sticker send (still
 *     only live-verifiable). IG auth is an IG session:
 *     Authorization "Bearer IGT:2:" + base64 JSON
 *     {ds_user_id, sessionid} (instagrapi's
 *     login_by_sessionid shape) plus an IG Android
 *     User-Agent; a Facebook cookie alone cannot mint
 *     it, so the IG strategy runs only when
 *     ZK_IG_SESSIONID is configured. The FB probe
 *     stays as discovery: zero-track responses now log
 *     a sanitized response shape and failures log the
 *     full GraphQL error text (including any
 *     "Did you mean" field suggestions), so one live
 *     run shows exactly what Facebook answered.
 *
 * searchMusic(query, { limit }):
 *   1. Facebook GraphQL persisted doc when one is
 *      configured (ZK_MUSIC_SEARCH_DOC_ID / captured
 *      query) — a real capture outranks everything.
 *   2. Instagram catalog search (v2.9.35) when an IG
 *      session is configured (ZK_IG_SESSIONID): the
 *      documented Meta catalog wire; tracks carry real
 *      audio_asset ids for the native LS send.
 *   3. Facebook GraphQL text-strategy probe (bounded,
 *      shape-logged discovery) when a session GraphQL
 *      surface exists (ZK FCA postGraphql, or the nx
 *      adapter's httpPost shim). Any failure except
 *      auth/checkpoint falls through.
 *   4. iTunes Search API fallback for track metadata
 *      (title/artist/album/duration/cover/30s preview).
 *   Resolves { tracks, source, rateLimited }.
 *
 * sendMusicSticker(track, threadID, opts) fallback chain —
 * every step either lands something visible + playable or
 * throws a classified error for the caller's error box:
 *   1. Native LS sticker task (send_type 2 + sticker_id)
 *      via deps.lsTask (nx: api.lsTask).
 *   2. Native LS media re-share task (send_type 3 +
 *      attachment_fbids) when step 1 hard-fails (skipped on
 *      ack timeout — the sticker may already exist).
 *   3. Sender sticker send (ZK: OldMessage HTTP sticker_id;
 *      nx: sendMessage sticker path) on hard failures.
 *   4. Cover card + 30s preview audio attachments with a
 *      caption (title, artist, "▶️ preview").
 *   5. Caption-only send when attachments fail.
 *
 * All errors are classified (zkErrorClass); Facebook rate
 * limits map to class "rate-limit" with code "RATE_LIMITED".
 */

const zkErrors = require("../src/zkErrors");

const ITUNES_URL = "https://itunes.apple.com/search";
const MUSIC_FRIENDLY_NAME = "ZKMusicSearchQuery";
const ITUNES_TIMEOUT_MS = 8000;
const FB_SEARCH_TIMEOUT_MS = 4000;
// v2.9.32: the FB catalog probe runs several bounded
// strategies; the whole probe stays inside one budget so a
// dead strategy can never starve the iTunes fallback.
// v2.9.35: six text strategies share a 12s budget.
const FB_SEARCH_BUDGET_MS = 12000;
const FB_STRATEGY_TIMEOUT_MS = 2500;
// v2.9.35: Instagram catalog search bounds (documented
// private-API wire; see header research notes).
const IG_API_BASE = "https://i.instagram.com/api/v1";
const IG_SEARCH_BUDGET_MS = 10000;
const IG_ENDPOINT_TIMEOUT_MS = 5000;
const IG_DEFAULT_APP_ID = "567067343352427";
// IG rejects outdated app versions outright (WIMN's
// measured rule), so the UA is env-overridable
// (ZK_IG_USER_AGENT) when this one ages out.
const IG_DEFAULT_USER_AGENT =
  "Instagram 360.0.0.46.88 Android (34/14; 480dpi; 1080x2400; samsung; SM-S918B; dm3q; qcom; en_US; 673519483)";
const LS_TASK_TIMEOUT_MS = 8000;
// Lightspeed send-task constants (see header facts).
const LS_SEND_LABEL = "46";
const LS_SEND_TASK_ID = 400;
const LS_SEND_VERSION_ID = "24804310205905615";
const LS_SOURCE = 2097153;
const SEND_TYPE_STICKER = 2;
const SEND_TYPE_MEDIA = 3;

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

function isSessionDead(err) {
  return Boolean(err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint"));
}

function errorText(err) {
  if (!err) return "";
  return String(err.message || err.error || err || "");
}

function isTimeoutError(err) {
  if (!err) return false;
  if (err.code === "ZK_TIMEOUT") return true;
  return /timed out|timeout/i.test(errorText(err));
}

function generateOtid() {
  // 64-bit offline threading id as a string: millisecond
  // timestamp in the high bits, random low bits.
  const high = BigInt(Date.now()) << 22n;
  const low = BigInt(Math.floor(Math.random() * 4194304));
  return String(high | low);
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

function durationMsOf(raw) {
  const direct = Number(raw.durationMs || raw.trackTimeMillis || raw.duration_ms || raw.duration_in_ms || raw.durationInMs || 0);
  if (direct > 0) return direct;
  const plain = Number(raw.duration || 0);
  if (plain > 0) return plain > 10000 ? plain : plain * 1000;
  return 0;
}

function audioAssetIdOf(raw) {
  const id = firstString(raw, [
    "audio_asset_id", "audioAssetId", "audio_id", "audioId"
  ]);
  return id || null;
}

function mediaContentFbidOf(raw) {
  const id = firstString(raw, [
    "media_content_fbid", "mediaContentFBID", "mediaContentFbid", "media_content_id"
  ]);
  return id || null;
}

function attachmentFbidOf(raw) {
  const id = firstString(raw, [
    "attachment_fbid", "attachmentFbid", "attachmentFBID"
  ]);
  return id || null;
}

function fbMusicIdOf(raw) {
  // Compat id for older callers: the media-content id (the
  // XMA's own id) wins, then the audio-asset id, then the
  // legacy spellings.
  const id = mediaContentFbidOf(raw) || audioAssetIdOf(raw) || firstString(raw, [
    "fbMusicId", "music_id", "song_id", "songId", "musicId"
  ]);
  return id || null;
}

function normalizeTrack(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  // v2.9.32: received music stickers nest the track under
  // audio_track { title, display_artist,
  // web_30s_preview_download_url } — flatten it so search
  // results in that shape normalize like flat ones.
  const nested = raw.audio_track && typeof raw.audio_track === "object" ? raw.audio_track : {};
  const merged = { ...nested, ...raw };
  const title = firstString(merged, ["title", "trackName", "song_title", "track_title", "name"]);
  const artist = firstString(merged, [
    "artist", "artistName", "display_artist", "artist_name", "singer", "subtitle"
  ]);
  if (!title && !artist) return null;
  const audioAssetId = audioAssetIdOf(merged);
  // v2.9.35: IG catalog tracks also carry the cluster id
  // (the song grouping Meta's music-note wire sends next
  // to audio_asset_id) — kept for completeness.
  const audioClusterId = firstString(merged, ["audio_cluster_id", "audioClusterId"]) || null;
  const mediaContentFbid = mediaContentFbidOf(merged);
  // v2.9.33: captured catalog tracks carry the attachment
  // fbid of the received sticker — the id a send_type 3
  // re-share is built around.
  const attachmentFbid = attachmentFbidOf(merged);
  const fbMusicId = fbMusicIdOf(merged);
  const coverRaw =
    imageUrlOf(merged.coverUrl) ||
    imageUrlOf(merged.cover_artwork_thumbnail_uri) ||
    imageUrlOf(merged.cover_artwork_uri) ||
    imageUrlOf(merged.artworkUrl600) ||
    imageUrlOf(merged.artworkUrl100) ||
    imageUrlOf(merged.cover_url) ||
    imageUrlOf(merged.image_url) ||
    imageUrlOf(merged.artwork_url) ||
    imageUrlOf(merged.cover) ||
    imageUrlOf(merged.image) ||
    imageUrlOf(merged.thumbnail);
  const startTimeRaw = Number(merged.startTime != null ? merged.startTime : merged.start_time);
  return {
    id: String(merged.id || merged.trackId || fbMusicId || ""),
    fbMusicId,
    audioAssetId,
    audioClusterId,
    mediaContentFbid,
    attachmentFbid,
    songId: fbMusicId,
    title: String(title || "Unknown title"),
    artist: String(artist || "Unknown artist"),
    album: String(merged.album || merged.collectionName || merged.album_title || merged.collection_name || ""),
    durationMs: durationMsOf(merged),
    coverUrl: String(coverRaw || "").replace("100x100bb", "600x600bb"),
    previewUrl: firstString(merged, [
      "previewUrl", "preview_url", "web_30s_preview_download_url",
      "preview_download_url", "download_url", "playable_url",
      "audioUrl", "audio_url", "fast_start_progressive_download_url",
      "progressive_download_url"
    ]),
    url: String(merged.url || merged.trackViewUrl || merged.attribution_link || merged.link || ""),
    startTime: Number.isFinite(startTimeRaw) && startTimeRaw > 0 ? startTimeRaw : 0,
    vinylEligible: merged.is_eligible_for_vinyl_sticker === true,
    source: source || merged.source || "unknown"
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
  if (t.previewUrl) lines.push("▶️ preview (30s) — tap the audio to listen");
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

/**
 * Lightspeed label-46 send payload for a native music
 * sticker. sendType STICKER (2) carries sticker_id; MEDIA
 * (3) carries attachment_fbids. Shape mirrors the public
 * SendMessageTask fields (see header).
 */
function buildMusicLsPayload(track, threadID, { sendType, otid, replyToMessage, idKind } = {}) {
  const t = normalizeTrack(track, track && track.source) || {};
  // v2.9.32: a music sticker carries two ids — the
  // media-content id (the server-built XMA) and the
  // audio-asset id. idKind picks which one this attempt
  // sends; the compat fbMusicId is the last resort.
  // v2.9.33: a MEDIA re-share (send_type 3) of a captured
  // sticker carries its attachment fbid first — that is
  // the id the received XMA itself is addressed by.
  const sendId = idKind === "audio"
    ? (t.audioAssetId || t.fbMusicId)
    : sendType === SEND_TYPE_MEDIA
      ? (t.attachmentFbid || t.mediaContentFbid || t.fbMusicId)
      : (t.mediaContentFbid || t.fbMusicId);
  const payload = {
    thread_id: String(threadID),
    otid: String(otid || generateOtid()),
    source: LS_SOURCE,
    send_type: sendType,
    sync_group: 1,
    text: null,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: 0,
    multitab_env: 0,
    metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
  };
  if (sendType === SEND_TYPE_STICKER) payload.sticker_id = String(sendId);
  if (sendType === SEND_TYPE_MEDIA) payload.attachment_fbids = [String(sendId)];
  if (replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return payload;
}

/** Native LS attempts, in order, as lsTask option bags. */
function buildNativeMusicTasks(track, threadID, opts = {}) {
  const t = normalizeTrack(track, track && track.source) || {};
  // v2.9.32: try the media-content id before the
  // audio-asset id, sticker shape before media shape,
  // deduped when both ids collapse to one value.
  // v2.9.33: a catalog track was captured from a real
  // received sticker, so its faithful re-share is the
  // MEDIA shape (send_type 3 + attachment_fbids) first;
  // sticker shapes follow as fallbacks.
  const reshare = opts.reshare === true || t.source === "catalog";
  const shapes = reshare
    ? [
        { kind: "media", sendType: SEND_TYPE_MEDIA, idKind: "media" },
        { kind: "sticker", sendType: SEND_TYPE_STICKER, idKind: "media" },
        { kind: "sticker-audio", sendType: SEND_TYPE_STICKER, idKind: "audio" },
        { kind: "media-audio", sendType: SEND_TYPE_MEDIA, idKind: "audio" }
      ]
    : [
        { kind: "sticker", sendType: SEND_TYPE_STICKER, idKind: "media" },
        { kind: "sticker-audio", sendType: SEND_TYPE_STICKER, idKind: "audio" },
        { kind: "media", sendType: SEND_TYPE_MEDIA, idKind: "media" },
        { kind: "media-audio", sendType: SEND_TYPE_MEDIA, idKind: "audio" }
      ];
  const seen = new Set();
  const attempts = [];
  for (const { kind, sendType, idKind } of shapes) {
    const sendId = idKind === "audio"
      ? (t.audioAssetId || t.fbMusicId)
      : sendType === SEND_TYPE_MEDIA
        ? (t.attachmentFbid || t.mediaContentFbid || t.fbMusicId)
        : (t.mediaContentFbid || t.fbMusicId);
    if (!sendId) continue;
    const key = `${sendType}:${sendId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const otid = generateOtid();
    const payload = buildMusicLsPayload(t, threadID, {
      sendType,
      otid,
      idKind,
      replyToMessage: opts.replyToMessage
    });
    attempts.push({
      kind,
      otid,
      lsTaskOpts: {
        // send_message_mqtt ack routing extracts the real
        // messageID, so a resolved task proves the server
        // created the message (a null extraction rejects).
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
    });
  }
  return attempts;
}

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
  const seenKeys = new Set();
  const seenNodes = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || tracks.length >= limit) return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    if (!Array.isArray(node)) {
      // Relay edges wrap the asset in { node: {...} } — the
      // walk reaches the inner node on its own; a node counts
      // as a track when it carries a title plus an artist or
      // a Facebook music/audio id. v2.9.32: the title may
      // live in a nested audio_track (received-sticker shape).
      const nested = node.audio_track && typeof node.audio_track === "object" ? node.audio_track : {};
      const fbId = fbMusicIdOf(node) || (node.id != null ? String(node.id) : null);
      const title = firstString(node, ["title", "song_title", "track_title", "name"]) || firstString(nested, ["title"]);
      const artist = firstString(node, ["display_artist", "artist", "artist_name", "singer", "subtitle"]) || firstString(nested, ["display_artist", "artist"]);
      if (title && (artist || fbId)) {
        const track = normalizeTrack({ ...node, fbMusicId: fbId }, "facebook");
        if (track) {
          const key = track.fbMusicId || `${track.title}|${track.artist}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            tracks.push(track);
          }
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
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

// v2.9.32: FB catalog search strategies. No public
// Messenger music-search doc_id exists, so the search runs
// a persisted doc when one is configured, then bounded
// non-persisted query texts against the catalog fields the
// public asset shapes use (audio_asset_id /
// media_content_fbid / audio_track). Every strategy is
// logged with its outcome; the first with tracks wins.
const FB_TRACK_FIELDS =
  "id audio_asset_id audio_id music_id media_content_fbid title display_artist artist " +
  "duration_in_ms duration_ms cover_artwork_thumbnail_uri cover_artwork_uri cover_url " +
  "web_30s_preview_download_url preview_url download_url is_eligible_for_vinyl_sticker " +
  "audio_track { title display_artist web_30s_preview_download_url }";

function buildFbSearchStrategies(query, limit, deps = {}) {
  const q = String(query || "");
  const count = Math.min(Math.max(Number(limit) || 5, 1), 25);
  const docId = deps.musicSearchDocId || process.env.ZK_MUSIC_SEARCH_DOC_ID || "";
  const friendlyName = deps.musicSearchFriendlyName || process.env.ZK_MUSIC_SEARCH_FRIENDLY_NAME || MUSIC_FRIENDLY_NAME;
  const queryOverride = deps.musicSearchQuery || process.env.ZK_MUSIC_SEARCH_QUERY || "";
  // Extra variables are harmless when a field ignores
  // them, and the MUSIC-typed strategies below read
  // search_type / type from this same bag.
  const variables = { query: q, search_query: q, count, first: count, search_type: "MUSIC", type: "MUSIC" };
  const strategies = [];
  if (docId) {
    strategies.push({ name: "doc", docId: String(docId), friendlyName, variables });
  }
  if (queryOverride) {
    strategies.push({ name: "env-query", docId: "", friendlyName, variables, query: String(queryOverride) });
    return strategies;
  }
  strategies.push(
    {
      name: "music_search",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { music_search(query: $query, count: $count) { results { ${FB_TRACK_FIELDS} } } }`
    },
    {
      name: "viewer-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { viewer { music_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } } }`
    },
    {
      name: "audio-search",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { audio_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    },
    // v2.9.35 discovery round 2: the typed-search and
    // typeahead surfaces are the other places a catalog
    // search can hide in FB's schema. Each costs one
    // bounded request and its outcome (including any
    // "Did you mean" suggestion) is logged, so a live
    // run either finds tracks or names the real field.
    {
      name: "search-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { search(query: $query, search_type: MUSIC, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    },
    {
      name: "viewer-audio",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { viewer { audio_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } } }`
    },
    {
      name: "typeahead-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { typeahead_search(query: $query, type: MUSIC, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    }
  );
  return strategies;
}

/**
 * v2.9.35: sanitized shape of a GraphQL response for the
 * zero-track log line — key paths and value kinds only,
 * never values (a response can carry session-shaped
 * strings). Turns "tracks=0" into "tracks=0
 * shape=data.music_search:null" so the next live run
 * shows what Facebook actually answered.
 */
function describeFbShape(parsed) {
  if (!parsed || typeof parsed !== "object") return "non-object";
  const parts = [];
  const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : typeof v);
  const walk = (node, path, depth) => {
    if (parts.length >= 10) return;
    if (depth > 0) parts.push(`${path}:${kindOf(node)}`);
    if (depth >= 2 || !node || typeof node !== "object" || Array.isArray(node)) return;
    for (const key of Object.keys(node).slice(0, 8)) {
      walk(node[key], path ? `${path}.${key}` : key, depth + 1);
      if (parts.length >= 10) return;
    }
  };
  walk(parsed, "", 0);
  return parts.join(",") || "empty";
}

function firstGraphqlError(parsed) {
  const errors = parsed && Array.isArray(parsed.errors) ? parsed.errors : [];
  const first = errors.find((e) => e && e.message);
  return first ? String(first.message).slice(0, 200) : "";
}

// ---------- Instagram catalog search (v2.9.35) ----------
//
// The documented Meta catalog wire (instagrapi
// search_music -> music/audio_global_search/;
// instagram-private-api MusicRepository -> music/search/;
// WIMN's measured chain POST music/search_v2 ->
// audio_global_search). Auth is an IG session, which a
// Facebook cookie cannot mint, so this runs only when
// ZK_IG_SESSIONID (or deps.igSessionId) is configured.
// Tracks normalize through the same asset fields the
// Messenger sticker carries (audio_asset_id,
// is_eligible_for_vinyl_sticker, cover/duration/preview),
// and the native LS send tries the audio-asset id.

function igMusicConfig(deps = {}) {
  const sessionId = String(deps.igSessionId || process.env.ZK_IG_SESSIONID || "").trim();
  if (!sessionId) return null;
  let dsUserId = String(deps.igDsUserId || process.env.ZK_IG_DS_USER_ID || "").trim();
  if (!dsUserId) {
    // An IG sessionid starts with the ds_user_id
    // ("<id>:<...>:<...>"), URL-encoded on the wire.
    try {
      const head = decodeURIComponent(sessionId).split(":")[0];
      if (/^\d+$/.test(head)) dsUserId = head;
    } catch (_) { /* malformed sessionid — auth will fail closed below */ }
  }
  return {
    sessionId,
    dsUserId,
    appId: String(deps.igAppId || process.env.ZK_IG_APP_ID || IG_DEFAULT_APP_ID),
    userAgent: String(deps.igUserAgent || process.env.ZK_IG_USER_AGENT || IG_DEFAULT_USER_AGENT)
  };
}

function igUuid() {
  try {
    return require("node:crypto").randomUUID();
  } catch (_) {
    return `zk-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

function buildIgAuthHeaders(cfg) {
  // instagrapi's login_by_sessionid identity: a Bearer
  // IGT:2 token whose payload is base64 JSON of
  // {ds_user_id, sessionid, should_use_header_over_cookies}.
  const payload = Buffer.from(JSON.stringify({
    ds_user_id: cfg.dsUserId,
    sessionid: cfg.sessionId,
    should_use_header_over_cookies: true
  }), "utf8").toString("base64");
  const deviceId = igUuid();
  return {
    Authorization: `Bearer IGT:2:${payload}`,
    "X-IG-App-ID": cfg.appId,
    "X-IG-Device-ID": deviceId,
    "X-IG-Android-ID": `android-${deviceId.replace(/-/g, "").slice(0, 16)}`,
    "X-IG-Connection-Type": "WIFI",
    "Accept-Language": "en-US",
    "User-Agent": cfg.userAgent,
    Cookie: `sessionid=${cfg.sessionId}${cfg.dsUserId ? `; ds_user_id=${cfg.dsUserId}` : ""}`
  };
}

function extractIgTracks(parsed, limit) {
  const tracks = [];
  const seen = new Set();
  const seenNodes = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || tracks.length >= limit) return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    if (!Array.isArray(node)) {
      // IG wraps hits as { track: {...} } or
      // { audio: {...} }; the walk reaches the inner
      // object on its own. A catalog track must carry
      // an audio_asset_id — that id is the whole point
      // of this strategy.
      const assetId = audioAssetIdOf(node);
      const title = firstString(node, ["title", "track_title", "name"]);
      if (assetId && title && !seen.has(assetId)) {
        const track = normalizeTrack(node, "instagram");
        if (track) {
          seen.add(assetId);
          tracks.push(track);
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
}

function igEndpointPlans(query) {
  const q = String(query || "");
  const searchSessionId = igUuid();
  const browseSessionId = igUuid();
  return [
    {
      name: "music/search",
      method: "GET",
      url: `${IG_API_BASE}/music/search/?${new URLSearchParams({
        query: q,
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId
      }).toString()}`,
      body: null
    },
    {
      name: "music/audio_global_search",
      method: "POST",
      url: `${IG_API_BASE}/music/audio_global_search/`,
      body: {
        query: q,
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId,
        serp_session_id: igUuid()
      }
    },
    {
      name: "music/search_v2",
      method: "POST",
      url: `${IG_API_BASE}/music/search_v2/`,
      body: {
        query: q,
        product: "music_in_feed",
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId
      }
    }
  ];
}

async function searchMusicInstagram(query, { limit = 5, fetchImpl, deps = {}, log } = {}) {
  const cfg = igMusicConfig(deps);
  if (!cfg) return null; // not configured — caller skips silently
  const mlog = typeof log === "function" ? log : (() => {});
  const fetchFn = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    mlog("ig-search skipped reason=no-fetch");
    return [];
  }
  const headers = buildIgAuthHeaders(cfg);
  const budgetMs = Number(deps.igSearchBudgetMs) > 0 ? Number(deps.igSearchBudgetMs) : IG_SEARCH_BUDGET_MS;
  const startedAt = Date.now();
  for (const plan of igEndpointPlans(query)) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      mlog(`ig-search budget exhausted after ${budgetMs}ms`);
      break;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.min(IG_ENDPOINT_TIMEOUT_MS, remaining))
      : null;
    try {
      const init = { method: plan.method, headers: { ...headers }, signal: controller ? controller.signal : undefined };
      if (plan.body) {
        init.headers["Content-Type"] = "application/x-www-form-urlencoded";
        init.body = new URLSearchParams(plan.body).toString();
      }
      const res = await fetchFn(plan.url, init);
      const text = res && typeof res.text === "function" ? await res.text() : "";
      let parsed = null;
      try {
        parsed = JSON.parse(String(text || "").replace(/^for \(;;\);/, ""));
      } catch (_) { /* handled below as non-JSON */ }
      if (!res || !res.ok || !parsed) {
        const status = res ? res.status : "no-response";
        const igMessage = parsed ? String(parsed.message || parsed.error || "") : "";
        mlog(`ig-search endpoint=${plan.name} FAIL http=${status}${igMessage ? ` ig=${igMessage.slice(0, 60)}` : ""}`);
        if (res && res.status === 429) break; // IG rate limit: stop the chain, fall through
        if (igMessage === "login_required" || (parsed && parsed.error_type === "login_required")) break; // stale session: every endpoint would say the same
        continue;
      }
      if (parsed.message === "login_required" || parsed.error_type === "login_required") {
        mlog(`ig-search endpoint=${plan.name} FAIL ig=login_required (ZK_IG_SESSIONID stale?)`);
        break;
      }
      const tracks = extractIgTracks(parsed, limit);
      mlog(`ig-search endpoint=${plan.name} tracks=${tracks.length}`);
      if (tracks.length) return tracks;
    } catch (err) {
      const timedOut = controller && controller.signal.aborted;
      mlog(`ig-search endpoint=${plan.name} FAIL reason=${timedOut ? "timeout" : errorText(err).slice(0, 80)}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return [];
}

function createMusic(session, http, graphql, sender, deps = {}) {
  void session;
  void http;
  const fetchImpl = deps.fetchImpl || null;
  const lsTask = typeof deps.lsTask === "function" ? deps.lsTask : null;
  // v2.9.30: fetch-back verification. verifySent(threadID,
  // messageID) resolves true (message exists + renderable),
  // false (missing or attachment-less), or null (verify
  // unavailable — caller decides how much to trust the ack).
  const verifySent = typeof deps.verifySent === "function" ? deps.verifySent : null;
  const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
  const mlog = (line) => { try { log(`[ZK Music] ${line}`); } catch (_) { /* logging must never break a send */ } };
  const verifyDelayMs = Number(deps.verifyDelayMs) >= 0 ? Number(deps.verifyDelayMs) : 1500;

  async function verifyVisible(threadID, messageID, stage) {
    if (!verifySent || !messageID) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && verifyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
      }
      let verdict;
      try {
        verdict = await withTimeout(
          verifySent(String(threadID), String(messageID)),
          6000,
          "Music send verify"
        );
      } catch (err) {
        mlog(`${stage} verify unavailable reason=${errorText(err).slice(0, 80)}`);
        return null;
      }
      if (verdict === true) {
        mlog(`${stage} verify=visible messageID=${messageID}`);
        return true;
      }
      if (verdict === null) {
        mlog(`${stage} verify=unavailable messageID=${messageID}`);
        return null;
      }
      mlog(`${stage} verify=not-visible attempt=${attempt + 1} messageID=${messageID}`);
    }
    return false;
  }
  const fbSearchTimeoutMs = Number(deps.fbSearchTimeoutMs) > 0
    ? Number(deps.fbSearchTimeoutMs)
    : FB_SEARCH_TIMEOUT_MS;

  async function searchMusicImpl(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) throw validationError("Please pass a song name to search");
    const limit = Math.min(Math.max(Number(opts.limit) || 5, 1), 25);
    let rateLimited = false;

    // Facebook catalog search (bounded multi-strategy
    // probe, v2.9.32; discovery logging v2.9.35). Order:
    // a configured persisted doc / captured query first,
    // then the Instagram catalog (when an IG session is
    // configured), then the FB text strategies.
    // Session-dead verdicts are authoritative and stop
    // the probe; a rate limit stops FB attempts and
    // marks the result.
    const fbBudgetMs = Number(deps.fbSearchBudgetMs) > 0 ? Number(deps.fbSearchBudgetMs) : FB_SEARCH_BUDGET_MS;
    const fbStartedAt = Date.now();
    const runFbStrategies = async (strategies) => {
      for (const strategy of strategies) {
        const remaining = fbBudgetMs - (Date.now() - fbStartedAt);
        if (remaining <= 0) {
          mlog(`fb-search budget exhausted after ${fbBudgetMs}ms`);
          return null;
        }
        const timeoutMs = Math.min(fbSearchTimeoutMs > 0 && deps.fbSearchTimeoutMs ? fbSearchTimeoutMs : FB_STRATEGY_TIMEOUT_MS, remaining);
        try {
          const parsed = await withTimeout(
            graphql.postGraphql({
              friendlyName: strategy.friendlyName,
              docId: strategy.docId,
              variables: strategy.variables,
              query: strategy.query
            }),
            timeoutMs,
            "Facebook music search"
          );
          const tracks = extractFbTracks(parsed, limit);
          if (tracks.length) {
            mlog(`fb-search strategy=${strategy.name} tracks=${tracks.length}`);
            return tracks;
          }
          // v2.9.35: a zero-track answer logs its
          // sanitized shape (+ first GraphQL error when
          // the surface returns one without throwing),
          // so one live run shows what FB answered.
          const gqlError = firstGraphqlError(parsed);
          mlog(`fb-search strategy=${strategy.name} tracks=0 shape=${describeFbShape(parsed)}${gqlError ? ` error=${gqlError}` : ""}`);
        } catch (err) {
          // 200 chars: GraphQL "Did you mean" field
          // suggestions are the discovery payload.
          mlog(`fb-search strategy=${strategy.name} FAIL class=${err.zkErrorClass || "unknown"} reason=${errorText(err).slice(0, 200)}`);
          if (isSessionDead(err)) throw err;
          if (isRateLimited(err)) {
            rateLimited = true;
            return null;
          }
          // otherwise try the next strategy
        }
      }
      return null;
    };

    const fbStrategies = graphql && typeof graphql.postGraphql === "function" && !opts.itunesOnly
      ? buildFbSearchStrategies(q, limit, deps)
      : [];
    const docStrategies = fbStrategies.filter((s) => s.name === "doc" || s.name === "env-query");
    const textStrategies = fbStrategies.filter((s) => s.name !== "doc" && s.name !== "env-query");

    // 1) Configured FB doc / captured query.
    if (docStrategies.length) {
      const tracks = await runFbStrategies(docStrategies);
      if (tracks) return { tracks, source: "facebook", rateLimited: false };
    }

    // 2) Instagram catalog (v2.9.35) — the documented
    // Meta catalog wire. Runs only with an IG session
    // configured; every IG failure falls through (an IG
    // auth problem must never mask the FB session).
    if (!opts.itunesOnly) {
      const igTracks = await searchMusicInstagram(q, { limit, fetchImpl, deps, log: mlog });
      if (igTracks && igTracks.length) return { tracks: igTracks, source: "instagram", rateLimited };
    }

    // 3) FB text-strategy probe.
    if (textStrategies.length && !rateLimited) {
      const tracks = await runFbStrategies(textStrategies);
      if (tracks) return { tracks, source: "facebook", rateLimited: false };
    }

    // 4) iTunes fallback.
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

  async function sendNativeLsTask(attempt, threadID) {
    // fca-nx's own LS ack timeout is 15s; race it at 8s so
    // native + fallback cannot stack past the command's
    // visible-reply watchdog. A race timeout is handled like
    // an ack timeout: skip further native attempts, land
    // the fallback.
    const ack = await withTimeout(lsTask(attempt.lsTaskOpts), LS_TASK_TIMEOUT_MS, "Music sticker LS task");
    const ackMessageID = ack && (ack.messageID || ack.messageId || ack.mid);
    const messageID = ackMessageID || attempt.otid;
    mlog(`native ${attempt.kind} ack messageID=${messageID} ackId=${ackMessageID ? "real" : "otid-fallback"}`);
    // v2.9.30: an ack alone no longer proves visibility —
    // the 2026-12-19 live failure acked cleanly and rendered
    // nothing. Fetch the message back: only a verified
    // renderable message ends the chain here. verify=false
    // throws a typed error so the caller tries the next
    // native shape, then the visible fallback.
    const verdict = await verifyVisible(threadID, messageID, `native-${attempt.kind}`);
    if (verdict === false) {
      const err = new Error(`Native music ${attempt.kind} acked but not visible in thread`);
      err.zkErrorClass = "network";
      err.code = "ZK_NOT_VISIBLE";
      throw err;
    }
    return {
      threadID: String(threadID),
      messageID: String(messageID),
      timestamp: Date.now(),
      via: attempt.kind.startsWith("sticker") ? "music-sticker-ls" : "music-media-ls",
      verified: verdict === true
    };
  }

  async function sendNativeSenderSticker(track, threadID, opts) {
    const t = normalizeTrack(track, track && track.source) || {};
    const form = { sticker: String(t.mediaContentFbid || t.audioAssetId || t.fbMusicId), body: "" };
    const reply = opts.replyToMessage || null;
    // ZK FCA: OldMessage is the proven HTTP sticker_id path.
    // nx shim: sendMessage's sticker path (LS + HTTP fallback
    // inside fca-nx). Either way a rejection degrades to the
    // cover + preview fallback below.
    const send = typeof sender.OldMessage === "function"
      ? () => sender.OldMessage(form, threadID, null, reply, opts.isSingleUser)
      : () => sender.sendMessage(form, threadID, null, reply, opts.isSingleUser);
    const result = await send();
    mlog(`native sender-sticker ack messageID=${(result && result.messageID) || "?"}`);
    const verdict = await verifyVisible(threadID, result && result.messageID, "native-sender-sticker");
    if (verdict === false) {
      const err = new Error("Sender music sticker acked but not visible in thread");
      err.zkErrorClass = "network";
      err.code = "ZK_NOT_VISIBLE";
      throw err;
    }
    return { ...result, via: "music-sticker", verified: verdict === true };
  }

  async function sendMusicStickerImpl(track, threadID, opts = {}) {
    if (threadID == null || String(threadID).trim() === "") {
      throw validationError("Please pass a threadID to send the music sticker to");
    }
    const normalized = normalizeTrack(track, track && track.source);
    if (!normalized) throw validationError("Please pass a track from searchMusic");
    const tid = String(threadID);
    mlog(`send start title="${normalized.title}" artist="${normalized.artist}" source=${normalized.source || "unknown"} fbMusicId=${normalized.fbMusicId ? "yes" : "no"} mediaFbid=${normalized.mediaContentFbid ? "yes" : "no"} audioAsset=${normalized.audioAssetId ? "yes" : "no"} attachmentFbid=${normalized.attachmentFbid ? "yes" : "no"} cover=${normalized.coverUrl ? "yes" : "no"} preview=${normalized.previewUrl ? "yes" : "no"}`);

    if ((normalized.fbMusicId || normalized.attachmentFbid) && !opts.forceFallback) {
      let nativeTimedOut = false;
      // Native 1+2: Lightspeed tasks (nx api.lsTask).
      if (lsTask) {
        for (const attempt of buildNativeMusicTasks(normalized, tid, opts)) {
          try {
            return await sendNativeLsTask(attempt, tid);
          } catch (err) {
            if (isSessionDead(err)) throw err;
            if (isRateLimited(err)) throw rateLimitedError(errorText(err) || undefined);
            if (isTimeoutError(err)) {
              // The sticker may already exist server-side —
              // further native attempts could duplicate it.
              nativeTimedOut = true;
              break;
            }
            // hard failure: try the next native shape
          }
        }
      }
      // Native 3: sender sticker send.
      if (!nativeTimedOut && sender && (typeof sender.sendMessage === "function" || typeof sender.OldMessage === "function")) {
        try {
          return await sendNativeSenderSticker(normalized, tid, opts);
        } catch (err) {
          if (isSessionDead(err)) throw err;
          if (isRateLimited(err)) throw rateLimitedError(errorText(err) || undefined);
          // fall through to cover + preview fallback
        }
      }
    }

    if (!sender || typeof sender.sendMessage !== "function") {
      const err = new Error("Sender unavailable for music fallback send");
      err.zkErrorClass = "network";
      throw err;
    }
    // v2.9.30: split fallback sends. The 2026-12-19 live
    // failure sent cover + preview as TWO mixed attachments
    // in one MQTT send: upload 2/2 ok, send acked, nothing
    // rendered. Single-attachment sends are the proven shape
    // (photo sends and audio sends each work alone), so the
    // fallback now sends cover+caption first, then the
    // preview audio as its own message, verifying each when
    // a verifier is available.
    const caption = buildMusicCaption(normalized);
    const parts = [];
    let anyVerified = false;
    let anySent = false;
    const sendPart = async (form, stage) => {
      const result = await sender.sendMessage(form, tid, null, opts.replyToMessage || null, opts.isSingleUser);
      anySent = true;
      const verdict = await verifyVisible(tid, result && result.messageID, stage);
      if (verdict === true) anyVerified = true;
      parts.push({ stage, messageID: (result && result.messageID) || null, verified: verdict === true });
      mlog(`${stage} sent messageID=${(result && result.messageID) || "?"} verified=${verdict === true}`);
      return result;
    };
    if (normalized.coverUrl) {
      try {
        await sendPart({ body: caption, attachment: normalized.coverUrl }, "fallback-cover");
      } catch (err) {
        if (isSessionDead(err)) throw err;
        mlog(`fallback-cover FAIL reason=${errorText(err).slice(0, 80)}`);
      }
    }
    if (normalized.previewUrl) {
      try {
        await sendPart({ body: normalized.coverUrl ? "" : caption, attachment: normalized.previewUrl }, "fallback-audio");
      } catch (err) {
        if (isSessionDead(err)) throw err;
        mlog(`fallback-audio FAIL reason=${errorText(err).slice(0, 80)}`);
      }
    }
    if (anySent) {
      return { threadID: tid, messageID: parts[0].messageID, via: "fallback", verified: anyVerified, parts };
    }
    // No attachment landed — the caption alone must still go
    // out so _music never ends in silence.
    const result = await sender.sendMessage(
      { body: caption },
      tid,
      null,
      opts.replyToMessage || null,
      opts.isSingleUser
    );
    mlog(`fallback-text sent messageID=${(result && result.messageID) || "?"}`);
    return { ...result, via: "fallback-text", verified: false, parts };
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
  buildMusicLsPayload,
  buildNativeMusicTasks,
  buildFbSearchStrategies,
  audioAssetIdOf,
  mediaContentFbidOf,
  attachmentFbidOf,
  fbMusicIdOf,
  searchMusicItunes,
  extractFbTracks,
  describeFbShape,
  igMusicConfig,
  buildIgAuthHeaders,
  extractIgTracks,
  igEndpointPlans,
  searchMusicInstagram,
  isRateLimited,
  isTimeoutError,
  ITUNES_TIMEOUT_MS,
  FB_SEARCH_TIMEOUT_MS,
  FB_SEARCH_BUDGET_MS,
  FB_STRATEGY_TIMEOUT_MS,
  IG_SEARCH_BUDGET_MS,
  IG_ENDPOINT_TIMEOUT_MS,
  LS_TASK_TIMEOUT_MS,
  LS_SEND_LABEL,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA
};
