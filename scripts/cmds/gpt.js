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

async function chatCompletion(messages) {
  // 1) Google Gemini (free key from aistudio.google.com) — most reliable free option
  if (GEMINI_KEY) {
    try {
      const systemText = messages.filter((m) => m.role === "system").map((m) => m.content).join(" ");
      const contents = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
      const data = await httpPostJson(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`,
        {
          contents,
          ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
          generationConfig: { maxOutputTokens: 700 }
        }
      );
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("");
      if (text) return text;
    } catch (_) {
      // fall through to next provider
    }
  }

  // 2) OpenAI (if key set)
  if (OPENAI_KEY) {
    try {
      const data = await httpPostJson(
        "https://api.openai.com/v1/chat/completions",
        { model: "gpt-4o-mini", messages, max_tokens: 700 },
        { Authorization: `Bearer ${OPENAI_KEY}` }
      );
      return data.choices[0].message.content;
    } catch (_) {
      // fall through to free provider
    }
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
    try {
      const data = await httpPostJson("https://text.pollinations.ai/openai", { model, messages: chatMessages });
      const content = data?.choices?.[0]?.message?.content;
      if (content) return content;
      throw new Error("Empty AI response");
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  // ZK Bot v2.2: Pollinations POST /openai model aliases intermittently
  // return HTTP 400 "Invalid model or alias" (live-tested), and the
  // anonymous tier rate-limits to ~1 reply/45s per network. The simple
  // GET endpoint with an explicit model stayed most reliable, so use it
  // as the final free fallback (with one retry). For busy groups set
  // GEMINI_API_KEY (free) — it is tried first above.
  const lastUser = [...chatMessages].reverse().find((m) => m.role === "user")?.content || "";
  const prompt = lastUser.slice(0, 1500);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const text = await httpGetText(`https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai`);
      if (text && text.trim() && !/Free limit reached/i.test(text)) return text.trim();
      throw new Error("AI rate limit, ektu pore try koro");
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 5000));
    }
  }
  throw lastErr || new Error("AI service busy, ektu pore try koro");
}

async function generateImage(prompt) {
  if (OPENAI_KEY) {
    try {
      const data = await httpPostJson(
        "https://api.openai.com/v1/images/generations",
        { model: "dall-e-3", prompt, n: 1, size: "1024x1024" },
        { Authorization: `Bearer ${OPENAI_KEY}` }
      );
      return await httpGetBuffer(data.data[0].url);
    } catch (_) {}
  }
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true`;
  return await httpGetBuffer(url);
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
      return message.reply("🧹 GPT chat history clear kora hoyeche.");
    }

    if (sub === "draw") {
      const prompt = args.slice(1).join(" ").trim();
      if (!prompt) return message.reply("🎨 Ki draw korbo bolo:\n/gpt draw <description>");
      if (using[senderID]) return message.reply("⏳ Agertar kaj cholche, ektu wait koro.");
      using[senderID] = true;
      const waitMsg = await message.reply("🎨 Image banacchi, ektu wait koro...");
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
        await message.reply(`❌ Image banate parlam na: ${err.message || err}`);
      } finally {
        using[senderID] = false;
        await fs.remove(tmpPath).catch(() => {});
        if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
      }
      return;
    }

    const content = args.join(" ").trim();
    if (!content) return message.reply("🤖 Kichu likho:\n/gpt <tomar question>\n/gpt draw <image description>");
    if (using[senderID]) return message.reply("⏳ Agertar answer ashtese, ektu wait koro.");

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
        ? `${text.slice(0, MAX_ANSWER_CHARS).replace(/\s+\S*$/, "")}\n…(answer lomba bole ekhane kata hoyeche)`
        : text;
      await message.reply(`🤖 ${capped}`);
    } catch (err) {
      history[senderID].pop();
      await message.reply(
        "❌ Free AI service ekhon busy/down ache. Ektu pore abar try koro.\n"
        + "💡 Reliable GPT chaile hosting e GEMINI_API_KEY (free: aistudio.google.com) ba OPENAI_API_KEY boshao — bot auto use korbe."
      );
    } finally {
      using[senderID] = false;
    }
  }
};
