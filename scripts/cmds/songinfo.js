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
const { zkBox, simpleBox } = require("./assets/zkBox.js");

function withTimeout(promise, ms = 6000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("request timed out")), ms))
  ]);
}

// v2.9.9 speed: 10-minute search cache per query; cover art
// fetch capped at 5s so a slow artwork host never delays the
// info reply (text-only fallback already exists).
const SONGINFO_CACHE_TTL_MS = 10 * 60 * 1000;
const songinfoCache = new Map();

async function searchSong(query, deps = {}) {
  const getJson = deps.httpGetJson || httpGetJson;
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.httpGetJson;
  const key = String(query || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = songinfoCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.data;
  }
  const data = await withTimeout(getJson("https://itunes.apple.com/search", {
    term: query,
    media: "music",
    entity: "song",
    limit: 5
  }, { timeoutMs: deps.timeoutMs ?? 6000 }), deps.timeoutMs ?? 6000);
  if (cacheOn) songinfoCache.set(key, { data, expiresAt: now() + SONGINFO_CACHE_TTL_MS });
  return data;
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
    if (!query) return message.reply(simpleBox("Song Info", ["Gaan er naam dao:", "/songinfo Tumi Robe Nirobe"], "🎧"));

    try {
      const data = await searchSong(query);
      const results = (data?.results || []).filter((r) => r.kind === "song" || r.wrapperType === "track");
      if (!results.length) return message.reply(simpleBox("Song Info", [`"${query}" diye kono gaan khuje pawa jayni.`], "❌"));

      const song = results[0];
      const infoLines = [{ label: "Artist", value: song.artistName }];
      if (song.collectionName) infoLines.push({ label: "Album", value: song.collectionName });
      infoLines.push({ label: "Duration", value: fmtDuration(song.trackTimeMillis) });
      if (song.primaryGenreName) infoLines.push({ label: "Genre", value: song.primaryGenreName });
      const released = fmtDate(song.releaseDate);
      if (released) infoLines.push({ label: "Released", value: released });
      if (song.previewUrl) infoLines.push(`▶️ Preview (30s): ${song.previewUrl}`);
      if (song.trackViewUrl) infoLines.push(`🔗 Apple Music: ${song.trackViewUrl}`);

      const others = results.slice(1, 4);
      const sections = [{ lines: infoLines }];
      if (others.length) {
        sections.push({
          heading: "Aro result",
          lines: others.map((r) => `• ${r.trackName} — ${r.artistName}`)
        });
      }
      sections.push({ lines: [`Gaan shunte: /sing ${song.trackName}`] });

      const msg = zkBox({ title: song.trackName, icon: "🎵", sections });

      // Cover art as attachment when available; text-only fallback.
      const artUrl = bigArtwork(song.artworkUrl100);
      if (artUrl) {
        try {
          const buffer = await withTimeout(httpGetBuffer(artUrl, { timeoutMs: 5000 }), 5000);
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
      return message.reply(simpleBox("Song Info", [`Song info ante parlam na: ${err.message || err}`], "❌"));
    }
  }
};
