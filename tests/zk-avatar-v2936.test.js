"use strict";

// v2.9.36: native avatar effects rebuilt in ZK FCA.
// Pins: effect catalog/aliases, LS payload shape
// (send_type 9 / source 65556 / string attachment_fbids),
// animated-WebP muxer structure, profile-picture fetch
// with silhouette rejection (no pic -> clear English
// error, never a silhouette send), fetch-back verify
// fallback order, ZK sender MQTT avatar payload, Buffer
// WebP sniffing on upload, the nx adapter surface, and
// the _avt command list/reply flow.
//
// Run: node --test tests/zk-avatar-v2936.test.js

const test = require("node:test");
const assert = require("node:assert/strict");

const avatarEngine = require("../fb-chat-api/zk-fca/avatarEffect");
const { createSender } = require("../fb-chat-api/zk-fca/send");
const zkEngine = require("../fb-chat-api/zkEngine");
const avtCmd = require("../scripts/cmds/avt");

const BOT_ID = "61597621354473";

async function canvasPng(draw, w = 240, h = 240) {
  const { createCanvas } = require("canvas");
  const canvas = createCanvas(w, h);
  draw(canvas.getContext("2d"), w, h);
  return new Promise((resolve, reject) => {
    canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/png");
  });
}

async function photoBuffer() {
  return canvasPng((ctx) => {
    const grad = ctx.createLinearGradient(0, 0, 240, 240);
    grad.addColorStop(0, "#f59e0b");
    grad.addColorStop(1, "#2563eb");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 240, 240);
    ctx.fillStyle = "#fbbf24";
    ctx.beginPath();
    ctx.arc(120, 105, 55, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111827";
    ctx.fillRect(60, 175, 120, 65);
  });
}

async function silhouetteBuffer() {
  return canvasPng((ctx) => {
    ctx.fillStyle = "#e4e6eb";
    ctx.fillRect(0, 0, 200, 200);
    ctx.fillStyle = "#9aa0a6";
    ctx.beginPath();
    ctx.arc(100, 78, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(100, 190, 62, Math.PI, 0);
    ctx.fill();
  }, 200, 200);
}

function parseChunks(buffer, start = 12, end = buffer.length) {
  const chunks = [];
  let off = start;
  while (off + 8 <= end) {
    const type = buffer.toString("ascii", off, off + 4);
    const size = buffer.readUInt32LE(off + 4);
    chunks.push({ type, size, data: buffer.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size % 2);
  }
  return chunks;
}

function fakeCoreDeps(overrides = {}) {
  const calls = { upload: [], send: [], ls: [] };
  const sender = {
    uploadAttachment: async (att) => {
      calls.upload.push(att);
      return { ID: "777001", id: "777001", kind: "image" };
    },
    sendMessage: async (form) => {
      calls.send.push(form);
      return { threadID: "t1", messageID: `sent-${calls.send.length}` };
    }
  };
  const deps = {
    getCurrentUserID: () => BOT_ID,
    getUserInfo: async () => ({ [BOT_ID]: { profilePicture: "https://img.example/bot.jpg" } }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => photoBuffer()
    }),
    lsTask: async (opts) => {
      calls.ls.push(opts);
      return { messageID: "mid.1" };
    },
    verifySent: async () => true,
    verifyDelayMs: 0,
    log: () => {},
    ...overrides
  };
  return { calls, sender, deps };
}

// ---------- catalog ----------

test("resolveAvatarEffect: names, aliases, numbers, unknown", () => {
  assert.equal(avatarEngine.resolveAvatarEffect("love").name, "love");
  assert.equal(avatarEngine.resolveAvatarEffect("avatar_anger").name, "anger");
  assert.equal(avatarEngine.resolveAvatarEffect("HAHA").name, "laugh");
  assert.equal(avatarEngine.resolveAvatarEffect("1003").name, "cry");
  assert.equal(avatarEngine.resolveAvatarEffect("2").name, "anger");
  assert.equal(avatarEngine.resolveAvatarEffect("nope"), null);
  assert.equal(avatarEngine.resolveAvatarEffect(""), null);
  assert.deepEqual(
    avatarEngine.listAvatarEffects().map((e) => e.name),
    ["love", "anger", "laugh", "cry"]
  );
});

// ---------- LS payload shape ----------

test("buildAvatarLsPayload: send_type 9, source 65556, string fbids, empty text", () => {
  const payload = avatarEngine.buildAvatarLsPayload(777001, "t9", { otid: "123" });
  assert.equal(payload.thread_id, "t9");
  assert.equal(payload.otid, "123");
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
  assert.equal(payload.sync_group, 1);
  assert.deepEqual(payload.attachment_fbids, ["777001"]);
  assert.equal(payload.text, null);
  assert.equal(payload.initiating_source, 0);
  assert.equal(payload.skip_url_preview_gen, 1);
  assert.equal(payload.text_has_links, 0);
  assert.equal(payload.multitab_env, 0);
});

test("buildAvatarLsPayload: truncated bubble carries full text + reply metadata", () => {
  const payload = avatarEngine.buildAvatarLsPayload("42", "t9", {
    text: "the full long text",
    truncated: true,
    replyToMessage: "m1"
  });
  assert.equal(payload.text, "the full long text");
  assert.deepEqual(payload.reply_metadata, {
    reply_source_id: "m1",
    reply_source_type: 1,
    reply_type: 0
  });
  const task = avatarEngine.buildAvatarLsTask("42", "t9", {});
  assert.equal(task.lsTaskOpts.taskType, "send_message_mqtt");
  assert.equal(task.lsTaskOpts.tasks[0].label, "46");
  assert.equal(task.lsTaskOpts.tasks[0].queue_name, "t9");
  assert.equal(JSON.parse(task.lsTaskOpts.tasks[0].payload).otid, task.otid);
});

test("extractUploadId: ZK shape and nx array shape", () => {
  assert.deepEqual(avatarEngine.extractUploadId({ ID: "55", kind: "image" }), { id: "55", kind: "image" });
  assert.deepEqual(
    avatarEngine.extractUploadId([{ file_id: "9" }, { image_id: "77" }]),
    { id: "77", kind: "image" }
  );
  assert.equal(avatarEngine.extractUploadId({}), null);
});

// ---------- animated WebP ----------

test("buildAnimatedWebp: VP8X/ANIM/ANMF structure, 12 frames, decodable", async () => {
  const built = await avatarEngine.buildAnimatedWebp(await photoBuffer(), "love", "Hello ZK");
  assert.equal(built.width, 400);
  assert.equal(built.frames, 12);
  assert.equal(built.truncated, false);
  assert.equal(built.buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(built.buffer.toString("ascii", 8, 12), "WEBP");
  const chunks = parseChunks(built.buffer);
  assert.equal(chunks[0].type, "VP8X");
  assert.equal(chunks[0].data[0], 0x12, "alpha + animation flags");
  assert.equal(chunks[1].type, "ANIM");
  const frames = chunks.filter((c) => c.type === "ANMF");
  assert.equal(frames.length, 12);
  const sharp = require("sharp");
  const meta = await sharp(built.buffer, { animated: true }).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.pages, 12);
  assert.equal(meta.hasAlpha, true);
  // Frame 0 composited over a background is a real picture:
  // the avatar circle center is opaque.
  const { data, info } = await sharp(built.buffer, { page: 0 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const center = (150 * info.width + 200) * info.channels;
  assert.equal(data[center + 3], 255, "avatar center opaque");
});

test("buildAnimatedWebp: long text grows the canvas and truncates honestly", async () => {
  const built = await avatarEngine.buildAnimatedWebp(
    await photoBuffer(),
    "cry",
    "word ".repeat(140)
  );
  assert.equal(built.truncated, true);
  assert.ok(built.height <= 820, `height ${built.height} within cap`);
  assert.ok(built.height > 400);
});

test("muxAnimatedWebp rejects empty frame lists", () => {
  assert.throws(() => avatarEngine.muxAnimatedWebp([], { width: 4, height: 4 }), /at least one frame/);
});

// ---------- profile picture ----------

test("avatarUrlFromUserInfo + generated URL detection", () => {
  const info = { [BOT_ID]: { profilePicture: "https://img.example/a.jpg", thumbSrc: "https://img.example/b.jpg" } };
  assert.equal(avatarEngine.avatarUrlFromUserInfo(info, BOT_ID), "https://img.example/a.jpg");
  assert.equal(avatarEngine.avatarUrlFromUserInfo({ [BOT_ID]: { profilePicture: null } }, BOT_ID), "");
  assert.equal(avatarEngine.isGeneratedPictureUrl(`https://graph.facebook.com/${BOT_ID}/picture?type=large`), true);
  assert.equal(avatarEngine.isGeneratedPictureUrl("https://img.example/a.jpg"), false);
});

test("looksLikeDefaultSilhouette: silhouette yes, photo and B&W gradient no", async () => {
  assert.equal(await avatarEngine.looksLikeDefaultSilhouette(await silhouetteBuffer()), true);
  assert.equal(await avatarEngine.looksLikeDefaultSilhouette(await photoBuffer()), false);
  const bw = await canvasPng((ctx) => {
    const grad = ctx.createLinearGradient(0, 0, 0, 240);
    grad.addColorStop(0, "#f8fafc");
    grad.addColorStop(1, "#334155");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 240, 240);
    ctx.fillStyle = "#94a3b8";
    ctx.beginPath();
    ctx.arc(120, 100, 50, 0, Math.PI * 2);
    ctx.fill();
  });
  assert.equal(await avatarEngine.looksLikeDefaultSilhouette(bw), false);
});

test("sendAvatarEffect: no profile picture -> ZK_AVATAR_NO_PIC, nothing sent", async () => {
  const { calls, sender, deps } = fakeCoreDeps({
    getUserInfo: async () => ({ [BOT_ID]: { profilePicture: null, thumbSrc: null } })
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  await assert.rejects(
    core.sendAvatarEffect("love", "t1"),
    (err) => err.code === "ZK_AVATAR_NO_PIC" && /profile picture/i.test(err.message)
  );
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.send.length, 0);
  assert.equal(calls.ls.length, 0);
});

test("sendAvatarEffect: default silhouette bytes -> ZK_AVATAR_NO_PIC", async () => {
  const sil = await silhouetteBuffer();
  const { calls, sender, deps } = fakeCoreDeps({
    getUserInfo: async () => ({
      [BOT_ID]: { profilePicture: `https://graph.facebook.com/${BOT_ID}/picture?type=large` }
    }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => sil
    })
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  await assert.rejects(core.sendAvatarEffect("cry", "t1"), (err) => err.code === "ZK_AVATAR_NO_PIC");
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.send.length, 0);
});

test("sendAvatarEffect: unknown effect and missing thread are validation errors", async () => {
  const { sender, deps } = fakeCoreDeps();
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  await assert.rejects(core.sendAvatarEffect("sparkles", "t1"), /Unknown avatar effect/);
  await assert.rejects(core.sendAvatarEffect("love", ""), /threadID/);
});

// ---------- send chain ----------

test("sendAvatarEffect: native LS send verified ends the chain", async () => {
  const { calls, sender, deps } = fakeCoreDeps();
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("laugh", "t1", { text: "haha", replyToMessage: "e1" });
  assert.equal(result.via, "avatar-ls");
  assert.equal(result.verified, true);
  assert.equal(result.effect, "laugh");
  assert.equal(result.messageID, "mid.1");
  assert.equal(calls.upload.length, 1);
  assert.equal(calls.upload[0].filename, "zk-avatar.webp");
  assert.equal(calls.upload[0].contentType, "image/webp");
  assert.equal(calls.send.length, 0, "no fallback after verified native send");
  const payload = JSON.parse(calls.ls[0].tasks[0].payload);
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
  assert.deepEqual(payload.attachment_fbids, ["777001"]);
  assert.equal(payload.text, null, "bubble carries the text");
  assert.equal(payload.reply_metadata.reply_source_id, "e1");
});

test("sendAvatarEffect: native verify=false falls to the attachment send", async () => {
  let verifyCalls = 0;
  const { calls, sender, deps } = fakeCoreDeps({
    verifySent: async () => {
      verifyCalls++;
      return verifyCalls > 2; // native: two not-visible verdicts, attachment: visible
    }
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("love", "t1", { text: "hi" });
  assert.equal(result.via, "avatar-attachment");
  assert.equal(result.verified, true);
  assert.equal(calls.send.length, 1);
  assert.ok(Buffer.isBuffer(calls.send[0].attachment), "WebP buffer attached");
  assert.equal(calls.send[0].attachment.toString("ascii", 0, 4), "RIFF");
});

test("sendAvatarEffect: native + attachment invisible -> verified text effect", async () => {
  const { calls, sender, deps } = fakeCoreDeps({
    lsTask: async () => {
      throw { error: "Lightspeed task rejected." };
    },
    verifySent: async () => false
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("anger", "t1", { text: "grr" });
  assert.equal(result.via, "avatar-text-fallback");
  assert.equal(calls.send.length, 2, "attachment attempt, then text effect");
  assert.equal(calls.send[1].effect, "fire", "anger degrades to the verified FIRE text effect");
  assert.equal(calls.send[1].body, "grr");
});

test("sendAvatarEffect: session-dead native failure never falls back", async () => {
  const dead = new Error("not logged in");
  dead.zkErrorClass = "auth";
  const { calls, sender, deps } = fakeCoreDeps({
    lsTask: async () => {
      throw dead;
    }
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  await assert.rejects(core.sendAvatarEffect("love", "t1"), (err) => err.zkErrorClass === "auth");
  assert.equal(calls.send.length, 0);
});

// ---------- ZK sender ----------

test("ZK sender sendAvatarAttachment: MQTT payload carries the avatar pair", async () => {
  const published = [];
  const mqtt = {
    isConnected: () => true,
    publish: (topic, payload, opts, cb) => {
      published.push({ topic, payload: JSON.parse(payload) });
      if (typeof cb === "function") cb(null);
    },
    waitForAck: async () => ({ messageID: "ack.1" })
  };
  const sender = createSender({ getCurrentUserID: () => BOT_ID }, null, null, () => mqtt, {});
  const result = await sender.sendAvatarAttachment({
    attachmentId: 777001,
    threadID: "t9",
    text: "",
    replyToMessage: "e1",
    isSingleUser: false
  });
  assert.equal(result.messageID, "ack.1");
  assert.equal(published.length, 1);
  assert.equal(published[0].topic, "/send_message2");
  const p = published[0].payload;
  assert.equal(p.send_type, 9);
  assert.equal(p.source, 65556);
  assert.equal(p.sync_group, 1);
  assert.deepEqual(p.attachment_fbids, ["777001"]);
  assert.deepEqual(p.attachment_ids, ["777001"]);
  assert.equal(p.body, "");
  assert.equal(p.reply_to_message_id, "e1");
  assert.equal(p.is_group_thread, true);
});

test("ZK sender uploadAttachment: bare WebP Buffer is typed as an image", async () => {
  let capturedFile = null;
  const http = {
    postMultipart: async (url, fields) => {
      capturedFile = fields.file;
      return {
        status: 200,
        body: JSON.stringify({ payload: { metadata: [{ image_id: "555001" }] } })
      };
    }
  };
  const sender = createSender({ getCurrentUserID: () => BOT_ID }, http, null, () => null, {});
  const webp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0x10, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP"),
    Buffer.alloc(16)
  ]);
  const uploaded = await sender.uploadAttachment(webp);
  assert.equal(uploaded.id, "555001");
  assert.equal(uploaded.kind, "image");
  assert.match(capturedFile.filename, /\.webp$/);
  assert.equal(capturedFile.contentType, "image/webp");
});

// ---------- nx adapter ----------

test("nx adapter: sendAvatarEffect runs the shared core over lsTask", async () => {
  const photo = await photoBuffer();
  const lsCalls = [];
  const api = {
    getCurrentUserID: () => BOT_ID,
    getAppState: () => [{ key: "c_user", value: BOT_ID }],
    getUserInfo: async (id) => ({ [String(id)]: { profilePicture: "https://img.example/bot.jpg" } }),
    uploadAttachment: async () => [{ image_id: "777001" }],
    lsTask: async (opts) => {
      lsCalls.push(opts);
      return { type: "send_message_mqtt", threadID: "t1", messageID: "mid.9" };
    },
    getThreadHistory: async () => [
      { messageID: "mid.9", attachments: [{ type: "animated_image", animatedWebpUrl: "https://img.example/a.webp" }] }
    ],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    OldMessage: async () => ({ messageID: "raw2", threadID: "t1" })
  };
  zkEngine.adaptApi(api, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => photo
    })
  }, "nx");
  assert.equal(typeof api.sendAvatarEffect, "function");
  assert.deepEqual(api.listAvatarEffects().map((e) => e.name), ["love", "anger", "laugh", "cry"]);
  const result = await api.sendAvatarEffect("cry", "t1", { text: "sad" });
  assert.equal(result.via, "avatar-ls");
  assert.equal(result.verified, true);
  assert.equal(lsCalls.length, 1);
  const payload = JSON.parse(lsCalls[0].tasks[0].payload);
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
  assert.deepEqual(payload.attachment_fbids, ["777001"]);
});

test("nx adapter: avatar verify rejects a message without a renderable attachment", async () => {
  const api = {
    getCurrentUserID: () => BOT_ID,
    getAppState: () => [{ key: "c_user", value: BOT_ID }],
    getThreadHistory: async () => [
      { messageID: "m1", attachments: [] },
      { messageID: "m2", attachments: [{ type: "file" }] },
      { messageID: "m3", attachments: [{ type: "photo", url: "https://img.example/p.jpg" }] }
    ],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    OldMessage: async () => ({ messageID: "raw2", threadID: "t1" })
  };
  zkEngine.adaptApi(api, {}, "nx");
  assert.equal(await api.zkVerifyAvatarSent("t1", "m1"), false);
  assert.equal(await api.zkVerifyAvatarSent("t1", "m2"), false);
  assert.equal(await api.zkVerifyAvatarSent("t1", "m3"), true);
  assert.equal(await api.zkVerifyAvatarSent("t1", "missing"), false);
});

// ---------- _avt command ----------

function mockMessage(captured) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async () => {}
  };
}

const baseEvent = (extra = {}) => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  isGroup: true,
  body: "",
  ...extra
});

test("avt command: config, parsing, list registration", async () => {
  assert.equal(avtCmd.config.name, "avt");
  assert.deepEqual(avtCmd.config.aliases, ["avatarfx"]);
  assert.equal(avtCmd.config.author, "ZK Zihad");
  const { parseAvtArgs, FALLBACK_EFFECTS } = avtCmd._test;
  assert.deepEqual(parseAvtArgs([], FALLBACK_EFFECTS), { mode: "list" });
  assert.equal(parseAvtArgs(["love", "hi", "there"], FALLBACK_EFFECTS).text, "hi there");
  assert.equal(parseAvtArgs(["3"], FALLBACK_EFFECTS).effect.name, "laugh");
  assert.equal(parseAvtArgs(["nope"], FALLBACK_EFFECTS).mode, "invalid");

  global.GoatBot = { onReply: new Map() };
  const captured = [];
  await avtCmd.onStart({
    args: [],
    message: mockMessage(captured),
    event: baseEvent(),
    api: { listAvatarEffects: () => FALLBACK_EFFECTS }
  });
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /1\. 😍 love/);
  assert.match(String(captured[0]), /Reply with a number/);
  const registered = global.GoatBot.onReply.get("sent-1");
  assert.ok(registered, "list reply registered");
  assert.equal(registered.commandName, "avt");
});

test("avt command: reply number sends the chosen effect", async () => {
  const sent = [];
  const api = {
    listAvatarEffects: () => avtCmd._test.FALLBACK_EFFECTS,
    sendAvatarEffect: async (effect, threadID, opts) => {
      sent.push({ effect, threadID, opts });
      return { messageID: "av1" };
    }
  };
  const captured = [];
  await avtCmd.onReply({
    event: baseEvent({ body: "2", messageID: "e2" }),
    message: mockMessage(captured),
    Reply: { at: Date.now() },
    api
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].effect, "anger");
  assert.equal(sent[0].threadID, "t1");
  assert.equal(sent[0].opts.replyToMessage, "e2");
});

test("avt command: invalid reply and expired list answer in English", async () => {
  const api = { listAvatarEffects: () => avtCmd._test.FALLBACK_EFFECTS };
  const captured = [];
  await avtCmd.onReply({
    event: baseEvent({ body: "9" }),
    message: mockMessage(captured),
    Reply: { at: Date.now() },
    api
  });
  assert.match(String(captured[0]), /Reply with a number from 1 to 4/);
  const captured2 = [];
  await avtCmd.onReply({
    event: baseEvent({ body: "1" }),
    message: mockMessage(captured2),
    Reply: { at: Date.now() - avtCmd._test.LIST_TTL_MS - 1 },
    api
  });
  assert.match(String(captured2[0]), /expired/);
});

test("avt command: direct send + no-profile-picture error text", async () => {
  const sent = [];
  const api = {
    listAvatarEffects: () => avtCmd._test.FALLBACK_EFFECTS,
    sendAvatarEffect: async (effect, threadID, opts) => {
      sent.push({ effect, opts });
      return { messageID: "av1" };
    }
  };
  await avtCmd.onStart({
    args: ["love", "hello", "zk"],
    message: mockMessage([]),
    event: baseEvent(),
    api
  });
  assert.equal(sent[0].effect, "love");
  assert.equal(sent[0].opts.text, "hello zk");

  const noPic = new Error("Bot account has no profile picture.");
  noPic.code = "ZK_AVATAR_NO_PIC";
  noPic.zkErrorClass = "validation";
  const captured = [];
  await avtCmd.onStart({
    args: ["cry"],
    message: mockMessage(captured),
    event: baseEvent(),
    api: {
      listAvatarEffects: () => avtCmd._test.FALLBACK_EFFECTS,
      sendAvatarEffect: async () => {
        throw noPic;
      }
    }
  });
  assert.match(String(captured[0]), /no profile picture/);
  assert.match(String(captured[0]), /Set a profile photo on the bot account/);
});
