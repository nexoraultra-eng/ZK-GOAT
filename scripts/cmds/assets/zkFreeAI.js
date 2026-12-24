"use strict";
// ZK Bot free AI fallback chain — by ZK Zihad (2026-12-24)
// Legitimate free no-key endpoints only. No leaked keys.
// Honest limits (live-tested 2026-12-24): Pollinations anonymous
// 1 reply/45s per network (402/503 when limited), OVH anonymous
// rate-limited (429), LLM7 anonymous allowance (429), Kilo
// kilo-auto/free answered but slow (~54s). Unlimited free does
// not exist — chain + retry + cache so one limit != failure.
const axios = require("axios");
let http = axios;
const cache = new Map(); // key -> {text, expiresAt}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function plain(messages) {
  return messages.map(m => ({
    role: m.role === "tool" ? "user" : m.role,
    content: Array.isArray(m.content)
      ? m.content.filter(c => c.type === "text").map(c => c.text).join("\n")
      : String(m.content || "")
  })).filter(m => m.content);
}
function textOf(data) {
  const t = data?.choices?.[0]?.message?.content;
  return typeof t === "string" ? t.replace(/<think>[\s\S]*?<\/think>/g, "").trim() : "";
}
const PROVIDERS = [
  { name: "ovh", timeout: 20000, async run(messages) {
      const { data } = await http.post("https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions",
        { model: "gpt-oss-20b", messages: plain(messages) }, { timeout: this.timeout });
      return textOf(data);
  } },
  { name: "pollinations", timeout: 25000, async run(messages) {
      const prompt = plain(messages).map(m => `${m.role}: ${m.content}`).join("\n").slice(-6000);
      const { data } = await http.get("https://text.pollinations.ai/" + encodeURIComponent(prompt),
        { params: { model: "openai-fast" }, timeout: this.timeout, responseType: "text" });
      return typeof data === "string" ? data.trim() : textOf(data);
  } },
  { name: "kilo", timeout: 60000, async run(messages) {
      const { data } = await http.post("https://api.kilo.ai/api/gateway/chat/completions",
        { model: "kilo-auto/free", messages: plain(messages) }, { timeout: this.timeout });
      return textOf(data);
  } },
  { name: "llm7", timeout: 20000, async run(messages) {
      const { data } = await http.post("https://api.llm7.io/v1/chat/completions",
        { model: "gpt-oss:20b", messages: plain(messages) }, { timeout: this.timeout });
      return textOf(data);
  } }
];

async function askFree(messages, opts = {}) {
  const key = JSON.stringify(plain(messages)).slice(-2000);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.text;
  const errors = [];
  const providers = opts.providers || PROVIDERS;
  for (const p of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const text = await p.run(messages);
        if (text) {
          cache.set(key, { text, expiresAt: Date.now() + 5 * 60 * 1000 });
          if (cache.size > 100) cache.clear();
          return text;
        }
        errors.push(`${p.name}: empty`);
        break;
      } catch (e) {
        const status = e.response?.status || e.message;
        errors.push(`${p.name}: ${status}`);
        // One short backoff retry on limit, then next provider.
        if ((status === 402 || status === 429 || status === 503) && attempt === 0 && !opts.noRetry) {
          await (opts.sleep || sleep)(3000);
          continue;
        }
        break;
      }
    }
  }
  const err = new Error("free AI unavailable: " + errors.join(", "));
  err.zkFreeErrors = errors;
  throw err;
}
module.exports = { askFree, PROVIDERS, plain, _test: { setHttp: h => { http = h; }, clearCache: () => cache.clear() } };
