// ============================================
//  MUSIC.JS — Messenger music sticker search/send
//  Author : ZK Zihad
//  v2.8.0: _music <song> sends the best match as a
//  music sticker; _music -c <n> <song> lists matches
//  with cover thumbnails — reply with a number to
//  send that track. Uses ZK FCA api.searchMusic /
//  api.sendMusicSticker (native Lightspeed music sticker
//  first; cover card + playable 30s preview fallback with
//  a "▶️ preview" caption when native is unavailable).
// ============================================

const { zkBox, simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback, classifyError } = require("./assets/zkFca.js");
const { fetchImageToTemp, downloadToTemp, sendWithAttachments, cleanupFiles, LIMITS } = require("./assets/zkWeb.js");

const LIST_TTL_MS = 5 * 60 * 1000;
const MAX_LIST = 10;
// v2.9.1: hard caps so _music always answers — a hung search
// or send must end in a boxed error, never silence.
const SEARCH_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 25000;
const THUMB_TIMEOUT_MS = 8000;
// v2.9.2: visible-reply watchdog. v2.9.1's per-step caps still
// allowed ~60s of stacked waits (search 10s + send 25s +
// caption 25s + an unbounded error-box send), and the nx
// URL-attachment silent drop (fixed in zkEngine) meant no
// error ever fired at all. Now: if no visible reply has landed
// within WATCHDOG_MS of the command starting, the error box
// goes out immediately and every later send path checks the
// guard so the original work cannot double-send.
const WATCHDOG_MS = 40000;
const ERROR_SEND_TIMEOUT_MS = 10000;
let watchdogMsOverride = null;
function currentWatchdogMs() {
  return watchdogMsOverride != null ? watchdogMsOverride : WATCHDOG_MS;
}

function createReplyGuard(message) {
  let replied = false;
  let fired = false;
  const timer = setTimeout(() => {
    if (replied) return;
    fired = true;
    replied = true;
    message.reply(simpleBox("Music Sticker", [
      "Sending music is taking too long — try again in a bit."
    ], "❌")).catch(() => {});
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

function parseArgs(args) {
  const list = Array.isArray(args) ? [...args] : [];
  let count = 0;
  const cIndex = list.findIndex((a) => String(a).toLowerCase() === "-c");
  if (cIndex >= 0) {
    const n = Number(list[cIndex + 1]);
    count = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_LIST) : 5;
    list.splice(cIndex, Number.isFinite(n) ? 2 : 1);
  }
  return { count, query: list.join(" ").trim() };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (!totalSec) return "";
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

function trackLine(track, index) {
  const dur = formatDuration(track.durationMs);
  return `${index + 1}. ${track.title} — ${track.artist}${dur ? ` (${dur})` : ""}`;
}

function listBox(tracks, query, source) {
  return zkBox({
    title: "Music Search",
    icon: "🎵",
    sections: [
      { heading: `"${query}"`, lines: tracks.map((t, i) => trackLine(t, i)) },
      {
        lines: [
          { text: "💬 Reply with a number — I'll send that song's music sticker", raw: true },
          `Source: ${source === "facebook" ? "Facebook Music" : "iTunes"}`
        ]
      }
    ]
  });
}

function errorHint(err) {
  const classified = classifyError(err);
  const cls = (err && err.zkErrorClass) || classified.class;
  if (cls === "rate-limit") return "Facebook is rate limiting right now — try again in a bit.";
  if (cls === "auth" || cls === "checkpoint") return "Bot session problem — please tell the admin.";
  if (cls === "network") return "Network problem — try again in a bit.";
  return "Could not search music — try another name.";
}

async function searchTracks(api, query, limit) {
  if (!api || typeof api.searchMusic !== "function") {
    const err = new Error("Music search is unavailable on this engine");
    err.zkErrorClass = "unknown";
    throw err;
  }
  const result = await withTimeout(api.searchMusic(query, { limit }), SEARCH_TIMEOUT_MS, "Music search");
  const tracks = result && Array.isArray(result.tracks) ? result.tracks : [];
  mlog(`search query="${query}" results=${tracks.length} source=${(result && result.source) || "itunes"}`);
  return { tracks, source: (result && result.source) || "itunes", rateLimited: Boolean(result && result.rateLimited) };
}

// v2.9.30: stage logging + fetch-back verification. The
// 2026-12-19 live failure: upload ok, MQTT send acked,
// ✅ react — and nothing visible in chat. An ack is not
// visibility, so every send stage now logs and the result
// is verified against the thread before success is claimed.
function mlog(line) {
  try { console.log(`[ZK Music] ${line}`); } catch (_) { /* logging must never break a send */ }
}

async function verifyVisible(api, threadID, messageID, stage) {
  if (!api || typeof api.zkVerifySent !== "function" || !messageID) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1500));
    let verdict;
    try {
      verdict = await withTimeout(api.zkVerifySent(String(threadID), String(messageID)), 6000, "Music verify");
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
    mlog(`${stage} verify=not-visible attempt=${attempt + 1} messageID=${messageID}`);
  }
  return false;
}

function trackCaption(track) {
  const lines = [`🎤 ${track.artist}`];
  if (track.album) lines.push(`💿 ${track.album}`);
  const dur = formatDuration(track.durationMs);
  if (dur) lines.push(`⏱️ ${dur}`);
  if (track.previewUrl) lines.push("▶️ preview (30s) — tap the audio to listen");
  return simpleBox(track.title, lines, "🎵");
}

async function sendTrack({ api, message, event, track, guard }) {
  const caption = trackCaption(track);
  // v2.9.2: the watchdog already put a visible reply out —
  // starting (or continuing) a send now would double-reply.
  const watchdogSent = () => Boolean(guard && guard.fired);
  if (watchdogSent()) {
    const err = new Error("Music watchdog already replied");
    err.zkErrorClass = "network";
    err.code = "ZK_WATCHDOG";
    throw err;
  }

  mlog(`chosen title="${track.title}" artist="${track.artist}" fbMusicId=${track.fbMusicId ? "yes" : "no"}`);
  let nativeError = null;
  if (api && typeof api.sendMusicSticker === "function") {
    try {
      const sent = await withTimeout(
        api.sendMusicSticker(track, event.threadID, { replyToMessage: event.messageID }),
        SEND_TIMEOUT_MS,
        "Music sticker send"
      );
      const via = (sent && sent.via) || "unknown";
      mlog(`engine send via=${via} messageID=${(sent && sent.messageID) || "?"} verified=${Boolean(sent && sent.verified)}`);
      // v2.9.30: verify before claiming success. A native
      // LS sticker ack (real messageID from the task ack)
      // is strong proof the server built the XMA, so an
      // unavailable verifier still accepts native vias.
      // Engine fallback vias (the mixed-attachment class
      // that rendered nothing live) always re-verify here
      // and fall through to the split visible path when
      // the message cannot be confirmed visible.
      const isNativeVia = via.startsWith("music-sticker") || via.startsWith("music-media");
      if (sent && sent.verified) return sent;
      const verdict = await verifyVisible(api, event.threadID, sent && sent.messageID, "engine-send");
      if (verdict === true) return sent;
      if (verdict === null && isNativeVia) return sent;
      mlog(`engine send not confirmed visible (via=${via}) — running split visible fallback`);
      nativeError = new Error(`Music send via ${via} not confirmed visible`);
      nativeError.zkErrorClass = "network";
      nativeError.code = "ZK_NOT_VISIBLE";
    } catch (err) {
      if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
      if (watchdogSent()) throw err;
      mlog(`engine send FAIL reason=${String((err && err.message) || err).slice(0, 80)}`);
      // v2.9.8: native sticker + engine fallback both failed —
      // do not settle for a bare caption yet. Fall through to
      // the command-level cover + preview download send below
      // so the user still gets a playable preview; the caption
      // reply remains the last resort inside that path.
      nativeError = err;
    }
  }
  // Cover + preview send (engine without the music surface,
  // or the native sticker path failed above).
  // v2.9.2: download to temp files and send read streams —
  // fca-nx silently drops URL-string attachments (the send
  // "succeeds" with nothing visible), which is exactly how
  // _music went silent on the nx engine.
  // v2.9.30: split visible fallback — cover+caption as one
  // single-attachment message, preview audio as its own.
  // Mixed multi-attachment MQTT sends acked but rendered
  // nothing live; single-attachment sends are proven.
  const files = [];
  let coverFile = null;
  let previewFile = null;
  try {
    const downloads = [];
    if (track.coverUrl) {
      downloads.push(withTimeout(
        fetchImageToTemp(track.coverUrl, { label: "Music cover", prefix: "zkmusic", timeoutMs: THUMB_TIMEOUT_MS }),
        THUMB_TIMEOUT_MS + 2000,
        "Music cover download"
      ).then((r) => { coverFile = r.path || r; files.push(coverFile); }));
    }
    if (track.previewUrl) {
      downloads.push(withTimeout(
        downloadToTemp(track.previewUrl, {
          label: "Music preview",
          prefix: "zkmusic",
          timeoutMs: THUMB_TIMEOUT_MS,
          maxBytes: LIMITS.audio
        }),
        THUMB_TIMEOUT_MS + 2000,
        "Music preview download"
      ).then((r) => { previewFile = r.path || r; files.push(previewFile); }));
    }
    await Promise.allSettled(downloads);
    mlog(`fallback downloads cover=${coverFile ? "ok" : "none"} preview=${previewFile ? "ok" : "none"}`);
    if (watchdogSent()) {
      const err = new Error("Music watchdog already replied");
      err.zkErrorClass = "network";
      err.code = "ZK_WATCHDOG";
      throw err;
    }
    let visible = false;
    let lastSent = null;
    if (coverFile) {
      lastSent = await withTimeout(
        sendWithAttachments(message, caption, [coverFile], { cleanupDelayMs: 4000 }),
        SEND_TIMEOUT_MS,
        "Music cover send"
      );
      if (guard) guard.markReplied();
      const verdict = await verifyVisible(api, event.threadID, lastSent && lastSent.messageID, "fallback-cover");
      visible = verdict !== false;
      mlog(`fallback-cover sent messageID=${(lastSent && lastSent.messageID) || "?"} visible=${visible}`);
    }
    if (previewFile) {
      const audioSent = await withTimeout(
        sendWithAttachments(message, coverFile ? "" : caption, [previewFile], { cleanupDelayMs: 4000 }),
        SEND_TIMEOUT_MS,
        "Music preview send"
      );
      if (guard) guard.markReplied();
      const verdict = await verifyVisible(api, event.threadID, audioSent && audioSent.messageID, "fallback-audio");
      if (verdict !== false) visible = true;
      lastSent = audioSent;
      mlog(`fallback-audio sent messageID=${(audioSent && audioSent.messageID) || "?"} visible=${verdict !== false}`);
    }
    if (visible && lastSent) return lastSent;
    if (coverFile || previewFile) {
      // Attachments sent but confirmed invisible — plain
      // text is the guaranteed-visible floor.
      mlog("fallback attachments not visible — sending caption text");
    }
    const textSent = await withTimeout(message.reply(caption), SEND_TIMEOUT_MS, "Music caption send");
    if (guard) guard.markReplied();
    return textSent;
  } catch (err) {
    if (err && err.code === "ZK_WATCHDOG") throw err;
    if (watchdogSent()) throw err;
    mlog(`fallback FAIL reason=${String((err && err.message) || err).slice(0, 80)}`);
    if (!files.length) throw err;
    return withTimeout(message.reply(caption), SEND_TIMEOUT_MS, "Music caption send");
  } finally {
    if (files.length) await cleanupFiles(files, 5000).catch(() => {});
  }
}

function registerListReply(sent, event, tracks) {
  const store = global.GoatBot?.onReply;
  if (!sent?.messageID || !store) return;
  store.set(sent.messageID, {
    commandName: "music",
    messageID: sent.messageID,
    author: event.senderID,
    threadID: event.threadID,
    tracks,
    at: Date.now()
  });
}

async function sendList({ api, message, event, tracks, query, source }) {
  const body = listBox(tracks, query, source);
  const files = [];
  try {
    // v2.9.1: thumbnails in parallel with a short cap — five
    // sequential 60s downloads could delay the list for
    // minutes and look like silence.
    const thumbs = await Promise.allSettled(
      tracks.slice(0, 5)
        .filter((track) => track.coverUrl)
        .map((track) => withTimeout(
          fetchImageToTemp(track.coverUrl, { label: "Music cover", prefix: "zkmusic", timeoutMs: THUMB_TIMEOUT_MS }),
          THUMB_TIMEOUT_MS + 2000,
          "Music cover download"
        ))
    );
    for (const thumb of thumbs) {
      if (thumb.status === "fulfilled") files.push(thumb.value.path || thumb.value);
    }
    const sent = files.length
      ? await sendWithAttachments(message, body, files, { cleanupDelayMs: 4000 })
      : await message.reply(body);
    registerListReply(sent, event, tracks);
    return sent;
  } finally {
    if (files.length) await cleanupFiles(files, 5000).catch(() => {});
  }
}

module.exports = {
  config: {
    name: "music",
    aliases: ["musicsticker", "ms"],
    version: "1.2",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Search a song and send it as a Messenger music sticker"
    },
    category: "music",
    guide: {
      en: "{pn} <song name> — send the best match as a music sticker\n"
        + "{pn} -c <n> <song name> — list n matches with covers, reply a number to choose\n"
        + "Example:\n"
        + "  {pn} Tumi Robe Nirobe\n"
        + "  {pn} -c 5 Moner Manush"
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const { count, query } = parseArgs(args);
    if (!query) {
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
    const guard = createReplyGuard(message);
    const replyOnce = async (form) => {
      if (guard.fired) return null;
      const sent = await withTimeout(message.reply(form), ERROR_SEND_TIMEOUT_MS, "Music reply send");
      guard.markReplied();
      return sent;
    };
    const replyError = async (err) => {
      if (guard.fired) return;
      try {
        await replyOnce(simpleBox("Music Sticker", [errorHint(err)], "❌"));
      } catch (_) {
        /* the last-resort plain reply below still runs */
      }
    };

    try {
      await withReactionFeedback({ message, api, event }, async () => {
        let found;
        try {
          found = await searchTracks(api, query, count > 0 ? count : 5);
        } catch (err) {
          await replyError(err);
          throw err;
        }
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
          await replyOnce(simpleBox("Music Sticker", [
            `No song found named "${query}".`,
            "Try a different spelling."
          ], "🔍"));
          return;
        }
        if (count > 0) {
          await sendList({ api, message, event, tracks, query, source });
          guard.markReplied();
          return;
        }
        try {
          await sendTrack({ api, message, event, track: tracks[0], guard });
          guard.markReplied();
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
      await withTimeout(message.reply(simpleBox("Music Sticker", [
        "Could not send the music — try again in a bit."
      ], "❌")), ERROR_SEND_TIMEOUT_MS, "Music reply send").catch(() => {});
    }
  },

  onReply: async function ({ event, message, Reply, api }) {
    const tracks = (Reply && Reply.tracks) || [];
    const at = (Reply && Reply.at) || 0;
    if (!tracks.length) return;
    if (Date.now() - at > LIST_TTL_MS) {
      return message.reply(simpleBox("Music Sticker", [
        "This list has expired — search again with _music -c."
      ], "⏳"));
    }
    const text = String(event.body || "").trim();
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > tracks.length) {
      if (/^\d+$/.test(text)) {
        return message.reply(simpleBox("Music Sticker", [
          `There is no song #${text} (${tracks.length} total).`,
          "Reply with a number from the list."
        ], "❌"));
      }
      return; // unrelated chat on the list message stays silent
    }
    // v2.9.2: same visible-reply watchdog as onStart.
    const guard = createReplyGuard(message);
    try {
      await withReactionFeedback({ message, api, event }, async () => {
        try {
          await sendTrack({ api, message, event, track: tracks[n - 1], guard });
          guard.markReplied();
        } catch (err) {
          if (!guard.fired) {
            await withTimeout(message.reply(simpleBox("Music Sticker", [errorHint(err)], "❌")), ERROR_SEND_TIMEOUT_MS, "Music reply send")
              .then(() => { guard.markReplied(); })
              .catch(() => {});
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
      await withTimeout(message.reply(simpleBox("Music Sticker", [
        "Could not send the music — try again in a bit."
      ], "❌")), ERROR_SEND_TIMEOUT_MS, "Music reply send").catch(() => {});
    }
  },

  // Exported for tests
  _test: {
    parseArgs, formatDuration, trackLine, trackCaption, listBox, errorHint, searchTracks, sendTrack, registerListReply,
    withTimeout, verifyVisible, SEARCH_TIMEOUT_MS, SEND_TIMEOUT_MS, WATCHDOG_MS, createReplyGuard,
    setWatchdogMs: (ms) => { watchdogMsOverride = ms == null ? null : Number(ms); }
  }
};
