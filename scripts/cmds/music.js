// ============================================
//  MUSIC.JS — Messenger music sticker search/send
//  Author : ZK Zihad
//  v2.8.0: _music <song> sends the best match as a
//  music sticker; _music -c <n> <song> lists matches
//  with cover thumbnails — reply with a number to
//  send that track. Uses ZK FCA api.searchMusic /
//  api.sendMusicSticker (cover + preview fallback
//  when the native sticker payload is unavailable).
// ============================================

const { zkBox, simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback, classifyError } = require("./assets/zkFca.js");
const { fetchImageToTemp, sendWithAttachments, cleanupFiles } = require("./assets/zkWeb.js");

const LIST_TTL_MS = 5 * 60 * 1000;
const MAX_LIST = 10;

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
          { text: "💬 Reply diye number dao — oi ganer music sticker pathiye dibo", raw: true },
          `Source: ${source === "facebook" ? "Facebook Music" : "iTunes"}`
        ]
      }
    ]
  });
}

function errorHint(err) {
  const classified = classifyError(err);
  const cls = (err && err.zkErrorClass) || classified.class;
  if (cls === "rate-limit") return "Facebook ekhon rate limit dichche — ektu pore abar try koro.";
  if (cls === "auth" || cls === "checkpoint") return "Bot session e somosya — admin ke janao.";
  if (cls === "network") return "Network somosya — ektu pore abar try koro.";
  return "Music khujte somosya holo — onno name diye try koro.";
}

async function searchTracks(api, query, limit) {
  if (!api || typeof api.searchMusic !== "function") {
    const err = new Error("Music search is unavailable on this engine");
    err.zkErrorClass = "unknown";
    throw err;
  }
  const result = await api.searchMusic(query, { limit });
  const tracks = result && Array.isArray(result.tracks) ? result.tracks : [];
  return { tracks, source: (result && result.source) || "itunes", rateLimited: Boolean(result && result.rateLimited) };
}

async function sendTrack({ api, message, event, track }) {
  if (api && typeof api.sendMusicSticker === "function") {
    return api.sendMusicSticker(track, event.threadID, { replyToMessage: event.messageID });
  }
  // Engine without the music surface: cover + preview send.
  const lines = [`🎵 ${track.title}`, `🎤 ${track.artist}`];
  if (track.album) lines.push(`💿 ${track.album}`);
  const attachment = [track.coverUrl, track.previewUrl].filter(Boolean);
  const form = { body: lines.join("\n") };
  if (attachment.length) form.attachment = attachment;
  return message.reply(form);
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
    for (const track of tracks.slice(0, 5)) {
      if (!track.coverUrl) continue;
      try {
        const file = await fetchImageToTemp(track.coverUrl, { label: "Music cover", prefix: "zkmusic" });
        files.push(file.path || file);
      } catch (_) {
        /* thumbnails are best-effort */
      }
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
    version: "1.0",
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
        "Gan er name likho:",
        "_music Tumi Robe Nirobe",
        "List dekhte: _music -c 5 <song name>"
      ], "🎵"));
    }

    await withReactionFeedback({ message, api, event }, async () => {
      let found;
      try {
        found = await searchTracks(api, query, count > 0 ? count : 5);
      } catch (err) {
        await message.reply(simpleBox("Music Sticker", [errorHint(err)], "❌"));
        throw err;
      }
      const { tracks, source } = found;
      if (!tracks.length) {
        await message.reply(simpleBox("Music Sticker", [
          `"${query}" name e kono gan paoa jayni.`,
          "Onno spelling diye try koro."
        ], "🔍"));
        return;
      }
      if (count > 0) {
        await sendList({ api, message, event, tracks, query, source });
        return;
      }
      try {
        await sendTrack({ api, message, event, track: tracks[0] });
      } catch (err) {
        await message.reply(simpleBox("Music Sticker", [errorHint(err)], "❌"));
        throw err;
      }
    }).catch(() => {
      /* reaction feedback already marked ❌; error box sent */
    });
  },

  onReply: async function ({ event, message, Reply, api }) {
    const tracks = (Reply && Reply.tracks) || [];
    const at = (Reply && Reply.at) || 0;
    if (!tracks.length) return;
    if (Date.now() - at > LIST_TTL_MS) {
      return message.reply(simpleBox("Music Sticker", [
        "List ta expire hoye geche — abar _music -c diye search koro."
      ], "⏳"));
    }
    const text = String(event.body || "").trim();
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > tracks.length) {
      if (/^\d+$/.test(text)) {
        return message.reply(simpleBox("Music Sticker", [
          `${text} number e kono gan nai (mot ${tracks.length} ta).`,
          "List theke ekta number reply dao."
        ], "❌"));
      }
      return; // unrelated chat on the list message stays silent
    }
    await withReactionFeedback({ message, api, event }, async () => {
      try {
        await sendTrack({ api, message, event, track: tracks[n - 1] });
      } catch (err) {
        await message.reply(simpleBox("Music Sticker", [errorHint(err)], "❌"));
        throw err;
      }
    }).catch(() => {});
  },

  // Exported for tests
  _test: { parseArgs, formatDuration, trackLine, listBox, errorHint, searchTracks, sendTrack, registerListReply }
};
