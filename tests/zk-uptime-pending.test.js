"use strict";

/**
 * ZK Bot v2.3.8 — uptime + pending command mock tests.
 *
 * No real Facebook connection: commands run against a fake
 * message/api harness. Covers: uptime report format + latency
 * handling, pending list/approve/reject flows, cache TTL,
 * number resolution errors, API error classification, and the
 * zkEngine getThreadList/handleMessageRequest wrappers.
 *
 * Run: node --test tests/zk-uptime-pending.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));

function fakeMessage() {
	const replies = [];
	return {
		replies,
		reply: async (text) => {
			replies.push(String(text));
			return { messageID: `m${replies.length}` };
		}
	};
}

function fakeThreads() {
	return [
		{ threadID: "111", name: "Family Group", participantIDs: ["1", "2", "3"], folder: "PENDING" },
		{ threadID: "222", name: null, participants: [{ name: "Rahim" }, { name: "Karim" }], folder: "OTHER" },
		{ threadID: "333", threadName: "Old Chat", participantIDs: ["9"], folder: "PENDING" }
	];
}

function fakeApi(overrides = {}) {
	const calls = { getThreadList: [], handleMessageRequest: [] };
	const api = {
		calls,
		getThreadList(limit, timestamp, tags, callback) {
			calls.getThreadList.push({ limit, timestamp, tags });
			callback(null, fakeThreads());
		},
		handleMessageRequest(threadID, accept, callback) {
			calls.handleMessageRequest.push({ threadID, accept });
			callback(null);
		},
		...overrides
	};
	return api;
}

const EVENT = { senderID: "999", threadID: "555", timestamp: String(Date.now() - 120) };

// ---------- uptime ----------

test("uptime: config matches spec", () => {
	assert.equal(uptime.config.name, "uptime");
	assert.deepEqual(uptime.config.aliases, ["upt", "runtime"]);
	assert.equal(uptime.config.category, "info");
	assert.equal(uptime.config.role, 0);
});

test("uptime: formatDuration covers d/h/m/s", () => {
	const f = uptime._test.formatDuration;
	assert.equal(f(5), "5s");
	assert.equal(f(65), "1m 5s");
	assert.equal(f(3661), "1h 1m 1s");
	assert.equal(f(90061), "1d 1h 1m 1s");
	assert.equal(f(-10), "0s");
});

test("uptime: report contains runtime, Dhaka start, node, memory, cpu, latency", async () => {
	const message = fakeMessage();
	await uptime.onStart({ event: EVENT, message });
	const text = message.replies[0];
	assert.match(text, /ZK Bot Uptime/);
	assert.match(text, /Running for: /);
	assert.match(text, /Asia\/Dhaka/);
	assert.match(text, /Node: v\d+/);
	assert.match(text, /Memory: RSS [\d.]+ MB \| Heap [\d.]+ MB/);
	assert.match(text, /CPU cores: \d+/);
	assert.match(text, /Load avg \(1\/5\/15m\): /);
	assert.match(text, /Message latency: \d+ms/);
});

test("uptime: missing/stale timestamp shows n/a latency, never crashes", async () => {
	const message = fakeMessage();
	await uptime.onStart({ event: { senderID: "1" }, message });
	assert.match(message.replies[0], /Message latency: n\/a/);
	const report = uptime._test.buildUptimeReport({ timestamp: "not-a-number" });
	assert.match(report, /Message latency: n\/a/);
});

// ---------- pending ----------

test("pending: config matches spec (owner category like guard, role 2)", () => {
	assert.equal(pending.config.name, "pending");
	assert.deepEqual(pending.config.aliases, ["pend"]);
	assert.equal(pending.config.category, "owner");
	assert.equal(pending.config.role, 2);
});

test("pending: list shows numbered threads with name + participant count", async () => {
	const message = fakeMessage();
	const api = fakeApi();
	await pending.onStart({ event: EVENT, args: [], message, api });
	const text = message.replies[0];
	assert.match(text, /Pending message requests \(3\)/);
	assert.match(text, /1\. Family Group — 3 jon \[PENDING\]/);
	assert.match(text, /2\. Rahim, Karim — 2 jon \[OTHER\]/);
	assert.match(text, /3\. Old Chat — 1 jon \[PENDING\]/);
	assert.deepEqual(api.calls.getThreadList[0].tags, ["PENDING", "OTHER"]);
});

test("pending: approve <n> resolves cached number and calls handleMessageRequest(true)", async () => {
	const message = fakeMessage();
	const api = fakeApi();
	await pending.onStart({ event: EVENT, args: [], message, api });
	await pending.onStart({ event: EVENT, args: ["approve", "2"], message, api });
	assert.deepEqual(api.calls.handleMessageRequest, [{ threadID: "222", accept: true }]);
	assert.match(message.replies[1], /Approved: "Rahim, Karim"/);
	// cache cleared after action
	assert.equal(pending._test.getCachedList(EVENT.senderID), null);
});

test("pending: reject <n> calls handleMessageRequest(false)", async () => {
	const message = fakeMessage();
	const api = fakeApi();
	await pending.onStart({ event: EVENT, args: ["reject", "1"], message, api });
	assert.deepEqual(api.calls.handleMessageRequest, [{ threadID: "111", accept: false }]);
	assert.match(message.replies[0], /Rejected: "Family Group"/);
});

test("pending: bad numbers and unknown subcommands reply plainly", async () => {
	const message = fakeMessage();
	const api = fakeApi();
	await pending.onStart({ event: EVENT, args: ["approve", "abc"], message, api });
	assert.match(message.replies[0], /Sothik number dao/);
	await pending.onStart({ event: EVENT, args: ["approve", "99"], message, api });
	assert.match(message.replies[1], /99 number e kono thread nai/);
	await pending.onStart({ event: EVENT, args: ["bogus"], message, api });
	assert.match(message.replies[2], /Usage:/);
	assert.equal(api.calls.handleMessageRequest.length, 0);
});

test("pending: empty folder list is friendly", async () => {
	const message = fakeMessage();
	const api = fakeApi({ getThreadList: (l, t, tags, cb) => cb(null, []) });
	await pending.onStart({ event: EVENT, args: [], message, api });
	assert.match(message.replies[0], /Pending folder faka/);
});

test("pending: API errors are classified and never crash", async () => {
	const message = fakeMessage();
	const api = fakeApi({
		getThreadList: (l, t, tags, cb) => cb({ error: "Not logged in" })
	});
	await pending.onStart({ event: EVENT, args: [], message, api });
	assert.match(message.replies[0], /\[auth\]/);

	const message2 = fakeMessage();
	const api2 = fakeApi({
		handleMessageRequest: (id, accept, cb) => cb(new Error("socket hang up"))
	});
	// Fresh sender so no earlier test's cached list leaks in.
	await pending.onStart({ event: { ...EVENT, senderID: "777" }, args: ["approve", "1"], message: message2, api: api2 });
	assert.match(message2.replies[0], /\[network\]/);
});

test("pending: cache expires after TTL", () => {
	const { cacheList, getCachedList, listCache } = pending._test;
	cacheList("ttl-user", [{ threadID: "1", name: "X", count: 1, folder: "PENDING" }]);
	assert.ok(getCachedList("ttl-user"));
	listCache.get("ttl-user").at = Date.now() - 6 * 60 * 1000;
	assert.equal(getCachedList("ttl-user"), null);
});

// ---------- zkEngine wrappers ----------

function fakeNxApi(overrides = {}) {
	return {
		listenMqtt: () => ({ stopListening: (cb) => cb && cb() }),
		sendMessage: async () => ({ messageID: "x" }),
		getAppState: () => [],
		getCurrentUserID: () => "123",
		setOptions: () => {},
		sendTypingIndicator: () => {},
		getThreadList: (limit, timestamp, tags, cb) => cb(null, [{ threadID: "1" }]),
		handleMessageRequest: (id, accept, cb) => cb(null),
		...overrides
	};
}

function fakeLog() {
	const lines = [];
	return { lines, info: (...a) => lines.push(a.join(" ")), warn: (...a) => lines.push(a.join(" ")), error: (...a) => lines.push(a.join(" ")) };
}

test("zkEngine: getThreadList wrapper resolves via promise and callback", async () => {
	const api = zkEngine.adaptApi(fakeNxApi(), { log: fakeLog() });
	const data = await api.getThreadList(10, null, ["PENDING"]);
	assert.deepEqual(data, [{ threadID: "1" }]);
	const viaCb = await new Promise((resolve, reject) =>
		api.getThreadList(10, null, ["PENDING"], (err, d) => (err ? reject(err) : resolve(d))));
	assert.deepEqual(viaCb, [{ threadID: "1" }]);
});

test("zkEngine: handleMessageRequest wrapper passes boolean and classifies errors", async () => {
	const seen = [];
	const api = zkEngine.adaptApi(fakeNxApi({
		handleMessageRequest: (id, accept, cb) => { seen.push({ id, accept }); cb(null); }
	}), { log: fakeLog() });
	await api.handleMessageRequest("42", true);
	assert.deepEqual(seen, [{ id: "42", accept: true }]);

	const failing = zkEngine.adaptApi(fakeNxApi({
		handleMessageRequest: (id, accept, cb) => cb({ error: "Not logged in" })
	}), { log: fakeLog() });
	await assert.rejects(
		() => failing.handleMessageRequest("42", false),
		(err) => err.zkErrorClass === "auth"
	);
});

test("zkEngine: missing thread APIs reject with classified error, not crash", async () => {
	const api = zkEngine.adaptApi(fakeNxApi({ getThreadList: undefined, handleMessageRequest: undefined }), { log: fakeLog() });
	await assert.rejects(() => api.getThreadList(10, null, ["PENDING"]), (err) => err.zkErrorClass === "unknown");
	await assert.rejects(() => api.handleMessageRequest("1", true), (err) => err.zkErrorClass === "unknown");
});
