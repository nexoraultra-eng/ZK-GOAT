"use strict";

/**
 * ZK Bot v3.2.1 — pre-10-day-run hardening round tests.
 *
 * Audit trigger (2026-12-21 22:40 +06): gaps found before
 * the 10-day stability run —
 *   1. session mirror could push PLAINTEXT cookies to
 *      ventronai/zk-goatstore-data, which went PUBLIC the
 *      same evening for the GoatStore catalog
 *   2. checkpoint-quiet state died with the Render
 *      instance, so a deploy inside the 24h quiet window
 *      re-attempted login with the flagged cookie
 *   3. scheduled cookie refresh ran TWO credential logins
 *      per cycle (startBot(appState) re-entered the email
 *      path)
 *   4. mbasic checkpoint still fell through to the www
 *      login surface
 *   5. deploy overlap could present two logins at once
 *      (22:33 +06 checkpoint: two deploys 3 minutes apart)
 *   6. reactions/edits/unsends bypassed send pacing
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const HOUR = 60 * 60 * 1000;

const remote = require(path.join(FORK, "bot/login/zkRemoteSession.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const quiet = require(path.join(FORK, "bot/login/zkCheckpointQuiet.js"));
const lock = require(path.join(FORK, "bot/login/zkInstanceLock.js"));
const pacing = require(path.join(FORK, "bot/login/zkSendPacing.js"));
const { createPendingAppState, pendingAppState } = require(path.join(FORK, "bot/login/zkPendingAppState.js"));
const { shouldTryWwwAfterMbasic } = require(path.join(FORK, "bot/login/zkCredentialFallback.js"));

const VALID_STATE = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "xs-value" },
	{ key: "fr", value: "fr-value" }
];

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-v321-"));
}

/** In-memory GitHub Contents API for one repo (path -> {text, sha}). */
function fakeGithubRepo() {
	const files = new Map();
	const state = { puts: 0, gets: 0 };
	const fetchFn = async (url, init = {}) => {
		const match = String(url).match(/\/contents\/(.+?)(?:\?|$)/);
		const filePath = match ? decodeURIComponent(match[1]) : "";
		if (!init.method || init.method === "GET") {
			state.gets += 1;
			const entry = files.get(filePath);
			if (!entry)
				return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true, status: 200,
				json: async () => ({ content: Buffer.from(entry.text, "utf8").toString("base64"), sha: entry.sha })
			};
		}
		if (init.method === "PUT") {
			const body = JSON.parse(init.body);
			const entry = files.get(filePath);
			if (entry && body.sha !== entry.sha)
				return { ok: false, status: 409, json: async () => ({}) };
			files.set(filePath, {
				text: Buffer.from(body.content, "base64").toString("utf8"),
				sha: `sha-${++state.puts}`
			});
			return { ok: true, status: 200, json: async () => ({}) };
		}
		return { ok: false, status: 405, json: async () => ({}) };
	};
	return { fetchFn, files, state };
}

const CFG = { token: "t", repo: "o/session-private", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };

// ---------- 1. mirror safety ----------

test("mirror: token without key = inert, reason no-key (never plaintext)", async () => {
	assert.deepEqual(remote.mirrorStatus({}), { enabled: false, reason: "no-token" });
	assert.deepEqual(remote.mirrorStatus({ ZK_SESSION_GITHUB_TOKEN: "t" }), { enabled: false, reason: "no-key" });
	assert.deepEqual(remote.mirrorStatus({ ZK_SESSION_KEY: "k" }), { enabled: false, reason: "no-token" });
	assert.deepEqual(
		remote.mirrorStatus({ ZK_SESSION_GITHUB_TOKEN: "t", ZK_SESSION_KEY: "k" }),
		{ enabled: true, reason: "ok" }
	);
	assert.equal(remote.remoteConfig({ ZK_SESSION_GITHUB_TOKEN: "t" }), null, "token alone must not enable the mirror");
	const cfg = remote.remoteConfig({ ZK_SESSION_GITHUB_TOKEN: "t", ZK_SESSION_KEY: "k" });
	assert.equal(cfg.repo, "ventronai/zk-session-private", "default repo is the private session repo, not the public data repo");
	assert.equal(remote.DEFAULT_REPO, "ventronai/zk-session-private");

	// Token-only env: restore/push refuse with no-key and
	// never touch the network.
	let fetches = 0;
	const countingFetch = async () => { fetches += 1; return { ok: false, status: 404, json: async () => ({}) }; };
	const env = { ZK_SESSION_GITHUB_TOKEN: "t" };
	const restored = await remote.restoreRemoteSession({ env, fetchFn: countingFetch });
	assert.equal(restored.restored, false);
	assert.equal(restored.reason, "no-key");
	const pushed = await remote.pushRemoteSession({ env, fetchFn: countingFetch });
	assert.deepEqual(pushed, { pushed: false, reason: "no-key" });
	// Explicit config without a key refuses the same way.
	const pushed2 = await remote.pushRemoteSession({
		config: { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "" },
		fetchFn: countingFetch
	});
	assert.deepEqual(pushed2, { pushed: false, reason: "no-key" });
	assert.equal(fetches, 0, "no network call may happen without a key");
});

test("mirror: push is always encrypted and carries no cookie values", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: 10000
	});
	const gh = fakeGithubRepo();
	const result = await remote.pushRemoteSession({
		sessionFile, fetchFn: gh.fetchFn, config: CFG, nowMs: 10000,
		quietFile: path.join(dir, "checkpoint-quiet.json")
	});
	assert.equal(result.pushed, true);
	assert.equal(result.reason, "pushed-encrypted");
	const envelopeText = gh.files.get("session/account.session.json").text;
	assert.equal(JSON.parse(envelopeText).enc, "aes-256-gcm");
	assert.ok(!envelopeText.includes("xs-value"), "remote payload carries no cookie values");
	fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- 2. mirror quiet state ----------

test("mirror: checkpoint-quiet state rides the payload and restores on boot", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "checkpoint-quiet.json");
	const now = Date.now();
	const fp = quiet.appStateFingerprint(VALID_STATE);
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: now - 60000
	});
	quiet.writeQuietState({ enteredAtMs: now - 3600000, untilMs: now + 23 * HOUR, reason: "checkpoint", fingerprint: fp }, quietFile);

	const gh = fakeGithubRepo();
	const pushed = await remote.pushRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now });
	assert.equal(pushed.pushed, true);
	const payload = remote.decodeRemoteSession(gh.files.get("session/account.session.json").text, "k");
	assert.deepEqual(payload.checkpointQuiet, {
		enteredAtMs: now - 3600000, untilMs: now + 23 * HOUR, reason: "checkpoint", fingerprint: fp
	}, "quiet state (enteredAt/until/reason/fingerprint) is inside the encrypted payload");

	// Fresh instance: no local session, no local quiet file.
	const dir2 = tmpDir();
	const sessionFile2 = path.join(dir2, "account.session.json");
	const quietFile2 = path.join(dir2, "checkpoint-quiet.json");
	const restored = await remote.restoreRemoteSession({
		sessionFile: sessionFile2, quietFile: quietFile2, fetchFn: gh.fetchFn, config: CFG
	});
	assert.equal(restored.restored, true);
	assert.equal(restored.quietRestored, true);
	const restoredQuiet = quiet.readQuietState(quietFile2);
	assert.equal(restoredQuiet.untilMs, now + 23 * HOUR);
	assert.equal(restoredQuiet.reason, "checkpoint");
	// Boot evaluation: same cookie stays quiet; a fresh
	// cookie still ends quiet mode immediately.
	assert.equal(quiet.evaluateQuietState(restoredQuiet, fp, now).action, "quiet");
	const freshFp = quiet.appStateFingerprint([{ key: "c_user", value: "1000" }, { key: "xs", value: "xs-fresh" }]);
	assert.deepEqual(quiet.evaluateQuietState(restoredQuiet, freshFp, now), { action: "clear", reason: "fresh-cookie" });
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(dir2, { recursive: true, force: true });
});

test("mirror: quiet restore never shortens a longer local quiet period", async () => {
	const dir = tmpDir();
	const quietFile = path.join(dir, "checkpoint-quiet.json");
	const now = Date.now();
	const fp = "a".repeat(64);
	quiet.writeQuietState({ enteredAtMs: now, untilMs: now + 20 * HOUR, reason: "checkpoint", fingerprint: fp }, quietFile);
	const changed = remote.restoreQuietState(
		{ enteredAtMs: now - HOUR, untilMs: now + 5 * HOUR, reason: "checkpoint", fingerprint: fp },
		{ quietFile }
	);
	assert.equal(changed, false, "shorter remote quiet must not overwrite the longer local one");
	assert.equal(quiet.readQuietState(quietFile).untilMs, now + 20 * HOUR);
	const changed2 = remote.restoreQuietState(
		{ enteredAtMs: now, untilMs: now + 30 * HOUR, reason: "checkpoint", fingerprint: fp },
		{ quietFile }
	);
	assert.equal(changed2, true, "longer remote quiet wins");
	assert.equal(quiet.readQuietState(quietFile).untilMs, now + 30 * HOUR);
	assert.equal(remote.restoreQuietState(null, { quietFile }), false);
	assert.equal(remote.restoreQuietState({ untilMs: "junk" }, { quietFile }), false);
	fs.rmSync(dir, { recursive: true, force: true });
});

test("mirror: entering quiet mode changes the push fingerprint (mirrors promptly)", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "checkpoint-quiet.json");
	const now = Date.now();
	const fp = quiet.appStateFingerprint(VALID_STATE);
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: now - 60000
	});
	const gh = fakeGithubRepo();
	const first = await remote.pushRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now });
	assert.equal(first.pushed, true);
	const again = await remote.pushRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now + 1000 });
	assert.equal(again.reason, "unchanged");
	quiet.writeQuietState({ enteredAtMs: now, untilMs: now + 24 * HOUR, reason: "checkpoint", fingerprint: fp }, quietFile);
	const forced = await remote.pushRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now + 2000, force: true });
	assert.equal(forced.pushed, true, "quiet transition mirrors despite the 60s gap");
	const payload = remote.decodeRemoteSession(gh.files.get("session/account.session.json").text, "k");
	assert.equal(payload.checkpointQuiet.untilMs, now + 24 * HOUR);
	fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- 3. single credential login per refresh cycle ----------

test("pending appState: one-shot slot, consume clears it", () => {
	const slot = createPendingAppState();
	assert.equal(slot.has(), false);
	assert.equal(slot.consume(), null);
	assert.equal(slot.set(VALID_STATE), true);
	assert.equal(slot.has(), true);
	assert.deepEqual(slot.consume(), VALID_STATE);
	assert.equal(slot.consume(), null, "second consume gets nothing — the slot is single-use");
	assert.equal(slot.set([]), false, "empty appState is not stashed");
	assert.equal(slot.set(null), false);
	slot.set(VALID_STATE);
	slot.clear();
	assert.equal(slot.has(), false);
	assert.equal(typeof pendingAppState.consume, "function", "login.js singleton exists");
});

test("refresh cycle: exactly one credential login (wiring pins)", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /pendingAppState\.set\(appState\)/, "refresh stashes its appState");
	assert.match(src, /pendingLoginKind = "credential";\s*\n\s*return startBot\(\);/, "refresh re-enters startBot with no argument");
	assert.ok(!/return startBot\(appState\)/.test(src), "the double-login return startBot(appState) call is gone");
	// getAppStateToLogin consumes the slot BEFORE the email path.
	const consumeAt = src.indexOf("pendingAppState.consume()");
	const emailAt = src.indexOf("if (loginWithEmail)");
	assert.ok(consumeAt > -1 && emailAt > consumeAt, "slot is consumed before any email login path");
	// Budget recording: the refresh cycle records kind=credential.
	assert.match(src, /const kind = pendingLoginKind \|\| \(loginWithEmail \? "credential" : "boot"\)/);
	assert.match(src, /recordLoginAttempt\(\{ kind, fingerprint: currentAppStateFingerprint \}\)/);
});

// ---------- 4. credential surface discipline ----------

test("surface discipline: mbasic checkpoint stops the chain, flow failures still try www", () => {
	assert.equal(shouldTryWwwAfterMbasic("checkpoint", "LOGIN_FAILED", false), false, "checkpoint class never tries www");
	assert.equal(shouldTryWwwAfterMbasic("unknown", "LOGIN_FAILED", true), false, "checkpoint-like text stops the chain too");
	assert.equal(shouldTryWwwAfterMbasic("checkpoint", undefined, true), false);
	assert.equal(shouldTryWwwAfterMbasic("unknown", "LOGIN_FAILED", false), true);
	assert.equal(shouldTryWwwAfterMbasic("login-rejected", undefined, false), true);
	assert.equal(shouldTryWwwAfterMbasic("missing-field", undefined, false), true);
	assert.equal(shouldTryWwwAfterMbasic(undefined, "LOGIN_FAILED", false), true);
	assert.equal(shouldTryWwwAfterMbasic("wrong-password", undefined, false), false, "wrong password would only repeat on www");
	assert.equal(shouldTryWwwAfterMbasic("rate-limit", undefined, false), false);
	assert.equal(shouldTryWwwAfterMbasic("2fa", undefined, false), false);
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /shouldTryWwwAfterMbasic\(mbasicClass, mbasicErr && mbasicErr\.name, isCheckpointError\(mbasicErr\)\)/);
	assert.ok(!/\["unknown", "checkpoint", "login-rejected", "missing-field"\]/.test(src), "old try-www list with checkpoint is gone");
});

// ---------- 5. single-instance lock ----------

test("instance lock: fresh lock delays login, takeover after heartbeat expiry", async () => {
	const gh = fakeGithubRepo();
	let nowMs = 1700000000000;
	const sleeps = [];
	const sleep = async (ms) => { sleeps.push(ms); nowMs += ms; };
	// Previous instance holds a fresh lock.
	gh.files.set("session/instance-lock.json", {
		text: JSON.stringify({ instanceId: "old-instance", startedAtMs: nowMs - 60000, heartbeatAtMs: nowMs }),
		sha: "sha-old"
	});
	const result = await lock.acquireInstanceLock({
		config: CFG, fetchFn: gh.fetchFn, instanceId: "new-instance",
		now: () => nowMs, sleep
	});
	assert.equal(result.acquired, true);
	assert.equal(result.tookOver, true);
	assert.ok(result.waitedMs >= 90000, `waited out the 90s freshness window (waited ${result.waitedMs}ms)`);
	assert.ok(result.waitedMs <= 120000, "wait stayed inside the 120s budget");
	const held = lock.parseLock(gh.files.get("session/instance-lock.json").text);
	assert.equal(held.instanceId, "new-instance");
	assert.equal(held.heartbeatAtMs, nowMs);
});

test("instance lock: stale/absent lock acquires immediately; heartbeat + release", async () => {
	const gh = fakeGithubRepo();
	let nowMs = 1700000000000;
	const noSleep = async () => { throw new Error("must not sleep"); };
	const first = await lock.acquireInstanceLock({
		config: CFG, fetchFn: gh.fetchFn, instanceId: "inst-a",
		now: () => nowMs, sleep: noSleep
	});
	assert.equal(first.acquired, true);
	assert.equal(first.reason, "acquired");
	assert.equal(first.waitedMs, 0);

	// Heartbeat refreshes the timestamp.
	nowMs += 60000;
	assert.equal(await lock.heartbeatInstanceLock({
		config: CFG, fetchFn: gh.fetchFn, instanceId: "inst-a", now: () => nowMs
	}), true);
	assert.equal(lock.parseLock(gh.files.get("session/instance-lock.json").text).heartbeatAtMs, nowMs);

	// Another instance must not steal a fresh lock via heartbeat.
	assert.equal(await lock.heartbeatInstanceLock({
		config: CFG, fetchFn: gh.fetchFn, instanceId: "inst-b", now: () => nowMs
	}), false);
	assert.equal(lock.parseLock(gh.files.get("session/instance-lock.json").text).instanceId, "inst-a");

	// Release marks the lock free; the next instance takes
	// over at once without waiting.
	assert.equal(await lock.releaseInstanceLock({ config: CFG, fetchFn: gh.fetchFn, instanceId: "inst-a" }), true);
	const released = lock.parseLock(gh.files.get("session/instance-lock.json").text);
	assert.equal(released.released, true);
	assert.equal(lock.lockIsFresh(released, nowMs), false);
	const second = await lock.acquireInstanceLock({
		config: CFG, fetchFn: gh.fetchFn, instanceId: "inst-b",
		now: () => nowMs, sleep: noSleep
	});
	assert.equal(second.acquired, true);
	assert.equal(second.waitedMs, 0);
});

test("instance lock: no mirror = warning path, login proceeds unlocked", async () => {
	let fetches = 0;
	const countingFetch = async () => { fetches += 1; return { ok: false, status: 404, json: async () => ({}) }; };
	const result = await lock.acquireInstanceLock({ env: {}, fetchFn: countingFetch });
	assert.equal(result.acquired, false);
	assert.equal(result.reason, "no-mirror");
	assert.equal(result.offReason, "no-token");
	assert.equal(fetches, 0);
	const noKey = await lock.acquireInstanceLock({ env: { ZK_SESSION_GITHUB_TOKEN: "t" }, fetchFn: countingFetch });
	assert.equal(noKey.reason, "no-mirror");
	assert.equal(noKey.offReason, "no-key");
	// login.js logs the warning line for the no-mirror path.
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /single-instance guard inactive/);
	assert.match(src, /acquireInstanceLockOnce\(\)/);
	assert.match(src, /startLockHeartbeat/);
	assert.match(src, /releaseInstanceLock/);
	assert.equal(lock.LOCK_FRESH_MS, 90000);
	assert.equal(lock.LOCK_WAIT_MAX_MS, 120000);
	assert.equal(lock.HEARTBEAT_MS, 60000);
});

// ---------- 6. pacing coverage ----------

test("pacing: reactions/edits/unsends consume one global token each", async () => {
	// v3.2.2 spec change: actions draw from their own bucket
	// (30/min burst 10) — the shared bucket starved sends
	// live (8s→15s→30s escalation). Message tokens must be
	// untouched by reactions.
	let nowMs = 1700000000000;
	const pacer = pacing.createSendPacer({
		perThreadMs: 2000, perMinute: 8, burst: 3,
		now: () => nowMs,
		setTimeoutFn: (fn) => { fn(); return { unref() {} }; }
	});
	assert.equal(pacer.getState().tokens, 3);
	assert.equal(pacer.getState().actionTokens, 10);
	await pacer.acquireGlobal();
	assert.equal(pacer.getState().actionTokens, 9, "one action token consumed");
	assert.equal(pacer.getState().tokens, 3, "message bucket untouched by reactions");
	await pacer.acquireGlobal();
	assert.equal(pacer.getState().actionTokens, 8);
	// Global actions do not touch per-thread message spacing:
	// a message send right after still acquires on its own
	// thread chain.
	await pacer.acquire("thread-1");
	assert.equal(pacer.getState().tokens, 2, "message send consumed a message token");
	assert.equal(pacer.getState().threadsTracked, 1, "only the message send tracked a thread");
	// Buckets refill over time.
	nowMs += 60000;
	assert.ok(pacer.getState().tokens >= 3, "message bucket refilled to burst cap");
	assert.ok(pacer.getState().actionTokens >= 10, "action bucket refilled to burst cap");
});

test("pacing: zkEngine routes reaction/edit/unsend through the global bucket", () => {
	const src = fs.readFileSync(path.join(FORK, "fb-chat-api/zkEngine.js"), "utf8");
	assert.match(src, /pacer\.acquireGlobal\(\)/, "engine uses the global-token acquire");
	assert.match(src, /api\.setMessageReaction = function/, "reaction wrapper installed");
	assert.match(src, /api\.editMessage = function/, "edit wrapper installed");
	assert.match(src, /await paceGlobalAction\(\);\s*\n\s*\/\/ Raw functions invoke a callback themselves/, "unsend paces before the raw call");
	// Message sends keep the per-thread acquire.
	assert.match(src, /await pacer\.acquire\(threadID\)/);
});

// ---------- version pins ----------

test("v3.2.1: version pins", () => {
	assert.equal(require("../package.json").version, "3.2.3");
	const readme = fs.readFileSync(path.join(FORK, "README.md"), "utf8");
	assert.match(readme, /Bot-v3\.2\.3/);
	const changelog = fs.readFileSync(path.join(FORK, "docs/CHANGELOG.md"), "utf8");
	assert.match(changelog, /## v3\.2\.1/);
});
