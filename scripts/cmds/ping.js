// ============================================
//  PING.JS — check bot response speed & uptime
//  Author : ZK Zihad
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
// Alive-check replies ride the native text-effect wire with a
// rotating effect (love -> fire -> gift -> celebration, per thread).
const { sendEffectReply } = require("./assets/zkEffectReply.js");

// "-"/prefix alive check: exact "-" or the thread's current
// prefix alone -> one short reply
const ONCE_GUARD_MS = 30 * 1000;
const THREAD_COOLDOWN_MS = 10 * 1000;
const seenDash = new Map(); // messageID -> timestamp
const lastReplyByThread = new Map(); // threadID -> timestamp

function seenRecently(messageID, now = Date.now()) {
  if (!messageID) return false;
  const last = seenDash.get(String(messageID)) || 0;
  if (now - last < ONCE_GUARD_MS) return true;
  seenDash.set(String(messageID), now);
  if (seenDash.size > 200) {
    for (const [id, ts] of seenDash) {
      if (now - ts >= ONCE_GUARD_MS) seenDash.delete(id);
    }
  }
  return false;
}

function threadCoolingDown(threadID, now = Date.now()) {
  const key = String(threadID || "");
  const last = lastReplyByThread.get(key) || 0;
  if (now - last < THREAD_COOLDOWN_MS) return true;
  lastReplyByThread.set(key, now);
  if (lastReplyByThread.size > 200) {
    for (const [id, ts] of lastReplyByThread) {
      if (now - ts >= THREAD_COOLDOWN_MS) lastReplyByThread.delete(id);
    }
  }
  return false;
}

function currentPrefix(threadID, utilsImpl) {
  const utils = utilsImpl || global.utils;
  try {
    if (typeof utils?.getPrefix === "function") return utils.getPrefix(threadID) || "";
  } catch (_) { /* fall through to global prefix */ }
  return global.GoatBot?.config?.prefix || "_";
}

function aliveReplyText(prefix) {
  return `ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ ${prefix}ʜᴇʟᴘ`;
}

async function onChat({ api, event, message, prefix, utils }) {
  if (!event?.body) return;
  const body = String(event.body).trim();
  const threadPrefix = typeof prefix === "string" ? prefix : currentPrefix(event.threadID, utils);
  if (body !== "-" && !(threadPrefix && body === threadPrefix)) return;
  if (seenRecently(event.messageID)) return;
  if (threadCoolingDown(event.threadID)) return;
  return () => sendEffectReply({ api, event, message }, aliveReplyText(threadPrefix));
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

module.exports = {
  config: {
    name: "ping",
    aliases: ["speed"],
    version: "2.2",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Check bot response speed and uptime"
    },
    shortDescription: "Check bot speed",
    longDescription: "Measure how fast the bot replies and show how long it has been running.",
    category: "info",
    guide: {
      en: "{pn} — check bot speed and uptime\nSend \"-\" or the current prefix alone — quick alive check"
    }
  },

  onStart: async function ({ message }) {
    const start = Date.now();
    const sent = await message.reply(simpleBox("Ping", ["🏓 Pinging..."]));
    const elapsed = Date.now() - start;

    const mood = elapsed < 500 ? "🚀 Super fast!" : elapsed < 1500 ? "✅ Good" : "🐢 A bit slow";

    await message.reply(simpleBox("Pong!", [
      { label: "Response time", value: `${elapsed}ms` },
      { label: "Uptime", value: formatUptime(process.uptime()) },
      mood
    ], "🏓"));

    if (sent?.messageID) message.unsend(sent.messageID).catch(() => {});
  },

  onChat,

  _test: { onChat, aliveReplyText, currentPrefix, seenRecently, threadCoolingDown, seenDash, lastReplyByThread, ONCE_GUARD_MS, THREAD_COOLDOWN_MS }
};
