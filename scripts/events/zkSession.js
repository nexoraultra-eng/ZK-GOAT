const { checkSessionLive, backupAppState } = require("../cmds/assets/zkFca.js");

/**
 * ZK Session Guard (event) — by ZK Zihad
 * Every 30 minutes: check Facebook cookie session, backup appState,
 * and notify bot admins if the session looks dead/checkpointed.
 * Helps avoid surprise logout/suspend by catching problems early.
 */

let guardTimer = null;
let lastAlertAt = 0;

module.exports = {
  config: {
    name: "zkSession",
    version: "1.0",
    author: "ZK Zihad",
    description: {
      en: "Session guard: periodic cookie check + appState backup + admin alert on session problem"
    },
    category: "events"
  },

  onLoad: async function ({ api }) {
    if (guardTimer) return;
    const CHECK_EVERY = 30 * 60 * 1000; // 30 minutes
    const ALERT_COOLDOWN = 6 * 60 * 60 * 1000; // max 1 alert per 6 hours

    const runCheck = async () => {
      try {
        await backupAppState(api);
        const session = await checkSessionLive(api);
        if (session.live) return;

        const now = Date.now();
        if (now - lastAlertAt < ALERT_COOLDOWN) return;
        lastAlertAt = now;

        const admins = global.GoatBot?.config?.adminBot || [];
        const text =
          "⚠️ ZK Bot Session Alert\n"
          + "Facebook cookie session e problem hote pare (logout/checkpoint risk).\n"
          + `Reason: ${session.reason}\n`
          + "Bot account browser e login kore check koro. Dorkar hole notun cookie account.txt te boshao.\n"
          + "Status dekhte: /guard";
        for (const adminID of admins) {
          try {
            await api.sendMessage(text, adminID);
          } catch (_) {}
        }
      } catch (_) {
        // guard must never crash the bot
      }
    };

    // First check after 5 minutes, then every 30 minutes
    setTimeout(() => {
      runCheck();
      guardTimer = setInterval(runCheck, CHECK_EVERY);
    }, 5 * 60 * 1000);
  },

  onStart: async function () {
    // Event handler placeholder — guard runs from onLoad timer.
    return;
  }
};
