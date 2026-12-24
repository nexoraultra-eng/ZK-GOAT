"use strict";

/**
 * ZK Bot v2.9.90 — anti-checkpoint hardening (by ZK Zihad).
 *
 * Live trigger: checkpoint 2026-12-20 20:50 +06 after 17 bot
 * deploys that day. Policies under test:
 *   1. login budget: 1 full login per rolling 2h (persisted
 *      history; fresh-cookie + warm-session bypasses);
 *      credential fallback only on auth-dead + no quiet mode
 *   2. checkpoint quiet mode default 24h
 *   3. MQTT reconnect 5s -> 60s cap + >=60s storm spacing
 *   4. send pacing >=1200ms/thread, <=12/min; typing <=1/5s/thread
 *   5. info caches: user/thread 30min TTL, thread list 10min floor
 *   6. boot jitter 5-20s before the first login attempt
 *   7. dtsg refresh failure-driven only (see zk-token-refresh)
 *
 * Run: node --test tests/zk-hardening-v2990.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const budget = require(path.join(FORK, "bot/login/zkLoginBudget.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const { createSessionRecovery, nextRelistenDelayMs, CHECKPOINT_QUIET_MS } =
	require(path.join(FORK, "bot/login/zkRecovery.js"));
const { createReconnectController, RECONNECT_DEFAULTS } =
	require(path.join(FORK, "fb-chat-api/src/zkReconnect.js"));
const pacing = require(path.join(FORK, "bot/login/zkSendPacing.js"));
const { createInfo, INFO_CACHE_TTL_MS, THREAD_LIST_REFRESH_MS } =
	require(path.join(FORK, "fb-chat-api/fca-zk/info.js"));

const HOUR = 3600000;
const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);

test("constants: v2.9.91", () => {
	assert.equal(require("../package.json").version, "3.4.5");
	assert.equal(budget.LOGIN_BUDGET_WINDOW_MS, 12 * HOUR); // v3.0.0: 6h window
	assert.equal(budget.LOGIN_BUDGET_MAX, 1);
	assert.equal(CHECKPOINT_QUIET_MS, 48 * HOUR, "quiet default 48h");
	assert.equal(pacing.DEFAULT_PER_THREAD_MS, 2000); // v3.0.0
	assert.equal(pacing.DEFAULT_PER_MINUTE, 8); // v3.0.0
	assert.equal(pacing.TYPING_MIN_GAP_MS, 8000); // v3.0.0
	assert.equal(INFO_CACHE_TTL_MS, 60 * 60000);
	assert.equal(THREAD_LIST_REFRESH_MS, 15 * 60000);
});

// ---------- 1. login budget ----------

test("budget: first login allowed, second inside 6h deferred to the boundary (v3.0.0)", () => {
	const now = 1700000000000;
	assert.deepEqual(
		budget.evaluateLoginBudget([], { nowMs: now, fingerprint: FP_A }),
		{ allowed: true, reason: "within-budget", waitMs: 0, countInWindow: 0, lastAt: null }
	);
	const history = [{ at: now - 30 * 60000, kind: "boot", fingerprint: FP_A }];
	const verdict = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: FP_A });
	assert.equal(verdict.allowed, false);
	assert.equal(verdict.reason, "budget-exhausted");
	assert.equal(verdict.waitMs, 690 * 60000, "waits until the blocking login leaves the 12h window");
	assert.equal(verdict.countInWindow, 1);
	// After the window passes the same cookie may log in again.
	const later = budget.evaluateLoginBudget(history, { nowMs: now + 690 * 60000, fingerprint: FP_A });
	assert.equal(later.allowed, true);
});

test("budget: fresh cookie and warm session bypass; unknown fingerprint does not", () => {
	const now = 1700000000000;
	const history = [{ at: now - 60000, kind: "boot", fingerprint: FP_A }];
	assert.equal(
		budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: FP_B }).reason,
		"fresh-cookie",
		"operator's fresh cookie is never budgeted"
	);
	assert.equal(
		budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: FP_A, warmSessionValid: true }).reason,
		"warm-session"
	);
	// A legacy history entry without a fingerprint cannot prove
	// freshness, so the budget still applies.
	const legacy = [{ at: now - 60000, kind: "boot" }];
	assert.equal(budget.evaluateLoginBudget(legacy, { nowMs: now, fingerprint: FP_B }).allowed, false);
});

test("budget: credential attempts budgeted separately by kind", () => {
	const now = 1700000000000;
	const history = [
		{ at: now - 60000, kind: "boot", fingerprint: FP_A },
		{ at: now - 30000, kind: "credential", fingerprint: FP_A }
	];
	// Cookie budget sees both; credential budget sees only its own.
	assert.equal(budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: FP_A }).allowed, false);
	const cred = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: FP_A, kinds: ["credential"] });
	assert.equal(cred.allowed, false);
	assert.equal(cred.waitMs, 12 * HOUR - 30000); // v3.0.0
	// A boot-only history leaves the credential budget open (the
	// dead-cookie remedy), and its success yields a fresh
	// fingerprint that then passes the cookie budget.
	const bootOnly = [{ at: now - 60000, kind: "boot", fingerprint: FP_A }];
	assert.equal(budget.evaluateLoginBudget(bootOnly, { nowMs: now, kinds: ["credential"] }).allowed, true);
});

test("budget: fingerprint persists through the session store round-trip", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-budget-"));
	const sessionFile = path.join(dir, "account.session.json");
	const now = 1700000000000;
	store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now, fingerprint: FP_A });
	// No session file yet: history is pending in-process. Persist
	// a session so the file round-trip is exercised.
	store.persistAppState({
		sessionFile,
		accountFile: path.join(dir, "account.txt"),
		backupFile: path.join(dir, "latest.json"),
		appState: [{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }],
		nowMs: now
	});
	const parsed = store.readSessionFile(sessionFile);
	assert.ok(parsed, "session file readable");
	assert.equal(parsed.loginHistory.length, 1);
	assert.equal(parsed.loginHistory[0].fingerprint, FP_A, "hash-only fingerprint persisted");
	assert.ok(!fs.readFileSync(sessionFile, "utf8").includes("secret"), "no cookie values beyond the session itself");
	// A non-hash fingerprint is dropped, never stored.
	const rec = store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now + 1000, fingerprint: "not-a-hash" });
	assert.equal(rec.loginHistory[rec.loginHistory.length - 1].fingerprint, undefined);
	assert.equal(rec.lastBudgetWindow, 2, "2h window count exposed for the guard log");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("recovery defaults enforce the 1-per-12h budget and 48h quiet (v3.0.0)", () => {
	const timers = [];
	let nowMs = 1700000000000;
	const recovery = createSessionRecovery({
		relogin: async () => {},
		setTimeoutFn: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
		clearTimeoutFn: () => {},
		now: () => nowMs
	});
	const state = recovery.getState();
	assert.equal(state.maxAttemptsPerHour, 1);
	assert.equal(state.budgetWindowMs, 12 * HOUR);
	assert.equal(state.checkpointQuietMs, 48 * HOUR);
});

// ---------- 6. boot jitter ----------

test("boot jitter stays within 5-20s", () => {
	assert.equal(budget.bootJitterMs(() => 0), 5000);
	assert.equal(budget.bootJitterMs(() => 0.999999), 20000);
	for (let i = 0; i < 50; i++) {
		const v = budget.bootJitterMs();
		assert.ok(v >= 5000 && v <= 20000, `jitter ${v} in bounds`);
	}
});

// ---------- 3. reconnect backoff + storm spacing ----------

test("relisten storm spacing: >=2 stops inside 120s force >=120s delay (v3.0.0)", () => {
	const exact = () => 0.5;
	const now = 1700000000000;
	// One recent stop: plain ladder (stop #3 -> 40s).
	assert.equal(nextRelistenDelayMs(2, exact, now, [now - 1000]), 40000);
	// Two recent stops: storm spacing wins over the ladder.
	assert.equal(nextRelistenDelayMs(2, exact, now, [now - 1000, now - 2000]), 120000);
	// Stops older than the storm window do not count (ladder base 10s).
	assert.equal(nextRelistenDelayMs(0, exact, now, [now - 121000, now - 122000]), 10000);
});

test("legacy reconnect controller: 10s->120s ladder with storm spacing (v3.0.0)", () => {
	assert.equal(RECONNECT_DEFAULTS.baseDelayMs, 10000);
	assert.equal(RECONNECT_DEFAULTS.maxDelayMs, 120000);
	let nowMs = 1700000000000;
	const timers = [];
	const controller = createReconnectController({
		setTimeoutFn: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
		clearTimeoutFn: () => {},
		random: () => 0.5, // zero jitter offset
		now: () => nowMs
	});
	assert.equal(controller.computeDelay(0), 10000);
	assert.equal(controller.computeDelay(1), 20000);
	assert.equal(controller.computeDelay(4), 120000, "120s cap");

	const noop = () => {};
	assert.equal(controller.schedule(noop).delayMs, 10000);
	timers.pop(); controller.cancel();
	// A second schedule inside 120s is already a storm (v3.0.0)
	// and must wait at least 120s.
	nowMs += 1000;
	const storm = controller.schedule(noop);
	assert.ok(storm.delayMs >= 120000, `storm spacing holds (${storm.delayMs}ms)`);
	controller.reset();
	assert.equal(controller.schedule(noop).delayMs, 10000, "reset clears storm history");
});

// ---------- 4. typing throttle ----------

test("typing throttler: one typing-on per thread per 8s (v3.0.0)", () => {
	let nowMs = 1700000000000;
	const throttler = pacing.createTypingThrottler({ now: () => nowMs });
	assert.equal(throttler.tryAcquire("t1"), true);
	assert.equal(throttler.tryAcquire("t1"), false, "second typing-on inside 8s skipped");
	assert.equal(throttler.tryAcquire("t2"), true, "other threads unaffected");
	nowMs += 7999;
	assert.equal(throttler.tryAcquire("t1"), false);
	nowMs += 1;
	assert.equal(throttler.tryAcquire("t1"), true, "allowed again at 8s");
	assert.equal(throttler.tryAcquire(""), false);
});

test("zkEngine typing contract honours the throttle", async () => {
	const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));
	let typingCalls = 0;
	const fakeApi = {
		getCurrentUserID: () => "1000",
		getAppState: () => [{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }],
		setOptions: () => {},
		sendMessage: async (msg, threadID) => ({ threadID: String(threadID), messageID: "mid.1" }),
		sendTypingIndicator: (threadID, isTyping, options, callback) => {
			typingCalls += 1;
			if (typeof callback === "function") callback(null, true);
			return Promise.resolve(true);
		},
		listenMqtt: () => ({ stopListening: (cb) => cb && cb(), stopListeningAsync: async () => {} })
	};
	let nowMs = 1700000000000;
	const throttler = pacing.createTypingThrottler({ now: () => nowMs });
	const adapted = zkEngine.adaptApi(fakeApi, { typingThrottler: throttler, log: { info() {}, warn() {}, error() {} } }, "zk");
	const end1 = adapted.sendTypingIndicator("t1", () => {});
	assert.equal(typingCalls, 1);
	const end2 = adapted.sendTypingIndicator("t1", () => {});
	assert.equal(typingCalls, 1, "second typing-on inside 8s never reaches Facebook");
	end1(() => {});
	assert.equal(typingCalls, 2, "typing-off is never throttled");
	nowMs += 8000;
	adapted.sendTypingIndicator("t1", () => {});
	assert.equal(typingCalls, 3, "typing allowed again after the gap");
	end2(() => {});
});

// ---------- 5. info caches ----------

function makeInfoHarness() {
	let nowMs = 1700000000000;
	const calls = { userInfo: 0, threadInfo: 0, threadList: 0 };
	const session = { getCurrentUserID: () => "1000" };
	const http = {
		postForm: async () => {
			calls.userInfo += 1;
			return {
				status: 200,
				json: () => ({ payload: { profiles: { 2000: { id: "2000", name: "Test User", firstName: "Test" } } } })
			};
		}
	};
	const graphql = {
		postGraphql: async () => {
			calls.threadInfo += 1;
			return { data: { message_thread: { thread_key: { thread_fbid: "3000" }, name: "Group", participants: [] } } };
		},
		postBatch: async () => ({}),
		getSeqIDWithRaw: async () => {
			calls.threadList += 1;
			return { raw: { data: { viewer: { message_threads: { nodes: [] } } } } };
		}
	};
	const info = createInfo(session, http, graphql, { now: () => nowMs });
	return { info, calls, advance: (ms) => { nowMs += ms; } };
}

test("info cache: user info fetched once per 30min TTL, placeholders uncached", async () => {
	const { info, calls, advance } = makeInfoHarness();
	const first = await info.getUserInfo(["2000"]);
	assert.equal(first["2000"].name, "Test User");
	assert.equal(calls.userInfo, 1);
	const second = await info.getUserInfo(["2000"]);
	assert.equal(second["2000"].name, "Test User");
	assert.equal(calls.userInfo, 1, "second read served from cache");
	advance(INFO_CACHE_TTL_MS);
	await info.getUserInfo(["2000"]);
	assert.equal(calls.userInfo, 2, "expired entry refetches");

	// Unknown id -> placeholder, and placeholders are not cached
	// (a transient miss must retry, not stick for 30 minutes).
	const miss1 = await info.getUserInfo(["9999"]);
	assert.equal(miss1["9999"].name, "Facebook User");
	const before = calls.userInfo;
	await info.getUserInfo(["9999"]);
	assert.ok(calls.userInfo > before, "placeholder result refetched, not cached");
});

test("info cache: thread list refreshes at most every 10min per key", async () => {
	const { info, calls, advance } = makeInfoHarness();
	await info.getThreadList(20, null, ["INBOX"]);
	await info.getThreadList(20, null, ["INBOX"]);
	assert.equal(calls.threadList, 1, "repeat list read rides the cache");
	await info.getThreadList(50, null, ["INBOX"]);
	assert.equal(calls.threadList, 2, "a different key refreshes separately");
	advance(THREAD_LIST_REFRESH_MS);
	await info.getThreadList(20, null, ["INBOX"]);
	assert.equal(calls.threadList, 3, "refresh allowed after the 10min floor");
});

test("info cache: thread info cached 30min for real results", async () => {
	const { info, calls, advance } = makeInfoHarness();
	const first = await info.getThreadInfo("3000");
	assert.equal(first.threadID, "3000");
	assert.equal(calls.threadInfo, 1);
	await info.getThreadInfo("3000");
	assert.equal(calls.threadInfo, 1, "second read served from cache");
	advance(INFO_CACHE_TTL_MS);
	await info.getThreadInfo("3000");
	assert.equal(calls.threadInfo, 2, "expired entry refetches");
});

// ---------- login.js wiring ----------

test("login.js wires boot jitter, budget gate and credential gating", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /zkLoginBudget\.js/);
	assert.match(src, /Boot jitter: first login attempt/);
	assert.match(src, /zkLoginBudget\.bootJitterMs\(\)/);
	assert.match(src, /Login budget exhausted \(1 full login per 12h/);
	assert.match(src, /sessionContinuation: currentAttemptIsSessionContinuation/); // v3.2.3: budget gates cold logins only
	assert.match(src, /recordLoginAttempt\(\{ kind, fingerprint: currentAppStateFingerprint \}\)/);
	assert.match(src, /budget 1 per 12h/);
	// Credential fallback: auth-dead only, never in quiet mode,
	// credential-kind budget.
	assert.match(src, /cookie path class is/);
	assert.match(src, /Checkpoint quiet mode active — skipping credential-login fallback/);
	assert.match(src, /kinds: \["credential"\]/);
	assert.match(src, /pendingLoginKind = "credential"/);
	// Relisten storm timestamps reach the ladder.
	assert.match(src, /relistenStopTimestamps\.push\(Date\.now\(\)\)/);
});

test("tokenRefresh has no periodic timer left", () => {
	const src = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/tokenRefresh.js"), "utf8");
	assert.ok(!src.includes("scheduleNext"), "periodic scheduling removed");
	assert.match(src, /mode=failure-driven/);
	assert.match(src, /notifyAuthFailure/);
});
