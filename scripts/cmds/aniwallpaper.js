"use strict";

/**
 * AniWallpaper — ZK Bot (by ZK Zihad)
 * Random SFW anime image/wallpaper.
 *
 * Source: nekos.best API (free, no key; SFW categories)
 *   https://nekos.best/api/v2/<category>
 *
 * Usage: _aniwallpaper [waifu|neko|kitsune|husbando]
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles,
  safeErrorMessage,
  APP_UA
} = require("./assets/zkWeb.js");

const CATEGORIES = ["waifu", "neko", "kitsune", "husbando"];

function parseCategory(args = []) {
  const value = String(args[0] || "waifu").toLowerCase();
  return CATEGORIES.includes(value) ? value : null;
}

async function fetchAnimeImage(category, deps = {}) {
  const data = await fetchJson(`https://nekos.best/api/v2/${encodeURIComponent(category)}`, {
    headers: { "User-Agent": APP_UA, Accept: "application/json" },
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "Anime image API",
    fetchImpl: deps.fetchImpl
  });
  const result = data?.results?.[0];
  if (!result?.url) throw new Error("No anime image found");
  return result;
}

function formatCaption(category, result, noteLines = []) {
  const lines = [{ label: "Category", value: category }];
  if (result.dimensions?.width && result.dimensions?.height) {
    lines.push({ label: "Size", value: `${result.dimensions.width}×${result.dimensions.height}` });
  }
  if (result.artist_name) lines.push({ label: "Artist", value: result.artist_name });
  if (result.source_url) lines.push(`🔗 Source: ${result.source_url}`);
  else if (result.artist_href) lines.push(`🔗 Artist: ${result.artist_href}`);
  lines.push("Source: nekos.best (SFW)");
  const sections = [{ lines }];
  if (noteLines.length) sections.push({ lines: noteLines });
  return zkBox({
    title: "Anime Wallpaper",
    icon: "🌸",
    sections
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const category = parseCategory(args);
  if (!category) {
    return message.reply(simpleBox("Anime Wallpaper", [
      "Categories:",
      CATEGORIES.join(", "),
      "Example: _aniwallpaper neko"
    ], "🌸"));
  }

  let file = null;
  try {
    const result = await fetchAnimeImage(category, deps);
    const caption = formatCaption(category, result);
    try {
      file = await fetchImageToTemp(result.url, {
        prefix: "aniwallpaper",
        label: "Anime image download",
        timeoutMs: deps.imageTimeoutMs ?? 10000,
        fetchImpl: deps.fetchImpl,
        headers: { "User-Agent": APP_UA }
      });
      return await sendWithAttachments(message, caption, file.path, {
        cleanupDelayMs: deps.cleanupDelayMs ?? 2000
      });
    } catch (err) {
      if (file?.path) await cleanupFiles(file.path, 0);
      return message.reply(formatCaption(category, result, [
        `⚠️ Could not send the image attachment (${safeErrorMessage(err)}).`,
        `Image link: ${result.url}`
      ]));
    }
  } catch (err) {
    return message.reply(errorBox("Anime Wallpaper", safeErrorMessage(err, "Could not fetch an anime image")));
  }
}

module.exports = {
  config: {
    name: "aniwallpaper",
    aliases: ["aniwall", "animewallpaper", "waifu"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Get a random SFW anime image/wallpaper"
    },
    shortDescription: "SFW anime wallpaper",
    longDescription:
      "Send a random safe-for-work anime image from nekos.best. Categories: waifu, neko, kitsune, husbando. Artist/source credit is included when available.",
    category: "anime",
    guide: {
      en: "{pn} — random anime image\n{pn} <waifu|neko|kitsune|husbando>"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { CATEGORIES, parseCategory, fetchAnimeImage, formatCaption, run }
};
