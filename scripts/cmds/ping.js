// ============================================
//  PING.JS — check bot response speed & uptime
//  Author : ZK Zihad
// ============================================

const { simpleBox } = require("./assets/zkBox.js");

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
    version: "2.0",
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
      en: "{pn} — check bot speed and uptime"
    }
  },

  onStart: async function ({ message }) {
    const start = Date.now();
    const sent = await message.reply(simpleBox("Ping", ["🏓 Pinging..."]));
    const elapsed = Date.now() - start;

    const mood = elapsed < 500 ? "🚀 Super fast!" : elapsed < 1500 ? "✅ Valo ache" : "🐢 Ektu slow";

    await message.reply(simpleBox("Pong!", [
      { label: "Response time", value: `${elapsed}ms` },
      { label: "Uptime", value: formatUptime(process.uptime()) },
      mood
    ], "🏓"));

    if (sent?.messageID) message.unsend(sent.messageID).catch(() => {});
  }
};
