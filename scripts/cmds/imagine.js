"use strict";
/**
 * imagine — AI image create/edit (author: Zihad, v2.5)
 * Keys live in env only, never in this file. No key =
 * keyless Pollinations image + zkFreeAI prompt enhance.
 * Failure = ❌ reaction only, no raw error text.
 */
const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
let http = axios; // test seam
let { askFree } = require("./assets/zkFreeAI.js");

const VERSION = "2.5";
const KEYS = {
  get gemini() { return process.env.GEMINI_API_KEY || ""; },
  get openai() { return process.env.OPENAI_API_KEY || ""; },
  get cloudflare_id() { return process.env.CLOUDFLARE_ACCOUNT_ID || ""; },
  get cloudflare_token() { return process.env.CLOUDFLARE_API_TOKEN || ""; },
  get huggingface() { return process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN || ""; },
  get pollinations() { return process.env.POLLINATIONS_API_KEY || ""; },
  get openrouter() { return process.env.OPENROUTER_API_KEY || ""; },
  get groq() { return process.env.GROQ_API_KEY || ""; }
};

// Cloudflare lock: bot admin only, default locked.
let LOCK_FILE = path.join(__dirname, "cache", "imagine_cf_lock.json");
function isCfLocked() {
  try { return fs.readJsonSync(LOCK_FILE).locked !== false; } catch (e) { return true; }
}
function setCfLocked(v) {
  fs.ensureDirSync(path.dirname(LOCK_FILE));
  fs.writeJsonSync(LOCK_FILE, { locked: !!v });
}
function isBotAdmin(id) {
  const list = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.adminBot) || [];
  return list.map(String).includes(String(id));
}

const STYLES = {
  anime: "anime style, vibrant colors, highly detailed",
  real: "photorealistic, ultra detailed, 8k, cinematic lighting",
  "3d": "3D render, soft lighting, highly detailed",
  art: "digital painting, detailed, artstation",
  cartoon: "cartoon style, bold colors, clean lines",
  logo: "minimal vector logo, clean flat design, white background",
  dark: "dark moody cinematic atmosphere, dramatic lighting",
  crayon: "children's crayon drawing on white paper, simple shapes, bright colors, cute and playful"
};
const SIZES = { square: [1024, 1024], wide: [1344, 768], tall: [768, 1344], "4k": [3840, 2160], hd: [1920, 1080] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const short = e => String((e && e.response && e.response.data && (e.response.data.error?.message || e.response.data.error || e.response.data.message)) || (e && e.message) || e).slice(0, 140);

async function toEnglish(text) {
  if (!/[^\x00-\x7F]/.test(text)) return text;
  try {
    const r = await http.get("https://translate.googleapis.com/translate_a/single", {
      params: { client: "gtx", sl: "auto", tl: "en", dt: "t", q: text }, timeout: 15000
    });
    return (r.data[0] || []).map(x => x[0]).join("") || text;
  } catch (e) { return text; }
}

async function chatCall(base, key, model, system, userText, imgB64) {
  const content = imgB64
    ? [{ type: "text", text: userText }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imgB64 } }]
    : userText;
  const r = await http.post(base + "/chat/completions", {
    model, temperature: 0.7, max_tokens: 400,
    messages: [{ role: "system", content: system }, { role: "user", content }]
  }, { headers: { Authorization: "Bearer " + key }, timeout: 40000 });
  const out = r.data.choices?.[0]?.message?.content;
  if (!out) throw new Error("empty");
  return out.trim();
}

async function groqModels(vision) {
  const r = await http.get("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer " + KEYS.groq }, timeout: 15000 });
  const ids = (r.data.data || []).map(m => m.id);
  const v = ids.filter(i => /vision|scout|maverick|qwen|vl/i.test(i) && !/whisper|guard|tts/i.test(i));
  const t = ids.filter(i => /llama-3\.3|llama-3\.1|llama|gpt-oss|qwen/i.test(i) && !/whisper|guard|tts|vision/i.test(i));
  return (vision ? v : t).slice(0, 3);
}

async function orModels(vision) {
  const r = await http.get("https://openrouter.ai/api/v1/models", { timeout: 15000 });
  return (r.data.data || []).filter(m => {
    const free = m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0;
    const img = (m.architecture?.input_modalities || []).includes("image");
    const outText = (m.architecture?.output_modalities || ["text"]).join() === "text";
    return free && outText && (vision ? img : true);
  }).map(m => m.id).slice(0, 3);
}

// LLM chain: Groq -> OpenRouter -> free no-key (zkFreeAI, text only)
async function llm(system, userText, imgB64) {
  const vision = !!imgB64;
  if (KEYS.groq) {
    try {
      for (const m of await groqModels(vision)) {
        try { return await chatCall("https://api.groq.com/openai/v1", KEYS.groq, m, system, userText, imgB64); } catch (e) {}
      }
    } catch (e) {}
  }
  if (KEYS.openrouter) {
    try {
      for (const m of await orModels(vision)) {
        try { return await chatCall("https://openrouter.ai/api/v1", KEYS.openrouter, m, system, userText, imgB64); } catch (e) {}
      }
    } catch (e) {}
  }
  if (!vision) {
    try {
      const out = await askFree([
        { role: "system", content: system },
        { role: "user", content: userText }
      ]);
      if (out) return out;
    } catch (e) {}
  }
  return null;
}

async function enhance(userText, style, imgB64) {
  const system =
    "You write prompts for an AI image generator. Reply with ONE English image prompt only, max 70 words, no quotes, no explanation. " +
    "Be concrete: subject, composition, colors, lighting, art style. If a reference picture is given, describe what is in it (subjects, layout, colors) and apply the requested style/changes.";
  const ask = `Request: ${userText || "recreate this picture"}\n${style ? "Style: " + style : ""}`;
  const out = await llm(system, ask, imgB64);
  return out ? out.replace(/^["'`]+|["'`]+$/g, "").slice(0, 700) : null;
}

const PROVIDERS = [
  {
    name: "Gemini", ok: () => KEYS.gemini,
    run: async (p, w, h, src) => {
      const parts = [{ text: p }];
      if (src) parts.push({ inline_data: { mime_type: "image/jpeg", data: src } });
      const r = await http.post("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        { contents: [{ parts }] }, { headers: { "x-goog-api-key": KEYS.gemini }, timeout: 90000 });
      const ps = r.data.candidates?.[0]?.content?.parts || [];
      const d = ps.find(x => (x.inlineData || x.inline_data));
      if (!d) throw new Error("no image");
      return Buffer.from((d.inlineData || d.inline_data).data, "base64");
    }
  },
  {
    name: "OpenAI", ok: () => KEYS.openai,
    run: async (p) => {
      const r = await http.post("https://api.openai.com/v1/images/generations",
        { model: "gpt-image-1", prompt: p, size: "1024x1024" },
        { headers: { Authorization: "Bearer " + KEYS.openai }, timeout: 120000 });
      return Buffer.from(r.data.data[0].b64_json, "base64");
    }
  },
  {
    name: "Cloudflare FLUX", ok: () => !isCfLocked() && KEYS.cloudflare_id && KEYS.cloudflare_token,
    run: async (p) => {
      if (isCfLocked()) throw new Error("Cloudflare locked");
      const r = await http.post(`https://api.cloudflare.com/client/v4/accounts/${KEYS.cloudflare_id}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
        { prompt: p, steps: 8 }, { headers: { Authorization: "Bearer " + KEYS.cloudflare_token }, timeout: 90000 });
      const b = r.data.result?.image;
      if (!b) throw new Error("no image");
      return Buffer.from(b, "base64");
    }
  },
  {
    name: "HuggingFace FLUX", ok: () => KEYS.huggingface,
    run: async (p) => {
      const H = { Authorization: "Bearer " + KEYS.huggingface };
      const errs = [];
      const routes = [
        ["https://router.huggingface.co/together/v1/images/generations", { model: "black-forest-labs/FLUX.1-schnell", prompt: p, response_format: "b64_json", steps: 4 }],
        ["https://router.huggingface.co/nebius/v1/images/generations", { model: "black-forest-labs/flux-schnell", prompt: p, response_format: "b64_json" }]
      ];
      for (const [url, body] of routes) {
        try {
          const r = await http.post(url, body, { headers: H, timeout: 120000 });
          const b = r.data?.data?.[0]?.b64_json;
          if (b) return Buffer.from(b, "base64");
          throw new Error("no image");
        } catch (e) { errs.push(short(e)); }
      }
      try {
        const r = await http.post("https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell",
          { inputs: p }, { headers: H, responseType: "arraybuffer", timeout: 120000 });
        return Buffer.from(r.data);
      } catch (e) { errs.push(short(e)); }
      throw new Error(errs.join(" | "));
    }
  },
  {
    name: "OpenRouter", ok: () => KEYS.openrouter,
    run: async (p) => {
      const r = await http.post("https://openrouter.ai/api/v1/chat/completions",
        { model: "google/gemini-2.5-flash-image", modalities: ["image", "text"], messages: [{ role: "user", content: p }] },
        { headers: { Authorization: "Bearer " + KEYS.openrouter }, timeout: 120000 });
      const u = r.data.choices?.[0]?.message?.images?.[0]?.image_url?.url;
      if (!u) throw new Error("no image");
      return Buffer.from(u.split(",")[1], "base64");
    }
  },
  {
    // Keyless free (tested 2026-12-24): image.pollinations.ai
    // model "sana", 1 image / 45s per network (402 FREE_LIMIT),
    // requested 3840x2160 capped to 1024x576 by provider.
    // gen.pollinations.ai needs a key (401 keyless).
    name: "Pollinations", ok: () => true,
    run: async (p, w, h) => {
      const errs = [];
      const key = KEYS.pollinations;
      const bases = key
        ? ["https://gen.pollinations.ai/image/", "https://image.pollinations.ai/prompt/"]
        : ["https://image.pollinations.ai/prompt/"];
      const scaled = (max) => {
        const r = Math.min(1, max / Math.max(w, h));
        return [Math.max(256, Math.round(w * r / 64) * 64), Math.max(256, Math.round(h * r / 64) * 64)];
      };
      const sizes = [...new Map([[w, h], scaled(1024), scaled(768), scaled(512)].map(x => [x.join("x"), x])).values()];
      let waited = false;
      for (const base of bases) {
        for (const [sw, sh] of sizes) {
          for (const model of ["sana", "flux", "turbo"]) {
            for (let i = 0; i < 2; i++) {
              const url = base + encodeURIComponent(p.slice(0, 900)) +
                `?width=${sw}&height=${sh}&seed=${Math.floor(Math.random() * 1e6)}&nologo=true&model=${model}` +
                (key ? "&key=" + encodeURIComponent(key) : "");
              const t0 = Date.now();
              let res;
              try {
                res = await http.get(url, {
                  responseType: "arraybuffer", timeout: 90000, validateStatus: () => true,
                  headers: key ? { Authorization: "Bearer " + key } : {}
                });
              } catch (e) {
                console.log(`[ZK Imagine] provider=Pollinations model=${model} size=${sw}x${sh} status=err ms=${Date.now() - t0}`);
                errs.push(`${model}:${e.code || "err"}`); break;
              }
              const type = String(res.headers["content-type"] || "");
              const bytes = res.data ? res.data.length : 0;
              console.log(`[ZK Imagine] provider=Pollinations model=${model} size=${sw}x${sh} status=${res.status} bytes=${bytes} ms=${Date.now() - t0}`);
              if (res.status === 200 && type.startsWith("image") && bytes > 2000) return Buffer.from(res.data);
              if ((res.status === 402 || res.status === 429) && !waited) {
                let waitS = parseInt(res.headers["retry-after"] || "0", 10) || 0;
                try {
                  const j = JSON.parse(Buffer.from(res.data).toString());
                  const m = String(j.error?.message || "").match(/Retry after (\d+)s/i);
                  if (m) waitS = parseInt(m[1], 10);
                } catch (e) {}
                waited = true;
                await sleep(Math.min(Math.max(waitS, 5), 50) * 1000);
                continue;
              }
              errs.push(`${base.includes("gen.") ? "gen" : "old"}/${model}/${sw}x${sh}:${res.status}`);
              break;
            }
          }
        }
      }
      throw new Error(errs.join(" "));
    }
  }
];

async function getSourceImage(event) {
  const pool = [];
  if (event.messageReply && event.messageReply.attachments) pool.push(...event.messageReply.attachments);
  if (event.attachments) pool.push(...event.attachments);
  const a = pool.find(x => x.type === "photo" || x.type === "animated_image" || x.url);
  if (!a || !a.url) return null;
  try {
    const r = await http.get(a.url, { responseType: "arraybuffer", timeout: 30000 });
    return Buffer.from(r.data).toString("base64");
  } catch (e) { return null; }
}

async function failReact(api, message, event) {
  try {
    if (message && typeof message.reaction === "function") await message.reaction("❌", event.messageID);
    else if (api && typeof api.setMessageReaction === "function") api.setMessageReaction("❌", event.messageID, () => {}, true);
  } catch (e) {}
}

async function onStart({ api, args, event, message }) {
  const sub = (args[0] || "").toLowerCase();
  if (args.length === 1 && (sub === "lock" || sub === "unlock")) {
    if (!isBotAdmin(event.senderID)) return message.reply("❌ শুধু বট এডমিন Cloudflare লক/আনলক করতে পারবে।");
    setCfLocked(sub === "lock");
    return message.reply(sub === "lock"
      ? "🔒 Cloudflare লক করা হয়েছে। কেউ ব্যবহার করতে পারবে না।"
      : "🔓 Cloudflare খুলে দেওয়া হয়েছে। এখন সবাই ব্যবহার করতে পারবে।");
  }

  if (sub === "status") {
    const on = PROVIDERS.filter(p => p.ok()).map(p => p.name).join(", ");
    const brain = [KEYS.groq && "Groq", KEYS.openrouter && "OpenRouter"].filter(Boolean).join(" ") || "Free AI";
    return message.reply(`ছবি AI: ${on}\n${isCfLocked() ? "🔒" : "🔓"} Cloudflare: ${isCfLocked() ? "লক (কেউ ব্যবহার করতে পারবে না)" : "খোলা"}\nপ্রম্পট/ছবি বোঝা: ${brain}\nv${VERSION}`);
  }

  let style = "", size = SIZES.square, raw = false;
  const words = [];
  for (const a of args) {
    const k = a.toLowerCase().replace(/^-+/, "");
    if (a.startsWith("-") && k === "raw") raw = true;
    else if (a.startsWith("-") && STYLES[k]) style = STYLES[k];
    else if (a.startsWith("-") && SIZES[k]) size = SIZES[k];
    else words.push(a);
  }

  let prompt = words.join(" ").trim();
  if (!prompt && event.messageReply && event.messageReply.body) prompt = event.messageReply.body.trim();

  const src = await getSourceImage(event);
  if (!prompt && !src) {
    return message.reply("🎨 কী ছবি চাও লিখো।\nযেমন: imagine একটা সাদা বাঘ বরফের উপর\nকোনো ছবিতে রিপ্লাই দিয়ে: imagine -crayon\nস্টাইল: -anime -real -3d -art -cartoon -logo -dark -crayon");
  }

  let wait = null;
  try { wait = await message.reply("⏳ ছবি বানানো হচ্ছে..."); } catch (e) {}
  const done = () => { if (wait && wait.messageID && message.unsend) message.unsend(wait.messageID).catch(() => {}); };

  try {
    const english = await toEnglish(prompt);
    let finalPrompt = null;
    if (!raw) finalPrompt = await enhance(english, style, src);
    if (!finalPrompt) finalPrompt = [english || "recreate this picture", style].filter(Boolean).join(", ");

    for (const p of PROVIDERS) {
      if (!p.ok()) continue;
      try {
        const buf = await p.run(finalPrompt, size[0], size[1], src);
        if (!buf || buf.length < 2000) throw new Error("bad image");
        const dir = path.join(__dirname, "cache");
        fs.ensureDirSync(dir);
        const file = path.join(dir, `imagine_${Date.now()}.png`);
        fs.writeFileSync(file, buf);
        await message.reply({ body: `🎨 ${p.name}`, attachment: fs.createReadStream(file) });
        done();
        fs.remove(file).catch(() => {});
        return;
      } catch (e) { /* next provider; raw errors never shown */ }
    }
    done();
    await failReact(api, message, event);
  } catch (e) {
    done();
    await failReact(api, message, event);
  }
}

module.exports = {
  config: {
    name: "imagine",
    aliases: ["aiimg", "aipic", "draw", "aiimage"],
    version: VERSION,
    author: "Zihad",
    countDown: 8,
    role: 0,
    description: { en: "AI image create/edit" },
    shortDescription: { en: "AI দিয়ে ছবি বানায়/বদলায়" },
    longDescription: { en: "যা লিখবে সেই ছবি বানাবে; ছবিতে রিপ্লাই দিয়ে লিখলে সেই ছবি নতুন স্টাইলে বানাবে" },
    category: "ai",
    guide: {
      en: "{pn} <যা চাও>\nছবিতে রিপ্লাই দিয়ে: {pn} -crayon\nস্টাইল: -anime -real -3d -art -cartoon -logo -dark -crayon\nসাইজ: -wide -tall -hd -4k (free provider max ~1024, 4K request cap হয়)\n-raw = প্রম্পট উন্নত না করে সরাসরি\n{pn} status = কোন AI চালু আছে\n{pn} lock / unlock = Cloudflare লক/আনলক (শুধু এডমিন)"
    }
  },
  onStart,
  _test: {
    setHttp(h) { http = h || axios; },
    setAskFree(fn) { askFree = fn; },
    setLockFile(f) { LOCK_FILE = f; },
    isCfLocked, PROVIDERS, KEYS, STYLES, SIZES
  }
};
