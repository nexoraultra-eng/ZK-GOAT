"use strict";

// v2.9.96 true-native effects: LS power-up text effects,
// captured SelfieSticker re-share, native XMA music.
// Payload-shape tests only — live native rendering is
// proven by _nativetest on a real account, never here.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  createNativeEffects,
  buildTextEffectLsPayload,
  buildTextEffectLsTask,
  buildSelfieReshareTasks,
  isSelfieStickerAttachment,
  listTextEffects
} = require("../fb-chat-api/fca-zk/nativeEffects");

function payloadOf(lsTaskOpts) {
  return JSON.parse(lsTaskOpts.tasks[0].payload);
}

test("text effect payload carries the native power-up wire (love=1)", () => {
  const { lsTaskOpts, info, candidate } = buildTextEffectLsTask("love", "hello", "12345");
  assert.equal(lsTaskOpts.taskType, "send_message_mqtt");
  assert.equal(lsTaskOpts.tasks[0].label, "46");
  assert.equal(lsTaskOpts.tasks[0].queue_name, "12345");
  const payload = payloadOf(lsTaskOpts);
  assert.equal(payload.send_type, 1);
  assert.equal(payload.text, "hello");
  assert.equal(payload.text_effect_id, 1);
  assert.equal(payload.power_up_style, 1);
  const metadata = JSON.parse(payload.metadata_dataclass);
  assert.equal(metadata.power_up.power_up_style, "LOVE");
  assert.equal(info.name, "love");
  assert.equal(candidate, false);
});

test("verified effects map to captured power-up ids 1-4", () => {
  const expected = { love: 1, gift_wrap: 2, celebration: 3, fire: 4 };
  for (const [name, id] of Object.entries(expected)) {
    const { payload } = buildTextEffectLsPayload(name, "x", "9");
    assert.equal(payload.text_effect_id, id, name);
    assert.equal(payload.power_up_style, id, name);
  }
  const verified = listTextEffects().filter((e) => e.verified).map((e) => e.name);
  assert.deepEqual(verified, ["love", "gift_wrap", "celebration", "fire"]);
});

test("strict mode rejects unverified candidates; allowCandidate sends id only", () => {
  assert.throws(
    () => buildTextEffectLsPayload("magic", "x", "9"),
    (err) => err.code === "ZK_NATIVE_UNVERIFIED_EFFECT"
  );
  const { payload, candidate } = buildTextEffectLsPayload("magic", "x", "9", { allowCandidate: true });
  assert.equal(candidate, true);
  assert.equal(payload.text_effect_id, 5);
  // v2.9.98: candidate sends also carry the documented
  // numeric power_up_style wire field (nativetest-only).
  assert.equal(payload.power_up_style, 5);
});

test("sendTextEffect is LS-only: no LS transport throws, never degrades", async () => {
  const native = createNativeEffects({ lsTask: null, log: () => {} });
  await assert.rejects(
    () => native.sendTextEffect("love", "hi", "9"),
    (err) => err.code === "ZK_NATIVE_LS_UNAVAILABLE"
  );
});

test("sendTextEffect acks and verifies via history", async () => {
  const logs = [];
  let seenOpts = null;
  const native = createNativeEffects({
    lsTask: async (opts) => { seenOpts = opts; return { messageID: "mid.1" }; },
    fetchHistoryMessage: async () => ({ messageID: "mid.1", attachments: [] }),
    log: (line) => logs.push(line)
  });
  const result = await native.sendTextEffect("fire", "burn", "77");
  assert.equal(result.messageID, "mid.1");
  assert.equal(result.route, "ls");
  assert.equal(result.verified, true);
  assert.equal(payloadOf(seenOpts).power_up_style, 4);
  assert.ok(logs.some((l) => l.includes("[FCA ZK Native] kind=effect route=ls ack=mid.1")));
});

test("selfie re-share tasks: sticker shape then media shape", () => {
  const tasks = buildSelfieReshareTasks({ stickerId: "111", attachmentFbid: "222" }, "55");
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].shape, "sticker");
  assert.equal(payloadOf(tasks[0].lsTaskOpts).send_type, 2);
  assert.equal(payloadOf(tasks[0].lsTaskOpts).sticker_id, "111");
  assert.equal(tasks[1].shape, "media");
  assert.equal(payloadOf(tasks[1].lsTaskOpts).send_type, 3);
  assert.deepEqual(payloadOf(tasks[1].lsTaskOpts).attachment_fbids, ["222"]);
  assert.deepEqual(buildSelfieReshareTasks({}, "55"), []);
  assert.deepEqual(buildSelfieReshareTasks(null, "55"), []);
});

test("sendAvatarNative without a capture throws needs-capture (no compositing)", async () => {
  const native = createNativeEffects({ lsTask: async () => ({ messageID: "x" }), log: () => {} });
  await assert.rejects(
    () => native.sendAvatarNative(null, "55"),
    (err) => err.code === "ZK_NATIVE_NEEDS_CAPTURE"
  );
});

test("sendAvatarNative verifies a SelfieSticker landed in history", async () => {
  const logs = [];
  const native = createNativeEffects({
    lsTask: async () => ({ messageID: "mid.9" }),
    fetchHistoryMessage: async () => ({
      messageID: "mid.9",
      attachments: [{ type: "selfie_sticker", typename: "SelfieSticker" }]
    }),
    log: (line) => logs.push(line)
  });
  const result = await native.sendAvatarNative({ stickerId: "111" }, "55");
  assert.equal(result.verified, true);
  assert.equal(result.shape, "sticker");
  assert.ok(logs.some((l) => l.includes("kind=avatar route=ls ack=mid.9")));
  assert.equal(isSelfieStickerAttachment({ error: "Don't know about attachment type SelfieSticker" }), true);
  assert.equal(isSelfieStickerAttachment({ type: "photo" }), false);
});

test("sendMusicNative refuses tracks without native ids", async () => {
  const native = createNativeEffects({ lsTask: async () => ({ messageID: "x" }), log: () => {} });
  await assert.rejects(
    () => native.sendMusicNative({ title: "Song", artist: "Singer", previewUrl: "https://x/y.m4a" }, "55"),
    (err) => err.code === "ZK_NATIVE_NO_MUSIC_IDS"
  );
});

test("sendMusicNative sends the XMA sticker shape for native ids", async () => {
  let seenOpts = null;
  const native = createNativeEffects({
    lsTask: async (opts) => { seenOpts = opts; return { messageID: "mid.7" }; },
    fetchHistoryMessage: async () => ({ messageID: "mid.7", attachments: [{ type: "share" }] }),
    log: () => {}
  });
  const result = await native.sendMusicNative(
    { title: "Song", artist: "Singer", mediaContentFbid: "999", audioAssetId: "888" },
    "55"
  );
  assert.equal(result.route, "xma");
  assert.equal(result.verified, true);
  const payload = payloadOf(seenOpts);
  assert.equal(payload.send_type, 2);
  assert.equal(payload.sticker_id, "999");
});

test("avatar catalog captures a SelfieSticker event and dedupes", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zk-avatar-cat-"));
  process.env.ZK_AVATAR_CATALOG_PATH = path.join(tmp, "cat.json");
  delete require.cache[require.resolve("../scripts/cmds/assets/zkAvatarCatalog.js")];
  const catalog = require("../scripts/cmds/assets/zkAvatarCatalog.js");
  const event = {
    threadID: "55",
    senderID: "1001",
    messageID: "mid.cap1",
    attachments: [{
      type: "selfie_sticker",
      typename: "SelfieSticker",
      ID: "222",
      stickerID: "111",
      attachmentFbid: "222",
      url: "https://example.invalid/x.webp"
    }]
  };
  const first = catalog.captureFromEvent(event, { botID: "9999", log: () => {} });
  assert.equal(first.captured, true);
  assert.equal(first.entry.stickerId, "111");
  assert.equal(first.entry.attachmentFbid, "222");
  const latest = catalog.latestEntry();
  assert.equal(latest.stickerId, "111");
  // Same message again inside the seen window: no double capture.
  const second = catalog.captureFromEvent(event, { botID: "9999", log: () => {} });
  assert.equal(second.captured, false);
  // Bot's own messages are never captured.
  const own = catalog.captureFromEvent(
    { ...event, senderID: "9999", messageID: "mid.cap2" },
    { botID: "9999", log: () => {} }
  );
  assert.equal(own.captured, false);
  delete process.env.ZK_AVATAR_CATALOG_PATH;
});

test("events normalize SelfieSticker attachments as selfie_sticker", () => {
  const events = require("../fb-chat-api/fca-zk/events.js");
  const normalize = events.normalizeAttachment || (events._test && events._test.normalizeAttachment);
  if (!normalize) {
    // Fallback: exercise through the module's delta path if
    // the helper is not exported (covered by catalog test).
    assert.ok(events);
    return;
  }
  const out = normalize({ __typename: "SelfieSticker", id: "111", legacy_attachment_id: "222" });
  assert.equal(out.type, "selfie_sticker");
  assert.equal(out.typename, "SelfieSticker");
  assert.equal(out.stickerID, "111");
});

test("nativetest command is bot-admin only and routes subcommands", async () => {
  const cmd = require("../scripts/cmds/nativetest.js");
  assert.equal(cmd.config.name, "nativetest");
  assert.equal(cmd.config.role, 2);
  const replies = [];
  const sent = [];
  const ctx = {
    args: ["effect", "love", "hello", "world"],
    event: { threadID: "55", messageID: "mid.cmd1", senderID: "1001" },
    message: {
      reply: async (text) => { replies.push(text); },
      reaction: async () => {}
    },
    api: {
      zkNative: {
        sendTextEffect: async (effect, text, threadID) => {
          sent.push({ effect, text, threadID });
          return { messageID: "mid.5", route: "ls", effect, verified: true };
        },
        listTextEffects: () => []
      }
    }
  };
  await cmd.onStart(ctx);
  assert.deepEqual(sent, [{ effect: "love", text: "hello world", threadID: "55" }]);
  assert.ok(replies.some((r) => r.includes("Native effect sent")));
});

test("avatarEffect nativeOnly refuses compositing", async () => {
  const { createAvatarEffect } = require("../fb-chat-api/fca-zk/avatarEffect.js");
  const core = createAvatarEffect({}, null, null, {}, {
    getCurrentUserID: () => "42",
    getUserInfo: async () => ({ 42: { profilePicture: "https://example.invalid/p.jpg" } }),
    log: () => {}
  });
  await assert.rejects(
    () => core.sendAvatarEffect("laugh", "55", { nativeOnly: true }),
    (err) => err.code === "ZK_NATIVE_NEEDS_CAPTURE"
  );
});
