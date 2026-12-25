"use strict";

/**
 * ZK Bot v2.9.90 — full-login budget + boot jitter (by ZK Zihad).
 *
 * Live lesson (2026-12-20): the bot account checkpointed at
 * 20:50 +06 after 17 bot deploys that day. Every deploy/restart
 * is a fresh login surface against Facebook, and login churn
 * from a datacenter IP is what trips checkpoints — the v2.9.28
 * cap (2 full logins/hour) still allowed a login every ~30
 * minutes indefinitely. v2.9.90 tightens the budget:
 *
 *   - at most ONE full login (cookie or credential) per
 *     rolling 2 hours, counted from the persisted login
 *     history (account.session.json loginHistory) so restart
 *     loops inside one instance life cannot reset it;
 *   - a FRESH cookie (fingerprint differs from the last
 *     recorded attempt) bypasses the budget — that is the
 *     operator's intentional recovery action, the same rule
 *     checkpoint quiet mode uses;
 *   - a warm session (account.session.json / backup) whose
 *     live probe reports "valid" bypasses the budget: boot is
 *     continuing a living session, not cold-logging-in;
 *   - credential-fallback attempts are budgeted separately
 *     (kinds filter): one credential login per 2 hours, and a
 *     successful one yields a fresh fingerprint, which then
 *     passes the cookie budget as a fresh cookie.
 *
 * v3.2.3 (live bug 2026-12-22 00:37 +06): the budget gated a
 * warm session restored from the mirror because the cookie
 * pre-check returned "unknown" (inconclusive from a
 * datacenter IP) instead of "valid", and every warm boot had
 * been recorded as a full login — so the mirrored history
 * said the budget was exhausted and the bot deferred login
 * by 317 minutes while holding a living session. The budget
 * now gates COLD / credential logins only: a warm-session
 * continuation (structurally valid session/backup source,
 * probe not conclusively refused, no recorded auth refusal
 * for this fingerprint in the window) proceeds immediately
 * and records NO budget entry. Only an auth/checkpoint
 * refusal of the continuation is recorded (kind
 * "session-refused", counted like a full login), after
 * which the budget-gated fall-through paths (cookie full
 * login / credential fallback) defer exactly as before.
 * History entries of kind "session-continuation" never
 * count against the budget, so mirrored history can never
 * re-create the bug.
 *
 * Boot jitter: the first login attempt of a process waits a
 * random 5-20s, so a deploy burst does not present as an
 * instant login the moment the container starts.
 *
 * Honest limit: on ephemeral-disk hosts (Render free) the
 * persisted history survives only within one instance life,
 * so the budget cannot count logins across deploys there.
 * Within an instance it still stops restart/recovery churn;
 * across deploys, fewer deploys remains the real lever.
 *
 * Pure helpers — clock and randomness are injectable.
 */

// v3.0.0: tightened to 6 hours after the 2026-12-21 10:34 +06
// checkpoint (three same-day deploys on a day-old account).
// With the remote session mirror (zkRemoteSession) the
// persisted history now counts across deploys, so this window
// is enforceable on ephemeral-disk hosts too.
const LOGIN_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000; // v3.4.7: 24 hours, 1 cold login max; fresh cookie/warm session bypass
const LOGIN_BUDGET_MAX = 1;
const BOOT_JITTER_MIN_MS = 5000;
const BOOT_JITTER_MAX_MS = 20000;

// v3.2.3: login-history kinds for the session-continuation
// split. A continuation is never recorded; the kind exists
// so any legacy/hypothetical continuation entry is excluded
// from budget counting by construction. A refused
// continuation IS recorded (kind "session-refused") and
// counts exactly like a full login.
const SESSION_CONTINUATION_KIND = "session-continuation";
const SESSION_REFUSED_KIND = "session-refused";
// Probe verdicts that conclusively refuse the session (the
// pre-check's own conclusive classes). "valid" and every
// inconclusive verdict ("unknown", network noise) leave the
// continuation open — only the real login is authoritative.
const SESSION_REFUSAL_PROBE_STATUSES = ["logged-out", "checkpoint"];
// Login/verify error classes that refuse a session attempt.
const SESSION_REFUSAL_CLASSES = ["auth", "checkpoint"];

function isSessionContinuationKind(kind) {
	return kind === SESSION_CONTINUATION_KIND;
}

function isSessionRefusalClass(errorClass) {
	return SESSION_REFUSAL_CLASSES.includes(errorClass);
}

/**
 * True when the persisted history already holds an auth
 * refusal of a session continuation for this exact cookie
 * fingerprint inside the budget window. This is what makes
 * the refusal survive restarts/deploys through the mirrored
 * history: the next boot sees the refusal and the budget
 * gate (not the continuation bypass) decides.
 */
function hasSessionRefusal(history, fingerprint, options = {}) {
	if (!fingerprint || typeof fingerprint !== "string")
		return false;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0
		? options.windowMs
		: LOGIN_BUDGET_WINDOW_MS;
	return (Array.isArray(history) ? history : []).some(entry =>
		entry && entry.kind === SESSION_REFUSED_KIND
		&& entry.fingerprint === fingerprint
		&& Number.isFinite(entry.at) && entry.at <= nowMs
		&& nowMs - entry.at < windowMs);
}

/**
 * Decide whether this boot is a warm-session continuation
 * (budget-free) or a cold/credential login (budget-gated).
 *
 * input: { source, probeStatus, history, fingerprint,
 *          nowMs, windowMs, continuationRefused }
 *   source: "session" | "backup" | "account" | ... (the
 *     chooseAppStateSource verdict — session/backup are
 *     structurally valid warm sessions by construction)
 *   probeStatus: the cookie pre-check verdict
 *   continuationRefused: in-process refusal flag for this
 *     fingerprint (the persisted history check covers
 *     restarts; the flag covers the same process)
 *
 * Returns { continuation, reason } with reason:
 * "warm-session" | "no-warm-session" | "session-refused".
 */
function evaluateWarmSessionContinuation(input = {}) {
	const warmSource = input.source === "session" || input.source === "backup";
	if (!warmSource)
		return { continuation: false, reason: "no-warm-session" };
	if (SESSION_REFUSAL_PROBE_STATUSES.includes(input.probeStatus))
		return { continuation: false, reason: "session-refused" };
	if (input.continuationRefused === true)
		return { continuation: false, reason: "session-refused" };
	if (hasSessionRefusal(input.history, input.fingerprint, input))
		return { continuation: false, reason: "session-refused" };
	return { continuation: true, reason: "warm-session" };
}

/** Random boot delay in [5000, 20000] ms. */
function bootJitterMs(randomFn) {
	const rand = typeof randomFn === "function" ? randomFn : Math.random;
	const span = BOOT_JITTER_MAX_MS - BOOT_JITTER_MIN_MS;
	return BOOT_JITTER_MIN_MS + Math.floor(rand() * (span + 1));
}

/**
 * Decide whether a full login may proceed now.
 *
 * history: [{ at, kind, fingerprint? }] (persisted login history)
 * options: { nowMs, fingerprint, warmSessionValid,
 *            sessionContinuation, windowMs, max, kinds }
 *   kinds: when given, only entries whose kind is in the list
 *          count against the budget (credential budgeting).
 *   sessionContinuation (v3.2.3): this attempt continues a
 *          living warm session — never gated, never counted.
 *          Entries of kind "session-continuation" are
 *          excluded from counting unconditionally, so a
 *          mirrored history can never spend the budget on
 *          continuations.
 *
 * Returns { allowed, reason, waitMs, countInWindow, lastAt }.
 * reason: "session-continuation" | "warm-session" |
 *         "fresh-cookie" | "within-budget" |
 *         "budget-exhausted".
 */
function evaluateLoginBudget(history, options = {}) {
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0
		? options.windowMs
		: LOGIN_BUDGET_WINDOW_MS;
	const max = Number.isFinite(options.max) && options.max > 0
		? Math.floor(options.max)
		: LOGIN_BUDGET_MAX;
	const kinds = Array.isArray(options.kinds) && options.kinds.length ? options.kinds : null;
	const fingerprint = typeof options.fingerprint === "string" && options.fingerprint
		? options.fingerprint
		: null;

	if (options.sessionContinuation === true)
		return { allowed: true, reason: "session-continuation", waitMs: 0, countInWindow: 0, lastAt: null };
	if (options.warmSessionValid === true)
		return { allowed: true, reason: "warm-session", waitMs: 0, countInWindow: 0, lastAt: null };

	const entries = (Array.isArray(history) ? history : [])
		.filter(entry => entry && Number.isFinite(entry.at) && entry.at <= nowMs
			&& nowMs - entry.at < windowMs
			&& !isSessionContinuationKind(entry.kind)
			&& (!kinds || kinds.includes(entry.kind || "login")))
		.sort((a, b) => a.at - b.at);

	// Fresh-cookie bypass (v3.4.3 hash-detected account.txt
	// change, or a fingerprint different from the last
	// attempt) applies ONLY to a fingerprint never attempted
	// in this window. Alternating two already-tried cookies
	// (A/B/A) or re-supplying the same cookie must not mint
	// a fresh bypass on every swap — that is login churn.
	const fingerprintAttemptedInWindow = Boolean(fingerprint)
		&& entries.some(entry => entry.fingerprint === fingerprint);
	const freshCookieBypass = Boolean(fingerprint) && !fingerprintAttemptedInWindow
		&& (options.freshCookie === true
			|| (entries.length > 0 && entries[entries.length - 1].fingerprint
				&& entries[entries.length - 1].fingerprint !== fingerprint));
	if (freshCookieBypass)
		return { allowed: true, reason: "fresh-cookie", waitMs: 0, countInWindow: entries.length, lastAt: entries.length ? entries[entries.length - 1].at : null };

	if (entries.length < max)
		return { allowed: true, reason: "within-budget", waitMs: 0, countInWindow: entries.length, lastAt: entries.length ? entries[entries.length - 1].at : null };

	const last = entries[entries.length - 1];

	// The (count - max + 1)-th oldest entry in the window is the
	// one that must age out before the count drops below max.
	const blocking = entries[entries.length - max];
	const waitMs = Math.max(0, blocking.at + windowMs - nowMs);
	return { allowed: false, reason: "budget-exhausted", waitMs, countInWindow: entries.length, lastAt: last.at };
}

module.exports = {
	evaluateLoginBudget,
	evaluateWarmSessionContinuation,
	hasSessionRefusal,
	isSessionContinuationKind,
	isSessionRefusalClass,
	bootJitterMs,
	LOGIN_BUDGET_WINDOW_MS,
	LOGIN_BUDGET_MAX,
	BOOT_JITTER_MIN_MS,
	BOOT_JITTER_MAX_MS,
	SESSION_CONTINUATION_KIND,
	SESSION_REFUSED_KIND,
	SESSION_REFUSAL_PROBE_STATUSES,
	SESSION_REFUSAL_CLASSES
};
