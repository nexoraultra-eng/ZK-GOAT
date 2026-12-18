"use strict";

/**
 * Lyrics — ZK Bot (by ZK Zihad)
 * Song lyrics from LRCLIB (free, no API key).
 * https://lrclib.net/docs
 *
 * Usage: /lyrics <song name> [artist]
 *        /lyrics <song> - <artist>
 */

const { httpGetJson } = require("./assets/zkFca.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

const MAX_LYRICS_CHARS = 3500;

function withTimeout(promise, ms = 6000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("request timed out")), ms))
  ]);
}

// v2.9.9 speed: 10-minute search cache per query; the track
// search and the free-text search now run in parallel (track
// results preferred) instead of one after another.
const LYRICS_CACHE_TTL_MS = 10 * 60 * 1000;
const lyricsCache = new Map();

async function searchLyrics(input, track, artist, deps = {}) {
  const getJson = deps.httpGetJson || httpGetJson;
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.httpGetJson;
  const key = String(input || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = lyricsCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.results;
  }
  const searchOpts = { timeoutMs: deps.timeoutMs ?? 6000 };
  const [trackResults, qResults] = await Promise.allSettled([
    withTimeout(getJson("https://lrclib.net/api/search", {
      track_name: track,
      ...(artist ? { artist_name: artist } : {})
    }, searchOpts), searchOpts.timeoutMs),
    withTimeout(getJson("https://lrclib.net/api/search", { q: input }, searchOpts), searchOpts.timeoutMs)
  ]);
  const trackList = trackResults.status === "fulfilled" && Array.isArray(trackResults.value) ? trackResults.value : [];
  const qList = qResults.status === "fulfilled" && Array.isArray(qResults.value) ? qResults.value : [];
  if (!trackList.length && !qList.length) {
    const err = trackResults.status === "rejected" ? trackResults.reason : qResults.reason;
    if (err) throw err;
  }
  const results = trackList.length ? trackList : qList;
  if (cacheOn && results.length) lyricsCache.set(key, { results, expiresAt: now() + LYRICS_CACHE_TTL_MS });
  return results;
}

function parseQuery(input) {
  const text = String(input || "").trim();
  const dash = text.split(/\s+-\s+/);
  if (dash.length >= 2) {
    return { track: dash[0].trim(), artist: dash.slice(1).join(" - ").trim() };
  }
  return { track: text, artist: "" };
}

function pickBest(results, track, artist) {
  const withLyrics = results.filter((r) => r && (r.plainLyrics || r.instrumental));
  if (!withLyrics.length) return null;
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const t = norm(track);
  const a = norm(artist);
  let best = null;
  let bestScore = -1;
  for (const r of withLyrics) {
    let score = 0;
    const rt = norm(r.trackName || r.name);
    const ra = norm(r.artistName);
    if (rt === t) score += 4;
    else if (rt.includes(t) || t.includes(rt)) score += 2;
    if (a && ra === a) score += 3;
    else if (a && (ra.includes(a) || a.includes(ra))) score += 1;
    if (r.plainLyrics) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

function cleanLyrics(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

module.exports = {
  config: {
    name: "lyrics",
    aliases: ["lyric", "songlyrics"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 8,
    role: 0,
    description: {
      en: "Get song lyrics from LRCLIB (no API key)"
    },
    category: "media",
    guide: {
      en: "{pn} <song name>\n{pn} <song> - <artist>\nExample: {pn} Imagine - John Lennon"
    }
  },

  onStart: async function ({ args, message }) {
    const input = args.join(" ").trim();
    if (!input) return message.reply(simpleBox("Lyrics", ["Gaan er naam dao:", "/lyrics Imagine - John Lennon"], "🎵"));

    const { track, artist } = parseQuery(input);

    try {
      const results = await searchLyrics(input, track, artist);
      if (!Array.isArray(results) || !results.length)
        return message.reply(simpleBox("Lyrics", [`"${input}" er lyrics khuje pawa jayni.`], "❌"));

      const best = pickBest(results, track, artist);
      if (!best) return message.reply(simpleBox("Lyrics", [`"${input}" er lyrics khuje pawa jayni.`], "❌"));

      const title = best.trackName || best.name || track;
      const singer = best.artistName || artist || "Unknown artist";

      if (best.instrumental && !best.plainLyrics) {
        return message.reply(simpleBox(`${title} — ${singer}`, ["Ei gaan ta instrumental, lyrics nai."], "🎼"));
      }

      let lyrics = cleanLyrics(best.plainLyrics);
      if (!lyrics) return message.reply(simpleBox("Lyrics", [`"${title}" er lyrics khuje pawa jayni.`], "❌"));

      let truncated = false;
      if (lyrics.length > MAX_LYRICS_CHARS) {
        lyrics = lyrics.slice(0, MAX_LYRICS_CHARS).replace(/\s+\S*$/, "");
        truncated = true;
      }

      const lyricLines = lyrics.split("\n");
      if (truncated) lyricLines.push("", "…(lyrics lomba bole ekhane kata hoyeche)");
      lyricLines.push("", "— Lyrics: LRCLIB");

      return message.reply(zkBox({
        title: `${title} — ${singer}`,
        icon: "🎵",
        sections: [
          ...(best.albumName ? [{ lines: [{ label: "Album", value: best.albumName }] }] : []),
          { heading: "Lyrics", lines: lyricLines }
        ]
      }));
    } catch (err) {
      return message.reply(simpleBox("Lyrics", [`Lyrics ante parlam na: ${err.message || err}`], "❌"));
    }
  }
};
