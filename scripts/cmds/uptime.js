// ============================================
//  UPTIME.JS — bot runtime & system status
//  Author : ZK Zihad
//  Place  : scripts/cmds/uptime.js
//
//  Shows how long ZK Bot has been running (full
//  d/h/m/s breakdown), system info (CPU model + cores,
//  RAM used/total with %, platform, Node version) and
//  bot totals (commands, users, threads) — in the ZK
//  tree-box style. No external APIs.
// ============================================

const os = require("os");
const { zkBox } = require("./assets/zkBox.js");
const { sendWithEffect, randomAvatarEffect, withReactionFeedback } = require("./assets/zkFca.js");

function durationParts(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  return {
    d: Math.floor(sec / 86400),
    h: Math.floor((sec % 86400) / 3600),
    m: Math.floor((sec % 3600) / 60),
    s: sec % 60
  };
}

// Always the full breakdown, e.g. "0d 0h 10m 13s".
function formatDuration(totalSeconds) {
  const { d, h, m, s } = durationParts(totalSeconds);
  return `${d}d ${h}h ${m}m ${s}s`;
}

function formatGB(bytes) {
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// stats (optional, injectable for tests):
//   { commands, users, threads, uptimeSec, cpuModel,
//     cpuCores, totalMem, usedMem, freeMem, platform,
//     arch, nodeVersion, botName }
// Anything missing falls back to live process/os/global
// values; counts fall back to 0 and never crash the reply.
function buildUptimeReport(event, now = Date.now(), stats = {}) {
  const uptimeSec = stats.uptimeSec != null ? stats.uptimeSec : process.uptime();
  const { d, h, m, s } = durationParts(uptimeSec);

  const cpus = os.cpus() || [];
  const cpuModel = String(stats.cpuModel ?? cpus[0]?.model ?? "")
    .replace(/\s+/g, " ")
    .trim() || "Unknown";
  const cpuCores = stats.cpuCores != null ? toCount(stats.cpuCores) : cpus.length;

  const totalMem = stats.totalMem != null ? Number(stats.totalMem) || 0 : os.totalmem();
  const usedMem =
    stats.usedMem != null
      ? Number(stats.usedMem) || 0
      : totalMem - (stats.freeMem != null ? Number(stats.freeMem) || 0 : os.freemem());
  const ramPct = totalMem > 0 ? ((usedMem / totalMem) * 100).toFixed(1) : "0.0";

  const platform = stats.platform ?? os.platform();
  const arch = stats.arch ?? os.arch();
  const nodeVersion = stats.nodeVersion ?? process.version;

  let commands = stats.commands;
  if (commands == null) {
    try {
      commands = global.GoatBot?.commands?.size;
    } catch (_) {}
  }
  let botName = stats.botName;
  if (!botName) {
    try {
      botName = global.GoatBot?.config?.nickNameBot;
    } catch (_) {}
  }

  return zkBox({
    title: "⏱️ UPTIME",
    sections: [
      {
        lines: [
          formatDuration(uptimeSec),
          `Days: ${d} | Hours: ${h}`,
          `Minutes: ${m} | Seconds: ${s}`
        ]
      },
      {
        heading: "💻 SYSTEM",
        lines: [
          `CPU: ${cpuModel} (${cpuCores} cores)`,
          `RAM: ${formatGB(usedMem)} / ${formatGB(totalMem)} (${ramPct}%)`,
          `Platform: ${platform} ${arch}`,
          `Node: ${nodeVersion}`
        ]
      },
      {
        lines: [
          `🤖 Bot: ${botName || "ZK Bot💀"}`,
          `🧩 Commands: ${toCount(commands)}`,
          `👥 Users: ${toCount(stats.users)}`,
          `💬 Threads: ${toCount(stats.threads)}`
        ]
      }
    ]
  });
}

// Count records via the data controller's getAll() (the
// pattern used by backupdata/rank/dashboard), falling back
// to the global.db backing arrays getAll() clones from.
// Any failure yields 0 — the uptime reply must never crash.
async function countRecords(data, dbKey) {
  try {
    if (data && typeof data.getAll === "function") {
      const all = await data.getAll();
      if (Array.isArray(all)) return all.length;
      if (all && typeof all === "object") return Object.keys(all).length;
    }
  } catch (_) {}
  try {
    const arr = global.db?.[dbKey];
    if (Array.isArray(arr)) return arr.length;
  } catch (_) {}
  return 0;
}

async function collectStats(usersData, threadsData) {
  // Accept either positional (usersData, threadsData) or a
  // single context object { usersData, threadsData }.
  if (
    usersData &&
    typeof usersData === "object" &&
    typeof usersData.getAll !== "function" &&
    ("usersData" in usersData || "threadsData" in usersData)
  ) {
    threadsData = usersData.threadsData;
    usersData = usersData.usersData;
  }

  const stats = { commands: 0, users: 0, threads: 0 };
  try {
    const size = global.GoatBot?.commands?.size;
    if (typeof size === "number") stats.commands = size;
  } catch (_) {}
  stats.users = await countRecords(usersData, "allUserData");
  stats.threads = await countRecords(threadsData, "allThreadData");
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
      en: "Show bot uptime breakdown, system info and bot totals"
    },
    shortDescription: "Bot uptime & system status",
    longDescription:
      "Show how long ZK Bot has been running (days/hours/minutes/seconds), CPU, RAM, platform, Node version, and total commands, users and threads — in the ZK tree-box style.",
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
  _test: { formatDuration, durationParts, formatGB, buildUptimeReport, collectStats, countRecords }
};
