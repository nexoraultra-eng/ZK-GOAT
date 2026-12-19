"use strict";

// v2.9.39: avatar routing fix. Live failure: _avt native
// sends were discarded and duplicated through the plain
// attachment fallback (rendered as a static-looking
// composite, "not native"). Root causes pinned here:
//   - fca-nx history formats a landed native avatar
//     (SelfieSticker typename) as an unknown-type error
//     object, which the verifier treated as invisible;
//   - fca-nx lsTask rejects when its ack extraction
//     finds no ids, even when Facebook accepted the send;
//   - the adapter trusted any raw sendAvatarEffect, and
//     the legacy engine had no avatar surface at all.
// Pins: routing (avatar core only, music never touched),
// unknown-type verify, ack-rejection -> history scan,
// scan-miss -> attachment fallback, 100ms looping
// animation, and the legacy avatar surface.
//
// Run: node --test tests/zk-avatar-v2939.test.js

const test = require("node:test");
const assert = require("node:assert/strict");

const avatarEngine = require("../fb-chat-api/zk-fca/avatarEffect");
const zkEngine = require("../fb-chat-api/zkEngine");
const avtCmd = require("../scripts/cmds/avt");

const BOT_ID = "61597621354473";

async function photoBuffer() {
  const { createCanvas } = require("canvas");
  const canvas = createCanvas(240, 240);
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 240, 240);
  grad.addColorStop(0, "#f59e0b");
  grad.addColorStop(1, "#2563eb");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 240, 240);
  ctx.fillStyle = "#fbbf24";
  ctx.beginPath();
  ctx.arc(120, 105, 55, 0, Math.PI * 2);
  ctx.fill();
  return new Promise((resolve, reject) => {
    canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/png");
  });
}

function fakeFetch(photo) {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "image/png" },
    arrayBuffer: async () => photo
  });
}

function fakeCoreDeps(photo, overrides = {}) {
  const calls = { upload: [], send: [], ls: [], scan: [] };
  const logs = [];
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
    fetchImpl: fakeFetch(photo),
    lsTask: async (opts) => {
      calls.ls.push(opts);
      return { messageID: "mid.1" };
    },
    verifySent: async () => true,
    scanSent: async (threadID, sinceMs) => {
      calls.scan.push({ threadID, sinceMs });
      return null;
    },
    verifyDelayMs: 0,
    log: (line) => logs.push(line),
    ...overrides
  };
  return { calls, sender, deps, logs };
}

// ---------- routing ----------

test("nx routing: shared avatar core runs, raw sendAvatarEffect and music are never touched", async () => {
  const photo = await photoBuffer();
  const rawAvatarCalls = [];
  const musicCalls = [];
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
      { messageID: "mid.9", senderID: BOT_ID, timestamp: Date.now(), attachments: [{ type: "animated_image", animatedWebpUrl: "https://img.example/a.webp" }] }
    ],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    OldMessage: async () => ({ messageID: "raw2", threadID: "t1" }),
    // A foreign raw implementation must not reroute _avt.
    sendAvatarEffect: async (...args) => {
      rawAvatarCalls.push(args);
      return { via: "music-fallback", messageID: "wrong" };
    },
    sendMusicSticker: async (...args) => {
      musicCalls.push(args);
      throw new Error("music must not be called for avatar sends");
    }
  };
  zkEngine.adaptApi(api, { fetchImpl: fakeFetch(photo) }, "nx");
  const result = await api.sendAvatarEffect("anger", "t1", { text: "hahah" });
  assert.equal(result.via, "avatar-ls");
  assert.equal(result.verified, true);
  assert.equal(rawAvatarCalls.length, 0, "raw sendAvatarEffect must not run on nx");
  assert.equal(musicCalls.length, 0, "music surface must not run for avatar sends");
  assert.equal(lsCalls.length, 1);
  const payload = JSON.parse(lsCalls[0].tasks[0].payload);
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
});

test("zk routing: ZK FCA's own raw sendAvatarEffect is trusted", async () => {
  const rawCalls = [];
  const api = {
    getCurrentUserID: () => BOT_ID,
    getAppState: () => [{ key: "c_user", value: BOT_ID }],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    sendAvatarEffect: async (effect, threadID, opts) => {
      rawCalls.push({ effect, threadID, opts });
      return { via: "avatar-ls", messageID: "mid.zk", verified: true };
    }
  };
  zkEngine.adaptApi(api, {}, "zk");
  const result = await api.sendAvatarEffect("love", "t1", { text: "hi" });
  assert.equal(result.messageID, "mid.zk");
  assert.equal(rawCalls.length, 1);
  assert.equal(rawCalls[0].effect, "love");
});

test("_avt command calls sendAvatarEffect and never the music surface", async () => {
  const avatarCalls = [];
  const musicCalls = [];
  const api = {
    listAvatarEffects: () => avatarEngine.listAvatarEffects(),
    sendAvatarEffect: async (effect, threadID, opts) => {
      avatarCalls.push({ effect, threadID, opts });
      return { messageID: "mid.avt" };
    },
    sendMusicSticker: async (...args) => { musicCalls.push(args); },
    setMessageReaction: () => {}
  };
  const message = { reply: async () => ({ messageID: "list1" }) };
  const event = { threadID: "t1", messageID: "e1", senderID: "u1", isGroup: true };
  await avtCmd.onStart({ args: ["anger", "hahah"], message, event, api });
  assert.equal(avatarCalls.length, 1);
  assert.equal(avatarCalls[0].effect, "anger");
  assert.equal(avatarCalls[0].opts.text, "hahah");
  assert.equal(musicCalls.length, 0);
});

// ---------- verification ----------

test("nx verifier: unknown-type attachment object counts as landed, bare file does not", async () => {
  const api = {
    getCurrentUserID: () => BOT_ID,
    getAppState: () => [{ key: "c_user", value: BOT_ID }],
    getThreadHistory: async () => [
      { messageID: "m1", attachments: [{ error: "Don't know about attachment type MessageSelfieSticker" }] },
      { messageID: "m2", attachments: [{ type: "file" }] },
      { messageID: "m3", attachments: [] }
    ],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    OldMessage: async () => ({ messageID: "raw2", threadID: "t1" })
  };
  zkEngine.adaptApi(api, {}, "nx");
  assert.equal(await api.zkVerifyAvatarSent("t1", "m1"), true);
  assert.equal(await api.zkVerifyAvatarSent("t1", "m2"), false);
  assert.equal(await api.zkVerifyAvatarSent("t1", "m3"), false);
});

test("nx scan: finds recent bot message with unknown-type attachment, ignores others", async () => {
  const now = Date.now();
  const api = {
    getCurrentUserID: () => BOT_ID,
    getAppState: () => [{ key: "c_user", value: BOT_ID }],
    getThreadHistory: async () => [
      { messageID: "other", senderID: "someone-else", timestamp: now, attachments: [{ type: "photo", url: "https://img.example/p.jpg" }] },
      { messageID: "old", senderID: BOT_ID, timestamp: now - 10 * 60 * 1000, attachments: [{ type: "photo", url: "https://img.example/p.jpg" }] },
      { messageID: "landed", senderID: BOT_ID, timestamp: now, attachments: [{ error: "Don't know about attachment type MessageSelfieSticker" }] }
    ],
    sendMessage: async () => ({ messageID: "raw1", threadID: "t1" }),
    OldMessage: async () => ({ messageID: "raw2", threadID: "t1" })
  };
  zkEngine.adaptApi(api, {}, "nx");
  const hit = await api.zkScanAvatarSent("t1", now - 1000);
  assert.deepEqual(hit, { messageID: "landed" });
  assert.equal(await api.zkScanAvatarSent("t1", now + 60 * 1000), null);
});

// ---------- native chain ----------

test("native ack rejection -> history scan finds landed send, no attachment fallback", async () => {
  const photo = await photoBuffer();
  const { calls, sender, deps, logs } = fakeCoreDeps(photo, {
    lsTask: async (opts) => {
      calls.ls.push(opts);
      throw { error: "Lightspeed task rejected." };
    },
    scanSent: async (threadID, sinceMs) => {
      calls.scan.push({ threadID, sinceMs });
      return { messageID: "mid.scan" };
    }
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("anger", "t1", { text: "hahah" });
  assert.equal(result.via, "avatar-ls");
  assert.equal(result.verified, true);
  assert.equal(result.messageID, "mid.scan");
  assert.equal(calls.send.length, 0, "attachment fallback must not duplicate a landed native send");
  assert.ok(logs.some((l) => l.includes("native wire=ls-avatar verify=scan-visible")));
  assert.ok(!logs.some((l) => /fallback-cover|fallback-audio/.test(l)), "no music fallback stages in avatar logs");
});

test("native verify=false -> scan hit ends the chain", async () => {
  const photo = await photoBuffer();
  const { calls, sender, deps } = fakeCoreDeps(photo, {
    verifySent: async () => false,
    scanSent: async () => ({ messageID: "mid.scan2" })
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("love", "t1", { text: "hi" });
  assert.equal(result.via, "avatar-ls");
  assert.equal(result.messageID, "mid.scan2");
  assert.equal(calls.send.length, 0);
});

test("native verify=false + scan miss -> attachment fallback (same WebP)", async () => {
  const photo = await photoBuffer();
  const { calls, sender, deps } = fakeCoreDeps(photo, {
    verifySent: async (threadID, messageID) => messageID === "sent-1"
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  const result = await core.sendAvatarEffect("cry", "t1", { text: "sad" });
  assert.equal(result.via, "avatar-attachment");
  assert.equal(calls.send.length, 1);
  assert.ok(Buffer.isBuffer(calls.send[0].attachment), "fallback sends the composite WebP buffer");
  assert.equal(calls.send[0].attachment.toString("ascii", 8, 12), "WEBP");
});

test("session-dead native failure never scans or falls back", async () => {
  const photo = await photoBuffer();
  const { calls, sender, deps } = fakeCoreDeps(photo, {
    lsTask: async () => {
      const err = new Error("Not logged in");
      err.zkErrorClass = "auth";
      throw err;
    }
  });
  const core = avatarEngine.createAvatarEffect({}, null, null, sender, deps);
  await assert.rejects(core.sendAvatarEffect("love", "t1"), (err) => err.zkErrorClass === "auth");
  assert.equal(calls.scan.length, 0);
  assert.equal(calls.send.length, 0);
});

// ---------- animation ----------

test("animated WebP: 12 frames, 100ms delay, infinite loop", async () => {
  const photo = await photoBuffer();
  const built = await avatarEngine.buildAnimatedWebp(photo, "love", "hello");
  assert.equal(built.frames, 12);
  assert.equal(avatarEngine.FRAME_DELAY_MS, 100);
  const chunks = [];
  let off = 12;
  while (off + 8 <= built.buffer.length) {
    const type = built.buffer.toString("ascii", off, off + 4);
    const size = built.buffer.readUInt32LE(off + 4);
    chunks.push({ type, data: built.buffer.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size % 2);
  }
  const anim = chunks.find((c) => c.type === "ANIM");
  assert.ok(anim, "ANIM chunk present");
  assert.equal(anim.data.readUInt16LE(4), 0, "loop count 0 = forever");
  const frames = chunks.filter((c) => c.type === "ANMF");
  assert.equal(frames.length, 12);
  for (const frame of frames) {
    // ANMF header: x(3) y(3) w(3) h(3) delay(3) flags(1)
    const delay = frame.data[12] | (frame.data[13] << 8) | (frame.data[14] << 16);
    assert.equal(delay, 100);
    assert.equal(frame.data[15], 0x02, "replace blending");
  }
});

// ---------- legacy surface ----------

test("legacy: attachLegacyAvatar wires the shared core (stream upload, verified attachment send)", async () => {
  const photo = await photoBuffer();
  const uploads = [];
  const sends = [];
  const api = {
    getCurrentUserID: () => BOT_ID,
    getUserInfo: async (id) => ({ [String(id)]: { profilePicture: "https://img.example/bot.jpg" } }),
    uploadAttachment: (attachments, callback) => {
      uploads.push(attachments);
      callback(null, [{ image_id: "999001" }]);
    },
    sendMessage: async (form) => {
      sends.push(form);
      return { threadID: "t1", messageID: "legacy-1" };
    },
    getThreadHistory: async () => [
      { messageID: "legacy-1", senderID: BOT_ID, timestamp: Date.now(), attachments: [{ type: "animated_image", animatedWebpUrl: "https://img.example/a.webp" }] }
    ]
  };
  zkEngine.attachLegacyAvatar(api, { fetchImpl: fakeFetch(photo) });
  assert.equal(typeof api.sendAvatarEffect, "function");
  assert.deepEqual(api.listAvatarEffects().map((e) => e.name), ["love", "anger", "laugh", "cry"]);
  const result = await api.sendAvatarEffect("laugh", "t1", { text: "haha" });
  assert.equal(result.via, "avatar-attachment");
  assert.equal(result.verified, true);
  assert.equal(uploads.length, 1);
  assert.ok(Array.isArray(uploads[0]) && typeof uploads[0][0].pipe === "function", "legacy upload receives a stream array");
  assert.equal(sends.length, 1);
  assert.ok(typeof sends[0].attachment.pipe === "function", "legacy send receives a stream attachment");
});
