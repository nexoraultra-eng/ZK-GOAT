"use strict";

/**
 * ZK Bot v3.2.6 — Running count = since this process boot
 * (by ZK Zihad).
 *
 * User rules (2026-12-22 07:34 +06, supersede the v3.2.4
 * never-reset and v3.2.5 manual-restart-detection rules; he
 * says other forks work this way):
 *   1. _restart command -> FULL process restart (any problem
 *      clears) AND uptime/Running resets, fresh count.
 *   2. GitHub push / deploy -> uptime/Running resets too.
 *   3. Installing a command file (GoatStore install) -> NO
 *      restart (hot-load), uptime does NOT reset.
 *   4. No auto-restart (removed v3.2.4, stays removed).
 *
 * So the run start is simply this process's boot moment:
 * every boot (restart command, deploy, manual restart,
 * crash) starts the count fresh, and nothing inside a
 * running process (install included) can move it. No
 * mirror/local persistence, no seed, no boot detection.
 * ZK_RUN_STARTED_AT (ISO string or epoch ms) remains as an
 * explicit override for forks.
 */

// Process boot moment, captured at module load.
const BOOT_STARTED_AT_MS = Date.now() - Math.floor(process.uptime() * 1000);

/** Parse an env value (epoch ms number or ISO string). */
function parseRunStartedAt(value) {
	if (value == null || value === "")
		return null;
	const n = Number(value);
	if (Number.isFinite(n) && n > 0)
		return Math.floor(n);
	const parsed = Date.parse(String(value));
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Resolve the run start: env override wins outright;
 * otherwise this process's boot moment. Recorded values
 * from older versions (mirror/local) are ignored on
 * purpose — every boot starts fresh (v3.2.6 rule).
 */
function resolveRunStartedAt({ env = process.env, bootMs = BOOT_STARTED_AT_MS } = {}) {
	const fromEnv = parseRunStartedAt(env && env.ZK_RUN_STARTED_AT);
	return fromEnv !== null ? fromEnv : bootMs;
}

let currentRunStartedAtMs = resolveRunStartedAt();

function getRunStartedAtMs() {
	return currentRunStartedAtMs;
}

/** "Xd Yh Zm" — days first, for the _uptime card. */
function formatRunning(runStartedAtMs, nowMs = Date.now()) {
	const totalSec = Math.max(0, Math.floor((nowMs - runStartedAtMs) / 1000));
	const d = Math.floor(totalSec / 86400);
	const h = Math.floor((totalSec % 86400) / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	return `${d}d ${h}h ${m}m`;
}

function runningDays(runStartedAtMs, nowMs = Date.now()) {
	return Math.max(0, (nowMs - runStartedAtMs) / 86400000);
}

/** Fields for the /uptime HTTP payload. */
function runStartFields(nowMs = Date.now()) {
	return {
		runStartedAt: new Date(currentRunStartedAtMs).toISOString(),
		runningDays: Math.floor(runningDays(currentRunStartedAtMs, nowMs) * 100) / 100
	};
}

/** Test hook: reset in-memory state (simulates a boot). */
function _resetForTests(value = null) {
	currentRunStartedAtMs = value !== null ? value : resolveRunStartedAt();
	return currentRunStartedAtMs;
}

module.exports = {
	BOOT_STARTED_AT_MS,
	parseRunStartedAt,
	resolveRunStartedAt,
	getRunStartedAtMs,
	formatRunning,
	runningDays,
	runStartFields,
	_resetForTests
};
