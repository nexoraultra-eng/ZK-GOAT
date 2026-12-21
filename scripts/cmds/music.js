// ============================================
//  MUSIC.JS — fast 30s preview audio search/send
//  Author : ZK Zihad
//  v2.9.93: the verified delivery result is awaited
//  before success — an upload ack (or a swallowed send
//  error returning undefined) no longer counts as
//  "sent", so ✅ means the audio is in the thread.
//  v2.9.46 speed round 2 (ZK Zihad: "aro speed Koro
//  1sec,2sec"): send-first-verify-later — the ack
//  returns immediately and the fetch-back verify runs
//  async, resending only on confirmed-invisible.
//  Engine search: iTunes 1.2s cap + keep-alive +
//  250ms native grace + 30min cache. Timing logs
//  carry searchMs/streamMs/uploadMs/totalMs.
//  v2.9.41 speed round (ZK Zihad: "picture bad deo
//  shudu audio 30sec ... speed diye Hobe 3 sec"):
//  _music sends ONLY the 30s preview audio with a
//  one-line caption — no cover picture. The native
//  Messenger sticker is attempted only when the track
//  carries FB/IG/catalog native ids. Search races the
//  native sources against iTunes in the engine (2.6s
//  budget + 10-minute cache); the audio streams into
//  the upload instead of downloading first; one 800ms
//  fetch-back verify guards visibility, with a
//  temp-file alternate route behind it. -c lists are
//  text-only numbered names. Target: audio in chat
//  ~3s after the command.
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback, classifyError } = require("./assets/zkFca.js");
const { fetchStream, downloadToTemp, sendWithAttachments, cleanupFiles, LIMITS } = require("./assets/zkWeb.js");
const musicCatalog = require("./assets/zkMusicCatalog.js");
const { runMediaJob } = require("./assets/zkMediaGate.js");

const LIST_TTL_MS = 5 * 60 * 1000;
const MAX_LIST = 10;
// v2.9.41: tight caps for the ~3s target. The engine
// search budget is 2.6s; the command cap adds slack
// for the catalog merge. Each send stage is capped so
// stacked waits stay inside the watchdog.
// v2.9.46 speed round 2 (1-2s target): engine search
// budget is 1.6s (iTunes cap 1.2s, native grace
// 250ms, 30min cache); sends return on ack and the
// fetch-back verify runs async (send-first-verify-
// later), so caps only bound search + upload.
// v3.0.6: the search deadline is separate from the
// send deadline — 2s killed the engine race before
// its iTunes fallback landed (live ❌, no audio).
// The engine race budgets ~6.5s + a 3s fallback
// window; 10s here lets the fallback attempt run.
const SEARCH_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 6000;
const AUDIO_STREAM_TIMEOUT_MS = 4000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 4000;
const VERIFY_TIMEOUT_MS = 800;
// v2.9.2: visible-reply watchdog — if no visible reply
// has landed within WATCHDOG_MS of the command
// starting, the error box goes out immediately and
// every later send path checks the guard so the
// original work cannot double-send. v2.9.41: 40s ->
// 15s (worst bounded path: search 2.6s + native 2.5s
// + verify 0.8s + stream send ~2s + verify 0.8s +
// alternate route ~2s + verify 0.8s ≈ 11.5s).
// v3.0.6: worst bounded path is now search ~9.5s
// (picker 4s + fallback window) + upload/send ~6s
// + verify — 25s keeps the ❌ watchdog behind a
// real audio delivery instead of ahead of it.
const WATCHDOG_MS = 25000;
const ERROR_SEND_TIMEOUT_MS = 10000;
let watchdogMsOverride = null;
function currentWatchdogMs() {
  return watchdogMsOverride != null ? watchdogMsOverride : WATCHDOG_MS;
}

// v2.9.78: final music failures are a ❌ reaction on
// the user's command message only — no error text.
function fireFailReaction({ message, event, api } = {}) {
  try {
    if (message && typeof message.reaction === "function" && event?.messageID) {
      const p = message.reaction("❌", event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return;
    }
    if (api && typeof api.setMessageReaction === "function" && event?.messageID) {
      const p = api.setMessageReaction("❌", event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) { /* reactions are cosmetic */ }
}

async function musicFailReact(ctx, err) {
  mlog(`fail react=❌ reason=${String((err && (err.code || err.message)) || err || "error").slice(0, 80)}`);
  fireFailReaction(ctx);
  return undefined;
}

function createReplyGuard(message, ctx = {}) {
  let replied = false;
  let fired = false;
  const timer = setTimeout(() => {
    if (replied) return;
    fired = true;
    replied = true;
    // v2.9.78 (ZK Zihad): failure = ❌ reaction only,
    // no error text — the watchdog marks the command
    // message instead of sending a box.
    mlog(`fail react=❌ reason=watchdog timeout`);
    fireFailReaction(ctx);
  }, currentWatchdogMs());
  if (timer && typeof timer.unref === "function") timer.unref();
  return {
    markReplied() { replied = true; },
    get replied() { return replied; },
    get fired() { return fired; },
    stop() { clearTimeout(timer); }
  };
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.zkErrorClass = "network";
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

// v2.9.34: count flag in any position — "-c 5", "--count 5"
// or "count 5". No flag means direct mode (send best match).
// A flag with a missing/invalid number defaults to 5; the
// count is clamped to 1..MAX_LIST.
const COUNT_FLAGS = new Set(["-c", "--count", "count"]);

function parseArgs(args) {
  const list = Array.isArray(args) ? [...args] : [];
  let count = 0;
  for (let i = 0; i < list.length; i++) {
    if (!COUNT_FLAGS.has(String(list[i]).toLowerCase())) continue;
    const parsed = parseInt(list[i + 1], 10);
    count = Number.isNaN(parsed) ? 5 : Math.min(Math.max(parsed, 1), MAX_LIST);
    list.splice(i, Number.isNaN(parsed) ? 1 : 2);
    break;
  }
  return { count, query: list.join(" ").trim() };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (!totalSec) return "";
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

function trackDurationMs(track) {
  return Number(track && (track.durationMs ?? track.duration)) || 0;
}

function trackLine(track, index) {
  const dur = formatDuration(trackDurationMs(track));
  const artist = track.artist ? ` - ${track.artist}` : "";
  return `${index + 1}. ${track.title || "Unknown"}${artist}${dur ? ` (${dur})` : ""}`;
}

function sourceLabel(source) {
  if (source === "facebook") return "Facebook Music";
  if (source === "eaad") return "Facebook Music";
  if (source === "instagram") return "Instagram Music";
  if (source === "catalog") return "ZK Music Catalog";
  return "iTunes";
}

const RATE_LIMIT_TEXT = "Facebook is rate limiting music search right now, please try again in a few minutes.";
const INVALID_CHOICE_TEXT = "Invalid choice";

// v2.9.41: text-only numbered list (no cover collage —
// the user dropped pictures from _music entirely).
function listText(tracks) {
  const lines = tracks.map((t, i) => trackLine(t, i)).join("\n");
  return `Reply with the number to send the song:\n${lines}`;
}

// Kept for older callers/tests.
function listBox(tracks) {
  return listText(tracks);
}

function errorHint(err) {
  const classified = classifyError(err);
  const cls = (err && err.zkErrorClass) || classified.class;
  if (cls === "rate-limit" || (err && err.code === "RATE_LIMITED")) return RATE_LIMIT_TEXT;
  if (cls === "auth" || cls === "checkpoint") return "Bot session problem — please tell the admin.";
  if (cls === "network") return "Network problem — try again in a bit.";
  return "Could not search music — try another name.";
}

function isRateLimited(err, found) {
  if (found && found.rateLimited && !(found.tracks && found.tracks.length)) return true;
  if (!err) return false;
  return err.code === "RATE_LIMITED" || err.error === "RATE_LIMITED" || err.zkErrorClass === "rate-limit";
}

// v2.9.33: catalog-first search. Native ids cannot be
// searched (no public FB doc_id; the probe returned
// tracks=0 live), but captured stickers carry them, so
// the catalog is checked before any network search:
//  - direct send (no -c): a strong catalog match
//    (score >= 85) is used immediately — native
//    re-share, no network wait;
//  - list mode: catalog matches lead the list, network
//    results fill the rest, deduped.
const CATALOG_DIRECT_SCORE = 85;

function catalogMatches(query, limit) {
  try {
    return musicCatalog.findMatches(query, limit);
  } catch (_) {
    return [];
  }
}

function trackDedupeKey(track) {
  return String(
    track.fbMusicId || track.attachmentFbid ||
    `${musicCatalog.normalizeText(track.title)}|${musicCatalog.normalizeText(track.artist)}`
  );
}

async function searchTracks(api, query, limit, opts = {}) {
  const cat = catalogMatches(query, limit);
  if (cat.length) {
    mlog(`catalog query="${query}" hits=${cat.length} topScore=${cat[0].score} top="${cat[0].title}"`);
  }
  if (opts.direct && cat.length && cat[0].score >= CATALOG_DIRECT_SCORE) {
    return { tracks: cat, source: "catalog", rateLimited: false };
  }
  if (!api || typeof api.searchMusic !== "function") {
    if (cat.length) return { tracks: cat, source: "catalog", rateLimited: false };
    const err = new Error("Music search is unavailable on this engine");
    err.zkErrorClass = "unknown";
    throw err;
  }
  let result;
  try {
    result = await withTimeout(api.searchMusic(query, { limit }), SEARCH_TIMEOUT_MS, "Music search");
  } catch (err) {
    // v3.0.6: a search timeout must not skip the
    // audio fallback — retry the engine search once
    // (its race falls through to iTunes audio; the
    // per-query cache usually answers instantly).
    if (err && err.code === "ZK_TIMEOUT") {
      mlog(`search timeout — retrying once for audio fallback`);
      try {
        result = await withTimeout(api.searchMusic(query, { limit }), SEARCH_TIMEOUT_MS, "Music search retry");
      } catch (retryErr) {
        if (cat.length) return { tracks: cat, source: "catalog", rateLimited: false };
        throw retryErr;
      }
    } else if (cat.length) {
      mlog(`network search FAIL reason=${String((err && err.message) || err).slice(0, 80)} — catalog hits used`);
      return { tracks: cat, source: "catalog", rateLimited: false };
    } else {
      throw err;
    }
  }
  const netTracks = result && Array.isArray(result.tracks) ? result.tracks : [];
  mlog(`search query="${query}" results=${netTracks.length} source=${(result && result.source) || "itunes"}`);
  if (!cat.length) {
    return { tracks: netTracks, source: (result && result.source) || "itunes", rateLimited: Boolean(result && result.rateLimited) };
  }
  const seen = new Set();
  const merged = [];
  for (const track of [...cat, ...netTracks]) {
    const key = trackDedupeKey(track);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(track);
    if (merged.length >= limit) break;
  }
  return { tracks: merged, source: "catalog", rateLimited: Boolean(result && result.rateLimited) };
}

// v2.9.30: stage logging + fetch-back verification. The
// 2026-12-19 live failure: upload ok, MQTT send acked,
// ✅ react — and nothing visible in chat. An ack is not
// visibility, so every send stage now logs and the result
// is verified against the thread before success is claimed.
function mlog(line) {
  try { console.log(`[ZK Music] ${line}`); } catch (_) { /* logging must never break a send */ }
}

// v2.9.41: ONE quick verify attempt (800ms). A slow
// history fetch resolves "unavailable" and the send ack
// is trusted (single-attachment sends are the proven
// shape); only a fast confirmed-invisible verdict
// triggers the alternate-route resend.
async function verifyVisible(api, threadID, messageID, stage) {
  if (!api || typeof api.zkVerifySent !== "function" || !messageID) return null;
  let verdict;
  try {
    verdict = await withTimeout(api.zkVerifySent(String(threadID), String(messageID)), VERIFY_TIMEOUT_MS, "Music verify");
  } catch (err) {
    mlog(`${stage} verify unavailable reason=${String((err && err.message) || err).slice(0, 80)}`);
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
  mlog(`${stage} verify=not-visible messageID=${messageID}`);
  return false;
}

// v2.9.41: one-line caption riding on the audio message.
function trackCaption(track) {
  return `🎵 ${track.title || "Unknown title"} - ${track.artist || "Unknown artist"}`;
}

function hasNativeIds(track) {
  return Boolean(track && (track.fbMusicId || track.mediaContentFbid || track.audioAssetId || track.attachmentFbid));
}

// v2.9.41: audio-only send. Route A streams the preview
// straight into the upload (fetchStream — headers land,
// upload starts, no temp-file wait). One 800ms verify;
// confirmed-invisible (or a stream/send failure) falls
// to route B: download to a temp file and send the file
// stream (the proven v2.9.30 shape). The one-line
// caption text is the guaranteed-visible floor. No
// cover image is ever fetched or sent.
async function sendAudioTrack({ api, message, event, track, guard }) {
  const caption = trackCaption(track);
  const watchdogSent = () => Boolean(guard && guard.fired);
  const throwIfWatchdog = () => {
    if (!watchdogSent()) return;
    const err = new Error("Music watchdog already replied");
    err.zkErrorClass = "network";
    err.code = "ZK_WATCHDOG";
    throw err;
  };
  throwIfWatchdog();

  if (!track.previewUrl) {
    mlog("audio skip reason=no-preview — caption floor");
    const textSent = await withTimeout(message.reply(caption), SEND_TIMEOUT_MS, "Music caption send");
    if (guard) guard.markReplied();
    return { ...textSent, via: "caption-text", streamMs: 0, uploadMs: 0 };
  }

  // v2.9.93: the verified result is AWAITED before this
  // command may succeed (and ✅). v2.9.46's
  // send-first-verify-later let an upload ack count as
  // "sent": live 2026-12-20 21:53 the send threw inside
  // the engine, utils.message.reply swallowed it into
  // `undefined`, and the fire-and-forget verify (no
  // messageID -> null verdict) let the command react ✅
  // with no audio in chat. Now: a missing messageID is a
  // failure, the engine's verifyVerdict (ok/skip) is
  // honored, and any other result runs the fetch-back
  // verify inline — confirmed-invisible walks to the
  // alternate route, and a failed alternate route throws
  // so the caller reacts ❌.
  const noAckError = (stage) => {
    const err = new Error(`Music ${stage} send returned no messageID`);
    err.zkErrorClass = "network";
    err.code = "ZK_SEND_NO_ACK";
    return err;
  };
  const awaitVerified = async (sent, stage) => {
    if (!sent || !sent.messageID) throw noAckError(stage);
    if (sent.verifyVerdict === "ok" || sent.verified === true) return true;
    if (sent.verifyVerdict === "skip") return null;
    return verifyVisible(api, event.threadID, sent.messageID, stage);
  };

  const routeB = async () => {
    const files = [];
    try {
      const downloaded = await withTimeout(
        downloadToTemp(track.previewUrl, {
          label: "Music preview",
          prefix: "zkmusic",
          timeoutMs: AUDIO_DOWNLOAD_TIMEOUT_MS,
          maxBytes: LIMITS.audio
        }),
        AUDIO_DOWNLOAD_TIMEOUT_MS + 2000,
        "Music preview download"
      );
      const previewFile = downloaded.path || downloaded;
      files.push(previewFile);
      throwIfWatchdog();
      const uploadStartedAt = Date.now();
      const sent = await withTimeout(
        sendWithAttachments(message, caption, [previewFile], { cleanupDelayMs: 4000 }),
        SEND_TIMEOUT_MS,
        "Music audio send"
      );
      const uploadMs = Date.now() - uploadStartedAt;
      mlog(`audio-file sent messageID=${(sent && sent.messageID) || "?"} uploadMs=${uploadMs}`);
      // v2.9.93: await the delivery verdict — a
      // confirmed-invisible file audio throws so the
      // caller reacts ❌ (no caption-text floor for send
      // failures; kept only when no preview exists).
      const verdict = await awaitVerified(sent, "audio-file");
      if (verdict === false) {
        const err = new Error("Music audio-file send could not be verified as delivered");
        err.zkErrorClass = "network";
        err.code = "ZK_ATTACH_UNVERIFIED";
        throw err;
      }
      if (guard) guard.markReplied();
      return { ...sent, via: "audio-file", uploadMs, pendingVerify: Promise.resolve(verdict) };
    } catch (err) {
      if (err && err.code === "ZK_WATCHDOG") throw err;
      if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
      throwIfWatchdog();
      // v2.9.92: both audio routes failed (the engine
      // throws ZK_ATTACH_UNVERIFIED when delivery cannot
      // be verified) — surface the failure so the caller
      // reacts ❌ instead of sending caption text.
      mlog(`audio-file FAIL reason=${String((err && err.message) || err).slice(0, 80)}`);
      throw err;
    } finally {
      if (files.length) await cleanupFiles(files, 5000).catch(() => {});
    }
  };

  // Route A: streamed upload. Headers land, upload
  // starts, ack returns — verify happens after.
  try {
    const streamStartedAt = Date.now();
    const { stream } = await fetchStream(track.previewUrl, {
      label: "Music preview",
      timeoutMs: AUDIO_STREAM_TIMEOUT_MS,
      maxBytes: LIMITS.audio,
      filenamePrefix: "zk-music-preview"
    });
    const streamMs = Date.now() - streamStartedAt;
    throwIfWatchdog();
    const uploadStartedAt = Date.now();
    const sent = await withTimeout(
      message.reply({ body: caption, attachment: stream }),
      SEND_TIMEOUT_MS,
      "Music audio send"
    );
    const uploadMs = Date.now() - uploadStartedAt;
    mlog(`audio-stream sent messageID=${(sent && sent.messageID) || "?"} streamMs=${streamMs} uploadMs=${uploadMs}`);
    // v2.9.93: await the verdict before claiming success.
    // Confirmed-invisible (or no ack at all) walks to
    // route B inline; only a verified/skip verdict lets
    // the command finish (and ✅).
    const verdict = await awaitVerified(sent, "audio-stream");
    if (verdict === false) {
      mlog(`audio-stream invisible — alternate route`);
      return routeB();
    }
    if (guard) guard.markReplied();
    return { ...sent, via: "audio-stream", streamMs, uploadMs, pendingVerify: Promise.resolve(verdict) };
  } catch (err) {
    if (err && err.code === "ZK_WATCHDOG") throw err;
    if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
    throwIfWatchdog();
    mlog(`audio-stream FAIL reason=${String((err && err.message) || err).slice(0, 80)} — alternate route`);
    return routeB();
  }
}

async function sendTrack({ api, message, event, track, guard }) {
  // v2.9.2: the watchdog already put a visible reply out —
  // starting (or continuing) a send now would double-reply.
  const watchdogSent = () => Boolean(guard && guard.fired);
  if (watchdogSent()) {
    const err = new Error("Music watchdog already replied");
    err.zkErrorClass = "network";
    err.code = "ZK_WATCHDOG";
    throw err;
  }

  const native = hasNativeIds(track);
  mlog(`chosen title="${track.title}" artist="${track.artist}" source=${track.source || "unknown"} nativeIds=${native ? "yes" : "no"}`);

  // v2.9.41: the native sticker is attempted ONLY when
  // the track carries FB/IG/catalog native ids — every
  // other track goes straight to the streamed audio.
  if (native && api && typeof api.sendMusicSticker === "function") {
    try {
      const sent = await withTimeout(
        api.sendMusicSticker(track, event.threadID, {
          replyToMessage: event.messageID,
          // v2.9.33: catalog tracks re-share natively —
          // MEDIA shape (send_type 3) first in the engine.
          reshare: track.source === "catalog"
        }),
        SEND_TIMEOUT_MS,
        "Music sticker send"
      );
      const via = (sent && sent.via) || "unknown";
      mlog(`engine send via=${via} messageID=${(sent && sent.messageID) || "?"} verified=${sent && sent.verified} uploadMs=${sent && sent.uploadMs != null ? sent.uploadMs : "?"}`);
      // v2.9.46 send-first-verify-later: the engine
      // returns on ack and verifies in the background
      // (resending via its alternate route only on a
      // confirmed-invisible verdict), so the command
      // accepts the ack immediately. Only an explicit
      // verified=false (every engine route confirmed
      // invisible) falls through to the command audio
      // routes.
      if (sent && sent.verified !== false) return sent;
      mlog(`engine send confirmed invisible (via=${via}) — command audio routes`);
    } catch (err) {
      if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
      if (watchdogSent()) throw err;
      mlog(`engine send FAIL reason=${String((err && err.message) || err).slice(0, 80)} — command audio routes`);
    }
  }

  return sendAudioTrack({ api, message, event, track, guard });
}

function registerListReply(messageIDs, event, tracks) {
  const store = global.GoatBot?.onReply;
  const ids = (Array.isArray(messageIDs) ? messageIDs : [messageIDs]).filter(Boolean);
  if (!ids.length || !store) return;
  for (const id of ids) {
    store.set(id, {
      commandName: "music",
      messageID: id,
      siblingIDs: ids,
      author: event.senderID,
      threadID: event.threadID,
      tracks,
      results: tracks,
      at: Date.now()
    });
  }
}

// v2.9.41: the choice list is TEXT ONLY — numbered
// names, no cover collage (pictures dropped from
// _music). One plain message, registered for the
// number reply.
async function sendList({ message, event, tracks }) {
  const body = listText(tracks);
  const sent = await withTimeout(message.reply(body), SEND_TIMEOUT_MS, "Music list send");
  registerListReply(sent && sent.messageID ? [sent.messageID] : [], event, tracks);
  return sent;
}

module.exports = {
  config: {
    name: "music",
    aliases: ["musicsticker", "ms"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Search a song and send its 30s preview audio fast"
    },
    category: "music",
    guide: {
      en: "{pn} <song name>: send the best matching song preview directly\n"
        + "{pn} -c <count> <song name>: show a list of songs to choose from"
    }
  },

  langs: {
    en: {
      noResult: "No song found for \"%1\"",
      busy: RATE_LIMIT_TEXT,
      choose: "Reply with the number to send the song:\n%1",
      invalidReply: INVALID_CHOICE_TEXT,
      error: "An error occurred: %1"
    }
  },

  // v2.9.74 media gate: a bare _music (direct send) is
  // a heavy job — dedupe + one-at-a-time with
  // sing/ytb/tiktok. The -c list stays ungated.
  onStart: async function (ctx) {
    const { count, query } = parseArgs(ctx.args || []);
    if (!query || count > 0) return module.exports.onStartInner(ctx);
    const { result } = await runMediaJob(
      {
        threadID: ctx.event?.threadID,
        senderID: ctx.event?.senderID,
        command: "music",
        query,
        message: ctx.message,
        event: ctx.event,
        api: ctx.api
      },
      () => module.exports.onStartInner(ctx)
    );
    return result;
  },

  onStartInner: async function ({ args, message, event, api }) {
    const { count, query } = parseArgs(args);
    if (!query) {
      if (message && typeof message.SyntaxError === "function") return message.SyntaxError();
      return message.reply(simpleBox("Music Sticker", [
        "Enter a song name:",
        "_music Tumi Robe Nirobe",
        "For a list: _music -c 5 <song name>"
      ], "🎵"));
    }

    // v2.9.1: _music must ALWAYS reply. Every path below ends
    // in a send; if even the error box fails to send, one last
    // plain-text attempt goes out before giving up.
    // v2.9.2: the reply guard's watchdog bounds the wait for a
    // VISIBLE reply to WATCHDOG_MS no matter which step hangs,
    // and every send path below checks it before sending so a
    // late completion cannot double-reply after the watchdog.
    const guard = createReplyGuard(message, { message, event, api });
    const replyOnce = async (form) => {
      if (guard.fired) return null;
      const sent = await withTimeout(message.reply(form), ERROR_SEND_TIMEOUT_MS, "Music reply send");
      guard.markReplied();
      return sent;
    };
    const replyError = async (err) => {
      if (guard.fired) return;
      // v2.9.78: ❌ reaction only, no error text.
      await musicFailReact({ message, event, api }, err);
      guard.markReplied();
    };

    const startedAt = Date.now();
    try {
      await withReactionFeedback({ message, api, event }, async () => {
        let found;
        const searchStartedAt = Date.now();
        try {
          found = await searchTracks(api, query, count > 0 ? count : 5, { direct: count === 0 });
        } catch (err) {
          await replyError(err);
          throw err;
        }
        const searchMs = Date.now() - searchStartedAt;
        if (guard.fired) {
          // Watchdog already replied visibly — stop here (the
          // throw marks the ❌ reaction; no second reply goes
          // out because every send path checks the guard).
          const watchdogErr = new Error("Music watchdog already replied");
          watchdogErr.code = "ZK_WATCHDOG";
          throw watchdogErr;
        }
        const { tracks, source } = found;
        if (!tracks.length) {
          mlog(`timing query="${query}" searchMs=${searchMs} sendMs=0 totalMs=${Date.now() - startedAt} via=no-result`);
          if (isRateLimited(null, found)) {
            await musicFailReact({ message, event, api }, new Error("rate limited"));
            guard.markReplied();
            // Throw so the reaction feedback settles on
            // ❌, not ✅.
            const rlErr = new Error("rate limited");
            rlErr.code = "RATE_LIMITED";
            throw rlErr;
          }
          await musicFailReact({ message, event, api }, new Error(`no song found for "${query}"`));
          guard.markReplied();
          const noResultErr = new Error(`no song found for "${query}"`);
          noResultErr.code = "ZK_NO_RESULT";
          throw noResultErr;
        }
        const sendStartedAt = Date.now();
        if (count > 0) {
          await sendList({ message, event, tracks });
          guard.markReplied();
          mlog(`timing query="${query}" searchMs=${searchMs} sendMs=${Date.now() - sendStartedAt} totalMs=${Date.now() - startedAt} via=list`);
          return;
        }
        try {
          const sentTrack = await sendTrack({ api, message, event, track: tracks[0], guard });
          guard.markReplied();
          mlog(`timing query="${query}" searchMs=${searchMs} streamMs=${sentTrack && sentTrack.streamMs != null ? sentTrack.streamMs : 0} uploadMs=${sentTrack && sentTrack.uploadMs != null ? sentTrack.uploadMs : 0} sendMs=${Date.now() - sendStartedAt} totalMs=${Date.now() - startedAt} via=${(sentTrack && sentTrack.via) || "unknown"}`);
        } catch (err) {
          await replyError(err);
          throw err;
        }
      });
    } catch (_) {
      /* reaction feedback already marked ❌ */
    } finally {
      guard.stop();
    }
    if (!guard.replied) {
      // v2.9.78: ❌ reaction only, no error text.
      await musicFailReact({ message, event, api }, new Error("music send failed"));
    }
  },

  // v2.9.74 media gate: a number-pick send is heavy.
  onReply: async function (ctx) {
    const tracks = (ctx.Reply && (ctx.Reply.tracks || ctx.Reply.results)) || [];
    const choice = parseInt(String(ctx.event?.body || "").trim(), 10);
    const track = Number.isInteger(choice) && choice >= 1 && choice <= tracks.length
      ? tracks[choice - 1]
      : null;
    if (!track) return module.exports.onReplyInner(ctx);
    const { result } = await runMediaJob(
      {
        threadID: ctx.event?.threadID,
        senderID: ctx.event?.senderID,
        command: "music",
        query: track.id || track.title || track.name || String(choice),
        message: ctx.message,
        event: ctx.event,
        api: ctx.api
      },
      () => module.exports.onReplyInner(ctx)
    );
    return result;
  },

  onReplyInner: async function ({ event, message, Reply, api }) {
    const tracks = (Reply && (Reply.tracks || Reply.results)) || [];
    const at = (Reply && Reply.at) || 0;
    if (!tracks.length) return;
    if (at && Date.now() - at > LIST_TTL_MS) {
      return message.reply(simpleBox("Music Sticker", [
        "This list has expired — search again with _music -c."
      ], "⏳"));
    }
    const choice = parseInt(String(event.body || "").trim(), 10);
    if (Number.isNaN(choice) || choice < 1 || choice > tracks.length) {
      return message.reply(simpleBox("Music Sticker", [INVALID_CHOICE_TEXT], "❌"));
    }
    // The choice is made — take the list down (best-effort;
    // a failed unsend never blocks the sticker send).
    const listIDs = (Reply.siblingIDs && Reply.siblingIDs.length ? Reply.siblingIDs : [Reply.messageID]).filter(Boolean);
    if (api && typeof api.unsendMessage === "function") {
      for (const id of listIDs) {
        try { await api.unsendMessage(id); } catch (_) { /* cosmetic */ }
      }
    }
    // v2.9.2: same visible-reply watchdog as onStart.
    const guard = createReplyGuard(message, { message, event, api });
    const startedAt = Date.now();
    try {
      await withReactionFeedback({ message, api, event }, async () => {
        try {
          const sentTrack = await sendTrack({ api, message, event, track: tracks[choice - 1], guard });
          guard.markReplied();
          mlog(`timing query="reply:${choice}" searchMs=0 streamMs=${sentTrack && sentTrack.streamMs != null ? sentTrack.streamMs : 0} uploadMs=${sentTrack && sentTrack.uploadMs != null ? sentTrack.uploadMs : 0} sendMs=${Date.now() - startedAt} totalMs=${Date.now() - startedAt} via=${(sentTrack && sentTrack.via) || "unknown"}`);
        } catch (err) {
          if (!guard.fired) {
            await musicFailReact({ message, event, api }, err);
            guard.markReplied();
          }
          throw err;
        }
      });
    } catch (_) {
      /* reaction feedback already marked ❌ */
    } finally {
      guard.stop();
    }
    if (!guard.replied) {
      // v2.9.78: ❌ reaction only, no error text.
      await musicFailReact({ message, event, api }, new Error("music send failed"));
    }
  },

  // v2.9.33: capture native music stickers from incoming
  // messages into the catalog (ids + title/artist), so
  // _music can re-share them natively later. onAnyEvent
  // runs for every event with no whitelist/role gate, so
  // stickers from anyone in the bot's chats are captured.
  // Side-effect only: returns nothing, never replies, and
  // swallows every error so capture can never break chat.
  // Verbose [ZK MusicCap] structure logging is gated
  // behind ZK_MUSIC_CAPTURE=1 (inside the catalog module).
  onAnyEvent: async function ({ event, api }) {
    try {
      if (!event || !Array.isArray(event.attachments) || !event.attachments.length) return;
      let botID = "";
      try {
        botID = api && typeof api.getCurrentUserID === "function" ? String(api.getCurrentUserID() || "") : "";
      } catch (_) { /* bot-id lookup is best-effort */ }
      musicCatalog.captureFromEvent(event, { botID });
    } catch (_) {
      /* capture must never break the event path */
    }
  },

  // Exported for tests
  _test: {
    parseArgs, formatDuration, trackLine, trackCaption, listBox, listText, errorHint, searchTracks, sendTrack, sendAudioTrack, sendList, registerListReply,
    withTimeout, verifyVisible, SEARCH_TIMEOUT_MS, SEND_TIMEOUT_MS, WATCHDOG_MS, VERIFY_TIMEOUT_MS, createReplyGuard, musicFailReact, fireFailReaction,
    catalogMatches, trackDedupeKey, sourceLabel, CATALOG_DIRECT_SCORE, isRateLimited, trackDurationMs, hasNativeIds,
    RATE_LIMIT_TEXT, INVALID_CHOICE_TEXT,
    setWatchdogMs: (ms) => { watchdogMsOverride = ms == null ? null : Number(ms); }
  }
};
