"use strict";

/**
 * Pinterest — ZK Bot (by ZK Zihad)
 * Search Pinterest pins and send matching images.
 *
 * Source: Pinterest public BaseSearchResource JSON
 *   GET https://www.pinterest.com/resource/BaseSearchResource/get/
 *
 * Usage: _pinterest <word> [count 1-4]
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  cleanText,
  safeErrorMessage,
  BROWSER_UA
} = require("./assets/zkWeb.js");

function parseArgs(args = []) {
  const parts = [...args];
  let count = 4;
  const last = parts[parts.length - 1];
  if (last && /^\d+$/.test(last) && parts.length > 1) {
    count = Math.min(4, Math.max(1, Number(last)));
    parts.pop();
  }
  return { query: parts.join(" ").trim(), count };
}

function buildSearchUrl(query, pageSize = 15) {
  const sourceUrl = `/search/pins/?q=${encodeURIComponent(query)}&rs=typed`;
  const data = JSON.stringify({
    options: { query, scope: "pins", rs: "typed", page_size: pageSize, redux_normalize_feed: true },
    context: {}
  });
  return {
    sourceUrl,
    url: `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(data)}`
  };
}

async function searchPins(query, deps = {}) {
  const { sourceUrl, url } = buildSearchUrl(query);
  const data = await fetchJson(url, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: `https://www.pinterest.com${sourceUrl}`,
      "X-Requested-With": "XMLHttpRequest",
      "X-Pinterest-AppState": "active",
      "X-Pinterest-Source-Url": sourceUrl,
      "X-Pinterest-PWS-Handler": "www/search/[scope].js"
    },
    timeoutMs: 30000,
    label: "Pinterest search",
    fetchImpl: deps.fetchImpl
  });
  const results = data?.resource_response?.data?.results || [];
  return results.filter((pin) => pin && pin.type === "pin" && pin.images);
}

function pinImageUrl(pin) {
  const images = pin?.images || {};
  return images["736x"]?.url || images["474x"]?.url || images.orig?.url || images["236x"]?.url || "";
}

function pinTitle(pin) {
  return cleanText(pin?.title || pin?.grid_title || pin?.description || "Pinterest pin");
}

function formatCaption(query, pins, noteLines = []) {
  const lines = pins.map((pin, index) => {
    const pinner = pin.pinner?.username ? ` — @${pin.pinner.username}` : "";
    return `${index + 1}. ${truncate(pinTitle(pin), 80)}${pinner}`;
  });
  const sections = [
    { lines },
    { lines: [`Search page: https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`] }
  ];
  if (noteLines.length) sections.push({ lines: noteLines });
  return zkBox({
    title: `Pinterest: ${truncate(query, 40)}`,
    icon: "📌",
    sections
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const { query, count } = parseArgs(args);
  if (!query) {
    return message.reply(simpleBox("Pinterest", [
      "Usage:",
      "_pinterest <word>",
      "_pinterest <word> <1-4>"
    ], "📌"));
  }

  const files = [];
  try {
    const pins = (await searchPins(query, deps)).slice(0, count);
    if (!pins.length) {
      return message.reply(simpleBox("Pinterest", [`"${query}" diye kono pin pawa jayni.`], "❌"));
    }

    const sentPins = [];
    for (const pin of pins) {
      const imageUrl = pinImageUrl(pin);
      if (!imageUrl) continue;
      try {
        const file = await fetchImageToTemp(imageUrl, {
          prefix: "pinterest",
          label: "Pinterest image download",
          fetchImpl: deps.fetchImpl,
          headers: { Referer: "https://www.pinterest.com/" }
        });
        files.push(file.path);
        sentPins.push(pin);
      } catch (_) {
        // Skip a bad image; other pins can still be sent.
      }
    }

    if (!files.length) {
      const links = pins.flatMap((pin, i) => [`${i + 1}. ${pinTitle(pin)}`, pinImageUrl(pin)]);
      return message.reply(formatCaption(query, pins, [
        "⚠️ Image attachment pathate parlam na. Links:",
        ...links
      ]));
    }

    return await sendWithAttachments(message, formatCaption(query, sentPins), files, {
      cleanupDelayMs: deps.cleanupDelayMs ?? 2000
    });
  } catch (err) {
    if (files.length) await cleanupFiles(files, 0);
    return message.reply(errorBox(
      "Pinterest",
      `${safeErrorMessage(err, "Pinterest search korte parlam na")}\nSearch page: https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`
    ));
  }
}

module.exports = {
  config: {
    name: "pinterest",
    aliases: ["pin", "pins"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 8,
    role: 0,
    description: {
      en: "Search Pinterest pins and send images"
    },
    shortDescription: "Pinterest image search",
    longDescription:
      "Search Pinterest by keyword and send up to 4 matching pin images with titles and pinner names. Uses Pinterest's public search JSON route with a graceful link fallback.",
    category: "image",
    guide: {
      en: "{pn} <word> — 4 ta image\n{pn} <word> <1-4> — nirdisto songkhya"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseArgs, buildSearchUrl, searchPins, pinImageUrl, pinTitle, formatCaption, run }
};
