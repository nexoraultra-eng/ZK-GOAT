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
 *
 * v3.2.5 rule change (user, 2026-12-22 07:14 +06, supersedes
 * the v3.2.4 never-reset rule): NO auto-restart (removed in
 * v3.2.4, stays removed). When HE manually restarts, uptime
 * resets and Running starts fresh from that moment; otherwise
 * Running counts continuous days. A GitHub push / deploy must
 * NOT reduce uptime. Detection rides the mirror payload:
 * { runStartedAtMs, lastBootCommit, lastInstanceId,
 * lastHeartbeatMs } — heartbeat refreshed by mirror pushes
 * (driven from the instance-lock heartbeat in login.js).
 * Boot decision (evaluateBoot):
 *   - ZK_RUN_STARTED_AT env override always wins, never resets.
 *   - Commit changed vs stored = deploy -> keep the count.
 *   - Same commit, new instance, heartbeat <10 min old =
 *     manual restart -> reset to now.
 *   - Same commit, new instance, heartbeat 10 min–1 h old =
 *     brief platform hiccup -> keep the count.
 *   - Same commit, new instance, heartbeat >1 h old = the
 *     bot was honestly down -> reset to now (a "tana" count
 *     must not claim days it did not run).
 *   - No stored meta (first boot / pre-v3.2.5 payload) or
 *     same/unknown instance -> keep (seed rules apply when
 *     nothing is recorded at all).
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
	const record = readLocalRunRecord(file, fsImpl);
	return record ? record.runStartedAtMs : null;
}

/** Full local record incl. v3.2.5 boot meta, or null. */
function readLocalRunRecord(file = DEFAULT_RUN_START_FILE, fsImpl = fs) {
	try {
		const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
		if (!parsed || typeof parsed !== "object")
			return null;
		return {
			runStartedAtMs: parseRunStartedAt(parsed.runStartedAtMs),
			lastBootCommit: typeof parsed.lastBootCommit === "string" && parsed.lastBootCommit ? parsed.lastBootCommit : null,
			lastInstanceId: typeof parsed.lastInstanceId === "string" && parsed.lastInstanceId ? parsed.lastInstanceId : null,
			lastHeartbeatMs: parseRunStartedAt(parsed.lastHeartbeatMs)
		};
	} catch (_) {
		return null;
	}
}

function writeLocalRunStart(runStartedAtMs, file = DEFAULT_RUN_START_FILE, fsImpl = fs, bootMeta = null) {
	try {
		fsImpl.mkdirSync(path.dirname(file), { recursive: true });
		const record = { runStartedAtMs };
		if (bootMeta) {
			if (bootMeta.lastBootCommit) record.lastBootCommit = bootMeta.lastBootCommit;
			if (bootMeta.lastInstanceId) record.lastInstanceId = bootMeta.lastInstanceId;
			if (bootMeta.lastHeartbeatMs) record.lastHeartbeatMs = bootMeta.lastHeartbeatMs;
		}
		fsImpl.writeFileSync(file, JSON.stringify(record, null, 2));
		return true;
	} catch (_) {
		return false;
	}
}

// v3.2.5 manual-restart detection windows (see header).
const MANUAL_RESTART_WINDOW_MS = 10 * 60 * 1000;
const LONG_DOWNTIME_MS = 60 * 60 * 1000;

/** This boot's identity: Render commit/instance, version fallback. */
function currentBootIdentity(env = process.env) {
	const commit = String((env && env.RENDER_GIT_COMMIT) || "").trim()
		|| `v${require("../../package.json").version}`;
	const instanceId = String((env && env.RENDER_INSTANCE_ID) || "").trim() || null;
	return { commit, instanceId };
}

/**
 * Pure boot decision. stored = mirror/local record (may be
 * null/partial), current = currentBootIdentity(). Returns
 * { runStartedAtMs, action, downtimeMs } where action is
 * "env" | "seed" | "deploy-keep" | "manual-restart-reset" |
 * "long-downtime-reset" | "keep".
 */
function evaluateBoot({ stored = null, current = currentBootIdentity(), env = process.env, nowMs = Date.now() } = {}) {
	const fromEnv = parseRunStartedAt(env && env.ZK_RUN_STARTED_AT);
	if (fromEnv !== null)
		return { runStartedAtMs: fromEnv, action: "env", downtimeMs: null };
	const storedStart = stored ? parseRunStartedAt(stored.runStartedAtMs) : null;
	if (storedStart === null || storedStart > nowMs)
		return { runStartedAtMs: resolveRunStartedAt({ env: {}, nowMs }), action: "seed", downtimeMs: null };
	const storedCommit = stored && typeof stored.lastBootCommit === "string" && stored.lastBootCommit
		? stored.lastBootCommit : null;
	if (storedCommit && current && current.commit && storedCommit !== current.commit)
		return { runStartedAtMs: storedStart, action: "deploy-keep", downtimeMs: null };
	const storedInstance = stored && typeof stored.lastInstanceId === "string" && stored.lastInstanceId
		? stored.lastInstanceId : null;
	const heartbeatMs = stored ? parseRunStartedAt(stored.lastHeartbeatMs) : null;
	// Same commit (or legacy payload without meta): a NEW
	// instance is the manual-restart signal. Same/unknown
	// instance cannot prove a manual restart — keep.
	if (!storedCommit || !storedInstance || !current || !current.instanceId
		|| storedInstance === current.instanceId || heartbeatMs === null)
		return { runStartedAtMs: storedStart, action: "keep", downtimeMs: null };
	const downtimeMs = Math.max(0, nowMs - heartbeatMs);
	if (downtimeMs < MANUAL_RESTART_WINDOW_MS)
		return { runStartedAtMs: nowMs, action: "manual-restart-reset", downtimeMs };
	if (downtimeMs > LONG_DOWNTIME_MS)
		return { runStartedAtMs: nowMs, action: "long-downtime-reset", downtimeMs };
	return { runStartedAtMs: storedStart, action: "keep", downtimeMs };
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

// v3.2.5: this boot's identity, recorded into every mirror
// push so the NEXT boot can tell deploy from manual restart.
let currentBootMeta = null;
let bootDecisionApplied = false;

function isBootDecisionApplied() {
	return bootDecisionApplied;
}

/**
 * Apply the boot decision for a stored record (mirror
 * restore, or local record when the mirror is off). Sets
 * the effective run start + this boot's meta, writes the
 * local copy, returns the decision. Authoritative: a
 * manual-restart reset moves the start forward on purpose.
 */
function applyBootDecision(stored, options = {}) {
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const current = options.current || currentBootIdentity(options.env);
	const decision = evaluateBoot({ stored, current, env: options.env, nowMs });
	currentRunStartedAtMs = decision.runStartedAtMs;
	bootDecisionApplied = true;
	currentBootMeta = {
		lastBootCommit: current.commit,
		lastInstanceId: current.instanceId,
		lastHeartbeatMs: nowMs
	};
	writeLocalRunStart(currentRunStartedAtMs, options.file, options.fsImpl, currentBootMeta);
	return { ...decision, runStartedAtMs: currentRunStartedAtMs };
}

/** Boot meta for a mirror push; heartbeat = push moment. */
function getBootMetaForPush(nowMs = Date.now()) {
	if (!currentBootMeta) {
		const current = currentBootIdentity();
		currentBootMeta = {
			lastBootCommit: current.commit,
			lastInstanceId: current.instanceId,
			lastHeartbeatMs: nowMs
		};
	}
	currentBootMeta.lastHeartbeatMs = nowMs;
	return { ...currentBootMeta };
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
	currentBootMeta = null;
	bootDecisionApplied = false;
	return currentRunStartedAtMs;
}

module.exports = {
	SEED_RUN_STARTED_AT_MS,
	DEFAULT_RUN_START_FILE,
	parseRunStartedAt,
	resolveRunStartedAt,
	readLocalRunStart,
	readLocalRunRecord,
	writeLocalRunStart,
	MANUAL_RESTART_WINDOW_MS,
	LONG_DOWNTIME_MS,
	currentBootIdentity,
	evaluateBoot,
	applyBootDecision,
	isBootDecisionApplied,
	getBootMetaForPush,
	getRunStartedAtMs,
	adoptRunStartedAt,
	formatRunning,
	runningDays,
	runStartFields,
	_resetForTests
};
