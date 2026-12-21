"use strict";

// v3.1.1 music speed round (ZK Zihad 2026-12-21
// 18:32 +06: "bad dey native gula lage nah ekhon
// music speed barao taratari 1s,2s audio dey"):
// _music is audio-only and fast — iTunes-direct
// search, trackId preview byte cache (winner=cache),
// pooled keep-alive Facebook transport, upload warm
// overlapping the preview fetch. The native sticker
// routes (FB picker / IG / EAAD / XMA) are gone.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const musicEngine = require("../fb-chat-api/fca-zk/music");
const musicCmd = require("../scripts/cmds/music.js");
const httpCore = require("../fb-chat-api/fca-zk/http");

function tmpCacheDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zk-music-v311-"));
}

function previewFetch(counter) {
  return async () => {
    if (counter) counter.calls += 1;
    return {
      ok: true,
      status: 200,
      headers: { get: () => "audio/mp4" },
      arrayBuffer: async () => Buffer.from("preview-bytes-42")
    };
  };
}

const TRACK = {
  trackId: "42",
  title: "Saiyaara",
  artist: "Tanishk Bagchi",
  previewUrl: "https://audio.example/saiyaara.m4a"
};

test("preview cache: first fetch stores, second resolves winner=cache with no network", async () => {
  const logs = [];
  const counter = { calls: 0 };
  const music = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(counter),
    previewCacheDir: tmpCacheDir(),
    log: (line) => logs.push(line)
  });
  const first = await music.getMusicPreview(TRACK);
  assert.equal(first.fromCache, false);
  assert.equal(first.buffer.toString(), "preview-bytes-42");
  const second = await music.getMusicPreview(TRACK);
  assert.equal(second.fromCache, true);
  assert.equal(second.fetchMs, 0);
  assert.equal(second.buffer.toString(), "preview-bytes-42");
  assert.equal(counter.calls, 1, "cache served the repeat preview");
  assert.ok(logs.some((l) => l.includes("preview winner=cache trackId=42")), "cache hit logged");
});

test("preview cache: concurrent same-track fetches dedupe", async () => {
  const counter = { calls: 0 };
  const fetchImpl = async () => {
    counter.calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return {
      ok: true,
      status: 200,
      headers: { get: () => "audio/mp4" },
      arrayBuffer: async () => Buffer.from("preview-bytes-42")
    };
  };
  const music = musicEngine.createMusic({}, null, null, null, {
    fetchImpl,
    previewCacheDir: tmpCacheDir()
  });
  const [a, b] = await Promise.all([music.getMusicPreview(TRACK), music.getMusicPreview(TRACK)]);
  assert.equal(a.buffer.toString(), "preview-bytes-42");
  assert.equal(b.buffer.toString(), "preview-bytes-42");
  assert.equal(counter.calls, 1, "one network fetch for two callers");
});

test("preview cache: LRU eviction caps files; expired entries refetch", async () => {
  const dir = tmpCacheDir();
  const counter = { calls: 0 };
  const music = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(counter),
    previewCacheDir: dir,
    previewCacheMaxFiles: 2
  });
  await music.getMusicPreview({ ...TRACK, trackId: "1" });
  await music.getMusicPreview({ ...TRACK, trackId: "2" });
  await music.getMusicPreview({ ...TRACK, trackId: "3" });
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".m4a"));
  assert.equal(files.length, 2, "oldest preview evicted at the cap");
  assert.ok(!files.includes("1.m4a"), "LRU victim is the oldest track");

  // Age track 3 past the 7d TTL: a fresh engine
  // instance's disk scan drops it and refetches.
  const stale = path.join(dir, "3.m4a");
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  const before = counter.calls;
  const restarted = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(counter),
    previewCacheDir: dir,
    previewCacheMaxFiles: 2
  });
  const refetched = await restarted.getMusicPreview({ ...TRACK, trackId: "3" });
  assert.equal(refetched.fromCache, false, "expired entry is not served");
  assert.equal(counter.calls, before + 1, "expired entry refetched once");
});

test("preview cache: disk scan reuses files from earlier in the instance life", async () => {
  const dir = tmpCacheDir();
  const counter = { calls: 0 };
  const first = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(counter),
    previewCacheDir: dir
  });
  await first.getMusicPreview(TRACK);
  // A fresh engine instance (restart) finds the file.
  const second = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(counter),
    previewCacheDir: dir
  });
  const hit = await second.getMusicPreview(TRACK);
  assert.equal(hit.fromCache, true, "disk scan found the stored preview");
  assert.equal(counter.calls, 1, "no refetch after restart");
});

test("preview fetch warms the upload host in parallel", async () => {
  let warmCalls = 0;
  const music = musicEngine.createMusic({}, null, null, null, {
    fetchImpl: previewFetch(null),
    previewCacheDir: tmpCacheDir(),
    warmUploadHost: () => { warmCalls += 1; }
  });
  await music.getMusicPreview(TRACK);
  assert.ok(warmCalls >= 1, "upload warm fired alongside the preview fetch");
});

test("preview cache key: trackId wins, URL hash fallback", () => {
  assert.equal(musicEngine.previewCacheKeyOf({ trackId: "42" }), "42");
  assert.equal(musicEngine.previewCacheKeyOf({ id: "7" }), "7");
  const hashed = musicEngine.previewCacheKeyOf({ previewUrl: "https://audio.example/x.m4a" });
  assert.match(hashed, /^u[0-9a-f]{16}$/);
  assert.equal(musicEngine.previewCacheKeyOf({}), "");
});

// ---------- command: cache path + timing ----------

function mockMessage(captured, reactions) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async (emoji) => { reactions.push(emoji); },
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

test("command: cached preview sends buffer attachment; timing carries winner=cache", async () => {
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => { logs.push(args.join(" ")); };
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({ tracks: [{ ...TRACK, id: "42" }], source: "itunes" }),
      getMusicPreview: async () => ({
        buffer: Buffer.from("preview-bytes-42"),
        filename: "zk-music-preview.m4a",
        contentType: "audio/mp4",
        fromCache: true,
        fetchMs: 0
      }),
      zkVerifySent: async () => true
    };
    await musicCmd.onStart({ args: ["saiyara"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].attachment.buffer.toString(), "preview-bytes-42");
    assert.equal(captured[0].attachment.filename, "zk-music-preview.m4a");
    assert.equal(String(captured[0].body), "🎵 Saiyaara - Tanishk Bagchi");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    console.log = originalLog;
  }
  const timing = logs.find((l) => l.includes("[ZK Music] timing"));
  assert.ok(timing, "timing line logged");
  assert.match(timing, /winner=cache/);
  assert.match(timing, /totalMs=\d+/);
});

test("command: cold preview (fromCache=false) has no winner=cache marker", async () => {
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => { logs.push(args.join(" ")); };
  try {
    const captured = [];
    const message = mockMessage(captured, []);
    const api = {
      searchMusic: async () => ({ tracks: [{ ...TRACK, id: "42" }], source: "itunes" }),
      getMusicPreview: async () => ({
        buffer: Buffer.from("preview-bytes-42"),
        filename: "zk-music-preview.m4a",
        contentType: "audio/mp4",
        fromCache: false,
        fetchMs: 120
      }),
      zkVerifySent: async () => true
    };
    await musicCmd.onStart({ args: ["saiyara"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1);
  } finally {
    console.log = originalLog;
  }
  const timing = logs.find((l) => l.includes("[ZK Music] timing"));
  assert.ok(timing && !timing.includes("winner=cache"), "cold timing has no cache marker");
});

test("command: preview fetch failure walks to the temp-file route", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({ tracks: [{ ...TRACK, id: "42" }], source: "itunes" }),
      getMusicPreview: async () => {
        const err = new Error("preview host down");
        err.zkErrorClass = "network";
        throw err;
      },
      zkVerifySent: async () => true
    };
    await musicCmd.onStart({ args: ["saiyara"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1, "alternate route delivered the audio");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------- transport: keep-alive pool ----------

test("http transport: shared keep-alive agents + warmHost surface", async () => {
  const httpsAgent = httpCore.keepAliveAgentFor("https:");
  const httpAgent = httpCore.keepAliveAgentFor("http:");
  assert.equal(httpsAgent.keepAlive, true);
  assert.equal(httpAgent.keepAlive, true);
  assert.equal(httpCore.keepAliveAgentFor("https:"), httpsAgent, "one pool per protocol");
  assert.equal(await httpCore.warmHttpHost("not a url"), false, "bad URL warms nothing, never throws");
  const client = httpCore.createHttpClient(null, { fetchImpl: async () => ({}) });
  assert.equal(typeof client.warmHost, "function");
});
