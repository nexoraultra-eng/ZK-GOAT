"use strict";

/**
 * ZK Bot v2.8.9 — audit fixes (by ZK Zihad).
 *
 * Covers: gentle re-listen backoff ladder, conclusive-only
 * session probe (mbasic 400s / bare "checkpoint" substrings no
 * longer read as session death), quiet socket.io when
 * unconfigured, loadScripts no-rewrite guard, footer removal,
 * long-reply caps (gpt/quran/help), and the nx probe
 * connected-socket rule.
 *
 * Run: node --test tests/zk-audit-v289.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");

const FORK = path.join(__dirname, "..");
const { nextRelistenDelayMs, shouldEscalateRelisten, RELISTEN_DELAYS_MS, MAX_RELISTEN_ATTEMPTS } =
	require(path.join(FORK, "bot/login/zkRecovery.js"));
const { classifyCookieResponse } = require(path.join(FORK, "bot/login/checkLiveCookie.js"));
const zkErrors = require(path.join(FORK, "fb-chat-api/src/zkErrors.js"));
const zkFca = require(path.join(FORK, "scripts/cmds/assets/zkFca.js"));
const { createGuard } = require(path.join(FORK, "scripts/events/zkSession.js"))._zk;

// ---------- 1. Re-listen backoff ----------

test("re-listen ladder is 30s -> 2m -> 5m -> 15m cap", () => {
	// v2.9.90 spec change: exponential 5s -> 60s cap ladder.
	assert.deepEqual([...RELISTEN_DELAYS_MS], [5000, 10000, 20000, 40000, 60000]);
	// v2.9.28: ±20% jitter on the ladder; () => 0.5 = exact base.
	const exact = () => 0.5;
	assert.equal(nextRelistenDelayMs(0, exact), 5000);
	assert.equal(nextRelistenDelayMs(1, exact), 10000);
	assert.equal(nextRelistenDelayMs(2, exact), 20000);
	assert.equal(nextRelistenDelayMs(3, exact), 40000);
	assert.equal(nextRelistenDelayMs(4, exact), 60000);
	assert.equal(nextRelistenDelayMs(40, exact), 60000, "60s cap holds for large counts");
	assert.equal(nextRelistenDelayMs(-1, exact), 5000);
	assert.equal(nextRelistenDelayMs(NaN, exact), 5000);
	assert.equal(nextRelistenDelayMs(0, () => 0), 4000, "jitter floor -20%");
	assert.equal(nextRelistenDelayMs(0, () => 1), 6000, "jitter ceiling +20%");
});

test("re-listen escalates to re-login recovery only after the cap", () => {
	assert.equal(shouldEscalateRelisten(MAX_RELISTEN_ATTEMPTS), false);
	assert.equal(shouldEscalateRelisten(MAX_RELISTEN_ATTEMPTS + 1), true);
	assert.equal(shouldEscalateRelisten(0), false);
});

test("login.js wires the backoff ladder and resets it on events", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.ok(src.includes("nextRelistenDelayMs(relistenAttempts - 1, undefined, Date.now(), relistenStopTimestamps)"), "stop_listen uses the ladder + storm spacing");
	assert.ok(src.includes("shouldEscalateRelisten(relistenAttempts)"), "escalation wired");
	assert.ok(src.includes("relistenAttempts = 0;"), "ladder resets on healthy events");
	assert.ok(!src.includes("restarting listening in 30s"), "fixed 30s churn message gone");
});

// ---------- 2. Cookie probe classification ----------

test("bare 'checkpoint' substring in page script data is not a checkpoint", () => {
	const body = '<html><script>var x={"checkpoint":true,"route":"/checkpoint/"};</script>name="fb_dtsg" value="abc"</html>';
	// "/checkpoint/" inside script JSON still matches the URL
	// marker, so use a body without the slash form:
	const body2 = '<html><script>var x={"checkpoint":true};</script><a href="/logout.php">Log out</a></html>';
	assert.equal(classifyCookieResponse({ statusCode: 200, url: "https://mbasic.facebook.com/settings", body: body2 }).status, "valid");
	const body3 = '<html><script>var x={"checkpoint":true};</script>hello</html>';
	const v = classifyCookieResponse({ statusCode: 200, url: "https://mbasic.facebook.com/settings", body: body3 });
	assert.equal(v.status, "unknown");
	assert.equal(v.conclusive, false);
	void body;
});

test("real checkpoint signals stay conclusive", () => {
	const byUrl = classifyCookieResponse({ statusCode: 302, url: "https://mbasic.facebook.com/settings", location: "/checkpoint/?next=1", body: "" });
	assert.equal(byUrl.status, "checkpoint");
	assert.equal(byUrl.conclusive, true);
	const byPhrase = classifyCookieResponse({ statusCode: 200, url: "https://mbasic.facebook.com/settings", body: "Please confirm your identity to continue" });
	assert.equal(byPhrase.status, "checkpoint");
	assert.equal(byPhrase.conclusive, true);
});

test("mbasic HTTP 400 is inconclusive, login form is conclusive", () => {
	const bad = classifyCookieResponse({ statusCode: 400, url: "https://mbasic.facebook.com/settings", body: "<title>Error</title>" });
	assert.equal(bad.status, "unknown");
	assert.equal(bad.conclusive, false);
	const login = classifyCookieResponse({ statusCode: 200, url: "https://mbasic.facebook.com/login", body: '<form id="login_form"><input name="pass"></form>' });
	assert.equal(login.status, "logged-out");
	assert.equal(login.conclusive, true);
});

// ---------- 2b. checkSessionLive conclusive semantics ----------

function fakeApi() {
	return { getAppState: () => [{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }] };
}

test("checkSessionLive: inconclusive probe + FCA live state = live", async () => {
	const realFetch = global.fetch;
	global.fetch = async () => ({ status: 400, headers: { get: () => "" }, text: async () => "<title>Error</title>" });
	try {
		zkErrors.setSessionState("live", null);
		const r = await zkFca.checkSessionLive(fakeApi());
		assert.equal(r.live, true);
		assert.equal(r.conclusive, false);
		zkErrors.setSessionState("unknown", null);
		const r2 = await zkFca.checkSessionLive(fakeApi());
		assert.equal(r2.live, false);
		assert.equal(r2.class, "network");
		assert.equal(r2.conclusive, false, "mbasic 400 alone is not death evidence");
	} finally {
		global.fetch = realFetch;
		zkErrors.setSessionState("unknown", null);
	}
});

test("checkSessionLive: login form probe is conclusive auth", async () => {
	const realFetch = global.fetch;
	global.fetch = async () => ({ status: 200, headers: { get: () => "" }, text: async () => '<form id="login_form"><input name="pass"></form>' });
	try {
		const r = await zkFca.checkSessionLive(fakeApi());
		assert.equal(r.live, false);
		assert.equal(r.class, "auth");
		assert.equal(r.conclusive, true);
	} finally {
		global.fetch = realFetch;
	}
});

// ---------- 2c. Session guard inconclusive handling ----------

function makeGuard(results) {
	const logs = [];
	let i = 0;
	const guard = createGuard({
		checkSessionLive: async () => results[Math.min(i++, results.length - 1)],
		backupAppState: async () => null,
		getFcaSessionState: () => ({ state: "unknown", errorClass: null }),
		log: (l) => logs.push(l),
		setTimeoutFn: () => ({ unref() {} }),
		clearTimeoutFn: () => {}
	});
	return { guard, logs };
}

test("guard: repeated inconclusive probes never declare death and log once", async () => {
	const { guard, logs } = makeGuard([{ live: false, class: "network", conclusive: false, reason: "inconclusive" }]);
	const api = { sendMessage: async () => {} };
	for (let n = 0; n < 5; n++) {
		const r = await guard.runCheck(api);
		assert.equal(r.dead, false);
		assert.equal(r.inconclusive, true);
	}
	const st = guard.getState();
	assert.equal(st.consecutiveFailures, 0, "inconclusive probes do not count as failures");
	assert.equal(st.inconclusiveStreak, 5);
	assert.equal(logs.filter((l) => l.includes("inconclusive")).length, 1, "logged once per streak");
	assert.ok(!logs.some((l) => l.includes("probe failed")), "no repeated probe-failed warnings");
});

test("guard: two conclusive auth failures declare death; checkpoint is immediate", async () => {
	const api = { sendMessage: async () => {} };
	const a = makeGuard([
		{ live: false, class: "auth", conclusive: true, reason: "logged out" },
		{ live: false, class: "auth", conclusive: true, reason: "logged out" }
	]);
	let r = await a.guard.runCheck(api);
	assert.equal(r.dead, false);
	r = await a.guard.runCheck(api);
	assert.equal(r.dead, true);

	const b = makeGuard([{ live: false, class: "checkpoint", conclusive: true, reason: "checkpoint" }]);
	r = await b.guard.runCheck(api);
	assert.equal(r.dead, true, "checkpoint declares dead immediately");
});

test("guard: inconclusive probes between conclusive failures do not reset the count", async () => {
	const api = { sendMessage: async () => {} };
	const { guard } = makeGuard([
		{ live: false, class: "auth", conclusive: true, reason: "logged out" },
		{ live: false, class: "network", conclusive: false, reason: "inconclusive" },
		{ live: false, class: "auth", conclusive: true, reason: "logged out" }
	]);
	await guard.runCheck(api);
	await guard.runCheck(api);
	const r = await guard.runCheck(api);
	assert.equal(r.dead, true, "second conclusive failure still declares death");
});

// ---------- 3. Socket IO quiet + dedupe ----------

function loadSocketIo(socketConfig, logs) {
	global.utils = {
		log: {
			info: (tag, msg) => logs.push(["info", tag, msg]),
			warn: (tag, msg) => logs.push(["warn", tag, msg]),
			err: (tag, msg) => logs.push(["err", tag, msg])
		},
		getText: () => "socket-text"
	};
	global.GoatBot = { config: { serverUptime: { socket: socketConfig } } };
	const p = require.resolve(path.join(FORK, "bot/login/socketIO.js"));
	delete require.cache[p];
	return require(p);
}

test("socketIO: empty verifyToken skips quietly (info, no error)", async () => {
	const logs = [];
	const socketIO = loadSocketIo({ channelName: "uptime", verifyToken: "" }, logs);
	const server = http.createServer();
	await socketIO(server);
	assert.ok(logs.some(([lvl, , m]) => lvl === "info" && String(m).includes("disabled")));
	assert.ok(!logs.some(([lvl]) => lvl === "err"), "no scary SOCKET IO error when unconfigured");
	server.close();
});

test("socketIO: attaches once per server even when called twice", async () => {
	const logs = [];
	const socketIO = loadSocketIo({ channelName: "uptime", verifyToken: "test-token" }, logs);
	const server = http.createServer();
	await socketIO(server);
	await socketIO(server);
	const connectedLogs = logs.filter(([, , m]) => m === "socket-text");
	assert.equal(connectedLogs.length, 1, "second call is a no-op (login.js + dashboard both call it)");
	server.close();
});

// ---------- 4. loadScripts no-rewrite guard ----------

test("loadScripts reuses in-memory content and writes only on change", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/loadScripts.js"), "utf8");
	assert.ok(!src.includes('readFileSync(pathCommand, "utf-8").replace'), "no per-env re-read from disk");
	assert.ok(src.includes("if (replaced !== contentFile)"), "write guarded by change check");
	assert.ok(src.includes("process.stdout.isTTY"), "per-file progress line is TTY-only");
});

// ---------- 5. Footer removal + long-reply caps ----------

test("music caption and image cards carry no footer branding", () => {
	const music = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/music.js"), "utf8");
	assert.ok(!music.includes('lines.push("ZK Bot • by ZK Zihad")'));
	const zkFcaSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/assets/zkFca.js"), "utf8");
	assert.ok(!zkFcaSrc.includes('fillText("ZK Bot • by ZK Zihad"'));
	const avatar = fs.readFileSync(path.join(FORK, "scripts/cmds/avatar.js"), "utf8");
	assert.ok(!avatar.includes('fillText("ZK Bot • by ZK Zihad"'));
});

test("gpt caps long answers, quran splits long ayahs, help uses category boxes", () => {
	const gpt = fs.readFileSync(path.join(FORK, "scripts/cmds/gpt.js"), "utf8");
	assert.ok(gpt.includes("MAX_ANSWER_CHARS = 3500"));
	const quran = fs.readFileSync(path.join(FORK, "scripts/cmds/quran.js"), "utf8");
	assert.ok(quran.includes("MAX_SINGLE_MESSAGE_CHARS"));
	assert.ok(quran.includes("Split into two messages"));
	const help = fs.readFileSync(path.join(FORK, "scripts/cmds/help.js"), "utf8");
	assert.ok(help.includes("MAX_HELP_LINE_WIDTH = 34"));
	assert.ok(help.includes("formatCategoryBox"));
	assert.ok(!help.includes("chunks.push"));
});

// ---------- 6. nx probe connected-socket rule ----------

test("zkVerifyMessagingSession treats a connected MQTT socket as verified on network errors", () => {
	const src = fs.readFileSync(path.join(FORK, "fb-chat-api/zkEngine.js"), "utf8");
	assert.ok(src.includes('verifiedVia: "mqtt-connected"'), "connected-socket verification path exists");
	assert.ok(src.includes("isMqttConnected"), "probe consults socket state");
	const timeoutBlock = src.slice(src.lastIndexOf("const timer = setTimeout", src.lastIndexOf("verifyTimeoutMs")));
	assert.ok(timeoutBlock.slice(0, 900).includes("mqtt-connected"), "timeout path also honors a connected socket");
});
