"use strict";

/**
 * ZK Bot v3.2.4 — continuous-run days in _uptime.
 *
 * SUPERSEDED by v3.2.6 (user rules 2026-12-22 07:34 +06):
 * Running counts from process boot — _restart and GitHub
 * push/deploy reset it, GoatStore install (hot-load) does
 * not, no auto-restart. The mirror-persisted run start,
 * earliest-wins merge and seed are gone. What remains from
 * v3.2.4: the days-first "Running: Xd Yh Zm" card line,
 * the /uptime runStartedAt/runningDays fields, and the
 * no-auto-restart pin.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const FORK = path.join(__dirname, "..");
const DAY = 86400000;

const runStart = require(path.join(FORK, "bot/login/zkRunStart.js"));
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
const health = require(path.join(FORK, "bot/healthServer.js"));

test("runStart: boot moment by default; env override wins; recorded values ignored", () => {
	const boot = Date.parse("2026-12-22T08:00:00+06:00");
	assert.equal(runStart.resolveRunStartedAt({ env: {}, bootMs: boot }), boot);
	// Old mirror/local values no longer carry the count.
	assert.equal(
		runStart.resolveRunStartedAt({ env: {}, bootMs: boot, mirrorValue: boot - 5 * DAY, localValue: boot - 9 * DAY }),
		boot,
		"every boot starts fresh (v3.2.6)"
	);
	const envStart = boot - 12 * DAY;
	assert.equal(
		runStart.resolveRunStartedAt({ env: { ZK_RUN_STARTED_AT: new Date(envStart).toISOString() }, bootMs: boot }),
		envStart,
		"env override wins (ISO)"
	);
	assert.equal(
		runStart.resolveRunStartedAt({ env: { ZK_RUN_STARTED_AT: String(envStart) }, bootMs: boot }),
		envStart,
		"env override wins (epoch ms)"
	);
});

test("uptime card: Running line shows days first, old fields kept", () => {
	const start = Date.parse("2026-12-21T23:54:00+06:00");
	const now = start + 10 * DAY + 3 * 3600000 + 25 * 60000;
	const text = uptime._test.buildUptimeReport({}, now, {
		uptimeSec: 10 * 86400 + 3 * 3600 + 25 * 60 + 13, commands: 97, users: 5, threads: 3, runStartedAtMs: start
	});
	assert.match(text, /Running: 10d 3h 25m 13s/);
	assert.doesNotMatch(text, /Running: 10d 3h 25m\n/, "no duplicate Running line (v3.2.7)");
	assert.match(text, /Days: 10 \| Hours: 3/);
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

test("version pins: 3.4.0", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.4.2");
	const loginSrc = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(loginSrc, /runStartFields/);
});
