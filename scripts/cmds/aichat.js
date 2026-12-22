"use strict";

/**
 * Aichat — ZK Bot (by ZK Zihad)
 * AI chat. Default uses the _gpt ladder (Gemini/OpenAI
 * keys when set, Pollinations free fallback).
 *   _aichat <message>
 *   _aichat -m <model> <message>
 * Failure is a ❌ reaction only.
 */

const { runChatCommand } = require("./assets/zkAi.js");

let deps = {};
function onStart(ctx) {
  return runChatCommand(ctx, deps);
}

module.exports = {
  config: {
    name: "aichat",
    aliases: ["ai"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: { en: "Chat with AI (optional -m <model>)" },
    shortDescription: "AI chat",
    longDescription: "Chat with AI. Use -m <model> to pick a model, e.g. _aichat -m openai hello.",
    category: "ai",
    guide: { en: "{pn} <message> — AI chat\n{pn} -m <model> <message> — pick a model" }
  },
  onStart,
  _test: { onStart, setDeps(d) { deps = d || {}; } }
};
