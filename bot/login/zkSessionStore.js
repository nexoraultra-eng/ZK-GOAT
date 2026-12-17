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
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_BACKUP_FILE = path.join(__dirname, "..", "..", "database", "zk-session-backups", "latest.json");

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
 * Decide which session source boot should use.
 * Returns { source: "account"|"backup"|"none", appState, reason,
 * accountMtimeMs, backupMtimeMs }. `appState` is only populated
 * for the backup source (account parsing stays in login.js,
 * which owns the token/Netscape/credential formats).
 */
function chooseAppStateSource(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const accountFile = options.accountFile;
	const backupFile = options.backupFile || DEFAULT_BACKUP_FILE;

	const accountMtimeMs = accountFile ? statMtimeMs(accountFile, fsImpl) : null;
	const backupMtimeMs = statMtimeMs(backupFile, fsImpl);
	const backupText = backupMtimeMs !== null ? readText(backupFile, fsImpl) : null;
	const backupAppState = backupText !== null ? parseJsonAppState(backupText) : null;

	const accountText = accountFile && accountMtimeMs !== null ? readText(accountFile, fsImpl) : null;
	const account = accountText !== null
		? classifyAccountText(accountText)
		: { format: "empty", appState: null };

	if (backupAppState) {
		if (account.format === "empty" || account.format === "invalid")
			return { source: "backup", appState: backupAppState, reason: `account.txt is ${account.format}; session backup is valid`, accountMtimeMs, backupMtimeMs };
		if ((account.format === "json" || account.format === "cookie-string")
			&& backupMtimeMs !== null && accountMtimeMs !== null
			&& backupMtimeMs > accountMtimeMs)
			return { source: "backup", appState: backupAppState, reason: "session backup is newer than account.txt", accountMtimeMs, backupMtimeMs };
	}

	if (account.format === "empty" && !backupAppState)
		return { source: "none", appState: null, reason: "no account.txt session and no valid backup", accountMtimeMs, backupMtimeMs };

	return { source: "account", appState: null, reason: `account.txt (${account.format}) is authoritative`, accountMtimeMs, backupMtimeMs };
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

/**
 * Persist a refreshed appstate to account.txt AND the session
 * backup, both atomically. `filterFn` (login.js's
 * filterKeysAppState) decides which cookie keys are kept.
 * Returns { accountWritten, backupWritten } — never throws.
 */
function persistAppState(options = {}) {
	const fsImpl = options.fsImpl || fs;
	const accountFile = options.accountFile;
	const backupFile = options.backupFile || DEFAULT_BACKUP_FILE;
	const filterFn = typeof options.filterFn === "function" ? options.filterFn : (items) => items;
	const appState = normalizeAppState(filterFn(Array.isArray(options.appState) ? options.appState : []));
	if (!appState || !isStructurallyValidAppState(appState))
		return { accountWritten: false, backupWritten: false, reason: "appstate not structurally valid" };

	const content = JSON.stringify(appState, null, 2);
	let accountWritten = false;
	let backupWritten = false;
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
	return { accountWritten, backupWritten };
}

module.exports = {
	chooseAppStateSource,
	persistAppState,
	writeFileAtomicSync,
	isStructurallyValidAppState,
	normalizeAppState,
	parseJsonAppState,
	parseCookieStringAppState,
	classifyAccountText,
	DEFAULT_BACKUP_FILE
};
