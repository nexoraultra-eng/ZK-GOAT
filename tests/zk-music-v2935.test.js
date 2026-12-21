"use strict";

// v2.9.35: Instagram catalog search (the documented Meta
// catalog wire) + FB probe discovery logging. Fixtures
// follow the public instagram-private-api / instagrapi
// music shapes: items[].track { audio_asset_id,
// audio_cluster_id, is_eligible_for_vinyl_sticker,
// cover_artwork_thumbnail_uri, duration_in_ms,
// progressive_download_url, display_artist, title }.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

// v2.9.99: the IG route now caches results 6h and parks
// on 429 (module-level state) — reset it before each IG
// wire test so cache hits cannot leak between tests.
function resetIgState() {
  musicEngine.igCatalogState.cache.clear();
  musicEngine.igCatalogState.parkedUntil = 0;
}

function fakeSession() {
  return { userID: "61597621354473" };
}

const IG_SESSION = "123456789%3AabcDEF123%3A9%3AAYfakeSessionValue";

const igSearchPayload = {
  status: "ok",
  items: [
    {
      track: {
        id: "88001",
        audio_asset_id: "88001",
        audio_cluster_id: "77001",
        title: "Saiyaara",
        display_artist: "Tanishk Bagchi",
        subtitle: "Tanishk Bagchi",
        duration_in_ms: 371000,
        cover_artwork_thumbnail_uri: "https://img.example/ig-cover.jpg",
        cover_artwork_uri: "https://img.example/ig-cover-big.jpg",
        progressive_download_url: "https://audio.example/ig-preview.m4a",
        is_eligible_for_vinyl_sticker: true
      }
    },
    {
      // No audio_asset_id: not a catalog track, skipped.
      track: { title: "No Id Song", display_artist: "Someone" }
    },
    {
      // Duplicate asset id: deduped.
      track: {
        audio_asset_id: "88001",
        title: "Saiyaara",
        display_artist: "Tanishk Bagchi"
      }
    }
  ]
};

const igGlobalPayload = {
  status: "ok",
  audios: [
    {
      audio_asset_id: "88002",
      audio_cluster_id: "77002",
      title: "Global Hit",
      display_artist: "Global Artist",
      duration_in_ms: 200000,
      cover_artwork_thumbnail_uri: "https://img.example/global.jpg",
      progressive_download_url: "https://audio.example/global.m4a",
      is_eligible_for_vinyl_sticker: false
    }
  ]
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

function igResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload
  };
}

function itunesResponse() {
  return { ok: true, status: 200, json: async () => itunesPayload, text: async () => JSON.stringify(itunesPayload) };
}

// ---------- IG config + auth ----------

test("igMusicConfig: null without a session, ds_user_id derived from sessionid", () => {
  assert.equal(musicEngine.igMusicConfig({}), null);
  const cfg = musicEngine.igMusicConfig({ igSessionId: IG_SESSION });
  assert.equal(cfg.dsUserId, "123456789");
  assert.equal(cfg.appId, "567067343352427");
  const explicit = musicEngine.igMusicConfig({ igSessionId: IG_SESSION, igDsUserId: "999" });
  assert.equal(explicit.dsUserId, "999");
});

test("buildIgAuthHeaders: IGT:2 payload carries ds_user_id + sessionid", () => {
  const cfg = musicEngine.igMusicConfig({ igSessionId: IG_SESSION });
  const headers = musicEngine.buildIgAuthHeaders(cfg);
  assert.match(headers.Authorization, /^Bearer IGT:2:/);
  const payload = JSON.parse(Buffer.from(headers.Authorization.slice("Bearer IGT:2:".length), "base64").toString("utf8"));
  assert.equal(payload.ds_user_id, "123456789");
  assert.equal(payload.sessionid, IG_SESSION);
  assert.equal(payload.should_use_header_over_cookies, true);
  assert.equal(headers["X-IG-App-ID"], "567067343352427");
  assert.match(headers.Cookie, /sessionid=/);
  assert.match(headers.Cookie, /ds_user_id=123456789/);
  assert.match(headers["User-Agent"], /^Instagram /);
});

// ---------- IG extraction ----------

test("extractIgTracks: catalog fields normalize, id-less and duplicates skipped", () => {
  const tracks = musicEngine.extractIgTracks(igSearchPayload, 5);
  assert.equal(tracks.length, 1);
  const t = tracks[0];
  assert.equal(t.audioAssetId, "88001");
  assert.equal(t.audioClusterId, "77001");
  assert.equal(t.fbMusicId, "88001", "compat id falls back to the audio-asset id");
  assert.equal(t.title, "Saiyaara");
  assert.equal(t.artist, "Tanishk Bagchi");
  assert.equal(t.durationMs, 371000);
  assert.equal(t.coverUrl, "https://img.example/ig-cover.jpg");
  assert.equal(t.previewUrl, "https://audio.example/ig-preview.m4a");
  assert.equal(t.vinylEligible, true);
  assert.equal(t.source, "instagram");
});

// ---------- IG search wire ----------

test("searchMusicInstagram: music/search hit with session params + IGT auth", async () => {
  resetIgState();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return igResponse(igSearchPayload);
  };
  const tracks = await musicEngine.searchMusicInstagram("saiyara", {
    limit: 5,
    fetchImpl,
    deps: { igSessionId: IG_SESSION }
  });
  assert.equal(tracks.length, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /i\.instagram\.com\/api\/v1\/music\/search\/\?/);
  assert.match(calls[0].url, /query=saiyara/);
  assert.match(calls[0].url, /search_session_id=/);
  assert.match(calls[0].url, /browse_session_id=/);
  assert.match(calls[0].init.headers.Authorization, /^Bearer IGT:2:/);
});

test("searchMusicInstagram: empty first endpoint falls to audio_global_search POST", async () => {
  resetIgState();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("music/search/")) return igResponse({ status: "ok", items: [] });
    return igResponse(igGlobalPayload);
  };
  const tracks = await musicEngine.searchMusicInstagram("global hit", {
    limit: 5,
    fetchImpl,
    deps: { igSessionId: IG_SESSION }
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "88002");
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /music\/audio_global_search\/$/);
  assert.equal(calls[1].init.method, "POST");
  assert.match(calls[1].init.body, /query=global\+hit/);
  assert.match(calls[1].init.body, /serp_session_id=/);
});

test("searchMusicInstagram: login_required retries as iOS, then parks with no tracks (v3.0.0)", async () => {
  resetIgState();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return igResponse({ message: "login_required", status: "fail" }, 400);
  };
  const tracks = await musicEngine.searchMusicInstagram("saiyara", {
    limit: 5,
    fetchImpl,
    deps: { igSessionId: IG_SESSION }
  });
  assert.deepEqual(tracks, []);
  // v3.0.0: one iOS-UA retry of the chain, then the auth park.
  assert.equal(calls, 2);
});

test("searchMusicInstagram: not configured -> null and no request", async () => {
  resetIgState();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return igResponse(igSearchPayload);
  };
  const tracks = await musicEngine.searchMusicInstagram("saiyara", { limit: 5, fetchImpl, deps: {} });
  assert.equal(tracks, null);
  assert.equal(calls, 0);
});

// ---------- searchMusic integration ----------

test("searchMusic: IG hit wins after a reel miss, before the FB text probe", async () => {
  resetIgState();
  let graphqlCalls = 0;
  const graphql = {
    postGraphql: async () => {
      graphqlCalls++;
      return fbCatalogPayload;
    }
  };
  const fetchImpl = async (url) => {
    assert.match(String(url), /i\.instagram\.com/);
    return igResponse(igSearchPayload);
  };
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {
    fetchImpl,
    igSessionId: IG_SESSION
  });
  const result = await music.searchMusic("saiyara", { limit: 5 });
  assert.equal(result.source, "instagram");
  assert.equal(result.tracks[0].audioAssetId, "88001");
  // v3.0.10: the 12 FB picker routes run before IG
  // (all miss on this payload); the FB text probe
  // still never runs after an IG hit.
  assert.equal(graphqlCalls, 12, "only the picker routes ran before the IG hit");
});

test("searchMusic: IG login_required falls through to the FB probe", async () => {
  resetIgState();
  const graphql = { postGraphql: async () => fbCatalogPayload };
  const fetchImpl = async (url) => {
    if (String(url).includes("i.instagram.com")) return igResponse({ message: "login_required", status: "fail" }, 400);
    return itunesResponse();
  };
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {
    fetchImpl,
    igSessionId: IG_SESSION,
    musicSearchDocId: "1234567890" // v3.0.0: FB probe is doc_id-gated
  });
  const result = await music.searchMusic("saiyara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].mediaContentFbid, "99001");
});

test("searchMusic: IG track sends natively with the audio-asset id", async () => {
  resetIgState();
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
  const igTrack = musicEngine.extractIgTracks(igSearchPayload, 1)[0];
  const result = await music.sendMusicSticker(igTrack, "t1");
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(sentPayloads[0].send_type, 2);
  assert.equal(sentPayloads[0].sticker_id, "88001");
});

// ---------- FB probe discovery (v2.9.35) ----------

test("buildFbSearchStrategies: discovery round 2 strategies + MUSIC variables (opt-in, v3.0.0)", () => {
  assert.deepEqual(musicEngine.buildFbSearchStrategies("saiyara", 5, {}), [], "no doc_id + no opt-in = no FB hits");
  const strategies = musicEngine.buildFbSearchStrategies("saiyara", 5, { musicFbTextQuery: true });
  assert.deepEqual(
    strategies.map((s) => s.name),
    ["music_search", "viewer-music", "audio-search", "search-music", "viewer-audio", "typeahead-music"]
  );
  assert.equal(strategies[0].variables.search_type, "MUSIC");
  assert.equal(strategies[0].variables.type, "MUSIC");
  const searchMusic = strategies.find((s) => s.name === "search-music");
  assert.match(searchMusic.query, /search_type: MUSIC/);
  const typeahead = strategies.find((s) => s.name === "typeahead-music");
  assert.match(typeahead.query, /typeahead_search/);
});

test("describeFbShape: key paths only, values never leak", () => {
  const shape = musicEngine.describeFbShape({
    data: { music_search: null, viewer: { id: "secret-value-123" } },
    extensions: { is_final: true }
  });
  assert.match(shape, /data\.music_search:null/);
  assert.match(shape, /data:object/);
  assert.doesNotMatch(shape, /secret-value-123/);
});

test("searchMusic: zero-track FB answers log their shape, then iTunes", async () => {
  const logs = [];
  const graphql = { postGraphql: async () => ({ data: { music_search: null } }) };
  const fetchImpl = async () => itunesResponse();
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {
    fetchImpl,
    musicFbTextQuery: true, // v3.0.0 discovery opt-in
    log: (line) => logs.push(line)
  });
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(result.source, "itunes");
  assert.ok(logs.some((l) => l.includes("fb-search strategy=music_search tracks=0 shape=") && l.includes("data.music_search:null")));
});

test("searchMusic: GraphQL field suggestions reach the FAIL log", async () => {
  const logs = [];
  const graphql = {
    postGraphql: async () => {
      throw new Error('Cannot query field "music_search" on type "Query". Did you mean "music_library_search"?');
    }
  };
  const fetchImpl = async () => itunesResponse();
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {
    fetchImpl,
    musicFbTextQuery: true, // v3.0.0 discovery opt-in
    log: (line) => logs.push(line)
  });
  const result = await music.searchMusic("saiyara", { limit: 3 });
  assert.equal(result.source, "itunes");
  assert.ok(logs.some((l) => l.includes("FAIL") && l.includes('Did you mean "music_library_search"')));
});
