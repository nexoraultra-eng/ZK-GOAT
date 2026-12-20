"use strict";

/**
 * ZK v2.9.86 — FCA ZK event threadID fix.
 *
 * Live failure being pinned (2026-12-20 19:09-19:26 +06, zk
 * engine): MQTT healthy, messages arrived with body/senderID/
 * messageID intact, but threadID="" on EVERY event, so the
 * handler's `if (!threadID) return;` dropped each message
 * before command resolution — zero CALL COMMAND, zero sends.
 *
 * Root cause: the real Mercury threadKey spells the group id
 * `threadFbId` and the 1:1 id `otherUserFbId`; FCA ZK's
 * extractThreadID only knew thread_fbid/threadFbid and
 * other_user_id/otherUserId. ClientPayload inner deltas
 * (replies/reactions/unsends) were also unhandled.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");

const events = require("../fb-chat-api/fca-zk/events");
const { createSession } = require("../fb-chat-api/fca-zk/session");
const { createMqttListener } = require("../fb-chat-api/fca-zk/mqtt");

const ADMIN = "61591196174982";
const BOT = "61597621354473";
const GROUP = "4752447851652499";

test("constants: v2.9.86", () => {
	assert.equal(require("../package.json").version, "2.9.89"); // v2.9.89 spec change: version bump (fca-zk workspace ^2.5.0 listing)
});

// ---------------- LS / delta fixtures ----------------

function newMessageDelta({ threadKey, body = "_up", messageId = "mid.1", actor = ADMIN }) {
	return {
		class: "NewMessage",
		body,
		messageMetadata: {
			threadKey,
			messageId,
			actorFbId: actor,
			timestamp: "1797770000000"
		}
	};
}

test("1:1 NewMessage: otherUserFbId becomes threadID, isGroup=false", () => {
	const ev = events.parseDelta(newMessageDelta({ threadKey: { otherUserFbId: ADMIN } }));
	assert.equal(ev.type, "message");
	assert.equal(ev.threadID, ADMIN);
	assert.equal(ev.senderID, ADMIN);
	assert.equal(ev.messageID, "mid.1");
	assert.equal(ev.body, "_up");
	assert.equal(ev.isGroup, false);
});

test("group NewMessage: threadFbId becomes threadID, isGroup=true", () => {
	const delta = newMessageDelta({ threadKey: { threadFbId: GROUP }, body: "!up" });
	delta.participants = [BOT, ADMIN, "100000000000001"];
	const ev = events.parseDelta(delta);
	assert.equal(ev.threadID, GROUP);
	assert.equal(ev.isGroup, true);
	assert.deepEqual(ev.participantIDs, [BOT, ADMIN, "100000000000001"]);
});

test("legacy thread_fbid spelling still accepted (compat)", () => {
	const ev = events.parseDelta(newMessageDelta({ threadKey: { thread_fbid: "999" } }));
	assert.equal(ev.threadID, "999");
	assert.equal(ev.isGroup, true);
});

test("threadKey at delta top level (threadFbId) also resolves", () => {
	const ev = events.parseDelta({
		class: "NewMessage",
		body: "hi",
		threadKey: { threadFbId: GROUP },
		messageId: "mid.9",
		actorFbId: ADMIN,
		timestamp: "1797770000000"
	});
	assert.equal(ev.threadID, GROUP);
});

function clientPayloadDelta(innerDeltas) {
	const payload = Array.from(JSON.stringify({ deltas: innerDeltas })).map((c) => c.charCodeAt(0));
	return { class: "ClientPayload", payload };
}

function tmsPayload(deltas) {
	return JSON.stringify({ deltas });
}

test("ClientPayload reply: message_reply carries group threadID + quoted message", () => {
	const inner = [
		{
			deltaMessageReply: {
				message: {
					body: "2",
					participants: [BOT, ADMIN],
					messageMetadata: {
						threadKey: { threadFbId: GROUP },
						messageId: "mid.3",
						actorFbId: ADMIN,
						timestamp: "1797770001000"
					}
				},
				repliedToMessage: {
					body: "pick one",
					messageMetadata: {
						threadKey: { threadFbId: GROUP },
						messageId: "mid.0",
						actorFbId: BOT,
						timestamp: "1797770000000"
					}
				}
			}
		}
	];
	const out = events.parseMqttPayload("/t_ms", tmsPayload([clientPayloadDelta(inner)]), null);
	assert.equal(out.length, 1);
	const ev = out[0];
	assert.equal(ev.type, "message_reply");
	assert.equal(ev.threadID, GROUP);
	assert.equal(ev.senderID, ADMIN);
	assert.equal(ev.messageID, "mid.3");
	assert.equal(ev.body, "2");
	assert.equal(ev.isGroup, true);
	assert.equal(ev.messageReply.messageID, "mid.0");
	assert.equal(ev.messageReply.senderID, BOT);
	assert.equal(ev.messageReply.body, "pick one");
	assert.equal(ev.messageReply.threadID, GROUP);
});

test("ClientPayload reply with only replyToMessageId keeps the id", () => {
	const inner = [
		{
			deltaMessageReply: {
				message: {
					body: "1",
					messageMetadata: {
						threadKey: { otherUserFbId: ADMIN },
						messageId: "mid.4",
						actorFbId: ADMIN,
						timestamp: "1797770001000"
					}
				},
				replyToMessageId: { id: "mid.00" }
			}
		}
	];
	const out = events.parseMqttPayload("/t_ms", tmsPayload([clientPayloadDelta(inner)]), null);
	assert.equal(out.length, 1);
	assert.equal(out[0].type, "message_reply");
	assert.equal(out[0].threadID, ADMIN);
	assert.equal(out[0].messageReply.messageID, "mid.00");
});

test("ClientPayload reaction + recall (1:1): threadID from otherUserFbId", () => {
	const inner = [
		{
			deltaMessageReaction: {
				threadKey: { otherUserFbId: ADMIN },
				messageId: "mid.5",
				reaction: "❤️",
				senderId: ADMIN,
				userId: ADMIN
			}
		},
		{
			deltaRecallMessageData: {
				threadKey: { otherUserFbId: ADMIN },
				messageID: "mid.6",
				senderID: ADMIN,
				timestamp: "1797770002000"
			}
		}
	];
	const out = events.parseMqttPayload("/t_ms", tmsPayload([clientPayloadDelta(inner)]), null);
	assert.equal(out.length, 2);
	assert.equal(out[0].type, "message_reaction");
	assert.equal(out[0].threadID, ADMIN);
	assert.equal(out[0].messageID, "mid.5");
	assert.equal(out[1].type, "message_unsend");
	assert.equal(out[1].threadID, ADMIN);
	assert.equal(out[1].messageID, "mid.6");
});

test("ClientPayload group reaction: threadID from threadFbId", () => {
	const inner = [
		{
			deltaMessageReaction: {
				threadKey: { threadFbId: GROUP },
				messageId: "mid.7",
				reaction: "👍",
				senderId: ADMIN,
				userId: ADMIN
			}
		}
	];
	const out = events.parseMqttPayload("/t_ms", tmsPayload([clientPayloadDelta(inner)]), null);
	assert.equal(out.length, 1);
	assert.equal(out[0].threadID, GROUP);
	assert.equal(out[0].isGroup, true);
});

// ---------------- MQTT routing log ----------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeSession() {
	const session = createSession({
		appState: [
			{ key: "c_user", value: BOT, domain: "facebook.com", path: "/" },
			{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
			{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" }
		],
		options: { userAgent: "ZKTestAgent/1.0" }
	});
	session.fbDtsg = "dtsg-token";
	session.lsd = "lsd-token";
	session.spinR = "12345";
	session.spinT = "1700000000";
	return session;
}

function makeFakeMqtt() {
	const state = { clients: [] };
	const mqttConnect = () => {
		const client = new EventEmitter();
		client.connected = false;
		client.subscribe = (topics, cb) => {
			if (cb) cb(null, (topics || []).map((t) => ({ topic: t, qos: 0 })));
		};
		client.publish = (topic, payload, opts, cb) => {
			if (typeof opts === "function") cb = opts;
			if (cb) cb(null);
		};
		client.end = (force, cb) => {
			if (typeof force === "function") cb = force;
			client.connected = false;
			if (cb) cb();
		};
		state.clients.push(client);
		setImmediate(() => {
			client.connected = true;
			client.emit("connect", { returnCode: 0, sessionPresent: false });
			setTimeout(() => client.emit("message", "/t_ms", Buffer.from(JSON.stringify({ deltas: [] }))), 5);
		});
		return client;
	};
	return { mqttConnect, state };
}

test("mqtt: event routing log — first 5 + every empty-thread event", async () => {
	const session = makeSession();
	const logs = [];
	const graphql = { getSeqID: async () => "777" };
	const fake = makeFakeMqtt();
	const listener = createMqttListener(session, graphql, {
		mqttConnect: fake.mqttConnect,
		log: (l) => logs.push(l)
	});
	const received = [];
	listener.listen((err, event) => {
		if (!err && event && event.type === "message") received.push(event);
	});
	await sleep(50);
	const client = fake.state.clients[0];
	assert.ok(client, "mqtt client created");

	const send = (delta) =>
		client.emit("message", "/t_ms", Buffer.from(tmsPayload([delta])));

	// 7 well-formed 1:1 messages.
	for (let i = 0; i < 7; i++) {
		send(newMessageDelta({ threadKey: { otherUserFbId: ADMIN }, body: `m${i}`, messageId: `mid.${i}` }));
	}
	// 1 message with no threadKey anywhere -> threadID "".
	send({
		class: "NewMessage",
		body: "orphan",
		messageMetadata: { messageId: "mid.x", actorFbId: ADMIN, timestamp: "1797770000000" }
	});
	await sleep(30);

	const eventLines = logs.filter((l) => l.includes("[FCA ZK] event thread="));
	const routed = eventLines.filter((l) => l.includes(`thread=${ADMIN}`));
	const empty = eventLines.filter((l) => l.includes("thread=EMPTY"));
	assert.equal(routed.length, 5, `first-5 throttle: ${eventLines.join(" | ")}`);
	assert.ok(routed.every((l) => l.includes(`sender=${ADMIN}`) && l.includes("type=message")));
	assert.equal(empty.length, 1, "empty-thread event always logged");

	assert.equal(received.length, 8);
	assert.ok(received.slice(0, 7).every((e) => e.threadID === ADMIN));
	assert.equal(received[7].threadID, "");

	await listener.stopListeningAsync();
});

// ---------------- handler-level dispatch ----------------

function installHandlerGlobals(logLines) {
	global.utils = {
		// Same semantics as utils.js getPrefix: per-thread
		// data.prefix wins, else the bot config prefix.
		getPrefix(threadID) {
			if (!threadID || isNaN(threadID)) throw new Error("threadID must be a number");
			let prefix = global.GoatBot.config.prefix;
			const threadData = global.db.allThreadData.find((t) => t.threadID == threadID);
			if (threadData) {
				if (threadData.data?.noPrefix === true || threadData.data?.prefix === "") return "";
				prefix = threadData.data.prefix || prefix;
			}
			return prefix;
		},
		removeHomeDir: (s) => String(s),
		getTime: () => "20/12/2026 19:22:24",
		getText: () => "",
		isNumber: (v) => typeof v === "number" && !Number.isNaN(v),
		log: {
			info: (head, msg) => logLines.push({ head, msg: String(msg) }),
			err: (head, msg) => logLines.push({ head, msg: String(msg), err: true })
		}
	};
	global.client = { countDown: {} };
	global.temp = { createThreadDataError: [] };

	const uptimeCalls = [];
	const uptimeCommand = {
		config: { name: "uptime", aliases: ["up"], role: 0, countDown: 0 },
		onStart: async ({ message, prefix, event }) => {
			uptimeCalls.push({ prefix, threadID: event.threadID });
			await message.reply("uptime-ok");
		}
	};
	global.GoatBot = {
		config: {
			prefix: "_",
			adminBot: [ADMIN],
			language: "en",
			database: { autoRefreshThreadInfoFirstTime: false },
			hideNotiMessage: {},
			adminOnly: { enable: false, ignoreCommand: [] }
		},
		configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
		commands: new Map([["uptime", uptimeCommand]]),
		aliases: new Map([["up", "uptime"]]),
		onChat: [],
		onEvent: [],
		eventCommands: new Map(),
		onReply: new Map(),
		onReaction: new Map()
	};
	global.db = {
		allThreadData: [
			{
				threadID: ADMIN,
				settings: {},
				data: {},
				adminIDs: [],
				banned: { status: false }
			},
			{
				threadID: GROUP,
				settings: {},
				data: { prefix: "!" },
				adminIDs: [],
				banned: { status: false }
			}
		],
		allUserData: [{ userID: ADMIN, name: "ZK Zihad", banned: { status: false } }],
		receivedTheFirstMessage: {}
	};
	return uptimeCalls;
}

function makeHandler() {
	const handlerEvents = require("../bot/handler/handlerEvents.js");
	return handlerEvents(
		{},
		null,
		null,
		null,
		null,
		{ create: async () => ({}) },
		{ create: async () => ({}), refreshInfo: async () => {} },
		null,
		{ get: async () => ({}), set: async () => {} }
	);
}

function makeMessage() {
	const replies = [];
	return {
		replies,
		reply: async (body) => {
			replies.push(body);
			return { messageID: "reply-1" };
		},
		reaction: async () => {}
	};
}

test("handler: '_up' DM event reaches CALL COMMAND with thread prefix '_'", async () => {
	const logLines = [];
	const uptimeCalls = installHandlerGlobals(logLines);
	const handler = makeHandler();

	const [event] = events.parseMqttPayload(
		"/t_ms",
		tmsPayload([newMessageDelta({ threadKey: { otherUserFbId: ADMIN }, body: "_up" })]),
		null
	);
	assert.equal(event.threadID, ADMIN);

	const message = makeMessage();
	const handlers = await handler(event, message);
	assert.ok(handlers, "handler must not drop a routed event");
	await handlers.onStart();

	assert.deepEqual(uptimeCalls, [{ prefix: "_", threadID: ADMIN }]);
	assert.deepEqual(message.replies, ["uptime-ok"]);
	const call = logLines.find((l) => l.head === "CALL COMMAND");
	assert.ok(call, `CALL COMMAND logged: ${JSON.stringify(logLines)}`);
	assert.ok(call.msg.startsWith(`uptime | ZK Zihad | ${ADMIN} | ${ADMIN}`), call.msg);
});

test("handler: '!up' group event resolves with the thread prefix '!'", async () => {
	const logLines = [];
	const uptimeCalls = installHandlerGlobals(logLines);
	const handler = makeHandler();

	const delta = newMessageDelta({ threadKey: { threadFbId: GROUP }, body: "!up" });
	delta.participants = [BOT, ADMIN, "100000000000001"];
	const [event] = events.parseMqttPayload("/t_ms", tmsPayload([delta]), null);
	assert.equal(event.threadID, GROUP);
	assert.equal(event.isGroup, true);

	const message = makeMessage();
	const handlers = await handler(event, message);
	assert.ok(handlers);
	await handlers.onStart();

	assert.deepEqual(uptimeCalls, [{ prefix: "!", threadID: GROUP }]);
	const call = logLines.find((l) => l.head === "CALL COMMAND");
	assert.ok(call && call.msg.includes(GROUP), JSON.stringify(logLines));
});

test("handler: empty-threadID event is still dropped (pins the live failure mode)", async () => {
	const logLines = [];
	installHandlerGlobals(logLines);
	const handler = makeHandler();
	const handlers = await handler(
		{ type: "message", body: "_up", threadID: "", senderID: ADMIN, messageID: "mid.x" },
		makeMessage()
	);
	assert.equal(handlers, undefined);
	assert.equal(logLines.filter((l) => l.head === "CALL COMMAND").length, 0);
});
