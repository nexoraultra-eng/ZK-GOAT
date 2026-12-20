"use strict";

/**
 * ZK Bot v2.9.93 — music attachment send bypass.
 *
 * Live 2026-12-20 21:53 +06 (v2.9.92): "[ZK Music]
 * audio-stream sent messageID=? uploadMs=2153" +
 * "[ZK Send] via=failed ms=1926 class=unknown" and ZERO
 * "[ZK Send] attach" lines — the user saw ✅ with no
 * audio. The bypass chain pinned here:
 *  1. the engine's attachment verify only ran on send
 *     SUCCESS; a thrown attachment send (unknown upload
 *     failure) skipped the alternate route + verify;
 *  2. utils.message.reply swallowed the throw into
 *     `undefined`, which _music read as "sent";
 *  3. music's fire-and-forget verify (no messageID ->
 *     null verdict) let the command react ✅.
 * v2.9.93: detection logged up front for every shape,
 * thrown attachment sends get history-check + one
 * alternate route + verify, utils rethrows attachment
 * failures, and music awaits the verified result.
 *
 * Run: node --test tests/zk-attach-v2993.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable, Transform } = require("node:stream");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

// utils.js reads global.GoatBot.config.credentials at load time.
global.GoatBot = {
  config: {
    credentials: { gmailAccount: {} },
    antiSuspend: {}
  }
};

const { createSender } = require(path.join(FORK, "fb-chat-api/fca-zk/send.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));
const utils = require(path.join(FORK, "utils.js"));
const musicCmd = require(path.join(FORK, "scripts/cmds/music.js"));

// The exact shape music.js route A sends: fetchStream's
// byte-counting Transform with filename/contentType props.
function musicStream() {
  const source = Readable.from([Buffer.from("preview-audio")]);
  const counter = new Transform({
    transform(chunk, _enc, cb) { cb(null, chunk); }
  });
  const stream = source.pipe(counter);
  stream.filename = "zk-music-preview.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

function fsStream(p) {
  const s = Readable.from([Buffer.from("bytes")]);
  s.path = p;
  return s;
}

// ---------- engine harness ----------

function makeEngineApi({ historySequence = [], sendBehavior } = {}) {
  const state = { sends: [], httpSends: [], historyCalls: 0 };
  const api = {
    getCurrentUserID: () => "100000000000001",
    getAppState: () => [{ key: "c_user", value: "100000000000001" }],
    setOptions: () => {},
    isMqttConnected: () => true,
    sendMessage: async (msg, threadID) => {
      state.sends.push({ msg, threadID });
      if (sendBehavior) return sendBehavior(msg, threadID, state.sends.length);
      return { threadID: String(threadID), messageID: "mid.1", route: "mercury" };
    },
    OldMessage: (msg, threadID, cb) => {
      state.httpSends.push({ msg, threadID });
      cb(null, { threadID: String(threadID), messageID: "mid.http", route: "mercury" });
    },
    sendTypingIndicator: (threadID, isTyping, options, callback) => {
      if (typeof callback === "function") callback(null, true);
      return Promise.resolve(true);
    },
    getThreadHistory: async () => {
      const idx = Math.min(state.historyCalls, historySequence.length - 1);
      state.historyCalls += 1;
      const h = historySequence[idx];
      if (h === "error") throw new Error("history unavailable");
      return h;
    },
    listenMqtt: () => {
      const { EventEmitter } = require("node:events");
      const e = new EventEmitter();
      e.stopListening = (cb) => cb && cb();
      e.stopListeningAsync = async () => {};
      return e;
    }
  };
  return { api, state };
}

async function loginEngine(api) {
  const log = { lines: [], info: (...a) => log.lines.push(a.join(" ")), warn: (...a) => log.lines.push(a.join(" ")), error: () => {} };
  const login = zkEngine.createEngineLogin(
    (creds, opts, cb) => cb(new Error("legacy unused")),
    {
      env: { ZK_FCA_ENGINE: "zk" },
      log,
      loadZkLogin: () => (creds, opts, cb) => cb(null, api),
      attachVerifyDelayMs: 0,
      attachVerifyRetryDelayMs: 0
    }
  );
  const adapted = await login({ appState: [{ key: "c_user", value: "100000000000001" }] }, {});
  return { adapted, log };
}

const attachHistory = (messageID) => [
  { messageID, senderID: "100000000000001", timestamp: Date.now(), attachments: [{ type: "audio" }] }
];
const emptyHistory = () => [
  { messageID: "mid.other", senderID: "2002", timestamp: Date.now(), attachments: [] }
];
const unknownErr = () => {
  const err = new Error("Upload failed: no attachment id in Facebook response");
  err.zkErrorClass = "unknown";
  return err;
};

// ---------- detection: every shape ----------

test("detect: all attachment shapes used by call sites classify kind+shape", async () => {
  const { api } = makeEngineApi();
  const { adapted } = await loginEngine(api);
  const detect = adapted.__zkDetectAttachments;
  assert.equal(typeof detect, "function");

  const cases = [
    [{ attachment: musicStream() }, "audio", "stream", "music fetchStream Transform"],
    [{ attachment: fsStream("/tmp/song.mp3") }, "audio", "stream", "fs.ReadStream (autolink/tiktok/sing)"],
    [{ attachment: fsStream("/tmp/clip.mp4") }, "video", "stream", "fs.ReadStream video"],
    [{ attachment: [fsStream("/tmp/a.jpg"), fsStream("/tmp/b.jpg")] }, "photo", "array", "array of streams (thumbnails)"],
    [{ attachment: "https://audio.example/p.m4a" }, "audio", "url", "URL string (music-engine fallback)"],
    [{ attachment: "/tmp/song.mp3" }, "audio", "path", "local path string"],
    [{ attachment: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }, "file", "buffer", "bare Buffer"],
    [{ attachment: { path: "/tmp/clip.mp4", filename: "clip.mp4" } }, "video", "path", "{path} object"],
    [{ attachment: { url: "https://img.example/x.png" } }, "photo", "url", "{url} object"],
    [{ attachment: { buffer: Buffer.from("x"), filename: "a.mp3" } }, "audio", "buffer", "{buffer} object"],
    [{ attachments: musicStream() }, "audio", "stream", "plural attachments key"],
    [{ attachments: [fsStream("/tmp/a.mp3")] }, "audio", "array", "plural key + array"]
  ];
  for (const [form, kind, shape, label] of cases) {
    const info = detect(form);
    assert.ok(info, `${label}: detected`);
    assert.equal(info.kind, kind, `${label}: kind`);
    assert.equal(info.shape, shape, `${label}: shape`);
  }
  assert.equal(detect({ body: "hello" }), null, "text send is not an attachment");
  assert.equal(detect({ body: "x", attachment: [] }), null, "empty array is not an attachment");
  assert.equal(detect("hello"), null, "string body is not an attachment");
});

// ---------- engine: music shape engages attach path ----------

test("engine: music-shaped stream send logs attach-detect and verifies ok", async () => {
  const { api } = makeEngineApi({ historySequence: [attachHistory("mid.1")] });
  const { adapted, log } = await loginEngine(api);
  const sent = await adapted.sendMessage({ body: "🎵 cap", attachment: musicStream() }, "999");
  assert.equal(sent.verified, true);
  assert.equal(sent.verifyVerdict, "ok");
  assert.ok(
    log.lines.some((l) => /\[ZK Send\] attach-detect kind=audio shape=stream count=1/.test(l)),
    `attach-detect log: ${log.lines.join(" | ")}`
  );
  assert.ok(log.lines.some((l) => /\[ZK Send\] attach kind=audio route=mercury ok=yes verify=ok/.test(l)));
});

test("engine: thrown attachment send (21:53 shape) gets alternate Mercury route + verify", async () => {
  const { api, state } = makeEngineApi({
    // findLandedAttachment: nothing landed; then the
    // alternate send verifies against its messageID.
    historySequence: [emptyHistory(), attachHistory("mid.http")],
    sendBehavior: () => { throw unknownErr(); }
  });
  const { adapted, log } = await loginEngine(api);
  const sent = await adapted.sendMessage({ body: "🎵 cap", attachment: musicStream() }, "999");
  assert.equal(sent.messageID, "mid.http", "alternate route delivered");
  assert.equal(sent.verified, true);
  assert.equal(state.httpSends.length, 1, "one alternate Mercury attempt");
  assert.ok(log.lines.some((l) => /attach-detect kind=audio shape=stream/.test(l)), "detection logged before failure");
  assert.ok(log.lines.some((l) => /attach kind=audio route=mercury ok=yes verify=ok/.test(l)));
});

test("engine: thrown attachment send that already landed resolves without a second copy", async () => {
  const { api, state } = makeEngineApi({
    historySequence: [attachHistory("mid.landed")],
    sendBehavior: () => { throw unknownErr(); }
  });
  const { adapted } = await loginEngine(api);
  const sent = await adapted.sendMessage({ body: "🎵 cap", attachment: musicStream() }, "999");
  assert.equal(sent.messageID, "mid.landed");
  assert.equal(sent.verified, true);
  assert.equal(state.httpSends.length, 0, "no duplicate send");
  assert.equal(state.sends.length, 1);
});

test("engine: attachment send failing everywhere throws ZK_ATTACH_UNVERIFIED", async () => {
  const { api } = makeEngineApi({
    historySequence: [emptyHistory(), emptyHistory(), emptyHistory()],
    sendBehavior: () => { throw unknownErr(); }
  });
  api.OldMessage = (msg, threadID, cb) => cb(unknownErr());
  const { adapted, log } = await loginEngine(api);
  await assert.rejects(
    adapted.sendMessage({ body: "🎵 cap", attachment: musicStream() }, "999"),
    (err) => err.code === "ZK_ATTACH_UNVERIFIED"
  );
  assert.ok(log.lines.some((l) => /attach kind=audio route=mercury ok=no verify=fail/.test(l)), "failure logged as attachment failure");
});

test("engine: plural attachments key routes through attach verify", async () => {
  const { api } = makeEngineApi({ historySequence: [attachHistory("mid.1")] });
  const { adapted, log } = await loginEngine(api);
  const sent = await adapted.sendMessage({ body: "cap", attachments: [fsStream("/tmp/clip.mp4")] }, "999");
  assert.equal(sent.verified, true);
  assert.ok(log.lines.some((l) => /attach-detect kind=video shape=array/.test(l)));
});

// ---------- send.js: upload failures are attach failures ----------

function makeSender({ uploadMeta } = {}) {
  const logs = [];
  const http = {
    buildCommonForm: (extra) => ({ ...(extra || {}) }),
    postMultipart: async () => ({
      status: 200,
      json: () => ({ payload: { metadata: uploadMeta ? [uploadMeta] : [] } })
    }),
    postForm: async () => ({ status: 200, json: () => ({ payload: { message_id: "mid.mercury" } }) })
  };
  const mqtt = {
    isConnected: () => true,
    publishLsTask: async () => ({ threadID: "999", messageID: "mid.ls1" }),
    publishLsSignal: async () => {},
    publish: (topic, payload, opts, cb) => cb && cb(null),
    waitForAck: async (offlineId) => ({ messageID: "mid.mqtt", offlineThreadingId: offlineId })
  };
  const sender = createSender(
    { options: {}, fbDtsg: "dtsg", lsd: "lsd", getCurrentUserID: () => "100000000000001", userID: "100000000000001" },
    http, null, () => mqtt,
    { log: { info: (...a) => logs.push(a.join(" ")) } }
  );
  return { sender, logs };
}

test("send.js: upload failure logs an attach line before rethrowing", async () => {
  const { sender, logs } = makeSender({ uploadMeta: null });
  await assert.rejects(
    sender.sendMessage({ body: "cap", attachment: musicStream() }, "999"),
    /no attachment id/
  );
  assert.ok(
    logs.some((l) => /\[ZK Send\] attach kind=audio route=upload ok=no verify=fail/.test(l)),
    `upload attach log: ${logs.join(" | ")}`
  );
});

test("send.js: empty stream fails fast as ZK_ATTACH_EMPTY", async () => {
  const { sender } = makeSender({ uploadMeta: { fbid: "555001", audio_id: "555001" } });
  const empty = Readable.from([]);
  empty.filename = "zk-music-preview.m4a";
  empty.contentType = "audio/mp4";
  await assert.rejects(
    sender.sendMessage({ body: "cap", attachment: empty }, "999"),
    (err) => err.code === "ZK_ATTACH_EMPTY"
  );
});

// ---------- utils: attachment failures reach the caller ----------

test("utils: message.reply rethrows attachment send errors, still swallows text errors", async () => {
  const boom = new Error("send exploded");
  const api = { sendMessage: async () => { throw boom; } };
  const event = { threadID: "t1", messageID: "e1" };
  const message = utils.message(api, event);
  await assert.rejects(
    message.reply({ body: "cap", attachment: musicStream() }),
    (err) => err === boom
  );
  await assert.rejects(
    message.send({ body: "cap", attachments: [musicStream()] }),
    (err) => err === boom
  );
  const textResult = await message.reply("plain text");
  assert.equal(textResult, undefined, "legacy text swallow preserved");
});

// ---------- music command: ✅ only on verified delivery ----------

function mockAudioFetch() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  return () => { globalThis.fetch = originalFetch; };
}

const musicApi = () => ({
  searchMusic: async () => ({
    tracks: [{ id: "1", title: "Mood Off", artist: "K.Freshh", previewUrl: "https://audio.example/mood.m4a" }],
    source: "itunes"
  }),
  zkVerifySent: async () => true
});

test("music: swallowed send (undefined ack) ends in ❌, never ✅", async () => {
  const restore = mockAudioFetch();
  try {
    const reactions = [];
    const message = {
      // Simulates the pre-fix utils swallow: every send
      // "succeeds" with undefined.
      reply: async () => undefined,
      reaction: async (emoji) => { reactions.push(emoji); },
      SyntaxError: async () => ({ messageID: "syntax" })
    };
    const event = { threadID: "t1", messageID: "e1", senderID: "u1", body: "", timestamp: Date.now() };
    await musicCmd.onStart({ args: ["mood", "off"], message, event, api: musicApi() });
    // musicFailReact + the feedback wrapper both fire ❌
    // (idempotent on the same message live) — the pin is:
    // ends ❌, never ✅.
    assert.equal(reactions[0], "⏳");
    assert.equal(reactions[reactions.length - 1], "❌", `reactions: ${reactions.join(",")}`);
    assert.ok(!reactions.includes("✅"), "no ✅ on an undelivered send");
  } finally {
    restore();
  }
});

test("music: engine-verified send ends in ✅", async () => {
  const restore = mockAudioFetch();
  try {
    const reactions = [];
    const captured = [];
    const message = {
      reply: async (form) => {
        captured.push(form);
        return { messageID: "sent-1", threadID: "t1", verified: true, verifyVerdict: "ok", route: "mercury" };
      },
      reaction: async (emoji) => { reactions.push(emoji); },
      SyntaxError: async () => ({ messageID: "syntax" })
    };
    const event = { threadID: "t1", messageID: "e1", senderID: "u1", body: "", timestamp: Date.now() };
    await musicCmd.onStart({ args: ["mood", "off"], message, event, api: musicApi() });
    assert.deepEqual(reactions, ["⏳", "✅"]);
    assert.equal(captured.length, 1, "one streamed send, no route B");
    assert.ok(captured[0].attachment && typeof captured[0].attachment.pipe === "function", "music stream shape");
  } finally {
    restore();
  }
});

// ---------- version pin ----------

test("v2.9.93 version pin", () => {
  const pkg = require(path.join(FORK, "package.json"));
  assert.equal(pkg.version, "2.9.93");
});
