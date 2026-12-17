"use strict";

const { checkSessionLive, backupAppState, getFcaSessionState } = require("../cmds/assets/zkFca.js");

/**
 * ZK Session Guard (event) — by ZK Zihad
 *
 * Hardened behaviour:
 *  - first check after 5 min, then every 30 min while the session is live
 *  - each check backs up the appState first (keep latest 5, atomic write)
 *  - a single failed probe does NOT alert (transient network trouble is
 *    common): the session is only declared dead after 2 consecutive
 *    failures, or immediately when the FCA layer reports a checkpoint
 *  - admin alert at most once per 6 hours per dead episode, and only on
 *    the live->dead transition (plus a 6-hourly reminder while dead)
 *  - once dead, probes back off to every 2 hours — no aggressive
 *    re-login/check loops that could escalate a checkpoint
 *  - reads (never overrides) config.facebookAccount.intervalGetNewCookie:
 *    cookie refresh stays owned by bot/login/login.js
 *  - probes are classifier-only (checkLiveCookie HTTP probe):
 *    the guard never attempts a login itself, so it adds no
 *    login churn against a flagged session (v2.4.0)
 *  - session state is published to /uptime via the v2.4.0
 *    session-status tracker (online/checkpoint/recovery)
 *  - the guard never crashes the bot and never logs cookie values
 *
 * createGuard() is exported under _zk for offline mock tests.
 */

const FIRST_CHECK_MS = 5 * 60 * 1000; // 5 minutes
const LIVE_CHECK_MS = 30 * 60 * 1000; // 30 minutes
const DEAD_CHECK_MS = 2 * 60 * 60 * 1000; // 2 hours once session-dead
const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // max 1 alert per 6 hours
const FAILURES_BEFORE_DEAD = 2;

function createGuard(deps = {}) {
  const checkLive = deps.checkSessionLive || checkSessionLive;
  const backup = deps.backupAppState || backupAppState;
  const fcaState = deps.getFcaSessionState || getFcaSessionState;
  const now = deps.now || Date.now;
  const setTimeoutFn = deps.setTimeoutFn || setTimeout;
  const clearTimeoutFn = deps.clearTimeoutFn || clearTimeout;
  const log = deps.log || (() => {});

  let timer = null;
  let stopped = false;
  let consecutiveFailures = 0;
  let dead = false;
  let lastAlertAt = 0;
  let lastCheckAt = 0;
  let lastResult = null;
  let alertsSent = 0;

  function readIntervalGetNewCookie() {
    try {
      const value = global.GoatBot?.config?.facebookAccount?.intervalGetNewCookie;
      return Number.isFinite(value) && value > 0 ? value : null; // minutes, read-only
    } catch (_) {
      return null;
    }
  }

  async function alertAdmins(api, session) {
    const admins = global.GoatBot?.config?.adminBot || [];
    const isCheckpoint = session.class === "checkpoint";
    const text =
      "⚠️ ZK Bot Session Alert\n"
      + (isCheckpoint
        ? "Bot account e Facebook checkpoint/lock ashte pare.\n"
        : "Facebook cookie session e problem hote pare (logout/checkpoint risk).\n")
      + `Reason: ${session.reason} [${session.class || "auth"}]\n`
      + "Bot account browser e login kore check koro. Dorkar hole notun cookie account.txt te boshao.\n"
      + "Bot ekhon slow probe mode e ache (2 ghonta por por check) — bar bar login try korbe na.\n"
      + "Status dekhte: /guard";
    let delivered = 0;
    for (const adminID of admins) {
      try {
        await api.sendMessage(text, adminID);
        delivered++;
      } catch (_) {
        // Session may be too dead to send — the log line below is the record.
      }
    }
    alertsSent++;
    log(`[zkSession] session-dead alert (${session.class || "auth"}) delivered to ${delivered}/${admins.length} admins`);
    return delivered;
  }

  async function runCheck(api) {
    lastCheckAt = now();
    try {
      await backup(api);
      const session = await checkLive(api);
      lastResult = session;

      // Fold in what the FCA layer itself observed (MQTT/send path).
      let effective = session;
      try {
        const shared = fcaState();
        if (!session.live && shared && shared.state === "dead" && shared.errorClass === "checkpoint") {
          effective = { ...session, class: "checkpoint", reason: "checkpoint detected by FCA layer" };
        }
      } catch (_) {}

      if (effective.live) {
        const wasDead = dead;
        consecutiveFailures = 0;
        dead = false;
        if (wasDead) log("[zkSession] session live again — back to 30-minute checks");
        try {
          // v2.4.0: publish through the session-status tracker
          // (online/checkpoint/recovery/can't login) when
          // login.js installed it; legacy value otherwise.
          if (wasDead && typeof global.zkSetSessionStatus === "function")
            global.zkSetSessionStatus("online", { sessionState: "live" });
          else if (global.statusAccountBot === "zk-session-dead")
            global.statusAccountBot = "live";
        } catch (_) {}
        return { live: true, dead: false, alerted: false, nextDelayMs: LIVE_CHECK_MS };
      }

      consecutiveFailures++;
      const checkpointNow = effective.class === "checkpoint";
      const nowDead = checkpointNow || consecutiveFailures >= FAILURES_BEFORE_DEAD;

      if (!nowDead) {
        log(`[zkSession] session probe failed (${consecutiveFailures}/${FAILURES_BEFORE_DEAD}) [${effective.class || "unknown"}] — will re-check before alerting`);
        return { live: false, dead: false, alerted: false, nextDelayMs: LIVE_CHECK_MS };
      }

      const transitioned = !dead;
      dead = true;
      try {
        if (typeof global.zkSetSessionStatus === "function")
          global.zkSetSessionStatus(effective.class === "checkpoint" ? "checkpoint" : "recovery", {
            sessionState: "zk-session-dead",
            errorClass: effective.class || "auth"
          });
        else
          global.statusAccountBot = "zk-session-dead";
      } catch (_) {}

      let alerted = false;
      const t = now();
      if (transitioned || t - lastAlertAt >= ALERT_COOLDOWN_MS) {
        if (t - lastAlertAt >= ALERT_COOLDOWN_MS || lastAlertAt === 0) {
          lastAlertAt = t;
          await alertAdmins(api, effective);
          alerted = true;
        }
      }
      log(`[zkSession] session dead [${effective.class || "auth"}] — probing every 2h, cookie auto-refresh interval (config): ${readIntervalGetNewCookie() || "off"}`);
      return { live: false, dead: true, alerted, nextDelayMs: DEAD_CHECK_MS };
    } catch (err) {
      // guard must never crash the bot
      log(`[zkSession] guard check error: ${err && err.message ? err.message : "unknown"}`);
      return { live: false, dead, alerted: false, nextDelayMs: dead ? DEAD_CHECK_MS : LIVE_CHECK_MS };
    }
  }

  function schedule(api, delayMs) {
    if (stopped) return;
    if (timer !== null) return; // single timer, always
    timer = setTimeoutFn(async () => {
      timer = null;
      if (stopped) return;
      const result = await runCheck(api);
      schedule(api, result.nextDelayMs);
    }, delayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function start(api) {
    if (timer !== null || stopped) return;
    schedule(api, FIRST_CHECK_MS);
  }

  function stop() {
    stopped = true;
    if (timer !== null) {
      try {
        clearTimeoutFn(timer);
      } catch (_) {}
      timer = null;
    }
  }

  function getState() {
    return {
      consecutiveFailures,
      dead,
      lastAlertAt,
      lastCheckAt,
      alertsSent,
      timerPending: timer !== null,
      lastResult,
      intervalGetNewCookieMinutes: readIntervalGetNewCookie()
    };
  }

  return { start, stop, runCheck, getState };
}

let guard = null;

module.exports = {
  config: {
    name: "zkSession",
    version: "1.2",
    author: "ZK Zihad",
    description: {
      en: "Session guard: periodic cookie check + appState backup + admin alert on session problem"
    },
    category: "events"
  },

  onLoad: async function ({ api }) {
    if (guard) return; // one guard per process, even on script reload
    guard = createGuard({ log: (line) => console.log(line) });
    guard.start(api);
  },

  onStart: async function () {
    // Event handler placeholder — guard runs from onLoad timer.
    return;
  },

  // Offline mock-test hooks (not used by GoatBot at runtime).
  _zk: { createGuard, FIRST_CHECK_MS, LIVE_CHECK_MS, DEAD_CHECK_MS, ALERT_COOLDOWN_MS, FAILURES_BEFORE_DEAD }
};
