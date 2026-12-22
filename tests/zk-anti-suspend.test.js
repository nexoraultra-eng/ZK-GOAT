"use strict";

/**
 * ZK Bot v2.4.0 — anti-suspension / session hardening mock tests.
 *
 * Live context (2026-12-18): Facebook killed the bot session
 * mid-run (login_blocked, checkpoint on the credential path)
 * after several deploys/logins in one evening from a datacenter
 * IP. These tests pin the gentler policy: slower auth backoff,
 * a login budget (v2.9.90: 1 per 6h), a 6h credential pause on checkpoint,
 * atomic session persistence with backup preference, honest
 * /uptime session states, and human-like reply jitter.
 * No real Facebook connection; no real credentials.
 *
 * Run: node --test tests/zk-anti-suspend.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

// utils.js reads global.GoatBot.config.credentials at load time.
global.GoatBot = {
	config: {
		credentials: { gmailAccount: {} },
		antiSuspend: {}
	}
};

const { createSessionRecovery, NETWORK_RECOVERY_DELAYS_MS } = require(path.join(FORK, "bot/login/zkRecovery.js"));
const { createCredentialFallback, CHECKPOINT_PAUSE_MS, RATE_LIMIT_PAUSE_MS } = require(path.join(FORK, "bot/login/zkCredentialFallback.js"));
const zkSessionStore = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const { createSessionStatusTracker } = require(path.join(FORK, "bot/login/zkSessionStatus.js"));
const zkAntiSuspend = require(path.join(FORK, "bot/login/zkAntiSuspend.js"));
const healthServer = require(path.join(FORK, "bot/healthServer.js"));
const zkFca = require(path.join(FORK, "scripts/cmds/assets/zkFca.js"));
const utils = require(path.join(FORK, "utils.js"));

const FAKE_APPSTATE = [
	{ key: "c_user", value: "100000000000001" },
	{ key: "xs", value: "fake-xs-value" },
	{ key: "datr", value: "fake-datr-value" },
	{ key: "fr", value: "fake-fr-value" }
];

function fakeTimers() {
	const timers = [];
	return {
		timers,
		setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
		clearTimeoutFn: (t) => { t.cleared = true; }
	};
}

// ---------- recovery: class ladders + login budget ----------

test("network failures keep the faster 1m/3m/10m ladder under the login budget", async () => {
	assert.deepEqual([...NETWORK_RECOVERY_DELAYS_MS], [60000, 180000, 600000]);
	const ft = fakeTimers();
	const t = 1700000000000;
	const recovery = createSessionRecovery({ relogin: async () => {}, now: () => t, ...ft });

	let r = recovery.reportSessionDead("network");
	assert.deepEqual([r.delayMs, r.attempt], [60000, 1]);
	await ft.timers[0].fn();
	// v2.9.90: one login executed — the 1-per-6h budget defers
	// the next attempt to the 6h boundary, above the 3m ladder.
	r = recovery.reportSessionDead("network");
	assert.deepEqual([r.delayMs, r.attempt], [21600000, 2], "budget defers 2nd network login");
	await ft.timers[1].fn();
	r = recovery.reportSessionDead("network");
	assert.equal(r.attempt, 3);
	assert.equal(r.delayMs, 21600000, "budget still defers 3rd network login");
});

test("auth and network backoff counters are independent", async () => {
	const ft = fakeTimers();
	const t = 1700000000000;
	const recovery = createSessionRecovery({ relogin: async () => {}, now: () => t, ...ft });

	let r = recovery.reportSessionDead("auth");
	assert.deepEqual([r.delayMs, r.attempt], [300000, 1]);
	await ft.timers[0].fn();
	r = recovery.reportSessionDead("network");
	// Network counter starts at its own first step (attempt 1),
	// but the v3.0.0 budget (1 login per 6h, shared across
	// classes) defers execution past the 1m ladder step.
	assert.deepEqual([r.delayMs, r.attempt], [21600000, 1], "network counter independent, budget shared");
	await ft.timers[1].fn();
	r = recovery.reportSessionDead("auth");
	assert.equal(r.attempt, 2, "auth counter resumes at its second step");
	assert.equal(r.delayMs, 21600000, "budget defers");
	const state = recovery.getState();
	assert.equal(state.authAttempt, 2);
	assert.equal(state.networkAttempt, 1);
});

test("at most 1 re-login per rolling 6 hours; the 2nd is deferred", async () => {
	// v2.9.90 spec change: budget tightened from 2/hour to 1 per 6h.
	const ft = fakeTimers();
	const logs = [];
	let t = 1000000;
	const recovery = createSessionRecovery({
		relogin: async () => {},
		log: (line) => logs.push(line),
		now: () => t,
		...ft
	});

	// One network attempt executed at t (the budget's one login).
	recovery.reportSessionDead("network");
	await ft.timers[ft.timers.length - 1].fn();
	assert.equal(recovery.getState().attemptsInWindow, 1);

	// 2nd: ladder says 3m, but the budget pushes execution to t+6h.
	const r = recovery.reportSessionDead("network");
	assert.equal(r.delayMs, 21600000, "deferred until the executed login leaves the 6h window");
	assert.equal(r.nextRetryAt, t + 21600000);
	assert.ok(logs.some(l => l.includes("Login budget reached (1 per 6h)")));
	assert.equal(recovery.getState().nextRetryAt, t + 21600000);

	// The deferred login executes at the boundary; once it too
	// ages out of the window, the ladder delay applies again.
	t += 21600001;
	await ft.timers[ft.timers.length - 1].fn();
	t += 2 * 21600001; // v3.0.0: clear both logins from the 6h window
	const r2 = recovery.reportSessionDead("network");
	assert.equal(r2.delayMs, 600000, "ladder applies once the budget window is clear");
});

test("healthy listen resets counters but keeps the budget attempt window", async () => {
	const ft = fakeTimers();
	let t = 5000000;
	const recovery = createSessionRecovery({ relogin: async () => {}, now: () => t, ...ft });
	recovery.reportSessionDead("auth");
	await ft.timers[0].fn();
	recovery.reportHealthy();
	const state = recovery.getState();
	assert.equal(state.attempt, 0);
	assert.equal(state.authAttempt, 0);
	assert.equal(state.attemptsInWindow, 1, "attempt history survives recovery (no fresh burst)");
	assert.equal(state.nextRetryAt, null);
});

// ---------- credential fallback: checkpoint pause ----------

function makeFallback(overrides = {}) {
	const logs = [];
	let t = overrides.startAt || 10000000;
	const fallback = createCredentialFallback({
		log: (line) => logs.push(line),
		classify: overrides.classify || ((err) => (err && err.zkClass) || "unknown"),
		isCheckpoint: overrides.isCheckpoint || ((err) => Boolean(err && err.checkpoint)),
		timeoutMs: overrides.timeoutMs || 5000,
		now: () => t,
		attemptCredentialLogin: overrides.attemptCredentialLogin || (async () => FAKE_APPSTATE)
	});
	return { fallback, logs, advance: (ms) => { t += ms; }, now: () => t };
}

test("checkpoint classification pauses credential attempts for 6h (survives cycle reset)", async () => {
	let calls = 0;
	let failWithCheckpoint = true;
	const { fallback, logs, advance, now } = makeFallback({
		attemptCredentialLogin: async () => {
			calls++;
			if (failWithCheckpoint) {
				const err = new Error("checkpoint required");
				err.checkpoint = true;
				throw err;
			}
			return FAKE_APPSTATE;
		}
	});

	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, true);
	assert.equal(r.success, false);
	assert.equal(r.credentialPausedUntil, now() + CHECKPOINT_PAUSE_MS);
	assert.ok(logs.some(l => l.includes("Credential login paused (checkpoint")));

	// A new recovery cycle must NOT re-enable password attempts.
	fallback.resetCycle();
	const paused = await fallback.maybeFallback("auth");
	assert.equal(paused.attempted, false);
	assert.equal(paused.reason, "checkpoint-paused");
	assert.equal(calls, 1, "no password attempt while paused");

	// After 6h the pause expires and credential login is allowed again.
	advance(CHECKPOINT_PAUSE_MS + 1);
	failWithCheckpoint = false;
	const resumed = await fallback.maybeFallback("auth");
	assert.equal(resumed.attempted, true);
	assert.equal(resumed.success, true);
	assert.ok(logs.some(l => l.includes("Credential login pause ended")));
});

test("healthy session clears the credential pause", async () => {
	const { fallback, logs } = makeFallback({
		attemptCredentialLogin: async () => {
			const err = new Error("checkpoint");
			err.checkpoint = true;
			throw err;
		}
	});
	await fallback.maybeFallback("checkpoint");
	assert.equal(fallback.isPaused(), true);
	fallback.reportHealthy();
	assert.equal(fallback.isPaused(), false);
	assert.ok(logs.some(l => l.includes("credential login pause cleared")));
});

test("wrong-password pauses 6h; rate-limit pauses 1h; timeout does not pause", async () => {
	const wrongPw = makeFallback({
		attemptCredentialLogin: async () => {
			const err = new Error("bad password");
			err.zkClass = "wrong-password";
			throw err;
		}
	});
	const r1 = await wrongPw.fallback.maybeFallback("auth");
	assert.equal(r1.credentialPausedUntil, wrongPw.now() + CHECKPOINT_PAUSE_MS);
	assert.ok(wrongPw.logs.some(l => l.includes("Credential login paused (wrong-password")));

	const rateLimited = makeFallback({
		attemptCredentialLogin: async () => {
			const err = new Error("slow down");
			err.zkClass = "rate-limit";
			throw err;
		}
	});
	const r2 = await rateLimited.fallback.maybeFallback("auth");
	assert.equal(r2.credentialPausedUntil, rateLimited.now() + RATE_LIMIT_PAUSE_MS);

	const timedOut = makeFallback({
		timeoutMs: 30,
		attemptCredentialLogin: () => new Promise(() => {})
	});
	const r3 = await timedOut.fallback.maybeFallback("auth");
	assert.equal(r3.attempted, true);
	assert.equal(r3.success, false);
	assert.equal(timedOut.fallback.isPaused(), false, "a bare timeout is not checkpoint evidence");
	assert.ok(timedOut.logs.some(l => l.includes("Checkpoint/2FA detected")));
});

test("noteCheckpoint (cookie-refresh evidence) pauses credential attempts", async () => {
	let calls = 0;
	const { fallback } = makeFallback({
		attemptCredentialLogin: async () => { calls++; return FAKE_APPSTATE; }
	});
	fallback.noteCheckpoint("cookie refresh");
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, false);
	assert.equal(r.reason, "checkpoint-paused");
	assert.equal(calls, 0);
	assert.equal(fallback.getState().pauseReason, "checkpoint");
});

// ---------- session store: persistence + source preference ----------

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-session-store-"));
}

test("persistAppState writes account.txt + latest.json atomically, filtered", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "backups", "latest.json");
	const result = zkSessionStore.persistAppState({
		accountFile,
		backupFile,
		sessionFile: path.join(dir, "account.session.json"),
		appState: [...FAKE_APPSTATE, { key: "unwanted", value: "x" }],
		filterFn: (items) => items.filter(i => ["c_user", "xs", "datr"].includes(i.key))
	});
	assert.deepEqual([result.accountWritten, result.backupWritten], [true, true]);
	const account = JSON.parse(fs.readFileSync(accountFile, "utf8"));
	const backup = JSON.parse(fs.readFileSync(backupFile, "utf8"));
	assert.deepEqual(account.map(i => i.key), ["c_user", "xs", "datr"]);
	assert.deepEqual(backup, account);
	// no temp files left behind
	const leftovers = [];
	const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.includes(".tmp-")) leftovers.push(p); } };
	walk(dir);
	assert.deepEqual(leftovers, []);
	fs.rmSync(dir, { recursive: true, force: true });
});

test("persistAppState refuses a structurally invalid appstate", () => {
	const dir = tmpDir();
	const result = zkSessionStore.persistAppState({
		accountFile: path.join(dir, "account.txt"),
		backupFile: path.join(dir, "latest.json"),
		sessionFile: path.join(dir, "account.session.json"),
		appState: [{ key: "c_user", value: "1000" }] // no xs
	});
	assert.deepEqual([result.accountWritten, result.backupWritten], [false, false]);
	assert.equal(fs.existsSync(path.join(dir, "account.txt")), false);
	fs.rmSync(dir, { recursive: true, force: true });
});

function writeWithMtime(file, content, mtimeMs) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
	const d = new Date(mtimeMs);
	fs.utimesSync(file, d, d);
}

test("chooseAppStateSource prefers the newer valid backup", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "latest.json");
	writeWithMtime(accountFile, JSON.stringify(FAKE_APPSTATE), 1000000);
	writeWithMtime(backupFile, JSON.stringify(FAKE_APPSTATE), 2000000);
	const choice = zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") });
	assert.equal(choice.source, "backup");
	assert.ok(zkSessionStore.isStructurallyValidAppState(choice.appState));
	assert.ok(!choice.reason.includes("fake-xs-value"), "reason never carries cookie values");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("chooseAppStateSource keeps account.txt when it is newer", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "latest.json");
	writeWithMtime(backupFile, JSON.stringify(FAKE_APPSTATE), 1000000);
	writeWithMtime(accountFile, JSON.stringify(FAKE_APPSTATE), 2000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "account");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("chooseAppStateSource falls back to backup when account.txt is invalid or empty", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "latest.json");
	writeWithMtime(backupFile, JSON.stringify(FAKE_APPSTATE), 1000000);

	writeWithMtime(accountFile, "[broken json", 3000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "backup", "invalid account loses even when newer");

	writeWithMtime(accountFile, "", 3000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "backup", "empty account loses");

	fs.rmSync(accountFile);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "backup", "missing account loses");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("chooseAppStateSource never overrides operator formats (token/credentials)", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "latest.json");
	writeWithMtime(backupFile, JSON.stringify(FAKE_APPSTATE), 9000000);

	writeWithMtime(accountFile, "EAAAAfake-token-value", 1000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "account", "token format wins");

	writeWithMtime(accountFile, "bot@example.com\nfake-password", 1000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "account", "credential lines win");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("chooseAppStateSource: cookie-string account vs newer backup; none when both absent", () => {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const backupFile = path.join(dir, "latest.json");
	writeWithMtime(accountFile, "c_user=1000; xs=fake-xs-value; datr=fake-datr-value", 1000000);
	writeWithMtime(backupFile, JSON.stringify(FAKE_APPSTATE), 2000000);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "backup");

	fs.rmSync(accountFile);
	fs.rmSync(backupFile);
	assert.equal(zkSessionStore.chooseAppStateSource({ accountFile, backupFile, sessionFile: path.join(dir, "account.session.json") }).source, "none");
	fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- session status tracker ----------

test("status tracker surfaces online/checkpoint/recovery/can't-login with next retry", () => {
	let t = 20000000;
	const mirrored = [];
	const tracker = createSessionStatusTracker({ now: () => t, mirror: (v) => mirrored.push(v) });

	let s = tracker.getStatus();
	assert.equal(s.statusAccountBot, "recovery");
	assert.equal(s.sessionState, "starting");
	assert.equal(s.nextRetryAt, null);

	s = tracker.setSessionDead("checkpoint", { nextRetryAtMs: t + 300000 });
	assert.equal(s.statusAccountBot, "checkpoint");
	assert.equal(s.errorClass, "checkpoint");
	assert.equal(s.retryInSeconds, 300);
	assert.equal(s.nextRetryAt, new Date(t + 300000).toISOString());

	s = tracker.setSessionDead("auth", { nextRetryAtMs: t + 900000 });
	assert.equal(s.statusAccountBot, "recovery");
	assert.equal(s.retryInSeconds, 900);

	s = tracker.setCantLogin({ nextRetryAtMs: t + 600000 });
	assert.equal(s.statusAccountBot, "can't login");

	s = tracker.setOnline();
	assert.equal(s.statusAccountBot, "online");
	assert.equal(s.nextRetryAt, null);
	assert.equal(s.errorClass, null);
	assert.deepEqual(mirrored, ["checkpoint", "recovery", "can't login", "online"]);
});

test("status tracker exposes credential pause only while active", () => {
	let t = 30000000;
	const tracker = createSessionStatusTracker({ now: () => t });
	tracker.setCheckpoint({ credentialPausedUntilMs: t + 3600000 });
	assert.equal(tracker.getStatus().credentialPausedUntil, new Date(t + 3600000).toISOString());
	t += 3600001;
	assert.equal(tracker.getStatus().credentialPausedUntil, null, "expired pause is not surfaced");
});

// ---------- pacing: jitter + MQTT restart floor ----------

test("humanJitterMs stays within 0-150ms and honours the disable switch", () => {
	// v2.9.9 speed rework: default jitter dropped 200-800 -> 0-150.
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0), 0);
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999), 150);
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.5), 75);
	for (let i = 0; i < 200; i++) {
		const v = zkAntiSuspend.humanJitterMs({});
		assert.ok(v >= 0 && v <= 150, `jitter ${v} in bounds`);
	}
	// Fast local commands skip the jitter entirely.
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999, "uptime"), 0);
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999, "ping"), 0);
	assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999, "sing"), 150);
	// Config bounds override.
	assert.equal(zkAntiSuspend.humanJitterMs({ antiSuspend: { jitterMinMs: 100, jitterMaxMs: 200 } }, () => 0), 100);
	assert.equal(zkAntiSuspend.humanJitterMs({ antiSuspend: { jitterMinMs: 100, jitterMaxMs: 200 } }, () => 0.999999), 200);
	assert.equal(zkAntiSuspend.humanJitterMs({ antiSuspend: { humanDelay: false } }), 0);
	assert.equal(zkAntiSuspend.isHumanDelayEnabled({}), true);
	assert.equal(zkAntiSuspend.isHumanDelayEnabled({ antiSuspend: "note string" }), true);
	assert.equal(zkAntiSuspend.isHumanDelayEnabled({ antiSuspend: { humanDelay: false } }), false);
});

test("zkFca typingDelay resolves and humanJitterMs respects config", async () => {
	global.GoatBot.config.antiSuspend = {};
	assert.equal(zkFca.humanJitterMs(() => 0), 0);
	assert.equal(zkFca.humanJitterMs(() => 0.999999), 150);
	let typingEnded = false;
	const api = {
		sendTypingIndicator: () => () => { typingEnded = true; }
	};
	await zkFca.typingDelay(api, "thread-1", 24);
	assert.equal(typingEnded, true);
	global.GoatBot.config.antiSuspend = { humanDelay: false };
	assert.equal(zkFca.humanJitterMs(), 0);
	global.GoatBot.config.antiSuspend = {};
});

test("utils message.reply applies human jitter before sending", async () => {
	const sent = [];
	const api = {
		sendMessage: async (form, threadID, callback, messageID) => {
			sent.push({ form, threadID, messageID, at: Date.now() });
			return { messageID: "m1" };
		}
	};
	const event = { threadID: "t1", messageID: "orig1" };

	// v2.9.9: default jitter is 0-150ms; pin the bounds so the
	// applied delay is deterministic for this timing assertion.
	global.GoatBot.config.antiSuspend = { jitterMinMs: 120, jitterMaxMs: 120 };
	const startEnabled = Date.now();
	await utils.message(api, event).reply("hello");
	const enabledElapsed = sent[0].at - startEnabled;
	assert.ok(enabledElapsed >= 110, `jitter applied (${enabledElapsed}ms)`);
	assert.equal(sent[0].messageID, "orig1");

	global.GoatBot.config.antiSuspend = { humanDelay: false };
	const startDisabled = Date.now();
	await utils.message(api, event).reply("hello again");
	const disabledElapsed = sent[1].at - startDisabled;
	assert.ok(disabledElapsed < 110, `no jitter when disabled (${disabledElapsed}ms)`);
	global.GoatBot.config.antiSuspend = {};
});

test("effectiveMqttRestartMs floors the legacy 1h at 24h, honours explicit override", () => {
	let r = zkAntiSuspend.effectiveMqttRestartMs({ restartListenMqtt: { timeRestart: 3600000 } });
	assert.deepEqual([r.intervalMs, r.floored], [86400000, true]);

	r = zkAntiSuspend.effectiveMqttRestartMs({ restartListenMqtt: { timeRestart: 43200000 } });
	assert.deepEqual([r.intervalMs, r.floored], [86400000, true], "12h is under the 24h floor (v3.4.5)");

	r = zkAntiSuspend.effectiveMqttRestartMs({ restartListenMqtt: { timeRestart: 172800000 } });
	assert.deepEqual([r.intervalMs, r.floored], [172800000, false]);

	r = zkAntiSuspend.effectiveMqttRestartMs({
		antiSuspend: { mqttRestartMs: 3600000 },
		restartListenMqtt: { timeRestart: 3600000 }
	});
	assert.deepEqual([r.intervalMs, r.floored], [3600000, false], "explicit override wins over the floor");

	r = zkAntiSuspend.effectiveMqttRestartMs({ antiSuspend: { mqttRestartMs: 60000 } });
	assert.deepEqual([r.intervalMs, r.floored], [1800000, true], "override sanity floor 30m");

	r = zkAntiSuspend.effectiveMqttRestartMs({});
	assert.equal(r.intervalMs, 86400000);
	assert.equal(r.configuredMs, null);
});

// ---------- /uptime payload ----------

test("healthServer uptimePayload surfaces tracker state", () => {
	const previous = global.zkSessionStatusTracker;
	try {
		delete global.zkSessionStatusTracker;
		let payload = healthServer.uptimePayload();
		assert.equal(payload.statusAccountBot, "recovery");
		assert.equal(payload.sessionState, "starting");

		global.zkSessionStatusTracker = {
			getStatus: () => ({
				statusAccountBot: "checkpoint",
				sessionState: "checkpoint",
				errorClass: "checkpoint",
				nextRetryAt: "2026-12-18T01:00:00.000Z",
				retryInSeconds: 300,
				credentialPausedUntil: "2026-12-18T06:00:00.000Z",
				updatedAt: "2026-12-18T00:55:00.000Z"
			})
		};
		payload = healthServer.uptimePayload();
		assert.equal(payload.status, "error");
		assert.equal(payload.statusAccountBot, "checkpoint");
		assert.equal(payload.nextRetryAt, "2026-12-18T01:00:00.000Z");
		assert.equal(payload.credentialPausedUntil, "2026-12-18T06:00:00.000Z");
	} finally {
		if (previous === undefined) delete global.zkSessionStatusTracker;
		else global.zkSessionStatusTracker = previous;
	}
});

// ---------- login.js / wiring (static) ----------

test("login.js wires session store, status tracker, pause and MQTT floor", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.ok(src.includes("zkSessionStore.chooseAppStateSource"), "boot prefers freshest session");
	assert.ok(src.includes("persistFbstate("), "fbstate writes go through atomic persistence");
	assert.ok(src.includes("setSessionDeadStatus("), "session-dead publishes status + next retry");
	assert.ok(src.includes("effectiveMqttRestartMs("), "MQTT restart floor applied");
	assert.ok(src.includes('noteCheckpoint("cookie refresh")'), "cookie refresh respects checkpoint pause");
	assert.ok(src.includes("LOGIN_RETRY_STEPS_MS = [10, 30, 60]"), "gentler waiting-mode retries");
	assert.ok(src.includes("getCredentialFallback().reportHealthy()"), "healthy session clears credential pause");
	// no raw fbstate write bypassing the store (interactive prompt writes excluded)
	assert.ok(!src.includes("writeFileSync(dirAccount, JSON.stringify(filterKeysAppState"), "no direct fbstate write");
});

test("zkFca backup refreshes latest.json; utils applies jitter on send/reply", () => {
	const zkFcaSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/assets/zkFca.js"), "utf8");
	assert.ok(zkFcaSrc.includes('"latest.json"'), "guard backup feeds boot session preference");
	const utilsSrc = fs.readFileSync(path.join(FORK, "utils.js"), "utf8");
	assert.ok(utilsSrc.includes("await zkHumanDelay()"), "command replies are paced");
});
