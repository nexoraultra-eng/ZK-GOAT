"use strict";

// v2.9.8 _music deep-fix tests: native Lightspeed music
// sticker task shapes, the native -> cover+preview fallback
// chain, Facebook search timeout, FB result extraction for
// Meta audio-asset shapes, nx adapter wiring, and the
// command-level playable-preview fallback + error box.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");
const zkEngine = require("../fb-chat-api/zkEngine");
const musicCmd = require("../scripts/cmds/music.js");

function fakeSession() {
  return {
    userID: "111",
    fbDtsg: "dtsg",
    lsd: "lsd",
    spinR: "1",
    getCurrentUserID: () => "111",
    jar: { headerFor: async () => "c_user=111" }
  };
}

function mockMessage(captured, reactions) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async (emoji) => {
      reactions.push(emoji);
    },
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

const FB_TRACK = {
  fbMusicId: "987654321",
  title: "Tumi Robe Nirobe",
  artist: "Rabindra Sangeet",
  album: "Album",
  durationMs: 214000,
  coverUrl: "https://img.example/c.jpg",
  previewUrl: "https://audio.example/p.m4a"
};

function drainStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

// ---------- native LS task shapes ----------

test("native LS sticker task: label 46, send_type 2, sticker_id, reply metadata", () => {
  const attempts = musicEngine.buildNativeMusicTasks(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(attempts.length, 2);
  const sticker = attempts[0];
  assert.equal(sticker.kind, "sticker");
  assert.equal(sticker.lsTaskOpts.taskType, "send_message_mqtt");
  const task = sticker.lsTaskOpts.tasks[0];
  assert.equal(task.label, "46");
  assert.equal(task.queue_name, "t1");
  assert.equal(task.failure_count, null);
  const payload = JSON.parse(task.payload);
  assert.equal(payload.thread_id, "t1");
  assert.equal(payload.send_type, 2);
  assert.equal(payload.sticker_id, "987654321");
  assert.equal(payload.attachment_fbids, undefined);
  assert.equal(payload.text, null);
  assert.equal(payload.sync_group, 1);
  assert.equal(typeof payload.otid, "string");
  assert.ok(payload.otid.length > 5);
  assert.deepEqual(payload.reply_metadata, {
    reply_source_id: "e1",
    reply_source_type: 1,
    reply_type: 0
  });
});

test("native LS media task: send_type 3 with attachment_fbids re-share", () => {
  const attempts = musicEngine.buildNativeMusicTasks(FB_TRACK, "t1", {});
  const media = attempts[1];
  assert.equal(media.kind, "media");
  const payload = JSON.parse(media.lsTaskOpts.tasks[0].payload);
  assert.equal(payload.send_type, 3);
  assert.deepEqual(payload.attachment_fbids, ["987654321"]);
  assert.equal(payload.sticker_id, undefined);
  assert.equal(payload.reply_metadata, undefined);
});

// ---------- native chain over lsTask ----------

test("LS sticker task success reports music-sticker-ls with ack messageID", async () => {
  const calls = [];
  const lsTask = async (opts) => {
    calls.push(opts);
    return { type: "send_message_mqtt", threadID: "t1", messageID: "mid.42" };
  };
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { lsTask });
  const result = await music.sendMusicSticker(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(result.messageID, "mid.42");
  assert.equal(calls.length, 1);
});

test("LS sticker hard-reject falls to media re-share task", async () => {
  const calls = [];
  const lsTask = async (opts) => {
    calls.push(opts);
    if (calls.length === 1) throw { error: "Lightspeed task rejected." };
    return { type: "send_message_mqtt", threadID: "t1", messageID: "mid.43" };
  };
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { lsTask });
  const result = await music.sendMusicSticker(FB_TRACK, "t1");
  assert.equal(result.via, "music-media-ls");
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].tasks[0].payload).send_type, 3);
});

test("LS ack timeout skips further native attempts and sends audio only", async () => {
  const lsTask = async () => {
    throw { error: "Lightspeed task ack timed out." };
  };
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: "fb2", threadID };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { lsTask });
  const result = await music.sendMusicSticker(FB_TRACK, "t1");
  assert.equal(result.via, "fallback");
  // v2.9.41: audio-only fallback — one preview send with
  // the one-line caption, no cover, no sender-sticker
  // retry after an LS timeout.
  assert.equal(sent.length, 1, "no sender-sticker retry after an LS timeout");
  assert.equal(sent[0].form.attachment, "https://audio.example/p.m4a");
  assert.equal(sent[0].form.body, "🎵 Tumi Robe Nirobe - Rabindra Sangeet");
});

test("LS hard failures fall to sender sticker, then to audio only", async () => {
  const lsTask = async () => {
    throw { error: "MQTT not connected." };
  };
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      if (form.sticker) throw new Error("sticker rejected");
      return { messageID: "fb3", threadID };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { lsTask });
  const result = await music.sendMusicSticker(FB_TRACK, "t1");
  assert.equal(result.via, "fallback");
  assert.equal(sent[0].form.sticker, "987654321");
  // v2.9.41: audio-only fallback — no cover send.
  assert.equal(sent.length, 2);
  assert.equal(sent[1].form.attachment, "https://audio.example/p.m4a");
  assert.equal(sent[1].form.body, "🎵 Tumi Robe Nirobe - Rabindra Sangeet");
});

test("fallback attachment failure degrades to caption-only, never silence", async () => {
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      if (form.attachment) throw new Error("upload failed");
      return { messageID: "fb4", threadID };
    }
  };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { fetchImpl });
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback-text");
  // v2.9.41: audio URL route, streamed alternate route,
  // URL retry — all rejected — then the caption floor.
  assert.equal(sent.length, 4);
  assert.equal(sent[3].form.body, "🎵 Song - Singer");
  assert.equal(sent[3].form.attachment, undefined);
});

test("native auth failure is authoritative (no fallback masking)", async () => {
  const lsTask = async () => {
    const err = new Error("session dead");
    err.zkErrorClass = "auth";
    throw err;
  };
  const sender = {
    sendMessage: async () => ({ messageID: "must-not-send" })
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, { lsTask });
  await assert.rejects(
    music.sendMusicSticker(FB_TRACK, "t1"),
    (err) => err.zkErrorClass === "auth"
  );
});

// ---------- Facebook search: extraction + timeout ----------

test("extractFbTracks understands Meta audio-asset shapes (edges/node)", () => {
  const parsed = {
    data: {
      music_search: {
        results: {
          edges: [
            {
              node: {
                audio_id: "555001",
                title: "Asset Song",
                display_artist: "Asset Artist",
                duration_in_ms: 180000,
                cover_artwork_thumbnail_uri: "https://img.example/asset.jpg",
                preview_url: "https://audio.example/asset.m4a"
              }
            }
          ]
        }
      }
    }
  };
  const tracks = musicEngine.extractFbTracks(parsed, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].fbMusicId, "555001");
  assert.equal(tracks[0].artist, "Asset Artist");
  assert.equal(tracks[0].durationMs, 180000);
  assert.equal(tracks[0].coverUrl, "https://img.example/asset.jpg");
  assert.equal(tracks[0].source, "facebook");
});

test("FB search timeout falls through to iTunes (search timeout)", async () => {
  const graphql = {
    postGraphql: () => new Promise(() => {}), // never settles
  };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      results: [{
        trackId: 9,
        trackName: "Fallback Song",
        artistName: "Fallback Artist",
        artworkUrl100: "https://img.example/100x100bb.jpg",
        previewUrl: "https://audio.example/f.m4a"
      }]
    })
  });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {
    fetchImpl,
    fbSearchTimeoutMs: 50
  });
  const started = Date.now();
  const result = await music.searchMusic("fallback", { limit: 3 });
  assert.ok(Date.now() - started < 5000, "search returned after the FB cap");
  assert.equal(result.source, "itunes");
  assert.equal(result.tracks[0].title, "Fallback Song");
});

test("normalizeTrack maps songId/startTime and preview aliases", () => {
  const track = musicEngine.normalizeTrack({
    songId: "777",
    title: "T",
    display_artist: "A",
    web_30s_preview_download_url: "https://audio.example/30s.m4a",
    startTime: 12
  }, "facebook");
  assert.equal(track.fbMusicId, "777");
  assert.equal(track.songId, "777");
  assert.equal(track.previewUrl, "https://audio.example/30s.m4a");
  assert.equal(track.startTime, 12);
});

// ---------- nx adapter wiring ----------

function fakeRawApi(captured) {
  return {
    getCurrentUserID: () => "111",
    getAppState: () => [{ key: "c_user", value: "111" }],
    sendMessage: async (form) => {
      captured.push(form);
      return { messageID: "raw1", threadID: "t1" };
    },
    OldMessage: async (form) => {
      captured.push(form);
      return { messageID: "raw2", threadID: "t1" };
    }
  };
}

function fakeFetchOk(bodyText, contentType) {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? contentType : null) },
    arrayBuffer: async () => Buffer.from(bodyText)
  });
}

test("FCA ZK adapter: FB music search via httpPost shim yields facebook tracks", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  api.httpPost = async (url, form) => {
    assert.match(url, /api\/graphql/);
    assert.equal(form.fb_api_req_friendly_name, "ZKMusicSearchQuery");
    return "for (;;);" + JSON.stringify({
      data: {
        music_search: {
          results: [{
            audio_id: "555001",
            title: "Asset Song",
            display_artist: "Asset Artist",
            duration_in_ms: 180000,
            cover_artwork_thumbnail_uri: "https://img.example/asset.jpg"
          }]
        }
      }
    });
  };
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("x", "image/jpeg"), musicSearchDocId: "12345" }, "zk"); // v3.0.0 doc-gated FB probe
  const result = await api.searchMusic("asset", { limit: 3 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].fbMusicId, "555001");
});

test("FCA ZK adapter: sendMusicSticker uses lsTask native sticker task", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  const lsCalls = [];
  api.lsTask = async (opts) => {
    lsCalls.push(opts);
    return { type: "send_message_mqtt", threadID: "t1", messageID: "mid.99" };
  };
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("x", "image/jpeg") }, "zk");
  const result = await api.sendMusicSticker(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(result.messageID, "mid.99");
  assert.equal(lsCalls.length, 1);
  assert.equal(captured.length, 0, "no fallback send after native success");
});

test("FCA ZK adapter: lsTask failure falls back to one audio URL with one-line caption", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  api.lsTask = async () => {
    throw { error: "Lightspeed task ack timed out." };
  };
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("media-bytes", "audio/mp4") }, "zk");
  const result = await api.sendMusicSticker(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(result.via, "fallback");
  // v2.9.41: audio-only fallback — a single preview, no
  // cover send. v2.9.87: the preview URL passes through to
  // FCA ZK's sender (no adapter temp stream).
  assert.equal(captured.length, 1);
  assert.equal(captured[0].attachment, FB_TRACK.previewUrl);
  assert.equal(String(captured[0].body), "🎵 Tumi Robe Nirobe - Rabindra Sangeet");
});

// ---------- command level ----------

test("music command: iTunes track streams ONLY the preview audio (no cover fetch, no sticker call)", async () => {
  const originalFetch = globalThis.fetch;
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "audio/mp4" : null) },
      arrayBuffer: async () => Buffer.from("preview-audio")
    };
  };
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    let stickerCalls = 0;
    const api = {
      searchMusic: async () => ({
        tracks: [{
          id: "1",
          title: "Mehbooba",
          artist: "Singer",
          durationMs: 200000,
          coverUrl: "https://img.example/cover.jpg",
          previewUrl: "https://audio.example/preview.m4a"
        }],
        source: "itunes"
      }),
      sendMusicSticker: async () => { stickerCalls += 1; return { messageID: "x" }; }
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    // v2.9.41: no native ids -> straight to streamed
    // audio; the cover is never fetched or sent.
    assert.equal(stickerCalls, 0, "native sticker not attempted without native ids");
    assert.equal(captured.length, 1);
    const att = captured[0].attachment;
    assert.ok(att && typeof att.pipe === "function", "audio sent as a stream");
    assert.equal((await drainStream(att)).toString(), "preview-audio");
    assert.equal(String(captured[0].body), "🎵 Mehbooba - Singer");
    assert.ok(!fetchedUrls.some((u) => u.includes("cover.jpg")), "cover URL never fetched");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("music command: total failure ends in a ❌ reaction only", async () => {
  // v2.9.78 spec change: no error text.
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: async () => {
      const err = new Error("boom");
      err.zkErrorClass = "network";
      throw err;
    },
    sendMusicSticker: async () => ({ messageID: "x" })
  };
  await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
  assert.equal(captured.length, 0, "no error text");
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("trackCaption is the one-line audio caption", () => {
  const caption = musicCmd._test.trackCaption(FB_TRACK);
  assert.equal(caption, "🎵 Tumi Robe Nirobe - Rabindra Sangeet");
});
