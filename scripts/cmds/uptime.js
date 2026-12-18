// ============================================
//  UPTIME.JS — bot runtime & system status
//  Author : ZK Zihad
//  Place  : scripts/cmds/uptime.js
//
//  Shows how long ZK Bot has been running, when it started
//  (Asia/Dhaka), CPU/RAM/platform/Node, bot stats (commands,
//  users, threads when available) and message latency —
//  all in the simple ZK box style. No external APIs.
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

// stats (optional): { commands, users, threads } counts.
function buildUptimeReport(event, now = Date.now(), stats = {}) {
  const uptimeSec = process.uptime();
  const startedAt = new Date(now - uptimeSec * 1000);
  const mem = process.memoryUsage();
  const load = os.loadavg().map((n) => n.toFixed(2)).join(" / ");

  let latency = "n/a";
  const ts = Number(event?.timestamp);
  if (Number.isFinite(ts) && ts > 0) {
    const diff = now - ts;
    if (diff >= 0 && diff <= 300000) latency = `${diff}ms`;
  }

  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0]?.model || "Unknown CPU").replace(/\s+/g, " ").trim();
  const totalMem = os.totalmem();
  const usedMem = totalMem - os.freemem();
  const usedPct = totalMem ? ((usedMem / totalMem) * 100).toFixed(1) : "0.0";

  const botLines = [
    { label: "Bot", value: global.GoatBot?.config?.nickNameBot || "ZK Bot" }
  ];
  if (stats.commands != null) botLines.push({ label: "Commands", value: String(stats.commands) });
  if (stats.users != null) botLines.push({ label: "Users", value: String(stats.users) });
  if (stats.threads != null) botLines.push({ label: "Threads", value: String(stats.threads) });

  return zkBox({
    title: "ZK Bot Uptime",
    icon: "⏱️",
    sections: [
      {
        heading: "Runtime",
        lines: [
          `Running for: ${formatDuration(uptimeSec)}`,
          { label: "Started", value: `${formatDhakaTime(startedAt)} (Asia/Dhaka)` },
          { label: "Message latency", value: latency }
        ]
      },
      {
        heading: "System",
        lines: [
          { label: "CPU", value: cpuModel },
          { label: "CPU cores", value: String(cpus.length) },
          { label: "CPU threads", value: String(cpus.length) },
          { label: "RAM", value: `${formatGB(usedMem)} / ${formatGB(totalMem)} (${usedPct}%)` },
          { label: "Memory", value: `RSS ${formatMB(mem.rss)} | Heap ${formatMB(mem.heapUsed)}` },
          { label: "Platform", value: `${os.platform()} ${os.arch()}` },
          { label: "Node", value: process.version },
          { label: "Load avg (1/5/15m)", value: load }
        ]
      },
      {
        heading: "Bot",
        lines: botLines
      }
    ]
  });
}

async function collectStats(usersData, threadsData) {
  const stats = {};
  try {
    const size = global.GoatBot?.commands?.size;
    if (typeof size === "number") stats.commands = size;
  } catch (_) {}
  try {
    if (usersData && typeof usersData.getAll === "function") {
      const all = await usersData.getAll();
      if (Array.isArray(all)) stats.users = all.length;
    }
  } catch (_) {}
  try {
    if (threadsData && typeof threadsData.getAll === "function") {
      const all = await threadsData.getAll();
      if (Array.isArray(all)) stats.threads = all.length;
    }
  } catch (_) {}
  return stats;
}

module.exports = {
  config: {
    name: "uptime",
    aliases: ["upt", "runtime"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show bot uptime, start time, system info and bot stats"
    },
    shortDescription: "Bot uptime & system status",
    longDescription:
      "Show how long ZK Bot has been running, its start time (Asia/Dhaka), CPU/RAM/platform/Node info, command/user/thread counts and message latency — in the simple ZK box style.",
    category: "info",
    guide: {
      en: "{pn} — bot uptime & system status"
    }
  },

  onStart: async function ({ event, message, api, usersData, threadsData }) {
    const stats = await collectStats(usersData, threadsData);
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
