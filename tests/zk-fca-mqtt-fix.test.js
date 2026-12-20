"use strict";

/**
 * ZK v2.7.2 — FCA ZK MQTT listener fix regressions.
 *
 * Live failure being pinned: with ZK_FCA_ENGINE=zk the login
 * succeeded but every listen generation stopped ~1s later as
 * class=network, while the same session worked on the former nx engine. Root
 * causes: getSeqID used /api/graphql/ doc_id+variables (the seq
 * doc is served by /api/graphqlbatch/ with a `queries` batch
 * param), and the MQTT connect missed gateway parameters (cid,
 * lowercase region, GUID device id, username a/aids fields,
 * legacy wsOptions), resolved the seq id only after connecting,
 * blocked the sync queue on SUBACKs, published it at qos 0, and
 * required a deltas array before marking /t_ms healthy.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");

const { createSession } = require("../fb-chat-api/fca-zk/session");
const { createHttpClient } = require("../fb-chat-api/fca-zk/http");
const {
	createGraphql,
	buildSeqBatchForm,
	parseBatchResponse
} = require("../fb-chat-api/fca-zk/graphql");
const {
	createMqttListener,
	buildUsername,
	buildEndpoint,
	buildSyncQueuePayload,
	classifyMqttError,
	SUBSCRIBE_TOPICS
} = require("../fb-chat-api/fca-zk/mqtt");

const APP_STATE = [
	{ key: "c_user", value: "111", domain: "facebook.com", path: "/" },
	{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
	{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" }
];

function headers(map = {}) {
	const m = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		get: (n) => m.get(String(n).toLowerCase()) || null,
		getSetCookie: () => map["set-cookie"] || []
	};
}

function makeSession() {
	const session = createSession({ appState: APP_STATE, options: { userAgent: "ZKTestAgent/1.0" } });
	session.fbDtsg = "dtsg-token";
	session.lsd = "lsd-token";
	session.spinR = "12345";
	session.spinT = "1700000000";
	return session;
}

function batchSeqBody(seq = "777") {
	const main = {
		o0: {
			data: {
				viewer: {
					message_threads: {
						sync_sequence_id: seq,
						edges: []
					}
				}
			}
		}
	};
	const tail = { successful_results: 1, error_results: 0, qid: "x" };
	return `for(;;);${JSON.stringify(main)}\r\n${JSON.stringify(tail)}`;
}

function seqPayload() {
	return { data: { viewer: { message_threads: { sync_sequence_id: "888", edges: [] } } } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- getSeqID batch path ----------------

test("seq: batch form carries av + queries/o0 with proven query_params", () => {
	const session = makeSession();
	const form = buildSeqBatchForm(session, { limit: 1, tags: ["INBOX", "PENDING", "OTHER"], before: null });
	assert.equal(form.av, "111");
	assert.equal(form.__user, "111");
	assert.equal(form.__a, "1");
	assert.equal(form.fb_dtsg, "dtsg-token");
	assert.match(form.jazoest, /^2\d+$/);
	assert.equal(form.__rev, "12345");
	const queries = JSON.parse(form.queries);
	assert.equal(queries.o0.doc_id, "3336396659757871");
	assert.deepEqual(queries.o0.query_params, {
		limit: 1,
		before: null,
		tags: ["INBOX", "PENDING", "OTHER"],
		includeDeliveryReceipts: false,
		includeSeqID: true
	});
	assert.equal(form.doc_id, undefined);
	assert.equal(form.variables, undefined);
});

test("seq: batch response parses concatenated objects and yields seq id", async () => {
	assert.deepEqual(
		parseBatchResponse(batchSeqBody("42"))[0].o0.data.viewer.message_threads.sync_sequence_id,
		"42"
	);
	const session = makeSession();
	const calls = [];
	const logs = [];
	const fetchImpl = async (url, opts = {}) => {
		calls.push({ url: String(url), body: String(opts.body || "") });
		return { status: 200, headers: headers(), text: async () => batchSeqBody("777") };
	};
	const gql = createGraphql(session, createHttpClient(session, { fetchImpl }), { log: (l) => logs.push(l) });
	assert.equal(await gql.getSeqID(), "777");
	assert.equal(session.irisSeqId, "777");
	const call = calls.find((c) => c.url.includes("graphqlbatch"));
	assert.ok(call, "batch endpoint used");
	const params = new URLSearchParams(call.body);
	assert.ok(params.get("queries"), "queries batch param sent");
	assert.equal(params.get("doc_id"), null);
	assert.ok(logs.some((l) => l.includes("getSeqID step=batch ok=yes")), logs.join("\n"));
	assert.ok(!logs.join("\n").includes("SECRET_XS_VALUE"));
});

test("seq: batch 1357004 -> auth and 1357001 -> checkpoint, no fallback", async () => {
	for (const [code, cls] of [[1357004, "auth"], [1357001, "checkpoint"]]) {
		const session = makeSession();
		let calls = 0;
		const fetchImpl = async () => {
			calls += 1;
			return {
				status: 200, headers: headers(),
				text: async () => JSON.stringify([{ o0: { errors: [{ code, message: code === 1357004 ? "Not logged in" : "blocked" }] } }, { successful_results: 0, error_results: 1 }])
			};
		};
		const gql = createGraphql(session, createHttpClient(session, { fetchImpl }), { log: () => {} });
		await assert.rejects(gql.getSeqID(), (e) => {
			assert.equal(e.zkErrorClass, cls);
			assert.equal(e.zkSessionDead, true);
			assert.equal(e.zkDiag.step, "batch");
			assert.equal(e.zkDiag.fbCode, code);
			assert.equal(e.zkDiag.httpStatus, 200);
			return true;
		});
		assert.equal(calls, 1, "session-dead verdicts do not fall back");
	}
});

test("seq: batch unknown failure falls back to single graphql doc", async () => {
	const session = makeSession();
	const logs = [];
	const fetchImpl = async (url) => {
		if (String(url).includes("graphqlbatch")) {
			return {
				status: 200, headers: headers(),
				text: async () => JSON.stringify([{ o0: { errors: [{ message: "field unavailable" }] } }, { successful_results: 0, error_results: 1 }])
			};
		}
		return { status: 200, headers: headers(), text: async () => JSON.stringify(seqPayload()) };
	};
	const gql = createGraphql(session, createHttpClient(session, { fetchImpl }), { log: (l) => logs.push(l) });
	assert.equal(await gql.getSeqID(), "888");
	assert.ok(logs.some((l) => l.includes("getSeqID step=batch ok=no")), logs.join("\n"));
	assert.ok(logs.some((l) => l.includes("getSeqID step=graphql-fallback ok=yes")), logs.join("\n"));
});

test("seq: missing seq everywhere surfaces batch diagnostics", async () => {
	const session = makeSession();
	const logs = [];
	const fetchImpl = async (url) => {
		if (String(url).includes("graphqlbatch")) {
			return {
				status: 200, headers: headers(),
				text: async () => JSON.stringify([{ o0: { data: { viewer: {} } } }, { successful_results: 1, error_results: 0 }])
			};
		}
		return { status: 200, headers: headers(), text: async () => JSON.stringify({ data: { viewer: {} } }) };
	};
	const gql = createGraphql(session, createHttpClient(session, { fetchImpl }), { log: (l) => logs.push(l) });
	await assert.rejects(gql.getSeqID(), (e) => {
		assert.equal(e.code, "SEQ_NOT_FOUND");
		assert.equal(e.zkDiag.step, "batch");
		assert.match(e.zkDiag.shape, /o0=yes/);
		assert.match(e.zkDiag.shape, /seq=no/);
		return true;
	});
	assert.ok(logs.some((l) => l.includes("shape=") && l.includes("seq=no")), logs.join("\n"));
	assert.ok(!logs.join("\n").includes("SECRET_XS_VALUE"));
});

// ---------------- MQTT connect parameters ----------------

test("mqtt: username payload carries gateway fields with GUID device id", () => {
	const session = makeSession();
	const username = buildUsername(session);
	assert.equal(username.u, "111");
	assert.equal(typeof username.s, "number");
	assert.match(username.d, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
	assert.equal(username.ct, "websocket");
	// v2.9.85: aid is the numeric web MQTT app id; the gateway
	// username shape carries p/php_override and no `a` field
	// (the UA rides the WS upgrade headers instead).
	assert.equal(username.aid, 219994525426954);
	assert.equal(username.cp, 3);
	assert.equal(username.ecp, 10);
	assert.equal("a" in username, false);
	assert.equal(username.p, null);
	assert.equal(username.php_override, "");
	assert.equal(username.aids, null);
	assert.equal(username.chat_on, true);
	assert.equal(username.no_auto_fg, true);
});

test("mqtt: endpoint has lowercase region plus sid and cid", () => {
	const session = makeSession();
	const url = new URL(buildEndpoint(session));
	assert.equal(url.hostname, "edge-chat.facebook.com");
	assert.equal(url.pathname, "/chat");
	assert.equal(url.searchParams.get("region"), "prn");
	assert.match(url.searchParams.get("sid") || "", /^\d+$/);
	assert.match(url.searchParams.get("cid") || "", /^[0-9a-f-]{36}$/i);

	session.mqttEndpoint = "wss://edge-chat.facebook.com/chat?region=PRN";
	const url2 = new URL(buildEndpoint(session));
	assert.ok(url2.searchParams.get("sid"));
	assert.ok(url2.searchParams.get("cid"));
});

test("mqtt: sync queue payload shape", () => {
	const session = makeSession();
	assert.deepEqual(buildSyncQueuePayload(session, "777"), {
		sync_api_version: 10,
		max_deltas_able_to_process: 1000,
		delta_batch_size: 500,
		encoding: "JSON",
		entity_fbid: "111",
		initial_titan_sequence_id: "777",
		device_params: null
	});
	assert.ok(SUBSCRIBE_TOPICS.includes("/t_ms"));
	assert.ok(SUBSCRIBE_TOPICS.includes("/orca_presence"));
});

test("mqtt: connack refusal classification", () => {
	assert.equal(classifyMqttError({ returnCode: 5, message: "Connection refused: Not authorized" }).class, "auth");
	assert.equal(classifyMqttError({ code: 4, message: "Connection refused: Bad user name or password" }).class, "auth");
	assert.equal(classifyMqttError({ returnCode: 3, message: "Connection refused: Server unavailable" }).class, "network");
	const authErr = new Error("Session not accepted (logged out or cookie expired)");
	authErr.zkErrorClass = "auth";
	assert.equal(classifyMqttError(authErr).class, "auth");
});

// ---------------- MQTT listener flow ----------------

function makeFakeMqtt({ tmsPayload = { deltas: [] }, connack = 0, errorOnConnect = null } = {}) {
	const state = { connects: [], publishes: [], order: [], clients: [] };
	const mqttConnect = (url, opts) => {
		state.connects.push({ url: String(url), opts });
		state.order.push("connect");
		const client = new EventEmitter();
		client.connected = false;
		client.subscribe = (topics, cb) => {
			state.order.push("subscribe");
			if (cb) cb(null, (topics || []).map((t) => ({ topic: t, qos: 0 })));
		};
		client.publish = (topic, payload, opts2, cb) => {
			if (typeof opts2 === "function") cb = opts2;
			state.publishes.push({ topic, payload: String(payload), opts: opts2 });
			state.order.push(`publish:${topic}`);
			if (cb) cb(null);
		};
		client.end = (force, cb) => {
			if (typeof force === "function") cb = force;
			client.connected = false;
			if (cb) cb();
		};
		state.clients.push(client);
		setImmediate(() => {
			if (errorOnConnect) {
				client.emit("error", errorOnConnect);
				return;
			}
			client.connected = true;
			client.emit("connect", { returnCode: connack, sessionPresent: false });
			if (tmsPayload !== null) {
				setTimeout(() => client.emit("message", "/t_ms", Buffer.from(JSON.stringify(tmsPayload))), 5);
			}
		});
		return client;
	};
	return { mqttConnect, state };
}

test("mqtt: seq resolves before connect; sync queue published qos1; /t_ms without deltas is healthy", async () => {
	const session = makeSession();
	const order = [];
	const logs = [];
	const graphql = {
		getSeqID: async () => {
			order.push("getSeqID");
			return "777";
		}
	};
	const fake = makeFakeMqtt({ tmsPayload: { syncToken: "tok", firstDeltaSeqId: "778" } });
	const origConnect = fake.mqttConnect;
	const mqttConnect = (url, opts) => {
		order.push("connect");
		return origConnect(url, opts);
	};
	const listener = createMqttListener(session, graphql, { mqttConnect, log: (l) => logs.push(l) });
	const signals = [];
	listener.listen((err, event) => signals.push(err || event));
	await sleep(60);

	assert.ok(order.indexOf("getSeqID") < order.indexOf("connect"), `seq before connect: ${order.join(",")}`);
	const connectArgs = fake.state.connects[0];
	const url = new URL(connectArgs.url);
	assert.ok(url.searchParams.get("cid"), "cid present");
	assert.equal(url.searchParams.get("region"), "prn");
	const username = JSON.parse(connectArgs.opts.username);
	assert.equal(username.u, "111");
	assert.equal(typeof username.s, "number");
	assert.match(username.d, /^[0-9a-f-]{36}$/i);
	// v2.9.85: gateway CONNECT shape — MQIsdp/3, no password
	// field, numeric aid, no username `a` (UA is a WS header).
	assert.equal(connectArgs.opts.protocolId, "MQIsdp");
	assert.equal(connectArgs.opts.protocolVersion, 3);
	assert.equal("password" in connectArgs.opts, false);
	assert.equal(username.aid, 219994525426954);
	assert.equal("a" in username, false);
	assert.equal(connectArgs.opts.wsOptions.headers["User-Agent"], "ZKTestAgent/1.0");
	assert.match(connectArgs.opts.wsOptions.headers.Cookie, /c_user=111/);
	assert.equal(connectArgs.opts.wsOptions.headers.Host, "edge-chat.facebook.com");
	assert.equal(connectArgs.opts.wsOptions.protocolVersion, 13);

	const sync = fake.state.publishes.find((p) => p.topic === "/messenger_sync_create_queue");
	assert.ok(sync, "sync queue published");
	assert.equal(sync.opts.qos, 1);
	assert.equal(JSON.parse(sync.payload).initial_titan_sequence_id, "777");
	assert.ok(fake.state.publishes.some((p) => p.topic === "/foreground_state"));
	assert.ok(fake.state.publishes.some((p) => p.topic === "/set_client_settings"));

	assert.ok(signals.some((s) => s && s.type === "ready"), `ready signalled: ${JSON.stringify(signals)}`);
	assert.equal(listener.isConnected(), true);
	assert.ok(logs.some((l) => l.includes("step=connack") && l.includes("returnCode=0")), logs.join("\n"));
	assert.ok(logs.some((l) => l.includes("step=sync-queue ok=yes")), logs.join("\n"));
	assert.ok(logs.some((l) => l.includes("step=t_ms ok=yes")), logs.join("\n"));
	assert.ok(!logs.join("\n").includes("SECRET_XS_VALUE"));
	await listener.stopListeningAsync();
});

test("mqtt: getSeqID auth failure surfaces account_inactive without connecting", async () => {
	const session = makeSession();
	const logs = [];
	const authErr = new Error("Session not accepted (logged out or cookie expired)");
	authErr.zkErrorClass = "auth";
	authErr.code = 1357004;
	authErr.statusCode = 200;
	authErr.zkDiag = { step: "batch", httpStatus: 200, fbCode: 1357004, shape: "array[2] o0=yes data=no threads=no seq=no", dtsgFound: true };
	const graphql = { getSeqID: async () => { throw authErr; } };
	const fake = makeFakeMqtt();
	const listener = createMqttListener(session, graphql, { mqttConnect: fake.mqttConnect, log: (l) => logs.push(l) });
	const signals = [];
	listener.listen((err, event) => signals.push(err || event));
	await sleep(40);
	assert.equal(fake.state.connects.length, 0, "no MQTT connect on session-dead seq failure");
	assert.ok(signals.some((s) => s && s.type === "account_inactive" && s.reason === "not_logged_in"), JSON.stringify(signals));
	assert.ok(logs.some((l) => l.includes("step=getSeqID ok=no class=auth") && l.includes("fbCode=1357004")), logs.join("\n"));
	await listener.stopListeningAsync();
});

test("mqtt: connack refusal (not authorized) classifies session-dead", async () => {
	const session = makeSession();
	const graphql = { getSeqID: async () => "777" };
	const fake = makeFakeMqtt({ connack: 5 });
	const listener = createMqttListener(session, graphql, { mqttConnect: fake.mqttConnect, log: () => {} });
	const signals = [];
	listener.listen((err, event) => signals.push(err || event));
	await sleep(40);
	assert.ok(signals.some((s) => s && s.type === "account_inactive"), JSON.stringify(signals));
	assert.ok(!signals.some((s) => s && s.type === "stop_listen"), JSON.stringify(signals));
	await listener.stopListeningAsync();
});

test("mqtt: missing /t_ms sync times out as network with diagnostics", async () => {
	const session = makeSession();
	const logs = [];
	const graphql = { getSeqID: async () => "777" };
	const fake = makeFakeMqtt({ tmsPayload: null });
	const listener = createMqttListener(session, graphql, {
		mqttConnect: fake.mqttConnect,
		log: (l) => logs.push(l),
		tmsTimeoutMs: 40
	});
	const signals = [];
	listener.listen((err, event) => signals.push(err || event));
	await sleep(120);
	assert.ok(signals.some((s) => s && s.type === "stop_listen"), JSON.stringify(signals));
	assert.ok(logs.some((l) => l.includes("step=t_ms ok=no")), logs.join("\n"));
	await listener.stopListeningAsync();
});
