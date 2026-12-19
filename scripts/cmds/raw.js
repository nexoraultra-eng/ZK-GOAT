"use strict";

/**
 * RAW — ZK Bot (by ZK Zihad)
 * Raw link for a bot code file: uploads the file to a
 * paste service and replies with a plain-text (raw) URL,
 * like the pastebin-raw links. Links are cached, so a
 * repeat call answers instantly.
 *
 * Usage: _raw <command>
 *        _raw music
 *        _raw fb-chat-api/zk-fca/music.js
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const rawStore = require("./assets/zkRawStore.js");

function formatRawBox(result) {
  return zkBox({
    title: "Raw Link",
    sections: [
      {
        lines: [
          `File: ${result.name}`,
          `• ${result.url}`
        ]
      }
    ]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message, role } = ctx;
  // Raw links expose bot source code — bot admin only (role 2),
  // matching config.role; this gate also covers direct calls.
  if (!(Number(role) >= 2)) {
    return message.reply(errorBox("Raw Link", "Bot admin only."));
  }
  const name = args.join(" ").trim();
  if (!name) {
    return message.reply(simpleBox("Raw Link", [
      "Usage:",
      "_raw <command>",
      "Example: _raw music"
    ]));
  }
  try {
    const result = await rawStore.getRawLink(name, deps);
    return message.reply(formatRawBox(result));
  } catch (err) {
    const text = err && err.code === "ZK_RAW_NOT_FOUND"
      ? `File not found: ${name}. Use a command name like: _raw music`
      : err && err.code === "ZK_RAW_BLOCKED"
        ? "That file cannot be shared."
        : err && err.code === "ZK_RAW_TOO_LARGE"
          ? "That file is too large to share."
          : "Could not upload the file. Try again in a bit.";
    return message.reply(errorBox("Raw Link", text));
  }
}

module.exports = {
  config: {
    name: "raw",
    aliases: ["rawlink"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Get a raw link for a bot command file (bot admin only)"
    },
    shortDescription: "Raw link for a file (admin)",
    longDescription:
      "Uploads a bot code file to a paste service and replies with a raw (plain-text) link. Links are cached per file version. Bot admin only.",
    category: "utility",
    guide: {
      en: "{pn} <command>\nExample: {pn} music"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { run, formatRawBox }
};
