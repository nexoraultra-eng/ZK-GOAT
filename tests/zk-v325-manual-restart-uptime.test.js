"use strict";

/**
 * ZK Bot v3.2.5 — manual restart resets Running; deploy keeps.
 *
 * SUPERSEDED by v3.2.6 (user rules 2026-12-22 07:34 +06):
 * _restart = full process restart + Running reset; GitHub
 * push/deploy also resets Running; GoatStore install
 * hot-loads (no restart, no reset); no auto-restart. The
 * v3.2.5 boot-meta detection (commit/instance/heartbeat)
 * is removed — Running simply counts from process boot.
 * This file pins the removal + the surviving card format.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const FORK = path.join(__dirname, "..");
const DAY = 86400000;
const MIN = 60000;

const runStart = require(path.join(FORK, "bot/login/zkRunStart.js"));
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));

const START = Date.parse("2026-12-21T23:54:00+06:00");

test("boot-meta detection removed: no evaluate/apply/adopt/seed surface", () => {
	for (const gone of ["evaluateBoot", "applyBootDecision", "adoptRunStartedAt",
		"getBootMetaForPush", "isBootDecisionApplied", "readLocalRunRecord",
		"SEED_RUN_STARTED_AT_MS", "currentBootIdentity"])
		assert.equal(runStart[gone], undefined, `${gone} removed in v3.2.6`);
	const remoteSrc = fs.readFileSync(path.join(FORK, "bot/login/zkRemoteSession.js"), "utf8");
	assert.doesNotMatch(remoteSrc, /lastBootCommit|lastHeartbeatMs|applyBootDecision/);
	const loginSrc = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.doesNotMatch(loginSrc, /Manual restart detected|Long downtime detected|isBootDecisionApplied/);
	assert.match(loginSrc, /\[ZK Run\] Running count started at boot/);
});

test("every boot starts fresh: deploy and restart both reset", () => {
	const boot1 = START + 3 * DAY;
	const boot2 = boot1 + 2 * DAY;
	// Simulated boots: resolve ignores any recorded start.
	assert.equal(runStart.resolveRunStartedAt({ env: {}, bootMs: boot1, mirrorValue: START }), boot1);
	assert.equal(runStart.resolveRunStartedAt({ env: {}, bootMs: boot2, mirrorValue: boot1 }), boot2);
	runStart._resetForTests(boot2);
	assert.equal(runStart.getRunStartedAtMs(), boot2);
	assert.equal(runStart.formatRunning(runStart.getRunStartedAtMs(), boot2 + 5 * MIN), "0d 0h 5m");
});

test("uptime card format unchanged; no-auto-restart pin still green", () => {
	const text = uptime._test.buildUptimeReport({}, START + 10 * DAY + 3 * 3600000 + 25 * MIN, {
		uptimeSec: 10 * 86400 + 3 * 3600 + 25 * 60 + 13, commands: 97, users: 5, threads: 3, runStartedAtMs: START
	});
	assert.match(text, /Running: 10d 3h 25m 13s/);
	const goatSrc = fs.readFileSync(path.join(FORK, "Goat.js"), "utf8");
	assert.doesNotMatch(goatSrc, /cron\.schedule/);
	assert.doesNotMatch(goatSrc, /config\.autoRestart\.time/);
	const config = JSON.parse(fs.readFileSync(path.join(FORK, "config.json"), "utf8"));
	assert.equal(config.autoRestart.time, null);
});

test("version pins: 3.2.7", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.2.7");
});
