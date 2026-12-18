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
            "1. Use a separate alt Facebook account for the bot, not your main ID",
            "2. Do not share the cookie (account.txt) with anyone",
            "3. Run the bot from one place (one server/IP) — frequent IP changes trigger checkpoints",
            "4. Do not spam commands in groups; ZK Bot has cooldown + typing delay",
            "5. Add a profile pic, cover, and some friends to the account — new empty IDs carry higher risk",
            "6. If a checkpoint appears, log in via browser to verify, then set a fresh cookie",
            "7. Back up the session from time to time with /guard backup",
            "8. Do not use \"Log out of all sessions\" on the bot account in the Facebook app",
            "9. Keep 2FA (two-factor) on, and use the account normally from time to time (post/react) — more trust means fewer checkpoints",
            "10. Do not deploy/restart repeatedly — every login looks new to Facebook. The bot now retries slowly on its own (5m/15m/30m/60m) and pauses password login for 6 hours after a checkpoint"
          ]
        }]
      }));
    }

    if (sub === "backup") {
      const file = await backupAppState(api);
      if (!file) return message.reply(simpleBox("Session Backup", ["Could not take a backup. Is the bot logged in correctly?"], "❌"));
      return message.reply(simpleBox("Session Backup", [
        "✅ Session backup saved (server database/zk-session-backups folder).",
        "⚠️ Cookie not sent in chat — for security. Get it from the server file if needed."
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
      ? `every ${Math.round(mqttRestartMs / 3600000)}h`
      : `every ${Math.max(1, Math.round(mqttRestartMs / 60000))} min`;
    const trackerStatus = global.zkSessionStatusTracker?.getStatus?.() || {};
    const statusLines = [
      { label: "Bot ID", value: String(botID) },
      { label: "Cookie session", value: `${session.live ? "✅ Live (valid)" : session.conclusive === false ? "ℹ️ Check inconclusive (network) — cannot confirm session is dead" : "⚠️ Possible problem"} — ${session.reason}` },
      { label: "Account status", value: String(accountStatus) }
    ];
    if (trackerStatus.retryInSeconds != null) {
      statusLines.push({ label: "Next login try", value: `in ${Math.max(1, Math.round(trackerStatus.retryInSeconds / 60))} min` });
    }
    if (trackerStatus.credentialPausedUntil) {
      statusLines.push({ label: "Password login", value: `paused (checkpoint) — resumes: ${trackerStatus.credentialPausedUntil}` });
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
            "To back up: /guard backup",
            "For tips: /guard tips"
          ]
        }
      ]
    }));
  }
};
