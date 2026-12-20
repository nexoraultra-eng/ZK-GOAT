"use strict";

/**
 * ZK v2.9.89 — angry-react dispatch fix.
 *
 * Live failure (2026-12-20 20:29 +06, FCA ZK): the reaction
 * was parsed and logged ("[FCA ZK] reaction emoji=😡
 * sender=<bot> user=<admin> thread=<group>") but ZERO
 * "[ZK Angry]" lines followed and nothing unsent.
 *
 * Root cause: mqtt.js shouldDeliver keyed the self-filter
 * on event.senderID. Since v2.9.88 a reaction's senderID is
 * the reacted message's AUTHOR, so every reaction to one of
 * the bot's own messages read as a self event and was
 * dropped (selfListen=false) before the listen callback —
 * handlerEvents.onReaction / zkAngryUnsend never ran. The
 * self-filter must key reactions on the REACTOR (userID).
 *
 * These tests pin: (1) the delivery policy, (2) the full
 * dispatch chain parse -> deliver -> handlerEvents.onReaction
 * -> unsend, (3) the "[ZK Angry] seen ..." entry log that
 * now fires before any early return.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const events = require("../fb-chat-api/fca-zk/events");
const { eventActorID, shouldDeliverEvent } = require("../fb-chat-api/fca-zk/mqtt");
const zkAngryUnsend = require("../bot/handler/zkAngryUnsend");

const ADMIN = "61591196174982";
const BOT = "61597621354473";
const GROUP = "4752447851652499";
const NEWBIE = "61590000000001";

test("constants: v2.9.91", () => {
	assert.equal(require("../package.json").version, "2.9.94");
});

// ---------------- delivery policy ----------------

function reactionEvent(over = {}) {
	return {
		type: "message_reaction",
		userID: ADMIN,
		senderID: BOT,
		reaction: "😡",
		messageID: "mid.botmsg1",
		threadID: GROUP,
		...over
	};
}

test("deliver: admin reaction to a BOT message is delivered (selfListen off)", () => {
	// The exact live shape that used to be dropped.
	assert.equal(shouldDeliverEvent(reactionEvent(), BOT, { selfListen: false }), true);
	assert.equal(eventActorID(reactionEvent()), ADMIN);
});

test("deliver: bot reacting to its own message stays a self event", () => {
	const ev = reactionEvent({ userID: BOT, senderID: BOT });
	assert.equal(shouldDeliverEvent(ev, BOT, { selfListen: false }), false);
	assert.equal(shouldDeliverEvent(ev, BOT, { selfListen: true }), true);
});

test("deliver: reaction to someone else's message is delivered", () => {
	const ev = reactionEvent({ userID: NEWBIE, senderID: "61590000000002" });
	assert.equal(shouldDeliverEvent(ev, BOT, { selfListen: false }), true);
});

test("deliver: bot's own message/reply/unsend still filtered without selfListen", () => {
	for (const type of ["message", "message_reply", "message_unsend"]) {
		const ev = { type, senderID: BOT, threadID: GROUP, messageID: "m1" };
		assert.equal(shouldDeliverEvent(ev, BOT, { selfListen: false }), false, type);
		assert.equal(shouldDeliverEvent(ev, BOT, { selfListen: true }), true, type);
	}
	const other = { type: "message", senderID: ADMIN, threadID: GROUP, messageID: "m2" };
	assert.equal(shouldDeliverEvent(other, BOT, { selfListen: false }), true);
});

test("deliver: option gates unchanged (typ/presence/log events)", () => {
	assert.equal(shouldDeliverEvent({ type: "typ", senderID: ADMIN }, BOT, { listenTyping: false }), false);
	assert.equal(shouldDeliverEvent({ type: "presence", senderID: ADMIN }, BOT, { updatePresence: false }), false);
	assert.equal(shouldDeliverEvent({ type: "event", senderID: ADMIN }, BOT, { listenEvents: false }), false);
	assert.equal(shouldDeliverEvent({ type: "event", senderID: BOT }, BOT, { selfListenEvent: false }), false);
	assert.equal(shouldDeliverEvent({ type: "event", senderID: BOT }, BOT, { selfListenEvent: true }), true);
	assert.equal(shouldDeliverEvent(reactionEvent(), "", { selfListen: false }), true, "unknown self id delivers");
});

// ---------------- handler-level dispatch ----------------

function clientPayloadReaction({ reaction = "😡", senderId = BOT, userId = ADMIN } = {}) {
	const inner = {
		deltas: [{
			deltaMessageReaction: {
				threadKey: { threadFbId: GROUP },
				messageId: "mid.botmsg1",
				reaction,
				senderId,
				userId,
				timestamp: "1797770000000"
			}
		}]
	};
	const text = JSON.stringify(inner);
	const payload = [];
	for (let i = 0; i < text.length; i++) payload.push(text.charCodeAt(i));
	return { class: "ClientPayload", payload };
}

function installHandlerGlobals(logLines) {
	global.utils = {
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
		getTime: () => "20/12/2026 20:29:00",
		getText: () => "",
		isNumber: (v) => typeof v === "number" && !Number.isNaN(v),
		log: {
			info: (head, msg) => logLines.push({ head, msg: String(msg) }),
			err: (head, msg) => logLines.push({ head, msg: String(msg), err: true })
		}
	};
	global.client = { countDown: {} };
	global.temp = { createThreadDataError: [] };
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
		commands: new Map(),
		aliases: new Map(),
		onChat: [],
		onEvent: [],
		eventCommands: new Map(),
		onReply: new Map(),
		onReaction: new Map()
	};
	global.db = {
		allThreadData: [
			{
				threadID: GROUP,
				settings: {},
				data: { prefix: "!" },
				adminIDs: [],
				banned: { status: false }
			}
		],
		allUserData: [
			{ userID: ADMIN, name: "ZK Zihad", banned: { status: false } },
			{ userID: NEWBIE, name: "Newbie", banned: { status: false } }
		],
		receivedTheFirstMessage: {}
	};
}

function makeHandler(api) {
	const handlerEvents = require("../bot/handler/handlerEvents.js");
	return handlerEvents(
		api,
		null,
		null,
		null,
		null,
		{ create: async () => ({}) },
		{ create: async () => ({}), refreshInfo: async () => null },
		null,
		{ get: async () => ({}), set: async () => {} }
	);
}

function makeMessage() {
	return {
		reply: async () => ({ messageID: "reply-1" }),
		reaction: async () => {},
		unsend: async () => {}
	};
}

function angryLines(logLines) {
	return logLines.filter((l) => l.msg.includes("[ZK Angry]")).map((l) => l.msg);
}

test("dispatch: admin 😡 on bot message reaches handler and unsends", async () => {
	zkAngryUnsend._test.reset();
	const logLines = [];
	installHandlerGlobals(logLines);
	const unsendCalls = [];
	const api = {
		getCurrentUserID: () => BOT,
		unsendMessage: async (messageID) => { unsendCalls.push(messageID); }
	};
	const handler = makeHandler(api);

	const [event] = events.parseDeltaEvents(clientPayloadReaction());
	assert.equal(event.type, "message_reaction");
	// The delivery gate that used to drop this event:
	assert.equal(shouldDeliverEvent(event, BOT, { selfListen: false }), true);

	const handlers = await handler(event, makeMessage());
	assert.ok(handlers, "handler must not drop a routed reaction event");
	await handlers.onReaction();

	assert.deepEqual(unsendCalls, ["mid.botmsg1"]);
	const lines = angryLines(logLines);
	assert.ok(
		lines.some((l) => l.includes(`[ZK Angry] seen emoji=😡 user=${ADMIN} sender=${BOT} thread=${GROUP}`)),
		`seen log: ${JSON.stringify(lines)}`
	);
	assert.ok(lines.some((l) => l.includes("action=unsent")), `unsent log: ${JSON.stringify(lines)}`);
});

test("dispatch: non-admin 😡 logs seen + skip-role, unsends nothing", async () => {
	zkAngryUnsend._test.reset();
	const logLines = [];
	installHandlerGlobals(logLines);
	const unsendCalls = [];
	const api = {
		getCurrentUserID: () => BOT,
		unsendMessage: async (messageID) => { unsendCalls.push(messageID); }
	};
	const handler = makeHandler(api);

	const [event] = events.parseDeltaEvents(clientPayloadReaction({ userId: NEWBIE }));
	const handlers = await handler(event, makeMessage());
	await handlers.onReaction();

	assert.deepEqual(unsendCalls, []);
	const lines = angryLines(logLines);
	assert.ok(lines.some((l) => l.includes(`[ZK Angry] seen emoji=😡 user=${NEWBIE}`)), JSON.stringify(lines));
	assert.ok(lines.some((l) => l.includes("action=skip-role")), JSON.stringify(lines));
});

test("dispatch: admin non-angry reaction logs seen, unsends nothing", async () => {
	zkAngryUnsend._test.reset();
	const logLines = [];
	installHandlerGlobals(logLines);
	const unsendCalls = [];
	const api = {
		getCurrentUserID: () => BOT,
		unsendMessage: async (messageID) => { unsendCalls.push(messageID); }
	};
	const handler = makeHandler(api);

	const [event] = events.parseDeltaEvents(clientPayloadReaction({ reaction: "❤️" }));
	const handlers = await handler(event, makeMessage());
	await handlers.onReaction();

	assert.deepEqual(unsendCalls, []);
	const lines = angryLines(logLines);
	assert.ok(lines.some((l) => l.includes("[ZK Angry] seen emoji=❤️")), JSON.stringify(lines));
	assert.ok(!lines.some((l) => l.includes("action=unsent")), JSON.stringify(lines));
});

test("dispatch: admin 😡 on someone else's message does not unsend", async () => {
	zkAngryUnsend._test.reset();
	const logLines = [];
	installHandlerGlobals(logLines);
	const unsendCalls = [];
	const api = {
		getCurrentUserID: () => BOT,
		unsendMessage: async (messageID) => { unsendCalls.push(messageID); },
		getMessage: async () => ({ messageID: "mid.botmsg1", senderID: "61590000000002" })
	};
	const handler = makeHandler(api);

	const [event] = events.parseDeltaEvents(clientPayloadReaction({ senderId: "61590000000002" }));
	const handlers = await handler(event, makeMessage());
	await handlers.onReaction();

	assert.deepEqual(unsendCalls, []);
	const lines = angryLines(logLines);
	assert.ok(lines.some((l) => l.includes("action=skip-not-own")), JSON.stringify(lines));
});
