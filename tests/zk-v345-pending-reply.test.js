"use strict";
/**
 * ZK Bot v3.4.5 — _pending approve-by-reply fix.
 * Live 2026-12-22 19:21 +06: replying a number to the
 * pending list did not approve. The list was registered
 * under the raw sent.messageID (ack ids can be numeric /
 * offline-threading ids that never match the string reply
 * target), and there was no fallback when reply metadata
 * was missing/mismatched — the number was silently ignored.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));

const ADMIN = "61591196174982";
const THREAD = "4752447851652499";

function setup() {
  global.GoatBot = { onReply: new Map(), config: { prefix: "_" } };
  pending._test.activeLists.clear();
  pending._test.listCache.clear();
  if (pending._test.handledThreads) pending._test.handledThreads.clear();
  const calls = { approve: [], replies: [] };
  let pendingList = [
      { threadID: "111", name: "Alice", participantIDs: ["1", "2"], folder: "PENDING" },
      { threadID: "222", name: "Bob", participantIDs: ["3"], folder: "OTHER" }
    ];
  const api = {
    getThreadList: (limit, ts, tags, cb) => cb(null, pendingList),
    handleMessageRequest: (threadID, accept, cb) => {
      calls.approve.push([String(threadID), accept]);
      pendingList = pendingList.filter(t => t.threadID !== String(threadID));
      cb(null, {});
    }
  };
  let seq = 0;
  const message = {
    reply: async (body) => {
      calls.replies.push(String(body));
      return { messageID: `mid.$list${++seq}` };
    }
  };
  return { api, message, calls };
}

async function openList(ctx) {
  await pending.onStart({
    event: { threadID: THREAD, senderID: ADMIN, body: "_pending" },
    args: [], message: ctx.message, api: ctx.api
  });
}

test("version pin 3.4.5", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.4.5");
});

test("pending: plain number in same thread approves (no reply metadata)", async () => {
  const ctx = setup();
  await openList(ctx);
  assert.equal(typeof pending.onChat, "function", "onChat fallback exists");
  await pending.onChat({
    event: { threadID: THREAD, senderID: ADMIN, body: "1" },
    message: ctx.message, api: ctx.api, role: 2
  });
  assert.deepEqual(ctx.calls.approve, [["111", true]]);
});

test("pending: plain 'reject 2' in same thread rejects", async () => {
  const ctx = setup();
  await openList(ctx);
  await pending.onChat({
    event: { threadID: THREAD, senderID: ADMIN, body: "reject 2" },
    message: ctx.message, api: ctx.api, role: 2
  });
  assert.deepEqual(ctx.calls.approve, [["222", false]]);
});

test("pending: plain number from another sender / thread does nothing", async () => {
  const ctx = setup();
  await openList(ctx);
  await pending.onChat({
    event: { threadID: THREAD, senderID: "999", body: "1" },
    message: ctx.message, api: ctx.api, role: 0
  });
  await pending.onChat({
    event: { threadID: "other-thread", senderID: ADMIN, body: "1" },
    message: ctx.message, api: ctx.api, role: 2
  });
  await pending.onChat({
    event: { threadID: THREAD, senderID: ADMIN, body: "hello" },
    message: ctx.message, api: ctx.api, role: 2
  });
  assert.deepEqual(ctx.calls.approve, []);
});

test("pending: reply + plain fallback double-fire approves once", async () => {
  const ctx = setup();
  await openList(ctx);
  const listID = [...global.GoatBot.onReply.keys()][0];
  const Reply = global.GoatBot.onReply.get(listID);
  const event = {
    threadID: THREAD, senderID: ADMIN, body: "1",
    messageReply: { messageID: listID }
  };
  // handlerAction fires onChat and onReply for the same event
  await Promise.all([
    pending.onChat({ event, message: ctx.message, api: ctx.api, role: 2 }),
    pending.onReply({ event, message: ctx.message, Reply, api: ctx.api })
  ]);
  assert.deepEqual(ctx.calls.approve, [["111", true]]);
});

test("pending: list registered under string messageID key", async () => {
  const ctx = setup();
  pending._test.registerListReply(
    { messageID: 123456789 },
    { threadID: THREAD, senderID: ADMIN },
    [{ threadID: "111", name: "Alice", count: 2, folder: "PENDING" }]
  );
  assert.ok(global.GoatBot.onReply.has("123456789"), "string key");
  assert.ok(!global.GoatBot.onReply.has(123456789), "no numeric key");
});

test("pending: expired list plain number does not approve", async () => {
  const ctx = setup();
  await openList(ctx);
  const entry = pending._test.activeLists.get(`${THREAD}:${ADMIN}`);
  const at = entry && typeof entry === "object" ? entry.at : null;
  assert.ok(at, "active list carries timestamp");
  entry.at = Date.now() - 6 * 60 * 1000;
  await pending.onChat({
    event: { threadID: THREAD, senderID: ADMIN, body: "1" },
    message: ctx.message, api: ctx.api, role: 2
  });
  assert.deepEqual(ctx.calls.approve, []);
});
