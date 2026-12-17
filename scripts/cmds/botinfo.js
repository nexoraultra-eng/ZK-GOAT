// ============================================
//  BOTINFO.JS — bot information card
//  Author : ZK Zihad
// ============================================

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
    version: "1.0",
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

  onStart: async function ({ message, event, threadsData }) {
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

    return message.reply(
      "╔══════════════════════╗\n" +
        `   🤖  ${config.nickNameBot || "ZK Bot"}\n` +
        "╚══════════════════════╝\n\n" +
        `👤 Owner: ZK Zihad\n` +
        `🔹 Prefix: ${prefix}\n` +
        `📋 Total commands: ${totalCommands}\n` +
        `🎭 Event commands: ${totalEvents}\n` +
        `🛡️ Bot admins: ${admins}\n` +
        `⏱️ Uptime: ${formatUptime(process.uptime())}\n` +
        `💾 Memory: ${(mem.rss / 1048576).toFixed(1)} MB\n` +
        `🟢 Node.js: ${process.version}\n` +
        `🌐 Timezone: ${config.timeZone || "Asia/Dhaka"}\n` +
        `✨ Version: ZK Bot v2 (ZK FCA)\n` +
        `🎵 Features: song/video download, music cover sticker, send effects, session guard\n\n` +
        `💡 Shob command dekhte: ${prefix}help`
    );
  }
};
