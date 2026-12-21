"use strict";

// v3.0.1: Messenger-native music route without
// Instagram — FB music doc_id candidates (env list),
// Comet variable shapes, and cluster/canonical id
// parsing. v3.1.0: doc auto-rediscovery removed (it
// only ever logged candidates=0 on this account).

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

const fbCatalogPayload = {
  data: {
    music_search: {
      results: [{
        id: "9001",
        audio_asset_id: "88001",
        audio_cluster_id: "77001",
        music_canonical_id: "66001",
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

function itunesResponse() {
  return { ok: true, status: 200, json: async () => itunesPayload, text: async () => JSON.stringify(itunesPayload) };
}

// ---------- doc candidates + variable shapes ----------

test("fbDocCandidates: comma list with parallel friendly names", () => {
  const candidates = musicEngine.fbDocCandidates({
    musicSearchDocId: "111, 222",
    musicSearchFriendlyName: "MusicSearchQuery,AudioPickerQuery"
  });
  assert.deepEqual(candidates, [
    { docId: "111", friendlyName: "MusicSearchQuery" },
    { docId: "222", friendlyName: "AudioPickerQuery" }
  ]);
  const single = musicEngine.fbDocCandidates({ musicSearchDocId: "111,222", musicSearchFriendlyName: "OneName" });
  assert.equal(single[1].friendlyName, "OneName");
  assert.deepEqual(musicEngine.fbDocCandidates({ musicSearchDocId: "" }), []);
});

test("buildFbDocStrategies: flat + params shapes per candidate", () => {
  const strategies = musicEngine.buildFbDocStrategies("mood off", 5, [
    { docId: "111", friendlyName: "MusicSearchQuery" },
    { docId: "222", friendlyName: "AudioPickerQuery" }
  ]);
  assert.deepEqual(strategies.map((s) => s.name), ["doc", "doc-params", "doc-2", "doc-2-params"]);
  assert.equal(strategies[0].variables.query, "mood off");
  assert.equal(strategies[0].variables.q, "mood off");
  assert.equal(strategies[0].variables.keyword, "mood off");
  assert.equal(strategies[0].variables.surface, "MESSENGER");
  const params = JSON.parse(strategies[1].variables.params);
  assert.equal(params.query, "mood off");
  assert.equal(params.search_type, "MUSIC");
  assert.equal(strategies[2].docId, "222");
  assert.equal(strategies[2].friendlyName, "AudioPickerQuery");
});

test("buildFbSearchStrategies: env candidates ride the doc shapes, text probe stays opt-in", () => {
  const strategies = musicEngine.buildFbSearchStrategies("x", 5, {
    musicSearchDocId: "111,999",
    musicSearchFriendlyName: "MusicSearchQuery,AudioPickerQuery"
  });
  assert.deepEqual(strategies.map((s) => s.name), ["doc", "doc-params", "doc-2", "doc-2-params"]);
  assert.equal(strategies[2].docId, "999");
  assert.equal(strategies[2].friendlyName, "AudioPickerQuery");
  const none = musicEngine.buildFbSearchStrategies("x", 5, { musicSearchDocId: "" });
  assert.deepEqual(none, []);
});

// ---------- doc_id harvester ----------

// ---------- search integration ----------

test("searchMusic: env FB doc yields facebook tracks with cluster ids, no Instagram", async () => {
  const seen = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return fbCatalogPayload;
    }
  };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    musicSearchDocId: "1234567890123",
    musicSearchFriendlyName: "CometMusicSearchQuery",
    log: () => {},
    searchGraceMs: 500
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].audioAssetId, "88001");
  assert.equal(result.tracks[0].audioClusterId, "77001");
  assert.equal(result.tracks[0].musicCanonicalId, "66001");
  const envDoc = seen.find((s) => s.docId === "1234567890123");
  assert.ok(envDoc);
  assert.equal(envDoc.friendlyName, "CometMusicSearchQuery");
});

test("searchMusic: reel empty + no env doc falls through to iTunes", async () => {
  const logs = [];
  const seen = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return { data: {} };
    }
  };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    log: (l) => logs.push(l),
    searchGraceMs: 500
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "itunes");
  // v3.0.10: the built-in picker routes are always
  // tried; all answer empty here: MW x5 + stories +
  // reel x2 + lasso x2 + library x2.
  assert.equal(seen.length, 12);
  assert.equal(seen[0].docId, "24439058322365411");
  assert.equal(seen[5].docId, "23943555345255534");
  assert.equal(seen[6].docId, "28390145833987158");
  assert.equal(seen[7].docId, "29428851906717346");
  assert.equal(seen[11].docId, "28724710223787312");
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=fb-reel tracks=0")));
});

test("searchMusic: env doc_id yields facebook tracks directly", async () => {
  const graphql = { postGraphql: async () => fbCatalogPayload };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    musicSearchDocId: "424242",
    log: () => {},
    searchGraceMs: 0
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "facebook");
});

test("extractFbTracks: cluster + canonical ids parse from FB payload", () => {
  const tracks = musicEngine.extractFbTracks(fbCatalogPayload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "88001");
  assert.equal(tracks[0].audioClusterId, "77001");
  assert.equal(tracks[0].musicCanonicalId, "66001");
  assert.equal(tracks[0].mediaContentFbid, "99001");
});
