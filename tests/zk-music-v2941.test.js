"use strict";

// v2.9.41 music speed round: _music sends ONLY the 30s
// preview audio (no cover picture) with a one-line
// caption. v3.1.1: search is iTunes direct (1.5s cap +
// one fast retry, 30min per-query cache, in-flight
// dedupe) — the native-source race is gone with the
// sticker chase. One 800ms fetch-back verify with an
// alternate-route resend; [ZK Music] timing lines
// (searchMs/sendMs/totalMs).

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
    artworkUrl100: "https://img.example/100x100bb.jpg",
    previewUrl: "https://audio.example/saiyaara.m4a",
    trackTimeMillis: 371000
  }]
};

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

function drainStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

function mockAudioFetch(calls) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (calls) calls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: { get: () => "audio/mp4" },
      arrayBuffer: async () => Buffer.from("preview-audio")
    };
  };
  return () => { globalThis.fetch = originalFetch; };
}

// ---------- engine: iTunes-direct search ----------

test("search: iTunes direct returns mapped tracks fast", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, null, null, { fetchImpl });
  const started = Date.now();
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(result.source, "itunes");
  assert.equal(result.tracks[0].title, "Saiyaara");
  assert.equal(result.tracks[0].trackId, "42");
  assert.equal(result.tracks[0].previewUrl, "https://audio.example/saiyaara.m4a");
  assert.ok(Date.now() - started < 1000, "no native race to wait out");
});

test("search: one fast retry after a timeout, then success", async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    if (calls === 1) {
      // Hang until the engine aborts (1.5s cap).
      return new Promise((resolve, reject) => {
        const signal = init && init.signal;
        if (signal) signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    }
    return { ok: true, status: 200, json: async () => itunesPayload };
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, null, { fetchImpl, itunesTimeoutMs: 120 });
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(result.tracks[0].title, "Saiyaara");
  assert.equal(calls, 2, "exactly one retry");
});

test("search: iTunes 429 surfaces as rate-limited (no retry storm)", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 429, json: async () => ({}) };
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, null, { fetchImpl });
  await assert.rejects(
    music.searchMusic("saiyara", { limit: 3 }),
    (err) => err.code === "RATE_LIMITED" || err.zkErrorClass === "rate-limit"
  );
  assert.equal(calls, 1, "rate limit does not retry");
});

test("search: second identical query is a cache hit (no network)", async () => {
  const logs = [];
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, json: async () => itunesPayload };
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, null, {
    fetchImpl,
    log: (line) => logs.push(line)
  });
  const first = await music.searchMusic("saiyara", { limit: 3 });
  const second = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(first.source, "itunes");
  assert.equal(second.source, "itunes");
  assert.equal(second.tracks[0].title, "Saiyaara");
  assert.equal(fetchCalls, 1, "cache served the second search");
  assert.ok(logs.some((l) => l.includes("search cache hit")), "cache hit logged");
  assert.ok(logs.some((l) => /search done .* searchMs=\d+/.test(l)), "searchMs timing logged");
});

test("search: concurrent identical queries dedupe onto one search", async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 60));
    return { ok: true, status: 200, json: async () => itunesPayload };
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, null, { fetchImpl });
  const [a, b] = await Promise.all([
    music.searchMusic("saiyara", { limit: 3 }),
    music.searchMusic("saiyara", { limit: 3 })
  ]);
  assert.equal(a.tracks[0].title, "Saiyaara");
  assert.equal(b.tracks[0].title, "Saiyaara");
  assert.equal(fetchCalls, 1, "in-flight dedupe ran one iTunes request");
});

test("engine: one-line caption + audio-only fallback form helpers", () => {
  assert.equal(musicEngine.buildMusicAudioCaption({ title: "Saiyaara", artist: "Tanishk Bagchi" }), "🎵 Saiyaara - Tanishk Bagchi");
  const form = musicEngine.buildMusicFallbackMessage({
    title: "Saiyaara", artist: "Tanishk Bagchi",
    coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a"
  });
  assert.equal(form.attachment, "https://audio.example/p.m4a", "fallback form carries audio only");
  assert.equal(musicEngine.formatDuration(371000), "6:11");
  assert.equal(musicEngine.formatDuration(0), "");
});

// ---------- command: fast audio path ----------

test("command: invisible stream resends via temp-file route, then visible", async () => {
  const restore = mockAudioFetch();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", previewUrl: "https://audio.example/preview.m4a" }],
        source: "itunes"
      }),
      // Streamed send (sent-1) invisible; file send visible.
      zkVerifySent: async (threadID, messageID) => messageID === "sent-2"
    };
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    assert.equal(captured.length, 2, "stream route + temp-file alternate route");
    assert.equal((await drainStream(captured[0].attachment)).toString(), "preview-audio");
    assert.equal((await drainStream(captured[1].attachment)).toString(), "preview-audio");
    assert.equal(String(captured[1].body), "🎵 Song - Singer");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

test("command: timing log carries searchMs/sendMs/totalMs", async () => {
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
  assert.match(timing, /sendMs=\d+/);
  assert.match(timing, /totalMs=\d+/);
  assert.match(timing, /via=audio-stream/);
});

test("command: list mode sends text only (no attachment)", async () => {
  const captured = [];
  const message = mockMessage(captured, []);
  const api = {
    searchMusic: async () => ({
      tracks: [
        { id: "1", title: "One", artist: "A", coverUrl: "https://img/1.jpg", previewUrl: "https://audio.example/1.m4a" },
        { id: "2", title: "Two", artist: "B", coverUrl: "https://img/2.jpg", previewUrl: "https://audio.example/2.m4a" }
      ],
      source: "itunes"
    })
  };
  global.GoatBot = global.GoatBot || {};
  global.GoatBot.onReply = new Map();
  await musicCmd.onStart({ args: ["-c", "2", "song"], message, event: baseEvent(), api });
  assert.equal(captured.length, 1);
  assert.equal(typeof captured[0], "string", "list is a plain text message");
  assert.match(captured[0], /1\. One - A/);
  assert.match(captured[0], /2\. Two - B/);
});
