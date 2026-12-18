// ============================================
//  UPTIME.JS — bot runtime & system status
//  Author : ZK Zihad
//  Place  : scripts/cmds/uptime.js
//
//  Shows how long ZK Bot has been running, when it started
//  (Asia/Dhaka), message latency, CPU cores, RAM and the
//  command count — a compact card in the simple ZK box
//  style (v2.9.1: trimmed to the essentials). No external APIs.
// ============================================

const os = require("os");
const { zkBox } = require("./assets/zkBox.js");
const { sendWithEffect, randomAvatarEffect, withReactionFeedback } = require("./assets/zkFca.js");

function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

function formatMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatGB(bytes) {
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatDhakaTime(date) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    }).format(date);
  } catch (_) {
    return date.toISOString();
  }
}

// stats (optional): { commands } count.
// v2.9.1: compact card — runtime, start time, latency, CPU
// cores, RAM and command count only (ZK Zihad asked for the
// simple framed card, not the full system dump).
function buildUptimeReport(event, now = Date.now(), stats = {}) {
  const uptimeSec = process.uptime();
  const startedAt = new Date(now - uptimeSec * 1000);

  let latency = "n/a";
  const ts = Number(event?.timestamp);
  if (Number.isFinite(ts) && ts > 0) {
    const diff = now - ts;
    if (diff >= 0 && diff <= 300000) latency = `${diff}ms`;
  }

  const cpus = os.cpus() || [];
  const totalMem = os.totalmem();
  const usedMem = totalMem - os.freemem();

  const lines = [
    `Running for: ${formatDuration(uptimeSec)}`,
    { label: "Started", value: `${formatDhakaTime(startedAt)} (Asia/Dhaka)` },
    { label: "Latency", value: latency },
    { label: "CPU cores", value: String(cpus.length) },
    { label: "RAM", value: `${formatGB(usedMem)} / ${formatGB(totalMem)}` }
  ];
  if (stats.commands != null) lines.push({ label: "Commands", value: String(stats.commands) });

  return zkBox({
    title: "ZK Bot Uptime",
    icon: "⏱️",
    sections: [{ lines }]
  });
}

async function collectStats() {
  const stats = {};
  try {
    const size = global.GoatBot?.commands?.size;
    if (typeof size === "number") stats.commands = size;
  } catch (_) {}
  return stats;
}

module.exports = {
  config: {
    name: "uptime",
    aliases: ["upt", "runtime"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show bot uptime, start time, latency, CPU cores, RAM and command count"
    },
    shortDescription: "Bot uptime (compact)",
    longDescription:
      "Show how long ZK Bot has been running, its start time (Asia/Dhaka), message latency, CPU cores, RAM used/total and command count — a compact card in the simple ZK box style.",
    category: "info",
    guide: {
      en: "{pn} — bot uptime & system status"
    }
  },

  onStart: async function ({ event, message, api }) {
    const stats = await collectStats();
    const report = buildUptimeReport(event, Date.now(), stats);
    // v2.8.0: the uptime card goes out with a random avatar
    // effect (plain fallback inside sendWithEffect), wrapped
    // in ⏳ → ✅/❌ reaction feedback.
    const avatar = randomAvatarEffect();
    await withReactionFeedback({ message, api, event }, async () => {
      try {
        await sendWithEffect({
          api,
          message,
          event,
          body: report,
          effect: avatar ? avatar.name : "magic"
        });
      } catch (_) {
        await message.reply(report);
      }
    });
  },

  // Exported for tests
  _test: { formatDuration, formatMB, formatGB, formatDhakaTime, buildUptimeReport, collectStats }
};
