const { sendSticker, buildMusicCoverCard } = require("./assets/zkFca.js");
const zkMedia = require("./assets/zkMedia.js");

// Well-known Facebook sticker IDs (Messenger sticker packs)
const STICKER_PACKS = {
  music: { id: "369239263222822", emoji: "🎵", label: "Music / Like sticker" },
  like: { id: "369239263222822", emoji: "👍", label: "Like sticker" },
  heart: { id: "369239343222814", emoji: "❤️", label: "Heart sticker" }
};

module.exports = {
  config: {
    name: "sticker",
    aliases: ["stk", "musicsticker"],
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
      return message.reply(
        "🎨 ZK Bot Stickers\n"
        + "━━━━━━━━━━━━━━━━━━━━\n"
        + "🎵 /sticker music — music sticker\n"
        + "❤️ /sticker heart — heart sticker\n"
        + "💿 /sticker cover <song name> — music cover sticker card\n\n"
        + "Example: /sticker cover Tumi Robe Nirobe"
      );
    }

    if (sub === "cover") {
      const keyword = args.slice(1).join(" ").trim();
      if (!keyword) return message.reply("💿 Song er naam dao:\n/sticker cover <song name>");

      const waitMsg = await message.reply(`💿 "${keyword}" er cover sticker banacchi...`);
      try {
        const results = await zkMedia.searchYouTube(keyword, 1);
        if (!results.length) throw new Error("Song pawa jayni");
        const song = results[0];

        let thumbBuffer = null;
        try {
          const thumbUrl = `https://i.ytimg.com/vi/${song.id}/hqdefault.jpg`;
          const res = await fetch(thumbUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
          if (res.ok) thumbBuffer = Buffer.from(await res.arrayBuffer());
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
              body: `💿 Music Cover Sticker\n🎵 ${song.title}\n🎤 ${song.channel || ""}\n\nGaan shunte: /sing ${song.title}`,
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
              body: `💿 ${song.title}\n🎤 ${song.channel || ""}\n\nGaan shunte: /sing ${song.title}`,
              attachment: fs.createReadStream(tmpPath)
            });
          } finally {
            await fs.remove(tmpPath).catch(() => {});
          }
        } else {
          await message.reply(`💿 ${song.title}\n🎤 ${song.channel || ""}\n🔗 https://youtu.be/${song.id}`);
        }
      } catch (err) {
        await message.reply(`❌ Cover sticker banate parlam na: ${err.message || err}`);
      } finally {
        if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
      }
      return;
    }

    const pack = STICKER_PACKS[sub];
    if (pack) {
      await sendSticker({ api, message, event, stickerId: pack.id, fallbackEmoji: pack.emoji });
      return;
    }

    return message.reply("❌ Ei sticker ta nai. List dekhte: /sticker list");
  }
};
