"use strict";

/**
 * ZK Bot v2.4.0 — session status tracker (by ZK Zihad).
 *
 * One place that knows what the Facebook session is doing, so
 * /uptime (and the dashboard/guard command) can tell external
 * monitors the truth instead of a bare success/error:
 *
 *   statusAccountBot: "online" | "checkpoint" | "recovery" |
 *                     "can't login"
 *   sessionState:     finer detail ("starting", "live",
 *                     "session-dead", "block-spam", ...)
 *   nextRetryAt:      ISO time of the next scheduled login
 *                     attempt, or null when online/unknown
 *
 * login.js drives the transitions; healthServer/dashboard only
 * read. The tracker also mirrors the coarse value into
 * global.statusAccountBot for legacy readers (autoUptime,
 * guard command). No cookie/credential values ever pass through
 * here — states, classes and timestamps only.
 */

const STATUS_ONLINE = "online";
const STATUS_CHECKPOINT = "checkpoint";
const STATUS_RECOVERY = "recovery";
const STATUS_CANT_LOGIN = "can't login";

function createSessionStatusTracker(options = {}) {
	const now = typeof options.now === "function" ? options.now : Date.now;
	const mirror = typeof options.mirror === "function" ? options.mirror : null;

	let statusAccountBot = STATUS_RECOVERY;
	let sessionState = "starting";
	let errorClass = null;
	let nextRetryAtMs = null;
	let credentialPausedUntilMs = null;
	let updatedAtMs = now();

	function apply(nextStatus, nextState, opts = {}) {
		statusAccountBot = nextStatus;
		sessionState = nextState || nextStatus;
		errorClass = opts.errorClass !== undefined ? opts.errorClass : errorClass;
		nextRetryAtMs = opts.nextRetryAtMs !== undefined ? opts.nextRetryAtMs : nextRetryAtMs;
		if (opts.credentialPausedUntilMs !== undefined)
			credentialPausedUntilMs = opts.credentialPausedUntilMs;
		updatedAtMs = now();
		if (mirror) {
			try { mirror(statusAccountBot); } catch (_) { /* mirror must never break status */ }
		}
		return getStatus();
	}

	function setOnline(opts = {}) {
		return apply(STATUS_ONLINE, opts.sessionState || "live", {
			errorClass: null,
			nextRetryAtMs: null,
			credentialPausedUntilMs: opts.credentialPausedUntilMs !== undefined ? opts.credentialPausedUntilMs : null
		});
	}

	function setCheckpoint(opts = {}) {
		return apply(STATUS_CHECKPOINT, opts.sessionState || "checkpoint", {
			errorClass: opts.errorClass || "checkpoint",
			nextRetryAtMs: opts.nextRetryAtMs !== undefined ? opts.nextRetryAtMs : nextRetryAtMs,
			credentialPausedUntilMs: opts.credentialPausedUntilMs
		});
	}

	function setRecovery(opts = {}) {
		return apply(STATUS_RECOVERY, opts.sessionState || "session-dead", {
			errorClass: opts.errorClass !== undefined ? opts.errorClass : errorClass,
			nextRetryAtMs: opts.nextRetryAtMs !== undefined ? opts.nextRetryAtMs : nextRetryAtMs,
			credentialPausedUntilMs: opts.credentialPausedUntilMs
		});
	}

	function setCantLogin(opts = {}) {
		return apply(STATUS_CANT_LOGIN, opts.sessionState || "can't login", {
			errorClass: opts.errorClass !== undefined ? opts.errorClass : errorClass,
			nextRetryAtMs: opts.nextRetryAtMs !== undefined ? opts.nextRetryAtMs : nextRetryAtMs,
			credentialPausedUntilMs: opts.credentialPausedUntilMs
		});
	}

	/** Session-dead with a known class: checkpoint stays visible as checkpoint. */
	function setSessionDead(errorClassValue, opts = {}) {
		if (errorClassValue === "checkpoint")
			return setCheckpoint({ ...opts, errorClass: "checkpoint" });
		return setRecovery({ ...opts, errorClass: errorClassValue || "auth" });
	}

	function setNextRetryAt(nextRetryAtMsValue) {
		nextRetryAtMs = nextRetryAtMsValue != null ? nextRetryAtMsValue : null;
		updatedAtMs = now();
		return getStatus();
	}

	function setCredentialPausedUntil(pausedUntilMs) {
		credentialPausedUntilMs = pausedUntilMs != null ? pausedUntilMs : null;
		updatedAtMs = now();
		return getStatus();
	}

	function getStatus() {
		const t = now();
		const retryInSeconds = nextRetryAtMs != null
			? Math.max(0, Math.round((nextRetryAtMs - t) / 1000))
			: null;
		return {
			statusAccountBot,
			sessionState,
			errorClass,
			nextRetryAt: nextRetryAtMs != null ? new Date(nextRetryAtMs).toISOString() : null,
			retryInSeconds,
			credentialPausedUntil: credentialPausedUntilMs != null && credentialPausedUntilMs > t
				? new Date(credentialPausedUntilMs).toISOString()
				: null,
			updatedAt: new Date(updatedAtMs).toISOString()
		};
	}

	return {
		setOnline,
		setCheckpoint,
		setRecovery,
		setCantLogin,
		setSessionDead,
		setNextRetryAt,
		setCredentialPausedUntil,
		getStatus
	};
}

module.exports = {
	createSessionStatusTracker,
	STATUS_ONLINE,
	STATUS_CHECKPOINT,
	STATUS_RECOVERY,
	STATUS_CANT_LOGIN
};
