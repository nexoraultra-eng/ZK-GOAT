"use strict";

/**
 * ZK Bot — session-dead re-login recovery (by ZK Zihad, v2.3.1)
 *
 * Live failure this fixes (Render, v2.3.0): FCA login succeeded and the
 * bot declared itself started, but Facebook then refused the session
 * for messaging (getSeqId error 1357004 "Not logged in"). The listener
 * was dead, no messages ever arrived, and nothing recovered — the old
 * error path surfaced a raw GraphQL errors array that login.js did not
 * recognise, and config autoReconnect=false disabled the FCA retry.
 *
 * This controller owns the recovery policy for bot/login/login.js:
 *   - on a session-dead signal (auth/checkpoint from the FCA layer or
 *     from the post-login verification probe), schedule ONE re-login
 *     (startBot() re-runs the full login flow with the current,
 *     refreshed fbstate from account.txt)
 *   - escalating backoff between attempts: 1m -> 3m -> 10m -> 30m cap
 *     — never a hot loop against a checkpointed account
 *   - a healthy listen (FCA "zk_listen_healthy" on MQTT connect)
 *     resets the backoff and closes the episode
 *   - at most one pending timer; duplicate dead signals while a
 *     re-login is already scheduled are ignored
 *   - every step is logged (error class + delay only — never cookie,
 *     appState or token values)
 *
 * Timers are injectable so the policy is unit-testable with mocks.
 */

const DEFAULT_DELAYS_MS = Object.freeze([1, 3, 10, 30].map(m => m * 60 * 1000));

function createSessionRecovery(options = {}) {
	const relogin = typeof options.relogin === "function" ? options.relogin : null;
	const log = typeof options.log === "function" ? options.log : () => {};
	const delaysMs = Array.isArray(options.delaysMs) && options.delaysMs.length
		? options.delaysMs
		: DEFAULT_DELAYS_MS;
	const setTimeoutFn = options.setTimeoutFn || setTimeout;
	const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;

	let attempt = 0; // consecutive session-dead episodes since last healthy listen
	let timer = null; // the single pending re-login timer (or null)
	let episode = false; // currently in a session-dead episode
	let stopped = false;
	let lastErrorClass = null;
	let lastDelayMs = null;

	function cancelTimer() {
		if (timer !== null) {
			try {
				clearTimeoutFn(timer);
			} catch (_) {}
			timer = null;
		}
	}

	/**
	 * The session is not accepted by Facebook. Schedule a re-login with
	 * escalating backoff. Returns { scheduled, delayMs, attempt }.
	 */
	function reportSessionDead(errorClass) {
		if (stopped) return { scheduled: false, reason: "stopped", delayMs: null, attempt };
		if (timer !== null) {
			log(`[ZK Recovery] Session-dead signal (${errorClass || lastErrorClass || "auth"}) ignored — re-login already scheduled in ${Math.round(lastDelayMs / 1000)}s`);
			return { scheduled: false, reason: "timer-pending", delayMs: lastDelayMs, attempt };
		}
		if (!relogin) return { scheduled: false, reason: "no-relogin", delayMs: null, attempt };

		lastErrorClass = errorClass || lastErrorClass || "auth";
		episode = true;
		const delayMs = delaysMs[Math.min(attempt, delaysMs.length - 1)];
		attempt += 1;
		lastDelayMs = delayMs;

		log(`[ZK Recovery] Session not accepted by Facebook [${lastErrorClass}] — re-login attempt ${attempt} in ${Math.round(delayMs / 1000)}s (backoff 1m/3m/10m/30m)`);
		if (lastErrorClass === "auth" || lastErrorClass === "checkpoint")
			log("[ZK Recovery] If this persists: open the Facebook app on the bot account, approve the login alert ('This was me') / clear any checkpoint for this host IP, then redeploy/restart.");

		timer = setTimeoutFn(async () => {
			timer = null;
			if (stopped) return;
			log(`[ZK Recovery] Re-running Facebook login with the current fbstate (attempt ${attempt})...`);
			try {
				await relogin();
			} catch (err) {
				log(`[ZK Recovery] Re-login attempt ${attempt} failed to start: ${(err && err.message) || "unknown error"} — scheduling next attempt`);
				reportSessionDead(lastErrorClass);
			}
		}, delayMs);
		if (timer && typeof timer.unref === "function") timer.unref();

		return { scheduled: true, delayMs, attempt };
	}

	/** A healthy listen (MQTT connected): close the episode, reset backoff. */
	function reportHealthy() {
		const wasEpisode = episode || attempt > 0 || timer !== null;
		cancelTimer();
		attempt = 0;
		episode = false;
		lastDelayMs = null;
		lastErrorClass = null;
		if (wasEpisode)
			log("[ZK Recovery] Listen is healthy again — session recovered, backoff reset");
		return { recovered: wasEpisode };
	}

	function stop() {
		stopped = true;
		cancelTimer();
	}

	function getState() {
		return {
			attempt,
			episode,
			stopped,
			timerPending: timer !== null,
			lastErrorClass,
			lastDelayMs,
			delaysMs: [...delaysMs]
		};
	}

	return { reportSessionDead, reportHealthy, stop, getState };
}

module.exports = { createSessionRecovery, RECOVERY_DELAYS_MS: DEFAULT_DELAYS_MS };
