"use strict";

/**
 * ZK Bot — credential (email/password) login fallback (by ZK Zihad, v2.3.2)
 *
 * Live failure this addresses (Render, v2.3.1): cookie login succeeds
 * but Facebook refuses the session for messaging ([auth]
 * session-not-accepted, getSeqId 1357004) across repeated re-logins,
 * and no login alert appears in the account's notifications to
 * approve. A cookie exported from the user's browser carries a
 * session Facebook will not honour from the host's datacenter IP.
 *
 * Fallback: log in with email/password FROM the host itself (the
 * existing getFbstate flow in login.js), which establishes a fresh
 * session bound to the host IP. Credentials come only from the
 * FB_EMAIL / FB_PASSWORD environment variables (applied by zkEnv.js
 * into the runtime config) — never from the repo or chat.
 *
 * Policy owned here (login.js wires in the real attempt):
 *   - cookie path stays primary; this runs only when the cookie
 *     session is refused for messaging with an auth/checkpoint class
 *   - at most ONE credential attempt per recovery cycle — the flag
 *     resets when a new cycle starts (recovery re-login, waiting-mode
 *     retry) or the session becomes healthy, so a checkpointed
 *     account is never hot-looped with password attempts
 *   - a checkpoint/2FA on the credential login logs a clear
 *     "approve in the Facebook app" line and falls back to the
 *     existing cookie recovery loop
 *   - the attempt is time-boxed so a stuck network call cannot wedge
 *     startup forever
 *   - logs carry error classes only — never email, password or
 *     fbstate values
 */

const DEFAULT_TIMEOUT_MS = 120000;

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

	let attemptedThisCycle = false;

	/**
	 * The cookie session was refused for messaging. Try ONE credential
	 * login for this recovery cycle. Returns
	 * { attempted, success, appState?, errorClass?, reason? }.
	 * Callers must check hasCredentials() first.
	 */
	async function maybeFallback(errorClass) {
		if (errorClass !== "auth" && errorClass !== "checkpoint")
			return { attempted: false, success: false, reason: "error-class" };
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
			const checkpointLike = cls === "checkpoint" || isCheckpoint(err)
				|| zkClass === "checkpoint" || zkClass === "two-factor"
				|| (err && err.name === "ZK_CREDENTIAL_TIMEOUT");
			if (wrongPassword)
				log("Facebook rejected the email/password on credential login — check FB_EMAIL/FB_PASSWORD in the host Variables (bot account email or phone + current password), then redeploy. (ZK Bot)");
			else if (checkpointLike)
				log("Checkpoint/2FA detected on credential login — approve it in the Facebook app on the bot account ('This was me' / enter the code), then redeploy/restart; the cookie path will keep retrying meanwhile. (ZK Bot)");
			else if (zkClass === "login-rejected")
				// v2.3.5 forensics: HTTP 400 at /login/ with no
				// checkpoint/2FA/error markers — Facebook rejected
				// the login POST itself (stale hidden form fields
				// or a datacenter-IP login block). There is nothing
				// to approve in the app for this class.
				log("Credential login POST was rejected by Facebook (HTTP 400, no checkpoint markers) — this is a generic login rejection, not an approvable checkpoint. The cookie path will keep retrying; a fresh cookie export or a different host IP is the fix if it persists. (ZK Bot)");
			else if (zkClass === "missing-field")
				log("Credential login failed on a missing/invalid form field — the login form flow changed; falling back to cookie recovery. (ZK Bot)");
			else if (zkClass === "rate-limit")
				log("Credential login was rate-limited by Facebook — backing off to cookie recovery; avoid repeated password attempts. (ZK Bot)");
			else
				log(`Credential login failed [${cls}] — falling back to cookie recovery. (ZK Bot)`);
			return { attempted: true, success: false, errorClass: wrongPassword ? "auth" : cls };
		}
	}

	/** Start a fresh recovery cycle: allow one credential attempt again. */
	function resetCycle() {
		attemptedThisCycle = false;
	}

	function getState() {
		return { attemptedThisCycle, timeoutMs };
	}

	return { maybeFallback, resetCycle, getState };
}

module.exports = { createCredentialFallback, hasCredentials, CREDENTIAL_TIMEOUT_MS: DEFAULT_TIMEOUT_MS };
