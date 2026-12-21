"use strict";

// v2.9.46 music speed round 2 (ZK Zihad: "aro speed
// Koro 1sec,2sec"): iTunes over a keep-alive undici
// Agent with boot DNS/TLS warm-up, 30min search cache,
// timing logs with streamMs/uploadMs, and the ⏳
// reaction never blocks the search. v3.1.1: iTunes-
// direct search (1.5s cap + one retry, no native
// grace/race); the command awaits the verify verdict
// (v2.9.93) and resends inline on confirmed-invisible.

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

test("speed constants: iTunes cap 1.5s, cache 30min, preview cache caps", () => {
  assert.equal(musicEngine.ITUNES_TIMEOUT_MS, 1500);
  assert.equal(musicEngine.SEARCH_CACHE_TTL_MS, 30 * 60 * 1000);
  assert.equal(musicEngine.PREVIEW_CACHE_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(musicEngine.PREVIEW_CACHE_MAX_FILES, 60);
  assert.equal(musicEngine.PREVIEW_CACHE_MAX_BYTES, 64 * 1024 * 1024);
  assert.equal(typeof musicEngine.warmMusicConnections, "function", "boot warm-up exported");
  assert.equal(musicEngine.SEARCH_GRACE_MS, undefined, "native grace removed with the sticker chase");
});

// ---------- command: verify + timing + reaction ----------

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
