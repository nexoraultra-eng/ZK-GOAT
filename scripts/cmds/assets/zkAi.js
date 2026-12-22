"use strict";

/**
 * zkAi.js — AI image/chat helpers (ZK Bot)
 * Author : ZK Zihad
 *
 * Original shared system for _flux / _aiimage / _aichat.
 * Images: Pollinations image API (free, no key) — Flux
 * model for _flux, default model for _aiimage.
 * Chat: no model chosen → the _gpt ladder (Gemini /
 * OpenAI keys when set, Pollinations free fallback, no
 * duplicate keys); "-m <model>" → that Pollinations text
 * model directly, honestly (no silent model switch).
 *
 * Every call is deadline-wrapped; image bytes are size-
 * capped and magic-checked before sending. Failures are
 * a ❌ reaction only — never error text, never fake
 * success.
 */

const fs = require("fs-extra");
const path = require("path");
const { httpPostJson, httpGetBuffer } = require("./zkFca.js");

const IMAGE_TIMEOUT_MS = 60000;
const CHAT_TIMEOUT_MS = 25000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_IMAGE_BYTES = 1000;
const MAX_PROMPT_CHARS = 500;
const MAX_ANSWER_CHARS = 3500;

function withTimeout(promise, ms, label = "AI service") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timeout ${Math.round(ms / 1000)}s`);
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fail(ctx) {
  try {
    if (ctx.message && typeof ctx.message.reaction === "function")
      await ctx.message.reaction("❌", ctx.event.messageID);
  } catch (_) { /* reaction is best-effort */ }
}

function imageUrl(prompt, model) {
  const base = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`
    + "?width=1024&height=1024&nologo=true";
  return model ? `${base}&model=${encodeURIComponent(model)}` : base;
}

function isImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (buffer.length < MIN_IMAGE_BYTES || buffer.length > MAX_IMAGE_BYTES) return false;
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const png = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const gif = buffer.toString("ascii", 0, 3) === "GIF";
  const webp = buffer.toString("ascii", 0, 4) === "RIFF"
    && buffer.toString("ascii", 8, 12) === "WEBP";
  return jpeg || png || gif || webp;
}

async function generateAiImage(prompt, model, deps = {}) {
  const getBuffer = deps.httpGetBuffer || httpGetBuffer;
  const timeoutMs = deps.imageTimeoutMs ?? IMAGE_TIMEOUT_MS;
  const buffer = await withTimeout(
    getBuffer(imageUrl(prompt, model), { timeoutMs }),
    timeoutMs,
    "Image generation"
  );
  if (!isImageBuffer(buffer)) throw new Error("Invalid image response");
  return buffer;
}

// Shared _flux / _aiimage flow.
async function runImageCommand(ctx, { model, usage }, deps = {}) {
  const prompt = (ctx.args || []).join(" ").trim().slice(0, MAX_PROMPT_CHARS);
  if (!prompt) return ctx.message.reply(usage);
  const waitMsg = await ctx.message.reply("🎨 Creating image...");
  const tmpPath = path.join(
    __dirname, "..", "tmp",
    `zkai_${model || "default"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
  );
  try {
    const buffer = await generateAiImage(prompt, model, deps);
    await fs.ensureDir(path.dirname(tmpPath));
    await fs.writeFile(tmpPath, buffer);
    const caption = prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt;
    await ctx.message.reply({
      body: `🎨 ${caption}`,
      attachment: fs.createReadStream(tmpPath)
    });
  } catch (_) {
    await fail(ctx);
  } finally {
    await fs.remove(tmpPath).catch(() => {});
    if (waitMsg && waitMsg.messageID && ctx.message.unsend)
      await ctx.message.unsend(waitMsg.messageID).catch(() => {});
  }
}

const MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

async function chatWithModel(message, model, deps = {}) {
  const postJson = deps.httpPostJson || httpPostJson;
  const timeoutMs = deps.chatTimeoutMs ?? CHAT_TIMEOUT_MS;
  const data = await withTimeout(
    postJson(
      "https://text.pollinations.ai/openai",
      { model, messages: [{ role: "user", content: message }] },
      {},
      { timeoutMs }
    ),
    timeoutMs,
    "Pollinations"
  );
  const content = data && data.choices && data.choices[0]
    && data.choices[0].message && data.choices[0].message.content;
  if (!content || !String(content).trim()) throw new Error("Empty AI response");
  return String(content).trim();
}

async function chatAi(message, model, deps = {}) {
  if (model) return chatWithModel(message, model, deps);
  // Default: reuse the _gpt ladder (keys + free fallback).
  const chatCompletion = deps.chatCompletion
    || require("../gpt.js")._test.chatCompletion;
  const answer = await chatCompletion([
    {
      role: "system",
      content: "You are ZK Bot, a friendly AI assistant by ZK Zihad. "
        + "Reply in the same language the user uses. Keep answers helpful and concise."
    },
    { role: "user", content: message }
  ], deps);
  if (!answer || !String(answer).trim()) throw new Error("Empty AI response");
  return String(answer).trim();
}

// _aichat [-m <model>] <message>
function parseAiChatArgs(args) {
  const list = [...(args || [])];
  let model = null;
  if (list[0] === "-m" || list[0] === "--model") {
    model = list[1] || null;
    list.splice(0, 2);
  }
  return { model, message: list.join(" ").trim() };
}

async function runChatCommand(ctx, deps = {}) {
  const { model, message } = parseAiChatArgs(ctx.args);
  if (!message)
    return ctx.message.reply("🤖 Usage: _aichat <message>\n_aichat -m <model> <message>");
  if (model && !MODEL_RE.test(model)) return fail(ctx);
  try {
    const answer = await chatAi(message.slice(0, 1500), model, deps);
    const capped = answer.length > MAX_ANSWER_CHARS
      ? `${answer.slice(0, MAX_ANSWER_CHARS).replace(/\s+\S*$/, "")}\n…(answer truncated)`
      : answer;
    await ctx.message.reply(`🤖 ${capped}`);
  } catch (_) {
    await fail(ctx);
  }
}

module.exports = {
  withTimeout,
  imageUrl,
  isImageBuffer,
  generateAiImage,
  runImageCommand,
  chatWithModel,
  chatAi,
  parseAiChatArgs,
  runChatCommand,
  MAX_IMAGE_BYTES
};
