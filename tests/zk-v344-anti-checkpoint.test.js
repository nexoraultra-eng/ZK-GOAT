"use strict";
/**
 * ZK Bot v3.4.5 — anti-checkpoint hardening.
 * Checkpoints 2026-12-22 10:46 / 11:25 / ~16:52 +06 despite
 * warm session. Audit removed self-inflicted Facebook touches:
 * daily credential cookie refresh, 30m token refresh, duplicate
 * dtsg interval, 6h scheduled MQTT restart, boot mbasic probe,
 * per-deploy thread-info refresh storm.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const FORK = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(FORK, p), "utf8");

test("version pin 3.4.7", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.4.7");
	assert.match(read("README.md"), /Bot-v3\.4\.7/);
});

test("config: no scheduled credential cookie refresh, no thread-info storm", () => {
	const config = JSON.parse(read("config.json"));
	assert.equal(config.facebookAccount.intervalGetNewCookie, 0);
	assert.equal(config.database.autoRefreshThreadInfoFirstTime, false);
	assert.equal(config.database.autoSyncWhenStart, false);
});

test("login.js: cookie refresh needs explicit opt-in; no boot pre-check probe", () => {
	const login = read("bot/login/login.js");
	assert.match(login, /allowCookieRefresh === true/);
	assert.doesNotMatch(login, /await checkLiveCookie\(/);
	assert.doesNotMatch(login, /Cookie pre-check:/);
});

test("token refresh default is 24h, not 30m", () => {
	const { resolveTokenRefreshMs, DEFAULT_TOKEN_REFRESH_MS } =
		require(path.join(FORK, "fb-chat-api/fca-zk/tokenRefresh.js"));
	assert.equal(DEFAULT_TOKEN_REFRESH_MS, 24 * 60 * 60 * 1000);
	assert.equal(resolveTokenRefreshMs({}), DEFAULT_TOKEN_REFRESH_MS);
	assert.equal(resolveTokenRefreshMs({ antiSuspend: { tokenRefreshMs: 0 } }), 0);
});

test("scheduled MQTT restart floored at 72h", () => {
	const zkAntiSuspend = require(path.join(FORK, "bot/login/zkAntiSuspend.js"));
	const r = zkAntiSuspend.effectiveMqttRestartMs({ restartListenMqtt: { timeRestart: 3600000 } });
	assert.equal(r.intervalMs, 72 * 60 * 60 * 1000);
	assert.equal(r.floored, true);
});

test("custom.js carries no scheduled Facebook touch", () => {
	const custom = read("bot/custom.js");
	assert.doesNotMatch(custom, /setInterval/);
	assert.doesNotMatch(custom, /refreshFb_dtsg\(\)/);
});

test("handlerEvents: thread-info refresh capped at once per 72h, non-blocking", () => {
	const handler = read("bot/handler/handlerEvents.js");
	assert.match(handler, /zkInfoRefreshedAt/);
	assert.match(handler, /72 \* 60 \* 60 \* 1000/);
	assert.doesNotMatch(handler, /receivedTheFirstMessage\[threadID\] = true;\n\t+await threadsData\.refreshInfo/);
});
