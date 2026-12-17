"use strict";

/**
 * SongInfo — ZK Bot (by ZK Zihad)
 * Song search info (title, artist, album, duration, preview link,
 * cover art) from the iTunes Search API (free, no API key).
 * https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
 *
 * Usage: /songinfo <song name>
 */

const fs = require("fs-extra");
const path = require("path");
const { httpGetJson, httpGetBuffer } = require("./assets/zkFca.js");

function withTimeout(promise, ms = 25000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("request timed out")), ms))
  ]);
}

function fmtDuration(ms) {
  const totalSec = Math.round((Number(ms) || 0) / 1000);
  if (!totalSec) return "--:--";
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function bigArtwork(url) {
  return String(url || "").replace(/\/\d+x\d+bb\./, "/600x600bb.");
}

module.exports = {
  config: {
    name: "songinfo",
    aliases: ["songsearch", "musicinfo"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Search song info with cover art (iTunes Search API, no key)"
    },
    category: "media",
    guide: {
      en: "{pn} <song name>\nExample: {pn} Tumi Robe Nirobe"
    }
  },

  onStart: async function ({ args, message }) {
    const query = args.join(" ").trim();
    if (!query) return message.reply("🎧 Gaan er naam dao:\n/songinfo Tumi Robe Nirobe");

    try {
      const data = await withTimeout(httpGetJson("https://itunes.apple.com/search", {
        term: query,
        media: "music",
        entity: "song",
        limit: 5
      }));
      const results = (data?.results || []).filter((r) => r.kind === "song" || r.wrapperType === "track");
      if (!results.length) return message.reply(`❌ "${query}" diye kono gaan khuje pawa jayni.`);

      const song = results[0];
      let msg = `🎵 ${song.trackName}\n`;
      msg += "━━━━━━━━━━━━━━━━━━━━\n";
      msg += `🎤 Artist: ${song.artistName}\n`;
      if (song.collectionName) msg += `💿 Album: ${song.collectionName}\n`;
      msg += `⏱️ Duration: ${fmtDuration(song.trackTimeMillis)}\n`;
      if (song.primaryGenreName) msg += `🎼 Genre: ${song.primaryGenreName}\n`;
      const released = fmtDate(song.releaseDate);
      if (released) msg += `📅 Released: ${released}\n`;
      if (song.previewUrl) msg += `▶️ Preview (30s): ${song.previewUrl}\n`;
      if (song.trackViewUrl) msg += `🔗 Apple Music: ${song.trackViewUrl}\n`;

      const others = results.slice(1, 4);
      if (others.length) {
        msg += "\n🎶 Aro result:\n";
        for (const r of others) msg += `• ${r.trackName} — ${r.artistName}\n`;
      }
      msg += "\nGaan shunte: /sing " + song.trackName;

      // Cover art as attachment when available; text-only fallback.
      const artUrl = bigArtwork(song.artworkUrl100);
      if (artUrl) {
        try {
          const buffer = await withTimeout(httpGetBuffer(artUrl), 20000);
          const tmpDir = path.join(__dirname, "tmp");
          await fs.ensureDir(tmpDir);
          const tmpPath = path.join(tmpDir, `songinfo-${Date.now()}.jpg`);
          await fs.writeFile(tmpPath, buffer);
          try {
            return await message.reply({ body: msg.trim(), attachment: fs.createReadStream(tmpPath) });
          } finally {
            fs.remove(tmpPath).catch(() => {});
          }
        } catch (_) {
          // fall through to text-only reply
        }
      }
      return message.reply(msg.trim());
    } catch (err) {
      return message.reply(`❌ Song info ante parlam na: ${err.message || err}`);
    }
  }
};
