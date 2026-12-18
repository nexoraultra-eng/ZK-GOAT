"use strict";

/**
 * Meme — ZK Bot (by ZK Zihad)
 * Random SFW meme image.
 *
 * Source: Meme API (free, no key)
 *   https://meme-api.com/gimme
 *
 * Usage: _meme
 */

const { zkBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  formatNumber,
  safeErrorMessage
} = require("./assets/zkWeb.js");

function isSafeMeme(meme) {
  return Boolean(meme?.url) && meme.nsfw !== true && meme.spoiler !== true;
}

async function fetchMeme(deps = {}) {
  // v2.9.9 speed: fetch candidates concurrently (6s clocks)
  // instead of up to 4 sequential 20s attempts; first SFW
  // meme wins.
  const attempts = [1, 2, 3].map(() =>
    fetchJson("https://meme-api.com/gimme", {
      timeoutMs: deps.timeoutMs ?? 6000,
      label: "Meme API",
      fetchImpl: deps.fetchImpl
    }).catch(() => null)
  );
  const results = await Promise.all(attempts);
  const safe = results.find((d) => isSafeMeme(d));
  if (safe) return safe;
  const anyUrl = results.some((d) => d?.url);
  throw new Error(anyUrl ? "SFW meme pawa jayni, abar try koro" : "Meme pawa jayni");
}

function formatCaption(meme, noteLines = []) {
  const lines = [];
  if (meme.subreddit) lines.push({ label: "Subreddit", value: `r/${meme.subreddit}` });
  if (meme.author) lines.push({ label: "Author", value: meme.author });
  if (meme.ups != null) lines.push({ label: "Upvotes", value: formatNumber(meme.ups) });
  if (meme.postLink) lines.push(`🔗 ${meme.postLink}`);
  const sections = [{ lines }];
  if (noteLines.length) sections.push({ lines: noteLines });
  return zkBox({
    title: truncate(meme.title || "Random Meme", 90),
    icon: "🤣",
    sections
  });
}

async function run(ctx, deps = {}) {
  const { message } = ctx;
  let file = null;
  try {
    const meme = await fetchMeme(deps);
    const caption = formatCaption(meme);
    try {
      file = await fetchImageToTemp(meme.url, {
        prefix: "meme",
        label: "Meme image download",
        timeoutMs: deps.imageTimeoutMs ?? 10000,
        fetchImpl: deps.fetchImpl
      });
      return await sendWithAttachments(message, caption, file.path, {
        cleanupDelayMs: deps.cleanupDelayMs ?? 2000
      });
    } catch (err) {
      if (file?.path) await cleanupFiles(file.path, 0);
      return message.reply(formatCaption(meme, [
        `⚠️ Image attachment pathate parlam na (${safeErrorMessage(err)}).`,
        `Image link: ${meme.url}`
      ]));
    }
  } catch (err) {
    return message.reply(errorBox("Meme", safeErrorMessage(err, "Meme ante parlam na")));
  }
}

module.exports = {
  config: {
    name: "meme",
    aliases: ["memes"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Get a random SFW meme"
    },
    shortDescription: "Random SFW meme",
    longDescription:
      "Send a random safe-for-work meme image from the free Meme API, with title, subreddit and post link. NSFW/spoiler results are skipped.",
    category: "fun",
    guide: {
      en: "{pn} — random meme"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { isSafeMeme, fetchMeme, formatCaption, run }
};
