"use strict";

/**
 * ZK Bot v2.8.3 — FCA ZK session-token refresh tests (by ZK Zihad).
 *
 * v2.9.90: failure-driven refresh — no periodic timer. An
 * auth-class API failure earns one fb_dtsg re-fetch (min-gap
 * spaced), persisting the appstate through the session store
 * only when the cookie set changed. Refresh is skipped in
 * checkpoint-quiet mode or while the listener is unhealthy;
 * auth/checkpoint failures stop the refresher and hand over
 * to recovery. All code under test is original ZK code.
 *
 * Run: node --test tests/zk-token-refresh.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const {
	createTokenRefresher,
	resolveTokenRefreshMs,
	appStateFingerprint,
	DEFAULT_TOKEN_REFRESH_MS
} = require(path.join(FORK, "fb-chat-api/fca-zk/tokenRefresh.js"));
const quiet = require(path.join(FORK, "bot/login/zkCheckpointQuiet.js"));
const zkFca = require(path.join(FORK, "fb-chat-api/fca-zk/index.js"));

const COOKIE_A = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "secret-a" },
	{ key: "datr", value: "d1" }
];
const COOKIE_B = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "secret-b" },
	{ key: "datr", value: "d1" }
];

/** Fake timer registry: captures scheduled callbacks, fires on demand. */
function fakeTimers() {
	const pending = new Map();
	let nextId = 1;
	return {
		setTimeoutFn(fn, ms) {
			const id = nextId++;
			pending.set(id, { fn, ms });
			return { id, unref() {} };
		},
		clearTimeoutFn(handle) {
			if (handle && handle.id != null) pending.delete(handle.id);
		},
		pendingCount: () => pending.size,
		delays: () => [...pending.values()].map((t) => t.ms),
		async fireNext() {
			const entry = pending.entries().next().value;
			if (!entry) return false;
			const [id, t] = entry;
			pending.delete(id);
			await t.fn();
			return true;
		}
	};
}

function makeRefresher(overrides = {}) {
	const timers = fakeTimers();
	const calls = { refresh: 0, persist: [], dead: [] };
	let appState = overrides.appState || COOKIE_A;
	const refresher = createTokenRefresher({
		intervalMs: 30 * 60 * 1000,
		refreshDtsg: overrides.refreshDtsg || (async () => { calls.refresh += 1; return true; }),
		getAppState: () => appState,
		isListenerHealthy: overrides.isListenerHealthy || (() => true),
		isQuietActive: overrides.isQuietActive || (() => false),
		persistAppState: overrides.persistAppState || ((state) => {
			calls.persist.push(state);
			return { accountWritten: true, backupWritten: true };
		}),
		onSessionDead: (err) => calls.dead.push(err),
		log: () => {},
		setTimeoutFn: timers.setTimeoutFn,
		clearTimeoutFn: timers.clearTimeoutFn,
		randomFn: overrides.randomFn || (() => 0.5)
	});
	return {
		refresher,
		timers,
		calls,
		setAppState(next) { appState = next; }
	};
}

test("interval resolution: default 30m, override, 0 disables, floor clamp", () => {
	assert.equal(resolveTokenRefreshMs({}), DEFAULT_TOKEN_REFRESH_MS);
	assert.equal(resolveTokenRefreshMs(null), DEFAULT_TOKEN_REFRESH_MS);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: 900000 } }), 900000);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: 0 } }), 0);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: "0" } }), 0);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: -5 } }), DEFAULT_TOKEN_REFRESH_MS);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: "abc" } }), DEFAULT_TOKEN_REFRESH_MS);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: 1000 } }), 60000);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: "note string" }), DEFAULT_TOKEN_REFRESH_MS);
});

test("fingerprint matches zkCheckpointQuiet construction and hides values", () => {
	assert.equal(appStateFingerprint(COOKIE_A), quiet.appStateFingerprint(COOKIE_A));
	assert.equal(appStateFingerprint(COOKIE_A), appStateFingerprint([...COOKIE_A].reverse()));
	assert.notEqual(appStateFingerprint(COOKIE_A), appStateFingerprint(COOKIE_B));
	assert.ok(!appStateFingerprint(COOKIE_A).includes("secret-a"));
	assert.equal(appStateFingerprint([]), null);
});

test("failure-driven: start arms without any timer; healthy silence touches nothing", async () => {
	// v2.9.90 spec change: the periodic timer is gone.
	const { refresher, timers, calls } = makeRefresher();
	assert.equal(refresher.getState().running, false);
	assert.equal(refresher.start(), true);
	assert.equal(refresher.getState().running, true);
	assert.equal(refresher.getState().mode, "failure-driven");
	assert.equal(refresher.getState().timerArmed, false);
	assert.equal(timers.pendingCount(), 0, "start schedules no timer");
	assert.equal(calls.refresh, 0, "no refresh while healthy");

	assert.equal(refresher.stop(), true);
	assert.equal(refresher.getState().running, false);
	assert.equal(refresher.stop(), false); // idempotent
});

test("auth failure earns one refresh; min-gap spaces the next; other classes ignored", async () => {
	let nowMs = 1700000000000;
	const calls = { refresh: 0, dead: [] };
	const refresher = createTokenRefresher({
		intervalMs: 30 * 60 * 1000,
		refreshDtsg: async () => { calls.refresh += 1; return true; },
		getAppState: () => COOKIE_A,
		isListenerHealthy: () => true,
		isQuietActive: () => false,
		persistAppState: () => ({ accountWritten: true, backupWritten: true }),
		onSessionDead: (err) => calls.dead.push(err),
		log: () => {},
		now: () => nowMs
	});
	const authErr = new Error("Session not accepted");
	authErr.zkErrorClass = "auth";
	const netErr = new Error("HTTP 503");
	netErr.zkErrorClass = "network";

	// Not armed yet: auth failures do nothing.
	assert.deepEqual(await refresher.notifyAuthFailure(authErr), { ok: false, skipped: "not-armed" });

	refresher.start();
	assert.deepEqual(await refresher.notifyAuthFailure(netErr), { ok: false, skipped: "not-auth", class: "network" });
	assert.equal(calls.refresh, 0, "network failures never refresh");

	const first = await refresher.notifyAuthFailure(authErr);
	assert.equal(first.ok, true);
	assert.equal(calls.refresh, 1);

	const second = await refresher.notifyAuthFailure(authErr);
	assert.deepEqual(second, { ok: false, skipped: "min-gap", class: "auth" });
	assert.equal(calls.refresh, 1, "min-gap blocks a refresh burst");

	nowMs += 30 * 60 * 1000; // AUTH_REFRESH_MIN_GAP_MS
	const third = await refresher.notifyAuthFailure(authErr);
	assert.equal(third.ok, true);
	assert.equal(calls.refresh, 2);
	assert.equal(calls.dead.length, 0);
	refresher.stop();
});

test("checkpoint failure via notify: no refresh, handover fires, refresher stops", async () => {
	const { refresher, calls } = makeRefresher();
	refresher.start();
	const cpErr = new Error("Facebook checkpoint / identity verification required");
	cpErr.zkErrorClass = "checkpoint";
	const result = await refresher.notifyAuthFailure(cpErr);
	assert.deepEqual(result, { ok: false, skipped: "checkpoint", class: "checkpoint" });
	assert.equal(calls.refresh, 0, "checkpoint never earns a refresh");
	assert.equal(calls.dead.length, 1);
	assert.equal(calls.dead[0].zkErrorClass, "checkpoint");
	assert.equal(refresher.getState().running, false);
});

test("disabled interval: start is a no-op and refreshNow skips", async () => {
	const timers = fakeTimers();
	const refresher = createTokenRefresher({
		intervalMs: 0,
		refreshDtsg: async () => true,
		getAppState: () => COOKIE_A,
		log: () => {},
		setTimeoutFn: timers.setTimeoutFn,
		clearTimeoutFn: timers.clearTimeoutFn
	});
	assert.equal(refresher.start(), false);
	assert.equal(refresher.getState().enabled, false);
	assert.equal(timers.pendingCount(), 0);
	assert.deepEqual(await refresher.refreshNow(), { ok: false, skipped: "disabled" });
});

test("quiet mode: refresh is skipped without touching Facebook", async () => {
	const { refresher, calls } = makeRefresher({ isQuietActive: () => true });
	refresher.start();
	const authErr = new Error("Session not accepted");
	authErr.zkErrorClass = "auth";
	await refresher.notifyAuthFailure(authErr);
	assert.equal(calls.refresh, 0);
	assert.equal(calls.persist.length, 0);
	assert.deepEqual(refresher.getState().lastResult, { ok: false, skipped: "quiet" });
	assert.equal(refresher.getState().running, true); // still armed for later
	refresher.stop();
});

test("unhealthy listener: refresh is skipped", async () => {
	const { refresher, calls } = makeRefresher({ isListenerHealthy: () => false });
	refresher.start();
	const authErr = new Error("Session not accepted");
	authErr.zkErrorClass = "auth";
	await refresher.notifyAuthFailure(authErr);
	assert.equal(calls.refresh, 0);
	assert.deepEqual(refresher.getState().lastResult, { ok: false, skipped: "unhealthy" });
	refresher.stop();
});

test("changed cookie set is persisted once; unchanged set writes nothing", async () => {
	// Unchanged: refresh returns the same cookie set -> no write.
	const unchanged = makeRefresher();
	unchanged.refresher.start();
	const result1 = await unchanged.refresher.refreshNow();
	assert.equal(result1.ok, true);
	assert.equal(result1.changed, false);
	assert.equal(unchanged.calls.persist.length, 0);
	unchanged.refresher.stop();

	// Changed: Facebook rotates xs during the dtsg fetch -> persist once.
	const timers2 = fakeTimers();
	const persistCalls = [];
	let state = COOKIE_A;
	const refresher2 = createTokenRefresher({
		intervalMs: 30 * 60 * 1000,
		refreshDtsg: async () => { state = COOKIE_B; return true; },
		getAppState: () => state,
		isListenerHealthy: () => true,
		isQuietActive: () => false,
		persistAppState: (s) => { persistCalls.push(s); return { accountWritten: true, backupWritten: true }; },
		log: () => {},
		setTimeoutFn: timers2.setTimeoutFn,
		clearTimeoutFn: timers2.clearTimeoutFn,
		randomFn: () => 0.5
	});
	refresher2.start();
	const result2 = await refresher2.refreshNow();
	assert.equal(result2.ok, true);
	assert.equal(result2.changed, true);
	assert.equal(result2.persisted, true);
	assert.equal(persistCalls.length, 1);
	assert.deepEqual(persistCalls[0], COOKIE_B);
	assert.equal(refresher2.getState().persistCount, 1);
	refresher2.stop();
});

test("single-flight: concurrent refreshNow calls share one Facebook fetch", async () => {
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	let refreshCalls = 0;
	const { refresher } = makeRefresher({
		refreshDtsg: async () => { refreshCalls += 1; await gate; return true; }
	});
	refresher.start();
	const first = refresher.refreshNow();
	const second = await refresher.refreshNow();
	assert.deepEqual(second, { ok: false, skipped: "in-flight" });
	release();
	const firstResult = await first;
	assert.equal(firstResult.ok, true);
	assert.equal(refreshCalls, 1);
	refresher.stop();
});

test("auth failure during refresh: refresher stops and recovery handover fires once", async () => {
	const authErr = new Error("Session not accepted (logged out or cookie expired)");
	authErr.zkErrorClass = "auth";
	const { refresher, timers, calls } = makeRefresher({
		refreshDtsg: async () => { throw authErr; }
	});
	refresher.start();
	const result = await refresher.refreshNow();
	assert.deepEqual(result, { ok: false, class: "auth" });
	assert.equal(calls.dead.length, 1);
	assert.equal(calls.dead[0].zkErrorClass, "auth");
	assert.equal(calls.dead[0].zkSessionDead, true);
	assert.equal(refresher.getState().running, false);
	assert.equal(timers.pendingCount(), 0); // no retry hammering
});

test("checkpoint failure: handover carries checkpoint class", async () => {
	const cpErr = new Error("Facebook checkpoint / identity verification required");
	cpErr.zkErrorClass = "checkpoint";
	const { refresher, timers, calls } = makeRefresher({
		refreshDtsg: async () => { throw cpErr; }
	});
	refresher.start();
	await refresher.refreshNow();
	assert.equal(calls.dead.length, 1);
	assert.equal(calls.dead[0].zkErrorClass, "checkpoint");
	assert.equal(refresher.getState().running, false);
	assert.equal(timers.pendingCount(), 0);
});

test("network failure: no handover, refresher stays armed", async () => {
	const netErr = new Error("Facebook page unavailable (HTTP 503)");
	netErr.zkErrorClass = "network";
	const { refresher, timers, calls } = makeRefresher({
		refreshDtsg: async () => { throw netErr; }
	});
	refresher.start();
	const result = await refresher.refreshNow();
	assert.deepEqual(result, { ok: false, class: "network" });
	assert.equal(calls.dead.length, 0);
	assert.equal(refresher.getState().running, true);
	assert.equal(timers.pendingCount(), 0, "no timer exists to re-arm");
	refresher.stop();
});

test("logs never contain cookie values", async () => {
	const lines = [];
	let state = COOKIE_A;
	const refresher = createTokenRefresher({
		intervalMs: 30 * 60 * 1000,
		refreshDtsg: async () => { state = COOKIE_B; return true; },
		getAppState: () => state,
		isListenerHealthy: () => true,
		isQuietActive: () => false,
		persistAppState: () => ({ accountWritten: true, backupWritten: true }),
		log: (line) => lines.push(line),
		setTimeoutFn: () => ({ unref() {} }),
		clearTimeoutFn: () => {},
		randomFn: () => 0.5
	});
	refresher.start();
	await refresher.refreshNow();
	refresher.stop();
	assert.ok(lines.length >= 2);
	for (const line of lines) {
		assert.ok(!line.includes("secret-a") && !line.includes("secret-b"), `log leaked a value: ${line}`);
	}
});

test("index wiring: buildApi exposes zkTokenRefresh and stopListening stops it", async () => {
	const timers = fakeTimers();
	const session = zkFca.createSession({ appState: COOKIE_A });
	const api = zkFca.buildApi(session, {
		log: () => {},
		tokenRefresh: {
			intervalMs: 30 * 60 * 1000,
			refreshDtsg: async () => true,
			isListenerHealthy: () => true,
			isQuietActive: () => false,
			persistAppState: () => ({ accountWritten: true, backupWritten: true }),
			setTimeoutFn: timers.setTimeoutFn,
			clearTimeoutFn: timers.clearTimeoutFn,
			randomFn: () => 0.5
		}
	});
	assert.equal(typeof api.zkTokenRefresh.start, "function");
	assert.equal(api.zkTokenRefresh.getState().running, false);
	api.zkTokenRefresh.start();
	assert.equal(api.zkTokenRefresh.getState().running, true);
	assert.equal(timers.pendingCount(), 0, "v2.9.90: arming schedules no timer");
	await api.stopListeningAsync();
	assert.equal(api.zkTokenRefresh.getState().running, false);
	assert.equal(timers.pendingCount(), 0);
});

test("index wiring: lifecycle signals start/stop the refresher", () => {
	const src = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/index.js"), "utf8");
	assert.match(src, /observeListenSignal\(err\)/);
	assert.match(src, /err\.type === "ready"[\s\S]{0,120}tokenRefresher\.start\(\)/);
	assert.match(src, /err\.type === "account_inactive"[\s\S]{0,120}tokenRefresher\.stop\("account_inactive"\)/);
	assert.match(src, /err\.type === "stop_listen"[\s\S]{0,120}tokenRefresher\.stop\("stop_listen"\)/);
	assert.match(src, /type: "account_inactive",\s*\n\s*reason: deadErr\.zkErrorClass === "checkpoint" \? "login_blocked" : "not_logged_in"/);
	// v2.9.90: auth-class GraphQL failures route to the refresher.
	assert.match(src, /tokenRefresher\.notifyAuthFailure\(err\)/);
});
