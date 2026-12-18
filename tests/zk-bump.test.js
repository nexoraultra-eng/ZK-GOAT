"use strict";

/**
 * ZK Bot v2.9.9 — bump (bring message back to chat bottom)
 * command mock tests.
 *
 * Covers: no-reply usage error, wire bump via
 * api.bumpMessage with correct ids + optional text,
 * fallback quote re-send (text/attachments/sticker) when
 * the wire bump is unavailable or fails, 5s cooldown,
 * error boxes. No real Facebook connection.
 *
 * Run: node --test tests/zk-bump.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = global.GoatBot || {
  config: { prefix: "_", adminBot: ["111"], credentials: { gmailAccount: {} } },
  configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
  commands: new Map(),
  aliases: new Map()
};
global.utils = global.utils || {};

const bump = require(path.join(FORK, "scripts/cmds/bump.js"));
const { _test } = bump;

function makeCtx({ args = [], reply = null, senderID = "222", threadID = "999", apiOverrides = {} } = {}) {
  const sent = [];
  const replies = [];
  const bumpCalls = [];
  const reactions = [];
  const api = {
    sendMessage: async (form, tid, replyTo) => {
      sent.push({ form, threadID: String(tid), replyTo });
      return { messageID: `mid.${sent.length}` };
    },
    bumpMessage: async (messageID, tid, text, opts) => {
      bumpCalls.push({ messageID, threadID: String(tid), text, opts });
      return { messageID: "mid.bumped", via: "ls-bump" };
    },
    setMessageReaction: async (emoji, messageID) => {
      reactions.push({ emoji, messageID });
      return {};
    },
    ...apiOverrides
  };
  const ctx = {
    args,
    api,
    event: {
      senderID,
      threadID,
      messageID: "mid.cmd",
      messageReply: reply
    },
    message: {
      reply: async body => {
        replies.push(body);
        return { messageID: "mid.reply" };
      }
    }
  };
  return { ctx, sent, replies, bumpCalls, reactions };
}

const TEXT_REPLY = { messageID: "mid.old", senderID: "333", body: "purono message", attachments: [] };

test("config: bump command by ZK Zihad, alias b, 5s cooldown", () => {
  assert.equal(bump.config.name, "bump");
  assert.deepEqual(bump.config.aliases, ["b"]);
  assert.equal(bump.config.author, "ZK Zihad");
  assert.equal(bump.config.countDown, 5);
  assert.equal(_test.COOLDOWN_MS, 5000);
});

test("no reply → usage box, nothing bumped or sent", async () => {
  const { ctx, sent, replies, bumpCalls } = makeCtx({ senderID: "u-noreply" });
  await _test.run(ctx);
  assert.equal(sent.length, 0);
  assert.equal(bumpCalls.length, 0);
  assert.match(String(replies[0]), /Reply to the message you want to bump with _bump/);
});

test("reply → wire bump called with original ids and optional text", async () => {
  const { ctx, sent, bumpCalls, reactions } = makeCtx({
    senderID: "u-wire",
    args: ["dekho", "eta"],
    reply: TEXT_REPLY
  });
  const result = await _test.run(ctx);
  assert.equal(bumpCalls.length, 1);
  assert.deepEqual(bumpCalls[0], {
    messageID: "mid.old",
    threadID: "999",
    text: "dekho eta",
    opts: { originalSenderID: "333", originalTimestampMs: undefined }
  });
  assert.equal(sent.length, 0, "wire bump success needs no re-send");
  assert.equal(result.bumped, true);
  assert.equal(result.via, "ls-bump");
  assert.equal(reactions[0].emoji, "⬆️");
});

test("wire bump unavailable → fallback re-sends original text as quote reply", async () => {
  const { ctx, sent } = makeCtx({
    senderID: "u-fallback",
    reply: TEXT_REPLY
  });
  delete ctx.api.bumpMessage;
  const result = await _test.run(ctx);
  assert.equal(result.bumped, true);
  assert.equal(result.via, "fallback");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].form.body, "purono message");
  assert.equal(sent[0].threadID, "999");
  assert.equal(sent[0].replyTo, "mid.old", "fallback quotes the original message");
});

test("wire bump failure → fallback with bump text and media attachments", async () => {
  const mediaReply = {
    messageID: "mid.media",
    senderID: "333",
    body: "",
    attachments: [{ type: "photo", url: "https://cdn.example/p.jpg" }]
  };
  const { ctx, sent } = makeCtx({
    senderID: "u-media",
    args: ["abar", "dekho"],
    reply: mediaReply,
    apiOverrides: {
      bumpMessage: async () => { throw new Error("LS rejected"); }
    }
  });
  const result = await _test.run(ctx, {
    getStreamsFromAttachment: async atts => atts.map((_, i) => ({ stream: i }))
  });
  assert.equal(result.bumped, true);
  assert.equal(sent[0].form.body, "abar dekho");
  assert.ok(sent[0].form.attachment, "media re-sent in fallback");
  assert.equal(sent[0].replyTo, "mid.media");
});

test("fallback sticker: sticker form used", async () => {
  const stickerReply = {
    messageID: "mid.stk",
    senderID: "333",
    body: "",
    attachments: [{ type: "sticker", stickerID: "stk42" }]
  };
  const { ctx, sent } = makeCtx({
    senderID: "u-sticker",
    reply: stickerReply,
    apiOverrides: { bumpMessage: async () => { throw new Error("no wire"); } }
  });
  await _test.run(ctx);
  assert.equal(sent[0].form.sticker, "stk42");
});

test("cooldown: second bump inside 5s is refused, other user unaffected", async () => {
  const first = makeCtx({ senderID: "u-cool", reply: TEXT_REPLY });
  await _test.run(first.ctx, { now: 100000 });
  assert.equal(first.bumpCalls.length, 1);

  const second = makeCtx({ senderID: "u-cool", reply: TEXT_REPLY });
  await _test.run(second.ctx, { now: 103000 });
  assert.equal(second.bumpCalls.length, 0);
  assert.match(String(second.replies[0]), /Bump Cooldown/);

  const other = makeCtx({ senderID: "u-other", reply: TEXT_REPLY });
  await _test.run(other.ctx, { now: 103000 });
  assert.equal(other.bumpCalls.length, 1);
});

test("fallback send failure → classified friendly error box", async () => {
  const { ctx, replies } = makeCtx({
    senderID: "u-fail",
    reply: TEXT_REPLY,
    apiOverrides: {
      bumpMessage: async () => { throw new Error("no wire"); },
      sendMessage: async () => { throw new Error("network timeout"); }
    }
  });
  await _test.run(ctx);
  assert.match(String(replies[0]), /Bump failed/);
  assert.match(String(replies[0]), /Network problem/);
});

test("classifyError helpers", () => {
  assert.equal(_test.classifyError(new Error("checkpoint required")), "checkpoint");
  assert.equal(_test.classifyError(new Error("rate limit")), "rate-limit");
  assert.equal(_test.classifyError(new Error("???")), "unknown");
});
