"use strict";

// v2.9.41 music speed round: _music sends ONLY the 30s
// preview audio (no cover picture) with a one-line
// caption, fast (~3s target). Native sticker attempted
// only with FB/IG/catalog native ids. Search races
// native sources against iTunes concurrently (2.6s
// budget, 600ms native grace) with a 10-minute
// per-query cache; audio streams into the upload; one
// 800ms fetch-back verify with an alternate-route
// resend; [ZK Music] timing lines (searchMs/sendMs/
// totalMs). ZK Zihad: "picture bad deo shudu audio
// 30sec ... speed diye Hobe 3 sec".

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

const fbCatalogPayload = {
  data: {
    music_search: {
      results: [{
        id: "9001",
        audio_asset_id: "88001",
        media_content_fbid: "99001",
        title: "Saiyaara",
        display_artist: "Tanishk Bagchi",
        duration_in_ms: 371000,
        cover_artwork_thumbnail_uri: "https://img.example/fb-cover.jpg",
        web_30s_preview_download_url: "https://audio.example/fb-30s.m4a",
        is_eligible_for_vinyl_sticker: true
      }]
    }
  }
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

// ---------- engine: concurrent search ----------

test("search: iTunes wins after the grace window when FB probe is slow and empty", async () => {
  const graphql = {
    postGraphql: () => new Promise((resolve) => setTimeout(() => resolve({ data: {} }), 300))
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" });
  const started = Date.now();
  const result = await music.searchMusic("saiyara", { limit: 3 });
  const elapsed = Date.now() - started;
  assert.equal(result.source, "itunes");
  // v3.0.6: grace is 4.5s and picker routes run
  // sequentially (1800ms cap each); the race still
  // returns when the native side settles empty,
  // inside the 6.5s budget.
  assert.ok(elapsed < 6200, `race returned in ${elapsed}ms (inside the 6.5s budget)`);
});

test("search: native hit inside the grace window beats iTunes", async () => {
  const graphql = {
    postGraphql: () => new Promise((resolve) => setTimeout(() => resolve(fbCatalogPayload), 150))
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" });
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].mediaContentFbid, "99001");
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

// ---------- engine: audio-only send ----------

test("engine: fallback sends ONE audio attachment with the one-line caption, never the cover", async () => {
  const logs = [];
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: `fb-${sent.length}`, threadID };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    verifySent: async () => true,
    log: (line) => logs.push(line)
  });
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback");
  assert.equal(result.verified, null, "ack first (v2.9.46)");
  assert.equal(await result.pendingVerify, true);
  assert.equal(sent.length, 1, "single audio send");
  assert.equal(sent[0].form.attachment, "https://audio.example/p.m4a");
  assert.equal(sent[0].form.body, "🎵 Song - Singer");
  assert.ok(!sent.some((s) => String(s.form.attachment).includes("c.jpg")), "cover never sent");
  assert.ok(logs.some((l) => /send done via=fallback uploadMs=\d+ sendMs=\d+/.test(l)), "sendMs timing logged");
});

test("engine: invisible audio resends once via the streamed alternate route", async () => {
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
    verifySent: async (threadID, messageID) => messageID === "fb-2",
    fetchImpl,
    log: () => {}
  });
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback");
  assert.equal(result.verified, null, "ack first (v2.9.46)");
  let settled = await result.pendingVerify;
  while (settled && settled.pendingVerify) settled = await settled.pendingVerify;
  assert.equal(sent.length, 2, "route A + one alternate resend");
  assert.equal(sent[0].form.attachment, "https://audio.example/p.m4a");
  const alt = sent[1].form.attachment;
  assert.ok(alt && typeof alt.pipe === "function", "alternate route sends a stream");
  assert.equal(alt.filename, "zk-music-preview.m4a");
  assert.equal(alt.contentType, "audio/mp4");
  assert.equal((await drainStream(alt)).toString(), "preview-audio");
});

test("engine: verify is a single 800ms attempt (slow history = unavailable, ack trusted)", async () => {
  const sender = {
    sendMessage: async (form, threadID) => ({ messageID: "fb-1", threadID })
  };
  let verifyCalls = 0;
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    verifySent: async () => {
      verifyCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 1200));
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
  assert.equal(verifyCalls, 1, "exactly one verify attempt");
  assert.ok(elapsed < 1100, `send returned in ${elapsed}ms without waiting out the slow history`);
  assert.equal(result.via, "fallback");
  assert.equal(result.verified, null, "ack returns before verify (v2.9.46)");
  assert.equal(await result.pendingVerify, null, "slow history settles unavailable, ack trusted");
});

test("engine: hasNativeMusicIds + one-line caption helpers", () => {
  assert.equal(musicEngine.hasNativeMusicIds({ fbMusicId: "1", title: "T", artist: "A" }), true);
  assert.equal(musicEngine.hasNativeMusicIds({ audioAssetId: "2", title: "T", artist: "A" }), true);
  assert.equal(musicEngine.hasNativeMusicIds({ attachmentFbid: "3", title: "T", artist: "A" }), true);
  assert.equal(musicEngine.hasNativeMusicIds({ title: "T", artist: "A", previewUrl: "https://audio.example/p.m4a" }), false);
  assert.equal(musicEngine.buildMusicAudioCaption({ title: "Saiyaara", artist: "Tanishk Bagchi" }), "🎵 Saiyaara - Tanishk Bagchi");
  const form = musicEngine.buildMusicFallbackMessage({
    title: "Saiyaara", artist: "Tanishk Bagchi",
    coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a"
  });
  assert.equal(form.attachment, "https://audio.example/p.m4a", "fallback form carries audio only");
});

// ---------- command: fast audio path ----------

test("command: native-id track uses the engine sticker fast path (no audio fetch)", async () => {
  const fetchCalls = [];
  const restore = mockAudioFetch(fetchCalls);
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const stickerCalls = [];
    const api = {
      searchMusic: async () => ({
        tracks: [{
          id: "9", fbMusicId: "987654321", mediaContentFbid: "987654321",
          title: "Song", artist: "Singer", previewUrl: "https://audio.example/p.m4a"
        }],
        source: "facebook"
      }),
      sendMusicSticker: async (track, threadID) => {
        stickerCalls.push({ track, threadID });
        return { messageID: "mid.5", via: "music-sticker-ls", verified: true };
      }
    };
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    assert.equal(stickerCalls.length, 1, "native ids -> engine sticker attempted");
    assert.equal(captured.length, 0, "no command audio send after verified native");
    assert.equal(fetchCalls.length, 0, "preview never fetched on the native path");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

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
    // v2.9.46: alternate-route resend is async.
    for (let i = 0; i < 100 && captured.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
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
