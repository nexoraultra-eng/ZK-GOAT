"use strict";

/**
 * v3.2.2 speed fix tests (by ZK Zihad).
 * Live root cause (2026-12-22 00:04–00:06 +06): sends
 * escalated 419ms → 8.1s → 15.4s → 29.7s. Reactions shared
 * the 8/min burst-3 message token bucket (v3.2.1), so each
 * feedback command ate 3 tokens and successive sends queued
 * 7.5s apart. Uptime also cloneDeep'd all records sync.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const { createSendPacer } = require(path.join(ROOT, "bot/login/zkSendPacing.js"));

async function flushMicrotasks(rounds = 20) {
	for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function fakeClock() {
	let t = 1000000;
	const timers = [];
	return {
		now: () => t,
		setTimeoutFn: (fn, ms) => { timers.push({ at: t + ms, fn }); return { unref() {} }; },
		advance(ms) {
			t += ms;
			timers.sort((a, b) => a.at - b.at);
			while (timers.length && timers[0].at <= t) timers.shift().fn();
		},
		get t() { return t; }
	};
}

test("v3.2.2: reactions never starve message sends (separate buckets)", async () => {
	const clock = fakeClock();
	const pacer = createSendPacer({ now: clock.now, setTimeoutFn: clock.setTimeoutFn });
	// Drain the action bucket hard: 10 reactions instantly.
	const reacts = [];
	for (let i = 0; i < 10; i++) reacts.push(pacer.acquireGlobal());
	await Promise.all(reacts);
	// A message send must still start immediately (its own bucket).
	let sendStarted = false;
	const send = pacer.acquire("thread-1").then(() => { sendStarted = true; });
	await flushMicrotasks();
	assert.equal(sendStarted, true, "send starts without waiting for action tokens");
	await send;
	const state = pacer.getState();
	assert.equal(state.perMinute, 8);
	assert.equal(state.actionPerMinute, 30);
});

test("v3.2.2: slow ack never blocks the next send's start", async () => {
	const clock = fakeClock();
	const pacer = createSendPacer({ now: clock.now, setTimeoutFn: clock.setTimeoutFn });
	// Send A starts, its ack takes 10s (simulated).
	await pacer.acquire("thread-A");
	let ackDone = false;
	const ackA = new Promise((resolve) => clock.setTimeoutFn(() => { ackDone = true; resolve(); }, 10000));
	// Send B (different thread) must start within the pacing
	// gap, not after ack A.
	let bStartedAt = null;
	const b = pacer.acquire("thread-B").then(() => { bStartedAt = clock.t; });
	await flushMicrotasks();
	assert.equal(bStartedAt, clock.t, "B started immediately, ack A still pending");
	assert.equal(ackDone, false);
	await b;
	clock.advance(10000);
	await ackA;
	assert.equal(ackDone, true);
});

test("v3.2.2: per-thread 2000ms pacing still enforced", async () => {
	const clock = fakeClock();
	const pacer = createSendPacer({ now: clock.now, setTimeoutFn: clock.setTimeoutFn });
	await pacer.acquire("thread-1");
	let secondStarted = false;
	const second = pacer.acquire("thread-1").then(() => { secondStarted = true; });
	await Promise.resolve();
	assert.equal(secondStarted, false, "second send waits for the 2000ms gap");
	clock.advance(2000);
	await second;
	assert.equal(secondStarted, true);
});

test("v3.2.2: uptime counts use backing arrays, no cloneDeep getAll", async () => {
	const uptime = require(path.join(ROOT, "scripts/cmds/uptime.js"));
	const prevDb = global.db;
	global.db = {
		allUserData: Array.from({ length: 5000 }, (_, i) => ({ userID: String(i), data: { x: i } })),
		allThreadData: Array.from({ length: 3000 }, (_, i) => ({ threadID: String(i) }))
	};
	let getAllCalls = 0;
	const data = { getAll: async () => { getAllCalls++; return []; } };
	// Event-loop drift probe: a 5ms interval must not drift
	// >100ms while counting runs.
	let maxDrift = 0;
	let last = Date.now();
	const probe = setInterval(() => {
		const now = Date.now();
		maxDrift = Math.max(maxDrift, now - last - 5);
		last = now;
	}, 5);
	try {
		const stats = await uptime._test.collectStats(data, data);
		assert.equal(stats.users, 5000);
		assert.equal(stats.threads, 3000);
		assert.equal(getAllCalls, 0, "getAll (cloneDeep) never called when backing arrays exist");
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.ok(maxDrift < 100, `event-loop drift ${maxDrift}ms < 100ms`);
	} finally {
		clearInterval(probe);
		global.db = prevDb;
	}
});

test("v3.2.2: [ZK Send] log carries queueMs/ackMs breakdown", () => {
	const src = fs.readFileSync(path.join(ROOT, "fb-chat-api/zkEngine.js"), "utf8");
	assert.match(src, /queueMs=\$\{queueMs\} ackMs=\$\{ackMs\}/);
	assert.match(src, /effectMeta\.queueMs = Date\.now\(\) - startedAt/);
	assert.match(src, /effectMeta\.attemptStartAt = Date\.now\(\)/);
});

test("v3.2.2: snapshot persist is async (no writeFileSync on catalog path)", () => {
	const src = fs.readFileSync(path.join(ROOT, "scripts/cmds/assets/zkGoatStore.js"), "utf8");
	const fn = src.slice(src.indexOf("function runSnapshotSave"), src.indexOf("function flushCatalogSnapshot"));
	assert.doesNotMatch(fn, /writeFileSync|renameSync|mkdirSync/);
	assert.match(fn, /fs\.promises\.writeFile/);
	assert.match(fn, /setImmediate/);
});

test("v3.2.2: boot prewarm warms store + uptime without blocking", async () => {
	const { prewarm } = require(path.join(ROOT, "bot/login/zkPrewarm.js"));
	let storeWarmed = false;
	let uptimeWarmed = false;
	await new Promise((resolve) => {
		prewarm({
			setImmediateFn: (fn) => { fn().then(resolve); },
			store: { getIndex: async () => { storeWarmed = true; } },
			uptime: { _test: { collectStats: async () => { uptimeWarmed = true; } } }
		});
	});
	assert.equal(storeWarmed, true);
	assert.equal(uptimeWarmed, true);
	// loadScripts hooks it after command load.
	const ls = fs.readFileSync(path.join(ROOT, "bot/login/loadScripts.js"), "utf8");
	assert.match(ls, /zkPrewarm\.js"\)\.prewarm/);
});

test("v3.2.2: version pins", () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
	assert.equal(pkg.version, "3.3.0");
	const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
	assert.match(readme, /3\.3\.0/);
});
