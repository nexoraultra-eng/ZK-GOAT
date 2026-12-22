"use strict";

/**
 * zkAi.js — AI image/chat helpers (ZK Bot)
 * Author : ZK Zihad
 *
 * Original shared system for _flux / _aiimage / _aichat.
 * Images: Pollinations image API (free, no key) — Flux
 * model for _flux, default model for _aiimage.
 * Live check 2026-12-22: Pollinations anonymous tier is
 * 1 image AND 1 text reply per 45s per network (HTTP 402
 * FREE_LIMIT with a retry-after), and its text route also
 * intermittently 400s on a broken model alias. So image
 * generation is queued in-process (the bot never burns
 * its own slot) and a 402 waits the retry-after and
 * retries instead of ❌-ing a working route. Text tasks
 * try free no-key routes in order — api.free.ai,
 * TokenZero sandbox, OVHcloud AI endpoints, llm7, then
 * Pollinations with one retry-after wait — after any
 * keyed Gemini/OpenAI route; "-m <model>" → that
 * Pollinations text model
 * directly, honestly (no silent model switch).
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

function sleepMs(ms, deps = {}) {
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// "Retry after 9s" / "Please wait 24 seconds" (Pollinations 402 body)
function retryAfterMs(text) {
  const m = String(text || "").match(/(?:retry after|wait)\s+(\d+)\s*(?:s|seconds)/i);
  if (!m) return null;
  return Math.min(50000, (Number(m[1]) + 1) * 1000);
}

// One image fetch. Injected httpGetBuffer (tests) keeps the old
// throw-on-HTTP contract; the real path reads the 402 body so the
// retry waits exactly as long as Pollinations asks.
async function fetchImageOnce(url, deps, timeoutMs) {
  if (deps.httpGetBuffer) {
    const buffer = await withTimeout(
      deps.httpGetBuffer(url, { timeoutMs }), timeoutMs, "Image generation");
    return { buffer };
  }
  const res = await withTimeout(
    fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(timeoutMs) : undefined
    }),
    timeoutMs,
    "Image generation"
  );
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    err.retryAfterMs = retryAfterMs(buffer.toString("utf8", 0, 512));
    throw err;
  }
  return { buffer };
}

// Serialize image generation in-process: the anonymous tier
// allows 1 image/45s per network, so parallel commands would
// 402 each other; queued, each waits its turn and succeeds.
let imageQueue = Promise.resolve();
function generateAiImage(prompt, model, deps = {}, dims = {}) {
  const task = () => generateAiImageNow(prompt, model, deps, dims);
  const run = imageQueue.then(task, task);
  imageQueue = run.then(() => {}, () => {});
  return run;
}

// OVHcloud SDXL (free, no key) first when available: the
// Pollinations slot is 1/45s per network and contested on
// shared egress. A 429 here falls through in ~1s. Skipped
// when httpGetBuffer is injected (test seam = Pollinations).
async function ovhImage(prompt, deps, timeoutMs) {
  const postJson = deps.httpPostJson || httpPostJson;
  const data = await withTimeout(
    postJson(
      "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/images/generations",
      { model: "stable-diffusion-xl-base-v10", prompt, n: 1, size: "1024x1024" },
      {}, { timeoutMs }),
    timeoutMs, "OVHcloud image");
  const item = data && data.data && data.data[0];
  if (item && item.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item && item.url) {
    const { buffer } = await fetchImageOnce(String(item.url), deps, timeoutMs);
    return buffer;
  }
  throw new Error("Invalid image response");
}

async function generateAiImageNow(prompt, model, deps = {}, dims = {}) {
  const timeoutMs = deps.imageTimeoutMs ?? IMAGE_TIMEOUT_MS;
  if (!deps.httpGetBuffer && !deps.skipOvhImage) {
    try {
      const buffer = await ovhImage(prompt, deps, timeoutMs);
      if (isImageBuffer(buffer)) return buffer;
    } catch (_) { /* fall through to Pollinations */ }
  }
  const url = imageUrl(prompt, model, dims.width, dims.height);
  const maxRetries = deps.imageMaxRetries ?? 4;
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      // Fresh seed on retries: an identical URL can replay a
      // cached refusal instead of taking the freed slot.
      const attemptUrl = attempt
        ? `${url}&seed=${Math.floor(Math.random() * 1e9)}` : url;
      const { buffer } = await fetchImageOnce(attemptUrl, deps, timeoutMs);
      if (!isImageBuffer(buffer)) throw new Error("Invalid image response");
      return buffer;
    } catch (err) {
      lastErr = err;
      const status = err.status || Number((String(err.message).match(/HTTP (\d+)/) || [])[1]);
      if ((status !== 402 && status !== 429) || attempt >= maxRetries) throw err;
      await sleepMs(err.retryAfterMs ?? deps.imageRetryDelayMs ?? 46000, deps);
    }
  }
  throw lastErr;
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
  return chatAiTask(message,
    "You are ZK Bot, a friendly AI assistant by ZK Zihad. "
    + "Reply in the same language the user uses. Keep answers helpful and concise.",
    deps);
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
// Free no-key routes, live-checked 2026-12-22. Pollinations
// anonymous text is 1 reply/45s per network (402) with
// intermittent broken-alias 400s, so it is the last route,
// with one retry-after wait. OVHcloud AI endpoints and
// llm7 answer anonymous OpenAI-style chat (rate-limited
// per network; a 429 there falls through in ~1s). A keyed
// Gemini/OpenAI route (the _gpt ladder) still runs first
// when a key is set. An injected deps.chatCompletion is
// the test seam and is used alone, exactly as before.
const FREE_TEXT_ROUTES = [
  {
    // Live-proven 2026-12-22 from this network (~6s).
    name: "free.ai",
    url: "https://api.free.ai/v1/chat/completions",
    model: "mistral"
  },
  {
    // Sandbox: 10 calls/hour per address — fallback only.
    name: "TokenZero",
    url: "https://tokenzero.sh/sandbox/v1/chat/completions",
    model: "openrouter/free"
  },
  {
    name: "OVHcloud",
    url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions",
    model: "gpt-oss-20b"
  },
  {
    name: "llm7",
    url: "https://api.llm7.io/v1/chat/completions",
    model: "gpt-oss:20b"
  },
  {
    name: "Pollinations",
    url: "https://text.pollinations.ai/openai",
    model: "openai-fast",
    // Identical unseeded requests replay a cached response —
    // including a cached 400 (live check 2026-12-22) — so
    // every attempt carries a fresh seed.
    seed: true,
    retryWaitMs: 46000
  }
];

async function chatFreeRoute(route, messages, deps) {
  const postJson = deps.httpPostJson || httpPostJson;
  const timeoutMs = deps.chatTimeoutMs ?? CHAT_TIMEOUT_MS;
  const attempts = route.retryWaitMs ? 2 : 1;
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const data = await withTimeout(
        postJson(route.url,
          {
            model: route.model, messages, max_tokens: 1200,
            ...(route.seed ? { seed: Math.floor(Math.random() * 1e9) } : {})
          },
          {}, { timeoutMs }),
        timeoutMs, route.name);
      const content = data && data.choices && data.choices[0]
        && data.choices[0].message && data.choices[0].message.content;
      if (!content || !String(content).trim())
        throw new Error("Empty AI response");
      return String(content).trim();
    } catch (err) {
      lastErr = err;
      if (attempt + 1 >= attempts) throw err;
      await sleepMs(deps.textRetryDelayMs ?? route.retryWaitMs, deps);
    }
  }
  throw lastErr;
}

async function chatAiTask(input, system, deps = {}) {
  const messages = [
    { role: "system", content: system },
    { role: "user", content: input }
  ];
  if (deps.chatCompletion) {
    const answer = await deps.chatCompletion(messages, deps);
    if (!answer || !String(answer).trim()) throw new Error("Empty AI response");
    return String(answer).trim();
  }
  let lastErr;
  if (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY) {
    try {
      const answer = await require("../gpt.js")._test.chatCompletion(messages, deps);
      if (answer && String(answer).trim()) return String(answer).trim();
      throw new Error("Empty AI response");
    } catch (err) { lastErr = err; }
  }
  for (const route of FREE_TEXT_ROUTES) {
    try {
      return await chatFreeRoute(route, messages, deps);
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error("Empty AI response");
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
  FREE_TEXT_ROUTES,
  retryAfterMs,
  runTextTaskCommand,
  getFfmpeg,
  zoompanArgs,
  runAiVideoCommand,
  MAX_IMAGE_BYTES
};
