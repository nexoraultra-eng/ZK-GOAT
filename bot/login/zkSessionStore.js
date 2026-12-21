"use strict";

/**
 * ZK Bot v2.4.0 — session persistence (by ZK Zihad).
 *
 * Problem: every process restart re-ran a full Facebook login
 * from whatever account.txt shipped in the image, even when the
 * previous run had already refreshed the fbstate. Repeated
 * logins from a datacenter IP are exactly what trips Facebook's
 * login_blocked/checkpoint defences.
 *
 * Fix: every refreshed appstate is written atomically (temp file
 * + rename, so a crash mid-write cannot corrupt the session) to
 * BOTH account.txt and database/zk-session-backups/latest.json.
 * On boot, the fresher structurally-valid source wins:
 *
 *   - backup valid + account.txt missing/invalid  -> backup
 *   - both valid + backup newer (mtime)           -> backup
 *   - otherwise                                   -> account.txt
 *
 * account.txt formats other than JSON appstate / cookie string
 * (EAAAA token, email+password lines, Netscape) always win over
 * the backup — those are deliberate operator choices the store
 * must not second-guess. When FB_COOKIE is set, zkEnv.js rewrites
 * account.txt at boot, so the env cookie stays authoritative.
 *
 * Honest limit: on hosts with ephemeral disks (Render free),
 * deploys/restarts reset the filesystem to the image, so the
 * backup only survives within one instance life there. On VPS /
 * local / Docker-volume hosts it persists across restarts and
 * the bot reuses the freshest session instead of re-logging in.
 *
 * Cookie values are written to the session files only — this
 * module never logs them (callers log source + reason only).
 *
 * v2.9.28 anti-suspension hardening:
 *   - the refreshed session is also written to
 *     account.session.json next to account.txt
 *     ({ savedAt, appState, loginHistory }), gitignored, file
 *     mode 0600 where the OS supports it. On boot a valid
 *     session file NEWER than account.txt wins over both
 *     account.txt and the database backup; a dead/invalid
 *     session file falls back to the older rules unchanged.
 *   - loginHistory records every full login attempt
 *     ({ at, kind }) inside the session file, so login
 *     frequency survives restarts: boot logs the 24h count
 *     and the recovery hourly cap is seeded from it — a
 *     restart loop can no longer reset the login budget.
 *   - a runtime persister (login.js) rewrites the session
 *     file whenever the live cookie set changes (Set-Cookie
 *     refresh of xs/fr/...), so a warm session is what a
 *     restart reuses — not a cold re-login.
 */

const fs = require("fs");
const path = require("path");
// v3.2.3: the continuation kind name lives in the budget
// module (pure helpers, no cycle: the budget never requires
// the store).
const zkLoginBudget = require("./zkLoginBudget.js");

const DEFAULT_BACKUP_FILE = path.join(__dirname, "..", "..", "database", "zk-session-backups", "latest.json");
const DEFAULT_SESSION_FILE = path.join(__dirname, "..", "..", "account.session.json");
const LOGIN_HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
const LOGIN_HISTORY_MAX_ENTRIES = 200;

function normalizeAppState(appState) {
	if (!Array.isArray(appState))
		return null;
	const normalized = appState
		.map(item => {
			if (!item || typeof item !== "object")
				return null;
			const key = item.key || item.name;
			const value = item.value;
			if (!key || value === undefined || value === null || value === "")
				return null;
			return { ...item, key: String(key), value: String(value) };
		})
		.filter(Boolean);
	return normalized.length ? normalized : null;
}

/** Structural validity: a session Facebook could plausibly accept. */
function isStructurallyValidAppState(appState) {
	const normalized = normalizeAppState(appState);
	if (!normalized)
		return false;
	const keys = new Set(normalized.map(item => item.key));
	return keys.has("c_user") && keys.has("xs");
}

/** Parse a JSON appstate (array of {key,value} or {name,value}). */
function parseJsonAppState(text) {
	try {
		const parsed = JSON.parse(String(text || "").trim());
		const normalized = normalizeAppState(parsed);
		return normalized && isStructurallyValidAppState(normalized) ? normalized : null;
	} catch (_) {
		return null;
	}
}

/** Parse a "c_user=...; xs=...; ..." cookie string into appstate items. */
function parseCookieStringAppState(text) {
	const trimmed = String(text || "").trim();
	if (!/^(?:\s*\w+\s*=\s*[^;]*;?)+$/.test(trimmed) || !trimmed.includes("="))
		return null;
	const items = trimmed.split(";")
		.map(part => {
			const eq = part.indexOf("=");
			if (eq < 0)
				return null;
			const key = part.slice(0, eq).trim();
			const value = part.slice(eq + 1).trim();
			return key && value ? { key, value } : null;
		})
		.filter(Boolean);
	return isStructurallyValidAppState(items) ? items : null;
}

/**
 * Classify account.txt content for source selection.
 * Returns { format, appState } where format is one of
 * "json" | "cookie-string" | "other" | "invalid" | "empty".
 * "other" (token / credentials / Netscape) is operator-chosen
 * and always wins over the backup.
 */
function classifyAccountText(text) {
	const trimmed = String(text || "").trim();
	if (!trimmed)
		return { format: "empty", appState: null };
	if (trimmed.startsWith("EAAAA"))
		return { format: "other", appState: null };
	const json = parseJsonAppState(trimmed);
	if (json)
		return { format: "json", appState: json };
	if (trimmed.startsWith("[") || trimmed.startsWith("{"))
		return { format: "invalid", appState: null };
	const cookieString = parseCookieStringAppState(trimmed);
	if (cookieString)
		return { format: "cookie-string", appState: cookieString };
	// Netscape cookie files and email/password line formats:
	// deliberate operator formats — never overridden by backup.
	if (trimmed.includes("\t") || /^[^\s;]+$/.test(trimmed.split("\n")[0].trim()))
		return { format: "other", appState: null };
	return { format: "invalid", appState: null };
}

function statMtimeMs(file, fsImpl) {
	try {
		return fsImpl.statSync(file).mtimeMs;
	} catch (_) {
		return null;
	}
}

function readText(file, fsImpl) {
	try {
		return fsImpl.readFileSync(file, "utf8");
	} catch (_) {
		return null;
	}
}

/**
 * Parse account.session.json content. Returns
 * { savedAtMs, appState, loginHistory } or null when the file
 * is missing/unparseable/structurally dead. loginHistory is
 * sanitized to [{ at, kind }] with finite timestamps.
 */
function parseSessionFile(text) {
	try {
		const parsed = JSON.parse(String(text || "").trim());
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
			return null;
		const appState = normalizeAppState(parsed.appState);
		if (!appState || !isStructurallyValidAppState(appState))
			return null;
		const savedAtMs = Number.isFinite(parsed.savedAt) ? parsed.savedAt : null;
		const loginHistory = (Array.isArray(parsed.loginHistory) ? parsed.loginHistory : [])
			.map(entry => {
				if (!entry || typeof entry !== "object") return null;
				const at = Number(entry.at);
				if (!Number.isFinite(at) || at <= 0) return null;
				// v2.9.90: keep the one-way cookie fingerprint (hash
				// only) so the login budget can tell a fresh cookie
				// from the same cookie retried.
				const fingerprint = typeof entry.fingerprint === "string" && /^[0-9a-f]{16,128}$/i.test(entry.fingerprint)
					? entry.fingerprint
					: null;
				return { at, kind: typeof entry.kind === "string" ? entry.kind : "login", ...(fingerprint ? { fingerprint } : {}) };
			})
			.filter(Boolean)
			.sort((a, b) => a.at - b.at)
			.slice(-LOGIN_HISTORY_MAX_ENTRIES);
		return { savedAtMs, appState, loginHistory };
	} catch (_) {
		return null;
	}
}

/** Read + parse the session file (null when absent/dead). */
function readSessionFile(sessionFile, fsImpl) {
	const impl = fsImpl || fs;
	const file = sessionFile || DEFAULT_SESSION_FILE;
	const text = readText(file, impl);
	if (text === null) return null;
	const parsed = parseSessionFile(text);
	if (!parsed) return null;
	return { ...parsed, mtimeMs: statMtimeMs(file, impl) };
}

/** Login attempts inside the window ending at `nowMs`. */
function loginsInWindow(loginHistory, windowMs, nowMs) {
	const list = Array.isArray(loginHistory) ? loginHistory : [];
	const t = Number.isFinite(nowMs) ? nowMs : Date.now();
	const window = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : LOGIN_HISTORY_WINDOW_MS;
	return list.filter(entry => entry && Number.isFinite(entry.at) && t - entry.at < window);
}

/**
 * Decide which session source boot should use.
 * Returns { source: "session"|"account"|"backup"|"none",
 * appState, reason, accountMtimeMs, backupMtimeMs,
 * sessionMtimeMs, loginHistory }. `appState` is only populated
 * for the session/backup sources (account parsing stays in
 * login.js, which owns the token/Netscape/credential formats).
 *
 * v2.9.28: a structurally valid account.session.json newer
 * than account.txt wins — it holds the warm session the
 * previous run refreshed via Set-Cookie, so boot reuses it
 * instead of cold-logging-in from the exported cookie. A
 * dead/invalid session file is ignored (fallback to the
 * pre-existing backup/account rules). Operator formats in
 * account.txt (token / credentials / Netscape) still always
 * win: they are deliberate choices the store must not
 * second-guess.
 */
function chooseAppStateSource(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const accountFile = options.accountFile;
	const backupFile = options.backupFile || DEFAULT_BACKUP_FILE;
	const sessionFile = options.sessionFile || DEFAULT_SESSION_FILE;

	const accountMtimeMs = accountFile ? statMtimeMs(accountFile, fsImpl) : null;
	const backupMtimeMs = statMtimeMs(backupFile, fsImpl);
	const backupText = backupMtimeMs !== null ? readText(backupFile, fsImpl) : null;
	const backupAppState = backupText !== null ? parseJsonAppState(backupText) : null;
	const session = readSessionFile(sessionFile, fsImpl);
	const sessionMtimeMs = session ? session.mtimeMs : statMtimeMs(sessionFile, fsImpl);
	const loginHistory = session ? session.loginHistory : [];

	const accountText = accountFile && accountMtimeMs !== null ? readText(accountFile, fsImpl) : null;
	const account = accountText !== null
		? classifyAccountText(accountText)
		: { format: "empty", appState: null };

	if (session && account.format !== "other") {
		const sessionNewerThanAccount = accountMtimeMs === null
			|| (sessionMtimeMs !== null && sessionMtimeMs > accountMtimeMs);
		if (account.format === "empty" || account.format === "invalid" || sessionNewerThanAccount)
			return { source: "session", appState: session.appState, reason: "warm session file (account.session.json) is valid and newer than account.txt", accountMtimeMs, backupMtimeMs, sessionMtimeMs, loginHistory };
	}

	if (backupAppState) {
		if (account.format === "empty" || account.format === "invalid")
			return { source: "backup", appState: backupAppState, reason: `account.txt is ${account.format}; session backup is valid`, accountMtimeMs, backupMtimeMs, sessionMtimeMs, loginHistory };
		if ((account.format === "json" || account.format === "cookie-string")
			&& backupMtimeMs !== null && accountMtimeMs !== null
			&& backupMtimeMs > accountMtimeMs)
			return { source: "backup", appState: backupAppState, reason: "session backup is newer than account.txt", accountMtimeMs, backupMtimeMs, sessionMtimeMs, loginHistory };
	}

	if (account.format === "empty" && !backupAppState && !session)
		return { source: "none", appState: null, reason: "no account.txt session, no warm session file and no valid backup", accountMtimeMs, backupMtimeMs, sessionMtimeMs, loginHistory };

	return { source: "account", appState: null, reason: `account.txt (${account.format}) is authoritative`, accountMtimeMs, backupMtimeMs, sessionMtimeMs, loginHistory };
}

/** Atomic write: temp file in the same directory + rename. */
function writeFileAtomicSync(file, content, fsImpl) {
	const impl = fsImpl || fs;
	const dir = path.dirname(file);
	impl.mkdirSync(dir, { recursive: true });
	const tmpFile = `${file}.tmp-${process.pid}-${Date.now()}`;
	impl.writeFileSync(tmpFile, content);
	impl.renameSync(tmpFile, file);
}

/** Atomic write with owner-only permissions (session files hold cookies). */
function writeSessionFileAtomicSync(file, content, fsImpl) {
	const impl = fsImpl || fs;
	writeFileAtomicSync(file, content, impl);
	try {
		if (typeof impl.chmodSync === "function") impl.chmodSync(file, 0o600);
	} catch (_) { /* permissions are best-effort (e.g. Windows) */ }
}

function serializeSessionFile(appState, loginHistory, nowMs) {
	return JSON.stringify({
		savedAt: Number.isFinite(nowMs) ? nowMs : Date.now(),
		appState,
		loginHistory: (Array.isArray(loginHistory) ? loginHistory : []).slice(-LOGIN_HISTORY_MAX_ENTRIES)
	}, null, 2);
}

/**
 * Persist a refreshed appstate to account.txt, the session
 * backup AND account.session.json, all atomically. The
 * session file preserves the login history recorded so far.
 * `filterFn` (login.js's filterKeysAppState) decides which
 * cookie keys are kept. Returns
 * { accountWritten, backupWritten, sessionWritten } — never
 * throws.
 */
function persistAppState(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const accountFile = options.accountFile;
	const backupFile = options.backupFile || DEFAULT_BACKUP_FILE;
	const sessionFile = options.sessionFile || DEFAULT_SESSION_FILE;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const filterFn = typeof options.filterFn === "function" ? options.filterFn : (items) => items;
	const appState = normalizeAppState(filterFn(Array.isArray(options.appState) ? options.appState : []));
	if (!appState || !isStructurallyValidAppState(appState))
		return { accountWritten: false, backupWritten: false, sessionWritten: false, reason: "appstate not structurally valid" };

	const content = JSON.stringify(appState, null, 2);
	let accountWritten = false;
	let backupWritten = false;
	let sessionWritten = false;
	if (accountFile) {
		try {
			writeFileAtomicSync(accountFile, content, fsImpl);
			accountWritten = true;
		} catch (_) { /* reported via return value */ }
	}
	try {
		writeFileAtomicSync(backupFile, content, fsImpl);
		backupWritten = true;
	} catch (_) { /* reported via return value */ }
	try {
		const existing = readSessionFile(sessionFile, fsImpl);
		const history = mergeLoginHistory(existing ? existing.loginHistory : [], pendingLoginHistory, nowMs);
		writeSessionFileAtomicSync(sessionFile, serializeSessionFile(appState, history, nowMs), fsImpl);
		sessionWritten = true;
	} catch (_) { /* reported via return value */ }
	return { accountWritten, backupWritten, sessionWritten };
}

/** Merge two histories, dedupe identical (at, kind), prune to 24h. */
function mergeLoginHistory(a, b, nowMs) {
	const seen = new Set();
	const merged = [];
	for (const entry of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
		if (!entry || !Number.isFinite(entry.at)) continue;
		const key = `${entry.at}|${entry.kind || "login"}|${entry.fingerprint || ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push({ at: entry.at, kind: entry.kind || "login", ...(entry.fingerprint ? { fingerprint: entry.fingerprint } : {}) });
	}
	return loginsInWindow(merged.sort((x, y) => x.at - y.at), LOGIN_HISTORY_WINDOW_MS, nowMs)
		.slice(-LOGIN_HISTORY_MAX_ENTRIES);
}

/**
 * Record one full login attempt in the session file's login
 * history (kind: "boot" | "relogin" | "credential" | ...).
 * Keeps the stored appState untouched; creates a history-only
 * record when no valid session exists yet is NOT possible
 * (the file requires a valid appState), so when there is no
 * session file yet the attempt is kept in a sidecar-free way:
 * the history is returned for in-process use and persisted on
 * the next persistAppState via `pendingLoginHistory`.
 * Returns { recorded, loginHistory, last24h, lastHour }.
 */
let pendingLoginHistory = [];
function recordLoginAttempt(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const sessionFile = options.sessionFile || DEFAULT_SESSION_FILE;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const kind = typeof options.kind === "string" && options.kind ? options.kind : "login";
	// v3.2.3: a warm-session continuation is NOT a full
	// login — recording it spent the 1-per-6h budget on
	// every deploy and (via the mirror) deferred the next
	// boot's living session for hours. Continuations leave
	// the budget history byte-for-byte unchanged; only cold
	// logins, credential logins and auth-refused
	// continuations (kind "session-refused") are recorded.
	if (zkLoginBudget.isSessionContinuationKind(kind)) {
		const loginHistory = getLoginHistory({ fsImpl, sessionFile, nowMs });
		return {
			recorded: false,
			loginHistory,
			last24h: loginHistory.length,
			lastHour: loginsInWindow(loginHistory, 60 * 60 * 1000, nowMs).length,
			lastBudgetWindow: loginsInWindow(loginHistory, 6 * 60 * 60 * 1000, nowMs).length
		};
	}
	// v2.9.90: one-way cookie fingerprint for the login budget
	// (hash only — values are never stored or logged).
	const fingerprint = typeof options.fingerprint === "string" && /^[0-9a-f]{16,128}$/i.test(options.fingerprint)
		? options.fingerprint
		: null;

	const existing = readSessionFile(sessionFile, fsImpl);
	const base = existing ? existing.loginHistory : pendingLoginHistory;
	const loginHistory = loginsInWindow([...base, { at: nowMs, kind, ...(fingerprint ? { fingerprint } : {}) }], LOGIN_HISTORY_WINDOW_MS, nowMs)
		.slice(-LOGIN_HISTORY_MAX_ENTRIES);
	pendingLoginHistory = loginHistory;

	let recorded = false;
	if (existing) {
		try {
			writeSessionFileAtomicSync(sessionFile, serializeSessionFile(existing.appState, loginHistory, existing.savedAtMs || nowMs), fsImpl);
			recorded = true;
		} catch (_) { /* in-process history still counts */ }
	}
	return {
		recorded,
		loginHistory,
		last24h: loginHistory.length,
		lastHour: loginsInWindow(loginHistory, 60 * 60 * 1000, nowMs).length,
		// v3.0.0: attempts inside the 6h login-budget window.
		lastBudgetWindow: loginsInWindow(loginHistory, 6 * 60 * 60 * 1000, nowMs).length
	};
}

/** Login history known to this process (file + pending), pruned to 24h. */
function getLoginHistory(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const sessionFile = options.sessionFile || DEFAULT_SESSION_FILE;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	const existing = readSessionFile(sessionFile, fsImpl);
	return mergeLoginHistory(existing ? existing.loginHistory : [], pendingLoginHistory, nowMs);
}

module.exports = {
	chooseAppStateSource,
	persistAppState,
	recordLoginAttempt,
	getLoginHistory,
	mergeLoginHistory,
	loginsInWindow,
	readSessionFile,
	parseSessionFile,
	writeFileAtomicSync,
	writeSessionFileAtomicSync,
	isStructurallyValidAppState,
	normalizeAppState,
	parseJsonAppState,
	parseCookieStringAppState,
	classifyAccountText,
	DEFAULT_BACKUP_FILE,
	DEFAULT_SESSION_FILE,
	LOGIN_HISTORY_WINDOW_MS
};
