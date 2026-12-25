"use strict";

/**
 * ZK Bot v2.9.28 — anti-suspension hardening tests (by ZK Zihad).
 *
 * Covers: warm-session preference (account.session.json),
 * persisted login history + 24h counting, the 1-per-6h login budget (v2.9.90)
 * cap (incl. restart seeding), send pacing (per-thread gap +
 * global token bucket), and one consistent desktop
 * fingerprint across every Facebook-facing path.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");

function freshStore() {
	const p = require.resolve(path.join(FORK, "bot/login/zkSessionStore.js"));
	delete require.cache[p];
	return require(p);
}

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-antisuspend-"));
}

const APPSTATE = [
	{ key: "c_user", value: "100000000000001" },
	{ key: "xs", value: "fake-xs" },
	{ key: "fr", value: "fake-fr" }
];

function writeJson(file, data) {
	fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function setMtime(file, ms) {
	const d = new Date(ms);
	fs.utimesSync(file, d, d);
}

// ---------- warm-session preference ----------

test("session file newer than account.txt wins on boot", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	writeJson(accountFile, APPSTATE);
	writeJson(sessionFile, { savedAt: 2000, appState: APPSTATE, loginHistory: [{ at: 1500, kind: "boot" }] });
	setMtime(accountFile, 1000);
	setMtime(sessionFile, 2000);

	const choice = store.chooseAppStateSource({ accountFile, sessionFile, backupFile });
	assert.equal(choice.source, "session");
	assert.deepEqual(choice.appState.map(i => i.key), ["c_user", "xs", "fr"]);
	assert.equal(choice.loginHistory.length, 1);
});

test("session file older than account.txt does not win", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	writeJson(accountFile, APPSTATE);
	writeJson(sessionFile, { savedAt: 1000, appState: APPSTATE, loginHistory: [] });
	setMtime(accountFile, 2000);
	setMtime(sessionFile, 1000);

	const choice = store.chooseAppStateSource({ accountFile, sessionFile, backupFile });
	assert.equal(choice.source, "account", "fresher operator cookie stays authoritative");
});

test("dead session file falls back to account.txt", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	writeJson(accountFile, APPSTATE);
	fs.writeFileSync(sessionFile, "{ not json");
	setMtime(accountFile, 1000);
	setMtime(sessionFile, 2000);

	const choice = store.chooseAppStateSource({ accountFile, sessionFile, backupFile });
	assert.equal(choice.source, "account", "invalid session file is ignored");
});

test("session file without xs is structurally dead and ignored", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	writeJson(accountFile, APPSTATE);
	writeJson(sessionFile, { savedAt: 2000, appState: [{ key: "c_user", value: "1" }], loginHistory: [] });
	setMtime(accountFile, 1000);
	setMtime(sessionFile, 2000);

	const choice = store.chooseAppStateSource({ accountFile, sessionFile, backupFile });
	assert.equal(choice.source, "account");
});

test("operator token format in account.txt wins over a newer session file", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	fs.writeFileSync(accountFile, "EAAAAfake-token");
	writeJson(sessionFile, { savedAt: 2000, appState: APPSTATE, loginHistory: [] });
	setMtime(accountFile, 1000);
	setMtime(sessionFile, 2000);

	const choice = store.chooseAppStateSource({ accountFile, sessionFile, backupFile });
	assert.equal(choice.source, "account", "deliberate operator format is never second-guessed");
});

// ---------- persistence + login history ----------

test("persistAppState writes account.session.json and preserves login history", () => {
	const store = freshStore();
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	const now = 1700000000000;

	const rec = store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now - 1000 });
	assert.equal(rec.last24h, 1);
	assert.equal(rec.recorded, false, "no session file yet — history held in-process");

	const result = store.persistAppState({ accountFile, sessionFile, backupFile, appState: APPSTATE, nowMs: now });
	assert.equal(result.sessionWritten, true);
	assert.equal(result.accountWritten, true);
	assert.equal(result.backupWritten, true);

	const parsed = store.readSessionFile(sessionFile);
	assert.ok(parsed, "session file parses");
	assert.equal(parsed.savedAtMs, now);
	assert.equal(parsed.loginHistory.length, 1, "pending login history persisted with the session");
	assert.equal(parsed.loginHistory[0].kind, "boot");

	const rec2 = store.recordLoginAttempt({ sessionFile, kind: "relogin", nowMs: now + 1000 });
	assert.equal(rec2.recorded, true, "existing session file updated in place");
	assert.equal(rec2.last24h, 2);
	assert.equal(rec2.lastHour, 2);
	assert.equal(store.readSessionFile(sessionFile).loginHistory.length, 2);
});

test("login history prunes entries older than 24h", () => {
	const store = freshStore();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const now = 1700000000000;
	store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now - 25 * 3600000 });
	const rec = store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now });
	assert.equal(rec.last24h, 1, "25h-old attempt pruned");
	assert.equal(store.loginsInWindow(rec.loginHistory, 3600000, now).length, 1);
});

// ---------- login budget: 1 per 6h, restart-proof (v2.9.90) ----------

function fakeRecoveryDeps() {
	const timers = [];
	let nowMs = 1700000000000;
	return {
		timers,
		now: () => nowMs,
		advance: (ms) => { nowMs += ms; },
		setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
		clearTimeoutFn: (t) => { t.cleared = true; }
	};
}

test("recovery budgets full logins at 1 per rolling 24 hours", async () => {
	const { createSessionRecovery, MAX_ATTEMPTS_PER_HOUR, LOGIN_BUDGET_WINDOW_MS } = require(path.join(FORK, "bot/login/zkRecovery.js"));
	// v2.9.90 spec change: budget tightened from 2/hour to 1 per 6h.
	assert.equal(MAX_ATTEMPTS_PER_HOUR, 1, "v2.9.90 login budget");
	assert.equal(LOGIN_BUDGET_WINDOW_MS, 24 * 3600000);
	const deps = fakeRecoveryDeps();
	let relogins = 0;
	const recovery = createSessionRecovery({
		relogin: async () => { relogins++; },
		...deps
	});

	let r = recovery.reportSessionDead("auth");
	assert.equal(r.delayMs, 1800000, "first retry at 30m");
	await deps.timers[deps.timers.length - 1].fn();
	assert.equal(relogins, 1);

	// One login executed: the budget (1 per 6h) defers the next
	// attempt until the executed login leaves the 6h window —
	// the 15m ladder step alone would breach the budget.
	r = recovery.reportSessionDead("auth");
	assert.equal(r.delayMs, 24 * 3600000, "budget defers second login to the 24h boundary");
	assert.equal(recovery.getState().attemptsInWindow, 1);
	assert.equal(recovery.getState().budgetWindowMs, 24 * 3600000);
});

test("recovery budget is seeded from persisted login history (restart-proof)", () => {
	const { createSessionRecovery } = require(path.join(FORK, "bot/login/zkRecovery.js"));
	const deps = fakeRecoveryDeps();
	const t0 = deps.now();
	const recovery = createSessionRecovery({
		relogin: async () => {},
		initialAttemptTimestamps: [t0 - 600000], // 1 login 10m ago, pre-restart
		...deps
	});
	const r = recovery.reportSessionDead("auth");
	// v2.9.90: budget 1 per 6h — the seeded login leaves the
	// window at t0-600000+21600000; the 5m ladder step must be
	// deferred to that boundary.
	assert.equal(r.delayMs, 85800000, `seeded budget defers first post-restart login (${r.delayMs}ms)`);
	assert.equal(recovery.getState().attemptsInWindow, 1);
});

// ---------- send pacing ----------

function fakeClock() {
	let nowMs = 1700000000000;
	const timers = [];
	return {
		now: () => nowMs,
		setTimeoutFn: (fn, ms) => { const t = { fn, at: nowMs + ms }; timers.push(t); return t; },
		async advance(ms) {
			nowMs += ms;
			for (;;) {
				const due = timers.filter(t => t.at <= nowMs);
				if (!due.length) break;
				for (const t of due) {
					timers.splice(timers.indexOf(t), 1);
					t.fn();
				}
				// let promise continuations run and schedule more timers
				await new Promise(r => setImmediate(r));
			}
			await new Promise(r => setImmediate(r));
		}
	};
}

test("pacer: lone send is immediate, same-thread burst waits 3000ms", async () => {
	// v3.0.0 spec change: per-thread gap 1200ms -> 2000ms.
	const { createSendPacer } = require(path.join(FORK, "bot/login/zkSendPacing.js"));
	const clock = fakeClock();
	const pacer = createSendPacer({ now: clock.now, setTimeoutFn: clock.setTimeoutFn });

	let first = false;
	let second = false;
	const p1 = pacer.acquire("t1").then(() => { first = true; });
	await clock.advance(0);
	await p1;
	assert.equal(first, true, "first send immediate (fast commands stay fast)");

	const p2 = pacer.acquire("t1").then(() => { second = true; });
	await clock.advance(2999);
	assert.equal(second, false, "second send in same thread held by 3000ms gap");
	await clock.advance(1);
	await p2;
	assert.equal(second, true, "second send released at 3000ms");
});

test("pacer: global bucket allows burst of 2, then queues at 6/minute", async () => {
	// v3.0.0 spec change: global rate 12/min -> 8/min, burst 5 -> 3.
	const { createSendPacer } = require(path.join(FORK, "bot/login/zkSendPacing.js"));
	const clock = fakeClock();
	const pacer = createSendPacer({ now: clock.now, setTimeoutFn: clock.setTimeoutFn });

	const done = [];
	const pending = [];
	for (let i = 0; i < 3; i++) {
		pending.push(pacer.acquire(`thread-${i}`).then(() => done.push(i)));
	}
	await clock.advance(0);
	assert.equal(done.length, 2, "burst capacity sends immediately");
	await clock.advance(9999);
	assert.equal(done.length, 2, "3rd send waits for token refill (6/min = 1 per 10s)");
	await clock.advance(1);
	await Promise.all(pending);
	assert.equal(done.length, 3, "3rd send released after refill");
});

test("pacer: disabled pacing never delays", async () => {
	const { createSendPacer } = require(path.join(FORK, "bot/login/zkSendPacing.js"));
	const clock = fakeClock();
	const pacer = createSendPacer({ enabled: false, now: clock.now, setTimeoutFn: clock.setTimeoutFn });
	let done = 0;
	await Promise.all([pacer.acquire("a"), pacer.acquire("a"), pacer.acquire("b")].map(p => p.then(() => done++)));
	assert.equal(done, 3);
});

// ---------- one consistent fingerprint ----------

test("one canonical desktop UA across fingerprint, FCA ZK, engine and config", () => {
	const zkFingerprint = require(path.join(FORK, "bot/login/zkFingerprint.js"));
	const zkFcaSession = require(path.join(FORK, "fb-chat-api/fca-zk/session.js"));
	const zkFcaLogin = require(path.join(FORK, "fb-chat-api/fca-zk/login.js"));
	const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));
	const config = JSON.parse(fs.readFileSync(path.join(FORK, "config.json"), "utf8"));

	const ua = zkFingerprint.ZK_USER_AGENT;
	assert.match(ua, /Windows NT 10\.0.*Chrome\/131\.0\.0\.0/, "desktop Chrome UA");
	assert.equal(zkFcaSession.DEFAULT_USER_AGENT, ua, "FCA ZK session default matches");
	assert.equal(zkFcaLogin.DESKTOP_UA, ua, "FCA ZK login desktop UA matches");
	assert.equal(zkEngine.ZK_CANONICAL_UA, ua, "engine canonical UA matches");
	assert.equal(config.facebookAccount.userAgent, ua, "config UA matches (no Android string)");

	// v2.9.87: mapNxOptions removed with the nx engine.
	assert.equal(zkEngine.mapZkOptions({ userAgent: "Android/evil" }).userAgent, ua, "zk options force canonical UA");
	assert.equal(zkEngine.mapZkOptions({}).userAgent, ua, "zk options default to canonical UA");

	const headers = zkFingerprint.zkFingerprintHeaders();
	assert.equal(headers["User-Agent"], ua);
	assert.equal(headers["Accept-Language"], "en-US,en;q=0.9");
	assert.equal(zkFingerprint.ZK_LOCALE, "en_US");
});

test("session files are gitignored", () => {
	const gitignore = fs.readFileSync(path.join(FORK, ".gitignore"), "utf8");
	assert.ok(gitignore.includes("account.session.json"), "account.session.json ignored");
	assert.ok(gitignore.includes("database/zk-session-backups/"), "session backups ignored");
});
