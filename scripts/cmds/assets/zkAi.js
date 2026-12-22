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
const { execFile } = require("child_process");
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

function imageUrl(prompt, model, width = 1024, height = 1024) {
  const base = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`
    + `?width=${width}&height=${height}&nologo=true`;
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

async function generateAiImage(prompt, model, deps = {}, dims = {}) {
  const getBuffer = deps.httpGetBuffer || httpGetBuffer;
  const timeoutMs = deps.imageTimeoutMs ?? IMAGE_TIMEOUT_MS;
  const buffer = await withTimeout(
    getBuffer(imageUrl(prompt, model, dims.width, dims.height), { timeoutMs }),
    timeoutMs,
    "Image generation"
  );
  if (!isImageBuffer(buffer)) throw new Error("Invalid image response");
  return buffer;
}

// Shared _flux / _aiimage flow. Style commands pass a
// promptSuffix (style enhancement), dims and a caption
// label; plain _flux/_aiimage behaviour is unchanged.
async function runImageCommand(ctx, { model, usage, promptSuffix, width, height, label }, deps = {}) {
  const prompt = (ctx.args || []).join(" ").trim().slice(0, MAX_PROMPT_CHARS);
  if (!prompt) return ctx.message.reply(usage);
  const fullPrompt = promptSuffix ? `${prompt}, ${promptSuffix}` : prompt;
  const waitMsg = await ctx.message.reply("🎨 Creating image...");
  const tmpPath = path.join(
    __dirname, "..", "tmp",
    `zkai_${model || "default"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
  );
  try {
    const buffer = await generateAiImage(fullPrompt, model, deps, { width, height });
    await fs.ensureDir(path.dirname(tmpPath));
    await fs.writeFile(tmpPath, buffer);
    const caption = prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt;
    await ctx.message.reply({
      body: label ? `🎨 ${label}: ${caption}` : `🎨 ${caption}`,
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

// ---- AI text tasks (story/poem/essay/code/...) ----
// Same _gpt ladder as _aichat, with a task system prompt.
async function chatAiTask(input, system, deps = {}) {
  const chatCompletion = deps.chatCompletion
    || require("../gpt.js")._test.chatCompletion;
  const answer = await chatCompletion([
    { role: "system", content: system },
    { role: "user", content: input }
  ], deps);
  if (!answer || !String(answer).trim()) throw new Error("Empty AI response");
  return String(answer).trim();
}

async function runTextTaskCommand(ctx, { system, usage, emoji = "🤖", maxInput = 1500 }, deps = {}) {
  const input = (ctx.args || []).join(" ").trim().slice(0, maxInput);
  if (!input) return ctx.message.reply(usage);
  try {
    const answer = await chatAiTask(input, system, deps);
    const capped = answer.length > MAX_ANSWER_CHARS
      ? `${answer.slice(0, MAX_ANSWER_CHARS).replace(/\s+\S*$/, "")}\n…(answer truncated)`
      : answer;
    await ctx.message.reply(`${emoji} ${capped}`);
  } catch (_) {
    await fail(ctx);
  }
}

// ---- _aivideo: animated video ----
// No free AI-video route exists without an account/key,
// so this is honest: a Flux AI image animated with an
// ffmpeg zoom/pan motion into an MP4. Guide + caption
// say "animated video", never fake AI video.
let _ffmpegPath;
async function getFfmpeg(deps = {}) {
  if (deps.ffmpegPath) return deps.ffmpegPath;
  if (_ffmpegPath !== undefined) return _ffmpegPath;
  const run = deps.execFile || execFile;
  const candidates = [];
  try { candidates.push(require("ffmpeg-static")); } catch (_) {}
  try { candidates.push(require("@ffmpeg-installer/ffmpeg").path); } catch (_) {}
  candidates.push("ffmpeg");
  for (const c of candidates) {
    if (!c) continue;
    const ok = await new Promise(r => run(c, ["-version"], { timeout: 10000 }, err => r(!err)));
    if (ok) return (_ffmpegPath = c);
  }
  return (_ffmpegPath = null);
}

function zoompanArgs(input, output) {
  return [
    "-y", "-loop", "1", "-i", input,
    "-vf", "scale=1280:1280,zoompan=z='min(zoom+0.0015,1.5)':d=125:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=720x720:fps=25",
    "-t", "5", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", output
  ];
}

async function runAiVideoCommand(ctx, deps = {}) {
  const prompt = (ctx.args || []).join(" ").trim().slice(0, MAX_PROMPT_CHARS);
  if (!prompt) return ctx.message.reply("🎬 Usage: _aivideo <prompt>");
  const waitMsg = await ctx.message.reply("🎬 Creating animated video...");
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tmpDir = path.join(__dirname, "..", "tmp");
  const imgPath = path.join(tmpDir, `zkaivideo_${stamp}.jpg`);
  const vidPath = path.join(tmpDir, `zkaivideo_${stamp}.mp4`);
  try {
    const buffer = await generateAiImage(prompt, "flux", deps);
    await fs.ensureDir(tmpDir);
    await fs.writeFile(imgPath, buffer);
    const bin = await getFfmpeg(deps);
    if (!bin) throw new Error("ffmpeg not available");
    const run = deps.execFile || execFile;
    await withTimeout(
      new Promise((resolve, reject) => {
        run(bin, zoompanArgs(imgPath, vidPath), { timeout: 120000 },
          err => (err ? reject(err) : resolve()));
      }),
      130000,
      "Video render"
    );
    const stat = await fs.stat(vidPath);
    if (!stat.size) throw new Error("Empty video");
    const caption = prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt;
    await ctx.message.reply({
      body: `🎬 Animated video: ${caption}`,
      attachment: fs.createReadStream(vidPath)
    });
  } catch (_) {
    await fail(ctx);
  } finally {
    await fs.remove(imgPath).catch(() => {});
    await fs.remove(vidPath).catch(() => {});
    if (waitMsg && waitMsg.messageID && ctx.message.unsend)
      await ctx.message.unsend(waitMsg.messageID).catch(() => {});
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
  chatAiTask,
  runTextTaskCommand,
  getFfmpeg,
  zoompanArgs,
  runAiVideoCommand,
  MAX_IMAGE_BYTES
};
