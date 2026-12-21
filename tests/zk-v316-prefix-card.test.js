"use strict";

/**
 * ZK Bot v3.1.6 — compact prefix card so the native text-effect
 * background renders (Messenger does not apply it to the long
 * boxed card). Header + info lines unchanged; border lines gone.
 * Run: node --test tests/zk-v316-prefix-card.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

global.GoatBot = { config: { prefix: "_" }, onReaction: new Map() };
global.utils = { getPrefix: (threadID) => (threadID === "t-custom" ? "!" : "_") };
global.client = { dirConfig: path.join(os.tmpdir(), `zk-v316-config-${Date.now()}.json`) };

const prefixCmd = require("../scripts/cmds/prefix.js");

const COMPACT = [
  "「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎",
  "🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : _",
  "🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : _"
].join("\n");

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => { replies.push(body); return { messageID: `r${replies.length}` }; }
  };
}

function fakeApi() {
  const calls = [];
  return {
    calls,
    zkNative: {
      sendTextEffect: async (effect, text, threadID, opts) => {
        calls.push({ effect, text, threadID, opts });
        return { messageID: "fx1", verified: true };
      }
    }
  };
}

function fakeThreadsData() {
  const sets = [];
  return { sets, set: async (threadID, value, key) => { sets.push([key, value]); } };
}

test("compact card: exact text, no box-border lines, short", () => {
  const card = prefixCmd._test.prefixCard("t1");
  assert.equal(card, COMPACT);
  assert.doesNotMatch(card, /[╭│╰─]/);
  assert.equal(card.split("\n").length, 3);
  assert.ok(card.length < 80, `card stays short for effect render (len=${card.length})`);
});

test("compact card: custom group prefix still shown", () => {
  assert.equal(prefixCmd._test.prefixCard("t-custom"), [
    "「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎",
    "🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : _",
    "🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : !"
  ].join("\n"));
});

test("info + reset sends use the compact card via effect path", async () => {
  const api = fakeApi();
  const message = fakeMessage();
  const event = { threadID: "t316", senderID: "u1", messageID: "e316" };
  await prefixCmd._test.onStart({ api, message, role: 0, args: [], commandName: "prefix", event, threadsData: fakeThreadsData() });
  await prefixCmd._test.onStart({ api, message, role: 0, args: ["reset"], commandName: "prefix", event, threadsData: fakeThreadsData() });
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[0].text, COMPACT);
  assert.equal(api.calls[1].text, COMPACT);
  // Rotation unchanged: love then fire in the same thread.
  assert.equal(api.calls[0].effect, "love");
  assert.equal(api.calls[1].effect, "fire");
  assert.deepEqual(message.replies, []);
});

test("global -g confirmation uses the compact card", async () => {
  const api = fakeApi();
  const message = fakeMessage();
  const event = { threadID: "t316g", senderID: "u1", messageID: "e316g" };
  await prefixCmd._test.onStart({ api, message, role: 2, args: ["!", "-g"], commandName: "prefix", event, threadsData: fakeThreadsData() });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].text, [
    "「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎",
    "🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : !",
    "🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : _"
  ].join("\n"));
  global.GoatBot.config.prefix = "_";
  fs.rmSync(global.client.dirConfig, { force: true });
});

test("reaction-confirm send uses the compact card", async () => {
  const api = fakeApi();
  const message = fakeMessage();
  const event = { threadID: "t316r", senderID: "u1", messageID: "e316r" };
  await prefixCmd._test.onReaction({
    api,
    message,
    threadsData: fakeThreadsData(),
    event: { ...event, userID: "u1" },
    Reaction: { author: "u1", newPrefix: "#" }
  });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].text, COMPACT);
});

test("bare \"prefix\" send uses the compact card", async () => {
  prefixCmd._test.seenBarePrefix.clear();
  const api = fakeApi();
  const message = fakeMessage();
  const handler = await prefixCmd._test.onChat({
    api,
    event: { threadID: "t316b", senderID: "u1", messageID: "bare316", body: "prefix" },
    message
  });
  await handler();
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].text, COMPACT);
});
