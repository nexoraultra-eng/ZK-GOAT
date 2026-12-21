"use strict";

// v2.9.46 music speed round 2 (ZK Zihad: "aro speed
// Koro 1sec,2sec"): send-first-verify-later (ack
// returns immediately, fetch-back verify runs async
// and resends only on confirmed-invisible), iTunes
// 1.2s cap over a keep-alive undici Agent with boot
// DNS/TLS warm-up, native grace 250ms, 30min search
// cache, timing logs with streamMs/uploadMs, and the
// ⏳ reaction never blocks the search.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");
const musicCmd = require("../scripts/cmds/music.js");

function fakeSession() {
  return { userID: "61597621354473" };
}

const itunesPayload = {
  results: [{
    trackId: 42,
    trackName: "Saiyaara",
    artistName: "Tanishk Bagchi",
    previewUrl: "https://audio.example/saiyaara.m4a",
    trackTimeMillis: 371000
  }]
};

function mockMessage(captured, reactions, opts = {}) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: opts.hangingReaction
      ? () => new Promise(() => {})
      : async (emoji) => { reactions.push(emoji); },
    SyntaxError: async () => ({ messageID: "syntax" })
  };
}

const baseEvent = () => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  timestamp: Date.now()
});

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

async function waitFor(fn, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return fn();
}

// ---------- engine: speed constants ----------

test("speed constants: grace 250ms, iTunes cap 1.2s, cache 30min, budget 1.6s", () => {
  assert.equal(musicEngine.SEARCH_GRACE_MS, 4500); // v3.0.7
  assert.equal(musicEngine.ITUNES_TIMEOUT_MS, 1200);
  assert.equal(musicEngine.SEARCH_CACHE_TTL_MS, 30 * 60 * 1000);
  assert.equal(musicEngine.SEARCH_BUDGET_MS, 6500); // v3.0.7
  assert.equal(typeof musicEngine.warmMusicConnections, "function", "boot warm-up exported");
});

test("search: iTunes wins at the grace when the native probe is slow", async () => {
  const graphql = {
    postGraphql: () => new Promise((resolve) => setTimeout(() => resolve({ data: {} }), 5000))
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" });
  const started = Date.now();
  const result = await music.searchMusic("saiyara", { limit: 3 });
  const elapsed = Date.now() - started;
  assert.equal(result.source, "itunes");
  // v3.0.7: grace is 4.5s so the FB picker routes
  // (4s budget, 1800ms/route) can land; iTunes still
  // wins at grace, not at the 6.5s race budget.
  assert.ok(elapsed >= 4000 && elapsed < 6200, `grace 4.5s returned in ${elapsed}ms, not the probe budget`);
});

// ---------- engine: send-first-verify-later ----------

test("engine: send returns on ack before a slow verify settles", async () => {
  const sender = {
    sendMessage: async (form, threadID) => ({ messageID: "fb-1", threadID })
  };
  let verifySettled = false;
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    verifySent: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      verifySettled = true;
      return true;
    },
    log: () => {}
  });
  const started = Date.now();
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `ack returned in ${elapsed}ms without waiting for verify`);
  assert.equal(verifySettled, false, "verify still running in the background");
  assert.equal(result.verified, null);
  assert.equal(typeof result.uploadMs, "number", "uploadMs measured");
  assert.equal(await result.pendingVerify, true);
  assert.equal(verifySettled, true);
});

test("engine: async invisible verdict resends via alternate route after the ack", async () => {
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: `fb-${sent.length}`, threadID };
    }
  };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    verifySent: async (threadID, messageID) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return messageID === "fb-2";
    },
    fetchImpl,
    log: () => {}
  });
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(sent.length, 1, "only route A sent before verify");
  let settled = result;
  while (settled && settled.pendingVerify) {
    const next = await settled.pendingVerify;
    if (!next || typeof next !== "object") break;
    settled = next;
  }
  assert.equal(sent.length, 2, "async resend ran route B");
  assert.ok(sent[1].form.attachment && typeof sent[1].form.attachment.pipe === "function", "route B sends a stream");
});

// ---------- command: async verify + timing + reaction ----------

test("command: verify verdict awaited; invisible resends inline before success", async () => {
  const restore = mockAudioFetch();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    let verifyCalls = 0;
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" }],
        source: "itunes"
      }),
      zkVerifySent: async () => {
        verifyCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 120));
        return verifyCalls > 1;
      }
    };
    const started = Date.now();
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    const elapsed = Date.now() - started;
    // v2.9.93 spec change: the command no longer returns
    // on the upload ack — it awaits the 120ms verify,
    // resends via the alternate route inline, and only
    // then finishes (✅ after the resend verifies).
    assert.equal(captured.length, 2, "stream audio, then inline alternate-route resend");
    assert.ok(elapsed >= 120, `command awaited verify (${elapsed}ms)`);
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

test("command: timing log carries streamMs and uploadMs", async () => {
  const restore = mockAudioFetch();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => { logs.push(args.join(" ")); };
  try {
    const captured = [];
    const message = mockMessage(captured, []);
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" }],
        source: "itunes"
      })
    };
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
  } finally {
    console.log = originalLog;
    restore();
  }
  const timing = logs.find((l) => l.includes("[ZK Music] timing"));
  assert.ok(timing, "timing line logged");
  assert.match(timing, /searchMs=\d+/);
  assert.match(timing, /streamMs=\d+/);
  assert.match(timing, /uploadMs=\d+/);
  assert.match(timing, /totalMs=\d+/);
});

test("command: a hanging ⏳ reaction never blocks the search or send", async () => {
  const restore = mockAudioFetch();
  try {
    const captured = [];
    const message = mockMessage(captured, [], { hangingReaction: true });
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" }],
        source: "itunes"
      })
    };
    const started = Date.now();
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    const elapsed = Date.now() - started;
    assert.equal(captured.length, 1, "audio sent despite the hanging reaction");
    assert.ok(elapsed < 1000, `command finished in ${elapsed}ms`);
  } finally {
    restore();
  }
});
