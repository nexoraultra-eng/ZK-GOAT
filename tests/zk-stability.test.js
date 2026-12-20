"use strict";

/**
 * ZK Bot v2.3.7 — stability fix tests.
 *
 * Live v2.3.6 evidence: Render restarts every ~5 minutes from
 * health-check timeouts on "/" plus one >512MB OOM kill. Root
 * causes pinned here:
 *   - bot/autoUptime.js created its interval with seconds where
 *     setInterval expects milliseconds (180ms self-ping forever),
 *     each hit storing a session via saveUninitialized:true.
 *   - Health checks rendered the dashboard home template through
 *     the full middleware chain.
 *   - Canvas cover cards encoded 900x520 PNGs synchronously.
 *   - _effect sends waited out the full MQTT ack chain (~45s)
 *     before the HTTP fallback.
 *
 * Covers: health server (/healthz + /uptime semantics, delegation,
 * <50ms under heavy render work), watchdog line format + cache
 * sweeps, autoUptime interval computation, sendMessage HTTP
 * fallback on ack timeout / MQTT-disconnected, zkSendHttp.
 *
 * Run: node --test tests/zk-stability.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const healthServer = require(path.join(FORK, "bot/healthServer.js"));
const watchdog = require(path.join(FORK, "bot/watchdog.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));

function fakeLog() {
	const lines = [];
	return {
		lines,
		info: (...a) => lines.push(a.join(" ")),
		warn: (...a) => lines.push(a.join(" ")),
		error: (...a) => lines.push(a.join(" ")),
		err: (...a) => lines.push(a.join(" "))
	};
}

function httpGet(port, requestPath) {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const req = http.get({ host: "127.0.0.1", port, path: requestPath }, (res) => {
			const chunks = [];
			res.on("data", (c) => chunks.push(c));
			res.on("end", () => resolve({
				status: res.statusCode,
				body: Buffer.concat(chunks).toString("utf8"),
				ms: Date.now() - started
			}));
		});
		req.on("error", reject);
	});
}

async function startTestHealthServer(t) {
	healthServer._resetForTests();
	const instance = healthServer.startHealthServer({ port: 0, log: fakeLog() });
	await new Promise((resolve) => instance.server.once("listening", resolve));
	const port = instance.server.address().port;
	t.after(() => healthServer._resetForTests());
	return { instance, port };
}

/* ---------------- health server ---------------- */

test("healthz answers 200 JSON without any dashboard attached", async (t) => {
	const { port } = await startTestHealthServer(t);
	const res = await httpGet(port, "/healthz");
	assert.equal(res.status, 200);
	const body = JSON.parse(res.body);
	assert.equal(body.status, "ok");
	assert.equal(typeof body.uptime, "number");
});

test("uptime delegates to global.responseUptimeCurrent (success + error semantics)", async (t) => {
	const { port } = await startTestHealthServer(t);
	const previous = global.responseUptimeCurrent;
	t.after(() => { global.responseUptimeCurrent = previous; });

	global.responseUptimeCurrent = (req, res) => res.type("json").send({ status: "success", uptime: 42, unit: "seconds" });
	let res = await httpGet(port, "/uptime");
	assert.equal(res.status, 200);
	assert.equal(JSON.parse(res.body).status, "success");

	global.responseUptimeCurrent = (req, res) => res.status(500).type("json").send({ status: "error", statusAccountBot: "can't login" });
	res = await httpGet(port, "/uptime");
	assert.equal(res.status, 500);
	assert.equal(JSON.parse(res.body).statusAccountBot, "can't login");
});

test("non-health paths: starting page before dashboard, delegation after attach", async (t) => {
	const { instance, port } = await startTestHealthServer(t);
	let res = await httpGet(port, "/");
	assert.equal(res.status, 200);
	assert.match(res.body, /starting/);

	res = await httpGet(port, "/nope");
	assert.equal(res.status, 404);

	instance.setDashboardHandler((req, res2) => {
		res2.writeHead(200, { "Content-Type": "text/plain" });
		res2.end("dashboard:" + req.url);
	});
	res = await httpGet(port, "/dashboard");
	assert.equal(res.status, 200);
	assert.equal(res.body, "dashboard:/dashboard");

	// Health paths still bypass the dashboard handler.
	res = await httpGet(port, "/healthz");
	assert.equal(JSON.parse(res.body).status, "ok");
});

test("healthz stays <50ms during heavy cover-card render work", async (t) => {
	const { port } = await startTestHealthServer(t);
	const zkFca = require(path.join(FORK, "scripts/cmds/assets/zkFca.js"));

	// Kick off several cover renders (serialized queue) and hit
	// /healthz while they run. If canvas is unavailable in this
	// environment, simulate heavy chunked CPU work instead.
	let heavyWork;
	try {
		const Canvas = require("canvas");
		const thumb = Canvas.createCanvas(600, 600);
		const tctx = thumb.getContext("2d");
		tctx.fillStyle = "#3355ff";
		tctx.fillRect(0, 0, 600, 600);
		const thumbBuffer = thumb.toBuffer("image/png");
		// Production steady state: Goat.js warms canvas/fontconfig
		// at boot, so measure after one warmup render.
		await zkFca.warmUpCanvas();
		await zkFca.buildMusicCoverCard({ title: "Warmup", channel: "ZK", duration: "1:00", thumbnailBuffer: thumbBuffer });
		heavyWork = Promise.all([
			zkFca.buildMusicCoverCard({ title: "Test Song Title For Health Check", channel: "ZK", duration: "3:21", thumbnailBuffer: thumbBuffer }),
			zkFca.buildMusicCoverCard({ title: "Second Render", channel: "ZK", duration: "4:00", thumbnailBuffer: thumbBuffer })
		]);
	} catch (_) {
		heavyWork = (async () => {
			for (let i = 0; i < 40; i++) {
				const end = Date.now() + 4;
				while (Date.now() < end) { /* busy slice */ }
				await new Promise((r) => setImmediate(r));
			}
		})();
	}

	const res = await httpGet(port, "/healthz");
	assert.equal(res.status, 200);
	assert.ok(res.ms < 50, `healthz took ${res.ms}ms during heavy render work`);

	const cards = await heavyWork;
	if (Array.isArray(cards) && cards[0]) {
		// JPEG magic bytes (v2.3.7 switched the encode from PNG).
		assert.equal(cards[0][0], 0xff);
		assert.equal(cards[0][1], 0xd8);
	}
});

/* ---------------- watchdog ---------------- */

test("watchdog line format carries rss/heap/lag/uptime", () => {
	const line = watchdog.formatWatchdogLine({
		rss: 300 * 1024 * 1024,
		heapUsed: 150 * 1024 * 1024,
		external: 10 * 1024 * 1024,
		lagAvgMs: 2.4,
		lagMaxMs: 87.9,
		uptimeSec: 3661
	});
	assert.match(line, /^rss=300MB heap=150MB external=10MB lagAvg=2ms lagMax=88ms uptime=3661s$/);
});

test("sweepMap deletes stale entries and enforces the cap", () => {
	const map = new Map();
	const seen = new Map();
	const t0 = 1_000_000;
	for (let i = 0; i < 5; i++) {
		map.set("k" + i, { commandName: "help" });
		seen.set("k" + i, t0 + i * 1000);
	}
	// Just past the 30min TTL for k0..k3 (seen at t0..t0+3s);
	// k4 (seen at t0+4s) is still inside its window.
	const removed = watchdog.sweepMap(map, seen, t0 + 30 * 60 * 1000 + 3500, { ttlMs: 30 * 60 * 1000, maxEntries: 1000 });
	assert.equal(removed, 4);
	assert.deepEqual([...map.keys()], ["k4"]);

	// Cap: 10 fresh entries, cap 3 -> oldest first-seen evicted.
	const map2 = new Map();
	const seen2 = new Map();
	for (let i = 0; i < 10; i++) {
		map2.set("m" + i, {});
		seen2.set("m" + i, t0 + i);
	}
	const removed2 = watchdog.sweepMap(map2, seen2, t0 + 100, { ttlMs: 30 * 60 * 1000, maxEntries: 3 });
	assert.equal(removed2, 7);
	assert.deepEqual([...map2.keys()], ["m7", "m8", "m9"]);
});

test("capObjectCache keeps only the newest keys", () => {
	const obj = {};
	for (let i = 0; i < 30; i++) obj["f" + i] = i;
	const removed = watchdog.capObjectCache(obj, 20);
	assert.equal(removed, 10);
	assert.equal(Object.keys(obj).length, 20);
	assert.equal(obj.f29, 29);
	assert.equal(obj.f0, undefined);
});

/* ---------------- autoUptime interval ---------------- */

test("autoUptime interval: seconds are converted to ms with a 300s floor", () => {
	global.GoatBot = { config: { autoUptime: { enable: false, timeInterval: 180 } } };
	global.utils = { log: fakeLog(), getText: () => "" };
	const autoUptimePath = path.join(FORK, "bot/autoUptime.js");
	delete require.cache[require.resolve(autoUptimePath)];
	const { computeIntervalMs } = require(autoUptimePath);
	// The v2.3.6 bug: 180 (seconds) was handed to setInterval raw.
	assert.equal(computeIntervalMs({ autoUptime: { timeInterval: 180 } }), 300000);
	assert.equal(computeIntervalMs({ autoUptime: { timeInterval: 600 } }), 600000);
	assert.equal(computeIntervalMs({ autoUptime: {} }), 300000);
	assert.equal(computeIntervalMs({}), 300000);
	assert.equal(computeIntervalMs(null), 300000);
});

/* ---------------- sendMessage HTTP fallback ---------------- */

function makeSendApi(overrides = {}) {
	const api = {
		_sent: [],
		_httpSent: [],
		getCurrentUserID: () => "100000000000001",
		getAppState: () => ([{ key: "c_user", value: "100000000000001", domain: ".facebook.com", path: "/" }]),
		sendMessage: async (msg, threadID) => {
			api._sent.push({ msg, threadID });
			return { threadID: String(threadID), messageID: "mid.mqtt" };
		},
		...overrides
	};
	return api;
}

test("sendMessage: MQTT ack timeout falls back to one HTTP send", async () => {
	const log = fakeLog();
	const api = makeSendApi({
		isMqttConnected: () => true,
		sendMessage: async (msg, threadID) => {
			api._sent.push({ msg, threadID });
			throw { error: "Timeout waiting for ACK" };
		},
		OldMessage: (msg, threadID, cb) => {
			api._httpSent.push({ msg, threadID });
			cb(null, { threadID: String(threadID), messageID: "mid.http" });
		}
	});
	zkEngine.adaptApi(api, { log, env: {} });
	const result = await api.sendMessage({ body: "hi", effect: "confetti" }, "123");
	assert.equal(result.messageID, "mid.http");
	assert.equal(api._sent.length, 1, "exactly one MQTT attempt");
	assert.equal(api._httpSent.length, 1, "exactly one HTTP fallback");
	assert.equal(api._httpSent[0].msg.effect, undefined, "HTTP fallback is plain (effects are MQTT-only)");
	assert.ok(log.lines.some((l) => l.includes("[ZK Send] via=http")), "final result logged with via=http");
});

test("sendMessage: known-disconnected MQTT goes straight to HTTP", async () => {
	const log = fakeLog();
	const api = makeSendApi({
		isMqttConnected: () => false,
		OldMessage: (msg, threadID, cb) => {
			api._httpSent.push({ msg, threadID });
			cb(null, { threadID: String(threadID), messageID: "mid.http" });
		}
	});
	zkEngine.adaptApi(api, { log, env: {} });
	const result = await api.sendMessage({ body: "hi" }, "123");
	assert.equal(result.messageID, "mid.http");
	assert.equal(api._sent.length, 0, "MQTT path skipped while disconnected");
	assert.equal(api._httpSent.length, 1);
});

test("zkSendHttp sends plain over HTTP and logs the result", async () => {
	const log = fakeLog();
	const api = makeSendApi({
		OldMessage: (msg, threadID, cb) => {
			api._httpSent.push({ msg, threadID });
			cb(null, { threadID: String(threadID), messageID: "mid.http" });
		}
	});
	zkEngine.adaptApi(api, { log, env: {} });
	assert.equal(typeof api.zkSendHttp, "function");
	const result = await api.zkSendHttp({ body: "🎉 hi", effect: "confetti" }, "123", "mid.reply");
	assert.equal(result.messageID, "mid.http");
	assert.equal(api._httpSent[0].msg.effect, undefined);
	assert.ok(log.lines.some((l) => l.includes("[ZK Send] via=http")));
});

test("isAckTimeout recognises the former nx engine ack-timeout shapes", () => {
	assert.equal(zkEngine.isAckTimeout({ error: "Timeout waiting for ACK" }), true);
	assert.equal(zkEngine.isAckTimeout(new Error("MQTT sendMessage timed out after 18000ms")), true);
	assert.equal(zkEngine.isAckTimeout(new Error("effect not supported here")), false);
	assert.equal(zkEngine.isAckTimeout(null), false);
});
