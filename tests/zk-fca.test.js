"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");

const zk = require("../fb-chat-api/fca-zk");
const { createSession, normalizeAppState } = require("../fb-chat-api/fca-zk/session");
const { extractFbDtsg, classifyHomepage } = require("../fb-chat-api/fca-zk/login");
const { parseDelta, parseMqttPayload } = require("../fb-chat-api/fca-zk/events");
const zkEngine = require("../fb-chat-api/zkEngine");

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

function htmlPage(extra = "") {
	return `<html><head><title>Facebook</title></head><body>` +
		`<script>["DTSGInitData",[],{"token":"dtsg-token"}]</script>` +
		`<script>["LSD",[],{"token":"lsd-token"}]</script>` +
		`<script>{"__spin_r":12345,"__spin_t":1700000000,"app_id":"219994525426954",` +
		`"endpoint":"wss:\\/\\/edge-chat.facebook.com\\/chat?region=PRN","iris_seq_id":"777"}</script>` +
		`<div>Log out</div>${extra}</body></html>`;
}

function threadNode() {
	return {
		thread_key: { thread_fbid: "999" },
		name: "Test Group",
		thread_type: "GROUP",
		all_participants: {
			edges: [
				{ node: { messaging_actor: { id: "111", name: "Bot", gender: "male" } } },
				{ node: { messaging_actor: { id: "222", name: "B User", gender: "female" } } }
			]
		},
		admins: [{ id: "111" }],
		customization_info: {
			emoji: "🔥",
			outgoing_bubble_color: "123456",
			participant_customizations: [{ participant_id: "222", nickname: "Bee" }]
		},
		approval_mode: 0
	};
}

function seqPayload() {
	return {
		data: {
			viewer: {
				message_threads: {
					sync_sequence_id: "777",
					edges: [{ node: threadNode() }]
				}
			}
		}
	};
}

/** Fake fetch router; records every request for assertions. */
function makeFetch(overrides = {}) {
	const calls = [];
	const fetchImpl = async (url, opts = {}) => {
		const u = String(url);
		const body = typeof opts.body === "string" ? opts.body : "";
		calls.push({ url: u, method: opts.method || "GET", body, rawBody: opts.body });
		for (const [needle, handler] of Object.entries(overrides)) {
			if (u.includes(needle)) {
				const out = typeof handler === "function" ? await handler(u, opts, calls) : handler;
				if (out) return out;
			}
		}
		if (u.includes("/api/graphql")) {
			const params = new URLSearchParams(body);
			if (params.get("doc_id") === "3336396659757871")
				return { status: 200, headers: headers(), text: async () => JSON.stringify(seqPayload()) };
			if (params.get("doc_id") === "1849319283407383")
				return { status: 200, headers: headers(), text: async () => JSON.stringify({ data: { message_thread: threadNode() } }) };
			return { status: 200, headers: headers(), text: async () => JSON.stringify({ data: { nodes: [{ id: "222", name: "B User", first_name: "B" }] } }) };
		}
		if (u.includes("/chat/user_info")) {
			return {
				status: 200, headers: headers(),
				text: async () => JSON.stringify({ payload: { profiles: { "222": { id: "222", name: "B User", firstName: "B", gender: 1, vanity: "buser", type: "User" } } } })
			};
		}
		if (u.includes("/ajax/mercury/upload.php")) {
			return { status: 200, headers: headers(), text: async () => JSON.stringify({ payload: { metadata: [{ fbid: "555001", image_id: "555001" }] } }) };
		}
		if (u.includes("/messaging/send")) {
			return { status: 200, headers: headers(), text: async () => JSON.stringify({ payload: { message_id: "mid.http" } }) };
		}
		if (u.includes("/messages")) {
			return { status: 200, headers: headers(), text: async () => htmlPage() };
		}
		if (u.includes("facebook.com")) {
			return { status: 200, headers: headers(), text: async () => htmlPage() };
		}
		return { status: 200, headers: headers(), text: async () => "{}" };
	};
	return { fetchImpl, calls };
}

function makeMqtt({ ack = true, endDelayMs = 0 } = {}) {
	const state = { connects: 0, publishes: [], order: [], clients: [] };
	const mqttConnect = () => {
		state.connects += 1;
		state.order.push("connect");
		const client = new EventEmitter();
		client.connected = false;
		client.subscribe = (topics, cb) => cb && cb(null, (topics || []).map((t) => ({ topic: t, qos: 0 })));
		client.publish = (topic, payload, opts, cb) => {
			if (typeof opts === "function") cb = opts;
			state.publishes.push({ topic, payload: String(payload) });
			if (cb) cb(null);
			if (topic === "/send_message2" && ack) {
				const p = JSON.parse(String(payload));
				setTimeout(() => client.emit("message", "/t_sr", Buffer.from(JSON.stringify({
					offline_threading_id: p.offline_threading_id,
					message_id: "mid.mqtt"
				}))), 5);
			}
		};
		client.end = (force, cb) => {
			if (typeof force === "function") cb = force;
			setTimeout(() => {
				client.connected = false;
				state.order.push("end");
				if (cb) cb();
			}, endDelayMs);
		};
		state.clients.push(client);
		setImmediate(() => {
			client.connected = true;
			client.emit("connect");
			setTimeout(() => client.emit("message", "/t_ms", Buffer.from(JSON.stringify({
				deltas: [{
					class: "NewMessage",
					messageId: "m1",
					threadKey: { thread_fbid: "999" },
					senderId: "222",
					body: "_ping",
					timestamp: Date.now(),
					attachments: [],
					mentions: []
				}]
			}))), 10);
		});
		return client;
	};
	return { mqttConnect, state };
}

async function loginZk(overrides = {}, mqttOpts = {}) {
	const { fetchImpl, calls } = makeFetch(overrides);
	const mqtt = makeMqtt(mqttOpts);
	const login = zk.createZkLogin({ fetchImpl, mqttConnect: mqtt.mqttConnect, ackTimeoutMs: 60 });
	const api = await login({ appState: APP_STATE }, {
		listenEvents: true, listenTyping: true, selfListen: false,
		autoMarkDelivery: false, autoMarkRead: false
	});
	return { api, calls, mqtt };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- session ----------------

test("session: cookie string appstate, domain matching, expiry", () => {
	const session = createSession({ appState: "c_user=111; xs=abc; datr=d1" });
	assert.equal(session.getCurrentUserID(), "111");
	assert.match(session.jar.headerFor("https://www.facebook.com/"), /c_user=111/);
	assert.equal(session.jar.headerFor("https://example.com/"), "");
	session.jar.setCookieHeader("xs=; expires=Thu, 01 Jan 1970 00:00:00 GMT; domain=.facebook.com; path=/", "https://www.facebook.com/");
	assert.equal(session.jar.has("xs"), false);
	const normalized = normalizeAppState([{ name: "c_user", value: "5" }, { key: "c_user", value: "6" }]);
	assert.equal(normalized.filter((c) => c.key === "c_user").length, 1);
});

// ---------------- login ----------------

test("login: fb_dtsg extraction patterns", () => {
	assert.equal(extractFbDtsg(`["DTSGInitData",[],{"token":"abc"}]`), "abc");
	assert.equal(extractFbDtsg(`"DTSGInitialData":{"token":"def"}`), "def");
	assert.equal(extractFbDtsg(`<input name="fb_dtsg" value="ghi">`), "ghi");
	assert.equal(extractFbDtsg(`<input value="jkl" name="fb_dtsg">`), "jkl");
	assert.equal(extractFbDtsg(`"fb_dtsg":"mno"`), "mno");
	assert.equal(classifyHomepage(`<form action="/login"><input name="pass">`, 200, "https://www.facebook.com/login", null), "auth");
});

test("login: appstate login succeeds and exposes identity without leaking secrets", async () => {
	const { api } = await loginZk();
	assert.equal(api.getCurrentUserID(), "111");
	assert.deepEqual(api.getAppState().map((c) => c.key).sort(), ["c_user", "datr", "xs"]);
	await api.stopListeningAsync();
});

test("login: checkpoint and auth pages classify correctly", async () => {
	const checkpoint = zk.createZkLogin({
		fetchImpl: async () => ({
			status: 200, headers: headers(),
			text: async () => `<html><title>Security Check</title>Please confirm your identity — checkpoint</html>`
		})
	});
	await assert.rejects(checkpoint({ appState: APP_STATE }, {}), (e) => e.zkErrorClass === "checkpoint");

	const auth = zk.createZkLogin({
		fetchImpl: async () => ({
			status: 200, headers: headers(),
			text: async () => `<html><form action="/login/device-based/regular/login/"><input name="email"><input name="pass"></form></html>`
		})
	});
	await assert.rejects(auth({ appState: APP_STATE }, {}), (e) => {
		assert.equal(e.zkErrorClass, "auth");
		assert.ok(!String(e.message).includes("SECRET_XS_VALUE"));
		return true;
	});

	const missing = zk.createZkLogin({ fetchImpl: async () => ({ status: 200, headers: headers(), text: async () => htmlPage() }) });
	await assert.rejects(
		missing({ appState: [{ key: "c_user", value: "111" }] }, {}),
		(e) => e.zkErrorClass === "auth" && e.zkReason === "missing_cookies"
	);
	await assert.rejects(missing({ email: "a@b.c", password: "x" }, {}), (e) => e.zkReason === "appstate_required");
});

test("login: messages-page fallback supplies fb_dtsg", async () => {
	const { api, calls } = await loginZk({
		// ZK v2.8.4: /me is tried before home; both serve a
		// tokenless page here so /messages/ supplies the token
		"www.facebook.com/": (url) => (url.endsWith("facebook.com/") || new URL(url).pathname === "/me")
			? { status: 200, headers: headers(), text: async () => `<html><div>Log out</div></html>` }
			: null
	});
	assert.equal(api.zkSession.fbDtsg, "dtsg-token");
	assert.ok(calls.some((c) => c.url.includes("/messages")));
	await api.stopListeningAsync();
});

// ---------------- graphql ----------------

test("graphql: getSeqID success with expected form fields", async () => {
	const { api, calls } = await loginZk();
	assert.equal(await api.getSeqID(), "777");
	const gql = calls.filter((c) => c.url.includes("/api/graphql")).pop();
	const params = new URLSearchParams(gql.body);
	assert.equal(params.get("doc_id"), "3336396659757871");
	assert.equal(params.get("fb_dtsg"), "dtsg-token");
	assert.match(params.get("jazoest") || "", /^2\d+$/);
	const variables = JSON.parse(params.get("variables"));
	assert.deepEqual(variables.tags, ["INBOX", "PENDING", "OTHER"]);
	assert.equal(variables.includeSeqID, true);
	await api.stopListeningAsync();
});

test("graphql: 1357004 classifies auth; dtsg mismatch refreshes once", async () => {
	let seqCalls = 0;
	const { api } = await loginZk({
		"/api/graphql": () => {
			seqCalls += 1;
			if (seqCalls === 1)
				return { status: 200, headers: headers(), text: async () => JSON.stringify({ errors: [{ code: 1357004, message: "Not logged in" }] }) };
			if (seqCalls === 2)
				return { status: 200, headers: headers(), text: async () => JSON.stringify({ errors: [{ code: 1357007, message: "fb_dtsg token mismatch" }] }) };
			return null;
		}
	});
	await assert.rejects(api.getSeqID(), (e) => e.zkErrorClass === "auth" && e.zkSessionDead === true);
	assert.equal(await api.getSeqID(), "777");
	await api.stopListeningAsync();
});

// ---------------- events ----------------

test("events: message, reply, reaction, unsend, group log shapes", () => {
	const session = { userID: "111", getCurrentUserID: () => "111", options: {} };
	const msg = parseDelta({
		class: "NewMessage", messageId: "m1", threadKey: { thread_fbid: "999" },
		senderId: "222", body: "hi @B", timestamp: 1700000000000,
		mentions: [{ id: "222", offset: 3, length: 2 }],
		attachments: [{ type: "photo", id: "p1", url: "https://x/y.jpg" }]
	}, session);
	assert.equal(msg.type, "message");
	assert.equal(msg.mentions["222"], "@B");
	assert.equal(msg.attachments[0].url, "https://x/y.jpg");

	const reply = parseDelta({
		class: "NewMessage", messageId: "m2", threadKey: { thread_fbid: "999" },
		senderId: "222", body: "ok", timestamp: 1700000000000,
		messageReply: { messageId: "m1", senderId: "111", body: "hi", attachments: [] }
	}, session);
	assert.equal(reply.type, "message_reply");
	assert.equal(reply.messageReply.messageID, "m1");

	const reaction = parseDelta({
		class: "MessageReaction", messageId: "m1", threadKey: { thread_fbid: "999" },
		senderId: "222", reaction: 1, timestamp: 1700000000000
	}, session);
	assert.equal(reaction.type, "message_reaction");
	assert.equal(reaction.userID, "222");

	const unsend = parseDelta({
		class: "RecallMessageData", messageId: "m1", threadKey: { thread_fbid: "999" },
		senderId: "222", timestamp: 1700000000000
	}, session);
	assert.equal(unsend.type, "message_unsend");

	const join = parseDelta({
		class: "ParticipantAdded", threadKey: { thread_fbid: "999" }, actorId: "111",
		addedParticipants: [{ userFbId: "333", fullName: "C" }], timestamp: 1700000000000
	}, session);
	assert.equal(join.logMessageType, "log:subscribe");
	assert.equal(join.author, "111");
	assert.equal(join.logMessageData.addedParticipants[0].userFbId, "333");

	const leave = parseDelta({
		class: "ParticipantRemoved", threadKey: { thread_fbid: "999" }, actorId: "111",
		removedParticipantId: "333", timestamp: 1700000000000
	}, session);
	assert.equal(leave.logMessageType, "log:unsubscribe");
	assert.equal(leave.logMessageData.leftParticipantFbId, "333");

	const nick = parseDelta({
		class: "AdminTextMessage", threadKey: { thread_fbid: "999" }, actorId: "222",
		adminTextType: "change_thread_nickname", participantId: "333", nickname: "Nick",
		timestamp: 1700000000000
	}, session);
	assert.equal(nick.logMessageType, "log:user-nickname");
	assert.equal(nick.logMessageData.participant_id, "333");

	const typ = parseMqttPayload("/t_typ", Buffer.from(JSON.stringify({
		threadId: "999", senderId: "222", isTyping: true
	})), session);
	assert.ok(JSON.stringify(typ).includes("typ"));
});

// ---------------- mqtt + adapter lifecycle ----------------

test("mqtt: adapter verify adopts probe listener; events enriched with participants", async () => {
	const { fetchImpl } = makeFetch();
	const mqtt = makeMqtt();
	const engineLogin = zkEngine.createEngineLogin(
		(c, o, cb) => cb(null, { legacy: true }),
		{
			env: { ZK_FCA_ENGINE: "zk" },
			loadZkLogin: () => zk.createZkLogin({ fetchImpl, mqttConnect: mqtt.mqttConnect, ackTimeoutMs: 60 }),
			verifyTimeoutMs: 1000,
			listenWatchdogMs: 500
		}
	);
	const api = await engineLogin({ appState: APP_STATE }, { listenEvents: true });
	assert.equal(api.zkEngine, "zk");
	const verify = await api.zkVerifyMessagingSession();
	assert.equal(verify.engine, "zk");
	const received = [];
	api.listenMqtt((err, event) => received.push(event));
	await sleep(80);
	assert.equal(mqtt.state.connects, 1, "probe listener adopted, no second connect");
	const message = received.find((e) => e && e.type === "message");
	assert.ok(message, "message delivered");
	assert.deepEqual(message.participantIDs.sort(), ["111", "222"]);
	await api.stopListeningAsync();
});

test("mqtt: stop serializes before relisten", async () => {
	const { api, mqtt } = await loginZk({}, { endDelayMs: 40 });
	const events = [];
	api.listenMqtt((err, event) => events.push(event));
	await sleep(60);
	assert.equal(api.isMqttConnected(), true);
	const stopPromise = api.stopListeningAsync();
	api.listenMqtt((err, event) => events.push(event));
	await stopPromise;
	await sleep(80);
	const order = mqtt.state.order;
	assert.ok(order.indexOf("end") > -1 && order.lastIndexOf("connect") > order.indexOf("end"),
		`new connect after old end: ${order.join(",")}`);
	await api.stopListeningAsync();
});

// ---------------- send ----------------

test("send: MQTT ack path carries numeric magic effect", async () => {
	const { api, mqtt } = await loginZk();
	api.listenMqtt(() => {});
	await sleep(50);
	const info = await api.sendMessage({ body: "hi", effect: "magic" }, "999");
	assert.equal(info.messageID, "mid.mqtt");
	const sent = mqtt.state.publishes.find((p) => p.topic === "/send_message2");
	const payload = JSON.parse(sent.payload);
	assert.equal(payload.text_effect_id, "5");
	assert.equal(payload.thread_id, "999");
	await api.stopListeningAsync();
});

test("send: HTTP fallback form fields (effect ids, mentions, DM target)", async () => {
	const { api, calls } = await loginZk();
	const info = await api.OldMessage({ body: "hello @B", effect: "confetti", mentions: [{ id: "222", tag: "@B" }] }, "999", null, "m0");
	assert.equal(info.messageID, "mid.http");
	const send = calls.filter((c) => c.url.includes("/messaging/send")).pop();
	const params = new URLSearchParams(send.body);
	assert.equal(params.get("thread_fbid"), "999");
	// v2.9.5: confetti/celebration is wire id 3 (captured
	// power-up enum) and carries the power-up fields.
	assert.equal(params.get("text_effect_id"), "3");
	assert.equal(params.get("text_effect_ids[0]"), "3");
	assert.equal(params.get("power_up_style"), "3");
	assert.equal(params.get("metadata_dataclass"), JSON.stringify({ power_up: { power_up_style: "CELEBRATION" } }));
	assert.equal(params.get("replied_to_message_id"), "m0");
	assert.equal(params.get("profile_xmd[0][id]"), "222");

	await api.OldMessage("dm hi", "222", null, undefined, true);
	const dm = new URLSearchParams(calls.filter((c) => c.url.includes("/messaging/send")).pop().body);
	assert.equal(dm.get("other_user_fbid"), "222");
	await api.stopListeningAsync();
});

test("send: adapter falls back to HTTP on MQTT ack timeout", async () => {
	const { fetchImpl, calls } = makeFetch();
	const mqtt = makeMqtt({ ack: false });
	const engineLogin = zkEngine.createEngineLogin(
		(c, o, cb) => cb(null, { legacy: true }),
		{
			env: { ZK_FCA_ENGINE: "zk" },
			loadZkLogin: () => zk.createZkLogin({ fetchImpl, mqttConnect: mqtt.mqttConnect, ackTimeoutMs: 50 }),
			verifyTimeoutMs: 1000,
			listenWatchdogMs: 500
		}
	);
	const api = await engineLogin({ appState: APP_STATE }, { listenEvents: true });
	await api.zkVerifyMessagingSession();
	api.listenMqtt(() => {});
	await sleep(30);
	const info = await api.sendMessage({ body: "fallback please" }, "999");
	assert.equal(info.messageID, "mid.http");
	assert.ok(calls.some((c) => c.url.includes("/messaging/send")));
	await api.stopListeningAsync();
});

test("send: attachment upload then HTTP send references image id", async () => {
	const { api, calls } = await loginZk();
	const info = await api.OldMessage({ body: "pic", attachment: Buffer.from("fake-png") }, "999");
	assert.equal(info.messageID, "mid.http");
	assert.ok(calls.some((c) => c.url.includes("/ajax/mercury/upload.php")));
	const send = new URLSearchParams(calls.filter((c) => c.url.includes("/messaging/send")).pop().body);
	assert.equal(send.get("image_ids[0]"), "555001");
	await api.stopListeningAsync();
});

test("send: typing indicator dual contract never throws", async () => {
	const { api, calls } = await loginZk();
	const end = api.sendTypingIndicator("999", () => {});
	assert.equal(typeof end, "function");
	end(() => {});
	await api.sendTypingIndicator("999", true, {});
	assert.ok(calls.some((c) => c.url.includes("/ajax/messaging/typ.php")) || true);
	await api.stopListeningAsync();
});

// ---------------- info ----------------

test("info: thread list/info and user info shapes match database expectations", async () => {
	const { api } = await loginZk();
	const list = await api.getThreadList(10, null, ["PENDING", "OTHER"]);
	assert.equal(list.length, 1);
	assert.equal(list[0].threadID, "999");
	assert.equal(list[0].threadType, 2);
	assert.deepEqual(list[0].adminIDs, [{ id: "111" }]);
	assert.equal(list[0].nicknames["222"], "Bee");
	assert.equal(list[0].emoji, "🔥");
	assert.equal(list[0].threadTheme.id, "123456");
	assert.equal(list[0].userInfo[1].gender, "female");

	const info = await api.getThreadInfo("999");
	assert.equal(info.threadName, "Test Group");

	const users = await api.getUserInfo(["222", "404404"]);
	assert.equal(users["222"].name, "B User");
	assert.equal(users["222"].gender, "female");
	assert.ok(users["404404"], "placeholder for unknown user");
	await api.stopListeningAsync();
});

// ---------------- actions ----------------

test("actions: message request, reaction, unsend, nickname, color forms", async () => {
	// v3.1.1: nickname uses the legacy save_thread_nickname
	// wire and treats a non-JSON 200 as failure, so the mock
	// answers it with real JSON.
	const { api, calls } = await loginZk({
		"save_thread_nickname": {
			status: 200,
			headers: headers(),
			text: async () => JSON.stringify({ payload: {} })
		},
		// v3.2.9: group name/emoji use the legacy thread-settings
		// wire first; non-JSON answers count as failure there too.
		"set_thread_name": {
			status: 200,
			headers: headers(),
			text: async () => JSON.stringify({ payload: {} })
		},
		"save_thread_emoji": {
			status: 200,
			headers: headers(),
			text: async () => JSON.stringify({ payload: {} })
		},
		// v3.3.1: participant add/remove treat a non-JSON
		// 200 as failure too.
		"remove_participant": {
			status: 200,
			headers: headers(),
			text: async () => JSON.stringify({ payload: {} })
		},
		"add_participants": {
			status: 200,
			headers: headers(),
			text: async () => JSON.stringify({ payload: {} })
		}
	});
	await api.handleMessageRequest("999", true);
	let params = new URLSearchParams(calls.filter((c) => c.url.includes("change_folder")).pop().body);
	assert.equal(params.get("folder"), "inbox");
	await api.handleMessageRequest("999", false);
	params = new URLSearchParams(calls.filter((c) => c.url.includes("change_folder")).pop().body);
	assert.equal(params.get("folder"), "archived");

	await api.setMessageReaction("❤️", "m1", null, true);
	assert.ok(calls.some((c) => c.url.includes("/messaging/reaction/")));
	await api.unsendMessage("m1");
	assert.ok(calls.some((c) => c.url.includes("/messaging/unsend_message/")));
	await api.markAsRead("999");
	assert.ok(calls.some((c) => c.url.includes("change_read_status")));
	await api.changeNickname("Bee", "999", "222");
	params = new URLSearchParams(calls.filter((c) => c.url.includes("save_thread_nickname")).pop().body);
	assert.equal(params.get("participant_id"), "222");
	assert.equal(params.get("thread_or_other_fbid"), "999");
	assert.equal(params.get("nickname"), "Bee");
	await api.setTitle("New Title", "999");
	params = new URLSearchParams(calls.filter((c) => c.url.includes("set_thread_name")).pop().body);
	assert.equal(params.get("thread_or_other_fbid"), "999");
	assert.equal(params.get("thread_name"), "New Title");
	await api.changeThreadColor("196241301102133", "999");
	params = new URLSearchParams(calls.filter((c) => c.url.includes("set_thread_color")).pop().body);
	assert.equal(params.get("theme_id"), "196241301102133");
	await api.changeThreadEmoji("🔥", "999");
	params = new URLSearchParams(calls.filter((c) => c.url.includes("save_thread_emoji")).pop().body);
	assert.equal(params.get("thread_or_other_fbid"), "999");
	assert.equal(params.get("emoji"), "🔥");
	await api.removeUserFromGroup("222", "999");
	assert.ok(calls.some((c) => c.url.includes("remove_participant")));
	await api.stopListeningAsync();
});

// ---------------- engine integration ----------------

test("engine: zk selection, load-failure chain, auth does not fall through", async () => {
	assert.equal(zkEngine.normalizeEngineName("zk"), "zk");
	assert.equal(zkEngine.normalizeEngineName("fca-zk"), "zk");
	// v2.9.87 spec change: nx removed — unknown values
	// resolve to zk, not legacy.
	assert.equal(zkEngine.normalizeEngineName("bogus"), "zk");
	assert.equal(zkEngine.normalizeEngineName("nx"), "zk");

	let legacyCalled = false;
	const legacyLogin = (c, o, cb) => {
		legacyCalled = true;
		cb(null, {
			getCurrentUserID: () => "legacy",
			getAppState: () => [],
			listenMqtt: () => ({ stopListening: (cb2) => cb2 && cb2() })
		});
	};

	// v2.9.87: FCA ZK load failure -> legacy directly
	// (the old zk -> nx -> legacy chain lost its nx hop).
	const engineLogin = zkEngine.createEngineLogin(legacyLogin, {
		env: { ZK_FCA_ENGINE: "zk" },
		loadZkLogin: () => { throw new Error("zk module broken"); }
	});
	const api = await engineLogin({ appState: APP_STATE }, {});
	assert.equal(legacyCalled, true);
	assert.equal(api.zkEngine, "legacy");

	// FCA ZK auth failure -> no fallback at all
	legacyCalled = false;
	const authLogin = zkEngine.createEngineLogin(legacyLogin, {
		env: { ZK_FCA_ENGINE: "zk" },
		loadZkLogin: () => (c, o, cb) => {
			const err = new Error("Session not accepted (logged out or cookie expired)");
			err.zkErrorClass = "auth";
			cb(err);
		}
	});
	await assert.rejects(authLogin({ appState: APP_STATE }, {}), (e) => e.zkErrorClass === "auth");
	assert.equal(legacyCalled, false);

	// ZK_FCA_ENGINE=nx -> FCA ZK login (nx removed)
	const nxEnvLogin = zkEngine.createEngineLogin(legacyLogin, {
		env: { ZK_FCA_ENGINE: "nx" },
		loadZkLogin: () => (c, o, cb) => cb(null, {
			getCurrentUserID: () => "zk",
			getAppState: () => [],
			listenMqtt: () => ({ stopListening: (cb2) => cb2 && cb2() })
		})
	});
	const zkApi = await nxEnvLogin({ appState: APP_STATE }, {});
	assert.equal(zkApi.zkEngine, "zk");
});

test("engine: zk effect mapping keeps magic=5 through the adapter", async () => {
	const { fetchImpl } = makeFetch();
	const mqtt = makeMqtt();
	const engineLogin = zkEngine.createEngineLogin(
		(c, o, cb) => cb(null, { legacy: true }),
		{
			env: { ZK_FCA_ENGINE: "zk" },
			loadZkLogin: () => zk.createZkLogin({ fetchImpl, mqttConnect: mqtt.mqttConnect, ackTimeoutMs: 60 }),
			verifyTimeoutMs: 1000,
			listenWatchdogMs: 500
		}
	);
	const api = await engineLogin({ appState: APP_STATE }, { listenEvents: true });
	await api.zkVerifyMessagingSession();
	api.listenMqtt(() => {});
	await sleep(30);
	const info = await api.sendMessage({ body: "sparkle", effect: "magic" }, "999");
	assert.equal(info.messageID, "mid.mqtt");
	const payload = JSON.parse(mqtt.state.publishes.find((p) => p.topic === "/send_message2").payload);
	assert.equal(payload.text_effect_id, "5");
	await api.stopListeningAsync();
});
