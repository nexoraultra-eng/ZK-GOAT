"use strict";

/**
 * ZK Bot v2.9.9 — prefix card command mock tests.
 * Run: node --test tests/zk-prefix-v299.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

global.GoatBot = {
  config: { prefix: "_" },
  onReaction: new Map()
};
global.utils = { getPrefix: (threadID) => (threadID === "t-custom" ? "!" : "_") };
global.client = { dirConfig: path.join(os.tmpdir(), `zk-prefix-config-${Date.now()}.json`) };

const prefix = require("../scripts/cmds/prefix.js");
const { _test } = prefix;

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => {
      replies.push(body);
      return { messageID: `r${replies.length}` };
    }
  };
}

function fakeThreadsData() {
  const sets = [];
  return {
    sets,
    set: async (threadID, value, key) => { sets.push([key, value]); }
  };
}

const EVENT = { threadID: "t1", senderID: "u1", messageID: "e1" };

test("config: ZK Zihad, countDown 5, role 0, config category", () => {
  assert.equal(prefix.config.author, "ZK Zihad");
  assert.equal(prefix.config.countDown, 5);
  assert.equal(prefix.config.role, 0);
  assert.equal(prefix.config.category, "config");
});

test("card render: exact user design with global + group prefix", () => {
  // v2.9.10: ZK Zihad's updated card design (small-caps labels).
  // v3.1.6: compact card — box-border lines dropped so the native
  // text-effect background renders (header + info lines unchanged).
  const card = _test.prefixCard("t-custom");
  assert.equal(card, [
    "「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎",
    "🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : _",
    "🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : !"
  ].join("\n"));
  assert.doesNotMatch(card, /[╭│╰]/);
});

test("_prefix with no args replies the card", async () => {
  const message = fakeMessage();
  await _test.onStart({ message, role: 0, args: [], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.match(message.replies[0], /ᴘʀᴇғɪx ɪɴғᴏ/);
  assert.match(message.replies[0], /ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : _/);
  assert.match(message.replies[0], /ɢʀᴏᴜᴘ ᴘʀᴇғɪx {2}: _/);
});

test("bare \"prefix\" in chat triggers the card once per messageID (30s guard)", async () => {
  _test.seenBarePrefix.clear();
  const message = fakeMessage();
  const event = { ...EVENT, body: "Prefix", messageID: "bare-1" };
  const handler = await _test.onChat({ event, message });
  assert.equal(typeof handler, "function");
  await handler();
  assert.match(message.replies[0], /ᴘʀᴇғɪx ɪɴғᴏ/);
  const again = await _test.onChat({ event, message });
  assert.equal(again, undefined, "same messageID deduped");
  const other = await _test.onChat({ event: { ...event, body: "hello" }, message });
  assert.equal(other, undefined, "non-prefix chat ignored");
});

test("reset clears group prefix + no-prefix mode and replies card", async () => {
  const message = fakeMessage();
  const threadsData = fakeThreadsData();
  await _test.onStart({ message, role: 0, args: ["reset"], commandName: "prefix", event: EVENT, threadsData });
  assert.deepEqual(threadsData.sets, [
    ["data.prefix", null],
    ["data.noPrefix", false],
    ["data.prefixBeforeNoPrefix", null]
  ]);
  assert.match(message.replies[0], /ᴘʀᴇғɪx ɪɴғᴏ/);
});

test("group set: reaction by the same author applies prefix + card", async () => {
  global.GoatBot.onReaction.clear();
  const message = fakeMessage();
  const threadsData = fakeThreadsData();
  await _test.onStart({ message, role: 0, args: ["#"], commandName: "prefix", event: EVENT, threadsData });
  assert.match(message.replies[0], /React to this message/);
  const reaction = [...global.GoatBot.onReaction.values()][0];
  assert.equal(reaction.newPrefix, "#");
  assert.equal(reaction.author, "u1");

  // Someone else reacting does nothing.
  const otherMessage = fakeMessage();
  await _test.onReaction({
    message: otherMessage,
    threadsData,
    event: { ...EVENT, userID: "someone-else" },
    Reaction: reaction
  });
  assert.equal(threadsData.sets.length, 0);

  await _test.onReaction({
    message,
    threadsData,
    event: { ...EVENT, userID: "u1" },
    Reaction: reaction
  });
  assert.deepEqual(threadsData.sets, [
    ["data.prefix", "#"],
    ["data.noPrefix", false],
    ["data.prefixBeforeNoPrefix", null]
  ]);
  assert.match(message.replies.at(-1), /ᴘʀᴇғɪx ɪɴғᴏ/);
});

test("-g denied for non-admin; bot admin writes config + card", async () => {
  const deniedMessage = fakeMessage();
  await _test.onStart({ message: deniedMessage, role: 1, args: ["!", "-g"], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.match(deniedMessage.replies[0], /bot admin/);
  assert.equal(global.GoatBot.config.prefix, "_", "global prefix unchanged for non-admin");

  const adminMessage = fakeMessage();
  await _test.onStart({ message: adminMessage, role: 2, args: ["!", "-g"], commandName: "prefix", event: EVENT, threadsData: fakeThreadsData() });
  assert.equal(global.GoatBot.config.prefix, "!");
  assert.match(adminMessage.replies[0], /ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : !/);
  const written = JSON.parse(fs.readFileSync(global.client.dirConfig, "utf8"));
  assert.equal(written.prefix, "!");
  global.GoatBot.config.prefix = "_"; // restore for other tests
  fs.rmSync(global.client.dirConfig, { force: true });
});
