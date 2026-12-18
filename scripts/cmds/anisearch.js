"use strict";

/**
 * AniSearch — ZK Bot (by ZK Zihad)
 * Anime info search with cover art.
 *
 * Source: Kitsu API (free, no key)
 *   GET https://kitsu.io/api/edge/anime?filter[text]=<name>
 *
 * Usage: _anisearch <anime name>
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  cleanText,
  safeErrorMessage
} = require("./assets/zkWeb.js");

// v2.9.9 speed: 10-minute search cache + 6s search timeout.
const ANI_CACHE_TTL_MS = 10 * 60 * 1000;
const aniCache = new Map();

async function searchAnime(query, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = String(query || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = aniCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.results;
  }
  const data = await fetchJson("https://kitsu.io/api/edge/anime", {
    params: { "filter[text]": query, "page[limit]": "5" },
    headers: { Accept: "application/vnd.api+json" },
    timeoutMs: deps.timeoutMs ?? 6000,
    label: "Anime API",
    fetchImpl: deps.fetchImpl
  });
  const results = Array.isArray(data?.data) ? data.data : [];
  if (cacheOn && results.length) aniCache.set(key, { results, expiresAt: now() + ANI_CACHE_TTL_MS });
  return results;
}

function animeTitle(item) {
  const a = item?.attributes || {};
  return a.canonicalTitle || a.titles?.en || a.titles?.en_jp || a.slug || "Unknown anime";
}

function scoreText(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${(n / 10).toFixed(1)}/10` : "n/a";
}

function formatAnime(item, others = [], coverFallback = "") {
  const a = item?.attributes || {};
  const lines = [
    { label: "Score", value: scoreText(a.averageRating) },
    { label: "Episodes", value: a.episodeCount ? String(a.episodeCount) : "Unknown" },
    { label: "Status", value: a.status || "Unknown" }
  ];
  if (a.subtype) lines.push({ label: "Type", value: String(a.subtype).toUpperCase() });
  if (a.startDate) lines.push({ label: "Started", value: a.startDate });
  if (a.endDate) lines.push({ label: "Ended", value: a.endDate });
  if (a.ageRating) lines.push({ label: "Age rating", value: a.ageRating });
  if (a.episodeLength) lines.push({ label: "Episode length", value: `${a.episodeLength} min` });
  if (item?.id) lines.push(`🔗 https://kitsu.io/anime/${a.slug || item.id}`);

  const sections = [{ lines }];
  const synopsis = truncate(a.synopsis || a.description || "", 520);
  if (synopsis) sections.push({ heading: "Synopsis", lines: [synopsis] });
  if (others.length) {
    sections.push({
      heading: "Aro result",
      lines: others.slice(0, 4).map((o) => `• ${animeTitle(o)} (${scoreText(o.attributes?.averageRating)})`)
    });
  }

  if (coverFallback) sections.push({ lines: [`🖼️ Cover: ${coverFallback}`] });

  return zkBox({ title: animeTitle(item), icon: "🌸", sections });
}

function coverUrl(item) {
  const poster = item?.attributes?.posterImage || {};
  return poster.large || poster.original || poster.medium || poster.small || "";
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const query = args.join(" ").trim();
  if (!query) {
    return message.reply(simpleBox("Anime Search", ["Anime er naam dao:", "_anisearch Naruto"], "🌸"));
  }

  try {
    const results = await searchAnime(query, deps);
    if (!results.length) {
      return message.reply(simpleBox("Anime Search", [`"${query}" diye kono anime pawa jayni.`], "❌"));
    }

    const [first, ...others] = results;
    const body = formatAnime(first, others);
    const cover = coverUrl(first);
    if (cover) {
      let file = null;
      try {
        file = await fetchImageToTemp(cover, {
          prefix: "anisearch",
          label: "Anime cover download",
          timeoutMs: deps.imageTimeoutMs ?? 10000,
          fetchImpl: deps.fetchImpl
        });
        return await sendWithAttachments(message, body, file.path, {
          cleanupDelayMs: deps.cleanupDelayMs ?? 2000
        });
      } catch (_) {
        if (file?.path) await cleanupFiles(file.path, 0);
        return message.reply(formatAnime(first, others, cover));
      }
    }
    return message.reply(body);
  } catch (err) {
    return message.reply(errorBox("Anime Search", safeErrorMessage(err, "Anime info ante parlam na")));
  }
}

module.exports = {
  config: {
    name: "anisearch",
    aliases: ["anime", "aninfo"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Search anime info with cover art (Kitsu API, no key)"
    },
    shortDescription: "Anime info + cover",
    longDescription:
      "Search anime by name and show score, episode count, status, dates, synopsis and cover art from the free Kitsu API.",
    category: "anime",
    guide: {
      en: "{pn} <anime name>\nExample: {pn} Naruto"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { searchAnime, animeTitle, scoreText, formatAnime, coverUrl, run }
};
