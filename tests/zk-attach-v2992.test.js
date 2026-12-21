"use strict";

/**
 * ZK Bot v2.9.92 — FCA ZK attachment delivery.
 *
 * Live 2026-12-20 21:22 +06: every _music audio send hit
 * "[ZK Send] ls fallback wire=mqtt reason=unknown" and
 * via=failed, yet the command reacted ✅. Root causes
 * pinned here:
 *  1. per-route uploadAll re-drained streams on fallback
 *     (0 bytes -> unknown upload error);
 *  2. the MQTT fallback payload carried send_type 1 with
 *     attachment_ids only (no attachment_fbids), which the
 *     server silently drops;
 *  3. LS label-46 media tasks are rejected for uploaded
 *     audio, so attachments now go Mercury-first;
 *  4. sends resolved on upload ack without any delivery
 *     verification.
 *
 * Run: node --test tests/zk-attach-v2992.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const { createSender } = require(path.join(FORK, "fb-chat-api/fca-zk/send.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));

function fakeSession() {
	return {
		options: {},
		fbDtsg: "dtsg",
		lsd: "lsd",
		getCurrentUserID: () => "100000000000001",
		userID: "100000000000001"
	};
}

function makeHttp({ uploadMeta, sendFails = false } = {}) {
	const state = { uploads: [], sends: [] };
	const meta = uploadMeta || { fbid: "555001", audio_id: "555001" };
	const http = {
		buildCommonForm: (extra) => ({ ...(extra || {}) }),
		postMultipart: async (url, fields) => {
			state.uploads.push({ url, fields });
			return {
				status: 200,
				json: () => ({ payload: { metadata: [meta] } })
			};
		},
		postForm: async (url, form) => {
			state.sends.push({ url, form });
			if (sendFails) {
				const err = new Error("mercury send rejected");
				err.zkErrorClass = "unknown";
				throw err;
			}
			return { status: 200, json: () => ({ payload: { message_id: "mid.mercury" } }) };
		}
	};
	return { http, state };
}

function makeMqtt({ lsBehavior = "ok" } = {}) {
	const state = { lsTasks: [], publishes: [] };
	const mqtt = {
		isConnected: () => true,
		publishLsTask: async (opts) => {
			state.lsTasks.push(opts);
			if (lsBehavior === "reject") {
				const err = new Error("task rejected");
				err.zkErrorClass = "unknown";
				err.code = "LS_TASK_REJECTED";
				throw err;
			}
			return { threadID: "999", messageID: "mid.ls1" };
		},
		publishLsSignal: async () => {},
		publish: (topic, payload, opts, cb) => {
			state.publishes.push({ topic, payload: String(payload) });
			if (cb) cb(null);
		},
		waitForAck: async (offlineId) => ({ messageID: "mid.mqtt", offlineThreadingId: offlineId })
	};
	return { mqtt, state };
}

function makeSender(http, mqtt, logLines = []) {
	return createSender(fakeSession(), http, null, () => mqtt, {
		log: { info: (...a) => logLines.push(a.join(" ")) }
	});
}

const audioStream = () => {
	const s = Readable.from([Buffer.from("fake-mp3-bytes")]);
	s.path = "/tmp/zk-music-preview.mp3";
	return s;
};

// ---------- send.js routing ----------

test("attach: Mercury-first route delivers audio, one upload, attach log line", async () => {
	const { http, state } = makeHttp();
	const { mqtt, state: mqttState } = makeMqtt();
	const logs = [];
	const sender = makeSender(http, mqtt, logs);
	const sent = await sender.sendMessage({ body: "cap", attachment: audioStream() }, "999");
	assert.equal(sent.route, "mercury");
	assert.equal(sent.messageID, "mid.mercury");
	assert.equal(state.uploads.length, 1, "uploaded once");
	assert.equal(mqttState.lsTasks.length, 0, "LS not tried before Mercury");
	const form = state.sends[0].form;
	assert.equal(form["audio_ids[0]"], "555001");
	assert.equal(form["attachment_ids[0]"], "555001");
	assert.equal(form.has_attachment, "true");
	assert.ok(
		logs.some((l) => /\[ZK Send\] attach kind=audio route=mercury ok=yes verify=skip ms=\d+/.test(l)),
		`attach log line present: ${logs.join(" | ")}`
	);
});

test("attach: Mercury failure falls back to LS with the SAME uploaded id (no re-upload)", async () => {
	const { http, state } = makeHttp({ sendFails: true });
	const { mqtt, state: mqttState } = makeMqtt();
	const logs = [];
	const sender = makeSender(http, mqtt, logs);
	const sent = await sender.sendMessage({ body: "cap", attachment: audioStream() }, "999");
	assert.equal(sent.route, "ls");
	assert.equal(state.uploads.length, 1, "fallback reuses the one upload");
	assert.equal(mqttState.lsTasks.length, 1);
	const payload = JSON.parse(mqttState.lsTasks[0].tasks[0].payload);
	assert.equal(payload.send_type, 3);
	assert.deepEqual(payload.attachment_fbids, ["555001"]);
	assert.ok(logs.some((l) => /attach kind=audio route=mercury ok=no/.test(l)));
	assert.ok(logs.some((l) => /attach kind=audio route=ls ok=yes/.test(l)));
});

test("attach: Mercury + LS failure falls back to MQTT with send_type 3 + attachment_fbids", async () => {
	const { http, state } = makeHttp({ sendFails: true });
	const { mqtt, state: mqttState } = makeMqtt({ lsBehavior: "reject" });
	const sender = makeSender(http, mqtt);
	const sent = await sender.sendMessage({ body: "cap", attachment: audioStream() }, "999");
	assert.equal(sent.route, "mqtt");
	assert.equal(state.uploads.length, 1, "stream drained once across all routes");
	const pub = mqttState.publishes.find((p) => p.topic === "/send_message2");
	assert.ok(pub, "mqtt publish happened");
	const payload = JSON.parse(pub.payload);
	assert.equal(payload.send_type, 3, "media send_type");
	assert.deepEqual(payload.attachment_fbids, ["555001"]);
	assert.deepEqual(payload.attachment_ids, ["555001"]);
});

test("attach: drained stream re-upload reuses cached bytes (route retry shape)", async () => {
	const { http, state } = makeHttp({ sendFails: true });
	const { mqtt } = makeMqtt({ lsBehavior: "reject" });
	const sender = makeSender(http, mqtt);
	const stream = audioStream();
	// First send: mercury fails, LS rejects, MQTT acks.
	await sender.sendMessage({ body: "cap", attachment: stream }, "999");
	// Second send with the SAME (now drained) stream object
	// must still upload the cached bytes, not 0 bytes.
	const sent2 = await sender.sendMessage({ body: "cap", attachment: stream }, "999");
	assert.equal(sent2.route, "mqtt");
	assert.equal(state.uploads.length, 2);
	const secondUpload = state.uploads[1].fields.upload_1024; // v2.9.94 spec change: legacy upload field name
	assert.ok(secondUpload.buffer.length > 0, "cached bytes re-uploaded");
});

test("attach: zkAttachRoute=ls skips Mercury (adapter verify-retry route)", async () => {
	const { http, state } = makeHttp();
	const { mqtt, state: mqttState } = makeMqtt();
	const sender = makeSender(http, mqtt);
	const sent = await sender.sendMessage(
		{ body: "cap", attachment: audioStream(), zkAttachRoute: "ls" },
		"999"
	);
	assert.equal(sent.route, "ls");
	assert.equal(state.sends.length, 0, "Mercury skipped");
	assert.equal(mqttState.lsTasks.length, 1);
});

test("text sends keep LS-first routing (no Mercury detour)", async () => {
	const { http, state } = makeHttp();
	const { mqtt, state: mqttState } = makeMqtt();
	const sender = makeSender(http, mqtt);
	const sent = await sender.sendMessage("hello", "999");
	assert.equal(sent.route, "ls");
	assert.equal(state.sends.length, 0);
	assert.equal(mqttState.lsTasks.length, 1);
});

// ---------- zkEngine verification ----------

function makeEngineApi({ historySequence, sendResults }) {
	const state = { sends: [], httpSends: [], historyCalls: 0 };
	const api = {
		getCurrentUserID: () => "100000000000001",
		getAppState: () => [{ key: "c_user", value: "100000000000001" }],
		setOptions: () => {},
		isMqttConnected: () => true,
		sendMessage: async (msg, threadID) => {
			state.sends.push({ msg, threadID });
			const r = sendResults[Math.min(state.sends.length - 1, sendResults.length - 1)];
			return { threadID: String(threadID), ...r };
		},
		OldMessage: (msg, threadID, cb) => {
			state.httpSends.push({ msg, threadID });
			cb(null, { threadID: String(threadID), messageID: "mid.http-retry", route: "mercury" });
		},
		sendTypingIndicator: (threadID, isTyping, options, callback) => {
			if (typeof callback === "function") callback(null, true);
			return Promise.resolve(true);
		},
		getThreadHistory: async () => {
			const idx = Math.min(state.historyCalls, historySequence.length - 1);
			state.historyCalls += 1;
			const h = historySequence[idx];
			if (h === "error") throw new Error("history unavailable");
			return h;
		},
		listenMqtt: () => {
			const { EventEmitter } = require("node:events");
			const e = new EventEmitter();
			e.stopListening = (cb) => cb && cb();
			e.stopListeningAsync = async () => {};
			return e;
		}
	};
	return { api, state };
}

async function loginEngine(api) {
	const log = { lines: [], info: (...a) => log.lines.push(a.join(" ")), warn: (...a) => log.lines.push(a.join(" ")), error: () => {} };
	const login = zkEngine.createEngineLogin(
		(creds, opts, cb) => cb(new Error("legacy unused")),
		{
			env: { ZK_FCA_ENGINE: "zk" },
			log,
			loadZkLogin: () => (creds, opts, cb) => cb(null, api),
			attachVerifyDelayMs: 0,
			attachVerifyRetryDelayMs: 0
		}
	);
	const adapted = await login({ appState: [{ key: "c_user", value: "100000000000001" }] }, {});
	return { adapted, log };
}

const attachHistory = (messageID) => [
	{ messageID, senderID: "100000000000001", timestamp: Date.now(), attachments: [{ type: "audio" }] }
];
const emptyHistory = () => [
	{ messageID: "mid.other", senderID: "2002", timestamp: Date.now(), attachments: [] }
];

test("engine: attachment send verified by fetch-back resolves verified=true", async () => {
	const { api, state } = makeEngineApi({
		historySequence: [attachHistory("mid.1")],
		sendResults: [{ messageID: "mid.1", route: "mercury" }]
	});
	const { adapted, log } = await loginEngine(api);
	const sent = await adapted.sendMessage(
		{ body: "cap", attachment: { path: "/tmp/song.mp3", filename: "song.mp3" } },
		"999"
	);
	assert.equal(sent.verified, true);
	assert.equal(state.sends.length, 1, "no retry needed");
	assert.equal(state.httpSends.length, 0);
	assert.ok(
		log.lines.some((l) => /\[ZK Send\] attach kind=audio route=mercury ok=yes verify=ok/.test(l)),
		`verify=ok log: ${log.lines.join(" | ")}`
	);
});

test("engine: unverified attachment retries once via alternate route, then resolves", async () => {
	// First send (LS route) never lands; history empty twice;
	// HTTP retry lands.
	const { api, state } = makeEngineApi({
		historySequence: [emptyHistory(), emptyHistory(), attachHistory("mid.http-retry")],
		sendResults: [{ messageID: "mid.lost", route: "ls" }]
	});
	const { adapted, log } = await loginEngine(api);
	const sent = await adapted.sendMessage(
		{ body: "cap", attachment: { path: "/tmp/song.mp3", filename: "song.mp3" } },
		"999"
	);
	assert.equal(sent.messageID, "mid.http-retry");
	assert.equal(sent.verified, true);
	assert.equal(state.httpSends.length, 1, "one alternate-route retry");
	assert.ok(log.lines.some((l) => /attach kind=audio route=ls ok=yes verify=fail/.test(l)));
	assert.ok(log.lines.some((l) => /attach kind=audio route=mercury ok=yes verify=ok/.test(l)));
});

test("engine: attachment missing after retry throws ZK_ATTACH_UNVERIFIED (caller reacts ❌)", async () => {
	const { api, state } = makeEngineApi({
		historySequence: [emptyHistory(), emptyHistory(), emptyHistory(), emptyHistory()],
		sendResults: [{ messageID: "mid.lost", route: "mercury" }]
	});
	const { adapted, log } = await loginEngine(api);
	await assert.rejects(
		adapted.sendMessage({ body: "cap", attachment: { path: "/tmp/song.mp3", filename: "song.mp3" } }, "999"),
		(err) => err.code === "ZK_ATTACH_UNVERIFIED"
	);
	// Mercury-first failure retries via LS-forced rawSend.
	assert.equal(state.sends.length, 2);
	assert.equal(state.sends[1].msg.zkAttachRoute, "ls");
	assert.ok(log.lines.some((l) => /attach kind=audio route=mercury ok=no verify=fail/.test(l)));
});

test("engine: history unavailable is verify=skip, send still resolves", async () => {
	const { api } = makeEngineApi({
		historySequence: ["error"],
		sendResults: [{ messageID: "mid.1", route: "mercury" }]
	});
	const { adapted, log } = await loginEngine(api);
	const sent = await adapted.sendMessage(
		{ body: "cap", attachment: { path: "/tmp/clip.mp4", filename: "clip.mp4" } },
		"999"
	);
	assert.equal(sent.messageID, "mid.1");
	assert.equal(sent.verified, false);
	assert.ok(log.lines.some((l) => /attach kind=video route=mercury ok=yes verify=skip/.test(l)));
});

test("engine: text sends skip attachment verification entirely", async () => {
	const { api, state } = makeEngineApi({
		historySequence: [attachHistory("mid.1")],
		sendResults: [{ messageID: "mid.1", route: "ls" }]
	});
	const { adapted, log } = await loginEngine(api);
	const sent = await adapted.sendMessage("hello", "999");
	assert.equal(sent.messageID, "mid.1");
	assert.equal(state.historyCalls, 0, "no history fetch for text");
	assert.ok(!log.lines.some((l) => /attach kind=/.test(l)));
});

// ---------- version pin ----------

test("v2.9.92 version pin", () => {
	const pkg = require(path.join(FORK, "package.json"));
	assert.equal(pkg.version, "2.9.96");
});
