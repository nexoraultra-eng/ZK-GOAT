// ============================================
//  BOTINFO.JS — bot information card
//  Author : ZK Zihad
// ============================================

const { zkBox } = require("./assets/zkBox.js");

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts = [];
  if (d) parts.push(`${d} din`);
  if (h) parts.push(`${h} ghonta`);
  if (m) parts.push(`${m} min`);
  parts.push(`${s} sec`);
  return parts.join(", ");
}

module.exports = {
  config: {
    name: "botinfo",
    aliases: ["info", "about", "bot"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show bot information"
    },
    shortDescription: "Bot information",
    longDescription: "Show the bot name, prefix, total commands, uptime and system info.",
    category: "info",
    guide: {
      en: "{pn} — show bot information"
    }
  },

  onStart: async function ({ message, event }) {
    const config = global.GoatBot?.config || {};
    let prefix = config.prefix || "/";
    try {
      if (typeof global.utils?.getPrefix === "function") {
        prefix = global.utils.getPrefix(event.threadID) || prefix;
      }
    } catch (_) {}

    const totalCommands = global.GoatBot?.commands?.size || 0;
    const totalEvents = global.GoatBot?.eventCommands?.size || 0;
    const admins = Array.isArray(config.adminBot) ? config.adminBot.length : 0;
    const mem = process.memoryUsage();

    return message.reply(zkBox({
      title: config.nickNameBot || "ZK Bot",
      icon: "🤖",
      sections: [
        {
          lines: [
            { label: "Owner", value: "ZK Zihad" },
            { label: "Prefix", value: prefix },
            { label: "Total commands", value: String(totalCommands) },
            { label: "Event commands", value: String(totalEvents) },
            { label: "Bot admins", value: String(admins) }
          ]
        },
        {
          heading: "Status",
          lines: [
            { label: "Uptime", value: formatUptime(process.uptime()) },
            { label: "Memory", value: `${(mem.rss / 1048576).toFixed(1)} MB` },
            { label: "Node.js", value: process.version },
            { label: "Timezone", value: config.timeZone || "Asia/Dhaka" },
            { label: "Version", value: "ZK Bot v2.6 (ZK FCA)" }
          ]
        },
        {
          lines: [
            "🎵 Features: song/video download, music cover sticker, send effects, session guard",
            `💡 Shob command dekhte: ${prefix}help`
          ]
        }
      ]
    }));
  }
};
