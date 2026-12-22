"use strict";

// v3.4.5 pack verification fixes: image/fun/text/util
// local packs (real render + reply-flow checks).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const image = require("../scripts/cmds/assets/zkPackImage.js");
const fun = require("../scripts/cmds/assets/zkPackFun.js");
const text = require("../scripts/cmds/assets/zkPackText.js");
const util = require("../scripts/cmds/assets/zkPackUtil.js");

function mock(args, opts = {}) {
  const sent = [];
  let id = opts.idStart || 100;
  return {
    sent,
    ctx: {
      args,
      prefix: "_",
      event: { threadID: "t1", senderID: "u1", body: opts.body || "", mentions: {} },
      Reply: opts.Reply,
      message: {
        reply: async (body) => {
          const m = { messageID: String(id++), body };
          sent.push(m);
          return m;
        }
      }
    }
  };
}
const lastBody = (sent) => String(sent[sent.length - 1].body);

test("image: attachment stream still readable after reply() resolves", async () => {
  const { sent, ctx } = mock(["Hello", "ZK"]);
  await image.command("textcard").onStart(ctx);
  const stream = sent[0].body.attachment;
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  assert.deepEqual([...buffer.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(buffer.length > 3000);
  // Temp file is removed once the stream is done.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(stream.path), false);
});

test("image: long clock/calendar labels render", () => {
  const label = "ZK Bot ".repeat(17);
  for (const name of ["clockimage", "calendarimage", "jailcard", "lovecard", "ripcard", "certificate"]) {
    const buffer = image._test.render(name, label);
    assert.deepEqual([...buffer.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], name);
    assert.ok(buffer.length > 3000, name);
  }
});

test("fun: restarting a game disarms the old board", async () => {
  global.GoatBot = { onReply: new Map() };
  fun._test.states.clear();
  const deps = { random: () => 0 };
  const first = mock([], { idStart: 200 });
  await fun.command("trivia")._test.run(first.ctx, deps);
  const second = mock(["new"], { idStart: 300 });
  await fun.command("trivia")._test.run(second.ctx, deps);
  assert.equal(global.GoatBot.onReply.has(first.sent[0].messageID), false);
  assert.equal(global.GoatBot.onReply.has(second.sent[0].messageID), true);
});

test("fun: stale reaction GO does not fire into a restarted game", async () => {
  global.GoatBot = { onReply: new Map() };
  fun._test.states.clear();
  let now = 100000;
  const timers = [];
  const deps = {
    random: () => 0,
    now: () => now,
    setTimeout: (fn) => { timers.push(fn); return { unref() {} }; }
  };
  const first = mock([], { idStart: 400 });
  await fun.command("reactiontest")._test.run(first.ctx, deps);
  const second = mock(["new"], { idStart: 500 });
  await fun.command("reactiontest")._test.run(second.ctx, deps);
  now += 2000;
  await timers[0]();
  assert.equal(first.sent.length, 1, "no stale GO message");
});

test("fun: rollnumber never rolls outside the range; zodiac rejects 31-02", async () => {
  const roll = mock(["0.5", "0.6"]);
  await fun.command("rollnumber")._test.run(roll.ctx, { random: () => 0 });
  assert.match(lastBody(roll.sent), /Usage:/);
  const zod = mock(["31-02"]);
  await fun.command("zodiac")._test.run(zod.ctx, {});
  assert.match(lastBody(zod.sent), /Usage:/);
  const leap = mock(["29-02"]);
  await fun.command("zodiac")._test.run(leap.ctx, {});
  assert.match(lastBody(leap.sent), /Pisces/);
});

test("text: titlecase keeps apostrophes; bad decodes throw", async () => {
  const title = mock(["don't", "stop"]);
  await text.command("titlecase").onStart(title.ctx);
  assert.match(lastBody(title.sent), /Don't Stop/);
  for (const [name, args] of [
    ["binary", ["decode", "11111111"]],
    ["hexencode", ["decode", "ff"]],
    ["base32", ["decode", "77777777"]],
    ["morse", ["decode", "/"]],
    ["morse", ["decode", "....", "/"]]
  ]) {
    await assert.rejects(() => text.command(name).onStart(mock(args).ctx), /Invalid/, name);
  }
  const anagram = mock(["aaaaaaaaaa"]);
  await text.command("anagram").onStart(anagram.ctx);
  assert.match(lastBody(anagram.sent), /aaaaaaaaaa/);
});

test("util: fraction parses exponent decimals exactly", async () => {
  for (const [input, expected] of [["1e-3", "1/1000"], ["2.5e-1", "1/4"], ["0.75", "3/4"]]) {
    const m = mock([input]);
    await util.command("fraction").onStart(m.ctx);
    assert.ok(lastBody(m.sent).includes(`Fraction: ${expected}`), input);
  }
});
