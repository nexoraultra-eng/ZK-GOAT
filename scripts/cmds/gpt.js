const { httpPostJson, httpGetBuffer, httpGetText } = require("./assets/zkFca.js");
const fs = require("fs-extra");
const path = require("path");

/**
 * GPT — ZK Bot v2 (by ZK Zihad)
 * Works WITHOUT any API key via Pollinations (free).
 * If OPENAI_API_KEY env var is set, OpenAI is used first.
 */

const OPENAI_KEY = process.env.OPENAI_API_KEY || "";
const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const maxHistory = 4;

if (!global.temp) global.temp = {};
if (!global.temp.zkGptUsing) global.temp.zkGptUsing = {};
if (!global.temp.zkGptHistory) global.temp.zkGptHistory = {};
const using = global.temp.zkGptUsing;
const history = global.temp.zkGptHistory;

// API re-verify (2026-12-18): the zkFca fetch-path helpers carry
// no socket timeout, so every provider call is wrapped in a hard
// deadline here — a hung AI socket must never hang the command.
// Pollinations' anonymous tier (only model: openai-fast) also
// intermittently answers HTTP 400 "Invalid model or alias" and
// HTTP 402 at its 1-reply/45s free limit, then works again, so
// transient failures retry once before the next provider runs.
function withTimeout(promise, ms, label = "AI service") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} server took too long to respond (timeout ${Math.round(ms / 1000)}s)`);
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function sleepMs(ms, deps = {}) {
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientAiError(err) {
  const msg = String(err?.message || err || "");
  return /HTTP\s+(400|402|408|429|5\d\d)|Invalid model or alias|Free limit|rate limit|timed?\s*out|timeout|fetch failed|network|socket/i.test(msg);
}

async function chatCompletion(messages, deps = {}) {
  const postJson = deps.httpPostJson || httpPostJson;
  const getText = deps.httpGetText || httpGetText;
  const geminiKey = deps.geminiKey ?? GEMINI_KEY;
  const openaiKey = deps.openaiKey ?? OPENAI_KEY;
  const postTimeoutMs = deps.postTimeoutMs ?? 25000;
  const getTimeoutMs = deps.getTimeoutMs ?? 20000;

  // v2.9.9 speed: keyed providers race in parallel when both
  // keys are set (first answer wins); with one key it is a
  // single call. Timeouts tightened 40s -> 25s.
  const keyedAttempts = [];
  if (geminiKey) {
    keyedAttempts.push(async () => {
      const systemText = messages.filter((m) => m.role === "system").map((m) => m.content).join(" ");
      const contents = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
      const data = await withTimeout(postJson(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
        {
          contents,
          ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
          generationConfig: { maxOutputTokens: 700 }
        },
        {},
        { timeoutMs: postTimeoutMs }
      ), postTimeoutMs, "Gemini");
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("");
      if (!text) throw new Error("Empty AI response");
      return text;
    });
  }
  if (openaiKey) {
    keyedAttempts.push(async () => {
      const data = await withTimeout(postJson(
        "https://api.openai.com/v1/chat/completions",
        { model: "gpt-4o-mini", messages, max_tokens: 700 },
        { Authorization: `Bearer ${openaiKey}` },
        { timeoutMs: postTimeoutMs }
      ), postTimeoutMs, "OpenAI");
      const text = data?.choices?.[0]?.message?.content;
      if (!text) throw new Error("Empty AI response");
      return text;
    });
  }
  if (keyedAttempts.length) {
    const outcomes = await Promise.allSettled(keyedAttempts.map((fn) => fn()));
    const winner = outcomes.find((o) => o.status === "fulfilled");
    if (winner) return winner.value;
    // fall through to free provider
  }
  // Pollinations free tier: system role majhe majhe model alias error dey,
  // tai system prompt ta first user message e merge kore pathao.
  // Model alias flaky bole retry + fallback model use kori.
  const systemText = messages.filter((m) => m.role === "system").map((m) => m.content).join(" ");
  const chatMessages = messages.filter((m) => m.role !== "system");
  if (systemText && chatMessages.length) {
    chatMessages[0] = { ...chatMessages[0], content: `${systemText}\n\n${chatMessages[0].content}` };
  }
  let lastErr;
  for (const model of ["openai-fast", "openai"]) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const data = await withTimeout(
          postJson("https://text.pollinations.ai/openai", { model, messages: chatMessages }, {}, { timeoutMs: postTimeoutMs }),
          postTimeoutMs, "Pollinations"
        );
        const content = data?.choices?.[0]?.message?.content;
        if (content) return content;
        throw new Error("Empty AI response");
      } catch (err) {
        lastErr = err;
        if (attempt < 2 && isTransientAiError(err)) {
          await sleepMs(deps.retryDelayMs ?? 2000, deps);
          continue;
        }
        break;
      }
    }
    await sleepMs(deps.retryDelayMs ?? 1500, deps);
  }
  // ZK Bot v2.2: Pollinations POST /openai model aliases intermittently
  // return HTTP 400 "Invalid model or alias" (live-tested), and the
  // anonymous tier rate-limits to ~1 reply/45s per network. The simple
  // GET endpoint stays as the final free fallback (with one retry);
  // its only anonymous model is openai-fast (live /models check
  // 2026-12-18), so the GET fallback asks for it explicitly.
  // For busy groups set GEMINI_API_KEY (free) — it is tried first above.
  // Plain prompt = the user's own last words (pre-merge), so the
  // plain-POST/GET fallbacks never carry the system text.
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  const prompt = lastUser.slice(0, 1500);
  // API re-verify (2026-12-18): live matrix showed short plain user
  // prompts answering 200 while the system-merged prompt hit the
  // broken "classic" alias route (400) — so one plain POST with
  // only the user's words runs before the GET fallback.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const data = await withTimeout(
        postJson("https://text.pollinations.ai/openai", {
          model: "openai-fast",
          messages: [{ role: "user", content: prompt }]
        }, {}, { timeoutMs: postTimeoutMs }),
        postTimeoutMs, "Pollinations"
      );
      const content = data?.choices?.[0]?.message?.content;
      if (content) return content;
      throw new Error("Empty AI response");
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isTransientAiError(err)) {
        await sleepMs(deps.retryDelayMs ?? 2000, deps);
        continue;
      }
      break;
    }
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const text = await withTimeout(
        getText(pollinationsGetUrl(prompt), { timeoutMs: getTimeoutMs }),
        getTimeoutMs, "Pollinations"
      );
      if (text && text.trim() && !/Free limit reached/i.test(text)) return text.trim();
      throw new Error("AI rate limit, try again in a bit");
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await sleepMs(deps.retryDelayMs ?? 2500, deps);
    }
  }
  throw lastErr || new Error("AI service busy, try again in a bit");
}

function pollinationsGetUrl(prompt) {
  return `https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai-fast`;
}

async function generateImage(prompt, deps = {}) {
  const postJson = deps.httpPostJson || httpPostJson;
  const getBuffer = deps.httpGetBuffer || httpGetBuffer;
  const openaiKey = deps.openaiKey ?? OPENAI_KEY;
  if (openaiKey) {
    try {
      const data = await withTimeout(postJson(
        "https://api.openai.com/v1/images/generations",
        { model: "dall-e-3", prompt, n: 1, size: "1024x1024" },
        { Authorization: `Bearer ${openaiKey}` }
      ), deps.postTimeoutMs ?? 60000, "OpenAI image");
      return await withTimeout(getBuffer(data.data[0].url, { timeoutMs: deps.bufferTimeoutMs ?? 20000 }), deps.bufferTimeoutMs ?? 20000, "Image download");
    } catch (_) {}
  }
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true`;
  return await withTimeout(getBuffer(url, { timeoutMs: deps.bufferTimeoutMs ?? 60000 }), deps.bufferTimeoutMs ?? 60000, "Image generation");
}

module.exports = {
  config: {
    name: "gpt",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "GPT chat and AI image generation (works without API key)"
    },
    category: "box chat",
    guide: {
      en: "{pn} <content> — chat with GPT\n"
        + "{pn} draw <content> — create AI image\n"
        + "{pn} clear — clear chat history"
    }
  },

  onStart: async function ({ message, event, args }) {
    const senderID = event.senderID;
    const sub = (args[0] || "").toLowerCase();

    if (sub === "clear") {
      history[senderID] = [];
      return message.reply("🧹 GPT chat history cleared.");
    }

    if (sub === "draw") {
      const prompt = args.slice(1).join(" ").trim();
      if (!prompt) return message.reply("🎨 What should I draw?\n/gpt draw <description>");
      if (using[senderID]) return message.reply("⏳ Previous request is still running, please wait.");
      using[senderID] = true;
      const waitMsg = await message.reply("🎨 Creating your image, please wait...");
      const tmpPath = path.join(__dirname, "tmp", `gpt_img_${Date.now()}.jpg`);
      try {
        const buffer = await generateImage(prompt);
        await fs.ensureDir(path.dirname(tmpPath));
        await fs.writeFile(tmpPath, buffer);
        await message.reply({
          body: `🎨 AI Image: "${prompt}"`,
          attachment: fs.createReadStream(tmpPath)
        });
      } catch (err) {
        await message.reply(`❌ Could not create the image: ${err.message || err}`);
      } finally {
        using[senderID] = false;
        await fs.remove(tmpPath).catch(() => {});
        if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
      }
      return;
    }

    const content = args.join(" ").trim();
    if (!content) return message.reply("🤖 Type something:\n/gpt <your question>\n/gpt draw <image description>");
    if (using[senderID]) return message.reply("⏳ Previous request is still running, please wait.");

    using[senderID] = true;
    try {
      if (!Array.isArray(history[senderID])) history[senderID] = [];
      history[senderID].push({ role: "user", content });
      const messages = [
        { role: "system", content: "You are ZK Bot, a friendly AI assistant by ZK Zihad. Reply in the same language the user uses. Keep answers helpful and concise." },
        ...history[senderID].slice(-maxHistory * 2)
      ];
      const answer = await chatCompletion(messages);
      history[senderID].push({ role: "assistant", content: answer });
      if (history[senderID].length > maxHistory * 2) {
        history[senderID] = history[senderID].slice(-maxHistory * 2);
      }
      // v2.8.9: cap the reply length — very long AI answers can
      // exceed Messenger/FCA send limits and fail silently.
      const MAX_ANSWER_CHARS = 3500;
      const text = String(answer || "");
      const capped = text.length > MAX_ANSWER_CHARS
        ? `${text.slice(0, MAX_ANSWER_CHARS).replace(/\s+\S*$/, "")}\n…(answer truncated)`
        : text;
      await message.reply(`🤖 ${capped}`);
    } catch (err) {
      history[senderID].pop();
      await message.reply(
        "❌ Free AI service is busy/down right now. Try again in a bit.\n"
        + "💡 For reliable GPT, add GEMINI_API_KEY (free: aistudio.google.com) or OPENAI_API_KEY in hosting — the bot will use it automatically."
      );
    } finally {
      using[senderID] = false;
    }
  },

  _test: { chatCompletion, generateImage, pollinationsGetUrl, withTimeout, isTransientAiError }
};
