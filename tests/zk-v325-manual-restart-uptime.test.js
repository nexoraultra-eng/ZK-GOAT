"use strict";

/**
 * ZK Bot v3.2.5 — manual restart resets Running; deploy keeps.
 *
 * User rule change (2026-12-22 07:14 +06, supersedes v3.2.4
 * never-reset): NO auto-restart (stays removed). When he
 * manually restarts, uptime resets and Running starts fresh;
 * a GitHub push/deploy does not reduce uptime; otherwise
 * Running counts continuous days. Detection: mirror payload
 * { runStartedAtMs, lastBootCommit, lastInstanceId,
 * lastHeartbeatMs }.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const DAY = 86400000;
const MIN = 60000;

const runStart = require(path.join(FORK, "bot/login/zkRunStart.js"));
const remote = require(path.join(FORK, "bot/login/zkRemoteSession.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));

const START = runStart.SEED_RUN_STARTED_AT_MS;
const NOW = START + 3 * DAY;
const stored = (over = {}) => ({
	runStartedAtMs: START,
	lastBootCommit: "abc123",
	lastInstanceId: "inst-old",
	lastHeartbeatMs: NOW - 2 * MIN,
	...over
});

test("boot decision: deploy (commit changed) keeps the count", () => {
	const d = runStart.evaluateBoot({
		stored: stored(), current: { commit: "def456", instanceId: "inst-new" }, env: {}, nowMs: NOW
	});
	assert.equal(d.action, "deploy-keep");
	assert.equal(d.runStartedAtMs, START);
});

test("boot decision: manual restart (same commit, new instance, fresh heartbeat) resets", () => {
	const d = runStart.evaluateBoot({
		stored: stored(), current: { commit: "abc123", instanceId: "inst-new" }, env: {}, nowMs: NOW
	});
	assert.equal(d.action, "manual-restart-reset");
	assert.equal(d.runStartedAtMs, NOW);
});

test("boot decision: 10-60min downtime keeps, >1h downtime resets", () => {
	const keep = runStart.evaluateBoot({
		stored: stored({ lastHeartbeatMs: NOW - 30 * MIN }),
		current: { commit: "abc123", instanceId: "inst-new" }, env: {}, nowMs: NOW
	});
	assert.equal(keep.action, "keep");
	assert.equal(keep.runStartedAtMs, START);
	const reset = runStart.evaluateBoot({
		stored: stored({ lastHeartbeatMs: NOW - 2 * 60 * MIN }),
		current: { commit: "abc123", instanceId: "inst-new" }, env: {}, nowMs: NOW
	});
	assert.equal(reset.action, "long-downtime-reset");
	assert.equal(reset.runStartedAtMs, NOW);
});

test("boot decision: env override wins and never resets; legacy/seed keep", () => {
	const envStart = NOW - 12 * DAY;
	const d = runStart.evaluateBoot({
		stored: stored(), current: { commit: "abc123", instanceId: "inst-new" },
		env: { ZK_RUN_STARTED_AT: String(envStart) }, nowMs: NOW
	});
	assert.equal(d.action, "env");
	assert.equal(d.runStartedAtMs, envStart);
	// Pre-v3.2.5 payload (no boot meta): first v3.2.5 boot keeps.
	const legacy = runStart.evaluateBoot({
		stored: { runStartedAtMs: START },
		current: { commit: "abc123", instanceId: "inst-new" }, env: {}, nowMs: NOW
	});
	assert.equal(legacy.runStartedAtMs, START);
	// Nothing recorded: seed.
	const seed = runStart.evaluateBoot({
		stored: null, current: { commit: "abc123", instanceId: "i" }, env: {}, nowMs: NOW
	});
	assert.equal(seed.action, "seed");
	assert.equal(seed.runStartedAtMs, START);
	// Same instance: keep.
	const same = runStart.evaluateBoot({
		stored: stored(), current: { commit: "abc123", instanceId: "inst-old" }, env: {}, nowMs: NOW
	});
	assert.equal(same.action, "keep");
	assert.equal(same.runStartedAtMs, START);
});

test("mirror round-trip: push stores boot meta, manual-restart boot resets", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v325-"));
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "checkpoint-quiet.json");
	const runStartFile = path.join(dir, "run-start.json");
	const files = new Map();
	let puts = 0;
	const fetchFn = async (url, init = {}) => {
		const m = String(url).match(/\/contents\/(.+?)(?:\?|$)/);
		const p = m ? decodeURIComponent(m[1]) : "";
		if (!init.method || init.method === "GET") {
			const e = files.get(p);
			if (!e) return { ok: false, status: 404, json: async () => ({}) };
			return { ok: true, status: 200, json: async () => ({ content: Buffer.from(e.text).toString("base64"), sha: e.sha }) };
		}
		const body = JSON.parse(init.body);
		files.set(p, { text: Buffer.from(body.content, "base64").toString("utf8"), sha: `sha-${++puts}` });
		return { ok: true, status: 200, json: async () => ({}) };
	};
	const CFG = { token: "t", repo: "o/session-private", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };

	store.writeSessionFileAtomicSync(sessionFile, JSON.stringify({
		savedAt: NOW, appState: [
			{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }, { key: "fr", value: "f" }
		], loginHistory: []
	}));
	remote._resetPushStateForTests();
	runStart._resetForTests(START);
	const pushed = await remote.pushRemoteSession({
		sessionFile, quietFile, fetchFn, config: CFG, force: true, nowMs: NOW - 2 * MIN,
		bootMeta: { lastBootCommit: "abc123", lastInstanceId: "inst-old", lastHeartbeatMs: NOW - 2 * MIN }
	});
	assert.equal(pushed.pushed, true);

	// His manual restart: same commit, new instance.
	fs.rmSync(sessionFile);
	const restored = await remote.restoreRemoteSession({
		sessionFile, quietFile, runStartFile, fetchFn, config: CFG,
		env: {}, nowMs: NOW, currentBoot: { commit: "abc123", instanceId: "inst-new" }
	});
	assert.equal(restored.runAction, "manual-restart-reset");
	assert.equal(restored.runStartedAtMs, NOW);
	assert.equal(runStart.getRunStartedAtMs(), NOW);
	assert.equal(runStart.readLocalRunStart(runStartFile), NOW);
});

test("uptime card format unchanged; no-auto-restart pin still green", () => {
	const text = uptime._test.buildUptimeReport({}, START + 10 * DAY + 3 * 3600000 + 25 * MIN, {
		uptimeSec: 613, commands: 97, users: 5, threads: 3, runStartedAtMs: START
	});
	assert.match(text, /Running: 10d 3h 25m/);
	const goatSrc = fs.readFileSync(path.join(FORK, "Goat.js"), "utf8");
	assert.doesNotMatch(goatSrc, /cron\.schedule/);
	assert.doesNotMatch(goatSrc, /config\.autoRestart\.time/);
	const config = JSON.parse(fs.readFileSync(path.join(FORK, "config.json"), "utf8"));
	assert.equal(config.autoRestart.time, null);
	const loginSrc = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(loginSrc, /\[ZK Run\] Manual restart detected — running count reset/);
});

test("version pins: 3.2.5", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.2.5");
});
