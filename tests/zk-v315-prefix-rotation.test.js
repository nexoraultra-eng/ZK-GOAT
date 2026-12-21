"use strict";

/**
 * ZK Bot v3.1.5 — prefix effect rotation (love -> fire -> gift ->
 * celebration -> love ...), per thread.
 * Run: node --test tests/zk-v315-prefix-rotation.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");

global.GoatBot = { config: { prefix: "_" }, onReaction: new Map() };
global.utils = { getPrefix: () => "_" };

const prefixCmd = require("../scripts/cmds/prefix.js");
const pingCmd = require("../scripts/cmds/ping.js");
const {
  sendEffectReply,
  EFFECT_CYCLE,
  peekEffect,
  resetEffectRotation
} = require("../scripts/cmds/assets/zkEffectReply.js");

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => { replies.push(body); return { messageID: `r${replies.length}` }; }
  };
}

function fakeApi({ failFirst = 0 } = {}) {
  const calls = [];
  let attempts = 0;
  return {
    calls,
    zkNative: {
      sendTextEffect: async (effect, text, threadID, opts) => {
        calls.push({ effect, text, threadID, opts });
        attempts += 1;
        if (attempts <= failFirst) { const e = new Error("ls down"); e.code = "ZK_TEST_FAIL"; throw e; }
        return { messageID: `fx${attempts}`, verified: true };
      }
    }
  };
}

function fakeThreadsData() {
  return { set: async () => {} };
}

async function prefixCard(api, message, threadID, messageID) {
  await prefixCmd._test.onStart({
    api, message, role: 0, args: [], commandName: "prefix",
    event: { threadID, senderID: "u1", messageID },
    threadsData: fakeThreadsData()
  });
}

test("cycle order is love -> fire -> gift -> celebration (his order)", () => {
  assert.deepEqual(EFFECT_CYCLE, ["love", "fire", "gift", "celebration"]);
});

test("one thread: 5 prefix replies rotate love, fire, gift, celebration, love", async () => {
  resetEffectRotation();
  const api = fakeApi();
  const message = fakeMessage();
  for (let i = 1; i <= 5; i++) {
    await prefixCard(api, message, "trot", `rot-${i}`);
  }
  assert.deepEqual(api.calls.map((c) => c.effect), ["love", "fire", "gift", "celebration", "love"]);
  assert.ok(api.calls.every((c) => c.threadID === "trot"));
  assert.deepEqual(message.replies, [], "no plain replies while effects succeed");
});

test("two threads rotate independently", async () => {
  resetEffectRotation();
  const api = fakeApi();
  const message = fakeMessage();
  await prefixCard(api, message, "threadA", "a1");
  await prefixCard(api, message, "threadB", "b1");
  await prefixCard(api, message, "threadA", "a2");
  await prefixCard(api, message, "threadB", "b2");
  await prefixCard(api, message, "threadA", "a3");
  assert.deepEqual(
    api.calls.map((c) => `${c.threadID}:${c.effect}`),
    ["threadA:love", "threadB:love", "threadA:fire", "threadB:fire", "threadA:gift"]
  );
});

test("fallback advances the cycle: failed love -> plain, next reply is fire", async () => {
  resetEffectRotation();
  const api = fakeApi({ failFirst: 1 });
  const message = fakeMessage();
  await prefixCard(api, message, "tfb", "fb-1");
  assert.equal(api.calls[0].effect, "love");
  assert.equal(message.replies.length, 1, "first reply fell back to plain");
  assert.equal(message.replies[0], prefixCmd._test.prefixCard("tfb"));
  await prefixCard(api, message, "tfb", "fb-2");
  assert.equal(api.calls[1].effect, "fire", "cycle advanced despite the fallback");
  assert.equal(message.replies.length, 1, "second reply rode the effect, no extra plain reply");
});

test("alive check shares the thread cycle: prefix card love, then alive fire", async () => {
  resetEffectRotation();
  pingCmd._test.seenDash.clear();
  pingCmd._test.lastReplyByThread.clear();
  const api = fakeApi();
  const message = fakeMessage();
  await prefixCard(api, message, "tshare", "share-1");
  const handler = await pingCmd._test.onChat({
    api, event: { body: "-", messageID: "share-2", threadID: "tshare" }, message, prefix: "_"
  });
  await handler();
  assert.deepEqual(api.calls.map((c) => c.effect), ["love", "fire"]);
  assert.equal(api.calls[1].text, "ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ");
});

test("no threadID: plain reply, global counter still advances", async () => {
  resetEffectRotation();
  const api = fakeApi();
  const message = fakeMessage();
  assert.equal(peekEffect(), "love");
  await sendEffectReply({ api, event: {}, message }, "hi");
  assert.deepEqual(api.calls, [], "no effect attempt without threadID");
  assert.deepEqual(message.replies, ["hi"]);
  assert.equal(peekEffect(), "fire", "global counter advanced on the fallback");
});

test("explicit effect is an override and leaves the rotation untouched", async () => {
  resetEffectRotation();
  const api = fakeApi();
  const message = fakeMessage();
  await sendEffectReply({ api, event: { threadID: "texp", messageID: "x1" }, message }, "hi", "gift");
  assert.equal(api.calls[0].effect, "gift");
  assert.equal(peekEffect("texp"), "love", "rotation still starts at love after an explicit override");
  await sendEffectReply({ api, event: { threadID: "texp", messageID: "x2" }, message }, "hi2");
  assert.equal(api.calls[1].effect, "love");
});
