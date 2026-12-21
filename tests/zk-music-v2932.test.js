"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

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

// ---------- strategy construction ----------

test("buildFbSearchStrategies: doc only by default; text strategies behind discovery opt-in (v3.0.0)", () => {
  const strategies = musicEngine.buildFbSearchStrategies("saiyara", 5, { musicSearchDocId: "12345", musicFbTextQuery: true });
  assert.equal(strategies[0].name, "doc");
  assert.equal(strategies[0].docId, "12345");
  assert.equal(strategies[0].variables.query, "saiyara");
  assert.equal(strategies[0].variables.search_query, "saiyara");
  // v3.0.1: doc candidate contributes doc + doc-params before the text probe.
  assert.deepEqual(strategies.slice(1).map((s) => s.name), ["doc-params", "music_search", "viewer-music", "audio-search", "search-music", "viewer-audio", "typeahead-music"]);
  for (const s of strategies.slice(2)) {
    assert.match(s.query, /audio_asset_id/);
    assert.match(s.query, /media_content_fbid/);
    assert.match(s.query, /audio_track \{ title display_artist web_30s_preview_download_url \}/);
  }
});

test("buildFbSearchStrategies: env query override replaces text strategies", () => {
  const strategies = musicEngine.buildFbSearchStrategies("saiyara", 5, {
    musicSearchDocId: "12345",
    musicSearchQuery: "query Captured($query: String) { real_field }"
  });
  // v3.0.1: each doc candidate also gets a $params-shape strategy.
  assert.deepEqual(strategies.map((s) => s.name), ["doc", "doc-params", "env-query"]);
  assert.match(strategies[2].query, /real_field/);
});

test("buildFbSearchStrategies: no doc configured -> no strategies by default; text only with opt-in (v3.0.0)", () => {
  assert.deepEqual(musicEngine.buildFbSearchStrategies("saiyara", 3, {}), []);
  const strategies = musicEngine.buildFbSearchStrategies("saiyara", 3, { musicFbTextQuery: true });
  assert.deepEqual(strategies.map((s) => s.name), ["music_search", "viewer-music", "audio-search", "search-music", "viewer-audio", "typeahead-music"]);
  assert.equal(strategies[0].variables.count, 3);
});

// ---------- FB catalog search ----------

test("searchMusic returns FB catalog tracks with split ids on first strategy hit", async () => {
  const calls = [];
  const graphql = {
    postGraphql: async (opts) => {
      calls.push(opts);
      return fbCatalogPayload;
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { musicSearchDocId: "12345" });
  const result = await music.searchMusic("saiyara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(calls.length, 1, "first strategy hit stops the probe");
  assert.equal(calls[0].docId, "12345");
  const track = result.tracks[0];
  assert.equal(track.audioAssetId, "88001");
  assert.equal(track.mediaContentFbid, "99001");
  assert.equal(track.fbMusicId, "99001", "compat id prefers the media-content id");
  assert.equal(track.coverUrl, "https://img.example/fb-cover.jpg");
  assert.equal(track.previewUrl, "https://audio.example/fb-30s.m4a");
  assert.equal(track.vinylEligible, true);
});

test("searchMusic walks strategies until one returns tracks", async () => {
  const calls = [];
  const graphql = {
    postGraphql: async (opts) => {
      calls.push(opts.query || opts.docId);
      if (calls.length === 1) throw new Error("Cannot query field music_search");
      if (calls.length === 2) return { data: { viewer: { music_search: { edges: [] } } } };
      return {
        data: {
          audio_search: {
            edges: [{ node: {
              audio_asset_id: "88002",
              audio_track: {
                title: "Nested Song",
                display_artist: "Nested Artist",
                web_30s_preview_download_url: "https://audio.example/nested.m4a"
              },
              cover_artwork_uri: "https://img.example/nested.jpg",
              duration_in_ms: 200000
            } }]
          }
        }
      };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { musicFbTextQuery: true }); // v3.0.0 discovery walk
  const result = await music.searchMusic("nested", { limit: 5 });
  assert.equal(result.source, "facebook");
  // v3.0.10: 12 picker routes first (throw/empty/miss
  // on this payload), then the first text strategy
  // answers the audio_search payload.
  assert.equal(calls.length, 13);
  assert.equal(result.tracks[0].title, "Nested Song", "nested audio_track title extracted");
  assert.equal(result.tracks[0].artist, "Nested Artist");
  assert.equal(result.tracks[0].previewUrl, "https://audio.example/nested.m4a");
  assert.equal(result.tracks[0].audioAssetId, "88002");
});

test("searchMusic: FB rate limit stops strategies and falls to iTunes", async () => {
  let calls = 0;
  const graphql = {
    postGraphql: async () => {
      calls++;
      const err = new Error("rate limit exceeded");
      err.zkErrorClass = "rate-limit";
      throw err;
    }
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" }); // v3.0.0 doc-gated FB probe
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(calls, 1, "rate limit stops further FB strategies");
  assert.equal(result.source, "itunes");
  assert.equal(result.rateLimited, true);
});

test("searchMusic: session-dead FB verdict propagates (no iTunes mask)", async () => {
  const graphql = {
    postGraphql: async () => {
      const err = new Error("checkpoint required");
      err.zkErrorClass = "checkpoint";
      throw err;
    }
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" }); // v3.0.0 doc-gated FB probe
  await assert.rejects(music.searchMusic("saiyara"), /checkpoint required/);
});

test("searchMusic: all FB strategies empty -> iTunes fallback", async () => {
  let calls = 0;
  const graphql = {
    postGraphql: async () => {
      calls++;
      return { data: {} };
    }
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicFbTextQuery: true }); // v3.0.0 discovery walk
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(calls, 18); // v3.0.10: 12 FB picker routes (MW x5 + stories + reel x2 + lasso x2 + library x2) + 6 text strategies
  assert.equal(result.source, "itunes");
  assert.equal(result.tracks[0].fbMusicId, null);
});

// ---------- id split + LS wire ----------

test("normalizeTrack splits audio_asset_id and media_content_fbid", () => {
  const track = musicEngine.normalizeTrack({
    audio_asset_id: "88001",
    media_content_fbid: "99001",
    title: "T",
    display_artist: "A"
  }, "facebook");
  assert.equal(track.audioAssetId, "88001");
  assert.equal(track.mediaContentFbid, "99001");
  assert.equal(track.fbMusicId, "99001");
  assert.equal(track.songId, "99001");
});

test("buildNativeMusicTasks tries media id before audio id, sticker before media, deduped", () => {
  const track = { audioAssetId: "88001", mediaContentFbid: "99001", fbMusicId: "99001", title: "T", artist: "A" };
  const tasks = musicEngine.buildNativeMusicTasks(track, "t1");
  assert.deepEqual(tasks.map((t) => t.kind), ["sticker", "sticker-audio", "media", "media-audio"]);
  const payloads = tasks.map((t) => JSON.parse(t.lsTaskOpts.tasks[0].payload));
  assert.equal(payloads[0].send_type, 2);
  assert.equal(payloads[0].sticker_id, "99001");
  assert.equal(payloads[1].send_type, 2);
  assert.equal(payloads[1].sticker_id, "88001");
  assert.equal(payloads[2].send_type, 3);
  assert.deepEqual(payloads[2].attachment_fbids, ["99001"]);
  assert.equal(payloads[3].send_type, 3);
  assert.deepEqual(payloads[3].attachment_fbids, ["88001"]);
  for (const t of tasks) assert.equal(t.lsTaskOpts.tasks[0].label, "46");

  // Single-id tracks collapse to the classic two attempts.
  const single = musicEngine.buildNativeMusicTasks({ fbMusicId: "fb9", title: "T", artist: "A" }, "t1");
  assert.deepEqual(single.map((t) => t.kind), ["sticker", "media"]);
});

test("sendMusicSticker native LS uses media id first and reports music-sticker-ls", async () => {
  const sentPayloads = [];
  const lsTask = async (opts) => {
    sentPayloads.push(JSON.parse(opts.tasks[0].payload));
    return { messageID: "m1" };
  };
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run after verified native send");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    lsTask,
    verifySent: async () => true
  });
  const result = await music.sendMusicSticker(
    { audioAssetId: "88001", mediaContentFbid: "99001", title: "Saiyaara", artist: "Tanishk Bagchi" },
    "t1"
  );
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(result.verified, null, "ack first (v2.9.46)");
  assert.equal(await result.pendingVerify, true);
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].sticker_id, "99001");
});

test("sendMusicSticker falls to audio-id sticker when media-id send is not visible", async () => {
  const sentPayloads = [];
  const lsTask = async (opts) => {
    sentPayloads.push(JSON.parse(opts.tasks[0].payload));
    return { messageID: `m${sentPayloads.length}` };
  };
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run after verified native send");
    }
  };
  let verifyCalls = 0;
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    lsTask,
    verifySent: async () => {
      verifyCalls++;
      return verifyCalls > 1; // v2.9.41: one quick verify attempt per shape
    }
  });
  const result = await music.sendMusicSticker(
    { audioAssetId: "88001", mediaContentFbid: "99001", title: "Saiyaara", artist: "Tanishk Bagchi" },
    "t1"
  );
  assert.equal(result.via, "music-sticker-ls");
  // v2.9.46: async invisible verdict resends shape 2.
  let settled = await result.pendingVerify;
  while (settled && settled.pendingVerify) settled = await settled.pendingVerify;
  assert.equal(sentPayloads.length, 2);
  assert.equal(sentPayloads[0].sticker_id, "99001");
  assert.equal(sentPayloads[1].sticker_id, "88001");
});
