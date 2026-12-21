"use strict";

// v3.0.1 reply-detection fix. Live failure 2026-12-21
// 11:23 +06: ZK Zihad replied to a message with _bump and
// the bot answered the usage text — event.messageReply was
// missing on the FCA ZK path. These tests pin every reply
// spelling normalization must read, the same-frame
// NewMessage + deltaMessageReply merge, and the bump
// command forwarding from a normalized reply event.

const test = require("node:test");
const assert = require("node:assert/strict");

const events = require("../fb-chat-api/fca-zk/events");
const bump = require("../scripts/cmds/bump.js");

const GROUP = "4752447851652499";
const BOT = "61597770214321";
const ADMIN = "61591196174982";

function clientPayloadDelta(inner) {
  const payload = Array.from(JSON.stringify({ deltas: inner })).map((c) => c.charCodeAt(0));
  return { class: "ClientPayload", payload };
}

function tms(deltas) {
  return events.parseMqttPayload("/t_ms", JSON.stringify({ deltas }), null);
}

function newMessage(extra = {}) {
  return {
    class: "NewMessage",
    body: "_bump",
    participants: [BOT, ADMIN],
    messageMetadata: {
      threadKey: { threadFbId: GROUP },
      messageId: "mid.cmd",
      actorFbId: ADMIN,
      timestamp: "1797770001000"
    },
    ...extra
  };
}

// ---------- NewMessage-carried reply spellings ----------

test("NewMessage + repliedToMessageId string -> message_reply with flat accessor", () => {
  const out = tms([newMessage({ repliedToMessageId: "mid.$orig" })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageReply.messageID, "mid.$orig");
  assert.equal(out[0].replyToMessageId, "mid.$orig");
});

test("NewMessage + replySourceId (LS spelling) -> message_reply", () => {
  const out = tms([newMessage({ replySourceId: "mid.$ls" })]);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageReply.messageID, "mid.$ls");
});

test("NewMessage + replyToMessageId {messageId} object -> id read", () => {
  const out = tms([newMessage({ replyToMessageId: { messageId: "mid.$obj" } })]);
  assert.equal(out[0].messageReply.messageID, "mid.$obj");
});

test("NewMessage + replied_to_message GraphQL shape -> quoted fields read", () => {
  const out = tms([
    newMessage({
      replied_to_message: {
        message: {
          body: "pick one",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.$quoted",
            actorFbId: BOT,
            timestamp: "1797770000000"
          }
        }
      }
    })
  ]);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageReply.messageID, "mid.$quoted");
  assert.equal(out[0].messageReply.senderID, BOT);
  assert.equal(out[0].messageReply.body, "pick one");
  assert.equal(out[0].messageReply.threadID, GROUP);
});

test("NewMessage + quotedMessage object -> message_reply", () => {
  const out = tms([
    newMessage({
      quotedMessage: { mid: "mid.$q", sender_id: BOT, body: "hello" }
    })
  ]);
  assert.equal(out[0].messageReply.messageID, "mid.$q");
  assert.equal(out[0].messageReply.senderID, BOT);
  assert.equal(out[0].messageReply.body, "hello");
});

test("plain NewMessage stays a plain message (no fabricated reply)", () => {
  const out = tms([newMessage()]);
  assert.equal(out[0].type, "message");
  assert.equal(out[0].messageReply, undefined);
  assert.equal(out[0].replyToMessageId, undefined);
});

// ---------- ClientPayload spellings ----------

test("ClientPayload reply with string-form repliedToMessage keeps the id", () => {
  const inner = [
    {
      deltaMessageReply: {
        message: {
          body: "_bump",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.cmd2",
            actorFbId: ADMIN,
            timestamp: "1797770001000"
          }
        },
        repliedToMessage: "mid.$str"
      }
    }
  ];
  const out = tms([clientPayloadDelta(inner)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageReply.messageID, "mid.$str");
  assert.equal(out[0].replyToMessageId, "mid.$str");
});

test("ClientPayload reply with wrap-level fields (no wrap.message) still parses", () => {
  const inner = [
    {
      deltaMessageReply: {
        body: "_bump",
        messageMetadata: {
          threadKey: { threadFbId: GROUP },
          messageId: "mid.cmd3",
          actorFbId: ADMIN,
          timestamp: "1797770001000"
        },
        replyToMessageId: { mid: "mid.$wrap" }
      }
    }
  ];
  const out = tms([clientPayloadDelta(inner)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageID, "mid.cmd3");
  assert.equal(out[0].messageReply.messageID, "mid.$wrap");
});

test("ClientPayload DeltaMessageReply casing variant routes as reply", () => {
  const inner = [
    {
      DeltaMessageReply: {
        message: {
          body: "2",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.cmd4",
            actorFbId: ADMIN,
            timestamp: "1797770001000"
          }
        },
        replyToMessageId: { id: "mid.$case" }
      }
    }
  ];
  const out = tms([clientPayloadDelta(inner)]);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageReply.messageID, "mid.$case");
});

// ---------- same-frame merge ----------

test("NewMessage + deltaMessageReply for one message merge into ONE message_reply", () => {
  const plain = newMessage();
  const replyInner = [
    {
      deltaMessageReply: {
        message: {
          body: "_bump",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.cmd",
            actorFbId: ADMIN,
            timestamp: "1797770001000"
          }
        },
        repliedToMessage: {
          body: "original",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.$orig",
            actorFbId: BOT,
            timestamp: "1797770000000"
          }
        }
      }
    }
  ];
  const out = tms([plain, clientPayloadDelta(replyInner)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "message_reply");
  assert.equal(out[0].messageID, "mid.cmd");
  assert.equal(out[0].body, "_bump");
  assert.equal(out[0].messageReply.messageID, "mid.$orig");
  assert.equal(out[0].replyToMessageId, "mid.$orig");
});

test("merge keeps distinct messages distinct", () => {
  const a = newMessage();
  const b = newMessage();
  b.messageMetadata = { ...b.messageMetadata, messageId: "mid.other" };
  b.body = "hello";
  const out = tms([a, b]);
  assert.equal(out.length, 2);
});

// ---------- mentions via data.prng ----------

test("data.prng mentions parse on the reply event", () => {
  const out = tms([
    newMessage({
      body: "@ZK hi",
      data: { prng: JSON.stringify([{ i: BOT, o: 0, l: 3 }]) }
    })
  ]);
  assert.equal(out[0].mentions[BOT], "@ZK");
});

// ---------- replyIdOf ----------

test("replyIdOf reads every id spelling", () => {
  assert.equal(events.replyIdOf("mid.1"), "mid.1");
  assert.equal(events.replyIdOf({ id: "mid.2" }), "mid.2");
  assert.equal(events.replyIdOf({ messageId: "mid.3" }), "mid.3");
  assert.equal(events.replyIdOf({ mid: "mid.4" }), "mid.4");
  assert.equal(events.replyIdOf({ messageMetadata: { messageId: "mid.5" } }), "mid.5");
  assert.equal(events.replyIdOf(null), "");
  assert.equal(events.replyIdOf({}), "");
});

// ---------- bump from a normalized reply event ----------

function bumpCtx(event) {
  const calls = { replies: [], reactions: [], forwards: [] };
  const ctx = {
    api: {
      forwardMessage: async (mid, tid, opts) => {
        calls.forwards.push({ mid, tid, opts });
        return { messageID: "mid.new", verified: true, forwarded: true };
      },
      setMessageReaction: async (emoji) => { calls.reactions.push(emoji); }
    },
    event,
    args: [],
    role: 0,
    message: {
      reply: async (text) => { calls.replies.push(text); },
      reaction: async (emoji) => { calls.reactions.push(emoji); }
    },
    getLang: (key) => bump.langs.en[key] || key
  };
  return { ctx, calls };
}

test("bump forwards from a normalized NewMessage reply event (mock LS ack)", async () => {
  const out = tms([newMessage({ replySourceId: "mid.$orig" })]);
  const { ctx, calls } = bumpCtx(out[0]);
  await bump.onStart(ctx);
  assert.deepEqual(calls.forwards, [{ mid: "mid.$orig", tid: GROUP, opts: {} }]);
  assert.deepEqual(calls.reactions, ["✅"]);
  assert.equal(calls.replies.length, 0);
});

test("bump forwards from a merged same-frame reply event", async () => {
  const plain = newMessage();
  const replyInner = [
    {
      deltaMessageReply: {
        message: {
          body: "_bump",
          messageMetadata: {
            threadKey: { threadFbId: GROUP },
            messageId: "mid.cmd",
            actorFbId: ADMIN,
            timestamp: "1797770001000"
          }
        },
        replyToMessageId: { id: "mid.$orig" }
      }
    }
  ];
  const out = tms([plain, clientPayloadDelta(replyInner)]);
  const { ctx, calls } = bumpCtx(out[0]);
  await bump.onStart(ctx);
  assert.deepEqual(calls.forwards, [{ mid: "mid.$orig", tid: GROUP, opts: {} }]);
  assert.deepEqual(calls.reactions, ["✅"]);
});

test("bump reads flat replyToMessageId when messageReply is absent", async () => {
  const { ctx, calls } = bumpCtx({
    threadID: GROUP,
    messageID: "mid.cmd",
    senderID: ADMIN,
    replyToMessageId: "mid.$flat"
  });
  await bump.onStart(ctx);
  assert.deepEqual(calls.forwards, [{ mid: "mid.$flat", tid: GROUP, opts: {} }]);
  assert.deepEqual(calls.reactions, ["✅"]);
});

test("bump on a plain normalized message still shows usage", async () => {
  const out = tms([newMessage()]);
  const { ctx, calls } = bumpCtx(out[0]);
  await bump.onStart(ctx);
  assert.equal(calls.forwards.length, 0);
  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0], /Reply to a message/);
});
