"use strict";

/**
 * ZK Bot v3.2.4 — continuous-run days in _uptime.
 *
 * User requirement (2026-12-22 06:41–06:42 +06): _uptime
 * must show how many DAYS the bot has been running
 * continuously (tana 10+ day), and a restart must never
 * reset it. The run start rides the encrypted session
 * mirror; earliest recorded value wins; env overrides;
 * one-time seed = mirror activation 2026-12-21 23:54 +06.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const DAY = 86400000;

const runStart = require(path.join(FORK, "bot/login/zkRunStart.js"));
const remote = require(path.join(FORK, "bot/login/zkRemoteSession.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
const health = require(path.join(FORK, "bot/healthServer.js"));

const VALID_STATE = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "xs-value" },
	{ key: "fr", value: "fr-value" }
];
const CFG = { token: "t", repo: "o/session-private", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-v324-"));
}

function fakeGithubRepo() {
	const files = new Map();
	const state = { puts: 0 };
	const fetchFn = async (url, init = {}) => {
		const match = String(url).match(/\/contents\/(.+?)(?:\?|$)/);
		const filePath = match ? decodeURIComponent(match[1]) : "";
		if (!init.method || init.method === "GET") {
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

test("runStart: seed used when nothing recorded; env override wins", () => {
	const now = runStart.SEED_RUN_STARTED_AT_MS + 3 * DAY;
	assert.equal(runStart.SEED_RUN_STARTED_AT_MS, Date.parse("2026-12-21T23:54:00+06:00"));
	assert.equal(
		runStart.resolveRunStartedAt({ env: {}, nowMs: now }),
		runStart.SEED_RUN_STARTED_AT_MS,
		"mirror empty + no local = seed (mirror-activation run start)"
	);
	const envStart = now - 12 * DAY;
	assert.equal(
		runStart.resolveRunStartedAt({
			env: { ZK_RUN_STARTED_AT: new Date(envStart).toISOString() },
			mirrorValue: runStart.SEED_RUN_STARTED_AT_MS,
			nowMs: now
		}),
		envStart,
		"env override wins over mirror/seed"
	);
	assert.equal(
		runStart.resolveRunStartedAt({ env: { ZK_RUN_STARTED_AT: String(envStart) }, nowMs: now }),
		envStart,
		"epoch-ms env form accepted"
	);
	// Earliest recorded wins — never moves forward.
	assert.equal(
		runStart.resolveRunStartedAt({ env: {}, mirrorValue: now - DAY, localValue: now - 5 * DAY, nowMs: now }),
		now - 5 * DAY
	);
});

test("runStart: survives simulated restart via mirror round-trip", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "checkpoint-quiet.json");
	const runStartFile = path.join(dir, "run-start.json");
	const gh = fakeGithubRepo();
	const start = runStart.SEED_RUN_STARTED_AT_MS;

	store.writeSessionFileAtomicSync(sessionFile, JSON.stringify({
		savedAt: Date.now(), appState: VALID_STATE, loginHistory: []
	}));
	remote._resetPushStateForTests();
	const pushed = await remote.pushRemoteSession({
		sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, runStartedAtMs: start, force: true
	});
	assert.equal(pushed.pushed, true);

	// Simulated restart: fresh process state starts from seed
	// (later), local session gone; restore adopts the mirror.
	runStart._resetForTests(start + 2 * DAY);
	fs.rmSync(sessionFile);
	const restored = await remote.restoreRemoteSession({
		sessionFile, quietFile, runStartFile, fetchFn: gh.fetchFn, config: CFG
	});
	assert.equal(restored.restored, true);
	assert.equal(restored.runStartedAtMs, start, "mirror round-trip preserves the run start");
	assert.equal(runStart.getRunStartedAtMs(), start);
	assert.equal(runStart.readLocalRunStart(runStartFile), start, "local copy written on restore");

	// A later value can never move the start forward.
	assert.equal(runStart.adoptRunStartedAt(start + 9 * DAY, { file: runStartFile }), start);
});

test("uptime card: Running line shows days first, old fields kept", () => {
	const start = Date.parse("2026-12-21T23:54:00+06:00");
	const now = start + 10 * DAY + 3 * 3600000 + 25 * 60000;
	const text = uptime._test.buildUptimeReport({}, now, {
		uptimeSec: 613, commands: 97, users: 5, threads: 3, runStartedAtMs: start
	});
	assert.match(text, /Running: 10d 3h 25m/);
	assert.match(text, /0d 0h 10m 13s/, "process uptime line kept");
	assert.match(text, /Days: 0 \| Hours: 0/);
	assert.match(text, /Commands: 97/);
	assert.equal(runStart.formatRunning(start, start + 36 * 3600000), "1d 12h 0m");
	assert.equal(runStart.formatRunning(start, start), "0d 0h 0m");
});

test("/uptime payload: runStartedAt + runningDays fields", () => {
	const start = Date.parse("2026-12-21T23:54:00+06:00");
	runStart._resetForTests(start);
	const payload = health.uptimePayload();
	assert.equal(payload.runStartedAt, new Date(start).toISOString());
	assert.equal(typeof payload.runningDays, "number");
	assert.ok(payload.runningDays >= 0);
	assert.equal(payload.unit, "seconds", "existing fields kept");
	assert.ok("statusAccountBot" in payload);
	const fields = runStart.runStartFields(start + 10.5 * DAY);
	assert.equal(fields.runningDays, 10.5);
});

test("no auto-restart cron is registered at boot (v3.2.4)", () => {
	// Live root cause (2026-12-22 06:00 +06): the bot's own
	// daily cron "0 0 * * *" fired "AUTO RESTART:
	// Restarting..." — user order: NO restarts. The
	// registration code path is deleted and config is null.
	const goatSrc = fs.readFileSync(path.join(FORK, "Goat.js"), "utf8");
	assert.doesNotMatch(goatSrc, /cron\.schedule/, "no cron registration in Goat.js");
	assert.doesNotMatch(goatSrc, /config\.autoRestart\.time/, "auto-restart config is never read at boot");
	assert.doesNotMatch(goatSrc, /AUTO RESTART", "Restarting/, "no scheduled process.exit path");
	const config = JSON.parse(fs.readFileSync(path.join(FORK, "config.json"), "utf8"));
	assert.equal(config.autoRestart.time, null, "config auto-restart time is null (OFF)");
});

test("version pins: 3.2.4", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.2.5");
	const loginSrc = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(loginSrc, /runStartFields/);
});
