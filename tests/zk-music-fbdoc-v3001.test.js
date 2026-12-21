"use strict";

// v3.0.1: Messenger-native music route without
// Instagram — FB music doc_id candidates (env list +
// auto-rediscovery from FB web JS), Comet variable
// shapes, and cluster/canonical id parsing. Research
// basis: mautrix-meta TaskLabels has no music search
// task; no public FB music-search doc_id exists;
// Relay persisted ops embed name+doc_id in page JS.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

function resetDocState() {
  musicEngine.fbDocState.candidates = [];
  musicEngine.fbDocState.at = 0;
  musicEngine.fbDocState.parkedUntil = 0;
  musicEngine.fbDocState.inFlight = null;
}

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

test("buildFbSearchStrategies: env candidates outrank discovered, text probe stays opt-in", () => {
  const strategies = musicEngine.buildFbSearchStrategies("x", 5, {
    musicSearchDocId: "111",
    musicDiscoveredDocs: [{ docId: "999", friendlyName: "DiscoveredMusicSearchQuery" }]
  });
  assert.deepEqual(strategies.map((s) => s.name), ["doc", "doc-params", "doc-2", "doc-2-params"]);
  assert.equal(strategies[2].docId, "999");
  const none = musicEngine.buildFbSearchStrategies("x", 5, { musicSearchDocId: "" });
  assert.deepEqual(none, []);
});

// ---------- doc_id harvester ----------

test("isMusicDocName: music/audio search operations only", () => {
  assert.equal(musicEngine.isMusicDocName("CometMusicSearchQuery"), true);
  assert.equal(musicEngine.isMusicDocName("AudioLibraryPickerQuery"), true);
  assert.equal(musicEngine.isMusicDocName("MusicTypeaheadQuery"), true);
  assert.equal(musicEngine.isMusicDocName("CometFeedQuery"), false);
  assert.equal(musicEngine.isMusicDocName("MusicPlayerQuery"), false);
});

test("extractFbMusicDocIds: both Relay key orders, non-music ignored, deduped", () => {
  const html = `
    {"name":"CometMusicSearchQuery","operationKind":"query","id":"1234567890123"}
    {"id":"9876543210987","name":"AudioPickerSearchQuery"}
    {"name":"CometFeedQuery","id":"5555555555555"}
    {"name":"CometMusicSearchQuery","id":"1234567890123"}
  `;
  const found = musicEngine.extractFbMusicDocIds(html);
  assert.deepEqual(found, [
    { docId: "1234567890123", friendlyName: "CometMusicSearchQuery" },
    { docId: "9876543210987", friendlyName: "AudioPickerSearchQuery" }
  ]);
});

test("extractBundleUrls: fbcdn js bundles only", () => {
  const html = `<script src="https://static.xx.fbcdn.net/rsrc.php/v4/abc.js"></script><img src="https://example.com/x.js">`;
  assert.deepEqual(musicEngine.extractBundleUrls(html), ["https://static.xx.fbcdn.net/rsrc.php/v4/abc.js"]);
});

test("discoverFbMusicDocIds: harvests, caches 24h, parks on empty round", async () => {
  resetDocState();
  let fetches = 0;
  const httpGet = async () => {
    fetches += 1;
    return { text: `{"name":"CometMusicSearchQuery","id":"1234567890123"}` };
  };
  const logs = [];
  const found = await musicEngine.discoverFbMusicDocIds(httpGet, { log: (l) => logs.push(l), now: () => 1000 });
  assert.equal(found.length, 1);
  assert.equal(found[0].friendlyName, "CometMusicSearchQuery");
  assert.ok(logs.some((l) => l.includes("fb-doc-discover found name=CometMusicSearchQuery")));
  const again = await musicEngine.discoverFbMusicDocIds(httpGet, { now: () => 2000 });
  assert.equal(again.length, 1);
  assert.equal(fetches, 1); // cache hit — no second round

  resetDocState();
  const empty = await musicEngine.discoverFbMusicDocIds(async () => ({ text: "<html>no ops</html>" }), { now: () => 5000 });
  assert.deepEqual(empty, []);
  assert.ok(musicEngine.fbDocState.parkedUntil > 5000);
});

// ---------- search integration ----------

test("searchMusic: discovered FB doc yields facebook tracks with cluster ids, no Instagram", async () => {
  resetDocState();
  const seen = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return fbCatalogPayload;
    }
  };
  const httpGet = async () => ({ text: `{"name":"CometMusicSearchQuery","id":"1234567890123"}` });
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    httpGet,
    log: () => {},
    searchGraceMs: 500
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].audioAssetId, "88001");
  assert.equal(result.tracks[0].audioClusterId, "77001");
  assert.equal(result.tracks[0].musicCanonicalId, "66001");
  // v3.0.5: the FB picker routes run before
  // discovered docs; the picker extractors find no
  // picker container in this payload, then the
  // discovered doc answers.
  assert.equal(seen[0].docId, "24439058322365411");
  assert.equal(seen[0].friendlyName, "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery");
  assert.ok(seen.some((s) => s.docId === "28390145833987158"));
  const discovered = seen.find((s) => s.docId === "1234567890123");
  assert.ok(discovered);
  assert.equal(discovered.friendlyName, "CometMusicSearchQuery");
});

test("searchMusic: reel empty + discovery empty + no env doc falls through to iTunes", async () => {
  resetDocState();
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
    httpGet: async () => ({ text: "<html>nothing</html>" }),
    log: (l) => logs.push(l),
    searchGraceMs: 500
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "itunes");
  // v3.0.5: the built-in picker routes are always
  // tried (no discovery needed); all answer empty
  // here: MW x4 + reel x2 + lasso x2 + library.
  assert.equal(seen.length, 9);
  assert.equal(seen[0].docId, "24439058322365411");
  assert.equal(seen[4].docId, "28390145833987158");
  assert.equal(seen[5].docId, "29428851906717346");
  assert.equal(seen[8].docId, "28724710223787312");
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=fb-reel tracks=0")));
});

test("searchMusic: env doc_id skips discovery entirely", async () => {
  resetDocState();
  let discoveryFetches = 0;
  const graphql = { postGraphql: async () => fbCatalogPayload };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    httpGet: async () => { discoveryFetches += 1; return { text: "" }; },
    musicSearchDocId: "424242",
    log: () => {},
    searchGraceMs: 0
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(discoveryFetches, 0);
});

test("extractFbTracks: cluster + canonical ids parse from FB payload", () => {
  const tracks = musicEngine.extractFbTracks(fbCatalogPayload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "88001");
  assert.equal(tracks[0].audioClusterId, "77001");
  assert.equal(tracks[0].musicCanonicalId, "66001");
  assert.equal(tracks[0].mediaContentFbid, "99001");
});
