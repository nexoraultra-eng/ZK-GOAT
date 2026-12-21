"use strict";

/**
 * ZK Bot v3.0.0 — warm-session persistence across deploys
 * (by ZK Zihad).
 *
 * Problem: Render's ephemeral disk wipes account.session.json
 * on every deploy, so each deploy cold-logs-in from
 * account.txt. Three deploys on 2026-12-21 checkpointed the
 * day-old bot account at 10:34 +06 — login churn is the
 * trigger this round exists to remove.
 *
 * Fix: the warm session file (appState + loginHistory) is
 * mirrored to a PRIVATE GitHub repo through the Contents API
 * (the same pattern the ZK GoatStore data repo uses):
 *
 *   - ZK_SESSION_GITHUB_TOKEN (fine-grained PAT, Contents
 *     read/write on the session repo only) enables the mirror.
 *     Without it, everything stays local exactly as before.
 *   - ZK_SESSION_REPO (default "ventronai/zk-goatstore-data",
 *     ZK Zihad's private data repo) and ZK_SESSION_PATH
 *     (default "session/account.session.json").
 *   - ZK_SESSION_KEY: when set, the payload is AES-256-GCM
 *     encrypted with a key derived via SHA-256 from the env
 *     value before it leaves the process (recommended). When
 *     unset, the payload is stored as plain JSON — the repo
 *     is private and account.txt already lives in the private
 *     bot repo, but encryption is still the safer default
 *     once the key is set. Either way values are NEVER
 *     logged: logs carry only savedAt/enc/source facts.
 *
 * Boot: restoreRemoteSession() runs before the local source
 * choice; a structurally valid remote session NEWER than the
 * local session file (by savedAt) is written to
 * account.session.json atomically, so the existing warm-
 * session logic (chooseAppStateSource + live probe + login
 * budget) decides from there. The mirrored loginHistory
 * means the 1-per-6h login budget now counts across deploys,
 * not just within one instance life.
 *
 * Push: after every local session persist, pushRemoteSession
 * mirrors the freshest local file (change-only via a SHA-256
 * fingerprint of the serialized payload, min 60s between
 * pushes). All failures are best-effort: a GitHub outage
 * never disturbs the Facebook session.
 *
 * Honest limit: this removes deploy-driven cold logins. It
 * does not change the datacenter IP or the account's age —
 * Facebook can still checkpoint a young account on a server
 * IP. Fewer deploys remains part of the defence.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zkSessionStore = require("./zkSessionStore.js");

const DEFAULT_REPO = "ventronai/zk-goatstore-data";
const DEFAULT_REMOTE_PATH = "session/account.session.json";
const ENVELOPE_VERSION = 1;
const PUSH_MIN_GAP_MS = 60 * 1000;

function remoteConfig(env = process.env) {
	const token = String(env.ZK_SESSION_GITHUB_TOKEN || "").trim();
	if (!token)
		return null;
	return {
		token,
		repo: String(env.ZK_SESSION_REPO || DEFAULT_REPO).trim() || DEFAULT_REPO,
		remotePath: String(env.ZK_SESSION_PATH || DEFAULT_REMOTE_PATH).trim() || DEFAULT_REMOTE_PATH,
		branch: String(env.ZK_SESSION_BRANCH || "main").trim() || "main",
		keyMaterial: String(env.ZK_SESSION_KEY || "")
	};
}

function deriveKey(keyMaterial) {
	return crypto.createHash("sha256").update(String(keyMaterial), "utf8").digest();
}

/**
 * Serialize a session payload ({ savedAt, appState,
 * loginHistory } object) into the remote envelope JSON text.
 * Encrypted when keyMaterial is non-empty.
 */
function encodeRemoteSession(sessionObject, keyMaterial, randomBytesFn) {
	const plaintext = JSON.stringify(sessionObject);
	const savedAt = Number.isFinite(sessionObject && sessionObject.savedAt) ? sessionObject.savedAt : Date.now();
	if (!keyMaterial)
		return JSON.stringify({ v: ENVELOPE_VERSION, enc: "none", savedAt, data: sessionObject });
	const rand = typeof randomBytesFn === "function" ? randomBytesFn : crypto.randomBytes;
	const iv = rand(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(keyMaterial), iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return JSON.stringify({
		v: ENVELOPE_VERSION,
		enc: "aes-256-gcm",
		savedAt,
		iv: iv.toString("base64"),
		tag: tag.toString("base64"),
		data: ciphertext.toString("base64")
	});
}

/** Inverse of encodeRemoteSession. Returns the session object or null. */
function decodeRemoteSession(envelopeText, keyMaterial) {
	try {
		const envelope = JSON.parse(String(envelopeText || ""));
		if (!envelope || envelope.v !== ENVELOPE_VERSION)
			return null;
		if (envelope.enc === "none")
			return envelope.data && typeof envelope.data === "object" ? envelope.data : null;
		if (envelope.enc === "aes-256-gcm") {
			if (!keyMaterial)
				return null;
			const decipher = crypto.createDecipheriv(
				"aes-256-gcm",
				deriveKey(keyMaterial),
				Buffer.from(String(envelope.iv || ""), "base64")
			);
			decipher.setAuthTag(Buffer.from(String(envelope.tag || ""), "base64"));
			const plaintext = Buffer.concat([
				decipher.update(Buffer.from(String(envelope.data || ""), "base64")),
				decipher.final()
			]).toString("utf8");
			const parsed = JSON.parse(plaintext);
			return parsed && typeof parsed === "object" ? parsed : null;
		}
		return null;
	} catch (_) {
		return null;
	}
}

function contentsUrl(cfg) {
	return `https://api.github.com/repos/${cfg.repo}/contents/${cfg.remotePath.split("/").map(encodeURIComponent).join("/")}`;
}

function githubHeaders(cfg) {
	return {
		Authorization: `Bearer ${cfg.token}`,
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "ZK-Bot-session-mirror"
	};
}

/** GET the remote envelope. Returns { text, sha } or null (missing/error). */
async function fetchRemoteEnvelope(cfg, fetchFn) {
	const doFetch = typeof fetchFn === "function" ? fetchFn : fetch;
	const res = await doFetch(`${contentsUrl(cfg)}?ref=${encodeURIComponent(cfg.branch)}`, { headers: githubHeaders(cfg) });
	if (!res || res.status === 404)
		return null;
	if (!res.ok)
		throw new Error(`github contents GET http=${res.status}`);
	const body = await res.json();
	const text = Buffer.from(String(body.content || "").replace(/\n/g, ""), "base64").toString("utf8");
	return { text, sha: body.sha || null };
}

/** PUT the remote envelope (create or update). Returns true on success. */
async function putRemoteEnvelope(cfg, envelopeText, sha, fetchFn) {
	const doFetch = typeof fetchFn === "function" ? fetchFn : fetch;
	const payload = {
		message: "zk session mirror update",
		content: Buffer.from(envelopeText, "utf8").toString("base64"),
		branch: cfg.branch
	};
	if (sha)
		payload.sha = sha;
	const res = await doFetch(contentsUrl(cfg), {
		method: "PUT",
		headers: { ...githubHeaders(cfg), "Content-Type": "application/json" },
		body: JSON.stringify(payload)
	});
	if (!res || !res.ok)
		throw new Error(`github contents PUT http=${res ? res.status : "none"}`);
	return true;
}

/**
 * Boot restore: fetch the remote session and, when it is
 * structurally valid and newer than the local session file,
 * write it locally (atomic, 0600). Returns
 * { restored, reason, savedAtMs?, enc? } — never throws,
 * never logs values.
 */
async function restoreRemoteSession(options = {}) {
	const cfg = options.config !== undefined ? options.config : remoteConfig(options.env);
	if (!cfg)
		return { restored: false, reason: "no-token" };
	const sessionFile = options.sessionFile || zkSessionStore.DEFAULT_SESSION_FILE;
	const fsImpl = options.fsImpl || fs;
	try {
		const remote = await fetchRemoteEnvelope(cfg, options.fetchFn);
		if (!remote)
			return { restored: false, reason: "remote-missing" };
		const sessionObject = decodeRemoteSession(remote.text, cfg.keyMaterial);
		if (!sessionObject)
			return { restored: false, reason: "decode-failed" };
		const parsed = zkSessionStore.parseSessionFile(JSON.stringify(sessionObject));
		if (!parsed)
			return { restored: false, reason: "remote-invalid" };
		const local = zkSessionStore.readSessionFile(sessionFile, fsImpl);
		const localSavedAt = local && Number.isFinite(local.savedAtMs) ? local.savedAtMs : null;
		const remoteSavedAt = Number.isFinite(parsed.savedAtMs) ? parsed.savedAtMs : null;
		if (local && localSavedAt !== null && remoteSavedAt !== null && remoteSavedAt <= localSavedAt)
			return { restored: false, reason: "local-newer", savedAtMs: localSavedAt };
		// Merge login histories so a restore can never rewind
		// the login budget.
		const mergedHistory = zkSessionStore.mergeLoginHistory(
			parsed.loginHistory,
			local ? local.loginHistory : [],
			Date.now()
		);
		const text = JSON.stringify({
			savedAt: remoteSavedAt || Date.now(),
			appState: parsed.appState,
			loginHistory: mergedHistory
		}, null, 2);
		zkSessionStore.writeSessionFileAtomicSync(sessionFile, text, fsImpl);
		let enc = "none";
		try { enc = JSON.parse(remote.text).enc || "none"; } catch (_) { /* keep default */ }
		return { restored: true, reason: "remote-newer", savedAtMs: remoteSavedAt, enc };
	} catch (err) {
		return { restored: false, reason: `error:${String(err && err.message || err).slice(0, 80)}` };
	}
}

let lastPushFingerprint = null;
let lastPushAtMs = 0;

/**
 * Mirror the local session file to the remote repo.
 * Change-only (payload fingerprint) with a 60s minimum gap.
 * Returns { pushed, reason } — never throws.
 */
async function pushRemoteSession(options = {}) {
	const cfg = options.config !== undefined ? options.config : remoteConfig(options.env);
	if (!cfg)
		return { pushed: false, reason: "no-token" };
	const sessionFile = options.sessionFile || zkSessionStore.DEFAULT_SESSION_FILE;
	const fsImpl = options.fsImpl || fs;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	try {
		const local = zkSessionStore.readSessionFile(sessionFile, fsImpl);
		if (!local)
			return { pushed: false, reason: "no-local-session" };
		const sessionObject = {
			savedAt: Number.isFinite(local.savedAtMs) ? local.savedAtMs : nowMs,
			appState: local.appState,
			loginHistory: local.loginHistory
		};
		const fingerprint = crypto.createHash("sha256").update(JSON.stringify(sessionObject)).digest("hex");
		if (fingerprint === lastPushFingerprint)
			return { pushed: false, reason: "unchanged" };
		if (nowMs - lastPushAtMs < PUSH_MIN_GAP_MS && lastPushFingerprint !== null)
			return { pushed: false, reason: "throttled" };
		const envelopeText = encodeRemoteSession(sessionObject, cfg.keyMaterial, options.randomBytesFn);
		let sha = null;
		try {
			const existing = await fetchRemoteEnvelope(cfg, options.fetchFn);
			sha = existing ? existing.sha : null;
		} catch (_) { /* PUT without sha will fail closed below if the file exists */ }
		await putRemoteEnvelope(cfg, envelopeText, sha, options.fetchFn);
		lastPushFingerprint = fingerprint;
		lastPushAtMs = nowMs;
		return { pushed: true, reason: cfg.keyMaterial ? "pushed-encrypted" : "pushed-plain" };
	} catch (err) {
		return { pushed: false, reason: `error:${String(err && err.message || err).slice(0, 80)}` };
	}
}

/** Test hook: forget push throttle state. */
function _resetPushStateForTests() {
	lastPushFingerprint = null;
	lastPushAtMs = 0;
}

module.exports = {
	remoteConfig,
	encodeRemoteSession,
	decodeRemoteSession,
	restoreRemoteSession,
	pushRemoteSession,
	DEFAULT_REPO,
	DEFAULT_REMOTE_PATH,
	PUSH_MIN_GAP_MS,
	_resetPushStateForTests
};
