"use strict";

/**
 * ZK Bot v3.2.4 — continuous-run start timestamp (by ZK Zihad).
 *
 * User requirement (2026-12-22 06:41–06:42 +06): _uptime must
 * show how many DAYS the bot has been running continuously
 * (tana 10+ day), and a restart must never reset it. Process
 * uptime resets on every Render restart/deploy, so the run
 * start is persisted durably:
 *
 *   - It rides the encrypted session-mirror payload
 *     (zkRemoteSession runStartedAtMs), restored on boot.
 *   - A local copy lives beside the checkpoint-quiet file
 *     (database/zk-session-backups/run-start.json) for
 *     zero-env forks and within one instance life.
 *   - ZK_RUN_STARTED_AT (ISO string or epoch ms) overrides —
 *     the only way to move the start deliberately.
 *   - One-time seed: 2026-12-21T23:54:00+06:00, the
 *     session-mirror activation moment the current tana
 *     10+ day run counts from. Used only when nothing is
 *     recorded anywhere and it is in the past.
 *
 * Merge rule: the EARLIEST recorded value wins — a restart,
 * deploy or mirror restore can never move the start forward.
 * Nothing auto-resets it; a new run is an explicit env change.
 */

const fs = require("fs");
const path = require("path");

const SEED_RUN_STARTED_AT_MS = Date.parse("2026-12-21T23:54:00+06:00");
const DEFAULT_RUN_START_FILE = path.join(__dirname, "..", "..", "database", "zk-session-backups", "run-start.json");

/** Parse an env/recorded value (epoch ms number or ISO string). */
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
 * Resolve the run start from all sources.
 * env (explicit) wins outright; otherwise the earliest of
 * mirror/local recorded values; otherwise the seed when it
 * is in the past; otherwise now.
 */
function resolveRunStartedAt({ env = process.env, mirrorValue = null, localValue = null, nowMs = Date.now() } = {}) {
	const fromEnv = parseRunStartedAt(env && env.ZK_RUN_STARTED_AT);
	if (fromEnv !== null)
		return fromEnv;
	const recorded = [parseRunStartedAt(mirrorValue), parseRunStartedAt(localValue)]
		.filter((v) => v !== null && v <= nowMs);
	if (recorded.length)
		return Math.min(...recorded);
	if (SEED_RUN_STARTED_AT_MS <= nowMs)
		return SEED_RUN_STARTED_AT_MS;
	return nowMs;
}

function readLocalRunStart(file = DEFAULT_RUN_START_FILE, fsImpl = fs) {
	try {
		const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
		return parseRunStartedAt(parsed && parsed.runStartedAtMs);
	} catch (_) {
		return null;
	}
}

function writeLocalRunStart(runStartedAtMs, file = DEFAULT_RUN_START_FILE, fsImpl = fs) {
	try {
		fsImpl.mkdirSync(path.dirname(file), { recursive: true });
		fsImpl.writeFileSync(file, JSON.stringify({ runStartedAtMs }, null, 2));
		return true;
	} catch (_) {
		return false;
	}
}

// In-memory state, initialised from env/local/seed at load so
// _uptime and /uptime are correct even before the mirror
// restore runs; the restore then merges the mirrored value.
let currentRunStartedAtMs = resolveRunStartedAt({ localValue: readLocalRunStart() });

function getRunStartedAtMs() {
	return currentRunStartedAtMs;
}

/**
 * Adopt a recorded value (mirror restore). Earliest wins —
 * never moves the start forward. Returns the effective value.
 */
function adoptRunStartedAt(value, options = {}) {
	const parsed = parseRunStartedAt(value);
	if (parsed !== null && parsed < currentRunStartedAtMs) {
		currentRunStartedAtMs = parsed;
		writeLocalRunStart(currentRunStartedAtMs, options.file, options.fsImpl);
	}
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

/** Test hook: reset in-memory state. */
function _resetForTests(value = null) {
	currentRunStartedAtMs = value !== null ? value : resolveRunStartedAt({ localValue: null });
	return currentRunStartedAtMs;
}

module.exports = {
	SEED_RUN_STARTED_AT_MS,
	DEFAULT_RUN_START_FILE,
	parseRunStartedAt,
	resolveRunStartedAt,
	readLocalRunStart,
	writeLocalRunStart,
	getRunStartedAtMs,
	adoptRunStartedAt,
	formatRunning,
	runningDays,
	runStartFields,
	_resetForTests
};
