"use strict";

/**
 * ZK Bot — credential (email/password) login fallback (by ZK Zihad).
 *
 * v2.3.2 origin: cookie login succeeds but Facebook refuses the
 * session for messaging ([auth] session-not-accepted) across
 * repeated re-logins, with no login alert to approve. Logging in
 * with email/password FROM the host establishes a fresh session
 * bound to the host IP. Credentials come only from the FB_EMAIL /
 * FB_PASSWORD environment variables (applied by zkEnv.js into the
 * runtime config) — never from the repo or chat.
 *
 * v2.4.0 anti-suspension policy (live 2026-12-18: session killed
 * mid-run, credential path answered checkpoint=yes — password
 * attempts against a checkpointed account deepen the block):
 *
 *   - cookie path stays primary; this runs only when the cookie
 *     session is refused for messaging with an auth/checkpoint
 *     class, at most ONE credential attempt per recovery cycle
 *   - a checkpoint/2FA classification PAUSES credential attempts
 *     for 6 hours (cookie recovery keeps its slow retry). The
 *     pause survives recovery-cycle resets; only a healthy
 *     session (checkpoint cleared) or the 6h expiry ends it.
 *   - wrong-password also pauses 6h (repeated wrong passwords
 *     risk a harder lock; fix FB_EMAIL/FB_PASSWORD + redeploy —
 *     a fresh process starts unpaused), rate-limit pauses 1h.
 *   - pause start/resume are logged with the resume time; the
 *     /uptime status surfaces credentialPausedUntil.
 *   - the attempt is time-boxed so a stuck network call cannot
 *     wedge startup forever
 *   - logs carry error classes only — never email, password or
 *     fbstate values
 *
 * The clock is injectable for tests.
 */

const DEFAULT_TIMEOUT_MS = 120000;
const CHECKPOINT_PAUSE_MS = 6 * 60 * 60 * 1000;
const WRONG_PASSWORD_PAUSE_MS = 6 * 60 * 60 * 1000;
const RATE_LIMIT_PAUSE_MS = 60 * 60 * 1000;

/**
 * v3.2.1 credential surface discipline: decide whether the
 * www login flow may run after the mbasic flow failed.
 *
 * A checkpoint classification on ANY surface stops the
 * chain — trying www after mbasic answered checkpoint is
 * just a second password attempt against a flagged
 * account (the old chain included "checkpoint" in the
 * try-www list). Flow-specific failures (unknown,
 * login-rejected, missing-field, generic LOGIN_FAILED)
 * still get their one www attempt; wrong-password, 2FA
 * and rate-limit outcomes would only repeat — or make
 * throttling worse — on www, so they stop too.
 *
 * checkpointLike: caller-side text classification
 * (isCheckpointError) for errors mbasic did not class.
 */
function shouldTryWwwAfterMbasic(mbasicClass, errName, checkpointLike) {
	if (mbasicClass === "checkpoint" || checkpointLike === true)
		return false;
	return ["unknown", "login-rejected", "missing-field"].includes(mbasicClass)
		|| errName === "LOGIN_FAILED";
}

function hasCredentials(facebookAccount) {
	if (!facebookAccount || typeof facebookAccount !== "object")
		return false;
	const email = typeof facebookAccount.email === "string" ? facebookAccount.email.trim() : "";
	const password = typeof facebookAccount.password === "string" ? facebookAccount.password.trim() : "";
	return Boolean(email && password);
}

function withTimeout(promise, timeoutMs) {
	let timer = null;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => {
			const err = new Error("credential login timed out");
			err.name = "ZK_CREDENTIAL_TIMEOUT";
			reject(err);
		}, timeoutMs);
		if (timer && typeof timer.unref === "function") timer.unref();
	});
	return Promise.race([promise, timeout]).finally(() => {
		if (timer !== null) clearTimeout(timer);
	});
}

function createCredentialFallback(options = {}) {
	const attemptCredentialLogin = typeof options.attemptCredentialLogin === "function"
		? options.attemptCredentialLogin
		: null;
	const log = typeof options.log === "function" ? options.log : () => {};
	const classify = typeof options.classify === "function"
		? options.classify
		: () => "unknown";
	const isCheckpoint = typeof options.isCheckpoint === "function"
		? options.isCheckpoint
		: () => false;
	const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
		? options.timeoutMs
		: DEFAULT_TIMEOUT_MS;
	const checkpointPauseMs = Number.isFinite(options.checkpointPauseMs) && options.checkpointPauseMs > 0
		? options.checkpointPauseMs
		: CHECKPOINT_PAUSE_MS;
	const now = typeof options.now === "function" ? options.now : Date.now;

	let attemptedThisCycle = false;
	let pausedUntilMs = null;
	let pauseReason = null;

	function isPaused() {
		return pausedUntilMs !== null && now() < pausedUntilMs;
	}

	function pause(reason, durationMs, source) {
		const until = now() + durationMs;
		// Never shorten an existing longer pause.
		if (pausedUntilMs !== null && pausedUntilMs > until)
			return pausedUntilMs;
		pausedUntilMs = until;
		pauseReason = reason;
		log(`Credential login paused (${reason}${source ? `, via ${source}` : ""}) until ${new Date(until).toISOString()} — password attempts against a flagged account deepen the block; the cookie path keeps its slow retry meanwhile. (ZK Bot)`);
		return pausedUntilMs;
	}

	/**
	 * External checkpoint evidence (e.g. the periodic cookie
	 * refresh hit a checkpoint): pause credential attempts the
	 * same way a checkpoint-classified fallback attempt would.
	 */
	function noteCheckpoint(source) {
		return pause("checkpoint", checkpointPauseMs, source || "external");
	}

	function checkPauseExpiry() {
		if (pausedUntilMs !== null && now() >= pausedUntilMs) {
			log(`Credential login pause ended (${pauseReason || "checkpoint"}) — credential login is available again if the cookie session is refused. (ZK Bot)`);
			pausedUntilMs = null;
			pauseReason = null;
		}
	}

	/**
	 * The cookie session was refused for messaging. Try ONE credential
	 * login for this recovery cycle. Returns
	 * { attempted, success, appState?, errorClass?, reason?,
	 *   credentialPausedUntil? }.
	 * Callers must check hasCredentials() first.
	 */
	async function maybeFallback(errorClass) {
		// v3.0.0: NEVER attempt a credential login on a
		// checkpoint-classified refusal. A password attempt
		// against a checkpointed account deepens the block and
		// is never the recovery path — quiet mode + the
		// operator clearing the checkpoint is. Pause instead.
		if (errorClass === "checkpoint") {
			pause("checkpoint", checkpointPauseMs, "checkpoint-classified refusal");
			return { attempted: false, success: false, reason: "checkpoint-never", credentialPausedUntil: pausedUntilMs };
		}
		if (errorClass !== "auth")
			return { attempted: false, success: false, reason: "error-class" };
		checkPauseExpiry();
		if (isPaused())
			return { attempted: false, success: false, reason: "checkpoint-paused", credentialPausedUntil: pausedUntilMs };
		if (attemptedThisCycle)
			return { attempted: false, success: false, reason: "already-attempted" };
		if (!attemptCredentialLogin)
			return { attempted: false, success: false, reason: "no-attempt-fn" };

		attemptedThisCycle = true;
		log("Cookie session refused for messaging — trying credential (email/password) login from this host to establish a fresh session. (ZK Bot)");
		try {
			const appState = await withTimeout(
				Promise.resolve().then(() => attemptCredentialLogin()),
				timeoutMs
			);
			if (Array.isArray(appState) && appState.length > 0)
				return { attempted: true, success: true, appState };
			log("Credential login returned no fbstate — falling back to cookie recovery. (ZK Bot)");
			return { attempted: true, success: false, errorClass: "unknown" };
		}
		catch (err) {
			// ZK Bot v2.3.4: always surface the safe response markers
			// (status/path/flags) so a failure is never a bare
			// [unknown]; marker lines carry no credentials.
			const diagLines = (err && Array.isArray(err.zkDiagnostics)) ? err.zkDiagnostics : [];
			for (const line of diagLines) log(line);
			const cls = classify(err) || "unknown";
			const zkClass = (err && err.zkClass) || null;
			const wrongPassword = zkClass === "wrong-password"
				|| (err && (err.name === "WRONG_ACCOUNT" || err.name === "OLD_PASSWORD"));
			const timedOut = Boolean(err && err.name === "ZK_CREDENTIAL_TIMEOUT");
			const checkpointClassified = cls === "checkpoint" || isCheckpoint(err)
				|| zkClass === "checkpoint" || zkClass === "two-factor";
			const checkpointLike = checkpointClassified || timedOut;
			if (wrongPassword) {
				log("Facebook rejected the email/password on credential login — check FB_EMAIL/FB_PASSWORD in the host Variables (bot account email or phone + current password), then redeploy. (ZK Bot)");
				pause("wrong-password", WRONG_PASSWORD_PAUSE_MS, "credential login");
			}
			else if (checkpointLike) {
				log("Checkpoint/2FA detected on credential login — approve it in the Facebook app on the bot account ('This was me' / enter the code), then redeploy/restart; the cookie path will keep retrying meanwhile. (ZK Bot)");
				// A bare timeout is inconclusive, not checkpoint
				// evidence — only a real checkpoint classification
				// earns the 6h pause.
				if (checkpointClassified)
					pause("checkpoint", checkpointPauseMs, "credential login");
			}
			else if (zkClass === "login-rejected")
				// v2.3.5 forensics: HTTP 400 at /login/ with no
				// checkpoint/2FA/error markers — Facebook rejected
				// the login POST itself (stale hidden form fields
				// or a datacenter-IP login block). There is nothing
				// to approve in the app for this class.
				log("Credential login POST was rejected by Facebook (HTTP 400, no checkpoint markers) — this is a generic login rejection, not an approvable checkpoint. The cookie path will keep retrying; a fresh cookie export or a different host IP is the fix if it persists. (ZK Bot)");
			else if (zkClass === "missing-field")
				log("Credential login failed on a missing/invalid form field — the login form flow changed; falling back to cookie recovery. (ZK Bot)");
			else if (zkClass === "rate-limit") {
				log("Credential login was rate-limited by Facebook — backing off to cookie recovery; avoid repeated password attempts. (ZK Bot)");
				pause("rate-limit", RATE_LIMIT_PAUSE_MS, "credential login");
			}
			else
				log(`Credential login failed [${cls}] — falling back to cookie recovery. (ZK Bot)`);
			return {
				attempted: true,
				success: false,
				errorClass: wrongPassword ? "auth" : cls,
				credentialPausedUntil: isPaused() ? pausedUntilMs : null
			};
		}
	}

	/** Start a fresh recovery cycle: allow one credential attempt again (pause survives). */
	function resetCycle() {
		attemptedThisCycle = false;
	}

	/** Healthy session: the checkpoint is cleared — end any pause. */
	function reportHealthy() {
		attemptedThisCycle = false;
		if (pausedUntilMs !== null) {
			log("Session healthy again — credential login pause cleared. (ZK Bot)");
			pausedUntilMs = null;
			pauseReason = null;
		}
	}

	function getState() {
		checkPauseExpiry();
		return {
			attemptedThisCycle,
			timeoutMs,
			paused: isPaused(),
			pausedUntil: isPaused() ? pausedUntilMs : null,
			pauseReason: isPaused() ? pauseReason : null
		};
	}

	return { maybeFallback, resetCycle, reportHealthy, noteCheckpoint, isPaused, getState };
}

module.exports = {
	createCredentialFallback,
	hasCredentials,
	shouldTryWwwAfterMbasic,
	CREDENTIAL_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
	CHECKPOINT_PAUSE_MS,
	WRONG_PASSWORD_PAUSE_MS,
	RATE_LIMIT_PAUSE_MS
};
