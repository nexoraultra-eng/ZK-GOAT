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
  for (const engine of ["zk", "legacy"]) {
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
  const api = { zkEngine: "zk", getCurrentUserID: () => "4242" };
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
  const api = { zkEngine: "zk", getCurrentUserID: () => "4242" };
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
  const api = { zkEngine: "zk", getCurrentUserID: () => "4242" };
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
  const api = { zkEngine: "zk", getCurrentUserID: () => "4242" };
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

function makeFakeApi() {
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

async function makeZkApi(extraDeps = {}) {
  const fakeApi = makeFakeApi();
  const log = fakeLog();
  // v2.9.87: FCA ZK's sender downloads URL attachments
  // itself, so the adapter passes them through unchanged;
  // the fetch stub remains for the music-core paths.
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "image/jpeg" : null) },
    arrayBuffer: async () => Buffer.from("fake-jpeg")
  });
  const engineLogin = zkEngine.createEngineLogin(
    (creds, opts, cb) => cb(null, { legacy: true }),
    {
      loadZkLogin: () => (creds, opts, cb) => cb(null, fakeApi),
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
  return { api, fakeApi, log };
}

test("adapter: avatar effect names send plain, no attachment (v2.9.7)", async () => {
  const { api, fakeApi, log } = await makeZkApi();
  for (const requested of ["avatar_love", "avatar_anger", "avatar_laugh", "avatar_cry"]) {
    fakeApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(fakeApi._sent[0].msg.effect, undefined, `${requested} sends no effect`);
    assert.equal(fakeApi._sent[0].msg.attachment, undefined, `${requested} sends no WebP attachment`);
    assert.equal(fakeApi._sent[0].msg.body, "hi", requested);
    assert.ok(!log.lines.some((l) => l.includes("animated-webp") || l.includes("ls-avatar")), "no avatar wire in logs");
  }
});

test("adapter: attachment + effect keeps FCA ZK effect id, URL passes through (v2.9.87)", async () => {
  const { api, fakeApi, log } = await makeZkApi();
  await api.sendMessage({
    body: "caption",
    effect: "love",
    attachment: "https://example.com/cover.jpg"
  }, "123");
  // v2.9.87 spec change: FCA ZK sends numeric effect ids
  // natively and its sender downloads URL attachments
  // itself — the adapter neither strips the effect nor
  // pre-downloads the URL (that was the removed nx path).
  assert.equal(fakeApi._sent[0].msg.text_effect_id, "1");
  assert.equal(fakeApi._sent[0].msg.attachment, "https://example.com/cover.jpg");
  assert.ok(log.lines.some((l) => l.includes("wireId=1")), "send log carries the wire id");
});

test("adapter: sticker + effect keeps FCA ZK effect id", async () => {
  const { api, fakeApi } = await makeZkApi();
  await api.sendMessage({ sticker: "369239263222822", effect: "fire" }, "123");
  assert.equal(fakeApi._sent[0].msg.text_effect_id, "4");
  assert.equal(fakeApi._sent[0].msg.sticker, "369239263222822");
});

test("adapter: plain text effect still passes through (regression)", async () => {
  const { api, fakeApi } = await makeZkApi();
  await api.sendMessage({ body: "hi", effect: "love" }, "123");
  assert.equal(fakeApi._sent[0].msg.text_effect_id, "1");
});

test("adapter: text effects map to verified wire ids", async () => {
  const { api, fakeApi, log } = await makeZkApi();
  // v2.9.87: FCA ZK wire shape is the numeric id itself,
  // including magic=5 (the removed nx engine sent it plain).
  const cases = [
    ["love", "1", 1],
    ["gift_wrap", "2", 2],
    ["celebration", "3", 3],
    ["fire", "4", 4],
    ["magic", "5", 5]
  ];
  for (const [requested, wireIdText, wireId] of cases) {
    fakeApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(fakeApi._sent[0].msg.text_effect_id, wireIdText, `${requested} -> ${wireIdText}`);
    assert.ok(log.lines.some((l) => l.includes(`wireId=${wireId}`)));
  }
});
