"use strict";

/**
 * ZK Bot — FCA ZK engine adapter mock tests.
 *
 * v2.9.87 spec change: the nx engine was removed; FCA ZK is
 * the only adapted engine. No real Facebook connection and
 * no real FCA ZK load: a fake FCA ZK login/api is injected
 * through createEngineLogin deps (loadZkLogin).
 * Covers: engine selection + legacy fallback, login success/failure
 * classification, appstate normalisation, listen event mapping
 * (ready/account_inactive/stop_listen/watchdog), session
 * verification gating, sendMessage effect mapping + plain fallback,
 * sticker fallback, typing contract, getAppState normalisation.
 *
 * Run: node --test tests/zk-engine.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));
const zkErrors = require(path.join(FORK, "fb-chat-api/src/zkErrors.js"));
const { createSessionRecovery } = require(path.join(FORK, "bot/login/zkRecovery.js"));

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeLog() {
	const lines = [];
	return {
		lines,
		info: (...a) => lines.push(a.join(" ")),
		warn: (...a) => lines.push(a.join(" ")),
		error: (...a) => lines.push(a.join(" "))
	};
}

function makeFakeApi(overrides = {}) {
	const api = {
		_sent: [],
		_listenCallback: null,
		_stopped: false,
		getCurrentUserID: () => "100000000000001",
		getAppState: () => ([
			{ key: "c_user", value: "100000000000001", domain: ".facebook.com", path: "/", hostOnly: false, creation: "2026-01-01T00:00:00.000Z", lastAccessed: "2026-01-01T00:00:00.000Z", secure: true, httpOnly: true, expires: "Infinity" },
			{ key: "xs", value: "fake-xs", domain: ".facebook.com", path: "/", hostOnly: false },
			{ key: "xs", value: "fake-xs-2", domain: ".facebook.com", path: "/", hostOnly: false },
			{ key: "datr", value: "fake-datr", domain: ".facebook.com", path: "/" }
		]),
		setOptions: (opts) => { api._options = opts; },
		postFormData: async () => ({ ok: true }),
		sendMessage: async (msg, threadID) => {
			api._sent.push({ msg, threadID });
			return { threadID: String(threadID), messageID: "mid.1" };
		},
		sendTypingIndicator: (threadID, isTyping, options, callback) => {
			api._typing = { threadID, isTyping, options };
			if (typeof callback === "function") callback(null, true);
			return Promise.resolve(true);
		},
		listenMqtt: (callback) => {
			api._listenCallback = callback;
			const emitter = new EventEmitter();
			emitter.stopListening = (cb) => { api._stopped = true; if (cb) cb(); };
			emitter.stopListeningAsync = async () => { api._stopped = true; };
			api.stopListening = emitter.stopListening;
			return emitter;
		},
		...overrides
	};
	return api;
}

function makeEngine({ fakeApi, zkError, env = {}, legacyImpl, ...deps } = {}) {
	const log = fakeLog();
	const calls = { legacy: 0, zk: 0, zkCredentials: null, zkOptions: null };
	const legacyLogin = legacyImpl || ((creds, opts, cb) => {
		calls.legacy++;
		cb(null, { legacy: true });
	});
	const loadZkLogin = () => (creds, opts, cb) => {
		calls.zk++;
		calls.zkCredentials = creds;
		calls.zkOptions = opts;
		if (zkError) return cb(zkError);
		cb(null, fakeApi);
	};
	const engineLogin = zkEngine.createEngineLogin(legacyLogin, {
		loadZkLogin,
		env,
		log,
		verifyTimeoutMs: deps.verifyTimeoutMs || 500,
		listenWatchdogMs: deps.listenWatchdogMs || 80
	});
	return { engineLogin, calls, log };
}

const APPSTATE = [
	{ key: "c_user", value: "100000000000001", domain: "facebook.com", path: "/" },
	{ name: "xs", value: "fake-xs" },
	{ key: "empty", value: "" }
];

/* ---------------- engine selection ---------------- */

test("engine selection: default zk, nx removed → zk, legacy aliases", () => {
	// v2.9.87 spec change: nx removed; default, nx-flavoured
	// and unknown values all resolve to zk.
	assert.equal(zkEngine.normalizeEngineName(undefined), "zk");
	assert.equal(zkEngine.normalizeEngineName(""), "zk");
	assert.equal(zkEngine.normalizeEngineName("zk"), "zk");
	assert.equal(zkEngine.normalizeEngineName("nx"), "zk");
	assert.equal(zkEngine.normalizeEngineName("fca-nx"), "zk");
	assert.equal(zkEngine.normalizeEngineName("bogus"), "zk");
	assert.equal(zkEngine.normalizeEngineName("legacy"), "legacy");
	assert.equal(zkEngine.isRemovedEngineName("nx"), true);
	assert.equal(zkEngine.isRemovedEngineName("zk"), false);
	assert.equal(zkEngine.isRemovedEngineName(""), false);
	assert.equal(zkEngine.isRemovedEngineName("legacy"), false);
});

test("ZK_FCA_ENGINE=nx logs removal and logs in via FCA ZK", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin, calls, log } = makeEngine({ fakeApi, env: { ZK_FCA_ENGINE: "nx" } });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	assert.equal(calls.zk, 1);
	assert.equal(api.zkEngine, "zk");
	assert.ok(log.lines.some((l) => l.includes("[FCA ZK] nx engine removed — using zk")), "removal log line");
	assert.ok(log.lines.some((l) => l.includes("FCA engine: FCA ZK")), "engine display name is FCA ZK");
});

test("legacy engine delegates untouched", async () => {
	const { engineLogin, calls } = makeEngine({ env: { ZK_FCA_ENGINE: "legacy" } });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	assert.equal(api.legacy, true);
	assert.equal(calls.legacy, 1);
	assert.equal(calls.zk, 0);
});

test("FCA ZK load failure falls back to legacy with sanitised log", async () => {
	const log = fakeLog();
	let legacyCalls = 0;
	const engineLogin = zkEngine.createEngineLogin(
		(creds, opts, cb) => { legacyCalls++; cb(null, { legacy: true }); },
		{ loadZkLogin: () => { throw new Error("Cannot find module './fca-zk'"); }, env: {}, log }
	);
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	assert.equal(api.legacy, true);
	assert.equal(legacyCalls, 1);
	assert.ok(log.lines.some((l) => l.includes("falling back to legacy")));
	assert.ok(!log.lines.join(" ").includes("fake-xs"), "appstate values never logged");
});

/* ---------------- login ---------------- */

test("FCA ZK login success: appstate normalised, options mapped, api adapted", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin, calls, log } = makeEngine({
		fakeApi,
		env: {},
	});
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, { listenEvents: true, autoReconnect: true, logLevel: "error", userAgent: "UA/1" }, (err, a) => (err ? reject(err) : resolve(a)));
	});
	assert.equal(calls.zk, 1);
	assert.deepEqual(calls.zkCredentials.appState.map((c) => c.key), ["c_user", "xs"]);
	assert.equal(calls.zkOptions.listenEvents, true);
	assert.equal(calls.zkOptions.autoReconnect, false, "zkRecovery owns reconnect");
	assert.equal(calls.zkOptions.emitReady, true);
	assert.equal(calls.zkOptions.userAgent, require(path.join(FORK, "bot/login/zkFingerprint.js")).ZK_USER_AGENT, "v2.9.28: canonical desktop UA forced, config UA replaced");
	assert.equal(calls.zkOptions.logLevel, "error", "FCA ZK options pass logLevel through");
	assert.equal(api.zkEngine, "zk");
	assert.equal(api.getCurrentUserID(), "100000000000001");
	assert.equal(typeof api.httpPostFormData, "function", "legacy alias present");
	assert.equal(typeof api.zkVerifyMessagingSession, "function");
	assert.ok(!log.lines.join(" ").includes("fake-xs"));
});

test("FCA ZK login failure classification: checkpoint / auth / network", async () => {
	const cases = [
		{ err: Object.assign(new Error("Facebook requires manual account review"), { error: "verification_required" }), cls: "checkpoint", dead: true },
		{ err: new Error("Not logged in"), cls: "auth", dead: true },
		{ err: Object.assign(new Error("fetch failed"), { code: "ENOTFOUND" }), cls: "network", dead: false },
		{ err: Object.assign(new Error("A login attempt for this account is already in progress."), { error: "login_in_progress" }), cls: "network", dead: false }
	];
	for (const { err, cls, dead } of cases) {
		const { engineLogin } = makeEngine({ zkError: err, env: {} });
		const failure = await new Promise((resolve) => {
			engineLogin({ appState: APPSTATE }, {}, (e) => resolve(e));
		});
		assert.equal(failure.zkErrorClass, cls, `class for ${err.message}`);
		assert.equal(failure.zkSessionDead, dead);
		assert.ok(!String(failure.message).includes("fake-xs"));
	}
});

test("getAppState normalised to legacy shape with dedupe", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const state = api.getAppState();
	assert.deepEqual(state.map((c) => c.key), ["c_user", "xs", "datr"]);
	assert.equal(state.find((c) => c.key === "xs").value, "fake-xs-2", "last duplicate wins");
	assert.ok(state.every((c) => c.domain && c.path && c.creation && c.lastAccessed));
});

/* ---------------- listen mapping + verification ---------------- */

test("listen mapping: ready → healthy, message passes through", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const events = [];
	api.listenMqtt((err, event) => events.push({ err, event }));
	await tick(5);
	fakeApi._listenCallback({ type: "ready", error: null });
	fakeApi._listenCallback(null, { type: "message", threadID: "123", senderID: "456", body: "_ping", messageID: "m1" });
	assert.equal(events[0].err, null);
	assert.equal(events[0].event.type, "zk_listen_healthy");
	assert.equal(events[1].event.body, "_ping");
	assert.equal(zkErrors.getSessionState().state, "live");
	assert.equal(api.zkGetEngineState().healthy, true);
	await api.stopListeningAsync();
});

test("account_inactive maps to session-dead and drives zkRecovery", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const timers = [];
	const recovery = createSessionRecovery({
		relogin: async () => {},
		setTimeoutFn: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
		clearTimeoutFn: () => {}
	});
	const received = [];
	api.listenMqtt((err, event) => {
		received.push({ err, event });
		if (err && err.zkSessionDead) recovery.reportSessionDead(err.zkErrorClass);
	});
	await tick(5);
	fakeApi._listenCallback({ type: "account_inactive", reason: "verification_required", error: "manual review", timestamp: 1 }, null);
	fakeApi._listenCallback({ type: "account_inactive", reason: "verification_required", error: "manual review", timestamp: 2 }, null);
	assert.equal(received.length, 1, "session-dead delivered once per episode");
	assert.equal(received[0].err.zkSessionDead, true);
	assert.equal(received[0].err.zkErrorClass, "checkpoint");
	assert.equal(timers.length, 1);
	assert.equal(timers[0].ms, 24 * 3600000, "checkpoint recovery enters quiet mode (v2.8.2, 24h since v2.9.90), not the 5m ladder");
	assert.equal(zkErrors.getSessionState().state, "dead");
});

test("stop_listen passes through; watchdog fires when never healthy", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {}, listenWatchdogMs: 40 });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(90);
	assert.equal(received.length, 1);
	assert.equal(received[0].err.type, "stop_listen");
	await api.stopListeningAsync();
});

test("zkVerifyMessagingSession resolves on healthy, rejects auth, times out network", async () => {
	// healthy
	{
		const fakeApi = makeFakeApi();
		const { engineLogin } = makeEngine({ fakeApi, env: {} });
		const api = await new Promise((resolve, reject) => {
			engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
		});
		const verifyPromise = api.zkVerifyMessagingSession();
		await tick(5);
		fakeApi._listenCallback({ type: "ready", error: null });
		const result = await verifyPromise;
		assert.equal(result.verifiedVia, "mqtt");
		assert.equal(fakeApi._stopped, false, "v2.3.6: probe listener kept alive for handover, not stopped");
		assert.equal(api.zkGetEngineState().probeHeld, true);
		await api.stopListeningAsync();
		assert.equal(fakeApi._stopped, true, "explicit stop still ends the raw listener");
	}
	// auth refusal gates startup
	{
		const fakeApi = makeFakeApi();
		const { engineLogin } = makeEngine({ fakeApi, env: {} });
		const api = await new Promise((resolve, reject) => {
			engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
		});
		const verifyPromise = api.zkVerifyMessagingSession();
		await tick(5);
		fakeApi._listenCallback({ type: "account_inactive", reason: "not_logged_in", error: "Not logged in" }, null);
		await assert.rejects(verifyPromise, (err) => err.zkErrorClass === "auth" && err.zkSessionDead === true);
	}
	// timeout is inconclusive network, not session-dead
	{
		const fakeApi = makeFakeApi();
		const { engineLogin } = makeEngine({ fakeApi, env: {}, verifyTimeoutMs: 40 });
		const api = await new Promise((resolve, reject) => {
			engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
		});
		await assert.rejects(
			() => api.zkVerifyMessagingSession(),
			(err) => err.zkErrorClass === "network" && err.zkSessionDead === false
		);
	}
	// v2.8.9: a network-class probe error with a CONNECTED MQTT
	// socket verifies instead of rejecting — the probe must
	// never kill a healthy FCA ZK session.
	{
		const fakeApi = makeFakeApi({ isMqttConnected: () => true });
		const { engineLogin } = makeEngine({ fakeApi, env: {} });
		const api = await new Promise((resolve, reject) => {
			engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
		});
		const verifyPromise = api.zkVerifyMessagingSession();
		await tick(5);
		fakeApi._listenCallback({ error: "Connection refused: Server unavailable", zkErrorClass: "network" }, null);
		const result = await verifyPromise;
		assert.equal(result.verifiedVia, "mqtt-connected");
		assert.equal(fakeApi._stopped, false, "connected listener is kept, not stopped");
		await api.stopListeningAsync();
	}
	// v2.8.9: probe timeout with a connected socket also verifies.
	{
		const fakeApi = makeFakeApi({ isMqttConnected: () => true });
		const { engineLogin } = makeEngine({ fakeApi, env: {}, verifyTimeoutMs: 40 });
		const api = await new Promise((resolve, reject) => {
			engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
		});
		const result = await api.zkVerifyMessagingSession();
		assert.equal(result.verifiedVia, "mqtt-connected");
		await api.stopListeningAsync();
	}
});

/* ---------------- sendMessage ---------------- */

test("sendMessage effect mapping: names/ids → FCA ZK numeric effect ids", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	// v2.9.5: numeric ids are the captured power-up wire ids
	// (celebration=3, fire=4) — the old catalog had 3/4 swapped.
	await api.sendMessage({ body: "hi", effect: "confetti", text_effect_id: "3", text_effect_ids: ["3"] }, "123");
	await api.sendMessage({ body: "hi", effect: "gift" }, "123");
	await api.sendMessage({ body: "hi", textEffect: 4 }, "123");
	await api.sendMessage({ body: "hi", effect: "magic" }, "123");
	await api.sendMessage("plain string", "123");
	// v2.9.87: FCA ZK sends numeric effect ids natively,
	// including magic/sparkles (5) — no plain-send degrade.
	const effects = fakeApi._sent.map((s) => s.msg.text_effect_id || null);
	assert.deepEqual(effects, ["3", "2", "4", "5", null]);
	assert.deepEqual(fakeApi._sent[0].msg.text_effect_ids, ["3"]);
	assert.ok(!("effect" in fakeApi._sent[0].msg), "effect name key stripped; numeric id is the wire shape");
	assert.equal(fakeApi._sent[4].msg.body, "plain string");
});

test("sendMessage effect failure falls back to plain; auth failure does not", async () => {
	let attempts = 0;
	const fakeApi = makeFakeApi({
		sendMessage: async (msg, threadID) => {
			attempts++;
			fakeApi._sent.push({ msg, threadID });
			if (msg.text_effect_id) throw new Error("effect not supported here");
			return { threadID: String(threadID), messageID: "mid.plain" };
		}
	});
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const result = await api.sendMessage({ body: "hi", effect: "love" }, "123");
	assert.equal(result.messageID, "mid.plain");
	assert.equal(attempts, 2);
	assert.equal(fakeApi._sent[1].msg.text_effect_id, undefined);

	const authApi = makeFakeApi({
		sendMessage: async () => { throw new Error("Not logged in"); }
	});
	const { engineLogin: engine2 } = makeEngine({ fakeApi: authApi, env: {} });
	const api2 = await new Promise((resolve, reject) => {
		engine2({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	await assert.rejects(() => api2.sendMessage({ body: "hi", effect: "love" }, "123"), /Not logged in/);
	assert.equal(zkErrors.getSessionState().state, "dead");
});

test("sendMessage sticker+body fallback and attachment size pre-check", async () => {
	const fakeApi = makeFakeApi({
		sendMessage: async (msg, threadID) => {
			fakeApi._sent.push({ msg, threadID });
			if (msg.sticker) throw new Error("sticker rejected");
			return { threadID: String(threadID), messageID: "mid.body" };
		}
	});
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const result = await api.sendMessage({ body: "🎵", sticker: "369239263222822" }, "123");
	assert.equal(result.messageID, "mid.body");
	assert.equal(fakeApi._sent[1].msg.sticker, undefined);

	await assert.rejects(
		() => api.sendMessage({ attachment: { path: "song.mp3", size: 40 * 1024 * 1024 } }, "123"),
		(err) => err.zkErrorClass === "validation"
	);
});

test("typing indicator restores legacy end(cb) contract", async () => {
	const fakeApi = makeFakeApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	let endFn;
	const end = await new Promise((resolve) => {
		endFn = api.sendTypingIndicator("123", () => setImmediate(() => resolve(endFn)));
	});
	assert.equal(typeof end, "function");
	assert.equal(fakeApi._typing.isTyping, true);
	await new Promise((resolve) => end(resolve));
	assert.equal(fakeApi._typing.isTyping, false);
});

/* ---------------- v2.3.6 listener lifecycle ---------------- */

// Fake engine api that reproduces the live poison: stopListening sets
// ctx._ending=true and only clears it when the async end completes;
// a listen started while _ending is true skips getSeqID and never
// becomes healthy (autoReconnect off in the adapter).
function makeEndingApi({ stopDelayMs = 60 } = {}) {
	const ctx = { ending: false, listenStarts: 0, skipped: 0, stops: 0, connected: false };
	const api = makeFakeApi({
		isMqttConnected: () => ctx.connected,
		listenMqtt: (callback) => {
			ctx.listenStarts++;
			const emitter = new EventEmitter();
			emitter.stopListening = (cb) => {
				ctx.stops++;
				ctx.ending = true;
				ctx.connected = false;
				setTimeout(() => {
					ctx.ending = false;
					api._stopped = true;
					if (cb) cb();
				}, stopDelayMs);
			};
			emitter.stopListeningAsync = () => new Promise((r) => emitter.stopListening(r));
			api.stopListening = emitter.stopListening;
			if (ctx.ending) {
				ctx.skipped++;
				api._listenCallback = () => {};
				return emitter;
			}
			api._listenCallback = callback;
			setTimeout(() => {
				if (!ctx.ending) {
					ctx.connected = true;
					callback({ type: "ready", error: null });
				}
			}, 5);
			return emitter;
		}
	});
	api._ctx = ctx;
	return api;
}

test("v2.3.6 probe handover: verify keeps listener, main listen adopts it", async () => {
	const fakeApi = makeEndingApi();
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const result = await api.zkVerifyMessagingSession();
	assert.equal(result.verifiedVia, "mqtt");
	assert.equal(fakeApi._ctx.listenStarts, 1);
	assert.equal(fakeApi._ctx.stops, 0, "probe success must not stop the raw listener");
	// Event arriving during handover is buffered, not lost.
	fakeApi._listenCallback(null, { type: "message", threadID: "1", senderID: "2", body: "_ping", messageID: "m9" });
	const events = [];
	api.listenMqtt((err, event) => events.push({ err, event }));
	await tick(10);
	assert.equal(fakeApi._ctx.listenStarts, 1, "adoption reuses the probe listener (no second raw listen)");
	assert.equal(events[0].event.type, "zk_listen_healthy");
	assert.equal(events[1].event.body, "_ping", "buffered event replayed on adoption");
	await api.stopListeningAsync();
});

test("v2.3.6 stop→listen serialization: slow raw end cannot poison next listen", async () => {
	const fakeApi = makeEndingApi({ stopDelayMs: 80 });
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const first = [];
	api.listenMqtt((err, event) => first.push({ err, event }));
	await tick(30);
	assert.equal(first[0].event.type, "zk_listen_healthy");
	// login.js pattern: await stopListening(); listenMqtt(...) — with
	// an 80ms async end, the old 5s-guard adapter resolved stop early
	// only via guard; the queue must hold the new listen until the
	// real end callback fired.
	await api.stopListeningAsync();
	const second = [];
	api.listenMqtt((err, event) => second.push({ err, event }));
	await tick(40);
	assert.equal(fakeApi._ctx.skipped, 0, "getSeqID never skipped: listen waited for stop completion");
	assert.equal(second[0].event.type, "zk_listen_healthy", "second listener becomes healthy");
	await api.stopListeningAsync();
});

test("v2.3.6 double-listen guard: previous generation fully ended first", async () => {
	const fakeApi = makeEndingApi({ stopDelayMs: 50 });
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const first = [];
	const second = [];
	api.listenMqtt((err, event) => first.push({ err, event }));
	api.listenMqtt((err, event) => second.push({ err, event }));
	await tick(160);
	assert.equal(fakeApi._ctx.skipped, 0);
	assert.equal(second[0].event.type, "zk_listen_healthy", "latest generation is the live one");
	assert.ok(!first.some((e) => e.event && e.event.type === "zk_listen_healthy") || first.length <= 1);
	assert.equal(api.zkGetEngineState().healthy, true);
	await api.stopListeningAsync();
});

test("v2.3.6 watchdog: connected MQTT counts as healthy, no stop_listen", async () => {
	const fakeApi = makeEndingApi();
	fakeApi._ctx.connected = true; // socket up, /t_ms ready never arrives
	fakeApi.listenMqtt = (callback) => {
		fakeApi._listenCallback = callback;
		const emitter = new EventEmitter();
		emitter.stopListening = (cb) => { if (cb) cb(); };
		return emitter;
	};
	const { engineLogin } = makeEngine({ fakeApi, env: {}, listenWatchdogMs: 40 });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(90);
	assert.equal(received.length, 1);
	assert.equal(received[0].err, null, "watchdog must not stop_listen a connected listener");
	assert.equal(received[0].event.type, "zk_listen_healthy");
	await api.stopListeningAsync();
});

test("v2.3.6 session-dead enqueues raw stop for recovery", async () => {
	const fakeApi = makeEndingApi({ stopDelayMs: 10 });
	const { engineLogin } = makeEngine({ fakeApi, env: {} });
	const api = await new Promise((resolve, reject) => {
		engineLogin({ appState: APPSTATE }, {}, (err, a) => (err ? reject(err) : resolve(a)));
	});
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(30);
	fakeApi._listenCallback({ type: "account_inactive", reason: "not_logged_in", error: "Not logged in" }, null);
	await tick(40);
	assert.equal(received.filter((r) => r.err && r.err.zkSessionDead).length, 1);
	assert.equal(fakeApi._ctx.stops, 1, "dead listener raw-stopped via queue");
	assert.equal(api.zkGetEngineState().rawListening, false);
});

test("mapListenSignal unit mapping", () => {
	assert.equal(zkEngine.mapListenSignal({ type: "ready", error: null }, null).kind, "healthy");
	assert.equal(zkEngine.mapListenSignal({ type: "account_inactive", reason: "login_blocked" }, null).error.zkErrorClass, "checkpoint");
	assert.equal(zkEngine.mapListenSignal({ type: "account_inactive", reason: "auth_error" }, null).error.zkErrorClass, "auth");
	assert.equal(zkEngine.mapListenSignal({ type: "stop_listen", error: "socket closed" }, null).kind, "stop");
	assert.equal(zkEngine.mapListenSignal({ type: "stop_listen", error: "Not logged in" }, null).kind, "session-dead");
	assert.equal(zkEngine.mapListenSignal(null, { type: "message", body: "x" }).kind, "event");
	assert.equal(zkEngine.resolveZkEffectId({ effect: "sparkles" }), "5");
	assert.equal(zkEngine.resolveZkEffectId({ effect: "LOVE" }), "1");
	assert.equal(zkEngine.resolveZkEffectId({ text_effect_ids: ["2"] }), "2");
});

test("v2.9.87: nx engine removed — no nx package, no nx adapter surface", () => {
	const fs = require("node:fs");
	const pkg = JSON.parse(fs.readFileSync(path.join(FORK, "package.json"), "utf8"));
	assert.equal(pkg.version, "2.9.93");
	assert.ok(!("fca-nx" in (pkg.dependencies || {})), "fca-nx dependency removed");
	const engineSrc = fs.readFileSync(path.join(FORK, "fb-chat-api/zkEngine.js"), "utf8");
	assert.ok(!/require\(["']fca-nx["']\)/.test(engineSrc), "no fca-nx require in the adapter");
	assert.ok(engineSrc.includes('require("./fca-zk")'), "adapter loads FCA ZK from fca-zk/");
	assert.equal(zkEngine.mapNxOptions, undefined);
	assert.equal(zkEngine.resolveNxEffect, undefined);
	assert.equal(zkEngine.NX_WIRE_IDS, undefined);
	assert.ok(fs.existsSync(path.join(FORK, "fb-chat-api/fca-zk/index.js")), "FCA ZK folder present");
	const indexSrc = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/index.js"), "utf8");
	assert.ok(indexSrc.includes("FCA ZK — original Messenger engine by ZK Zihad"), "FCA ZK branding in header");
	assert.ok(engineSrc.includes("[FCA ZK] nx engine removed"), "FCA ZK log prefix in adapter");
});
