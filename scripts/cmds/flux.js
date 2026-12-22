"use strict";

/**
 * Flux — ZK Bot (by ZK Zihad)
 * AI image with the Flux model (Pollinations, free).
 *   _flux <prompt>
 * Failure is a ❌ reaction only.
 */

const { runImageCommand } = require("./assets/zkAi.js");

let deps = {};
function onStart(ctx) {
  return runImageCommand(ctx, {
    model: "flux",
    usage: "🎨 Usage: _flux <prompt>"
  }, deps);
}

module.exports = {
  config: {
    name: "flux",
    version: "1.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: { en: "AI image with Flux model" },
    shortDescription: "Flux AI image",
    longDescription: "Create an AI image with the Flux model from your prompt.",
    category: "ai",
    guide: { en: "{pn} <prompt> — Flux AI image" }
  },
  onStart,
  _test: { onStart, setDeps(d) { deps = d || {}; } }
};
