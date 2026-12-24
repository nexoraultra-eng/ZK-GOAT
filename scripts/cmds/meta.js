const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");

// Free keys live in Render env, never in this file:
// GROQ_API_KEY (console.groq.com) / OPENROUTER_API_KEY (openrouter.ai).
// If empty, keyless Pollinations mode is tried (chat + imagine work free;
// reading a replied photo needs a Groq/OpenRouter key).
const KEYS = {
  get groq() { return process.env.GROQ_API_KEY || ""; },
  get openrouter() { return process.env.OPENROUTER_API_KEY || ""; }
};

let http = axios; // test seam only

const SYSTEM = "You are Meta, a friendly AI assistant inside a Messenger group (not the official Meta AI). Always reply in English, naturally and concisely. If live data is given, use it. Never invent facts or news.";
const memory = new Map();
const modelCache = {};

async function models(p) {
  if (modelCache[p]) return modelCache[p];
  const url = p === "groq" ? "https://api.groq.com/openai/v1/models" : "https://openrouter.ai/api/v1/models";
  const { data } = await http.get(url, { headers: { Authorization: `Bearer ${KEYS[p]}` }, timeout: 15000 });
  let list = data.data;
  if (p === "openrouter") list = list.filter(m => m.id.endsWith(":free"));
  return (modelCache[p] = list.filter(m => !/whisper|guard|tts|embed|orpheus|safeguard/i.test(m.id)));
}

const canSee = m => (m.architecture?.input_modalities || m.input_modalities || []).includes("image") || /vision|llama-4|qwen3\.[68]|qwen-?3\.[68]|-vl/i.test(m.id);

async function ask(messages, { image, live } = {}) {
  const errors = [];
  for (const p of ["groq", "openrouter"]) {
    if (!KEYS[p]) continue;
    try {
      let list = await models(p);
      if (image) list = list.filter(canSee);
      else {
        const score = m => (live && /compound/i.test(m.id) ? 3 : /gpt-oss-120b|llama-3\.3-70b|llama-4|qwen/i.test(m.id) ? 2 : 1);
        list = [...list].sort((a, b) => score(b) - score(a));
      }
      const url = p === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://openrouter.ai/api/v1/chat/completions";
      for (const m of list.slice(0, 4)) {
        try {
          const { data } = await http.post(url, { model: m.id, messages }, { headers: { Authorization: `Bearer ${KEYS[p]}` }, timeout: 40000 });
          const text = data.choices?.[0]?.message?.content?.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
          if (text) return text;
        } catch (e) { errors.push(`${p}: ${e.response?.status || e.message}`); }
      }
    } catch (e) { errors.push(`${p}: ${e.response?.status || e.message}`); }
  }
  if (!image) {
    // Legitimate free no-key provider (verified live 2026-12-24).
    // No "unlimited free API key" exists: Groq/OpenRouter free tiers need
    // the owner's own account key in Render env (GROQ_API_KEY /
    // OPENROUTER_API_KEY); other people's/leaked keys are never used.
    for (const model of ["openai", "openai-fast"]) {
      try {
        const { data } = await http.post("https://text.pollinations.ai/openai", { model, messages }, { timeout: 40000 });
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      } catch (e) { errors.push(`keyless ${model}: ${e.response?.status || e.message}`); }
    }
  }
  throw new Error(errors.slice(-3).join(", ") || (image ? "A Groq/OpenRouter key is needed to read pictures" : "No AI server responded"));
}

async function news(q) {
  try {
    const { data } = await http.get(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en&gl=BD&ceid=BD:en`, { timeout: 10000 });
    return [...data.matchAll(/<item><title>([\s\S]*?)<\/title>[\s\S]*?<pubDate>(.*?)<\/pubDate>/g)].slice(0, 6).map(m => `- ${m[1]} (${m[2]})`).join("\n");
  } catch { return ""; }
}

async function drawImage(prompt, api, event) {
  let en = prompt;
  try { en = await ask([{ role: "user", content: `Turn this into a short detailed English image prompt. Output only the prompt: ${prompt}` }]); } catch {}
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(en.slice(0, 600))}?width=1024&height=1024&nologo=true&seed=${Date.now() % 100000}`;
  const { data } = await http.get(url, { responseType: "arraybuffer", timeout: 90000 });
  const dir = path.join(__dirname, "cache");
  await fs.ensureDir(dir);
  const file = path.join(dir, `meta_${Date.now()}.jpg`);
  await fs.writeFile(file, data);
  api.sendMessage({ body: "🎨", attachment: fs.createReadStream(file) }, event.threadID, () => fs.unlink(file, () => {}), event.messageID);
}

async function run(api, event, input, commandName) {
  const { threadID, messageID, senderID, messageReply } = event;
  const send = t => api.sendMessage(t, threadID, (err, info) => {
    if (!err) global.GoatBot.onReply.set(info.messageID, { commandName, messageID: info.messageID });
  }, messageID);
  const photo = [...(event.attachments || []), ...(messageReply?.attachments || [])].find(a => a.type === "photo");
  const key = `${threadID}_${senderID}`;
  input = input.trim();

  if (/^(reset|clear)$/i.test(input)) { memory.delete(key); return send("🧹 Chat history cleared."); }
  if (!input && !photo) return send("🔵 Meta AI\n• meta <question>\n• meta imagine <description>\n• Reply to a picture: meta what is this?\n• meta reset");

  api.setMessageReaction("⏳", messageID, () => {}, true);
  try {
    const draw = input.match(/^(?:imagine|draw|আঁকো)\s+([\s\S]+)/i) || input.match(/^([\s\S]+?)\s*(?:এর )?(?:ছবি|পিক) (?:বানাও|আঁকো|দাও)$/);
    if (draw) await drawImage(draw[1], api, event);
    else {
      const history = memory.get(key) || [];
      const live = /আজ|এখন|সর্বশেষ|খবর|দাম|latest|today|news|score/i.test(input);
      const context = live ? await news(input) : "";
      const quoted = messageReply?.body ? `\n(Replying to: ${messageReply.body.slice(0, 1500)})` : "";
      const text = (input || "Describe this picture") + quoted + (context ? `\n\nLive headlines:\n${context}` : "");
      let content = text;
      if (photo) {
        const img = await http.get(photo.url, { responseType: "arraybuffer", timeout: 30000 });
        content = [{ type: "text", text }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${Buffer.from(img.data).toString("base64")}` } }];
      }
      const system = { role: "system", content: `${SYSTEM} Now: ${new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })} (Dhaka).` };
      const answer = await ask([system, ...history, { role: "user", content }], { image: !!photo, live });
      memory.set(key, [...history, { role: "user", content: input || "(photo)" }, { role: "assistant", content: answer }].slice(-10));
      send(answer);
    }
    api.setMessageReaction("✅", messageID, () => {}, true);
  } catch (e) {
    api.setMessageReaction("❌", messageID, () => {}, true);
    send(`❌ Failed: ${e.message}`);
  }
}

module.exports = {
  config: {
    name: "meta", aliases: ["metaai"], version: "1.0", author: "Zihad",
    countDown: 3, role: 0, category: "ai",
    shortDescription: "Meta AI style assistant", guide: { en: "{pn} <question> | {pn} imagine <text>" }
  },
  onStart: ({ api, event, args, commandName }) => run(api, event, args.join(" "), commandName),
  onReply: ({ api, event, Reply }) => run(api, event, event.body || "", Reply.commandName),
  _test: { ask, news, run, memory, KEYS, setHttp: h => { http = h; } }
};
