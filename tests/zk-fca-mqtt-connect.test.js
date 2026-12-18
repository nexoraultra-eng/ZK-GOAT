"use strict";

/**
 * ZK v2.8.6 — ZK FCA MQTT connect-path fix regressions.
 *
 * Live failure being pinned: on Render Singapore with the same
 * cookie the nx engine connected with, ZK FCA login + getSeqID
 * succeeded but edge-chat closed every MQTT generation before
 * CONNACK ("mqtt step=close healthy=no", class=network).
 * Causes fixed: MQTT 3.1 (MQIsdp) made mqtt.js offer the
 * "mqttv3.1" WS subprotocol and encode a 3.1 CONNECT; the
 * Android mobile session UA rode the WS upgrade and the
 * username `a` field against a web aid/ct; a page-extracted
 * endpoint could keep Facebook's own sid/cid, mismatching the
 * CONNECT username; the cookie header was computed for the www
 * host instead of the edge-chat host; and a pre-CONNACK close
 * logged no WS close code or upgrade status.
 *
 * The integration tests run a real local ws server speaking
 * enough MQTT (via mqtt-packet) to capture the upgrade + CONNECT
 * and drive the listener healthy / closed / rejected.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocketServer } = require("ws");
const mqttPacket = require("mqtt-packet");

const { createSession } = require("../fb-chat-api/zk-fca/session");
const {
	createMqttListener,
	buildUsername,
	buildEndpoint,
	buildConnectOptions,
	mqttUserAgent,
	isMobileUserAgent
} = require("../fb-chat-api/zk-fca/mqtt");

const APP_STATE = [
	{ key: "c_user", value: "111", domain: "facebook.com", path: "/" },
	{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
	{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" },
	{ key: "fr", value: "fr-val", domain: "facebook.com", path: "/" },
	{ key: "sb", value: "sb-val", domain: "facebook.com", path: "/" },
	{ key: "presence", value: "presence-val", domain: "facebook.com", path: "/" }
];

const MOBILE_UA =
	"Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36";

function makeSession(userAgent) {
	const session = createSession({
		appState: APP_STATE,
		options: { userAgent: userAgent || MOBILE_UA }
	});
	session.fbDtsg = "dtsg-token";
	return session;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, timeoutMs = 3000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (predicate()) return true;
		await sleep(10);
	}
	return predicate();
}

// ---------------- unit: UA + endpoint + options ----------------

test("mqtt connect: mobile session UA falls back to desktop for MQTT", () => {
	const session = makeSession(MOBILE_UA);
	assert.equal(isMobileUserAgent(MOBILE_UA), true);
	const ua = mqttUserAgent(session);
	assert.equal(isMobileUserAgent(ua), false);
	assert.match(ua, /Windows NT|Macintosh|X11/);
	// username `a` carries the same desktop UA
	assert.equal(buildUsername(session).a, ua);

	const desktop = makeSession("Mozilla/5.0 (Windows NT 10.0; Win64; x64) CustomDesktop/1.0");
	assert.equal(mqttUserAgent(desktop), "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CustomDesktop/1.0");
});

test("mqtt connect: endpoint overwrites stale sid/cid to match CONNECT username", () => {
	const session = makeSession();
	session.mqttEndpoint = "wss://edge-chat.facebook.com/chat?region=CLN&sid=999&cid=stale-cid";
	const url = new URL(buildEndpoint(session));
	const username = buildUsername(session);
	assert.equal(url.searchParams.get("sid"), String(username.s));
	assert.equal(url.searchParams.get("cid"), username.d);
	assert.equal(url.searchParams.get("region"), "cln");
});

test("mqtt connect: options are MQTT 3.1.1 with browser-shaped ws upgrade", () => {
	const session = makeSession(MOBILE_UA);
	const opts = buildConnectOptions(session, "c_user=111; xs=SECRET_XS_VALUE");
	assert.equal(opts.protocolId, "MQTT");
	assert.equal(opts.protocolVersion, 4);
	assert.equal(opts.clientId, "mqttwsclient");
	assert.equal(opts.password, "");
	assert.equal(opts.clean, true);
	assert.equal(opts.keepalive, 60);
	assert.equal(opts.reconnectPeriod, 0, "adapter owns reconnect; no mqtt.js auto-reconnect");
	const username = JSON.parse(opts.username);
	assert.equal(username.u, "111");
	assert.equal(typeof username.s, "number");
	assert.match(username.d, /^[0-9a-f-]{36}$/i);
	assert.equal(username.ct, "websocket");
	assert.equal(username.aid, "219994525426954");
	assert.equal(username.mqtt_sid, "");
	assert.equal(username.cp, 3);
	assert.equal(username.ecp, 10);
	assert.deepEqual(username.st, []);
	assert.deepEqual(username.pm, []);
	assert.equal(username.dc, "");
	assert.equal(username.no_auto_fg, true);
	assert.equal(username.gas, null);
	assert.deepEqual(username.pack, []);
	assert.equal(username.aids, null);
	assert.equal(isMobileUserAgent(username.a), false);

	const headers = opts.wsOptions.headers;
	assert.equal(headers["User-Agent"], username.a, "WS UA matches username `a`");
	assert.equal(headers.Origin, "https://www.facebook.com");
	assert.equal(headers.Referer, "https://www.facebook.com/");
	assert.match(headers.Cookie, /c_user=111/);
	assert.equal(opts.wsOptions.perMessageDeflate, false);
	assert.equal(opts.wsOptions.origin, "https://www.facebook.com");
});

// ---------------- integration: real ws server ----------------

function startMqttWsServer(behavior) {
	return new Promise((resolve) => {
		const seen = { upgrades: [], packets: [], publishes: [] };
		const wss = new WebSocketServer({
			port: 0,
			verifyClient: behavior.verifyClient,
			handleProtocols: behavior.handleProtocols
		});
		wss.on("connection", (socket, req) => {
			seen.upgrades.push({ headers: req.headers, url: req.url, protocol: socket.protocol });
			const parser = mqttPacket.parser();
			parser.on("packet", (packet) => {
				seen.packets.push(packet);
				if (packet.cmd === "connect") {
					if (behavior.onConnect) behavior.onConnect(socket, packet, seen);
					else socket.send(mqttPacket.generate({ cmd: "connack", returnCode: 0, sessionPresent: false }));
				} else if (packet.cmd === "subscribe") {
					socket.send(mqttPacket.generate({
						cmd: "suback",
						messageId: packet.messageId,
						granted: packet.subscriptions.map(() => 0)
					}));
				} else if (packet.cmd === "publish") {
					seen.publishes.push(packet);
					if (packet.qos === 1) {
						socket.send(mqttPacket.generate({ cmd: "puback", messageId: packet.messageId }));
					}
					if (packet.topic === "/messenger_sync_create_queue" && behavior.tms !== false) {
						socket.send(mqttPacket.generate({
							cmd: "publish",
							topic: "/t_ms",
							payload: JSON.stringify({ deltas: [], syncToken: "tok", firstDeltaSeqId: "778" }),
							qos: 0
						}));
					}
				} else if (packet.cmd === "pingreq") {
					socket.send(mqttPacket.generate({ cmd: "pingresp" }));
				}
			});
			socket.on("message", (data) => parser.parse(Buffer.isBuffer(data) ? data : Buffer.from(data)));
			if (behavior.onConnection) behavior.onConnection(socket, seen);
		});
		wss.on("listening", () => {
			resolve({ wss, seen, port: wss.address().port });
		});
	});
}

function closeServer(wss) {
	return new Promise((resolve) => {
		for (const client of wss.clients) {
			try {
				client.terminate();
			} catch (_) {
				/* already gone */
			}
		}
		wss.close(() => resolve());
	});
}

test("mqtt connect: real WS upgrade sends NO subprotocol, desktop UA, full cookie keys; CONNECT is 3.1.1", async () => {
	const { wss, seen, port } = await startMqttWsServer({});
	try {
		const session = makeSession(MOBILE_UA);
		session.mqttEndpoint = `ws://127.0.0.1:${port}/chat?region=TEST&sid=stale`;
		const logs = [];
		const graphql = { getSeqID: async () => "777" };
		const listener = createMqttListener(session, graphql, { log: (l) => logs.push(l) });
		const signals = [];
		listener.listen((err, event) => signals.push(err || event));

		assert.ok(await waitFor(() => signals.some((s) => s && s.type === "ready")), `ready: ${JSON.stringify(signals)}`);
		assert.equal(seen.upgrades.length, 1);
		const upgrade = seen.upgrades[0];
		assert.equal(upgrade.headers["sec-websocket-protocol"], undefined, "no Sec-WebSocket-Protocol offered (edge-chat selects none)");
		assert.equal(upgrade.protocol, "", "no subprotocol negotiated");
		assert.equal(isMobileUserAgent(upgrade.headers["user-agent"]), false);
		assert.equal(upgrade.headers.origin, "https://www.facebook.com");
		assert.match(upgrade.headers.cookie || "", /c_user=111/);
		assert.match(upgrade.headers.cookie || "", /presence=presence-val/, "full cookie set, not the 5-key subset");
		const url = new URL(upgrade.url, "http://localhost");
		assert.equal(url.searchParams.get("region"), "test");

		const connect = seen.packets.find((p) => p.cmd === "connect");
		assert.ok(connect, "CONNECT received");
		assert.equal(connect.protocolId, "MQTT");
		assert.equal(connect.protocolVersion, 4);
		assert.equal(connect.clientId, "mqttwsclient");
		assert.equal(connect.clean, true);
		assert.equal(connect.keepalive, 60);
		const username = JSON.parse(connect.username);
		assert.equal(String(username.s), url.searchParams.get("sid"), "username s matches sid param");
		assert.equal(username.d, url.searchParams.get("cid"), "username d matches cid param");
		assert.equal(username.a, upgrade.headers["user-agent"], "username a matches WS UA");
		assert.equal(String(connect.password || ""), "");

		assert.ok(seen.publishes.some((p) => p.topic === "/messenger_sync_create_queue"));
		const joined = logs.join("\n");
		assert.ok(joined.includes("step=ws-open") && joined.includes("wsProtocol=none"), joined);
		assert.ok(joined.includes("subprotocol=none"), joined);
		assert.ok(joined.includes("cookieKeys=") && joined.includes("presence"), joined);
		assert.ok(joined.includes("ua=desktop-fallback"), joined);
		assert.ok(joined.includes("step=connack") && joined.includes("returnCode=0"), joined);
		assert.ok(!joined.includes("SECRET_XS_VALUE"), "cookie values never logged");
		await listener.stopListeningAsync();
	} finally {
		await closeServer(wss);
	}
});

test("mqtt connect: server selecting NO subprotocol completes handshake and reaches healthy (v2.8.7 regression)", async () => {
	// Live edge-chat behavior: the server selects no
	// Sec-WebSocket-Protocol. A client that offered "mqtt"
	// aborts here with "Server sent no subprotocol" (1006);
	// offering none must handshake, CONNECT (3.1.1), CONNACK,
	// and go healthy on the /t_ms publish.
	const { wss, seen, port } = await startMqttWsServer({
		handleProtocols: () => false
	});
	try {
		const session = makeSession(MOBILE_UA);
		session.mqttEndpoint = `ws://127.0.0.1:${port}/chat?region=CLN`;
		const logs = [];
		const graphql = { getSeqID: async () => "777" };
		const listener = createMqttListener(session, graphql, { log: (l) => logs.push(l) });
		const signals = [];
		listener.listen((err, event) => signals.push(err || event));

		assert.ok(await waitFor(() => signals.some((s) => s && s.type === "ready")), `ready: ${JSON.stringify(signals)} logs: ${logs.join(" | ")}`);
		assert.equal(listener.getState().healthy, true);
		const upgrade = seen.upgrades[0];
		assert.equal(upgrade.headers["sec-websocket-protocol"], undefined);
		assert.equal(upgrade.protocol, "");
		const connect = seen.packets.find((p) => p.cmd === "connect");
		assert.ok(connect, "CONNECT received after no-subprotocol handshake");
		assert.equal(connect.protocolId, "MQTT");
		assert.equal(connect.protocolVersion, 4, "CONNECT still encodes MQTT 3.1.1");
		const joined = logs.join("\n");
		assert.ok(joined.includes("step=connack") && joined.includes("returnCode=0"), joined);
		assert.ok(joined.includes("step=t_ms ok=yes"), joined);
		assert.ok(!joined.includes("Server sent no subprotocol"), joined);
		await listener.stopListeningAsync();
	} finally {
		await closeServer(wss);
	}
});

test("mqtt connect: WS close before CONNACK logs close code and reason", async () => {
	const { wss, port } = await startMqttWsServer({
		onConnection: (socket) => socket.close(1008, "policy-test")
	});
	try {
		const session = makeSession();
		session.mqttEndpoint = `ws://127.0.0.1:${port}/chat`;
		const logs = [];
		const graphql = { getSeqID: async () => "777" };
		const listener = createMqttListener(session, graphql, { log: (l) => logs.push(l) });
		const signals = [];
		listener.listen((err, event) => signals.push(err || event));

		assert.ok(await waitFor(() => signals.some((s) => s && s.type === "stop_listen")), JSON.stringify(signals));
		const joined = logs.join("\n");
		assert.ok(joined.includes("wsCloseCode=1008"), joined);
		assert.ok(joined.includes("policy-test"), joined);
		assert.ok(!signals.some((s) => s && s.type === "account_inactive"), "transport close stays network-class");
		await listener.stopListeningAsync();
	} finally {
		await closeServer(wss);
	}
});

test("mqtt connect: rejected WS upgrade logs the HTTP status", async () => {
	const { wss, port } = await startMqttWsServer({
		verifyClient: (info, cb) => cb(false, 403, "Forbidden")
	});
	try {
		const session = makeSession();
		session.mqttEndpoint = `ws://127.0.0.1:${port}/chat`;
		const logs = [];
		const graphql = { getSeqID: async () => "777" };
		const listener = createMqttListener(session, graphql, { log: (l) => logs.push(l) });
		const signals = [];
		listener.listen((err, event) => signals.push(err || event));

		assert.ok(await waitFor(() => signals.some((s) => s && s.type === "stop_listen")), JSON.stringify(signals));
		const joined = logs.join("\n");
		assert.ok(joined.includes("upgradeStatus=403"), joined);
		assert.ok(!joined.includes("SECRET_XS_VALUE"));
		await listener.stopListeningAsync();
	} finally {
		await closeServer(wss);
	}
});

test("mqtt connect: reconnect stays adapter-owned (no mqtt.js auto-reconnect)", async () => {
	const session = makeSession();
	const opts = buildConnectOptions(session, "c_user=111");
	assert.equal(opts.reconnectPeriod, 0);
	// A transport close yields exactly one stop_listen per
	// generation; the adapter (zkEngine/zkRecovery) schedules
	// the next generation with its own backoff.
	const { wss, port } = await startMqttWsServer({
		onConnection: (socket) => socket.close(1011, "boom")
	});
	try {
		session.mqttEndpoint = `ws://127.0.0.1:${port}/chat`;
		const graphql = { getSeqID: async () => "777" };
		const listener = createMqttListener(session, graphql, { log: () => {} });
		const signals = [];
		listener.listen((err, event) => signals.push(err || event));
		assert.ok(await waitFor(() => signals.some((s) => s && s.type === "stop_listen")));
		await sleep(150);
		assert.equal(signals.filter((s) => s && s.type === "stop_listen").length, 1);
		await listener.stopListeningAsync();
	} finally {
		await closeServer(wss);
	}
});
