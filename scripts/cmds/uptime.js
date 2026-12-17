// ============================================
//  UPTIME.JS — bot runtime & system status
//  Author : ZK Zihad
//  Place  : scripts/cmds/uptime.js
//
//  Shows how long ZK Bot has been running, when it started
//  (Asia/Dhaka), Node version, memory, CPU/load, and the
//  message round-trip latency. No external APIs.
// ============================================

const os = require("os");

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

function buildUptimeReport(event, now = Date.now()) {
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

  return (
    "⏱️ ZK Bot Uptime\n" +
    "━━━━━━━━━━━━━━━━━━━━\n" +
    `🟢 Running for: ${formatDuration(uptimeSec)}\n` +
    `🕐 Started: ${formatDhakaTime(startedAt)} (Asia/Dhaka)\n` +
    `⚡ Message latency: ${latency}\n` +
    "━━━━━━━━━━━━━━━━━━━━\n" +
    `🟩 Node: ${process.version}\n` +
    `🧠 Memory: RSS ${formatMB(mem.rss)} | Heap ${formatMB(mem.heapUsed)} / ${formatMB(mem.heapTotal)}\n` +
    `💻 System: ${os.platform()} ${os.arch()} | CPU cores: ${os.cpus().length}\n` +
    `📊 Load avg (1/5/15m): ${load}`
  );
}

module.exports = {
  config: {
    name: "uptime",
    aliases: ["upt", "runtime"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show bot uptime, start time, memory, CPU and message latency"
    },
    shortDescription: "Bot uptime & system status",
    longDescription:
      "Show how long ZK Bot has been running, its start time (Asia/Dhaka), Node version, memory usage, CPU/load and message latency.",
    category: "info",
    guide: {
      en: "{pn} — bot uptime & system status"
    }
  },

  onStart: async function ({ event, message }) {
    return message.reply(buildUptimeReport(event));
  },

  // Exported for tests
  _test: { formatDuration, formatMB, formatDhakaTime, buildUptimeReport }
};
