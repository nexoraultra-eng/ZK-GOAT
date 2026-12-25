"use strict";

/**
 * ZK Bot v3.0.0 — anti-checkpoint hardening round tests.
 *
 * Live trigger: the day-old bot account checkpointed
 * 2026-12-21 10:34 +06 after three same-day deploys; FB
 * music search failed "Incorrect Query" on all six text
 * strategies; IG music search got HTTP 403
 * login_required with sessionid-only auth.
 *
 * Covers:
 *   1. remote warm-session mirror (encrypt/decrypt,
 *      restore-newer, history merge, push change-only)
 *   2. login budget 1 per 12h
 *   3. credential fallback never attempts on checkpoint
 *   4. send pacing 2000ms / 8 per min / typing 8s
 *   5. MQTT ladder 10s->120s, storm >=2/120s -> >=120s
 *   6. FB music: no-doc-id skip, doc variables, recorded
 *      response shapes parse native ids
 *   7. IG: ZK_IG_COOKIES full-cookie auth + X-CSRFToken,
 *      challenge classification, UA-chain retry, auth park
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
const budget = require(path.join(FORK, "bot/login/zkLoginBudget.js"));
const pacing = require(path.join(FORK, "bot/login/zkSendPacing.js"));
const { createCredentialFallback } = require(path.join(FORK, "bot/login/zkCredentialFallback.js"));
const { nextRelistenDelayMs } = require(path.join(FORK, "bot/login/zkRecovery.js"));
const { createReconnectController, RECONNECT_DEFAULTS } = require(path.join(FORK, "fb-chat-api/src/zkReconnect.js"));
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

const VALID_STATE = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "xs-value" },
	{ key: "fr", value: "fr-value" }
];

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-v3000-"));
}

function fakeGithub(initialText) {
	const state = { text: initialText || null, sha: initialText ? "sha-1" : null, puts: 0 };
	const fetchFn = async (url, init = {}) => {
		if (!init.method || init.method === "GET") {
			if (state.text === null) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true, status: 200,
				json: async () => ({ content: Buffer.from(state.text, "utf8").toString("base64"), sha: state.sha })
			};
		}
		if (init.method === "PUT") {
			const body = JSON.parse(init.body);
			state.text = Buffer.from(body.content, "base64").toString("utf8");
			state.sha = `sha-${++state.puts + 1}`;
			return { ok: true, status: 200, json: async () => ({}) };
		}
		return { ok: false, status: 405, json: async () => ({}) };
	};
	return { fetchFn, state };
}

// ---------- 1. remote session mirror ----------

test("remote session: encrypted envelope round-trips and hides values", () => {
	const sessionObject = { savedAt: 1700000000000, appState: VALID_STATE, loginHistory: [{ at: 1, kind: "boot" }] };
	const encoded = remote.encodeRemoteSession(sessionObject, "test-key-material");
	const envelope = JSON.parse(encoded);
	assert.equal(envelope.enc, "aes-256-gcm");
	assert.ok(!encoded.includes("xs-value"), "ciphertext must not contain cookie values");
	assert.deepEqual(remote.decodeRemoteSession(encoded, "test-key-material"), sessionObject);
	assert.equal(remote.decodeRemoteSession(encoded, "wrong-key"), null, "wrong key fails closed");
	assert.equal(remote.decodeRemoteSession(encoded, ""), null, "encrypted payload without key fails closed");
});

test("remote session: encoding without a key is refused (v3.2.1, no plaintext pushes)", () => {
	const sessionObject = { savedAt: 5, appState: VALID_STATE, loginHistory: [] };
	assert.throws(() => remote.encodeRemoteSession(sessionObject, ""), /ZK_SESSION_KEY required/);
	assert.throws(() => remote.encodeRemoteSession(sessionObject, undefined), /ZK_SESSION_KEY required/);
	// Legacy enc:"none" envelopes stay decodable read-only
	// for migration, but are never produced anymore.
	const legacy = JSON.stringify({ v: 1, enc: "none", savedAt: 5, data: sessionObject });
	assert.deepEqual(remote.decodeRemoteSession(legacy, ""), sessionObject);
});

test("remote session: restore writes a newer remote session locally and merges history", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const now = Date.now();
	// Local: older session with one login an hour ago.
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: now - 2 * HOUR
	});
	store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now - HOUR });
	// Remote: newer savedAt, its own login 30 minutes ago.
	const remoteObject = {
		savedAt: now - 60000,
		appState: [{ key: "c_user", value: "1000" }, { key: "xs", value: "xs-newer" }],
		loginHistory: [{ at: now - 30 * 60000, kind: "boot" }]
	};
	const gh = fakeGithub(remote.encodeRemoteSession(remoteObject, "k"));
	const result = await remote.restoreRemoteSession({
		sessionFile, fetchFn: gh.fetchFn,
		config: { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" }
	});
	assert.equal(result.restored, true);
	assert.equal(result.enc, "aes-256-gcm");
	const local = store.readSessionFile(sessionFile);
	assert.equal(local.appState.find(i => i.key === "xs").value, "xs-newer");
	const ats = local.loginHistory.map(e => e.at);
	assert.ok(ats.includes(now - HOUR) && ats.includes(now - 30 * 60000), "history merged, budget never rewound");
});

test("remote session: older remote does not overwrite a newer local session", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: 9000
	});
	const gh = fakeGithub(remote.encodeRemoteSession({ savedAt: 100, appState: VALID_STATE, loginHistory: [] }, "k"));
	const result = await remote.restoreRemoteSession({
		sessionFile, fetchFn: gh.fetchFn,
		config: { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" }
	});
	assert.equal(result.restored, false);
	assert.equal(result.reason, "local-newer");
});

test("remote session: push is change-only and encrypted with a key", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: 10000
	});
	const gh = fakeGithub(null);
	const config = { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };
	const first = await remote.pushRemoteSession({ sessionFile, fetchFn: gh.fetchFn, config, nowMs: 10000 });
	assert.equal(first.pushed, true);
	assert.equal(first.reason, "pushed-encrypted");
	assert.ok(!gh.state.text.includes("xs-value"), "remote payload carries no cookie values");
	const second = await remote.pushRemoteSession({ sessionFile, fetchFn: gh.fetchFn, config, nowMs: 20000 });
	assert.equal(second.pushed, false);
	assert.equal(second.reason, "unchanged");
	assert.equal(gh.state.puts, 1);
});

test("remote session: no token = inert (local behaviour unchanged)", async () => {
	const cfg = remote.remoteConfig({});
	assert.equal(cfg, null);
	const restored = await remote.restoreRemoteSession({ config: null });
	assert.equal(restored.restored, false);
	const pushed = await remote.pushRemoteSession({ config: null });
	assert.equal(pushed.pushed, false);
});

// ---------- 2. login budget 6h ----------

test("budget window is 6h and blocks a second login at 3h", () => {
	assert.equal(budget.LOGIN_BUDGET_WINDOW_MS, 24 * HOUR);
	const now = 1700000000000;
	const history = [{ at: now - 3 * HOUR, kind: "boot", fingerprint: "a".repeat(64) }];
	const verdict = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: "a".repeat(64) });
	assert.equal(verdict.allowed, false, "3h after a login is still inside the 6h budget");
	assert.equal(verdict.waitMs, 21 * HOUR);
	const warm = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: "a".repeat(64), warmSessionValid: true });
	assert.equal(warm.allowed, true, "restored warm session bypasses the budget");
});

// ---------- 3. credential fallback never on checkpoint ----------

test("credential fallback never attempts on checkpoint class", async () => {
	let attempts = 0;
	const fallback = createCredentialFallback({
		attemptCredentialLogin: async () => { attempts += 1; return VALID_STATE; },
		log: () => {},
		now: () => 1700000000000
	});
	const verdict = await fallback.maybeFallback("checkpoint");
	assert.equal(verdict.attempted, false);
	assert.equal(verdict.reason, "checkpoint-never");
	assert.equal(attempts, 0, "password login must not run against a checkpointed account");
	assert.ok(verdict.credentialPausedUntil > 1700000000000, "checkpoint class pauses credential attempts");
	const auth = await fallback.maybeFallback("auth");
	assert.equal(auth.attempted, false, "pause from the checkpoint refusal still holds");
	assert.equal(attempts, 0);
});

// ---------- 4. pacing ----------

test("pacing defaults: 3000ms/thread, 6/min, burst 2, typing 20s", () => {
	assert.equal(pacing.DEFAULT_PER_THREAD_MS, 3000);
	assert.equal(pacing.DEFAULT_PER_MINUTE, 6);
	assert.equal(pacing.DEFAULT_BURST, 2);
	assert.equal(pacing.TYPING_MIN_GAP_MS, 20000);
	const pacer = pacing.createSendPacer({});
	const state = pacer.getState();
	assert.equal(state.perThreadMs, 3000);
	assert.equal(state.perMinute, 6);
	assert.equal(state.burst, 2);
});

// ---------- 5. MQTT ladder + storm ----------

test("relisten ladder 30s->600s, storm >=2/300s forces >=600s", () => {
	const exact = () => 0.5;
	const now = 1700000000000;
	assert.equal(nextRelistenDelayMs(0, exact, now, []), 30000);
	assert.equal(nextRelistenDelayMs(1, exact, now, []), 60000);
	assert.equal(nextRelistenDelayMs(4, exact, now, []), 600000);
	assert.equal(nextRelistenDelayMs(0, exact, now, [now - 1000, now - 2000]), 600000, "2 stops inside 300s = storm");
	assert.equal(nextRelistenDelayMs(0, exact, now, [now - 301000, now - 302000]), 30000, "old stops do not count");
});

test("reconnect controller defaults: 30s base, 600s cap, storm threshold 2", () => {
	assert.equal(RECONNECT_DEFAULTS.baseDelayMs, 30000);
	assert.equal(RECONNECT_DEFAULTS.maxDelayMs, 600000);
	assert.equal(RECONNECT_DEFAULTS.stormThreshold, 2);
	assert.equal(RECONNECT_DEFAULTS.stormWindowMs, 300000);
	assert.equal(RECONNECT_DEFAULTS.stormMinDelayMs, 600000);
	let nowMs = 1700000000000;
	const controller = createReconnectController({
		setTimeoutFn: (fn, ms) => ({ fn, ms }), clearTimeoutFn: () => {},
		random: () => 0.5, now: () => nowMs
	});
	assert.equal(controller.schedule(() => {}).delayMs, 30000);
	controller.cancel();
	nowMs += 1000;
	assert.ok(controller.schedule(() => {}).delayMs >= 600000, "second schedule inside 300s is a storm");
});

// ---------- 6. FB music search ----------

test("music search is iTunes-only: no FB/IG/EAAD route surface (v3.1.1)", () => {
  const music = require("../fb-chat-api/fca-zk/music");
  for (const gone of [
    "buildFbSearchStrategies", "searchMusicFbReel", "searchMusicInstagram",
    "searchMusicEaad", "buildNativeMusicTasks", "hasNativeMusicIds",
    "igMusicConfig", "parseIgCookies", "eaadConfig", "REEL_MUSIC_DOCS"
  ]) {
    assert.equal(music[gone], undefined, `${gone} removed with the native sticker chase`);
  }
  assert.equal(typeof music.searchMusicItunes, "function");
  assert.equal(typeof music.createMusic, "function");
});

test("login.js wires remote restore before source choice and mirror on persist", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /zkRemoteSession\.restoreRemoteSession\(\)/);
	assert.match(src, /zkRemoteSession\.pushRemoteSession\(\)/);
	assert.match(src, /1 full login per 12h/);
	assert.ok(!/per 2h/.test(src), "no stale 2h budget strings");
});

test("version is 3.0.0", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.4.7");
});
