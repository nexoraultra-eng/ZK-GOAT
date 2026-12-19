// ============================================
//  MUSIC.JS — Messenger music sticker search/send
//  Author : ZK Zihad
//  v2.9.34: flow rebuilt to the classic music-sticker
//  shape the user asked for — _music <song> sends the
//  best match straight away; _music -c <n> <song>
//  shows a numbered list with a cover collage and a
//  number reply sends that track. Search stays ours
//  (captured-sticker catalog first, then the Facebook
//  probe, then iTunes) and every send still goes
//  through the verified native LS chain with the
//  cover + preview fallback behind it.
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback, classifyError } = require("./assets/zkFca.js");
const { fetchImageToTemp, downloadToTemp, sendWithAttachments, cleanupFiles, LIMITS } = require("./assets/zkWeb.js");
const { buildPreviewFiles, sendBodyWithPreview } = require("./assets/zkCollage.js");
const musicCatalog = require("./assets/zkMusicCatalog.js");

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
  if (source === "instagram") return "Instagram Music";
  if (source === "catalog") return "ZK Music Catalog";
  return "iTunes";
}

const RATE_LIMIT_TEXT = "Facebook is rate limiting music search right now, please try again in a few minutes.";
const INVALID_CHOICE_TEXT = "Invalid choice";

function listText(tracks) {
  const lines = tracks.map((t, i) => trackLine(t, i)).join("\n");
  return `Reply with the number to send the music sticker:\n${lines}`;
}

// Kept for older callers/tests: the list body is plain
// text now (the numbered cover collage carries the art).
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
    if (cat.length) {
      mlog(`network search FAIL reason=${String((err && err.message) || err).slice(0, 80)} — catalog hits used`);
      return { tracks: cat, source: "catalog", rateLimited: false };
    }
    throw err;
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
  const dur = formatDuration(trackDurationMs(track));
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

  mlog(`chosen title="${track.title}" artist="${track.artist}" source=${track.source || "unknown"} fbMusicId=${track.fbMusicId ? "yes" : "no"}`);
  let nativeError = null;
  if (api && typeof api.sendMusicSticker === "function") {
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

// v2.9.34: the choice list carries ONE numbered cover
// collage (zkCollage, same as Pinterest/TikTok lists)
// instead of separate thumbnails — mixed multi-attachment
// sends acked but rendered nothing live (v2.9.30), while a
// single collage image is proven. If the collage cannot
// render, zkCollage falls back to raw thumbs, then to a
// plain text list. The reply session is registered on
// every message the send produced (combined or split), so
// replying to any of them with a number works.
async function sendList({ message, event, tracks }, deps = {}) {
  const body = listText(tracks);
  let preview = { files: [] };
  try {
    const build = deps.buildPreviewFiles || buildPreviewFiles;
    preview = await build(
      tracks.map((track, index) => ({ url: track.coverUrl || "", number: index + 1 })),
      { thumbTimeoutMs: THUMB_TIMEOUT_MS, prefix: "zkmusiclist" }
    );
  } catch (_) {
    preview = { files: [] };
  }
  const send = deps.sendBodyWithPreview || sendBodyWithPreview;
  const { sent, messageIDs } = await send(message, body, preview.files || [], deps);
  const ids = messageIDs && messageIDs.length ? messageIDs : (sent && sent.messageID ? [sent.messageID] : []);
  registerListReply(ids, event, tracks);
  return sent;
}

module.exports = {
  config: {
    name: "music",
    aliases: ["musicsticker", "ms"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Search a song and send it as a Messenger music sticker"
    },
    category: "music",
    guide: {
      en: "{pn} <song name>: send the best matching music sticker directly\n"
        + "{pn} -c <count> <song name>: show a list of songs to choose from"
    }
  },

  langs: {
    en: {
      noResult: "No song found for \"%1\"",
      busy: RATE_LIMIT_TEXT,
      choose: "Reply with the number to send the music sticker:\n%1",
      invalidReply: INVALID_CHOICE_TEXT,
      error: "An error occurred: %1"
    }
  },

  onStart: async function ({ args, message, event, api }) {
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
          found = await searchTracks(api, query, count > 0 ? count : 5, { direct: count === 0 });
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
          if (isRateLimited(null, found)) {
            await replyOnce(simpleBox("Music Sticker", [RATE_LIMIT_TEXT], "⏳"));
            return;
          }
          await replyOnce(simpleBox("Music Sticker", [
            `No song found for "${query}"`
          ], "🔍"));
          return;
        }
        if (count > 0) {
          await sendList({ message, event, tracks });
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
    const guard = createReplyGuard(message);
    try {
      await withReactionFeedback({ message, api, event }, async () => {
        try {
          await sendTrack({ api, message, event, track: tracks[choice - 1], guard });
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
    parseArgs, formatDuration, trackLine, trackCaption, listBox, listText, errorHint, searchTracks, sendTrack, sendList, registerListReply,
    withTimeout, verifyVisible, SEARCH_TIMEOUT_MS, SEND_TIMEOUT_MS, WATCHDOG_MS, createReplyGuard,
    catalogMatches, trackDedupeKey, sourceLabel, CATALOG_DIRECT_SCORE, isRateLimited, trackDurationMs,
    RATE_LIMIT_TEXT, INVALID_CHOICE_TEXT,
    setWatchdogMs: (ms) => { watchdogMsOverride = ms == null ? null : Number(ms); }
  }
};
