"use strict";

/**
 * Aiimage — ZK Bot (by ZK Zihad)
 * AI image with the default model (Pollinations, free).
 *   _aiimage <prompt>
 * Failure is a ❌ reaction only.
 */

const { runImageCommand } = require("./assets/zkAi.js");

let deps = {};
function onStart(ctx) {
  return runImageCommand(ctx, {
    model: null,
    usage: "🎨 Usage: _aiimage <prompt>"
  }, deps);
}

module.exports = {
  config: {
    name: "aiimage",
    aliases: ["aiimg"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: { en: "AI image (default model)" },
    shortDescription: "AI image",
    longDescription: "Create an AI image from your prompt with the default model.",
    category: "ai",
    guide: { en: "{pn} <prompt> — AI image" }
  },
  onStart,
  _test: { onStart, setDeps(d) { deps = d || {}; } }
};
