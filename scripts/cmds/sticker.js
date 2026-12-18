// ============================================
//  STICKER.JS — Messenger stickers & music cover cards
//  Author : ZK Zihad
// ============================================

const { sendSticker, buildMusicCoverCard } = require("./assets/zkFca.js");
const zkMedia = require("./assets/zkMedia.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

// Well-known Facebook sticker IDs (Messenger sticker packs)
// API re-verify (2026-12-18): sticker IDs can only be confirmed
// against a live Messenger session, which this audit does not
// have. sendSticker (zkFca) already falls back to the emoji when
// the sticker send itself fails; it rethrows only on
// auth/checkpoint/rate-limit errors, so the send is wrapped here
// too — every path replies instead of failing silently.
const STICKER_PACKS = {
  music: { id: "369239263222822", emoji: "🎵", label: "Music / Like sticker" },
  like: { id: "369239263222822", emoji: "👍", label: "Like sticker" },
  heart: { id: "369239343222814", emoji: "❤️", label: "Heart sticker" }
};

async function sendStickerSafe({ api, message, event, pack }, deps = {}) {
  const send = deps.sendSticker || sendSticker;
  try {
    return await send({ api, message, event, stickerId: pack.id, fallbackEmoji: pack.emoji });
  } catch (err) {
    return message.reply(simpleBox("Sticker", [
      `Could not send the sticker (${err?.message || err}).`,
      `${pack.emoji} — try again when the session is OK.`
    ], "❌"));
  }
}

async function fetchThumbBuffer(videoId, deps = {}) {
  const fetchFn = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) return null;
  const thumbUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout
    ? AbortSignal.timeout(deps.timeoutMs ?? 15000)
    : undefined;
  const res = await fetchFn(thumbUrl, { headers: { "User-Agent": "Mozilla/5.0" }, signal });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

module.exports = {
  config: {
    name: "sticker",
    aliases: ["stk"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Send a Messenger sticker, or make a music cover sticker card for a song"
    },
    category: "fun",
    guide: {
      en: "{pn} music — send music sticker\n"
        + "{pn} heart — send heart sticker\n"
        + "{pn} cover <song name> — make a music cover sticker card\n"
        + "Example: {pn} cover Tumi Robe Nirobe"
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const sub = (args[0] || "").toLowerCase();

    if (!sub || sub === "list" || sub === "help") {
      return message.reply(zkBox({
        title: "ZK Bot Stickers",
        icon: "🎨",
        sections: [
          {
            lines: [
              "🎵 /sticker music — music sticker",
              "❤️ /sticker heart — heart sticker",
              "💿 /sticker cover <song name> — music cover sticker card"
            ]
          },
          { lines: ["Example: /sticker cover Tumi Robe Nirobe"] }
        ]
      }));
    }

    if (sub === "cover") {
      const keyword = args.slice(1).join(" ").trim();
      if (!keyword) return message.reply(simpleBox("Music Cover", ["Enter a song name:", "/sticker cover <song name>"], "💿"));

      const waitMsg = await message.reply(simpleBox("Music Cover", [`💿 Making a cover sticker for "${keyword}"...`]));
      try {
        const results = await zkMedia.searchYouTube(keyword, 1);
        if (!results.length) throw new Error("Song not found");
        const song = results[0];

        let thumbBuffer = null;
        try {
          thumbBuffer = await fetchThumbBuffer(song.id);
        } catch (_) {}

        const card = await buildMusicCoverCard({
          title: song.title,
          channel: song.channel,
          duration: song.time || "",
          thumbnailBuffer: thumbBuffer
        });

        if (card) {
          const fs = require("fs-extra");
          const path = require("path");
          const tmpPath = path.join(__dirname, "tmp", `cover_${song.id}_${Date.now()}.jpg`);
          await fs.ensureDir(path.dirname(tmpPath));
          await fs.writeFile(tmpPath, card);
          try {
            await message.reply({
              body: simpleBox("Music Cover Sticker", [
                `🎵 ${song.title}`,
                ...(song.channel ? [`🎤 ${song.channel}`] : []),
                `Listen: /sing ${song.title}`
              ], "💿"),
              attachment: fs.createReadStream(tmpPath)
            });
          } finally {
            await fs.remove(tmpPath).catch(() => {});
          }
        } else if (thumbBuffer) {
          const fs = require("fs-extra");
          const path = require("path");
          const tmpPath = path.join(__dirname, "tmp", `cover_${song.id}_${Date.now()}.jpg`);
          await fs.ensureDir(path.dirname(tmpPath));
          await fs.writeFile(tmpPath, thumbBuffer);
          try {
            await message.reply({
              body: simpleBox(song.title, [
                ...(song.channel ? [`🎤 ${song.channel}`] : []),
                `Listen: /sing ${song.title}`
              ], "💿"),
              attachment: fs.createReadStream(tmpPath)
            });
          } finally {
            await fs.remove(tmpPath).catch(() => {});
          }
        } else {
          await message.reply(simpleBox(song.title, [
            ...(song.channel ? [`🎤 ${song.channel}`] : []),
            `🔗 https://youtu.be/${song.id}`
          ], "💿"));
        }
      } catch (err) {
        await message.reply(simpleBox("Music Cover", [`Could not make the cover sticker: ${err.message || err}`], "❌"));
      } finally {
        if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
      }
      return;
    }

    const pack = STICKER_PACKS[sub];
    if (pack) {
      await sendStickerSafe({ api, message, event, pack });
      return;
    }

    return message.reply(simpleBox("Stickers", ["That sticker does not exist. See the list: /sticker list"], "❌"));
  },

  _test: { sendStickerSafe, fetchThumbBuffer, STICKER_PACKS }
};
