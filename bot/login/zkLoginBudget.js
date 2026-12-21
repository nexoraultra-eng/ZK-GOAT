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
const LOGIN_BUDGET_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours
const LOGIN_BUDGET_MAX = 1;
const BOOT_JITTER_MIN_MS = 5000;
const BOOT_JITTER_MAX_MS = 20000;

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
 * options: { nowMs, fingerprint, warmSessionValid, windowMs,
 *            max, kinds }
 *   kinds: when given, only entries whose kind is in the list
 *          count against the budget (credential budgeting).
 *
 * Returns { allowed, reason, waitMs, countInWindow, lastAt }.
 * reason: "warm-session" | "fresh-cookie" | "within-budget" |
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

	if (options.warmSessionValid === true)
		return { allowed: true, reason: "warm-session", waitMs: 0, countInWindow: 0, lastAt: null };

	const entries = (Array.isArray(history) ? history : [])
		.filter(entry => entry && Number.isFinite(entry.at) && entry.at <= nowMs
			&& nowMs - entry.at < windowMs
			&& (!kinds || kinds.includes(entry.kind || "login")))
		.sort((a, b) => a.at - b.at);

	if (entries.length < max)
		return { allowed: true, reason: "within-budget", waitMs: 0, countInWindow: entries.length, lastAt: entries.length ? entries[entries.length - 1].at : null };

	const last = entries[entries.length - 1];
	// A different cookie than the last budgeted attempt is the
	// operator's fresh-cookie recovery action — never budgeted.
	if (fingerprint && last.fingerprint && last.fingerprint !== fingerprint)
		return { allowed: true, reason: "fresh-cookie", waitMs: 0, countInWindow: entries.length, lastAt: last.at };

	// The (count - max + 1)-th oldest entry in the window is the
	// one that must age out before the count drops below max.
	const blocking = entries[entries.length - max];
	const waitMs = Math.max(0, blocking.at + windowMs - nowMs);
	return { allowed: false, reason: "budget-exhausted", waitMs, countInWindow: entries.length, lastAt: last.at };
}

module.exports = {
	evaluateLoginBudget,
	bootJitterMs,
	LOGIN_BUDGET_WINDOW_MS,
	LOGIN_BUDGET_MAX,
	BOOT_JITTER_MIN_MS,
	BOOT_JITTER_MAX_MS
};
