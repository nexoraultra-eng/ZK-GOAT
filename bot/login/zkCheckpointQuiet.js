"use strict";

/**
 * ZK Bot v2.8.2 — checkpoint quiet mode (by ZK Zihad).
 *
 * Live lesson (2026-12-18, Render): the same Ohio IP logged in
 * fine at 06:54 and the bot replied — the checkpoint returned
 * only after a morning of repeated FCA ZK test logins. Login
 * churn, not the IP alone, trips Facebook's checkpoint. Yet the
 * old waiting mode retried a checkpointed login every
 * 10 -> 30 -> 60 minutes, and every restart/deploy made a fresh
 * attempt with the same cookie. Each retry is another hit
 * against a flagged account.
 *
 * Quiet mode: when Facebook answers with a checkpoint, the bot
 * stops ALL login attempts for a long quiet period (default
 * 24 hours since v2.9.90 — a checkpointed account needs a
 * full day of silence, not half of one;
 * ZK_CHECKPOINT_QUIET_HOURS, clamped 1-72):
 *
 *   - the quiet deadline + a one-way fingerprint of the cookie
 *     that was checkpointed are persisted to
 *     database/zk-session-backups/checkpoint-quiet.json
 *     (fingerprint only — cookie values are never stored in
 *     this file or logged);
 *   - restarts/deploys with the SAME cookie honour the quiet
 *     period instead of attempting login again;
 *   - a DIFFERENT cookie (the operator exported a fresh one)
 *     clears quiet mode — that is an intentional new attempt;
 *   - a verified healthy session clears quiet mode;
 *   - the dashboard/status server stays up the whole time, so
 *     /uptime honestly reports "checkpoint" + next attempt time.
 *
 * On ephemeral-disk hosts (Render free) the file survives only
 * within one instance life; the in-process timers still enforce
 * the quiet period there. On VPS/Docker-volume hosts it also
 * survives restarts.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEFAULT_QUIET_HOURS = 48; // v3.4.6: longer silence after checkpoint; fresh cookie still ends it
const MIN_QUIET_HOURS = 1;
const MAX_QUIET_HOURS = 72;
const DEFAULT_QUIET_FILE = path.join(__dirname, "..", "..", "database", "zk-session-backups", "checkpoint-quiet.json");

/** Quiet period in ms from ZK_CHECKPOINT_QUIET_HOURS (clamped). */
function quietMsFromEnv(env = process.env) {
	const raw = Number(env && env.ZK_CHECKPOINT_QUIET_HOURS);
	const hours = Number.isFinite(raw) && raw > 0
		? Math.min(MAX_QUIET_HOURS, Math.max(MIN_QUIET_HOURS, raw))
		: DEFAULT_QUIET_HOURS;
	return Math.round(hours * 60 * 60 * 1000);
}

/**
 * One-way fingerprint of an appState: sha256 over the sorted
 * "key=value" pairs. Lets quiet mode recognise "same cookie as
 * the checkpointed one" without storing or logging values.
 * Returns null for an empty/unusable appState.
 */
function appStateFingerprint(appState) {
	if (!Array.isArray(appState) || appState.length === 0)
		return null;
	const pairs = appState
		.map(item => {
			if (!item || typeof item !== "object")
				return null;
			const key = item.key || item.name;
			if (!key || item.value === undefined || item.value === null || item.value === "")
				return null;
			return `${String(key)}=${String(item.value)}`;
		})
		.filter(Boolean)
		.sort();
	if (!pairs.length)
		return null;
	return crypto.createHash("sha256").update(pairs.join(";")).digest("hex");
}

/**
 * v3.2.1: normalize a quiet state from any source (local
 * file, mirror payload) into the canonical shape
 * { enteredAtMs, untilMs, reason, fingerprint }.
 * enteredAtMs accepts the legacy setAtMs field; reason is
 * a short operator-facing label (never cookie material).
 * Returns null when the state is unusable.
 */
function sanitizeQuietState(state) {
	if (!state || typeof state !== "object")
		return null;
	const untilMs = Number(state.untilMs);
	if (!Number.isFinite(untilMs) || untilMs <= 0)
		return null;
	const fingerprint = typeof state.fingerprint === "string" && /^[0-9a-f]{16,128}$/i.test(state.fingerprint)
		? state.fingerprint
		: null;
	if (!fingerprint)
		return null;
	const enteredRaw = Number(state.enteredAtMs !== undefined ? state.enteredAtMs : state.setAtMs);
	const enteredAtMs = Number.isFinite(enteredRaw) && enteredRaw > 0 ? enteredRaw : null;
	const reason = typeof state.reason === "string" && state.reason
		? state.reason.slice(0, 80)
		: "checkpoint";
	return { enteredAtMs, untilMs, reason, fingerprint };
}

/** Read persisted quiet state; null when absent/corrupt. */
function readQuietState(file = DEFAULT_QUIET_FILE, fsImpl = fs) {
	try {
		const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
		const state = sanitizeQuietState(parsed);
		if (!state)
			return null;
		// setAtMs kept as a legacy alias of enteredAtMs.
		return { ...state, setAtMs: state.enteredAtMs };
	} catch (_) {
		return null;
	}
}

/** Persist quiet state atomically (temp file + rename). */
function writeQuietState(state, file = DEFAULT_QUIET_FILE, fsImpl = fs) {
	try {
		const canonical = sanitizeQuietState(state) || state;
		fsImpl.mkdirSync(path.dirname(file), { recursive: true });
		const tmp = `${file}.tmp-${process.pid}`;
		fsImpl.writeFileSync(tmp, JSON.stringify(canonical), "utf8");
		fsImpl.renameSync(tmp, file);
		return true;
	} catch (_) {
		return false;
	}
}

/** Remove persisted quiet state. Best-effort. */
function clearQuietState(file = DEFAULT_QUIET_FILE, fsImpl = fs) {
	try {
		fsImpl.unlinkSync(file);
		return true;
	} catch (_) {
		return false;
	}
}

/**
 * Decide what boot should do with a persisted quiet state.
 * Returns one of:
 *   { action: "quiet", remainingMs }  — same cookie, still quiet
 *   { action: "clear", reason }       — expired or fresh cookie
 *   { action: "none" }                — no quiet state
 * A remaining time under a minute counts as expired so timers
 * that fire at the deadline do not re-defer in a loop.
 */
function evaluateQuietState(state, fingerprint, nowMs = Date.now()) {
	if (!state)
		return { action: "none" };
	const remainingMs = state.untilMs - nowMs;
	if (remainingMs < 60 * 1000)
		return { action: "clear", reason: "expired" };
	// No fingerprint (empty/unusable appState) proves nothing
	// about a fresh cookie — it must never clear quiet mode.
	// Only a DIFFERENT fingerprint is the operator's fresh
	// cookie ending quiet early.
	if (fingerprint && fingerprint !== state.fingerprint)
		return { action: "clear", reason: "fresh-cookie" };
	return { action: "quiet", remainingMs };
}

module.exports = {
	DEFAULT_QUIET_HOURS,
	DEFAULT_QUIET_FILE,
	quietMsFromEnv,
	appStateFingerprint,
	sanitizeQuietState,
	readQuietState,
	writeQuietState,
	clearQuietState,
	evaluateQuietState
};
