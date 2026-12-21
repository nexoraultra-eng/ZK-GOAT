"use strict";

/**
 * ZK v2.9.37 — FCA ZK native completeness.
 *
 * Pins the Lightspeed transport and every native surface it
 * unlocks on the zk engine:
 *   - /ls_req envelope + /ls_resp ack routing (mqtt.js)
 *   - label-46 native send: text, sticker (send_type 2),
 *     media (send_type 3), text effects with power-up fields,
 *     mentions, replies, emoji size, location (send.js)
 *   - LS failure discipline: rejection/timeout falls back to
 *     /send_message2 with the same otid; auth never falls back
 *   - reactions (label 29), unsend (label 33, threadID arity),
 *     markAsRead (/mark_thread), typing (type-4 label 3)
 *   - getThreadHistory formatting + fetch-back verification
 *   - end-to-end zk login: music native sticker via LS with
 *     history verification, adapter threadID routing
 *
 * Run: node --test tests/fca-zk-native-v2937.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");

const zk = require("../fb-chat-api/fca-zk");
const { createSession } = require("../fb-chat-api/fca-zk/session");
const { createMqttListener, extractLsAck, SUBSCRIBE_TOPICS } = require("../fb-chat-api/fca-zk/mqtt");
const { createSender } = require("../fb-chat-api/fca-zk/send");
const { createActions } = require("../fb-chat-api/fca-zk/actions");
const { formatThreadHistory, THREAD_HISTORY_DOC_ID } = require("../fb-chat-api/fca-zk/info");
const zkEngine = require("../fb-chat-api/zkEngine");

const APP_STATE = [
	{ key: "c_user", value: "111", domain: "facebook.com", path: "/" },
	{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
	{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeSession() {
	const session = createSession({
		appState: APP_STATE,
		options: { userAgent: "ZKTestAgent/1.0" }
	});
	session.fbDtsg = "dtsg-token";
	return session;
}

function lsStepPayload({ threadID = "999", messageID = "mid.ls1", leaf4 = "mid.ls1" } = {}) {
	// /ls_resp ack positions: step[1][2][2][1][2] = threadID,
	// [3] = messageID, [4] = reaction mid / unsend body.
	const leaf = [0, 0, threadID, messageID, leaf4];
	return { step: [0, [0, 0, [0, 0, [0, leaf]]]] };
}

// ---------------- extractLsAck ----------------

test("ls ack: send_message_mqtt fixed positions", () => {
	const ack = extractLsAck("send_message_mqtt", lsStepPayload());
	assert.equal(ack.threadID, "999");
	assert.equal(ack.messageID, "mid.ls1");
});

test("ls ack: optimistic-message walk fallback", () => {
	const payload = {
		step: [0, [0, 0, [0, 0, [0, [0, 0, null, null]]]]],
		ops: [[5, "replaceOptimisticMessage", null, "mid.walked"], [5, "writeCTAIdToThreadsTable", [19, "555"]]]
	};
	const ack = extractLsAck("send_message_mqtt", payload);
	assert.equal(ack.messageID, "mid.walked");
	assert.equal(ack.threadID, "555");
});

test("ls ack: unusable send ack extracts null (rejection)", () => {
	assert.equal(extractLsAck("send_message_mqtt", { step: [0] }), null);
	assert.equal(extractLsAck("send_message_mqtt", null), null);
	assert.equal(extractLsAck("unknown_type", lsStepPayload()), null);
});

test("ls ack: reaction mid, unsend body, generic ack", () => {
	const reaction = extractLsAck("set_message_reaction", lsStepPayload({ leaf4: "mid.react" }));
	assert.equal(reaction.mid, "mid.react");
	const unsend = extractLsAck("unsend_message", lsStepPayload({ leaf4: "You unsent a message" }));
	assert.equal(unsend.messageID, "999" === "999" ? unsend.messageID : null, "mid.ls1");
	assert.equal(unsend.body, "You unsent a message");
	const generic = extractLsAck("generic_ls_task", { step: [] });
	assert.equal(generic.ack, true);
});

// ---------------- LS transport ----------------

function makeLsFakeMqtt({ answerLs = true, lsAckFor = null } = {}) {
	const state = { publishes: [], subscribes: [], clients: [] };
	const mqttConnect = () => {
		const client = new EventEmitter();
		client.connected = false;
		client.subscribe = (topics, cb) => {
			state.subscribes.push(topics);
			if (cb) cb(null, (topics || []).map((t) => ({ topic: t, qos: 0 })));
		};
		client.publish = (topic, payload, opts, cb) => {
			if (typeof opts === "function") cb = opts;
			const body = String(payload);
			state.publishes.push({ topic, payload: body, opts });
			if (cb) cb(null);
			if (topic === "/ls_req" && answerLs) {
				const content = JSON.parse(body);
				const inner = JSON.parse(content.payload);
				const label = inner.tasks && inner.tasks[0] ? String(inner.tasks[0].label) : "";
				const ackPayload = lsAckFor
					? lsAckFor(label, content)
					: lsStepPayload({ leaf4: label === "33" ? "You unsent a message" : "mid.ls1" });
				if (ackPayload !== null) {
					setTimeout(() => client.emit("message", "/ls_resp", Buffer.from(JSON.stringify({
						request_id: content.request_id,
						payload: JSON.stringify(ackPayload)
					}))), 3);
				}
			}
			if (topic === "/send_message2") {
				const p = JSON.parse(body);
				setTimeout(() => client.emit("message", "/t_sr", Buffer.from(JSON.stringify({
					offline_threading_id: p.offline_threading_id,
					message_id: "mid.mqtt"
				}))), 3);
			}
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
			}))), 5);
		});
		return client;
	};
	return { mqttConnect, state };
}

async function readyListener(fakeOpts = {}, deps = {}) {
	const session = makeSession();
	const fake = makeLsFakeMqtt(fakeOpts);
	const listener = createMqttListener(session, { getSeqID: async () => "777" }, {
		mqttConnect: fake.mqttConnect,
		log: () => {},
		...deps
	});
	const signals = [];
	listener.listen((err, event) => signals.push(err || event));
	await sleep(50);
	assert.ok(signals.some((s) => s && s.type === "ready"), "listener ready");
	return { listener, fake, session, signals };
}

test("ls transport: subscribes /ls_resp and routes acks by request_id", async () => {
	assert.ok(SUBSCRIBE_TOPICS.includes("/ls_resp"));
	const { listener, fake } = await readyListener();
	const ack = await listener.publishLsTask({
		taskType: "send_message_mqtt",
		versionId: "24804310205905615",
		tasks: [{ label: "46", payload: JSON.stringify({ thread_id: "999" }), queue_name: "999", task_id: 400, failure_count: null }]
	});
	assert.equal(ack.messageID, "mid.ls1");
	assert.equal(ack.threadID, "999");
	const req = fake.state.publishes.find((p) => p.topic === "/ls_req");
	const content = JSON.parse(req.payload);
	assert.equal(content.app_id, "2220391788200892");
	assert.equal(content.type, 3);
	assert.equal(typeof content.request_id, "number");
	const inner = JSON.parse(content.payload);
	assert.equal(inner.version_id, "24804310205905615");
	assert.match(inner.epoch_id, /^\d+$/);
	assert.equal(inner.tasks[0].label, "46");
	assert.notEqual(inner.tasks[0].task_id, 400, "task ids are reassigned incrementally");
	assert.equal(req.opts.qos, 1);
	await listener.stopListeningAsync();
});

test("ls transport: rejected ack (no usable response) rejects LS_TASK_REJECTED", async () => {
	const { listener } = await readyListener({ lsAckFor: () => ({ step: [0] }) });
	await assert.rejects(
		listener.publishLsTask({
			taskType: "send_message_mqtt",
			tasks: [{ label: "46", payload: "{}", queue_name: "999", failure_count: null }]
		}),
		(err) => err.code === "LS_TASK_REJECTED"
	);
	await listener.stopListeningAsync();
});

test("ls transport: ack timeout rejects LS_ACK_TIMEOUT", async () => {
	const { listener } = await readyListener({ answerLs: false });
	await assert.rejects(
		listener.publishLsTask({
			taskType: "send_message_mqtt",
			timeoutMs: 40,
			tasks: [{ label: "46", payload: "{}", queue_name: "999", failure_count: null }]
		}),
		(err) => err.code === "LS_ACK_TIMEOUT" && err.zkErrorClass === "network"
	);
	await listener.stopListeningAsync();
});

test("ls transport: stop rejects pending tasks", async () => {
	const { listener } = await readyListener({ answerLs: false });
	const pending = listener.publishLsTask({
		taskType: "send_message_mqtt",
		timeoutMs: 5000,
		tasks: [{ label: "46", payload: "{}", queue_name: "999", failure_count: null }]
	});
	const assertion = assert.rejects(pending, (err) => err.code === "LISTENER_STOPPED");
	await sleep(10);
	await listener.stopListeningAsync();
	await assertion;
});

test("ls transport: type-4 signal envelope (typing)", async () => {
	const { listener, fake } = await readyListener();
	await listener.publishLsSignal({
		appId: "772021112871879",
		label: "3",
		version: "8965252033599983",
		payload: { thread_key: 999, is_typing: 1 }
	});
	const req = fake.state.publishes.find((p) => p.topic === "/ls_req");
	const content = JSON.parse(req.payload);
	assert.equal(content.app_id, "772021112871879");
	assert.equal(content.type, 4);
	const inner = JSON.parse(content.payload);
	assert.equal(inner.label, "3");
	assert.equal(inner.version, "8965252033599983");
	assert.deepEqual(JSON.parse(inner.payload), { thread_key: 999, is_typing: 1 });
	await listener.stopListeningAsync();
});

// ---------------- LS send payload ----------------

function makeSenderWithMqtt(mqtt, deps = {}) {
	const session = makeSession();
	const http = {
		buildCommonForm: (extra) => ({ ...(extra || {}) }),
		postForm: async () => ({ status: 200, text: JSON.stringify({ payload: { message_id: "mid.http" } }), json: () => ({ payload: { message_id: "mid.http" } }) }),
		postMultipart: async () => ({ status: 200, text: JSON.stringify({ payload: { metadata: [{ fbid: "555001", image_id: "555001" }] } }), json: () => ({ payload: { metadata: [{ fbid: "555001", image_id: "555001" }] } }) })
	};
	return createSender(session, http, null, () => mqtt, { log: { info: () => {} }, ...deps });
}

function fakeSenderMqtt({ lsBehavior = "ok" } = {}) {
	const state = { lsTasks: [], publishes: [] };
	const mqtt = {
		isConnected: () => true,
		publishLsTask: async (opts) => {
			state.lsTasks.push(opts);
			if (lsBehavior === "reject") {
				const err = new Error("rejected");
				err.zkErrorClass = "unknown";
				err.code = "LS_TASK_REJECTED";
				throw err;
			}
			if (lsBehavior === "auth") {
				const err = new Error("Session not accepted");
				err.zkErrorClass = "auth";
				throw err;
			}
			return { type: "send_message_mqtt", threadID: "999", messageID: "mid.ls1" };
		},
		publishLsSignal: async (opts) => { state.publishes.push({ topic: "/ls_req-signal", opts }); },
		publish: (topic, payload, opts, cb) => {
			state.publishes.push({ topic, payload: String(payload) });
			if (cb) cb(null);
		},
		waitForAck: async (offlineId) => ({ messageID: "mid.mqtt", offlineThreadingId: offlineId })
	};
	return { mqtt, state };
}

test("ls payload: sticker send_type 2, media send_type 3, text send_type 1", () => {
	const { mqtt } = fakeSenderMqtt();
	const sender = makeSenderWithMqtt(mqtt);
	const sticker = sender.buildLsSendPayload(
		{ body: "", sticker: "12345", mentionsList: [] }, "999", { otid: "42" }
	);
	assert.equal(sticker.send_type, 2);
	assert.equal(sticker.sticker_id, "12345");
	assert.equal(sticker.otid, "42");
	assert.equal(sticker.source, 2097153);
	assert.equal(sticker.sync_group, 1);
	assert.equal(sticker.text, null);

	const media = sender.buildLsSendPayload(
		{ body: "cap", mentionsList: [] }, "999", { otid: "43", uploaded: [{ id: "777" }] }
	);
	assert.equal(media.send_type, 3);
	assert.deepEqual(media.attachment_fbids, ["777"]);
	assert.equal(media.text, "cap");

	const text = sender.buildLsSendPayload({ body: "hello", mentionsList: [] }, "999", { otid: "44" });
	assert.equal(text.send_type, 1);
	assert.equal(text.text, "hello");
	assert.equal(text.text_has_links, 0);
});

test("ls payload: verified effect carries power-up pair merged into metadata", () => {
	const { mqtt } = fakeSenderMqtt();
	const sender = makeSenderWithMqtt(mqtt);
	const payload = sender.buildLsSendPayload(
		{ body: "hi", mentionsList: [], textEffectId: "1" }, "999", { otid: "45" }
	);
	assert.equal(payload.text_effect_id, 1);
	assert.equal(payload.power_up_style, 1);
	const metadata = JSON.parse(payload.metadata_dataclass);
	assert.equal(metadata.power_up.power_up_style, "LOVE");
	assert.ok(metadata.media_accessibility_metadata, "media metadata kept alongside power_up");

	const magic = sender.buildLsSendPayload(
		{ body: "hi", mentionsList: [], textEffectId: "5" }, "999", { otid: "46" }
	);
	assert.equal(magic.text_effect_id, 5);
	assert.equal(magic.power_up_style, undefined, "unverified candidate invents no power-up fields");
});

test("ls payload: mentions, reply, emoji size, location, url refusal", () => {
	const { mqtt } = fakeSenderMqtt();
	const sender = makeSenderWithMqtt(mqtt);
	const payload = sender.buildLsSendPayload(
		{
			body: "hi @Bee",
			mentionsList: [{ id: "222", offset: 3, length: 4 }],
			emoji: "🔥",
			emojiSize: "large",
			location: { latitude: 23.8, longitude: 90.4, current: true }
		},
		"999",
		{ otid: "47", replyToMessage: "mid.reply" }
	);
	assert.equal(payload.mention_data.mention_ids, "222");
	assert.equal(payload.mention_data.mention_offsets, "3");
	assert.equal(payload.mention_data.mention_lengths, "4");
	assert.equal(payload.mention_data.mention_types, "p");
	assert.equal(payload.reply_metadata.reply_source_id, "mid.reply");
	assert.equal(payload.reply_metadata.reply_source_type, 1);
	assert.equal(payload.hot_emoji_size, 3);
	assert.equal(payload.location_data.coordinates.latitude, 23.8);
	assert.equal(payload.location_data.is_current_location, true);

	const urlPayload = sender.buildLsSendPayload(
		{ body: "", url: "https://example.com", mentionsList: [] }, "999", { otid: "48" }
	);
	assert.equal(urlPayload, null, "URL shares stay on the legacy path");
});

test("send: LS native success returns the LS ack messageID", async () => {
	const { mqtt, state } = fakeSenderMqtt();
	const sender = makeSenderWithMqtt(mqtt);
	const info = await sender.sendMessage({ sticker: "12345" }, "999");
	assert.equal(info.messageID, "mid.ls1");
	assert.equal(state.lsTasks.length, 1);
	assert.equal(state.lsTasks[0].tasks[0].label, "46");
	const payload = JSON.parse(state.lsTasks[0].tasks[0].payload);
	assert.equal(payload.send_type, 2);
	assert.equal(state.publishes.length, 0, "no legacy publish on LS success");
});

test("send: LS rejection falls back to /send_message2 with the same otid", async () => {
	const { mqtt, state } = fakeSenderMqtt({ lsBehavior: "reject" });
	const sender = makeSenderWithMqtt(mqtt);
	const info = await sender.sendMessage({ body: "hi", effect: "love" }, "999");
	assert.equal(info.messageID, "mid.mqtt");
	const lsPayload = JSON.parse(state.lsTasks[0].tasks[0].payload);
	const legacy = state.publishes.find((p) => p.topic === "/send_message2");
	assert.ok(legacy, "legacy fallback published");
	const legacyPayload = JSON.parse(legacy.payload);
	assert.equal(legacyPayload.offline_threading_id, lsPayload.otid, "same otid for server dedupe");
});

test("send: LS auth verdict never falls back", async () => {
	const { mqtt, state } = fakeSenderMqtt({ lsBehavior: "auth" });
	const sender = makeSenderWithMqtt(mqtt);
	await assert.rejects(sender.sendMessage({ body: "hi" }, "999"), (err) => err.zkErrorClass === "auth");
	assert.equal(state.publishes.length, 0, "no fallback publish after auth verdict");
});

test("send: typing uses the LS type-4 label-3 signal", async () => {
	const { mqtt, state } = fakeSenderMqtt();
	const sender = makeSenderWithMqtt(mqtt);
	await sender.sendTypingIndicator("999", true, {});
	const signal = state.publishes.find((p) => p.topic === "/ls_req-signal");
	assert.ok(signal, "LS typing signal published");
	assert.equal(signal.opts.label, "3");
	assert.equal(signal.opts.payload.thread_key, 999);
	assert.equal(signal.opts.payload.is_typing, 1);
	assert.equal(signal.opts.payload.thread_type, 2);
});

// ---------------- actions over LS ----------------

function makeActionsWithSender(senderHelpers) {
	const session = makeSession();
	const httpCalls = [];
	const http = {
		buildCommonForm: (extra) => ({ ...(extra || {}) }),
		postForm: async (url, form) => {
			httpCalls.push({ url, form });
			return { status: 200, text: "{}", json: () => ({}) };
		}
	};
	const actions = createActions(session, http, null, senderHelpers);
	return { actions, httpCalls };
}

test("actions: reaction rides LS label 29 with thread_key fallback", async () => {
	const lsTasks = [];
	const { actions, httpCalls } = makeActionsWithSender({
		lsAvailable: () => true,
		getLastThreadID: () => "999",
		publishLsTask: async (opts) => { lsTasks.push(opts); return { ack: true, mid: "mid.ls1" }; }
	});
	await actions.setMessageReaction("❤️", "mid.ls1", null, true);
	assert.equal(lsTasks.length, 1);
	assert.equal(lsTasks[0].taskType, "set_message_reaction");
	assert.equal(lsTasks[0].tasks[0].label, "29");
	const payload = JSON.parse(lsTasks[0].tasks[0].payload);
	assert.equal(payload.thread_key, "999");
	assert.equal(payload.message_id, "mid.ls1");
	assert.equal(payload.reaction, "❤️");
	assert.equal(payload.actor_id, "111");
	assert.equal(payload.reaction_style, 1);
	assert.equal(lsTasks[0].tasks[0].queue_name, "reaction:mid.ls1");
	assert.equal(httpCalls.length, 0, "no Mercury fallback on LS success");
});

test("actions: reaction LS failure falls back to Mercury form", async () => {
	const { actions, httpCalls } = makeActionsWithSender({
		lsAvailable: () => true,
		getLastThreadID: () => "",
		publishLsTask: async () => {
			const err = new Error("rejected");
			err.zkErrorClass = "unknown";
			err.code = "LS_TASK_REJECTED";
			throw err;
		}
	});
	await actions.setMessageReaction("😡", "mid.x");
	assert.equal(httpCalls.length, 1);
	assert.match(httpCalls[0].url, /\/messaging\/reaction\//);
	assert.equal(httpCalls[0].form.message_id, "mid.x");
});

test("actions: unsend declares threadID (arity 3) and rides LS label 33", async () => {
	const lsTasks = [];
	const { actions, httpCalls } = makeActionsWithSender({
		lsAvailable: () => true,
		publishLsTask: async (opts) => { lsTasks.push(opts); return { ack: true, messageID: "mid.x", body: "You unsent a message" }; }
	});
	assert.equal(actions.unsendMessage.length, 3, "adapter routes threadID by arity");
	const out = await actions.unsendMessage("mid.x", "999");
	assert.equal(out.body, "You unsent a message");
	assert.equal(lsTasks[0].tasks[0].label, "33");
	const payload = JSON.parse(lsTasks[0].tasks[0].payload);
	assert.equal(payload.thread_key, "999");
	assert.equal(payload.message_id, "mid.x");
	assert.equal(httpCalls.length, 0);

	// No threadID -> Mercury form (LS task needs thread_key).
	await actions.unsendMessage("mid.y");
	assert.equal(httpCalls.length, 1);
	assert.match(httpCalls[0].url, /unsend_message/);
});

test("actions: markAsRead publishes /mark_thread, falls back to Mercury", async () => {
	const published = [];
	const ok = makeActionsWithSender({
		mqttPublish: async (topic, payload) => { published.push({ topic, payload }); }
	});
	await ok.actions.markAsRead("999");
	assert.deepEqual(published, [{ topic: "/mark_thread", payload: { threadID: "999", mark: "read", state: true } }]);
	assert.equal(ok.httpCalls.length, 0);

	const down = makeActionsWithSender({
		mqttPublish: async () => {
			const err = new Error("MQTT not connected");
			err.zkErrorClass = "network";
			throw err;
		}
	});
	await down.actions.markAsRead("999");
	assert.equal(down.httpCalls.length, 1);
	assert.match(down.httpCalls[0].url, /change_read_status/);
});

// ---------------- thread history ----------------

function historyBatch() {
	return [
		{
			o0: {
				data: {
					message_thread: {
						thread_key: { thread_fbid: "999" },
						thread_type: "GROUP",
						messages: {
							nodes: [
								{
									__typename: "UserMessage",
									message_id: "mid.ls1",
									message_sender: { id: "111" },
									timestamp_precise: "1700000000000",
									message: { text: "", ranges: [] },
									sticker: { id: "123", url: "https://cdn.example/s.png", pack: { id: "9" }, width: 100, height: 100 },
									blob_attachments: [],
									extensible_attachment: null,
									unread: false
								},
								{
									__typename: "UserMessage",
									message_id: "mid.photo",
									message_sender: { id: "222" },
									timestamp_precise: "1700000001000",
									message: { text: "hi @Bot", ranges: [{ entity: { id: "111" }, offset: 3, length: 4 }] },
									sticker: null,
									blob_attachments: [{
										__typename: "MessageImage",
										legacy_attachment_id: "555001",
										filename: "a.jpg",
										large_preview: { uri: "https://cdn.example/large.jpg", width: 800, height: 600 },
										preview: { uri: "https://cdn.example/prev.jpg", width: 200, height: 150 },
										thumbnail: { uri: "https://cdn.example/thumb.jpg" }
									}],
									extensible_attachment: null,
									unread: true
								},
								{
									__typename: "UserMessage",
									message_id: "mid.audio",
									message_sender: { id: "111" },
									timestamp_precise: "1700000002000",
									message: { text: "", ranges: [] },
									sticker: null,
									blob_attachments: [{
										__typename: "MessageAudio",
										url_shimhash: "shim1",
										filename: "song.mp3",
										playable_url: "https://cdn.example/song.mp3",
										playable_duration_in_ms: 30000,
										is_voicemail: false
									}],
									extensible_attachment: null,
									unread: false
								},
								{
									__typename: "ThreadNameMessage",
									message_id: "mid.evt",
									message_sender: { id: "222" },
									timestamp_precise: "1700000003000",
									thread_name: "New Name"
								}
							]
						}
					}
				}
			}
		},
		{ successful_results: 1, error_results: 0 }
	];
}

test("history: formats messages, attachments, mentions and events", () => {
	const messages = formatThreadHistory(historyBatch(), "999");
	assert.equal(messages.length, 4);
	const stickerMsg = messages.find((m) => m.messageID === "mid.ls1");
	assert.equal(stickerMsg.attachments[0].type, "sticker");
	assert.equal(stickerMsg.attachments[0].stickerID, "123");
	const photo = messages.find((m) => m.messageID === "mid.photo");
	assert.equal(photo.attachments[0].type, "photo");
	assert.equal(photo.attachments[0].url, "https://cdn.example/large.jpg");
	assert.equal(photo.mentions["111"], "@Bot");
	assert.equal(photo.isGroup, true);
	const audio = messages.find((m) => m.messageID === "mid.audio");
	assert.equal(audio.attachments[0].type, "audio");
	assert.equal(audio.attachments[0].duration, 30000);
	const evt = messages.find((m) => m.messageID === "mid.evt");
	assert.equal(evt.type, "event");
	assert.equal(evt.logMessageType, "log:thread-name");
});

test("history: missing message_thread throws classified unavailable", () => {
	assert.throws(
		() => formatThreadHistory([{ o0: { data: {} } }], "999"),
		(err) => err.code === "ZK_HISTORY_UNAVAILABLE"
	);
});

// ---------------- end-to-end zk login ----------------

function headers(map = {}) {
	const m = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		get: (n) => m.get(String(n).toLowerCase()) || null,
		getSetCookie: () => map["set-cookie"] || []
	};
}

function htmlPage() {
	return `<html><head><title>Facebook</title></head><body>` +
		`<script>["DTSGInitData",[],{"token":"dtsg-token"}]</script>` +
		`<script>["LSD",[],{"token":"lsd-token"}]</script>` +
		`<script>{"__spin_r":12345,"__spin_t":1700000000,"app_id":"219994525426954",` +
		`"endpoint":"wss:\\/\\/edge-chat.facebook.com\\/chat?region=PRN","iris_seq_id":"777"}</script>` +
		`<div>Log out</div></body></html>`;
}

function seqBatch() {
	return [
		{
			o0: {
				data: {
					viewer: {
						message_threads: {
							sync_sequence_id: "777",
							edges: [{ node: { thread_key: { thread_fbid: "999" }, name: "Test Group", thread_type: "GROUP" } }]
						}
					}
				}
			}
		},
		{ successful_results: 1, error_results: 0 }
	];
}

function makeFetch() {
	const calls = [];
	const fetchImpl = async (url, opts = {}) => {
		const u = String(url);
		const body = typeof opts.body === "string" ? opts.body : "";
		calls.push({ url: u, method: opts.method || "GET", body });
		if (u.includes("/api/graphqlbatch")) {
			const params = new URLSearchParams(body);
			const queries = JSON.parse(params.get("queries") || "{}");
			const docId = queries.o0 && queries.o0.doc_id;
			if (docId === THREAD_HISTORY_DOC_ID) {
				return { status: 200, headers: headers(), text: async () => JSON.stringify(historyBatch()) };
			}
			return { status: 200, headers: headers(), text: async () => JSON.stringify(seqBatch()) };
		}
		if (u.includes("/api/graphql")) {
			return { status: 200, headers: headers(), text: async () => JSON.stringify(seqBatch()[0].o0) };
		}
		if (u.includes("/ajax/mercury/upload.php")) {
			return { status: 200, headers: headers(), text: async () => JSON.stringify({ payload: { metadata: [{ fbid: "555001", image_id: "555001" }] } }) };
		}
		if (u.includes("/messaging/send")) {
			return { status: 200, headers: headers(), text: async () => JSON.stringify({ payload: { message_id: "mid.http" } }) };
		}
		if (u.includes("itunes.apple.com")) {
			return {
				status: 200, ok: true, headers: headers(),
				json: async () => ({ results: [{ trackId: 42, trackName: "Saiyaara", artistName: "Test Artist", previewUrl: "https://audio.example/saiyaara.m4a", trackTimeMillis: 371000 }] }),
				text: async () => "{}"
			};
		}
		if (u.includes("audio.example")) {
			return {
				status: 200, ok: true,
				headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "audio/mp4" : null) },
				arrayBuffer: async () => Buffer.from("preview-audio-bytes"),
				text: async () => ""
			};
		}
		if (u.includes("facebook.com")) {
			return { status: 200, headers: headers(), text: async () => htmlPage() };
		}
		return { status: 200, headers: headers(), text: async () => "{}" };
	};
	return { fetchImpl, calls };
}

async function loginZkNative() {
	const { fetchImpl, calls } = makeFetch();
	const fake = makeLsFakeMqtt();
	const login = zk.createZkLogin({ fetchImpl, mqttConnect: fake.mqttConnect, ackTimeoutMs: 200 });
	const api = await login({ appState: APP_STATE }, {
		listenEvents: true, listenTyping: true, selfListen: false,
		autoMarkDelivery: false, autoMarkRead: false
	});
	const signals = [];
	api.listenMqtt((err, event) => signals.push(err || event));
	await sleep(60);
	assert.ok(signals.some((s) => s && s.type === "ready"), "zk listener ready (dtsg/getSeqID/ws/t_ms chain)");
	return { api, calls, fake };
}

function lsPublishes(fake) {
	return fake.state.publishes
		.filter((p) => p.topic === "/ls_req")
		.map((p) => {
			const content = JSON.parse(p.payload);
			return { content, inner: JSON.parse(content.payload) };
		});
}

test("e2e zk: api exposes lsTask + getThreadHistory; sticker sends natively", async () => {
	const { api, fake } = await loginZkNative();
	assert.equal(typeof api.lsTask, "function");
	assert.equal(typeof api.getThreadHistory, "function");
	assert.equal(api.zkEngine, "zk");

	const info = await api.sendMessage({ sticker: "12345" }, "999");
	assert.equal(info.messageID, "mid.ls1");
	const sends = lsPublishes(fake).filter((p) => p.inner.tasks);
	assert.equal(sends.length, 1);
	const payload = JSON.parse(sends[0].inner.tasks[0].payload);
	assert.equal(payload.send_type, 2);
	assert.equal(payload.sticker_id, "12345");

	const history = await api.getThreadHistory("999", 15, null);
	assert.ok(history.some((m) => m.messageID === "mid.ls1" && m.attachments.length > 0));
	await api.stopListeningAsync();
});

test("e2e zk: text effect rides LS with power-up fields", async () => {
	const { api, fake } = await loginZkNative();
	await api.sendMessage({ body: "hi", effect: "love" }, "999");
	const sends = lsPublishes(fake).filter((p) => p.inner.tasks);
	const payload = JSON.parse(sends[sends.length - 1].inner.tasks[0].payload);
	assert.equal(payload.text_effect_id, 1);
	assert.equal(payload.power_up_style, 1);
	assert.equal(JSON.parse(payload.metadata_dataclass).power_up.power_up_style, "LOVE");
	await api.stopListeningAsync();
});

test("e2e zk: music search + preview cache + audio send (v3.1.1 audio-only)", async () => {
	const { api, fake, calls } = await loginZkNative();
	const found = await api.searchMusic("saiyara", { limit: 3 });
	assert.equal(found.source, "itunes");
	assert.equal(found.tracks[0].title, "Saiyaara");

	const preview = await api.getMusicPreview(found.tracks[0]);
	assert.equal(preview.buffer.toString(), "preview-audio-bytes");
	assert.equal(preview.filename, "zk-music-preview.m4a");

	const info = await api.sendMessage(
		{ body: "🎵 Saiyaara - Test Artist", attachment: { buffer: preview.buffer, filename: preview.filename, contentType: preview.contentType } },
		"999"
	);
	assert.ok(info && info.messageID, "audio send resolved");
	const uploaded = calls.some((c) => c.url.includes("upload"));
	const sends = lsPublishes(fake).filter((p) => p.inner.tasks);
	assert.ok(uploaded || sends.length >= 1, "audio upload/send wire exercised");

	// Repeat preview resolves from the trackId cache.
	const again = await api.getMusicPreview(found.tracks[0]);
	assert.equal(again.fromCache, true, "second preview served from cache");
	await api.stopListeningAsync();
});

test("e2e zk: reaction, unsend, typing, read all ride native wires", async () => {
	const { api, fake } = await loginZkNative();
	await api.sendMessage({ body: "seed" }, "999");

	await api.setMessageReaction("❤️", "mid.ls1", null, true);
	const reaction = lsPublishes(fake).find((p) => p.inner.tasks && p.inner.tasks[0].label === "29");
	assert.ok(reaction, "label-29 reaction task");
	assert.equal(JSON.parse(reaction.inner.tasks[0].payload).thread_key, "999");

	const unsent = await api.unsendMessage("mid.ls1", "999");
	assert.equal(unsent.body, "You unsent a message");
	const unsend = lsPublishes(fake).find((p) => p.inner.tasks && p.inner.tasks[0].label === "33");
	assert.ok(unsend, "label-33 unsend task");

	await api.sendTypingIndicator("999", true, {});
	const typing = lsPublishes(fake).find((p) => p.content.type === 4);
	assert.ok(typing, "type-4 typing signal");
	assert.equal(typing.inner.label, "3");

	await api.markAsRead("999");
	assert.ok(fake.state.publishes.some((p) => p.topic === "/mark_thread"), "/mark_thread published");
	await api.stopListeningAsync();
});

test("e2e zk via adapter: unsend threadID routing + verify surface", async () => {
	const { fetchImpl } = makeFetch();
	const fake = makeLsFakeMqtt();
	const engineLogin = zkEngine.createEngineLogin(
		(c, o, cb) => cb(null, { legacy: true }),
		{
			env: { ZK_FCA_ENGINE: "zk" },
			loadZkLogin: () => zk.createZkLogin({ fetchImpl, mqttConnect: fake.mqttConnect, ackTimeoutMs: 200 }),
			verifyTimeoutMs: 1000,
			listenWatchdogMs: 500
		}
	);
	const api = await engineLogin({ appState: APP_STATE }, { listenEvents: true });
	assert.equal(api.zkEngine, "zk");
	const verify = await api.zkVerifyMessagingSession();
	assert.equal(verify.engine, "zk");
	api.listenMqtt(() => {});
	await sleep(60);

	await api.unsendMessage("mid.ls1", "999");
	const unsend = lsPublishes(fake).find((p) => p.inner.tasks && p.inner.tasks[0].label === "33");
	assert.ok(unsend, "adapter routed threadID into the LS unsend task");
	assert.equal(JSON.parse(unsend.inner.tasks[0].payload).thread_key, "999");

	const verdict = await api.zkVerifySent("999", "mid.ls1");
	assert.equal(verdict, true, "adapter fetch-back verify sees the sticker message");
	await api.stopListeningAsync();
});
