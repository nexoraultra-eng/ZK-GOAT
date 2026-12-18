"use strict";

/**
 * ZK Bot — Messenger effect send-path regression tests.
 *
 * Live bug (2026-12-18): fca-nx logged "effect ignored (invalid
 * or not a plain text send): AVATAR_LAUGH / AVATAR_CRY" — avatar
 * effects sent without animation because sendWithEffect attached
 * the bot avatar image, turning the send into an attachment send
 * (nx only applies effects to plain-text sends).
 *
 * v2.9.5: research showed avatar effects have no numeric wire
 * id at all (fca-nx's 1000-1003 are unverified and never
 * animated) — a real one is a transparent animated WebP
 * attachment composited on-device. These tests pin: sendWithEffect
 * passes only the avatar effect name + bubble text on nx/zk
 * (legacy keeps the picture+fallback degrade), the nx adapter
 * composites the WebP and sends it as the attachment with
 * wire=animated-webp logging, compositing/send failure falls
 * back to the verified text effect, and text effects keep the
 * nx MQTT path unchanged.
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

// ---------- sendWithEffect: avatar effects pass name + bubble text ----------

test("nx avatar effect sends effect name + body only, no ids, no attachment", async () => {
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "hahaha",
    effect: "avatar_laugh"
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].effect, "avatar_laugh");
  assert.equal(captured[0].body, "hahaha");
  assert.equal(captured[0].attachment, undefined, "the FCA layer composites the WebP itself");
  assert.equal(captured[0].text_effect_id, undefined, "avatar effects have no numeric wire id");
  assert.equal(captured[0].text_effect_ids, undefined);
});

test("nx avatar effect with empty body uses emoji as bubble text", async () => {
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "",
    effect: "avatar_cry"
  });
  assert.equal(captured[0].effect, "avatar_cry");
  assert.ok(captured[0].body, "emoji becomes the bubble text");
  assert.equal(captured[0].attachment, undefined);
  assert.equal(captured[0].text_effect_id, undefined);
});

test("zk avatar effect leaves WebP compositing to the ZK send layer", async () => {
  const captured = [];
  const api = { zkEngine: "zk", getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "hi",
    effect: "avatar_love"
  });
  assert.equal(captured[0].effect, "avatar_love");
  assert.equal(captured[0].attachment, undefined);
  assert.equal(captured[0].text_effect_id, undefined, "no numeric id: ZK FCA sends send_type 9 + WebP");
});

test("legacy avatar effect still attaches the bot avatar image + fallback id", async () => {
  const captured = [];
  const api = { zkEngine: "legacy", getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: "",
    effect: "avatar_laugh"
  });
  assert.match(String(captured[0].attachment), /graph\.facebook\.com\/4242\/picture/);
  assert.equal(captured[0].text_effect_id, "3", "legacy degrade: avatar_laugh fallback is celebration=3");
});

test("uptime-style boxed body + avatar effect passes name + full body on nx", async () => {
  const captured = [];
  const api = { zkEngine: "nx", getCurrentUserID: () => "4242" };
  const boxed = "┌───── ZK Bot Uptime ⬤\n│ Running for: 1m\n└──────────⬤";
  await zkFca.sendWithEffect({
    api,
    message: mockMessage(captured),
    event: baseEvent(),
    body: boxed,
    effect: "avatar_anger"
  });
  assert.equal(captured[0].body, boxed);
  assert.equal(captured[0].effect, "avatar_anger");
  assert.equal(captured[0].attachment, undefined);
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

const FAKE_WEBP = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([16, 0, 0, 0]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("ANIM-fake-frames", "ascii")
]);

async function makeNxApi(extraDeps = {}) {
  const nxApi = makeFakeNxApi();
  const log = fakeLog();
  // v2.9.2: the nx adapter downloads URL attachments to temp
  // streams before sending (fca-nx silently drops URL
  // strings), so the harness stubs fetch for attachment tests.
  // v2.9.5: avatar compositing is stubbed too (fast, no
  // canvas/sharp) — the real builder is covered in
  // zk-avatar-effects.test.js.
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "image/jpeg" : null) },
    arrayBuffer: async () => Buffer.from("fake-jpeg")
  });
  const buildAvatarEffect = async ({ effect, text }) => ({
    buffer: FAKE_WEBP,
    width: 400,
    height: 400,
    frames: 12,
    truncated: String(text || "").length > 200,
    style: "laugh",
    effect
  });
  const engineLogin = zkEngine.createEngineLogin(
    (creds, opts, cb) => cb(null, { legacy: true }),
    {
      loadNxLogin: () => (creds, opts, cb) => cb(null, nxApi),
      env: {},
      log,
      fetchImpl,
      buildAvatarEffect,
      fetchAvatarBuffer: async () => null,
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

test("adapter: avatar effect composites WebP and sends it as attachment (v2.9.5)", async () => {
  const { api, nxApi, log } = await makeNxApi();
  await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "123");
  // No numeric avatar wire id exists (fca-nx 1000-1003 never
  // animated): the adapter sends the composited animated
  // WebP as the attachment with an empty body.
  assert.equal(nxApi._sent[0].msg.effect, undefined, "no text effect rides along");
  const att = nxApi._sent[0].msg.attachment;
  assert.ok(att && typeof att.pipe === "function", "WebP buffer became a read stream for fca-nx");
  att.resume();
  assert.equal(nxApi._sent[0].msg.body, "", "empty body: text lives in the bubble");
  assert.ok(
    log.lines.some((l) => l.includes("effect=avatar_laugh") && l.includes("wire=animated-webp")),
    "send log records the avatar wire"
  );
});

test("adapter: all four avatar effects route to the WebP send (v2.9.5)", async () => {
  const { api, nxApi, log } = await makeNxApi();
  for (const requested of ["avatar_love", "avatar_anger", "avatar_laugh", "avatar_cry"]) {
    nxApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(nxApi._sent[0].msg.effect, undefined, `${requested} sends no text effect`);
    const att = nxApi._sent[0].msg.attachment;
    assert.ok(att && typeof att.pipe === "function", `${requested} sends the WebP attachment`);
    att.resume();
    assert.ok(log.lines.some((l) => l.includes(`effect=${requested}`) && l.includes("wire=animated-webp")));
  }
});

test("adapter: avatar compositing failure falls back to verified text effect (v2.9.5)", async () => {
  const { api, nxApi, log } = await makeNxApi({ buildAvatarEffect: async () => null });
  await api.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "123");
  assert.equal(nxApi._sent[0].msg.effect, "CELEBRATION");
  assert.equal(nxApi._sent[0].msg.attachment, undefined);
  assert.equal(nxApi._sent[0].msg.body, "hahaha");
  assert.ok(
    log.lines.some((l) => l.includes("effect=CELEBRATION") && l.includes("wireId=3") && l.includes("requested=avatar_laugh")),
    "fallback log records requested effect + exact wire id"
  );
});

test("adapter: avatar fallback mapping covers all four avatar effects (v2.9.5)", async () => {
  const { api, nxApi, log } = await makeNxApi({ buildAvatarEffect: async () => null });
  const cases = [
    ["avatar_love", "LOVE", 1],
    ["avatar_anger", "FIRE", 4],
    ["avatar_laugh", "CELEBRATION", 3],
    ["avatar_cry", "CELEBRATION", 3]
  ];
  for (const [requested, wireName, wireId] of cases) {
    nxApi._sent.length = 0;
    log.lines.length = 0;
    await api.sendMessage({ body: "hi", effect: requested }, "123");
    assert.equal(nxApi._sent[0].msg.effect, wireName, `${requested} fallback -> ${wireName}`);
    assert.ok(log.lines.some((l) => l.includes(`wireId=${wireId}`) && l.includes(`requested=${requested}`)));
  }
});

test("adapter: auto avatar picture attachment replaced by the composited WebP", async () => {
  const { api, nxApi } = await makeNxApi();
  await api.sendMessage({
    body: "😢",
    effect: "avatar_cry",
    attachment: "https://graph.facebook.com/4242/picture?type=large&width=720&height=720"
  }, "123");
  assert.equal(nxApi._sent[0].msg.effect, undefined);
  const att = nxApi._sent[0].msg.attachment;
  assert.ok(att && typeof att.pipe === "function", "auto picture dropped, WebP stream sent instead");
  att.resume();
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

test("adapter: text effects unchanged by the avatar remap (v2.9.2)", async () => {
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
