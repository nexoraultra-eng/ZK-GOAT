"use strict";

/**
 * ZK Bot v2.3.1 — session-dead recovery mock tests.
 *
 * Simulates the live v2.3.0 failure (login OK, then getSeqId 1357004
 * "Not logged in", listener dead, no recovery) with mocked FCA
 * transport — no real Facebook connection.
 *
 * Run: node --test tests/zk-recovery.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

// --- Fake mqtt client (injected before listenMqtt is required) ---
class FakeMqttClient extends EventEmitter {
	constructor() {
		super();
		setImmediate(() => this.emit("connect"));
	}
	subscribe() {}
	publish() {}
	unsubscribe() {}
	end(cb) {
		if (typeof cb === "function") cb();
	}
}
const mqttPath = require.resolve("mqtt", { paths: [FORK] });
require.cache[mqttPath] = {
	id: mqttPath,
	filename: mqttPath,
	loaded: true,
	exports: { Client: FakeMqttClient }
};

const zkErrors = require(path.join(FORK, "fb-chat-api/src/zkErrors.js"));
const listenMqttFactory = require(path.join(FORK, "fb-chat-api/src/listenMqtt.js"));
const { createSessionRecovery, RECOVERY_DELAYS_MS } = require(path.join(FORK, "bot/login/zkRecovery.js"));

const AUTH_FAIL_PAYLOAD = [
	{ o0: { errors: [{ message: "Not logged in", code: 1357004 }] } },
	{ error_results: 1, successful_results: 0 }
];
const SUCCESS_PAYLOAD = [
	{ o0: { data: { viewer: { message_threads: { sync_sequence_id: "42" } } } } },
	{ error_results: 0, successful_results: 1 }
];

function makeCtx() {
	return {
		jar: { getCookies: () => ["c_user=1000"] },
		globalOptions: { autoReconnect: false, online: true, pageID: undefined, userAgent: "zk-test" },
		userID: "1000",
		loggedIn: true
	};
}

function makeDefaultFuncs(payload) {
	return {
		post: async () => ({
			statusCode: 200,
			body: JSON.stringify(payload),
			request: { method: "POST" }
		}),
		get: async () => ({ statusCode: 200, body: "1000", request: { method: "GET" } })
	};
}

const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

// ---------- zkErrors classification ----------

test("1357004 classifies as auth in all shapes", () => {
	assert.equal(zkErrors.classifyError({ error: 1357004, message: "Not logged in" }).class, "auth");
	assert.equal(zkErrors.classifyError([{ message: "Not logged in", code: 1357004 }]).class, "auth");
	assert.equal(zkErrors.classifyError({ error: "Not logged in" }).class, "auth");
	assert.equal(zkErrors.classifyError("Session not accepted (logged out or cookie expired)").class, "auth");
	assert.equal(zkErrors.isSessionDeadError([{ code: 1357004 }]), true);
});

test("checkpoint and network classification unchanged", () => {
	assert.equal(zkErrors.classifyError({ error: 1357001 }).class, "checkpoint");
	assert.equal(zkErrors.classifyError({ code: "ECONNRESET" }).class, "network");
	assert.equal(zkErrors.isSessionDeadError({ code: "ECONNRESET" }), false);
});

// ---------- (a) getSeqId auth error -> session-dead signal, no retry loop ----------

test("getSeqId 1357004 emits one session-dead signal and stops", async () => {
	zkErrors.setSessionState("live", null);
	const ctx = makeCtx();
	const api = {};
	const listen = listenMqttFactory(makeDefaultFuncs(AUTH_FAIL_PAYLOAD), api, ctx);
	const calls = [];
	const emitter = listen((err, event) => calls.push({ err, event }));
	await tick(80);

	assert.equal(calls.length, 1, "exactly one callback (no hot retry loop)");
	assert.equal(calls[0].err.zkSessionDead, true);
	assert.equal(calls[0].err.zkErrorClass, "auth");
	assert.equal(calls[0].err.error, "Not logged in");
	assert.equal(ctx.loggedIn, false);
	assert.equal(zkErrors.getSessionState().state, "dead");
	assert.equal(zkErrors.getSessionState().errorClass, "auth");

	await tick(80);
	assert.equal(calls.length, 1, "still no retry after more time");
	emitter.stopListening(() => {});
});

// ---------- (b) verification probe ----------

test("zkVerifyMessagingSession rejects auth/checkpoint, resolves on success", async () => {
	const ctx = makeCtx();
	const api = {};
	listenMqttFactory(makeDefaultFuncs(AUTH_FAIL_PAYLOAD), api, ctx);
	await assert.rejects(
		() => api.zkVerifyMessagingSession(),
		(err) => err.zkErrorClass === "auth" && err.zkSessionDead === true
	);
	assert.equal(zkErrors.getSessionState().state, "dead");

	const api2 = {};
	listenMqttFactory(makeDefaultFuncs({ error: 1357001 }), api2, makeCtx());
	await assert.rejects(
		() => api2.zkVerifyMessagingSession(),
		(err) => err.zkErrorClass === "checkpoint" && err.zkSessionDead === true
	);

	const api3 = {};
	listenMqttFactory(makeDefaultFuncs(SUCCESS_PAYLOAD), api3, makeCtx());
	const result = await api3.zkVerifyMessagingSession();
	assert.equal(result.seqId, "42");
	assert.equal(zkErrors.getSessionState().state, "live");
});

test("verification failure gates startup and schedules re-login (login.js wiring)", async () => {
	// Mirrors the login.js gate: verify -> auth/checkpoint means do NOT
	// declare started; enter recovery instead.
	const ctx = makeCtx();
	const api = {};
	listenMqttFactory(makeDefaultFuncs(AUTH_FAIL_PAYLOAD), api, ctx);

	let relogins = 0;
	const timers = [];
	const recovery = createSessionRecovery({
		relogin: async () => { relogins++; },
		// v2.9.90: isolate the auth ladder from the 1-per-2h
		// login budget (budget behaviour has its own tests).
		maxAttemptsPerHour: 100,
		setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
		clearTimeoutFn: (t) => { t.cleared = true; }
	});

	let started = false;
	try {
		await api.zkVerifyMessagingSession();
		started = true; // login.js only reaches BOT_STARTED past this point
	} catch (err) {
		const cls = err.zkErrorClass || zkErrors.classifyError(err).class;
		assert.ok(cls === "auth" || cls === "checkpoint");
		recovery.reportSessionDead(cls);
	}
	assert.equal(started, false, "no false BOT_STARTED on verification failure");
	assert.equal(timers.length, 1);
	assert.equal(timers[0].ms, 30 * 60 * 1000, "first re-login after 30m (v3.4.7 gentle backoff)");
	await timers[0].fn();
	assert.equal(relogins, 1, "recovery re-runs login");
});

// ---------- (c) healthy path ----------

test("healthy listen emits zk_listen_healthy and marks session live", async () => {
	zkErrors.setSessionState("dead", "auth");
	const ctx = makeCtx();
	const api = {};
	const listen = listenMqttFactory(makeDefaultFuncs(SUCCESS_PAYLOAD), api, ctx);
	const events = [];
	const emitter = listen((err, event) => events.push({ err, event }));
	await tick(80);

	const healthy = events.find(e => e.event && e.event.type === "zk_listen_healthy");
	assert.ok(healthy, "healthy signal delivered");
	assert.equal(healthy.err, null);
	assert.equal(ctx.lastSeqId, "42");
	assert.equal(zkErrors.getSessionState().state, "live");
	if (typeof ctx.tmsWait === "function") ctx.tmsWait();
	emitter.stopListening(() => {});
});

// ---------- recovery backoff policy ----------

test("recovery backoff escalates 30m/2h/6h/12h cap and resets on healthy", async () => {
	assert.deepEqual([...RECOVERY_DELAYS_MS], [1800000, 7200000, 21600000, 43200000]);
	let relogins = 0;
	const timers = [];
	const recovery = createSessionRecovery({
		relogin: async () => { relogins++; },
		// v2.9.90: isolate the auth ladder from the 1-per-2h
		// login budget (budget behaviour has its own tests).
		maxAttemptsPerHour: 100,
		setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
		clearTimeoutFn: (t) => { t.cleared = true; }
	});

	const fireLast = async () => { await timers[timers.length - 1].fn(); };

	let r = recovery.reportSessionDead("auth");
	assert.deepEqual([r.scheduled, r.delayMs, r.attempt], [true, 1800000, 1]);
	r = recovery.reportSessionDead("auth");
	assert.equal(r.scheduled, false, "duplicate signal while timer pending is ignored");
	assert.equal(timers.length, 1, "single pending timer");

	await fireLast();
	assert.equal(relogins, 1);
	r = recovery.reportSessionDead("auth");
	assert.deepEqual([r.delayMs, r.attempt], [7200000, 2]);
	await fireLast();
	// v2.8.2: a checkpoint no longer rides the auth ladder — it
	// enters quiet mode (default 24h since v2.9.90). Auth
	// counting continues underneath, so the next auth refusal
	// is ladder step 4.
	r = recovery.reportSessionDead("checkpoint");
	assert.deepEqual([r.delayMs, r.attempt], [72 * 3600000, 3], "checkpoint -> quiet mode, not 6h");
	await fireLast();
	r = recovery.reportSessionDead("auth");
	assert.deepEqual([r.delayMs, r.attempt], [43200000, 4]);
	await fireLast();
	r = recovery.reportSessionDead("auth");
	assert.deepEqual([r.delayMs, r.attempt], [43200000, 5], "12h cap holds");

	recovery.reportHealthy();
	assert.equal(recovery.getState().attempt, 0);
	assert.equal(timers[timers.length - 1].cleared, true, "pending timer cancelled on healthy");
	r = recovery.reportSessionDead("auth");
	// Backoff counter reset (attempt 1); the budget override in
	// this test (100/window) does not defer, so the ladder
	// restarts at 5m. Default-budget deferral is covered by
	// the v2.9.90 hardening tests.
	assert.equal(r.attempt, 1, "backoff counter reset after healthy listen");
	assert.equal(r.delayMs, 1800000, "ladder restarts at 30m after healthy listen");
});

test("recovery reschedules when relogin itself throws", async () => {
	let calls = 0;
	const timers = [];
	const recovery = createSessionRecovery({
		relogin: async () => { calls++; throw new Error("boom"); },
		maxAttemptsPerHour: 100, // v2.9.90: ladder isolation (see above)
		setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
		clearTimeoutFn: (t) => { t.cleared = true; }
	});
	recovery.reportSessionDead("auth");
	await timers[0].fn();
	assert.equal(calls, 1);
	assert.equal(timers.length, 2, "next attempt scheduled after relogin failure");
	assert.equal(timers[1].ms, 7200000);
});
