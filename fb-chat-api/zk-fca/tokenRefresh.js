"use strict";

/**
 * ZK FCA engine — session-token refresh (original ZK code, v2.8.3).
 *
 * Why: an established Facebook session stays alive longer when its
 * page tokens (fb_dtsg & friends) and cookies are periodically
 * refreshed, instead of sitting untouched until Facebook expires
 * them and the bot has to re-login (login churn is what trips
 * checkpoints — see zkCheckpointQuiet). Other FCA arrangements
 * keep a token-refresh loop for the same reason; this is ZK Bot's
 * own implementation of that general idea.
 *
 * Behaviour, while ZK FCA is logged in and listening:
 *   - a gentle timer (default every 30 minutes,
 *     config.antiSuspend.tokenRefreshMs overrides, 0 disables)
 *     re-fetches fb_dtsg through the existing multi-surface
 *     extraction path (login.refreshFbDtsg);
 *   - the refreshed appstate is persisted through the existing
 *     session-store mechanism (account.txt +
 *     database/zk-session-backups/latest.json) ONLY when the
 *     cookie set actually changed (one-way fingerprint compare);
 *   - refresh is skipped while checkpoint-quiet mode is active
 *     or while the MQTT listener is unhealthy — a flagged or
 *     half-dead session must not be poked;
 *   - single-flight (one refresh at a time), ±20% jitter so the
 *     cadence is not metronomic, and failures are classified
 *     (network/auth/checkpoint) with sanitized logs;
 *   - auth/checkpoint failures stop the timer and hand over to
 *     the existing recovery path via onSessionDead — this module
 *     never retries a dead session on its own.
 *
 * Lifecycle is owned by the caller (zk-fca/index.js): start() on
 * healthy listen, stop() on stop_listen / session-dead / explicit
 * stopListening. No timer outlives stop().
 *
 * SECURITY: cookie/token VALUES are never logged. Change
 * detection uses a one-way sha256 fingerprint (same construction
 * as zkCheckpointQuiet.appStateFingerprint, so the persisted
 * quiet state can be evaluated against the live cookie set).
 */

const crypto = require("crypto");
const path = require("path");

let zkErrors = null;
try {
	zkErrors = require("../src/zkErrors");
} catch (_) {
	zkErrors = null;
}

const DEFAULT_TOKEN_REFRESH_MS = 30 * 60 * 1000; // 30 minutes
const MIN_TOKEN_REFRESH_MS = 60 * 1000; // sanity floor for positive overrides
const JITTER_FRACTION = 0.2; // ±20%
// Cookie keys persisted to account.txt/backup — mirrors
// filterKeysAppState in bot/login/login.js so both writers keep
// the same session shape.
const PERSIST_KEYS = ["c_user", "xs", "datr", "fr", "sb", "i_user"];

/**
 * Resolve the refresh interval from config:
 * config.antiSuspend.tokenRefreshMs (ms). 0 disables; missing or
 * invalid values fall back to the 30-minute default; positive
 * values are floored at 60s so a typo cannot turn the refresher
 * into a hammer.
 */
function resolveTokenRefreshMs(config) {
	const cfg = config && typeof config === "object" ? config : {};
	const anti = cfg.antiSuspend && typeof cfg.antiSuspend === "object" ? cfg.antiSuspend : {};
	const raw = anti.tokenRefreshMs;
	if (raw === 0 || raw === "0") return 0;
	const value = Number(raw);
	if (!Number.isFinite(value) || value < 0) return DEFAULT_TOKEN_REFRESH_MS;
	if (value === 0) return 0;
	return Math.max(Math.round(value), MIN_TOKEN_REFRESH_MS);
}

/**
 * One-way fingerprint of an appState (sha256 over sorted
 * "key=value" pairs). Identical construction to
 * zkCheckpointQuiet.appStateFingerprint so quiet state written by
 * login.js can be evaluated against the live cookie set. Returns
 * null for an empty/unusable appState. Never logs values.
 */
function appStateFingerprint(appState) {
	if (!Array.isArray(appState) || appState.length === 0) return null;
	const pairs = appState
		.map((item) => {
			if (!item || typeof item !== "object") return null;
			const key = item.key || item.name;
			if (!key || item.value === undefined || item.value === null || item.value === "") return null;
			return `${String(key)}=${String(item.value)}`;
		})
		.filter(Boolean)
		.sort();
	if (!pairs.length) return null;
	return crypto.createHash("sha256").update(pairs.join(";")).digest("hex");
}

function classify(err) {
	if (err && err.zkErrorClass) {
		return { class: err.zkErrorClass, message: safeMessage(err) };
	}
	if (zkErrors && typeof zkErrors.classifyError === "function") {
		try {
			const c = zkErrors.classifyError(err);
			return { class: c.class || "unknown", message: safeMessage(err) };
		} catch (_) {
			/* fall through */
		}
	}
	return { class: "unknown", message: safeMessage(err) };
}

function safeMessage(err) {
	let text = String((err && (err.message || err.error)) || err || "unknown error");
	if (zkErrors && typeof zkErrors.redactSecrets === "function") {
		try {
			text = zkErrors.redactSecrets(text);
		} catch (_) {
			/* keep raw short text */
		}
	}
	return text.replace(/https?:\/\/\S+/gi, "[url]").replace(/\s+/g, " ").trim().slice(0, 160);
}

/** Sanitized one-line diagnostic logger (deps.log or npmlog). */
function makeDiagLogger(deps) {
	const injected = deps && deps.log;
	return function diag(line) {
		const text = `[ZK FCA] ${line} (ZK Bot)`;
		try {
			if (typeof injected === "function") injected(text);
			else if (injected && typeof injected.info === "function") injected.info("zk-fca", text);
			else require("npmlog").info("zk-fca", text);
		} catch (_) {
			/* diagnostics must never break the refresher */
		}
	};
}

/**
 * Default quiet-mode probe: true while checkpoint-quiet mode is
 * active for the CURRENT cookie set (persisted state in
 * database/zk-session-backups/checkpoint-quiet.json). Best-effort:
 * any failure means "not quiet" — the refresher's other guards
 * (healthy listener, classified failures) still apply.
 */
function defaultIsQuietActive(getAppState) {
	try {
		const quiet = require("../../bot/login/zkCheckpointQuiet");
		const state = quiet.readQuietState();
		if (!state) return false;
		const fingerprint = appStateFingerprint(getAppState());
		return quiet.evaluateQuietState(state, fingerprint).action === "quiet";
	} catch (_) {
		return false;
	}
}

/**
 * Default persistence: the existing session store (atomic writes
 * to account.txt + database/zk-session-backups/latest.json).
 * Returns the store's { accountWritten, backupWritten } result.
 */
function defaultPersistAppState(appState) {
	const store = require("../../bot/login/zkSessionStore");
	return store.persistAppState({
		accountFile: path.join(__dirname, "..", "..", "account.txt"),
		appState,
		filterFn: (items) => items.filter((item) => PERSIST_KEYS.includes(item.key))
	});
}

/**
 * Create the token refresher.
 *
 * Required deps:
 *   refreshDtsg()        -> Promise<boolean> (login.refreshFbDtsg;
 *                           throws classified auth/checkpoint/network)
 *   getAppState()        -> current appstate array
 * Optional deps:
 *   intervalMs           resolved interval (0 disables)
 *   config               used to resolve intervalMs when not given
 *   isListenerHealthy()  -> boolean (default: true)
 *   isQuietActive()      -> boolean (default: persisted quiet state)
 *   persistAppState(appState) -> { accountWritten, backupWritten }
 *   onSessionDead(classifiedErr)  recovery handover for auth/checkpoint
 *   log, setTimeoutFn, clearTimeoutFn, randomFn  (test seams)
 */
function createTokenRefresher(deps = {}) {
	const diag = makeDiagLogger(deps);
	const intervalMs = deps.intervalMs != null
		? resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: deps.intervalMs } })
		: resolveTokenRefreshMs(deps.config);
	const setTimeoutFn = typeof deps.setTimeoutFn === "function" ? deps.setTimeoutFn : setTimeout;
	const clearTimeoutFn = typeof deps.clearTimeoutFn === "function" ? deps.clearTimeoutFn : clearTimeout;
	const randomFn = typeof deps.randomFn === "function" ? deps.randomFn : Math.random;
	const refreshDtsg = typeof deps.refreshDtsg === "function" ? deps.refreshDtsg : async () => false;
	const getAppState = typeof deps.getAppState === "function" ? deps.getAppState : () => [];
	const isListenerHealthy = typeof deps.isListenerHealthy === "function" ? deps.isListenerHealthy : () => true;
	const isQuietActive = typeof deps.isQuietActive === "function"
		? deps.isQuietActive
		: () => defaultIsQuietActive(getAppState);
	const persistAppState = typeof deps.persistAppState === "function" ? deps.persistAppState : defaultPersistAppState;
	const onSessionDead = typeof deps.onSessionDead === "function" ? deps.onSessionDead : null;

	const state = {
		running: false,
		timer: null,
		inFlight: false,
		lastRefreshAt: null,
		lastResult: null,
		refreshCount: 0,
		persistCount: 0
	};

	function jitteredDelay() {
		const spread = intervalMs * JITTER_FRACTION;
		const offset = (randomFn() * 2 - 1) * spread;
		return Math.max(1000, Math.round(intervalMs + offset));
	}

	function scheduleNext() {
		if (!state.running || intervalMs === 0) return;
		clearTimer();
		const delay = jitteredDelay();
		state.timer = setTimeoutFn(() => {
			state.timer = null;
			refreshNow("timer").catch(() => {});
		}, delay);
		if (state.timer && typeof state.timer.unref === "function") state.timer.unref();
	}

	function clearTimer() {
		if (state.timer != null) {
			clearTimeoutFn(state.timer);
			state.timer = null;
		}
	}

	function start() {
		if (intervalMs === 0) {
			diag("token-refresh disabled (config.antiSuspend.tokenRefreshMs=0)");
			return false;
		}
		if (state.running) return true;
		state.running = true;
		diag(`token-refresh started intervalMs=${intervalMs}`);
		scheduleNext();
		return true;
	}

	function stop(reason) {
		const wasRunning = state.running;
		state.running = false;
		clearTimer();
		if (wasRunning) diag(`token-refresh stopped${reason ? ` reason=${reason}` : ""}`);
		return wasRunning;
	}

	/**
	 * Run one refresh cycle now. Resolves (never rejects) with a
	 * result object: { ok, skipped?, class?, persisted?, changed? }.
	 */
	async function refreshNow(reason = "manual") {
		if (intervalMs === 0) return { ok: false, skipped: "disabled" };
		if (!state.running && reason === "timer") return { ok: false, skipped: "stopped" };
		if (state.inFlight) return { ok: false, skipped: "in-flight" };

		let quiet = false;
		try {
			quiet = Boolean(isQuietActive());
		} catch (_) {
			quiet = false;
		}
		if (quiet) {
			diag("token-refresh skipped reason=checkpoint-quiet");
			state.lastResult = { ok: false, skipped: "quiet" };
			scheduleNext();
			return state.lastResult;
		}

		let healthy = false;
		try {
			healthy = Boolean(isListenerHealthy());
		} catch (_) {
			healthy = false;
		}
		if (!healthy) {
			diag("token-refresh skipped reason=listener-unhealthy");
			state.lastResult = { ok: false, skipped: "unhealthy" };
			scheduleNext();
			return state.lastResult;
		}

		state.inFlight = true;
		const beforeFingerprint = appStateFingerprint(getAppState());
		try {
			const found = await refreshDtsg();
			state.lastRefreshAt = Date.now();
			state.refreshCount += 1;
			const appState = getAppState();
			const afterFingerprint = appStateFingerprint(appState);
			const changed = Boolean(afterFingerprint) && afterFingerprint !== beforeFingerprint;
			let persisted = false;
			if (changed) {
				const result = persistAppState(appState) || {};
				persisted = Boolean(result.accountWritten || result.backupWritten);
				if (persisted) state.persistCount += 1;
				diag(
					`token-refresh ok dtsgFound=${found ? "yes" : "no"} cookieChanged=yes ` +
					`persisted=${persisted ? "yes" : "no"} account=${result.accountWritten ? "yes" : "no"} backup=${result.backupWritten ? "yes" : "no"}`
				);
			} else {
				diag(`token-refresh ok dtsgFound=${found ? "yes" : "no"} cookieChanged=no persisted=no`);
			}
			state.lastResult = { ok: true, changed, persisted, dtsgFound: Boolean(found) };
			return state.lastResult;
		} catch (err) {
			const classified = classify(err);
			state.lastRefreshAt = Date.now();
			diag(`token-refresh failed class=${classified.class} msg=${classified.message}`);
			state.lastResult = { ok: false, class: classified.class };
			if (classified.class === "auth" || classified.class === "checkpoint") {
				// Session is dead: stop poking it and hand over to
				// the existing recovery path (zkEngine -> zkRecovery,
				// which honours checkpoint-quiet mode).
				stop(`session-dead:${classified.class}`);
				if (onSessionDead) {
					const dead = new Error(classified.message);
					dead.zkErrorClass = classified.class;
					dead.zkSessionDead = true;
					try {
						onSessionDead(dead);
					} catch (_) {
						/* handover must never throw back into the timer */
					}
				}
			}
			return state.lastResult;
		} finally {
			state.inFlight = false;
			if (state.running) scheduleNext();
		}
	}

	function getState() {
		return {
			running: state.running,
			enabled: intervalMs !== 0,
			intervalMs,
			inFlight: state.inFlight,
			timerArmed: state.timer != null,
			lastRefreshAt: state.lastRefreshAt,
			lastResult: state.lastResult,
			refreshCount: state.refreshCount,
			persistCount: state.persistCount
		};
	}

	return { start, stop, refreshNow, getState };
}

module.exports = {
	createTokenRefresher,
	resolveTokenRefreshMs,
	appStateFingerprint,
	DEFAULT_TOKEN_REFRESH_MS,
	MIN_TOKEN_REFRESH_MS,
	PERSIST_KEYS
};
