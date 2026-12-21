"use strict";

/**
 * ZK v2.9.88 — FCA ZK event coverage: angry-react unsend,
 * member-add welcome / leave, admin-text log fields, and
 * the editMessage/getMessage api surface.
 *
 * Live failures being pinned (2026-12-20 evening, FCA ZK):
 *  - admin 😡 reaction arrived (19:45 +06) but no unsend:
 *    reactionEvent collapsed userID+senderID to the message
 *    AUTHOR (senderId), so the handler computed the
 *    reactor's role from the bot itself and skipped.
 *  - member-add welcome missed some joins: the real class
 *    "ParticipantsAddedToGroupThread" matched no routing
 *    substring ("participantsadded" vs "participantadded")
 *    and normalized to null.
 *  - AdminTextMessage payloads (delta.type + untypedData)
 *    were never read, so theme/nickname/admin log events
 *    shipped empty fields.
 *  - api.editMessage / api.getMessage were notImplemented
 *    stubs although tiktok/goatstore page edits and the
 *    angry-unsend ownership fallback call them.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const events = require("../fb-chat-api/fca-zk/events");
const zkAngryUnsend = require("../bot/handler/zkAngryUnsend");
const { createActions } = require("../fb-chat-api/fca-zk/actions");
const { createInfo } = require("../fb-chat-api/fca-zk/info");

const ADMIN = "61591196174982";
const BOT = "61597621354473";
const GROUP = "4752447851652499";
const NEWBIE = "61590000000001";

test("constants: v2.9.91", () => {
	assert.equal(require("../package.json").version, "2.9.97");
});

// ---------------- reaction fixtures ----------------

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
	// The wire payload is UTF-16 code units (surrogate pairs
	// arrive as two entries), matching decodeClientPayload.
	const payload = [];
	for (let i = 0; i < text.length; i++) payload.push(text.charCodeAt(i));
	return {
		class: "ClientPayload",
		payload
	};
}

test("ClientPayload 😡 reaction: userID=reactor, senderID=author", () => {
	const [ev] = events.parseDeltaEvents(clientPayloadReaction());
	assert.equal(ev.type, "message_reaction");
	assert.equal(ev.userID, ADMIN);
	assert.equal(ev.senderID, BOT);
	assert.equal(ev.reaction, "😡");
	assert.equal(ev.threadID, GROUP);
	assert.equal(ev.messageID, "mid.botmsg1");
	assert.equal(zkAngryUnsend.isAngry(ev), true);
});

test("admin 😡 on a bot message unsends via event-sender proof (no registry)", async () => {
	zkAngryUnsend._test.reset();
	const [ev] = events.parseDeltaEvents(clientPayloadReaction());
	const calls = [];
	const api = {
		unsendMessage: async (messageID) => { calls.push(messageID); },
		getCurrentUserID: () => BOT
	};
	const unsent = await zkAngryUnsend.handleAngryUnsend({
		event: ev, role: 2, api, message: {}, botID: BOT, log: () => {}
	});
	assert.equal(unsent, true);
	assert.deepEqual(calls, ["mid.botmsg1"]);
});

test("non-admin 😡 does not unsend", async () => {
	zkAngryUnsend._test.reset();
	const [ev] = events.parseDeltaEvents(clientPayloadReaction({ userId: NEWBIE }));
	const calls = [];
	const api = { unsendMessage: async (id) => { calls.push(id); }, getCurrentUserID: () => BOT };
	const unsent = await zkAngryUnsend.handleAngryUnsend({
		event: ev, role: 0, api, message: {}, botID: BOT, log: () => {}
	});
	assert.equal(unsent, false);
	assert.deepEqual(calls, []);
});

test("classic MessageReaction delta: reactor/author split + numeric reaction id", () => {
	const ev = events.parseDelta({
		class: "MessageReaction",
		threadKey: { threadFbId: GROUP },
		messageId: "mid.botmsg2",
		reaction: "5",
		senderId: BOT,
		userId: ADMIN,
		timestamp: "1797770000000"
	});
	assert.equal(ev.type, "message_reaction");
	assert.equal(ev.userID, ADMIN);
	assert.equal(ev.senderID, BOT);
	assert.equal(ev.reaction, "😡");
	assert.equal(ev.reactionID, 5);
	assert.equal(zkAngryUnsend.isAngry(ev), true);
});

test("reaction with senderId 0: reactor is the author", () => {
	const [ev] = events.parseDeltaEvents(clientPayloadReaction({ senderId: 0, userId: ADMIN, reaction: "❤️" }));
	assert.equal(ev.userID, ADMIN);
	assert.equal(ev.senderID, ADMIN);
	assert.equal(zkAngryUnsend.isAngry(ev), false);
});

// ---------------- log-event fixtures ----------------

function subscribeDelta() {
	return {
		class: "ParticipantsAddedToGroupThread",
		addedParticipants: [{ userFbId: NEWBIE, fullName: "ShanTo Prime" }],
		participants: [BOT, ADMIN, NEWBIE],
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log1",
			actorFbId: ADMIN,
			adminText: "Admin added ShanTo Prime",
			timestamp: "1797770000000"
		}
	};
}

test("ParticipantsAddedToGroupThread -> log:subscribe with addedParticipants", () => {
	const ev = events.parseDelta(subscribeDelta());
	assert.equal(ev.type, "event");
	assert.equal(ev.logMessageType, "log:subscribe");
	assert.equal(ev.threadID, GROUP);
	assert.equal(ev.author, ADMIN);
	assert.equal(ev.messageID, "mid.log1");
	assert.deepEqual(ev.logMessageData.addedParticipants, [
		{ userFbId: NEWBIE, fullName: "ShanTo Prime" }
	]);
});

test("subscribe: full participant list is never treated as the added list", () => {
	const delta = subscribeDelta();
	delta.addedParticipants = [];
	const ev = events.parseDelta(delta);
	assert.equal(ev.logMessageType, "log:subscribe");
	assert.deepEqual(ev.logMessageData.addedParticipants, []);
});

test("ParticipantLeftGroupThread -> log:unsubscribe with leftParticipantFbId", () => {
	const ev = events.parseDelta({
		class: "ParticipantLeftGroupThread",
		leftParticipantFbId: NEWBIE,
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log2",
			actorFbId: NEWBIE,
			timestamp: "1797770000000"
		}
	});
	assert.equal(ev.type, "event");
	assert.equal(ev.logMessageType, "log:unsubscribe");
	assert.equal(ev.logMessageData.leftParticipantFbId, NEWBIE);
	assert.equal(ev.author, NEWBIE);
});

test("AdminTextMessage change_thread_admins reads untypedData ADMIN_EVENT/TARGET_ID", () => {
	const ev = events.parseDelta({
		class: "AdminTextMessage",
		type: "change_thread_admins",
		untypedData: { ADMIN_EVENT: "add_admin", TARGET_ID: NEWBIE },
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log3",
			actorFbId: ADMIN,
			adminText: "Admin made ShanTo Prime an admin",
			timestamp: "1797770000000"
		}
	});
	assert.equal(ev.logMessageType, "log:thread-admins");
	assert.equal(ev.logMessageData.ADMIN_EVENT, "add_admin");
	assert.equal(ev.logMessageData.TARGET_ID, NEWBIE);
});

test("AdminTextMessage change_thread_theme reads untypedData theme_id", () => {
	const ev = events.parseDelta({
		class: "AdminTextMessage",
		type: "change_thread_theme",
		untypedData: { theme_id: "196241301102133" },
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log4",
			actorFbId: ADMIN,
			timestamp: "1797770000000"
		}
	});
	assert.equal(ev.logMessageType, "log:thread-color");
	assert.equal(ev.logMessageData.theme_id, "196241301102133");
});

test("AdminTextMessage change_thread_nickname reads untypedData participant/nickname", () => {
	const ev = events.parseDelta({
		class: "AdminTextMessage",
		type: "change_thread_nickname",
		untypedData: { participant_id: NEWBIE, nickname: "ShanTo" },
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log5",
			actorFbId: ADMIN,
			timestamp: "1797770000000"
		}
	});
	assert.equal(ev.logMessageType, "log:user-nickname");
	assert.equal(ev.logMessageData.participant_id, NEWBIE);
	assert.equal(ev.logMessageData.nickname, "ShanTo");
});

test("ThreadName delta -> log:thread-name", () => {
	const ev = events.parseDelta({
		class: "ThreadName",
		name: "New Group Name",
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log6",
			actorFbId: ADMIN,
			timestamp: "1797770000000"
		}
	});
	assert.equal(ev.logMessageType, "log:thread-name");
	assert.equal(ev.logMessageData.name, "New Group Name");
});

// ---------------- welcome / leave handlers ----------------

function loadEventCommand(file) {
	global.utils = {
		getTime: () => "19",
		drive: { getFile: () => null },
		getPrefix: () => "!"
	};
	global.temp = global.temp || {};
	global.GoatBot = global.GoatBot || { config: {} };
	global.GoatBot.config = { nickNameBot: null };
	const full = require.resolve(`../scripts/events/${file}`);
	delete require.cache[full];
	return require(full);
}

function getLangOf(cmd) {
	return (key, ...args) => {
		let text = (cmd.langs && cmd.langs.en && cmd.langs.en[key]) || key;
		args.forEach((a, i) => { text = text.replace(`%${i + 1}`, a); });
		return text;
	};
}

test("welcome: subscribe event sends the welcome message", async (t) => {
	const welcome = loadEventCommand("welcome.js");
	const ev = events.parseDelta(subscribeDelta());
	const sent = [];
	const handler = await welcome.onStart({
		threadsData: {
			get: async () => ({
				settings: { sendWelcomeMessage: true },
				data: {},
				threadName: "THIR 13 EN GHOSTS"
			})
		},
		message: { send: (form) => sent.push(form) },
		event: ev,
		api: { getCurrentUserID: () => BOT, changeNickname: () => {} },
		getLang: getLangOf(welcome)
	});
	assert.equal(typeof handler, "function");
	t.mock.timers.enable({ apis: ["setTimeout"] });
	await handler();
	t.mock.timers.tick(1500);
	for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
	assert.equal(sent.length, 1);
	assert.match(sent[0].body, /ShanTo Prime/);
	assert.match(sent[0].body, /THIR 13 EN GHOSTS/);
});

test("leave: unsubscribe event sends the leave message", async () => {
	const leave = loadEventCommand("leave.js");
	const ev = events.parseDelta({
		class: "ParticipantLeftGroupThread",
		leftParticipantFbId: NEWBIE,
		messageMetadata: {
			threadKey: { threadFbId: GROUP },
			messageId: "mid.log2",
			actorFbId: NEWBIE,
			timestamp: "1797770000000"
		}
	});
	const sent = [];
	const handler = await leave.onStart({
		threadsData: {
			get: async () => ({
				settings: { sendLeaveMessage: true },
				data: {},
				threadName: "THIR 13 EN GHOSTS"
			})
		},
		message: { send: (form) => sent.push(form) },
		event: ev,
		api: { getCurrentUserID: () => BOT },
		usersData: { getName: async () => "ShanTo Prime" },
		getLang: getLangOf(leave)
	});
	assert.equal(typeof handler, "function");
	await handler();
	assert.equal(sent.length, 1);
	assert.match(sent[0].body, /ShanTo Prime left the group/);
});

// ---------------- editMessage / getMessage ----------------

test("editMessage publishes the LS label-742 edit task", async () => {
	let captured = null;
	const actions = createActions(
		{ getCurrentUserID: () => BOT },
		{},
		{},
		{
			publishLsTask: async (opts) => { captured = opts; return {}; },
			lsAvailable: () => true,
			getLastThreadID: () => GROUP
		}
	);
	const res = await actions.editMessage("page 2 body", "mid.list1");
	assert.equal(res.messageID, "mid.list1");
	assert.equal(captured.taskType, "edit_message");
	assert.equal(captured.tasks[0].label, "742");
	assert.equal(captured.tasks[0].queue_name, "edit_message");
	const payload = JSON.parse(captured.tasks[0].payload);
	assert.equal(payload.message_id, "mid.list1");
	assert.equal(payload.text, "page 2 body");
});

test("editMessage rejects when LS is down (callers fall back to send-unsend)", async () => {
	const actions = createActions(
		{ getCurrentUserID: () => BOT },
		{},
		{},
		{ publishLsTask: async () => ({}), lsAvailable: () => false, getLastThreadID: () => GROUP }
	);
	await assert.rejects(actions.editMessage("x", "mid.list1"), /Lightspeed/);
});

test("getMessage finds the message in thread history by id", async () => {
	const graphql = {
		postBatch: async () => [{
			o0: {
				data: {
					message_thread: {
						thread_key: { thread_fbid: GROUP },
						thread_type: "GROUP",
						messages: {
							nodes: [
								{
									__typename: "UserMessage",
									message_id: "mid.other",
									message_sender: { id: ADMIN },
									timestamp_precise: "1797770001000",
									message: { text: "hello" }
								},
								{
									__typename: "UserMessage",
									message_id: "mid.botmsg1",
									message_sender: { id: BOT },
									timestamp_precise: "1797770000000",
									message: { text: "bot list" }
								}
							]
						}
					}
				}
			}
		}]
	};
	const info = createInfo({ getCurrentUserID: () => BOT }, {}, graphql, {});
	const msg = await info.getMessage(GROUP, "mid.botmsg1");
	assert.equal(msg.messageID, "mid.botmsg1");
	assert.equal(msg.senderID, BOT);
	const missing = await info.getMessage(GROUP, "mid.nope");
	assert.equal(missing, null);
});

test("fca-zk is a named local package in root package.json (by ZK Zihad)", () => {
	const rootPkg = require("../package.json");
	// v2.9.89 spec change: fca-zk is an npm workspace, so the
	// dependency reads "^2.5.0" (like fca-nx "^7.7.0" did).
	assert.equal(rootPkg.dependencies["fca-zk"], "^2.5.0");
	assert.deepEqual(rootPkg.workspaces, ["fb-chat-api/fca-zk"]);
	assert.equal(rootPkg.dependencies["fca-nx"], undefined);
	const fcaPkg = require("../fb-chat-api/fca-zk/package.json");
	assert.equal(fcaPkg.name, "fca-zk");
	assert.equal(fcaPkg.author, "ZK Zihad");
	assert.equal(fcaPkg.main, "index.js");
	assert.match(fcaPkg.version, /^\d+\.\d+\.\d+$/);
	// Package-name require resolves to the same engine module.
	assert.equal(require("fca-zk").login, require("../fb-chat-api/fca-zk").login);
});

test("api surface: editMessage + getMessage are real implementations, not stubs", () => {
	const indexSrc = require("fs").readFileSync(
		require("path").join(__dirname, "..", "fb-chat-api", "fca-zk", "index.js"),
		"utf8"
	);
	assert.match(indexSrc, /editMessage: actions\.editMessage/);
	assert.match(indexSrc, /getMessage: info\.getMessage/);
	assert.doesNotMatch(indexSrc, /notImplemented\("editMessage"\)/);
	assert.doesNotMatch(indexSrc, /notImplemented\("getMessage"\)/);
});
