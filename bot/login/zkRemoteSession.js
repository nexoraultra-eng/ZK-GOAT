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
 *     read/write on the session repo only) AND ZK_SESSION_KEY
 *     are BOTH required (v3.2.1). The old default repo
 *     (ventronai/zk-goatstore-data) went PUBLIC on
 *     2026-12-21 for the always-on GoatStore catalog, so a
 *     plaintext session push there would publish live cookies
 *     to the world. The mirror now refuses to run without an
 *     encryption key: token set but key missing = mirror
 *     inert + a boot warning, and session material is NEVER
 *     pushed unencrypted. The payload is AES-256-GCM
 *     encrypted with a key derived via SHA-256 from
 *     ZK_SESSION_KEY before it leaves the process.
 *   - ZK_SESSION_REPO (default "ventronai/zk-session-private"
 *     since v3.2.1 — a dedicated PRIVATE repo; the old
 *     goatstore-data default is public now and must never
 *     hold session material) and ZK_SESSION_PATH (default
 *     "session/account.session.json"). Values are NEVER
 *     logged: logs carry only savedAt/enc/source facts.
 *
 * v3.2.1 also mirrors the checkpoint-quiet state
 * ({ enteredAtMs, untilMs, reason, fingerprint }) inside
 * the encrypted payload, so the 24h quiet period survives
 * deploys on ephemeral-disk hosts instead of dying with
 * the instance. A fresh cookie still ends quiet mode —
 * the fingerprint rule is unchanged.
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
const zkCheckpointQuiet = require("./zkCheckpointQuiet.js");
const zkRunStart = require("./zkRunStart.js");

const DEFAULT_REPO = "ventronai/zk-session-private";
const DEFAULT_REMOTE_PATH = "session/account.session.json";
const ENVELOPE_VERSION = 1;
const PUSH_MIN_GAP_MS = 60 * 1000;

/**
 * v3.2.1 mirror status: the mirror runs only with BOTH a
 * token and an encryption key. reason: "ok" | "no-token" |
 * "no-key". "no-key" (token set, key missing) is the
 * dangerous half-configured state — callers log a warning
 * so the operator sets ZK_SESSION_KEY instead of silently
 * running without the mirror.
 */
function mirrorStatus(env = process.env) {
	const token = String((env && env.ZK_SESSION_GITHUB_TOKEN) || "").trim();
	if (!token)
		return { enabled: false, reason: "no-token" };
	const keyMaterial = String((env && env.ZK_SESSION_KEY) || "");
	if (!keyMaterial)
		return { enabled: false, reason: "no-key" };
	return { enabled: true, reason: "ok" };
}

function remoteConfig(env = process.env) {
	const status = mirrorStatus(env);
	if (!status.enabled)
		return null;
	return {
		token: String(env.ZK_SESSION_GITHUB_TOKEN || "").trim(),
		repo: String(env.ZK_SESSION_REPO || DEFAULT_REPO).trim() || DEFAULT_REPO,
		remotePath: String(env.ZK_SESSION_PATH || DEFAULT_REMOTE_PATH).trim() || DEFAULT_REMOTE_PATH,
		branch: String(env.ZK_SESSION_BRANCH || "main").trim() || "main",
		keyMaterial: String(env.ZK_SESSION_KEY || "")
	};
}

/**
 * Resolve the effective config for restore/push/lock:
 * an explicit options.config wins (null = deliberately
 * inert); otherwise derive from env and report WHY the
 * mirror is off so callers can distinguish "no-token"
 * (zero-env fork, silent) from "no-key" (half-configured,
 * warn). Returns { cfg, offReason }.
 */
function resolveConfig(options = {}) {
	if (options.config !== undefined) {
		if (!options.config)
			return { cfg: null, offReason: "no-token" };
		if (!options.config.keyMaterial)
			return { cfg: null, offReason: "no-key" };
		return { cfg: options.config, offReason: null };
	}
	const status = mirrorStatus(options.env);
	if (!status.enabled)
		return { cfg: null, offReason: status.reason };
	return { cfg: remoteConfig(options.env), offReason: null };
}

function deriveKey(keyMaterial) {
	return crypto.createHash("sha256").update(String(keyMaterial), "utf8").digest();
}

/**
 * Serialize a session payload ({ savedAt, appState,
 * loginHistory, checkpointQuiet? } object) into the remote
 * envelope JSON text. v3.2.1: ALWAYS AES-256-GCM encrypted
 * — encoding without a key throws, so session material can
 * never leave the process in plaintext (the old default
 * repo is public now). Legacy enc:"none" envelopes are
 * still decodable read-only for migration, never produced.
 */
function encodeRemoteSession(sessionObject, keyMaterial, randomBytesFn) {
	if (!keyMaterial)
		throw new Error("ZK_SESSION_KEY required: refusing to encode a session payload without encryption");
	const plaintext = JSON.stringify(sessionObject);
	const savedAt = Number.isFinite(sessionObject && sessionObject.savedAt) ? sessionObject.savedAt : Date.now();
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

function contentsUrl(cfg, remotePath) {
	const target = remotePath || cfg.remotePath;
	return `https://api.github.com/repos/${cfg.repo}/contents/${String(target).split("/").map(encodeURIComponent).join("/")}`;
}

function githubHeaders(cfg) {
	return {
		Authorization: `Bearer ${cfg.token}`,
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "ZK-Bot-session-mirror"
	};
}

/**
 * GET one repo file through the Contents API.
 * Returns { text, sha } or null when missing (404).
 * Shared by the session envelope and the v3.2.1
 * single-instance lock (zkInstanceLock).
 */
async function fetchRepoFile(cfg, remotePath, fetchFn) {
	const doFetch = typeof fetchFn === "function" ? fetchFn : fetch;
	const res = await doFetch(`${contentsUrl(cfg, remotePath)}?ref=${encodeURIComponent(cfg.branch)}`, { headers: githubHeaders(cfg) });
	if (!res || res.status === 404)
		return null;
	if (!res.ok)
		throw new Error(`github contents GET http=${res.status}`);
	const body = await res.json();
	const text = Buffer.from(String(body.content || "").replace(/\n/g, ""), "base64").toString("utf8");
	return { text, sha: body.sha || null };
}

/** PUT one repo file (create or update). Returns true on success. */
async function putRepoFile(cfg, remotePath, text, sha, fetchFn, message) {
	const doFetch = typeof fetchFn === "function" ? fetchFn : fetch;
	const payload = {
		message: message || "zk session mirror update",
		content: Buffer.from(String(text), "utf8").toString("base64"),
		branch: cfg.branch
	};
	if (sha)
		payload.sha = sha;
	const res = await doFetch(contentsUrl(cfg, remotePath), {
		method: "PUT",
		headers: { ...githubHeaders(cfg), "Content-Type": "application/json" },
		body: JSON.stringify(payload)
	});
	if (!res || !res.ok)
		throw new Error(`github contents PUT http=${res ? res.status : "none"}`);
	return true;
}

/** GET the remote envelope. Returns { text, sha } or null (missing/error). */
async function fetchRemoteEnvelope(cfg, fetchFn) {
	return fetchRepoFile(cfg, cfg.remotePath, fetchFn);
}

/** PUT the remote envelope (create or update). Returns true on success. */
async function putRemoteEnvelope(cfg, envelopeText, sha, fetchFn) {
	return putRepoFile(cfg, cfg.remotePath, envelopeText, sha, fetchFn, "zk session mirror update");
}

/**
 * v3.2.1: restore the mirrored checkpoint-quiet state into
 * the local quiet file so the 24h quiet period survives
 * deploys. Merge rule: the state with the LATER untilMs
 * wins (a restore can never shorten an active quiet
 * period, and a newer quiet from the previous instance is
 * never lost). Returns true when the quiet file changed.
 * The fingerprint rule still applies at boot evaluation —
 * a fresh cookie ends quiet mode exactly as before.
 */
function restoreQuietState(remoteQuiet, options = {}) {
	const quiet = zkCheckpointQuiet.sanitizeQuietState(remoteQuiet);
	if (!quiet)
		return false;
	const quietFile = options.quietFile || zkCheckpointQuiet.DEFAULT_QUIET_FILE;
	const fsImpl = options.fsImpl || fs;
	const local = zkCheckpointQuiet.readQuietState(quietFile, fsImpl);
	if (local && local.untilMs >= quiet.untilMs)
		return false;
	return zkCheckpointQuiet.writeQuietState(quiet, quietFile, fsImpl);
}

/**
 * Boot restore: fetch the remote session and, when it is
 * structurally valid and newer than the local session file,
 * write it locally (atomic, 0600). The mirrored
 * checkpoint-quiet state is restored alongside (v3.2.1),
 * even when the local session file is newer — quiet state
 * has its own merge rule. Returns
 * { restored, reason, savedAtMs?, enc?, quietRestored } —
 * never throws, never logs values.
 */
async function restoreRemoteSession(options = {}) {
	const { cfg, offReason } = resolveConfig(options);
	if (!cfg) {
		// v3.2.5: mirror off (zero-env fork) — the local
		// run record still drives the manual-restart rule
		// on same-disk restarts.
		const localRecord = zkRunStart.readLocalRunRecord(options.runStartFile, options.fsImpl);
		const decision = zkRunStart.applyBootDecision(localRecord, {
			file: options.runStartFile, fsImpl: options.fsImpl,
			env: options.env, current: options.currentBoot, nowMs: options.nowMs
		});
		return {
			restored: false, reason: offReason || "no-token", quietRestored: false,
			runStartedAtMs: decision.runStartedAtMs, runAction: decision.action
		};
	}
	const sessionFile = options.sessionFile || zkSessionStore.DEFAULT_SESSION_FILE;
	const fsImpl = options.fsImpl || fs;
	try {
		const remote = await fetchRemoteEnvelope(cfg, options.fetchFn);
		if (!remote)
			return { restored: false, reason: "remote-missing", quietRestored: false };
		const sessionObject = decodeRemoteSession(remote.text, cfg.keyMaterial);
		if (!sessionObject)
			return { restored: false, reason: "decode-failed", quietRestored: false };
		const parsed = zkSessionStore.parseSessionFile(JSON.stringify(sessionObject));
		if (!parsed)
			return { restored: false, reason: "remote-invalid", quietRestored: false };
		const quietRestored = restoreQuietState(sessionObject.checkpointQuiet, options);
		// v3.2.5: boot decision from the mirrored run record
		// — deploy keeps the Running count, his manual
		// restart (same commit, new instance, fresh
		// heartbeat) resets it, >1h downtime resets it too.
		const runDecision = zkRunStart.applyBootDecision({
			runStartedAtMs: sessionObject.runStartedAtMs,
			lastBootCommit: sessionObject.lastBootCommit,
			lastInstanceId: sessionObject.lastInstanceId,
			lastHeartbeatMs: sessionObject.lastHeartbeatMs
		}, {
			file: options.runStartFile,
			fsImpl: options.fsImpl,
			env: options.env,
			current: options.currentBoot,
			nowMs: options.nowMs
		});
		const runStartedAtMs = runDecision.runStartedAtMs;
		const runAction = runDecision.action;
		const local = zkSessionStore.readSessionFile(sessionFile, fsImpl);
		const localSavedAt = local && Number.isFinite(local.savedAtMs) ? local.savedAtMs : null;
		const remoteSavedAt = Number.isFinite(parsed.savedAtMs) ? parsed.savedAtMs : null;
		if (local && localSavedAt !== null && remoteSavedAt !== null && remoteSavedAt <= localSavedAt)
			return { restored: false, reason: "local-newer", savedAtMs: localSavedAt, quietRestored, runStartedAtMs, runAction };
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
		return { restored: true, reason: "remote-newer", savedAtMs: remoteSavedAt, enc, quietRestored, runStartedAtMs, runAction };
	} catch (err) {
		return { restored: false, reason: `error:${String(err && err.message || err).slice(0, 80)}`, quietRestored: false };
	}
}

let lastPushFingerprint = null;
let lastPushAtMs = 0;

/**
 * Mirror the local session file to the remote repo.
 * Change-only (payload fingerprint — the checkpoint-quiet
 * state is part of the fingerprint, so entering/leaving
 * quiet mode mirrors promptly) with a 60s minimum gap
 * (options.force bypasses the gap for quiet transitions).
 * Refuses without an encryption key (v3.2.1): session
 * material is never pushed in plaintext.
 * Returns { pushed, reason } — never throws.
 */
async function pushRemoteSession(options = {}) {
	const { cfg, offReason } = resolveConfig(options);
	if (!cfg)
		return { pushed: false, reason: offReason || "no-token" };
	const sessionFile = options.sessionFile || zkSessionStore.DEFAULT_SESSION_FILE;
	const fsImpl = options.fsImpl || fs;
	const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
	try {
		const local = zkSessionStore.readSessionFile(sessionFile, fsImpl);
		if (!local)
			return { pushed: false, reason: "no-local-session" };
		// v3.2.1: the checkpoint-quiet state rides inside the
		// encrypted payload so the 24h quiet survives deploys.
		// options.quietState overrides the file read (tests).
		const quietRaw = options.quietState !== undefined
			? options.quietState
			: zkCheckpointQuiet.readQuietState(options.quietFile || zkCheckpointQuiet.DEFAULT_QUIET_FILE, fsImpl);
		const checkpointQuiet = zkCheckpointQuiet.sanitizeQuietState(quietRaw);
		// v3.2.4: the continuous-run start rides the encrypted
		// payload (options.runStartedAtMs overrides for tests).
		// v3.2.5: boot meta rides too — commit/instance/
		// heartbeat (heartbeat = this push) so the next boot
		// can tell deploy from his manual restart.
		const runStartedAtMs = options.runStartedAtMs !== undefined
			? zkRunStart.parseRunStartedAt(options.runStartedAtMs)
			: zkRunStart.getRunStartedAtMs();
		const bootMeta = options.bootMeta !== undefined
			? options.bootMeta
			: zkRunStart.getBootMetaForPush(nowMs);
		const sessionObject = {
			savedAt: Number.isFinite(local.savedAtMs) ? local.savedAtMs : nowMs,
			appState: local.appState,
			loginHistory: local.loginHistory,
			...(checkpointQuiet ? { checkpointQuiet } : {}),
			...(runStartedAtMs !== null ? { runStartedAtMs } : {}),
			...(bootMeta && bootMeta.lastBootCommit ? { lastBootCommit: bootMeta.lastBootCommit } : {}),
			...(bootMeta && bootMeta.lastInstanceId ? { lastInstanceId: bootMeta.lastInstanceId } : {}),
			...(bootMeta && bootMeta.lastHeartbeatMs ? { lastHeartbeatMs: bootMeta.lastHeartbeatMs } : {})
		};
		// Fingerprint excludes lastHeartbeatMs (changes every
		// push); a forced push (quiet transition, heartbeat
		// refresh) still goes out so the heartbeat stays fresh.
		const { lastHeartbeatMs: _heartbeat, ...fingerprintObject } = sessionObject;
		const fingerprint = crypto.createHash("sha256").update(JSON.stringify(fingerprintObject)).digest("hex");
		if (fingerprint === lastPushFingerprint && !options.force)
			return { pushed: false, reason: "unchanged" };
		if (!options.force && nowMs - lastPushAtMs < PUSH_MIN_GAP_MS && lastPushFingerprint !== null)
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
		return { pushed: true, reason: "pushed-encrypted" };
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
	mirrorStatus,
	resolveConfig,
	encodeRemoteSession,
	decodeRemoteSession,
	restoreRemoteSession,
	restoreQuietState,
	pushRemoteSession,
	fetchRepoFile,
	putRepoFile,
	DEFAULT_REPO,
	DEFAULT_REMOTE_PATH,
	PUSH_MIN_GAP_MS,
	_resetPushStateForTests
};
