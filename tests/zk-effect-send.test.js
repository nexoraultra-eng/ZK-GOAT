"use strict";

/**
 * ZK Bot — Messenger effect send-path regression tests.
 *
 * v2.9.7: avatar effects were removed (simple + fast).
 * These tests pin: sendWithEffect with an avatar_* name
 * sends plain (no ids, no attachment, no compositing),
 * the nx adapter sends avatar_* names plain, and text
 * effects keep the nx MQTT path unchanged.
 *
 * Run: node --test tests/zk-effect-send.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");

const infoLines = [];
global.utils = {
  getPrefix: () => "_",
  log: { info: (...a) => infoLines.push(a.join(" ")) }
};

const FORK = path.join(__dirname, "..");
const zkFca = require(path.join(FORK, "scripts/cmds/assets/zkFca.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));

function mockMessage(captured) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    }
  };
}

const baseEvent = () => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  timestamp: Date.now()
});

// ---------- sendWithEffect: avatar names send plain (v2.9.7) ----------

test("avatar effect name sends plain on every engine", async () => {
  for (const engine of ["nx", "zk", "legacy"]) {
    const captured = [];
    const api = { zkEngine: engine, getCurrentUserID: () => "4242" };
    await zkFca.sendWithEffect({
      api,
      message: mockMessage(captured),
      event: baseEvent(),
      body: "hahaha",
      effect: "avatar_laugh"
    });
    assert.equal(captured.length, 1, engine);
    assert.equal(captured[0].effect, undefined, `${engine}: no effect field`);
    assert.equal(captured[0].body, "hahaha", engine);
    assert.equal(captured[0].attachment, undefined, `${engine}: no avatar picture/WebP attached`);
    assert.equal(captured[0].text_effect_id, undefined, engine);
    assert.equal(captured[0].text_effect_ids, undefined, engine);
  }
});

test("text effect still carries name + ids through sendWithEffect", async () => {
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "hi",
    effect: "love"
  });
  assert.equal(captured[0].effect, "love");
  assert.equal(captured[0].text_effect_id, "1");
});

// ---------- sendWithEffect: attachment + effect ----------

test("attachment + effect sends attachment plain, logs info once", async () => {
  infoLines.length = 0;
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  const attachment = "https://example.com/cover.jpg";
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "caption",
    effect: "love",
    attachment
  });
  assert.equal(captured.length, 1, "no extra follow-up message by default");
  assert.equal(captured[0].attachment, attachment);
  assert.equal(captured[0].effect, undefined, "effect fields stripped for attachment send");
  assert.equal(captured[0].text_effect_id, undefined);
  assert.ok(
    infoLines.some((l) => l.includes("effect skipped (attachment send) effect=love")),
    "one info log explains the skipped effect"
  );
});

test("attachment + effect + effectFollowUp sends a follow-up effect text", async () => {
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  const result = await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "caption",
    effect: "fire",
    attachment: "https://example.com/cover.jpg",
    effectFollowUp: true
  });
  assert.equal(captured.length, 2);
  assert.equal(captured[0].effect, undefined);
  assert.equal(captured[1].effect, "fire");
  assert.ok(captured[1].body, "follow-up carries the effect emoji/body");
  assert.equal(captured[1].attachment, undefined, "follow-up is plain text so the effect animates");
  assert.equal(result.messageID, "sent-1", "attachment result is returned");
});

test("failed effect follow-up does not fail the attachment send", async () => {
  let calls = 0;
  const message = {
    reply: async () => {
      calls += 1;
      if (calls === 2) throw new Error("follow-up boom");
      return { messageID: "sent-1", threadID: "t1" };
    }
  };
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  const result = await zkFca.sendWithEffect({
    api,
    message,
    event: baseEvent(),
    body: "caption",
    effect: "love",
    attachment: "https://example.com/cover.jpg",
    effectFollowUp: true
  });
  assert.equal(result.messageID, "sent-1");
  assert.equal(calls, 2);
});

// ---------- nx adapter: normalizeOutgoing effect rules ----------

function fakeLog() {
  const lines = [];
  return {
    lines,
    info: (...a) => lines.push(a.join(" ")),
    warn: (...a) => lines.push(a.join(" ")),
    error: (...a) => lines.push(a.join(" "))
  };
}

function makeFakeNxApi() {
  const api = {
    _sent: [],
    getCurrentUserID: () => "100000000000001",
    getAppState: () => ([
      { key: "c_user", value: "100000000000001", domain: ".facebook.com", path: "/" },
      { key: "xs", value: "fake-xs", domain: ".facebook.com", path: "/" }
    ]),
    setOptions: () => {},
    sendMessage: async (msg, threadID) => {
      api._sent.push({ msg, threadID });
      return { threadID: String(threadID), messageID: "mid.1" };
    },
    sendTypingIndicator: (threadID, isTyping, options, callback) => {
      if (typeof callback === "function") callback(null, true);
      return Promise.resolve(true);
    },
    listenMqtt: (callback) => {
      const emitter = new EventEmitter();
      emitter.stopListening = (cb) => { if (cb) cb(); };
      emitter.stopListeningAsync = async () => {};
      api.stopListening = emitter.stopListening;
      return emitter;
    }
  };
  return api;
}

async function makeNxApi(extraDeps = {}) {
  const nxApi = makeFakeNxApi();
  const log = fakeLog();
  // v2.9.2: the nx adapter downloads URL attachments to temp
  // streams before sending (fca-nx silently drops URL
  // strings), so the harness stubs fetch for attachment tests.
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "image/jpeg" : null) },
    arrayBuffer: async () => Buffer.from("fake-jpeg")
  });
  const engineLogin = zkEngine.createEngineLogin(
    (creds, opts, cb) => cb(null, { legacy: true }),
    {
      loadNxLogin: () => (creds, opts, cb) => cb(null, nxApi),
      env: {},
      log,
      fetchImpl,
      verifyTimeoutMs: 500,
      listenWatchdogMs: 80,
      ...extraDeps
    }
  );
  const api = await new Promise((resolve, reject) => {
    engineLogin({ appState: [{ key: "c_user", value: "100000000000001", domain: "facebook.com", path: "/" }] }, {}, (err, a) => (err ? reject(err) : resolve(a)));
  });
  return { api, nxApi, log };
}

test("adapter: avatar effect names send plain, no attachment (v2.9.7)", async () => {
  const { api, nxApi, log } = await makeNxApi();
  for (const requested of ["avatar_love", "avatar_anger", "avatar_laugh", "avatar_cry"]) {
    nxApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(nxApi._sent[0].msg.effect, undefined, `${requested} sends no effect`);
    assert.equal(nxApi._sent[0].msg.attachment, undefined, `${requested} sends no WebP attachment`);
    assert.equal(nxApi._sent[0].msg.body, "hi", requested);
    assert.ok(!log.lines.some((l) => l.includes("animated-webp") || l.includes("ls-avatar")), "no avatar wire in logs");
  }
});

test("adapter: real attachment + effect strips effect, URL attachment becomes a stream (v2.9.2)", async () => {
  const { api, nxApi, log } = await makeNxApi();
  await api.sendMessage({
    body: "caption",
    effect: "love",
    attachment: "https://example.com/cover.jpg"
  }, "123");
  assert.equal(nxApi._sent[0].msg.effect, undefined);
  const att = nxApi._sent[0].msg.attachment;
  assert.ok(att && typeof att.pipe === "function", "URL attachment downloaded to a read stream for fca-nx");
  att.resume();
  const skipped = log.lines.filter((l) => l.includes("effect skipped (non-plain send) effect=LOVE"));
  assert.equal(skipped.length, 1, "exactly one info line");
  assert.ok(!log.lines.some((l) => l.includes("effect ignored")), "nx warn path never reached");
});

test("adapter: sticker + effect strips effect", async () => {
  const { api, nxApi } = await makeNxApi();
  await api.sendMessage({ sticker: "369239263222822", effect: "fire" }, "123");
  assert.equal(nxApi._sent[0].msg.effect, undefined);
  assert.equal(nxApi._sent[0].msg.sticker, "369239263222822");
});

test("adapter: plain text effect still passes through (regression)", async () => {
  const { api, nxApi } = await makeNxApi();
  await api.sendMessage({ body: "hi", effect: "love" }, "123");
  assert.equal(nxApi._sent[0].msg.effect, "LOVE");
});

test("adapter: text effects map to verified wire ids", async () => {
  const { api, nxApi, log } = await makeNxApi();
  const cases = [
    ["love", "LOVE", 1],
    ["gift_wrap", "GIFT_WRAP", 2],
    ["celebration", "CELEBRATION", 3],
    ["fire", "FIRE", 4],
    ["magic", undefined, null]
  ];
  for (const [requested, wireName, wireId] of cases) {
    nxApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(nxApi._sent[0].msg.effect, wireName, `${requested} -> ${wireName}`);
    if (wireId != null) assert.ok(log.lines.some((l) => l.includes(`wireId=${wireId}`)));
  }
});
