"use strict";

/**
 * ZK Bot v2.8.2 — checkpoint quiet mode tests (by ZK Zihad).
 *
 * Live 2026-12-18: the same Render IP logged in fine at 06:54,
 * then a morning of repeated test logins brought the checkpoint
 * back — and the old waiting mode kept retrying every
 * 10/30/60 minutes. Quiet mode stops all login attempts for
 * 24h (configurable) on a checkpoint, persists across restarts
 * for the same cookie, and ends immediately on a fresh cookie.
 *
 * Run: node --test tests/zk-checkpoint-quiet.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const quiet = require(path.join(FORK, "bot/login/zkCheckpointQuiet.js"));
const { createSessionRecovery } = require(path.join(FORK, "bot/login/zkRecovery.js"));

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

test("quiet period defaults to 72h and clamps env values", () => {
	// v2.9.90 spec change: default quiet period 12h -> 24h.
	assert.equal(quiet.DEFAULT_QUIET_HOURS, 72);
	assert.equal(quiet.quietMsFromEnv({}), 72 * 3600000);
	assert.equal(quiet.quietMsFromEnv({ ZK_CHECKPOINT_QUIET_HOURS: "24" }), 24 * 3600000);
	assert.equal(quiet.quietMsFromEnv({ ZK_CHECKPOINT_QUIET_HOURS: "0" }), 72 * 3600000);
	assert.equal(quiet.quietMsFromEnv({ ZK_CHECKPOINT_QUIET_HOURS: "999" }), 72 * 3600000);
	assert.equal(quiet.quietMsFromEnv({ ZK_CHECKPOINT_QUIET_HOURS: "abc" }), 72 * 3600000);
});

test("fingerprint is stable, order-independent, and hides values", () => {
	const fpA = quiet.appStateFingerprint(COOKIE_A);
	assert.ok(fpA);
	assert.equal(fpA, quiet.appStateFingerprint([...COOKIE_A].reverse()));
	assert.notEqual(fpA, quiet.appStateFingerprint(COOKIE_B));
	assert.ok(!fpA.includes("secret-a"));
	assert.equal(quiet.appStateFingerprint([]), null);
	assert.equal(quiet.appStateFingerprint(null), null);
});

test("quiet state persists and evaluates: same cookie quiet, fresh cookie clears, expiry clears", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-quiet-"));
	const file = path.join(dir, "checkpoint-quiet.json");
	const fpA = quiet.appStateFingerprint(COOKIE_A);
	const fpB = quiet.appStateFingerprint(COOKIE_B);
	const now = 1_700_000_000_000;

	assert.equal(quiet.evaluateQuietState(quiet.readQuietState(file), fpA, now).action, "none");

	assert.equal(quiet.writeQuietState({ untilMs: now + 12 * 3600000, fingerprint: fpA, setAtMs: now }, file), true);
	const state = quiet.readQuietState(file);
	assert.equal(state.fingerprint, fpA);
	// The persisted file must never contain cookie values.
	assert.ok(!fs.readFileSync(file, "utf8").includes("secret-a"));

	const same = quiet.evaluateQuietState(state, fpA, now + 3600000);
	assert.equal(same.action, "quiet");
	assert.equal(same.remainingMs, 11 * 3600000);

	assert.deepEqual(quiet.evaluateQuietState(state, fpB, now + 3600000), { action: "clear", reason: "fresh-cookie" });
	assert.deepEqual(quiet.evaluateQuietState(state, fpA, now + 12 * 3600000), { action: "clear", reason: "expired" });

	assert.equal(quiet.clearQuietState(file), true);
	assert.equal(quiet.readQuietState(file), null);
	fs.rmSync(dir, { recursive: true, force: true });
});

test("recovery: checkpoint waits the quiet period, auth keeps the gentle ladder", () => {
	const timers = [];
	const fakeSetTimeout = (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; };
	const recovery = createSessionRecovery({
		relogin: async () => {},
		log: () => {},
		setTimeoutFn: fakeSetTimeout,
		clearTimeoutFn: () => {},
		checkpointQuietMs: 12 * 3600000,
		now: () => 1_700_000_000_000
	});

	const cp = recovery.reportSessionDead("checkpoint");
	assert.equal(cp.scheduled, true);
	assert.equal(cp.delayMs, 12 * 3600000);
	assert.equal(recovery.getState().checkpointQuietMs, 12 * 3600000);

	recovery.reportHealthy();
	const auth = recovery.reportSessionDead("auth");
	assert.equal(auth.delayMs, 5 * 60 * 1000);
});

test("login.js wires quiet mode: checkpoint retry, credential skip, boot guard", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /zkCheckpointQuiet\.js/);
	assert.match(src, /if \(isCheckpointError\(err\)\)\s*\n\s*return CHECKPOINT_QUIET_MS;/);
	assert.match(src, /Checkpoint: skipping credential-login fallback/);
	assert.match(src, /Checkpoint quiet mode active for this cookie — skipping login attempt/);
	assert.match(src, /fresh cookie detected, attempting login/);
});
