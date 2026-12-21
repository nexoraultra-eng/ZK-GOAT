"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const ping = require("../scripts/cmds/ping.js");
const { onChat, aliveReplyText, seenRecently, threadCoolingDown, seenDash, lastReplyByThread, ONCE_GUARD_MS, THREAD_COOLDOWN_MS } = ping._test;

function makeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => { replies.push(body); return { messageID: "reply-1" }; }
  };
}

async function runChat(event, prefix) {
  const message = makeMessage();
  const result = await onChat({ event, message, prefix });
  if (typeof result === "function") await result();
  return message.replies;
}

test("alive reply text uses exact small-caps glyphs with the current prefix", () => {
  assert.equal(aliveReplyText("_"), "ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ");
  assert.equal(aliveReplyText("!"), "ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ !ʜᴇʟᴘ");
  assert.equal(aliveReplyText(""), "ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ ʜᴇʟᴘ");
});

test("exact '-' gets the prefix alive reply (default prefix)", async () => {
  const replies = await runChat({ body: "-", messageID: "m1", threadID: "t1" });
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("'-' with surrounding spaces still counts (trimmed)", async () => {
  const replies = await runChat({ body: "  -  ", messageID: "m2", threadID: "t2" });
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("exact '_' gets the prefix alive reply on a default-prefix thread", async () => {
  const replies = await runChat({ body: "_", messageID: "u1", threadID: "tu1" }, "_");
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("'_' with surrounding spaces still counts (trimmed)", async () => {
  const replies = await runChat({ body: "  _  ", messageID: "u2", threadID: "tu2" }, "_");
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("thread prefix '!' -> '!' gets the prefix alive reply with '!'", async () => {
  const replies = await runChat({ body: "!", messageID: "b1", threadID: "tb1" }, "!");
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ !ʜᴇʟᴘ"]);
});

test("thread prefix '!' -> '_' and '!h'/'!!' get no reply", async () => {
  for (const [i, body] of ["_", "!h", "!!", "! hello"].entries()) {
    const replies = await runChat({ body, messageID: `bx${i}`, threadID: `tbx${i}` }, "!");
    assert.deepEqual(replies, [], `body=${JSON.stringify(body)}`);
  }
});

test("'-' still replies on a '!' prefix thread (with '!')", async () => {
  const replies = await runChat({ body: "-", messageID: "b2", threadID: "tb2" }, "!");
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ !ʜᴇʟᴘ"]);
});

test("v3.1.7: thread prefix is always real — '-' and prefix-alone both reply", async () => {
  // No-prefix is a global admin mode now; getPrefix never
  // returns "", so the alive hint always carries the prefix.
  assert.deepEqual(await runChat({ body: "-", messageID: "np1", threadID: "tnp1" }, "_"), ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
  assert.deepEqual(await runChat({ body: "_", messageID: "np2", threadID: "tnp2" }, "_"), ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("without a prefix param, falls back to utils/global prefix", async () => {
  const replies = await runChat({ body: "_", messageID: "fb1", threadID: "tfb1" });
  assert.deepEqual(replies, ["ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ _ʜᴇʟᴘ"]);
});

test("'- hello' and other text get no reply", async () => {
  for (const [i, body] of ["- hello", "hello -", "--", "__", "_h", "_ hello", "", "ping"].entries()) {
    const replies = await runChat({ body, messageID: `mx${i}`, threadID: `tx${i}` });
    assert.deepEqual(replies, [], `body=${JSON.stringify(body)}`);
  }
});

test("missing body gets no reply", async () => {
  assert.deepEqual(await runChat({ messageID: "m3", threadID: "t3" }), []);
  assert.deepEqual(await runChat(null), []);
});

test("same messageID delivered twice replies once (30s dedupe)", async () => {
  const first = await runChat({ body: "-", messageID: "dup1", threadID: "td1" });
  const second = await runChat({ body: "-", messageID: "dup1", threadID: "td1" });
  assert.equal(first.length, 1);
  assert.equal(second.length, 0);
});

test("per-thread 10s cooldown: second '-' in same thread is skipped, other thread replies", async () => {
  const a = await runChat({ body: "-", messageID: "c1", threadID: "tc1" });
  const b = await runChat({ body: "-", messageID: "c2", threadID: "tc1" });
  const c = await runChat({ body: "-", messageID: "c3", threadID: "tc2" });
  assert.equal(a.length, 1);
  assert.equal(b.length, 0);
  assert.equal(c.length, 1);
});

test("guard helpers expire after their windows", () => {
  const t0 = 1_000_000;
  assert.equal(seenRecently("g1", t0), false);
  assert.equal(seenRecently("g1", t0 + 1000), true);
  assert.equal(seenRecently("g1", t0 + ONCE_GUARD_MS + 1), false);

  assert.equal(threadCoolingDown("gt1", t0), false);
  assert.equal(threadCoolingDown("gt1", t0 + 1000), true);
  assert.equal(threadCoolingDown("gt1", t0 + THREAD_COOLDOWN_MS + 1), false);
});

test("_ping command config is unchanged", () => {
  assert.equal(ping.config.name, "ping");
  assert.deepEqual(ping.config.aliases, ["speed"]);
  assert.equal(typeof ping.onStart, "function");
  assert.equal(typeof ping.onChat, "function");
  assert.match(ping.config.guide.en, /"-" or the current prefix/);
});
