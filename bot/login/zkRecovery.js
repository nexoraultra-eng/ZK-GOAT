"use strict";

/**
 * ZK Bot — session-dead re-login recovery (by ZK Zihad).
 *
 * v2.3.1 origin: FCA login succeeded and the bot declared itself
 * started, but Facebook refused the session for messaging
 * (getSeqId 1357004 "Not logged in") and nothing recovered.
 *
 * v2.4.0 anti-suspension policy (live 2026-12-18: Facebook
 * killed the session mid-run with login_blocked after several
 * deploys/logins in one evening — login churn itself is a flag
 * trigger, so recovery is now deliberately gentle):
 *
 *   - auth refusals back off 5m -> 15m -> 30m -> 60m (cap).
 *   - v2.8.2: a checkpoint refusal is NOT retried on that
 *     ladder at all. Live 2026-12-18: the same Render IP logged
 *     in fine at 06:54, and the checkpoint returned only after
 *     a morning of repeated test logins — churn, not the IP
 *     alone, trips it. A checkpoint now enters quiet mode: no
 *     login attempt for ZK_CHECKPOINT_QUIET_HOURS (default 24h since v2.9.90,
 *     see zkCheckpointQuiet.js). Retrying a checkpointed
 *     account every hour only deepens the block.
 *   - network-class failures keep the faster 1m -> 3m -> 10m
 *     ladder — a transport hiccup is not an account problem.
 *   - at most ONE re-login attempt per rolling 2 hours across
 *     all classes (v2.9.90 login budget, tightened from the
 *     v2.9.28 cap of 2/hour after the 2026-12-20 checkpoint
 *     that followed 17 deploys in a day — every full login
 *     from a datacenter IP is scored, so the budget is
 *     deliberately tiny); a schedule that would break the
 *     budget is deferred until the blocking attempt leaves
 *     the window. The budget is seeded from the persisted
 *     login history (account.session.json) so a restart loop
 *     cannot reset it. A fresh cookie bypasses the budget at
 *     the boot gate (zkLoginBudget) — recovery re-logins
 *     always reuse the current cookie, so they never do.
 *   - a healthy listen (FCA "zk_listen_healthy") resets the
 *     backoff counters and closes the episode. Attempt
 *     timestamps are kept for the hourly cap — recovery does
 *     not earn a fresh burst allowance.
 *   - at most one pending timer; duplicate dead signals while a
 *     re-login is already scheduled are ignored.
 *   - getState() exposes nextRetryAt so /uptime can show
 *     monitors when the next attempt happens.
 *   - every step is logged (error class + delay only — never
 *     cookie, appState or token values).
 *
 * Timers and the clock are injectable so the policy is
 * unit-testable with mocks.
 */

const AUTH_DELAYS_MS = Object.freeze([30, 120, 360, 720].map(m => m * 60 * 1000)); // v3.4.7
const NETWORK_DELAYS_MS = Object.freeze([5, 15, 60].map(m => m * 60 * 1000)); // v3.4.7
// v2.8.2: checkpoint = quiet mode, not a retry ladder.
const { quietMsFromEnv } = require("./zkCheckpointQuiet.js");
const CHECKPOINT_QUIET_MS = quietMsFromEnv();
// v3.0.0 login budget: at most 1 full login per rolling 6h
// (was 2h in v2.9.90; tightened after the 2026-12-21 10:34 +06
// checkpoint). The remote session mirror keeps the history
// alive across deploys so the window holds there too.
const LOGIN_BUDGET_MAX = 1;
const LOGIN_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000; // v3.4.7
const MAX_ATTEMPTS_PER_HOUR = LOGIN_BUDGET_MAX; // legacy export name
const ATTEMPT_WINDOW_MS = LOGIN_BUDGET_WINDOW_MS;
// v2.8.9: plain re-listen (stop_listen transport failures) also
// backs off gently. Live 2026-12-18: the FCA ZK test churned
// listener generations 1-40+ at a fixed 30s cadence — every
// re-listen is a fresh getSeqID + MQTT connect against Facebook,
// so a flagged account gets hammered. v2.9.90 ladder: exponential
// 5s -> 10s -> 20s -> 40s -> 60s (cap) with jitter, reset on a
// healthy listen; a reconnect STORM (>= 3 stops inside 60s, the
// ws-close "Bye" loop shape) spaces the next attempt at least
// 60s out no matter where the ladder sits. After
// MAX_RELISTEN_ATTEMPTS consecutive stops without a healthy
// listen, escalate to the re-login recovery above instead of
// re-listening forever.
// v3.0.0: gentler ladder 10s -> 20s -> 40s -> 80s -> 120s
// (cap); a storm is now >= 2 stops inside 120s and spaces the
// next attempt at least 120s out.
const RELISTEN_DELAYS_MS = Object.freeze([30 * 1000, 60 * 1000, 120 * 1000, 300 * 1000, 600 * 1000]); // v3.4.7
const RELISTEN_STORM_WINDOW_MS = 300 * 1000;
const RELISTEN_STORM_MIN_DELAY_MS = 600 * 1000;
const RELISTEN_STORM_THRESHOLD = 2;
const MAX_RELISTEN_ATTEMPTS = 5;

/**
 * Delay before re-listen attempt N (0-based consecutive stops).
 * v2.9.28: ±20% jitter so reconnect cadence is never
 * metronomic (a fixed 30.000s reconnect rhythm is itself an
 * automation signal). `randomFn` injectable for tests; pass
 * () => 0.5 for the exact ladder value.
 */
function nextRelistenDelayMs(consecutiveStops, randomFn, nowMs, recentStopTimestamps) {
	const n = Number.isFinite(consecutiveStops) && consecutiveStops > 0 ? Math.floor(consecutiveStops) : 0;
	const base = RELISTEN_DELAYS_MS[Math.min(n, RELISTEN_DELAYS_MS.length - 1)];
	const rand = typeof randomFn === "function" ? randomFn : Math.random;
	const factor = 0.8 + rand() * 0.4; // 0.8 .. 1.2
	let delay = Math.round(base * factor);
	// v2.9.90 storm spacing: >= 3 stops inside the last 60s is a
	// reconnect storm (ws-close "Bye" loop) — the next attempt
	// waits at least 60s regardless of the ladder position.
	const t = Number.isFinite(nowMs) ? nowMs : Date.now();
	const recent = (Array.isArray(recentStopTimestamps) ? recentStopTimestamps : [])
		.filter(ts => Number.isFinite(ts) && t - ts < RELISTEN_STORM_WINDOW_MS);
	if (recent.length >= RELISTEN_STORM_THRESHOLD)
		delay = Math.max(delay, RELISTEN_STORM_MIN_DELAY_MS);
	return delay;
}

/** True when consecutive re-listens should escalate to re-login recovery. */
function shouldEscalateRelisten(consecutiveStops) {
	return Number.isFinite(consecutiveStops) && consecutiveStops > MAX_RELISTEN_ATTEMPTS;
}

function isNetworkClass(errorClass) {
	return errorClass === "network";
}

function createSessionRecovery(options = {}) {
	const relogin = typeof options.relogin === "function" ? options.relogin : null;
	const log = typeof options.log === "function" ? options.log : () => {};
	const authDelaysMs = Array.isArray(options.delaysMs) && options.delaysMs.length
		? options.delaysMs
		: AUTH_DELAYS_MS;
	const networkDelaysMs = Array.isArray(options.networkDelaysMs) && options.networkDelaysMs.length
		? options.networkDelaysMs
		: NETWORK_DELAYS_MS;
	const checkpointQuietMs = Number.isFinite(options.checkpointQuietMs) && options.checkpointQuietMs > 0
		? options.checkpointQuietMs
		: CHECKPOINT_QUIET_MS;
	const maxAttemptsPerHour = Number.isFinite(options.maxAttemptsPerHour) && options.maxAttemptsPerHour > 0
		? Math.floor(options.maxAttemptsPerHour)
		: MAX_ATTEMPTS_PER_HOUR;
	const attemptWindowMs = Number.isFinite(options.attemptWindowMs) && options.attemptWindowMs > 0
		? options.attemptWindowMs
		: ATTEMPT_WINDOW_MS;
	const setTimeoutFn = options.setTimeoutFn || setTimeout;
	const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
	const now = typeof options.now === "function" ? options.now : Date.now;

	let authAttempt = 0; // consecutive auth/checkpoint refusals since last healthy listen
	let networkAttempt = 0; // consecutive network failures since last healthy listen
	let totalAttempts = 0; // attempts scheduled in the current episode (legacy `attempt`)
	let timer = null; // the single pending re-login timer (or null)
	let episode = false; // currently in a session-dead episode
	let stopped = false;
	let lastErrorClass = null;
	let lastDelayMs = null;
	let nextRetryAtMs = null;
	// v2.9.28: seed the rolling-hour cap from the persisted
	// login history so process restarts cannot reset the
	// login budget (restart-loop churn is exactly what the
	// cap exists to stop).
	const attemptTimestamps = (Array.isArray(options.initialAttemptTimestamps) ? options.initialAttemptTimestamps : [])
		.map(Number)
		.filter(t => Number.isFinite(t) && t > 0)
		.sort((a, b) => a - b);
	pruneAttemptWindow(now());

	function cancelTimer() {
		if (timer !== null) {
			try {
				clearTimeoutFn(timer);
			} catch (_) {}
			timer = null;
		}
		nextRetryAtMs = null;
	}

	function pruneAttemptWindow(t) {
		while (attemptTimestamps.length && t - attemptTimestamps[0] >= attemptWindowMs)
			attemptTimestamps.shift();
	}

	/**
	 * Extra wait needed so executing at (now + delayMs) keeps the
	 * rolling-hour attempt count within the cap.
	 */
	function capWaitMs(t, delayMs) {
		pruneAttemptWindow(t);
		if (attemptTimestamps.length < maxAttemptsPerHour)
			return 0;
		const oldest = attemptTimestamps[0];
		const allowedAt = oldest + attemptWindowMs;
		const executeAt = t + delayMs;
		return executeAt >= allowedAt ? 0 : allowedAt - executeAt;
	}

	/**
	 * The session is not accepted by Facebook. Schedule a re-login
	 * with class-appropriate backoff. Returns
	 * { scheduled, delayMs, attempt, nextRetryAt }.
	 */
	function reportSessionDead(errorClass) {
		if (stopped) return { scheduled: false, reason: "stopped", delayMs: null, attempt: totalAttempts, nextRetryAt: null };
		if (timer !== null) {
			log(`[ZK Recovery] Session-dead signal (${errorClass || lastErrorClass || "auth"}) ignored — re-login already scheduled in ${Math.round(lastDelayMs / 1000)}s`);
			return { scheduled: false, reason: "timer-pending", delayMs: lastDelayMs, attempt: totalAttempts, nextRetryAt: nextRetryAtMs };
		}
		if (!relogin) return { scheduled: false, reason: "no-relogin", delayMs: null, attempt: totalAttempts, nextRetryAt: null };

		lastErrorClass = errorClass || lastErrorClass || "auth";
		episode = true;
		const network = isNetworkClass(lastErrorClass);
		const checkpoint = lastErrorClass === "checkpoint";
		const ladder = network ? networkDelaysMs : authDelaysMs;
		const ladderIndex = network ? networkAttempt : authAttempt;
		if (network) networkAttempt += 1;
		else authAttempt += 1;
		totalAttempts += 1;
		const attemptNumber = network ? networkAttempt : authAttempt;

		const t = now();
		// v2.8.2: checkpoint -> quiet mode (one long wait), never
		// the hourly ladder. The hourly cap deferral below can
		// only lengthen it further, never shorten it.
		let delayMs = checkpoint ? checkpointQuietMs : ladder[Math.min(ladderIndex, ladder.length - 1)];
		const extraWait = capWaitMs(t, delayMs);
		if (extraWait > 0) {
			log(`[ZK Recovery] Login budget reached (${maxAttemptsPerHour} per ${Math.round(attemptWindowMs / 3600000)}h) — deferring re-login by ${Math.round(extraWait / 1000)}s to avoid login churn against a flagged session`);
			delayMs += extraWait;
		}
		lastDelayMs = delayMs;
		nextRetryAtMs = t + delayMs;

		const ladderLabel = checkpoint ? `checkpoint quiet mode ${Math.round(checkpointQuietMs / 3600000)}h` : network ? "1m/3m/10m" : "5m/15m/30m/60m";
		log(`[ZK Recovery] Session not accepted by Facebook [${lastErrorClass}] — re-login attempt ${attemptNumber} in ${Math.round(delayMs / 1000)}s (backoff ${ladderLabel}, login budget ${maxAttemptsPerHour} per ${Math.round(attemptWindowMs / 3600000)}h)`);
		if (checkpoint)
			log("[ZK Recovery] Checkpoint quiet mode: no login attempts until the quiet period ends. Clear the checkpoint in the Facebook app / approve the login alert ('This was me'), export a fresh cookie, then redeploy — a fresh cookie ends quiet mode immediately. Repeated logins will not clear a checkpoint.");
		else if (lastErrorClass === "auth")
			log("[ZK Recovery] If this persists: open the Facebook app on the bot account, approve the login alert ('This was me') / clear any checkpoint for this host IP, then redeploy/restart. Repeated logins will not clear a checkpoint.");

		timer = setTimeoutFn(async () => {
			timer = null;
			nextRetryAtMs = null;
			if (stopped) return;
			attemptTimestamps.push(now());
			log(`[ZK Recovery] Re-running Facebook login with the current fbstate (attempt ${attemptNumber})...`);
			try {
				await relogin();
			} catch (err) {
				log(`[ZK Recovery] Re-login attempt ${attemptNumber} failed to start: ${(err && err.message) || "unknown error"} — scheduling next attempt`);
				reportSessionDead(lastErrorClass);
			}
		}, delayMs);
		if (timer && typeof timer.unref === "function") timer.unref();

		return { scheduled: true, delayMs, attempt: attemptNumber, nextRetryAt: nextRetryAtMs };
	}

	/** A healthy listen (MQTT connected): close the episode, reset backoff. */
	function reportHealthy() {
		const wasEpisode = episode || totalAttempts > 0 || timer !== null;
		cancelTimer();
		authAttempt = 0;
		networkAttempt = 0;
		totalAttempts = 0;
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
		pruneAttemptWindow(now());
		return {
			attempt: totalAttempts,
			authAttempt,
			networkAttempt,
			episode,
			stopped,
			timerPending: timer !== null,
			lastErrorClass,
			lastDelayMs,
			nextRetryAt: nextRetryAtMs,
			attemptsInWindow: attemptTimestamps.length,
			maxAttemptsPerHour,
			budgetWindowMs: attemptWindowMs,
			delaysMs: [...authDelaysMs],
			networkDelaysMs: [...networkDelaysMs],
			checkpointQuietMs
		};
	}

	return { reportSessionDead, reportHealthy, stop, getState };
}

module.exports = {
	createSessionRecovery,
	RECOVERY_DELAYS_MS: AUTH_DELAYS_MS,
	NETWORK_RECOVERY_DELAYS_MS: NETWORK_DELAYS_MS,
	CHECKPOINT_QUIET_MS,
	MAX_ATTEMPTS_PER_HOUR,
	ATTEMPT_WINDOW_MS,
	LOGIN_BUDGET_MAX,
	LOGIN_BUDGET_WINDOW_MS,
	RELISTEN_STORM_WINDOW_MS,
	RELISTEN_STORM_MIN_DELAY_MS,
	RELISTEN_STORM_THRESHOLD,
	RELISTEN_DELAYS_MS,
	MAX_RELISTEN_ATTEMPTS,
	nextRelistenDelayMs,
	shouldEscalateRelisten
};
