// ============================================
//  GUARD.JS — session guard & anti-suspend status
//  Author : ZK Zihad
// ============================================

const { checkSessionLive, backupAppState } = require("./assets/zkFca.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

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
    version: "2.0",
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
      return message.reply(zkBox({
        title: "Anti-Suspend Tips",
        icon: "🛡️",
        sections: [{
          lines: [
            "1. Bot er jonno alada alt Facebook account use koro, main ID na",
            "2. Cookie (account.txt) karo sathe share koiro na",
            "3. Bot ke ek jaygay (ek server/IP) theke chalao — bar bar IP change hole checkpoint ashe",
            "4. Group e spam command chalio na; ZK Bot e cooldown + typing delay ache",
            "5. Account e profile pic, cover, kichu friend rakho — notun faka ID te risk beshi",
            "6. Checkpoint ashle browser e login kore verify koro, tarpor notun cookie boshao",
            "7. /guard backup diye majhe majhe session backup rakho",
            "8. Facebook app theke bot account e \"Log out of all sessions\" dio na",
            "9. Account e 2FA (two-factor) on rakho, ar majhe majhe account ta normal vabe use koro (post/react) — trust barle checkpoint kom ashe",
            "10. Bar bar deploy/restart koiro na — prottek login Facebook er kase notun kore chokhe pore. Bot nijei ekhon aste aste retry kore (5m/15m/30m/60m), checkpoint pele password login 6 ghonta bondho rakhe"
          ]
        }]
      }));
    }

    if (sub === "backup") {
      const file = await backupAppState(api);
      if (!file) return message.reply(simpleBox("Session Backup", ["Backup nite parlam na. Bot ki thikmoto login ache?"], "❌"));
      return message.reply(simpleBox("Session Backup", [
        "✅ Session backup hoyeche (server er database/zk-session-backups folder e).",
        "⚠️ Cookie chat e pathano hoy nai — nirapottar jonno. Server file theke dorkar hole nio."
      ], "🛡️"));
    }

    // status
    const session = await checkSessionLive(api);
    const botID = global.GoatBot?.botID || api?.getCurrentUserID?.() || "unknown";
    const accountStatus = global.statusAccountBot || "unknown";
    const uptime = formatUptime(process.uptime() * 1000);
    // v2.4.0: effective MQTT restart (6h floor) + next login
    // attempt / credential pause from the status tracker.
    const mqttRestartMs = global.GoatBot?.zkMqttRestartMs || config.restartListenMqtt?.timeRestart || 0;
    const mqttRestartText = mqttRestartMs >= 3600000
      ? `proti ${Math.round(mqttRestartMs / 3600000)} ghonta`
      : `proti ${Math.max(1, Math.round(mqttRestartMs / 60000))} minute`;
    const trackerStatus = global.zkSessionStatusTracker?.getStatus?.() || {};
    const statusLines = [
      { label: "Bot ID", value: String(botID) },
      { label: "Cookie session", value: `${session.live ? "✅ Live (valid)" : session.conclusive === false ? "ℹ️ Check inconclusive (network) — session dead bola jay na" : "⚠️ Problem hote pare"} — ${session.reason}` },
      { label: "Account status", value: String(accountStatus) }
    ];
    if (trackerStatus.retryInSeconds != null) {
      statusLines.push({ label: "Next login try", value: `${Math.max(1, Math.round(trackerStatus.retryInSeconds / 60))} minute por` });
    }
    if (trackerStatus.credentialPausedUntil) {
      statusLines.push({ label: "Password login", value: `paused (checkpoint) — abar chalu hobe: ${trackerStatus.credentialPausedUntil}` });
    }
    statusLines.push({ label: "Bot uptime", value: uptime });

    return message.reply(zkBox({
      title: "ZK Session Guard",
      icon: "🛡️",
      sections: [
        { lines: statusLines },
        {
          heading: "Protection",
          lines: [
            { label: "Auto cookie refresh", value: config.autoRefreshFbstate ? "ON" : "OFF" },
            { label: "MQTT auto-restart", value: config.restartListenMqtt?.enable ? `ON (${mqttRestartText})` : "OFF" },
            { label: "Daily auto-restart", value: config.autoRestart?.time ? "ON" : "OFF" },
            { label: "Anti-inbox", value: config.antiInbox ? "ON (DM reply off)" : "OFF" }
          ]
        },
        {
          lines: [
            "Backup nite: /guard backup",
            "Tips dekhte: /guard tips"
          ]
        }
      ]
    }));
  }
};
