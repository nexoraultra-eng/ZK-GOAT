"use strict";

/**
 * ZK Bot v2.9.5 — true Messenger avatar effects.
 *
 * Research (2026-12-18): avatar effects have no numeric wire
 * id (fca-nx's 1000-1003 are unverified and never animated
 * live). A real avatar effect is a transparent animated WebP
 * attachment composited on-device (avatar + style animation
 * + text bubble, empty body; send_type 9 / source 65556).
 * ZK FCA composites it locally (fb-chat-api/src/
 * zkAvatarEffect.js) and sends it as the attachment; text
 * effects carry the captured power-up fields (power_up_style
 * + metadata_dataclass.power_up.power_up_style, ids
 * love=1 giftwrap=2 celebration=3 fire=4). The verified text
 * effect remains only as a failure fallback.
 *
 * Run: node --test tests/zk-avatar-effects.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const zkTextEffects = require(path.join(FORK, "fb-chat-api/src/zkTextEffects.js"));
const zkAvatarEffect = require(path.join(FORK, "fb-chat-api/src/zkAvatarEffect.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));
const { createSender } = require(path.join(FORK, "fb-chat-api/zk-fca/send.js"));

let sharp = null;
try { sharp = require("sharp"); } catch (_) { sharp = null; }

// ---------- catalog / wire mapping ----------

test("avatar catalog: animated-webp mechanism, send_type 9, verified fallbacks", () => {
  const cases = [
    ["avatar_love", "love", "1"],
    ["avatar_anger", "anger", "4"],
    ["avatar_laugh", "laugh", "3"],
    ["avatar_cry", "cry", "3"]
  ];
  for (const [name, style, fallbackId] of cases) {
    const info = zkTextEffects.resolveEffectInfo(name);
    assert.equal(info.kind, "avatar");
    assert.equal(info.id, null, `${name} has no numeric wire id`);
    assert.equal(info.mechanism, "animated-webp");
    assert.equal(info.style, style);
    assert.equal(info.sendType, 9);
    assert.equal(info.source, 65556);
    assert.equal(info.fallbackId, fallbackId);
  }
  assert.equal(zkTextEffects.AVATAR_SEND_TYPE, 9);
  assert.equal(zkTextEffects.AVATAR_SOURCE, 65556);
});

test("power-up fields: captured enum only (love=1 giftwrap=2 celebration=3 fire=4)", () => {
  assert.deepEqual(zkTextEffects.getPowerUpFields("love"), {
    power_up_style: 1,
    powerUpName: "LOVE",
    metadata_dataclass: { power_up: { power_up_style: "LOVE" } }
  });
  assert.equal(zkTextEffects.getPowerUpFields("celebration").power_up_style, 3);
  assert.equal(zkTextEffects.getPowerUpFields("fire").powerUpName, "FIRE");
  assert.equal(zkTextEffects.getPowerUpFields("magic"), null);
  assert.equal(zkTextEffects.getPowerUpFields("halloween"), null);
  assert.equal(zkTextEffects.getPowerUpFields("avatar_cry"), null);
  assert.equal(zkTextEffects.getPowerUpFields("nope"), null);
});

// ---------- WebP muxer + builder ----------

test("muxAnimatedWebp wraps frames into VP8X+ANIM+ANMF", { skip: !sharp && "sharp unavailable" }, async () => {
  const frames = [];
  for (let f = 0; f < 3; f++) {
    const raw = Buffer.alloc(400 * 400 * 4);
    for (let i = 0; i < 400 * 400; i++) {
      raw[i * 4] = 200;
      raw[i * 4 + 1] = f * 80;
      raw[i * 4 + 2] = 90;
      raw[i * 4 + 3] = 160;
    }
    const png = await sharp(raw, { raw: { width: 400, height: 400, channels: 4 } }).png().toBuffer();
    frames.push(await sharp(png).webp({ quality: 80, alphaQuality: 90 }).toBuffer());
  }
  const out = zkAvatarEffect.muxAnimatedWebp(frames, { width: 400, height: 400, delayMs: 90 });
  assert.ok(zkAvatarEffect.isAnimatedWebp(out));
  const meta = await sharp(out, { animated: true }).metadata();
  assert.equal(meta.pages, 3);
  assert.equal(meta.pageHeight, 400);
  assert.deepEqual(meta.delay, [90, 90, 90]);
  assert.equal(meta.loop, 0);
});

test("buildAvatarEffectWebp composites a real animated WebP (placeholder avatar)", { skip: !sharp && "sharp unavailable" }, async () => {
  const built = await zkAvatarEffect.buildAvatarEffectWebp({
    effect: "avatar_laugh",
    text: "hahaha uptime test",
    avatarBuffer: null
  });
  assert.ok(built, "builder returns a result");
  assert.ok(zkAvatarEffect.isAnimatedWebp(built.buffer));
  assert.equal(built.width, 400);
  assert.equal(built.height, 400);
  assert.equal(built.frames, 12);
  assert.equal(built.truncated, false);
  assert.equal(built.style, "laugh");
  const meta = await sharp(built.buffer, { animated: true }).metadata();
  assert.equal(meta.pages, 12);
  assert.equal(meta.format, "webp");
});

test("buildAvatarEffectWebp: long text grows the canvas and reports truncation", { skip: !sharp && "sharp unavailable" }, async () => {
  const longText = Array(30).fill("UPTIME Running 1d 2h CPU 8 cores RAM 512MB Commands 96").join("\n");
  const built = await zkAvatarEffect.buildAvatarEffectWebp({
    effect: "avatar_cry",
    text: longText,
    avatarBuffer: null
  });
  assert.ok(built);
  assert.equal(built.truncated, true, "send layer must keep the full text as body");
  assert.equal(built.height, 820);
  assert.ok(zkAvatarEffect.isAnimatedWebp(built.buffer));
});

test("buildAvatarEffectWebp: every avatar style renders", { skip: !sharp && "sharp unavailable" }, async () => {
  for (const effect of ["avatar_love", "avatar_anger", "avatar_cry"]) {
    const built = await zkAvatarEffect.buildAvatarEffectWebp({ effect, text: "hi", avatarBuffer: null });
    assert.ok(built && zkAvatarEffect.isAnimatedWebp(built.buffer), `${effect} renders`);
  }
});

test("fetchAvatarBuffer caches images and rejects non-images", async () => {
  zkAvatarEffect._avatarCache.clear();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return {
      ok: true,
      arrayBuffer: async () => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(32)])
    };
  };
  const first = await zkAvatarEffect.fetchAvatarBuffer("4242", { fetchImpl });
  const second = await zkAvatarEffect.fetchAvatarBuffer("4242", { fetchImpl });
  assert.ok(first && first.equals(second));
  assert.equal(calls, 1, "second fetch served from cache");
  const bad = await zkAvatarEffect.fetchAvatarBuffer("9999", {
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Buffer.from("not an image") })
  });
  assert.equal(bad, null);
  zkAvatarEffect._avatarCache.clear();
});

// ---------- ZK FCA sender: MQTT wire shapes ----------

function fakeSession() {
  return {
    userID: "111",
    getCurrentUserID: () => "111",
    jar: { headerFor: async () => "c_user=111" }
  };
}

function fakeHttp(uploads) {
  return {
    postMultipart: async (url, fields) => {
      uploads.push(fields.file);
      return { status: 200, body: JSON.stringify({ payload: { metadata: [{ image_id: "img7" }] } }) };
    },
    postForm: async () => ({ status: 200, body: JSON.stringify({ payload: { message_id: "mid.http" } }) })
  };
}

function fakeMqtt(published) {
  return {
    isConnected: () => true,
    publish: (topic, payload, opts, cb) => {
      published.push({ topic, payload: JSON.parse(payload) });
      cb(null);
    },
    waitForAck: async () => ({ messageID: "mid.mqtt" })
  };
}

const stubBuilder = (truncated = false) => async ({ effect }) => ({
  buffer: Buffer.from("RIFF....WEBP-fake"),
  truncated,
  effect
});

test("ZK sender MQTT avatar: send_type 9, source 65556, attachment, empty body", async () => {
  const uploads = [];
  const published = [];
  const logs = [];
  const sender = createSender(fakeSession(), fakeHttp(uploads), null, () => fakeMqtt(published), {
    log: { info: (...a) => logs.push(a.join(" ")) },
    fetchAvatarBuffer: async () => null,
    buildAvatarEffect: stubBuilder(false)
  });
  const result = await sender.sendMessage({ body: "love you", effect: "avatar_love" }, "t1");
  assert.equal(result.messageID, "mid.mqtt");
  assert.equal(published.length, 1);
  const payload = published[0].payload;
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
  assert.deepEqual(payload.attachment_fbids, ["img7"]);
  assert.deepEqual(payload.attachment_ids, ["img7"]);
  assert.equal(payload.body, "");
  assert.equal(payload.text_effect_id, undefined);
  assert.ok(logs.some((l) => l.includes("effect=avatar_love") && l.includes("wire=animated-webp")));
});

test("ZK sender MQTT avatar truncated bubble keeps full text as body", async () => {
  const published = [];
  const sender = createSender(fakeSession(), fakeHttp([]), null, () => fakeMqtt(published), {
    log: { info: () => {} },
    fetchAvatarBuffer: async () => null,
    buildAvatarEffect: stubBuilder(true)
  });
  await sender.sendMessage({ body: "very long uptime card text", effect: "avatar_anger" }, "t1");
  assert.equal(published[0].payload.body, "very long uptime card text");
  assert.equal(published[0].payload.send_type, 9);
});

test("ZK sender MQTT text effect carries power-up fields + text_effect_id", async () => {
  const published = [];
  const sender = createSender(fakeSession(), fakeHttp([]), null, () => fakeMqtt(published), {
    log: { info: () => {} }
  });
  await sender.sendMessage({ body: "party", effect: "celebration" }, "t1");
  const payload = published[0].payload;
  assert.equal(payload.send_type, 1);
  assert.equal(payload.text_effect_id, "3");
  assert.equal(payload.power_up_style, 3);
  assert.equal(payload.metadata_dataclass, JSON.stringify({ power_up: { power_up_style: "CELEBRATION" } }));
  await sender.sendMessage({ body: "sparkle", effect: "magic" }, "t1");
  assert.equal(published[1].payload.text_effect_id, "5");
  assert.equal(published[1].payload.power_up_style, undefined, "unverified magic gets no invented power-up fields");
});

test("ZK sender avatar upload failure retries once as verified text effect", async () => {
  const published = [];
  const http = {
    postMultipart: async () => {
      const err = new Error("upload rejected");
      err.zkErrorClass = "unknown";
      throw err;
    },
    postForm: async () => ({ status: 200, body: JSON.stringify({ payload: { message_id: "mid.http" } }) })
  };
  const sender = createSender(fakeSession(), http, null, () => fakeMqtt(published), {
    log: { info: () => {} },
    fetchAvatarBuffer: async () => null,
    buildAvatarEffect: stubBuilder(false)
  });
  const result = await sender.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.mqtt");
  assert.equal(published.length, 1, "only the fallback publish lands");
  assert.equal(published[0].payload.text_effect_id, "3");
  assert.equal(published[0].payload.power_up_style, 3);
  assert.equal(published[0].payload.body, "hahaha");
  assert.equal(published[0].payload.send_type, 1);
});

// ---------- nx adapter routing ----------

function fakeNxApi(behavior = {}) {
  const api = {
    _sent: [],
    getCurrentUserID: () => "111",
    getAppState: () => [{ key: "c_user", value: "111" }],
    sendMessage: async (msg, threadID) => {
      api._sent.push({ msg, threadID });
      if (behavior.failAttachment && msg.attachment) {
        const err = new Error("network down");
        err.zkErrorClass = "network";
        throw err;
      }
      return { threadID: String(threadID), messageID: "mid.nx" };
    },
    // OldMessage is callback-style in fca-nx (the adapter's
    // httpSend waits on the callback, not a promise).
    OldMessage: (msg, threadID, callback) => {
      api._sent.push({ msg, threadID, via: "http" });
      if (behavior.failHttp) {
        const err = new Error("http down");
        err.zkErrorClass = "network";
        callback(err);
        return;
      }
      callback(null, { threadID: String(threadID), messageID: "mid.http" });
    }
  };
  return api;
}

const nxDeps = (extra = {}) => ({
  log: { info: () => {}, warn: () => {}, error: () => {} },
  buildAvatarEffect: stubBuilder(false),
  fetchAvatarBuffer: async () => null,
  ...extra
});

test("nx adapter: avatar send failure falls back to verified text effect", async () => {
  const api = fakeNxApi({ failAttachment: true, failHttp: true });
  zkEngine.adaptApi(api, nxDeps(), "nx");
  const result = await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.nx");
  const last = api._sent[api._sent.length - 1];
  assert.equal(last.msg.effect, "CELEBRATION", "final attempt is the verified text effect");
  assert.equal(last.msg.attachment, undefined);
  assert.equal(last.msg.body, "hahaha");
});

test("nx adapter: truncated avatar bubble keeps full text as body", async () => {
  const api = fakeNxApi();
  zkEngine.adaptApi(api, nxDeps({ buildAvatarEffect: stubBuilder(true) }), "nx");
  await api.sendMessage({ body: "long uptime card", effect: "avatar_cry" }, "t1");
  assert.equal(api._sent[0].msg.body, "long uptime card");
  assert.ok(api._sent[0].msg.attachment && typeof api._sent[0].msg.attachment.pipe === "function");
  api._sent[0].msg.attachment.resume();
});

test("nx adapter: text effects keep the nx MQTT path unchanged", async () => {
  const api = fakeNxApi();
  zkEngine.adaptApi(api, nxDeps(), "nx");
  await api.sendMessage({ body: "hi", effect: "fire" }, "t1");
  assert.equal(api._sent[0].msg.effect, "FIRE");
  assert.equal(api._sent[0].msg.attachment, undefined);
  assert.equal(api._sent[0].msg.body, "hi");
  await api.sendMessage({ body: "hi", effect: "celebration" }, "t1");
  assert.equal(api._sent[1].msg.effect, "CELEBRATION");
});

test("nx adapter: zkSendHttp carries the avatar WebP as attachment", async () => {
  const api = fakeNxApi();
  zkEngine.adaptApi(api, nxDeps(), "nx");
  await api.zkSendHttp({ body: "love", effect: "avatar_love" }, "t1");
  const sent = api._sent[0];
  assert.equal(sent.via, "http");
  assert.ok(sent.msg.attachment && typeof sent.msg.attachment.pipe === "function");
  sent.msg.attachment.resume();
  assert.equal(sent.msg.body, "");
  assert.equal(sent.msg.effect, undefined);
});

// ---------- nx LS avatar task (v2.9.6) ----------

function fakeNxLsApi(behavior = {}) {
  const api = fakeNxApi(behavior);
  api._lsTasks = [];
  api._uploads = [];
  api.uploadAttachment = async (streams) => {
    api._uploads.push(streams);
    for (const s of streams) s.resume();
    if (behavior.failUpload) throw new Error("upload down");
    return [{ image_id: "998877" }];
  };
  api.lsTask = async (opts) => {
    api._lsTasks.push(opts);
    if (behavior.failLs) throw { error: "Lightspeed task ack timed out." };
    return { type: "send_message_mqtt", threadID: "t1", messageID: "mid.ls" };
  };
  return api;
}

test("nx LS avatar: publishes send_type 9 task with uploaded fbid, no attachment send", async () => {
  const api = fakeNxLsApi();
  const logs = [];
  zkEngine.adaptApi(api, nxDeps({ log: { info: (...a) => logs.push(a.join(" ")), warn: () => {}, error: () => {} } }), "nx");
  const result = await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.ls");
  assert.equal(api._sent.length, 0, "attachment send not used when LS succeeds");
  assert.equal(api._lsTasks.length, 1);
  const opts = api._lsTasks[0];
  assert.equal(opts.taskType, "send_message_mqtt");
  assert.equal(opts.tasks.length, 1);
  const task = opts.tasks[0];
  assert.equal(task.label, "46");
  assert.equal(task.queue_name, "t1");
  assert.equal(task.failure_count, null);
  assert.ok(Number.isInteger(task.task_id) && task.task_id > 400);
  const payload = JSON.parse(task.payload);
  assert.equal(payload.send_type, 9);
  assert.equal(payload.source, 65556);
  assert.equal(payload.thread_id, "t1");
  assert.equal(payload.text, null, "empty body: text lives in the bubble");
  assert.deepEqual(payload.attachment_fbids, ["998877"]);
  assert.equal(payload.sync_group, 1);
  assert.ok(payload.otid, "otid present");
  assert.ok(logs.some((l) => l.includes("effect=avatar_laugh") && l.includes("wire=ls-avatar") && l.includes("send_type=9")));
});

test("nx LS avatar: truncated bubble keeps full text in LS payload", async () => {
  const api = fakeNxLsApi();
  zkEngine.adaptApi(api, nxDeps({ buildAvatarEffect: stubBuilder(true) }), "nx");
  await api.sendMessage({ body: "long uptime card", effect: "avatar_cry" }, "t1");
  const payload = JSON.parse(api._lsTasks[0].tasks[0].payload);
  assert.equal(payload.text, "long uptime card");
  assert.equal(payload.send_type, 9);
});

test("nx LS avatar: LS failure falls back to attachment send", async () => {
  const api = fakeNxLsApi({ failLs: true });
  zkEngine.adaptApi(api, nxDeps(), "nx");
  const result = await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.nx", "attachment send lands after LS failure");
  assert.equal(api._lsTasks.length, 1);
  assert.ok(api._sent[0].msg.attachment && typeof api._sent[0].msg.attachment.pipe === "function");
  api._sent[0].msg.attachment.resume();
});

test("nx LS avatar: upload failure falls back to attachment send", async () => {
  const api = fakeNxLsApi({ failUpload: true });
  zkEngine.adaptApi(api, nxDeps(), "nx");
  const result = await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.nx");
  assert.equal(api._lsTasks.length, 0, "no LS task without an fbid");
});

test("nx LS avatar: LS + attachment failure ends in verified text effect", async () => {
  const api = fakeNxLsApi({ failLs: true, failAttachment: true, failHttp: true });
  zkEngine.adaptApi(api, nxDeps(), "nx");
  const result = await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.nx");
  const last = api._sent[api._sent.length - 1];
  assert.equal(last.msg.effect, "CELEBRATION");
  assert.equal(last.msg.attachment, undefined);
});

test("nx adapter: avatar with explicit attachment sends attachment plain", async () => {
  const api = fakeNxApi();
  zkEngine.adaptApi(api, nxDeps({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: async () => Buffer.from("fake-jpeg")
    })
  }), "nx");
  await api.sendMessage({
    body: "caption",
    effect: "avatar_love",
    attachment: "https://example.com/cover.jpg"
  }, "t1");
  assert.equal(api._sent[0].msg.effect, undefined);
  assert.ok(api._sent[0].msg.attachment && typeof api._sent[0].msg.attachment.pipe === "function");
  api._sent[0].msg.attachment.resume();
  assert.equal(api._sent[0].msg.body, "caption");
});
