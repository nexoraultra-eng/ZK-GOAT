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
 *   - No public Facebook GraphQL music-search doc_id exists,
 *     so the FB search below is best-effort: a configurable
 *     persisted doc (deps.musicSearchDocId /
 *     ZK_MUSIC_SEARCH_DOC_ID) with generic result extraction
 *     and a short timeout, then the iTunes fallback.
 *
 * searchMusic(query, { limit }):
 *   1. Facebook GraphQL music search when a session GraphQL
 *      surface exists (ZK FCA postGraphql, or the nx adapter's
 *      httpPost shim). Bounded by FB_SEARCH_TIMEOUT_MS; any
 *      failure except auth/checkpoint falls through.
 *   2. iTunes Search API fallback for track metadata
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

function fbMusicIdOf(raw) {
  const id = firstString(raw, [
    "fbMusicId", "music_id", "audio_id", "song_id", "songId", "audioId",
    "media_content_fbid", "mediaContentFBID", "musicId"
  ]);
  return id || null;
}

function normalizeTrack(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  const title = firstString(raw, ["title", "trackName", "song_title", "track_title", "name"]);
  const artist = firstString(raw, [
    "artist", "artistName", "display_artist", "artist_name", "singer", "subtitle"
  ]);
  if (!title && !artist) return null;
  const fbMusicId = fbMusicIdOf(raw);
  const coverRaw =
    imageUrlOf(raw.coverUrl) ||
    imageUrlOf(raw.cover_artwork_thumbnail_uri) ||
    imageUrlOf(raw.artworkUrl600) ||
    imageUrlOf(raw.artworkUrl100) ||
    imageUrlOf(raw.cover_url) ||
    imageUrlOf(raw.image_url) ||
    imageUrlOf(raw.artwork_url) ||
    imageUrlOf(raw.cover) ||
    imageUrlOf(raw.image) ||
    imageUrlOf(raw.thumbnail);
  const startTimeRaw = Number(raw.startTime != null ? raw.startTime : raw.start_time);
  return {
    id: String(raw.id || raw.trackId || fbMusicId || ""),
    fbMusicId,
    songId: fbMusicId,
    title: String(title || "Unknown title"),
    artist: String(artist || "Unknown artist"),
    album: String(raw.album || raw.collectionName || raw.album_title || raw.collection_name || ""),
    durationMs: durationMsOf(raw),
    coverUrl: String(coverRaw || "").replace("100x100bb", "600x600bb"),
    previewUrl: firstString(raw, [
      "previewUrl", "preview_url", "web_30s_preview_download_url",
      "preview_download_url", "playable_url", "audioUrl", "audio_url", "download_url"
    ]),
    url: String(raw.url || raw.trackViewUrl || raw.link || ""),
    startTime: Number.isFinite(startTimeRaw) && startTimeRaw > 0 ? startTimeRaw : 0,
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
function buildMusicLsPayload(track, threadID, { sendType, otid, replyToMessage } = {}) {
  const t = normalizeTrack(track, track && track.source) || {};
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
  if (sendType === SEND_TYPE_STICKER) payload.sticker_id = String(t.fbMusicId);
  if (sendType === SEND_TYPE_MEDIA) payload.attachment_fbids = [String(t.fbMusicId)];
  if (replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return payload;
}

/** Both native LS attempts, in order, as lsTask option bags. */
function buildNativeMusicTasks(track, threadID, opts = {}) {
  const kinds = [
    { kind: "sticker", sendType: SEND_TYPE_STICKER },
    { kind: "media", sendType: SEND_TYPE_MEDIA }
  ];
  return kinds.map(({ kind, sendType }) => {
    const otid = generateOtid();
    const payload = buildMusicLsPayload(track, threadID, {
      sendType,
      otid,
      replyToMessage: opts.replyToMessage
    });
    return {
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
    };
  });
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
      // a Facebook music/audio id.
      const fbId = fbMusicIdOf(node) || (node.id != null ? String(node.id) : null);
      const title = firstString(node, ["title", "song_title", "track_title", "name"]);
      const artist = firstString(node, ["display_artist", "artist", "artist_name", "singer", "subtitle"]);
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

    // 1) Facebook GraphQL music search (best effort, timed).
    if (graphql && typeof graphql.postGraphql === "function" && !opts.itunesOnly) {
      try {
        const parsed = await withTimeout(
          graphql.postGraphql({
            friendlyName: deps.musicSearchFriendlyName || MUSIC_FRIENDLY_NAME,
            docId: deps.musicSearchDocId || "",
            variables: { query: q, count: limit },
            query:
              "query ZKMusicSearchQuery($query: String, $count: Int) { music_search(query: $query, count: $count) { results { music_id audio_id song_id title display_artist artist album duration_ms duration_in_ms cover_url cover_artwork_thumbnail_uri preview_url } } }"
          }),
          fbSearchTimeoutMs,
          "Facebook music search"
        );
        const tracks = extractFbTracks(parsed, limit);
        if (tracks.length) return { tracks, source: "facebook", rateLimited: false };
      } catch (err) {
        if (isRateLimited(err)) rateLimited = true;
        // Session-dead verdicts are authoritative: do not mask
        // a dead session behind a public API answer.
        if (isSessionDead(err)) throw err;
        // otherwise (incl. FB search timeout) fall through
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
      via: attempt.kind === "sticker" ? "music-sticker-ls" : "music-media-ls",
      verified: verdict === true
    };
  }

  async function sendNativeSenderSticker(track, threadID, opts) {
    const form = { sticker: String(track.fbMusicId), body: "" };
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
    mlog(`send start title="${normalized.title}" artist="${normalized.artist}" fbMusicId=${normalized.fbMusicId ? "yes" : "no"} cover=${normalized.coverUrl ? "yes" : "no"} preview=${normalized.previewUrl ? "yes" : "no"}`);

    if (normalized.fbMusicId && !opts.forceFallback) {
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
  searchMusicItunes,
  extractFbTracks,
  isRateLimited,
  isTimeoutError,
  ITUNES_TIMEOUT_MS,
  FB_SEARCH_TIMEOUT_MS,
  LS_TASK_TIMEOUT_MS,
  LS_SEND_LABEL,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA
};
