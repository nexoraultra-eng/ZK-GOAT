const { checkSessionLive, backupAppState } = require("./assets/zkFca.js");

function formatUptime(ms) {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

module.exports = {
  config: {
    name: "guard",
    aliases: ["session", "antiban"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Session guard (bot admin only): check Facebook session health, backup appState, anti-suspend status"
    },
    category: "owner",
    guide: {
      en: "{pn} — session status check\n"
        + "{pn} backup — backup current appState (cookie) safely on server\n"
        + "{pn} tips — anti-suspend / anti-logout tips"
    }
  },

  onStart: async function ({ args, message, api }) {
    const sub = (args[0] || "status").toLowerCase();
    const config = global.GoatBot?.config || {};

    if (sub === "tips") {
      return message.reply(
        "🛡️ Anti-Suspend / Anti-Logout Tips (ZK Bot)\n"
        + "━━━━━━━━━━━━━━━━━━━━\n"
        + "1. Bot er jonno alada alt Facebook account use koro, main ID na\n"
        + "2. Cookie (account.txt) karo sathe share koiro na\n"
        + "3. Bot ke ek jaygay (ek server/IP) theke chalao — bar bar IP change hole checkpoint ashe\n"
        + "4. Group e spam command chalio na; ZK Bot e cooldown + typing delay ache\n"
        + "5. Account e profile pic, cover, kichu friend rakho — notun faka ID te risk beshi\n"
        + "6. Checkpoint ashle browser e login kore verify koro, tarpor notun cookie boshao\n"
        + "7. /guard backup diye majhe majhe session backup rakho\n"
        + "8. Facebook app theke bot account e \"Log out of all sessions\" dio na"
      );
    }

    if (sub === "backup") {
      const file = await backupAppState(api);
      if (!file) return message.reply("❌ Backup nite parlam na. Bot ki thikmoto login ache?");
      return message.reply(
        "✅ Session backup hoyeche (server er database/zk-session-backups folder e).\n"
        + "⚠️ Cookie chat e pathano hoy nai — nirapottar jonno. Server file theke dorkar hole nio."
      );
    }

    // status
    const session = await checkSessionLive(api);
    const botID = global.GoatBot?.botID || api?.getCurrentUserID?.() || "unknown";
    const accountStatus = global.statusAccountBot || "unknown";
    const uptime = formatUptime(process.uptime() * 1000);

    return message.reply(
      "🛡️ ZK Session Guard\n"
      + "━━━━━━━━━━━━━━━━━━━━\n"
      + `🤖 Bot ID: ${botID}\n`
      + `🍪 Cookie session: ${session.live ? "✅ Live (valid)" : "⚠️ Problem hote pare"} — ${session.reason}\n`
      + `📡 Account status: ${accountStatus}\n`
      + `⏱️ Bot uptime: ${uptime}\n`
      + `🔄 Auto cookie refresh: ${config.autoRefreshFbstate ? "ON" : "OFF"}\n`
      + `♻️ MQTT auto-restart: ${config.restartListenMqtt?.enable ? "ON (proti 1 ghonta)" : "OFF"}\n`
      + `🌙 Daily auto-restart: ${config.autoRestart?.time ? "ON" : "OFF"}\n`
      + `📥 Anti-inbox: ${config.antiInbox ? "ON (DM reply off)" : "OFF"}\n\n`
      + "Backup nite: /guard backup\n"
      + "Tips dekhte: /guard tips"
    );
  }
};
