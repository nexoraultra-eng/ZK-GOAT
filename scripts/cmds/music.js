// ============================================
//  MUSIC.JS — fast 30s preview audio search/send
//  Author : ZK Zihad
//  v3.1.1 speed round (ZK Zihad 2026-12-21 18:32
//  +06: "bad dey native gula lage nah ekhon music
//  speed barao taratari 1s,2s audio dey"): the native
//  music-sticker chase is dropped — _music is
//  audio-only. Engine search is iTunes direct (1.5s
//  cap + one fast retry + 30min cache over a
//  keep-alive pool); the preview bytes come from the
//  engine's trackId disk cache on a repeat track
//  (winner=cache, no download) and upload over the
//  pooled keep-alive Facebook connection. Target:
//  audio in chat 1-2s after the command (cache hit /
//  warm pool); a cold first hit pays search + preview
//  fetch + upload (~2-3s).
//  v2.9.93: the verified delivery result is awaited
//  before success — an upload ack (or a swallowed send
//  error returning undefined) no longer counts as
//  "sent", so ✅ means the audio is in the thread.
//  One 800ms fetch-back verify guards visibility,
//  with a temp-file alternate route behind it. -c
//  lists are text-only numbered names. Timing logs
//  carry searchMs/streamMs/uploadMs/totalMs.
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback, classifyError } = require("./assets/zkFca.js");
const { fetchStream, downloadToTemp, sendWithAttachments, cleanupFiles, LIMITS } = require("./assets/zkWeb.js");
const { runMediaJob } = require("./assets/zkMediaGate.js");

const LIST_TTL_MS = 5 * 60 * 1000;
const MAX_LIST = 10;
// v3.1.1: engine search is iTunes direct — 1.5s cap
// + one fast retry (~3.2s worst) over a keep-alive
// pool, 30min result cache. The command cap adds
// slack over the engine's own budget; the preview
// fetch (engine, 4s cap) and each send stage are
// capped so stacked waits stay inside the watchdog.
const SEARCH_TIMEOUT_MS = 4000;
const SEND_TIMEOUT_MS = 6000;
const PREVIEW_TIMEOUT_MS = 6000;
const AUDIO_STREAM_TIMEOUT_MS = 4000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 4000;
const VERIFY_TIMEOUT_MS = 800;
// v2.9.2: visible-reply watchdog — if no visible reply
// has landed within WATCHDOG_MS of the command
// starting, the ❌ reaction goes out and every later
// send path checks the guard so the original work
// cannot double-send. v3.1.1 worst bounded path:
// search ~3.2s + preview 4s + send 6s + verify 0.8s,
// then the alternate route (~13s) — 25s keeps the
// watchdog behind a real audio delivery.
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

function sourceLabel() {
  return "iTunes";
}

const RATE_LIMIT_TEXT = "Music search is rate limited right now, please try again in a few minutes.";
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

// v3.1.1: engine search only — iTunes direct with
// its own 30min cache and one fast retry. The
// command-level retry covers a command-cap timeout
// (the engine cache usually answers the retry
// instantly); a rate-limit verdict propagates so the
// caller reacts ❌.
async function searchTracks(api, query, limit) {
  if (!api || typeof api.searchMusic !== "function") {
    const err = new Error("Music search is unavailable on this engine");
    err.zkErrorClass = "unknown";
    throw err;
  }
  let result;
  try {
    result = await withTimeout(api.searchMusic(query, { limit }), SEARCH_TIMEOUT_MS, "Music search");
  } catch (err) {
    if (err && err.code === "ZK_TIMEOUT") {
      mlog(`search timeout — retrying once`);
      result = await withTimeout(api.searchMusic(query, { limit }), SEARCH_TIMEOUT_MS, "Music search retry");
    } else {
      throw err;
    }
  }
  const tracks = result && Array.isArray(result.tracks) ? result.tracks : [];
  mlog(`search query="${query}" results=${tracks.length} source=itunes`);
  return { tracks, source: "itunes", rateLimited: Boolean(result && result.rateLimited) };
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

// v3.1.1: audio-only send. Route A takes the preview
// bytes from the engine (trackId disk cache on a
// repeat track — winner=cache, no download; otherwise
// a keep-alive fetch while the upload connection
// warms in parallel) and sends the buffer. Engines
// without getMusicPreview fall back to the streamed
// fetch. One 800ms verify; confirmed-invisible (or a
// fetch/send failure) falls to route B: download to a
// temp file and send the file stream (the proven
// v2.9.30 shape). The one-line caption text is the
// guaranteed-visible floor when no preview exists. No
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

  // Route A: preview bytes from the engine cache/
  // fetch, sent as one buffer attachment. Engines
  // without getMusicPreview keep the streamed fetch.
  try {
    const streamStartedAt = Date.now();
    let attachment;
    let fromCache = false;
    if (api && typeof api.getMusicPreview === "function") {
      const preview = await withTimeout(
        api.getMusicPreview(track),
        PREVIEW_TIMEOUT_MS,
        "Music preview"
      );
      if (!preview || !preview.buffer || !preview.buffer.length) {
        const err = new Error("Music preview returned no bytes");
        err.zkErrorClass = "network";
        err.code = "ZK_ATTACH_EMPTY";
        throw err;
      }
      fromCache = preview.fromCache === true;
      attachment = {
        buffer: preview.buffer,
        filename: preview.filename || "zk-music-preview.m4a",
        contentType: preview.contentType || "audio/mp4"
      };
    } else {
      const fetched = await fetchStream(track.previewUrl, {
        label: "Music preview",
        timeoutMs: AUDIO_STREAM_TIMEOUT_MS,
        maxBytes: LIMITS.audio,
        filenamePrefix: "zk-music-preview"
      });
      attachment = fetched.stream;
    }
    const streamMs = Date.now() - streamStartedAt;
    throwIfWatchdog();
    const uploadStartedAt = Date.now();
    const sent = await withTimeout(
      message.reply({ body: caption, attachment }),
      SEND_TIMEOUT_MS,
      "Music audio send"
    );
    const uploadMs = Date.now() - uploadStartedAt;
    mlog(`audio-stream sent messageID=${(sent && sent.messageID) || "?"} streamMs=${streamMs} uploadMs=${uploadMs}${fromCache ? " winner=cache" : ""}`);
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
    return { ...sent, via: "audio-stream", streamMs, uploadMs, fromCache, pendingVerify: Promise.resolve(verdict) };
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
  if (guard && guard.fired) {
    const err = new Error("Music watchdog already replied");
    err.zkErrorClass = "network";
    err.code = "ZK_WATCHDOG";
    throw err;
  }

  mlog(`chosen title="${track.title}" artist="${track.artist}" source=${track.source || "itunes"}`);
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
    version: "2.2",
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
      return message.reply(simpleBox("Music", [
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
      // v2.9.78: ❌ reaction only, no error text. The
      // rethrow makes withReactionFeedback fire that ❌ —
      // firing here too would double-react, so log only.
      mlog(`fail react=❌ reason=${String((err && (err.code || err.message)) || err || "error").slice(0, 80)}`);
      guard.markReplied();
    };

    const startedAt = Date.now();
    try {
      await withReactionFeedback({ message, api, event }, async () => {
        let found;
        const searchStartedAt = Date.now();
        try {
          found = await searchTracks(api, query, count > 0 ? count : 5);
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
            mlog(`fail react=❌ reason=rate limited`);
            guard.markReplied();
            // Throw so the reaction feedback settles on
            // ❌, not ✅.
            const rlErr = new Error("rate limited");
            rlErr.code = "RATE_LIMITED";
            throw rlErr;
          }
          mlog(`fail react=❌ reason=no song found`);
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
          mlog(`timing query="${query}" searchMs=${searchMs} streamMs=${sentTrack && sentTrack.streamMs != null ? sentTrack.streamMs : 0} uploadMs=${sentTrack && sentTrack.uploadMs != null ? sentTrack.uploadMs : 0} sendMs=${Date.now() - sendStartedAt} totalMs=${Date.now() - startedAt} via=${(sentTrack && sentTrack.via) || "unknown"}${sentTrack && sentTrack.fromCache ? " winner=cache" : ""}`);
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
    // Expired/invalid list reply = ❌ reaction only, no text.
    if (!tracks.length) return musicFailReact({ message, event, api }, new Error("music list empty/expired"));
    if (at && Date.now() - at > LIST_TTL_MS) {
      return musicFailReact({ message, event, api }, new Error("music list expired"));
    }
    const choice = parseInt(String(event.body || "").trim(), 10);
    if (Number.isNaN(choice) || choice < 1 || choice > tracks.length) {
      return musicFailReact({ message, event, api }, new Error("music invalid choice"));
    }
    // The choice is made — take the list down (best-effort;
    // a failed unsend never blocks the audio send).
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
          mlog(`timing query="reply:${choice}" searchMs=0 streamMs=${sentTrack && sentTrack.streamMs != null ? sentTrack.streamMs : 0} uploadMs=${sentTrack && sentTrack.uploadMs != null ? sentTrack.uploadMs : 0} sendMs=${Date.now() - startedAt} totalMs=${Date.now() - startedAt} via=${(sentTrack && sentTrack.via) || "unknown"}${sentTrack && sentTrack.fromCache ? " winner=cache" : ""}`);
        } catch (err) {
          if (!guard.fired) {
            // withReactionFeedback fires the ❌ on rethrow;
            // log only here so it does not double-react.
            mlog(`fail react=❌ reason=${String((err && (err.code || err.message)) || err || "error").slice(0, 80)}`);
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

  // Exported for tests
  _test: {
    parseArgs, formatDuration, trackLine, trackCaption, listBox, listText, errorHint, searchTracks, sendTrack, sendAudioTrack, sendList, registerListReply,
    withTimeout, verifyVisible, SEARCH_TIMEOUT_MS, SEND_TIMEOUT_MS, WATCHDOG_MS, VERIFY_TIMEOUT_MS, createReplyGuard, musicFailReact, fireFailReaction,
    sourceLabel, isRateLimited, trackDurationMs, PREVIEW_TIMEOUT_MS,
    RATE_LIMIT_TEXT, INVALID_CHOICE_TEXT,
    setWatchdogMs: (ms) => { watchdogMsOverride = ms == null ? null : Number(ms); }
  }
};
