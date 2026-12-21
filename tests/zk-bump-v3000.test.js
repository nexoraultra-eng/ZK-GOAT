"use strict";

// v3.0.0 native bump (forward): LS label-46
// send_type 5 (FORWARD) + forwarded_msg_id.
// Payload-shape + command tests only — live native
// proof is the "Forwarded" label in chat plus the
// [FCA ZK Native] kind=forward log line.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createNativeEffects,
  buildForwardLsPayload,
  buildForwardLsTask,
  SEND_TYPE_FORWARD
} = require("../fb-chat-api/fca-zk/nativeEffects");

function payloadOf(lsTaskOpts) {
  return JSON.parse(lsTaskOpts.tasks[0].payload);
}

test("forward payload carries the native forward wire", () => {
  const { lsTaskOpts, sourceMessageID } = buildForwardLsTask("mid.$gABC123", "4752447851652499");
  assert.equal(lsTaskOpts.taskType, "send_message_mqtt");
  assert.equal(lsTaskOpts.tasks[0].label, "46");
  assert.equal(lsTaskOpts.tasks[0].queue_name, "4752447851652499");
  const payload = payloadOf(lsTaskOpts);
  assert.equal(payload.send_type, 5);
  assert.equal(SEND_TYPE_FORWARD, 5);
  assert.equal(payload.forwarded_msg_id, "mid.$gABC123");
  assert.equal(payload.strip_forwarded_msg_caption, 0);
  assert.equal(payload.thread_id, "4752447851652499");
  assert.equal(payload.text, null);
  assert.equal(payload.attachment_fbids, undefined);
  assert.equal(sourceMessageID, "mid.$gABC123");
});

test("stripCaption flips strip_forwarded_msg_caption to 1", () => {
  const { payload } = buildForwardLsPayload("mid.1", "9", { stripCaption: true });
  assert.equal(payload.strip_forwarded_msg_caption, 1);
});

test("forward payload validates messageID and threadID", () => {
  assert.throws(() => buildForwardLsPayload("", "9"), (e) => e.code === "ZK_NATIVE_NO_MESSAGE");
  assert.throws(() => buildForwardLsPayload(null, "9"), (e) => e.code === "ZK_NATIVE_NO_MESSAGE");
  assert.throws(() => buildForwardLsPayload("mid.1", ""), (e) => e.code === "ZK_NATIVE_NO_THREAD");
});

test("forwardMessage is LS-only: no LS transport throws, never re-sends", async () => {
  const native = createNativeEffects({ lsTask: null, log: () => {} });
  await assert.rejects(
    () => native.forwardMessage("mid.1", "9"),
    (err) => err.code === "ZK_NATIVE_LS_UNAVAILABLE"
  );
});

test("forwardMessage acks, verifies, and logs forwarded evidence", async () => {
  const logs = [];
  let seenOpts = null;
  const native = createNativeEffects({
    lsTask: async (opts) => { seenOpts = opts; return { messageID: "mid.new" }; },
    fetchHistoryMessage: async () => ({ messageID: "mid.new", attachments: [], isForwarded: true }),
    log: (line) => logs.push(line)
  });
  const result = await native.forwardMessage("mid.$orig", "77");
  assert.equal(result.messageID, "mid.new");
  assert.equal(result.sourceMessageID, "mid.$orig");
  assert.equal(result.route, "ls");
  assert.equal(result.kind, "forward");
  assert.equal(result.verified, true);
  assert.equal(result.forwarded, true);
  assert.equal(result.native, true);
  assert.equal(payloadOf(seenOpts).forwarded_msg_id, "mid.$orig");
  assert.ok(logs.some((l) => l.includes("[FCA ZK Native] kind=forward route=ls ack=mid.new src=mid.$orig verify=ok forwarded=yes")));
});

test("forwardMessage: acked but invisible throws ZK_NATIVE_NOT_VISIBLE", async () => {
  const native = createNativeEffects({
    lsTask: async () => ({ messageID: "mid.new" }),
    fetchHistoryMessage: async () => false,
    verifyDelayMs: 0,
    log: () => {}
  });
  await assert.rejects(
    () => native.forwardMessage("mid.$orig", "77"),
    (err) => err.code === "ZK_NATIVE_NOT_VISIBLE"
  );
});

test("forwardMessage: missing forwarded field is unknown, not a failure", async () => {
  const native = createNativeEffects({
    lsTask: async () => ({ messageID: "mid.new" }),
    fetchHistoryMessage: async () => ({ messageID: "mid.new", attachments: [] }),
    log: () => {}
  });
  const result = await native.forwardMessage("mid.$orig", "77");
  assert.equal(result.verified, true);
  assert.equal(result.forwarded, null);
});

// ---------- bump command ----------

const bump = require("../scripts/cmds/bump.js");

function cmdCtx(extra = {}) {
  const calls = { replies: [], reactions: [], forwards: [] };
  const ctx = {
    api: {
      forwardMessage: async (mid, tid, opts) => {
        calls.forwards.push({ mid, tid, opts });
        return { messageID: "mid.new", verified: true, forwarded: true };
      },
      setMessageReaction: async (emoji) => { calls.reactions.push(emoji); }
    },
    event: {
      threadID: "111",
      messageID: "mid.cmd",
      senderID: "999",
      messageReply: { messageID: "mid.$orig", senderID: "555" }
    },
    args: [],
    role: 0,
    message: {
      reply: async (text) => { calls.replies.push(text); },
      reaction: async (emoji) => { calls.reactions.push(emoji); }
    },
    getLang: (key) => bump.langs.en[key] || key,
    ...extra
  };
  return { ctx, calls };
}

test("bump config: ZK Zihad author, role 0, aliases keep old _b", () => {
  assert.equal(bump.config.name, "bump");
  assert.equal(bump.config.author, "ZK Zihad");
  assert.equal(bump.config.role, 0);
  assert.ok(bump.config.aliases.includes("b"));
});

test("bump without a reply shows usage and forwards nothing", async () => {
  const { ctx, calls } = cmdCtx();
  ctx.event.messageReply = undefined;
  await bump.onStart(ctx);
  assert.equal(calls.forwards.length, 0);
  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0], /Reply to a message/);
});

test("bump forwards the replied message to the same thread, ✅ on success", async () => {
  const { ctx, calls } = cmdCtx();
  await bump.onStart(ctx);
  assert.deepEqual(calls.forwards, [{ mid: "mid.$orig", tid: "111", opts: {} }]);
  assert.deepEqual(calls.reactions, ["✅"]);
  assert.equal(calls.replies.length, 0);
});

test("bump cross-thread needs bot admin (role 2)", async () => {
  const member = cmdCtx({ args: ["222"] });
  await bump.onStart(member.ctx);
  assert.equal(member.calls.forwards.length, 0);
  assert.deepEqual(member.calls.reactions, ["❌"]);

  const admin = cmdCtx({ args: ["222"], role: 2 });
  await bump.onStart(admin.ctx);
  assert.deepEqual(admin.calls.forwards, [{ mid: "mid.$orig", tid: "222", opts: {} }]);
  assert.deepEqual(admin.calls.reactions, ["✅"]);
});

test("bump failure is ❌ reaction only, no error text", async () => {
  const { ctx, calls } = cmdCtx();
  ctx.api.forwardMessage = async () => { throw Object.assign(new Error("boom"), { code: "ZK_NATIVE_LS_UNAVAILABLE" }); };
  await bump.onStart(ctx);
  assert.deepEqual(calls.reactions, ["❌"]);
  assert.equal(calls.replies.length, 0);
});

test("bump falls back to api.zkNative.forwardMessage", async () => {
  const { ctx, calls } = cmdCtx();
  delete ctx.api.forwardMessage;
  ctx.api.zkNative = {
    forwardMessage: async (mid, tid) => {
      calls.forwards.push({ mid, tid });
      return { messageID: "mid.new", verified: false, forwarded: null };
    }
  };
  await bump.onStart(ctx);
  assert.deepEqual(calls.forwards, [{ mid: "mid.$orig", tid: "111" }]);
  assert.deepEqual(calls.reactions, ["✅"]);
});
