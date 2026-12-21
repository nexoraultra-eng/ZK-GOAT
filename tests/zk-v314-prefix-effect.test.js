"use strict";

/**
 * ZK Bot v3.1.4 — prefix replies ride the native text-effect wire.
 * Run: node --test tests/zk-v314-prefix-effect.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");

global.GoatBot = { config: { prefix: "_" }, onReaction: new Map() };
global.utils = { getPrefix: () => "_" };

const prefixCmd = require("../scripts/cmds/prefix.js");
const pingCmd = require("../scripts/cmds/ping.js");
const { sendEffectReply, DEFAULT_EFFECT } = require("../scripts/cmds/assets/zkEffectReply.js");

const EVENT = { threadID: "t1", senderID: "u1", messageID: "e1" };

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => { replies.push(body); return { messageID: `r${replies.length}` }; }
  };
}

function fakeApi({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    zkNative: {
      sendTextEffect: async (effect, text, threadID, opts) => {
        calls.push({ effect, text, threadID, opts });
        if (fail) { const e = new Error("ls down"); e.code = "ZK_TEST_FAIL"; throw e; }
        return { messageID: "fx1", verified: true };
      }
    }
  };
}

function fakeThreadsData() {
  return { set: async () => {} };
}

test("helper: default effect is love (proven wire)", () => {
  assert.equal(DEFAULT_EFFECT, "love");
});

test("prefix card: sent via native effect path, exact card text, reply quoted", async () => {
  const api = fakeApi();
  const message = fakeMessage();
  await prefixCmd._test.onStart({ api, message, role: 0, args: [], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].effect, "love");
  assert.equal(api.calls[0].threadID, "t1");
  assert.equal(api.calls[0].opts.replyToMessage, "e1");
  assert.equal(api.calls[0].text, prefixCmd._test.prefixCard("t1"));
  assert.deepEqual(message.replies, [], "no plain reply when effect succeeds");
});

test("prefix card: effect failure falls back to plain reply (never lost)", async () => {
  const api = fakeApi({ fail: true });
  const message = fakeMessage();
  await prefixCmd._test.onStart({ api, message, role: 0, args: [], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.equal(api.calls.length, 1);
  assert.equal(message.replies.length, 1);
  assert.equal(message.replies[0], prefixCmd._test.prefixCard("t1"));
});

test("prefix card: no zkNative (api missing) falls back to plain reply", async () => {
  const message = fakeMessage();
  await prefixCmd._test.onStart({ message, role: 0, args: [], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.equal(message.replies.length, 1);
  assert.match(message.replies[0], /ᴘʀᴇғɪx ɪɴғᴏ/);
});

test("bare \"prefix\" chat: card via effect path", async () => {
  prefixCmd._test.seenBarePrefix.clear();
  const api = fakeApi();
  const message = fakeMessage();
  const handler = await prefixCmd._test.onChat({ api, event: { ...EVENT, body: "prefix", messageID: "bare-fx" }, message });
  await handler();
  assert.equal(api.calls.length, 1);
  assert.match(api.calls[0].text, /ᴘʀᴇғɪx ɪɴғᴏ/);
  assert.deepEqual(message.replies, []);
});

test("alive check: reply via native effect path, exact text", async () => {
  pingCmd._test.seenDash.clear();
  pingCmd._test.lastReplyByThread.clear();
  const api = fakeApi();
  const message = fakeMessage();
  const handler = await pingCmd._test.onChat({ api, event: { body: "-", messageID: "alive-fx", threadID: "tafx" }, message, prefix: "_" });
  await handler();
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].effect, "love");
  assert.equal(api.calls[0].text, "ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ");
  assert.deepEqual(message.replies, []);
});

test("alive check: effect failure falls back to plain reply", async () => {
  pingCmd._test.seenDash.clear();
  pingCmd._test.lastReplyByThread.clear();
  const api = fakeApi({ fail: true });
  const message = fakeMessage();
  const handler = await pingCmd._test.onChat({ api, event: { body: "-", messageID: "alive-fx2", threadID: "tafx2" }, message, prefix: "_" });
  await handler();
  assert.equal(api.calls.length, 1);
  assert.deepEqual(message.replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("helper: explicit effect passes through; missing event.threadID -> plain", async () => {
  const api = fakeApi();
  const message = fakeMessage();
  await sendEffectReply({ api, event: EVENT, message }, "hi", "fire");
  assert.equal(api.calls[0].effect, "fire");
  await sendEffectReply({ api, event: {}, message }, "hi2");
  assert.equal(api.calls.length, 1, "no effect attempt without threadID");
  assert.deepEqual(message.replies, ["hi2"]);
});
