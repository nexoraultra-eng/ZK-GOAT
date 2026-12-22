"use strict";

/**
 * Wallpaper — ZK Bot (by ZK Zihad)
 * Random HD wallpaper image.
 *
 * Source: Lorem Picsum (free, no key)
 *   https://picsum.photos/seed/<seed>/1920/1080
 *
 * Usage: _wallpaper [seed]
 */

const { zkBox } = require("./assets/zkBox.js");
const { fireReaction } = require("./assets/zkFca.js");
const {
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles
} = require("./assets/zkWeb.js");

function wallpaperUrl(seed) {
  return `https://picsum.photos/seed/${encodeURIComponent(seed)}/1920/1080`;
}

function makeSeed(args = [], deps = {}) {
  const given = args.join("-").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (given) return given.slice(0, 60);
  const now = deps.now ? deps.now() : Date.now();
  const rand = Math.floor((deps.random || Math.random)() * 1e9);
  return `zkbot-${now}-${rand}`;
}

function formatCaption(seed, finalUrl) {
  const lines = [
    { label: "Size", value: "1920×1080" },
    { label: "Seed", value: seed },
    "Source: Lorem Picsum"
  ];
  if (finalUrl) lines.push(`🔗 ${finalUrl}`);
  return zkBox({
    title: "Wallpaper",
    icon: "🖼️",
    sections: [{ lines }]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, api } = ctx;
  const seed = makeSeed(args, deps);
  let file = null;
  try {
    file = await fetchImageToTemp(wallpaperUrl(seed), {
      prefix: "wallpaper",
      label: "Wallpaper download",
      timeoutMs: deps.imageTimeoutMs ?? 15000,
      fetchImpl: deps.fetchImpl
    });
    return await sendWithAttachments(message, formatCaption(seed, file.finalUrl), file.path, {
      cleanupDelayMs: deps.cleanupDelayMs ?? 2000
    });
  } catch (err) {
    if (file?.path) await cleanupFiles(file.path, 0);
    // Media failure = ❌ reaction only, no error text/link.
    return fireReaction(message, api, event, "❌");
  }
}

module.exports = {
  config: {
    name: "wallpaper",
    aliases: ["wall", "bg"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Get a random HD wallpaper"
    },
    shortDescription: "Random HD wallpaper",
    longDescription:
      "Send a random 1920x1080 wallpaper from Lorem Picsum. Give a seed word to get the same wallpaper again.",
    category: "image",
    guide: {
      en: "{pn} — random wallpaper\n{pn} <seed> — wallpaper from a seed"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { wallpaperUrl, makeSeed, formatCaption, run }
};
