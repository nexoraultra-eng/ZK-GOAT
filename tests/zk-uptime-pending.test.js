"use strict";

/**
 * ZK Bot v2.3.8/v2.3.9 — uptime + pending command mock tests.
 *
 * No real Facebook connection: commands run against a fake
 * message/api harness. Covers: uptime report format + latency
 * handling, pending list/approve/reject flows, cache TTL,
 * number resolution errors, API error classification, the
 * zkEngine getThreadList/handleMessageRequest wrappers, and
 * (v2.3.9) reply-with-number approve: onReply registration,
 * bare-number approve, reject prefix, non-owner denial,
 * out-of-range hint, and list refresh after an action.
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
			// v2.8.0: keep the raw form (uptime replies are { body, effect })
			replies.push(text);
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

test("uptime: compact report has runtime, Dhaka start, latency, cores, RAM, commands", async () => {
	const message = fakeMessage();
	await uptime.onStart({ event: EVENT, message });
	// v2.8.0: the report goes out as an effect form ({ body, effect })
	const reply = message.replies[0];
	const text = typeof reply === "string" ? reply : reply.body;
	assert.match(String(reply.effect || ""), /^avatar_/);
	assert.match(text, /ZK Bot Uptime/);
	assert.match(text, /Running for: /);
	assert.match(text, /Asia\/Dhaka/);
	assert.match(text, /Latency: \d+ms/);
	assert.match(text, /CPU cores: \d+/);
	assert.match(text, /RAM: [\d.]+ GB \/ [\d.]+ GB/);
});

test("uptime: compact report drops the system dump (v2.9.1)", () => {
	const report = uptime._test.buildUptimeReport(EVENT, Date.now(), { commands: 96 });
	assert.match(report, /Commands: 96/);
	assert.doesNotMatch(report, /Node: v\d+/);
	assert.doesNotMatch(report, /RSS/);
	assert.doesNotMatch(report, /CPU threads/);
	assert.doesNotMatch(report, /Load avg/);
	assert.doesNotMatch(report, /Platform/);
	assert.doesNotMatch(report, /Users:/);
	assert.doesNotMatch(report, /Threads:/);
});

test("uptime: missing/stale timestamp shows n/a latency, never crashes", async () => {
	const message = fakeMessage();
	await uptime.onStart({ event: { senderID: "1" }, message });
	const reply = message.replies[0];
	assert.match(typeof reply === "string" ? reply : reply.body, /Latency: n\/a/);
	const report = uptime._test.buildUptimeReport({ timestamp: "not-a-number" });
	assert.match(report, /Latency: n\/a/);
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

// ---------- pending: reply-with-number approve (v2.3.9) ----------

function statefulApi(initial) {
	let threads = initial.map((t) => ({ ...t }));
	const calls = { getThreadList: [], handleMessageRequest: [] };
	return {
		calls,
		getThreadList(limit, timestamp, tags, cb) {
			calls.getThreadList.push({ limit, timestamp, tags });
			cb(null, threads.map((t) => ({ ...t })));
		},
		handleMessageRequest(threadID, accept, cb) {
			calls.handleMessageRequest.push({ threadID, accept });
			threads = threads.filter((t) => t.threadID !== threadID);
			cb(null);
		}
	};
}

function setupGoatBot(t) {
	global.GoatBot = { onReply: new Map(), config: { prefix: "_" } };
	pending._test.listCache.clear();
	pending._test.activeLists.clear();
	t.after(() => { delete global.GoatBot; });
}

test("pending: parseReplyAction grammar (bare number, approve/a, reject/r, junk)", () => {
	const parse = pending._test.parseReplyAction;
	assert.deepEqual(parse("1"), { action: "approve", n: 1 });
	assert.deepEqual(parse(" 10 "), { action: "approve", n: 10 });
	assert.deepEqual(parse("approve 2"), { action: "approve", n: 2 });
	assert.deepEqual(parse("a 3"), { action: "approve", n: 3 });
	assert.deepEqual(parse("reject 1"), { action: "reject", n: 1 });
	assert.deepEqual(parse("R 2"), { action: "reject", n: 2 });
	assert.equal(parse("hello"), null);
	assert.equal(parse("1 hello"), null);
	assert.equal(parse(""), null);
	assert.equal(parse(undefined), null);
});

test("pending: list registers onReply with footer instruction", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	assert.match(message.replies[0], /Reply diye number dao — approve hoye jabe \(reject korte: reject <number>\)/);
	assert.equal(global.GoatBot.onReply.size, 1);
	const entry = global.GoatBot.onReply.get("m1");
	assert.equal(entry.commandName, "pending");
	assert.equal(entry.author, EVENT.senderID);
	assert.equal(entry.messageID, "m1");
	assert.equal(entry.threads.length, 3);
	assert.equal(entry.threads[0].threadID, "111");
});

test("pending: second list replaces the first (one active list per thread+admin)", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	await pending.onStart({ event: EVENT, args: [], message, api });
	assert.equal(global.GoatBot.onReply.size, 1);
	assert.ok(global.GoatBot.onReply.has("m2"));
	assert.ok(!global.GoatBot.onReply.has("m1"));
});

test("pending: replying with a bare number approves and refreshes the list", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, body: "2" }, message, Reply, api });
	assert.deepEqual(api.calls.handleMessageRequest, [{ threadID: "222", accept: true }]);
	assert.match(message.replies[1], /Approved: "Rahim, Karim"/);
	// refreshed list sent with a fresh registration; old one gone
	assert.match(message.replies[2], /Pending message requests \(2\)/);
	assert.match(message.replies[2], /1\. Family Group/);
	assert.ok(!global.GoatBot.onReply.has("m1"));
	assert.equal(global.GoatBot.onReply.size, 1);
	const fresh = [...global.GoatBot.onReply.values()][0];
	assert.equal(fresh.threads.length, 2);
	assert.equal(fresh.threads[0].threadID, "111");
});

test("pending: reply 'reject <n>' rejects; refreshed list renumbers", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, body: "reject 1" }, message, Reply, api });
	assert.deepEqual(api.calls.handleMessageRequest, [{ threadID: "111", accept: false }]);
	assert.match(message.replies[1], /Rejected: "Family Group"/);
	assert.match(message.replies[2], /Pending message requests \(2\)/);
	assert.match(message.replies[2], /1\. Rahim, Karim/);
});

test("pending: approving the last request says none remain and clears onReply", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi([{ threadID: "111", name: "Family Group", participantIDs: ["1"], folder: "PENDING" }]);
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, body: "1" }, message, Reply, api });
	assert.deepEqual(api.calls.handleMessageRequest, [{ threadID: "111", accept: true }]);
	assert.match(message.replies[1], /Approved: "Family Group"/);
	assert.match(message.replies[2], /Ar kono pending request nai/);
	assert.equal(global.GoatBot.onReply.size, 0);
});

test("pending: non-owner number reply is denied; non-owner chat stays silent", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, senderID: "4242", body: "1" }, message, Reply, api });
	assert.match(message.replies[1], /Shudhu admin approve korte parbe/);
	assert.equal(api.calls.handleMessageRequest.length, 0);
	const before = message.replies.length;
	await pending.onReply({ event: { ...EVENT, senderID: "4242", body: "hello bhai" }, message, Reply, api });
	assert.equal(message.replies.length, before); // silent
	assert.equal(api.calls.handleMessageRequest.length, 0);
});

test("pending: owner out-of-range number gets a hint and list stays active", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = statefulApi(fakeThreads());
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, body: "9" }, message, Reply, api });
	assert.match(message.replies[1], /9 number e kono thread nai \(mot 3 ta\)/);
	assert.equal(api.calls.handleMessageRequest.length, 0);
	assert.ok(global.GoatBot.onReply.has("m1")); // still active for a correct reply
	// unrelated owner chat is silent too
	const before = message.replies.length;
	await pending.onReply({ event: { ...EVENT, body: "nice" }, message, Reply, api });
	assert.equal(message.replies.length, before);
});

test("pending: reply action API error is classified and list stays active", async (t) => {
	setupGoatBot(t);
	const message = fakeMessage();
	const api = fakeApi({
		handleMessageRequest: (id, accept, cb) => cb(new Error("socket hang up"))
	});
	await pending.onStart({ event: EVENT, args: [], message, api });
	const Reply = global.GoatBot.onReply.get("m1");
	await pending.onReply({ event: { ...EVENT, body: "1" }, message, Reply, api });
	assert.match(message.replies[1], /\[network\]/);
	assert.ok(global.GoatBot.onReply.has("m1")); // retry possible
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
