"use strict";

// v3.0.2: EAAD-token music route — a Facebook
// first-party user token (ZK_FB_ACCESS_TOKEN) on
// Graph's documented /ig_audio edge returns licensed
// tracks with audio_id (the asset FBID the Messenger
// XMA send tries as audio_asset_id). Tried FIRST
// among native-id sources; token rides an
// Authorization header only and never reaches a log.
// Recorded response shapes follow Meta's Instagram
// Audio API docs (audio_id / display_artist /
// cover_artwork_thumbnail_uri / duration_in_ms).

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

const TOKEN = "EAAD6V7TESTTOKENvalue0123456789";

function resetEaadState() {
  musicEngine.eaadState.cache.clear();
  musicEngine.eaadState.parkedUntil = 0;
  musicEngine.eaadState.igUserId = "";
  musicEngine.eaadState.igUserIdAt = 0;
  musicEngine.eaadState.igUserVia = "";
  musicEngine.fbDocState.candidates = [];
  musicEngine.fbDocState.at = 0;
  musicEngine.fbDocState.parkedUntil = 0;
  musicEngine.fbDocState.inFlight = null;
}

const igAudioPayload = {
  data: [{
    audio_id: "587784541076604",
    title: "Mood Off",
    display_artist: "K.Freshh",
    cover_artwork_thumbnail_uri: "https://img.example/mood-off.jpg",
    duration_in_ms: 185000,
    audio_type: 1
  }, {
    audio_id: "587784541076604",
    title: "Mood Off",
    display_artist: "K.Freshh",
    duration_in_ms: 185000
  }, {
    title: "No Id Track",
    display_artist: "Nobody"
  }],
  paging: { cursors: { after: "abc" } }
};

const meAccountsPayload = {
  data: [
    { id: "100001", name: "Plain Page" },
    { id: "100002", name: "ZK Page", instagram_business_account: { id: "17841400008460056" } }
  ]
};

const expiredPayload = {
  error: {
    message: "Error validating access token: Session has expired on Monday, 21-Dec-26 00:00:00 PST.",
    type: "OAuthException",
    code: 190,
    error_subcode: 463,
    fbtrace_id: "trace123"
  }
};

const permissionPayload = {
  error: {
    message: "(#10) Application does not have permission for this action",
    type: "OAuthException",
    code: 10,
    fbtrace_id: "trace456"
  }
};

const fbCatalogPayload = {
  data: {
    music_search: {
      results: [{
        id: "9001",
        audio_asset_id: "88001",
        title: "Saiyaara",
        display_artist: "Tanishk Bagchi",
        duration_in_ms: 371000,
        web_30s_preview_download_url: "https://audio.example/fb-30s.m4a"
      }]
    }
  }
};

const itunesPayload = {
  results: [{
    trackId: 42,
    trackName: "Mood Off",
    artistName: "K.Freshh",
    previewUrl: "https://audio.example/mood.m4a",
    trackTimeMillis: 185000
  }]
};

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  };
}

// ---------- config + classification ----------

test("eaadConfig: null without token, family label only", () => {
  assert.equal(musicEngine.eaadConfig({ fbAccessToken: "" }), null);
  const eaad = musicEngine.eaadConfig({ fbAccessToken: TOKEN });
  assert.equal(eaad.tokenKind, "eaad");
  assert.equal(eaad.graphVersion, "v22.0");
  assert.equal(musicEngine.eaadConfig({ fbAccessToken: "EAAGm0PX4ZCpsBA123" }).tokenKind, "eaa");
  assert.equal(musicEngine.eaadConfig({ fbAccessToken: "something-else" }).tokenKind, "other");
  assert.equal(musicEngine.eaadConfig({ fbAccessToken: TOKEN, igUserId: "17841" }).igUserId, "17841");
});

test("eaadErrorClass: 190 expired, 32/613 rate, 10 permission", () => {
  assert.equal(musicEngine.eaadErrorClass(expiredPayload, 400), "token-expired");
  assert.equal(musicEngine.eaadErrorClass({ error: { code: 32 } }, 400), "rate-limit");
  assert.equal(musicEngine.eaadErrorClass({ error: { code: 613 } }, 400), "rate-limit");
  assert.equal(musicEngine.eaadErrorClass(null, 429), "rate-limit");
  assert.equal(musicEngine.eaadErrorClass(permissionPayload, 400), "permission");
  assert.equal(musicEngine.eaadErrorClass(null, 503), "server");
  assert.equal(musicEngine.eaadErrorClass({ error: { code: 100 } }, 400), "unknown");
});

test("extractEaadTracks: ig_audio shape parses, dedupes, skips id-less rows", () => {
  const tracks = musicEngine.extractEaadTracks(igAudioPayload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "587784541076604");
  assert.equal(tracks[0].fbMusicId, "587784541076604");
  assert.equal(tracks[0].title, "Mood Off");
  assert.equal(tracks[0].artist, "K.Freshh");
  assert.equal(tracks[0].durationMs, 185000);
  assert.equal(tracks[0].coverUrl, "https://img.example/mood-off.jpg");
  assert.equal(tracks[0].source, "eaad");
  assert.equal(tracks[0].verified, false); // candidate until live XMA proof
  assert.equal(musicEngine.hasNativeMusicIds(tracks[0]), true);
});

// ---------- searchMusicEaad ----------

test("searchMusicEaad: ig_audio success, token in header only, never logged", async () => {
  resetEaadState();
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(igAudioPayload);
  };
  const tracks = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN, igUserId: "17841400008460056" },
    log: (l) => logs.push(l)
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "587784541076604");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://graph.facebook.com/v22.0/ig_audio?"));
  assert.ok(calls[0].url.includes("audio_type=music"));
  assert.ok(calls[0].url.includes("search_query=mood+off"));
  assert.ok(calls[0].url.includes("user_id=17841400008460056"));
  assert.ok(!calls[0].url.includes(TOKEN));
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.ok(logs.some((l) => l.includes("eaad-search endpoint=ig_audio tracks=1 token=eaad")));
  assert.ok(!logs.join("\n").includes(TOKEN));
  // cache: second call serves without a fetch
  const again = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN, igUserId: "17841400008460056" },
    log: (l) => logs.push(l)
  });
  assert.equal(again.length, 1);
  assert.equal(calls.length, 1);
  assert.ok(logs.some((l) => l.includes("eaad-search cache=hit")));
});

test("searchMusicEaad: IG user id resolved via /me/accounts when env unset", async () => {
  resetEaadState();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes("/me/accounts")) return jsonResponse(meAccountsPayload);
    return jsonResponse(igAudioPayload);
  };
  const logs = [];
  const tracks = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN },
    log: (l) => logs.push(l)
  });
  assert.equal(tracks.length, 1);
  assert.ok(urls[0].includes("/me/accounts"));
  assert.ok(urls[1].includes("user_id=17841400008460056"));
  assert.ok(logs.some((l) => l.includes("eaad-search ig-user=resolved")));
});

test("searchMusicEaad: expired token (190) parks the route, no retry storm", async () => {
  resetEaadState();
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    return jsonResponse(expiredPayload, 400);
  };
  const logs = [];
  const tracks = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN, igUserId: "17841400008460056", eaadNow: () => 100000 },
    log: (l) => logs.push(l)
  });
  assert.deepEqual(tracks, []);
  assert.ok(logs.some((l) => l.includes("eaad-search endpoint=ig_audio FAIL") && l.includes("reason=token-expired")));
  assert.ok(logs.some((l) => l.includes("eaad-search parked") && l.includes("regenerate ZK_FB_ACCESS_TOKEN")));
  assert.ok(!logs.join("\n").includes(TOKEN));
  const parked = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN, igUserId: "17841400008460056", eaadNow: () => 100001 },
    log: (l) => logs.push(l)
  });
  assert.deepEqual(parked, []);
  assert.equal(fetches, 1);
  assert.ok(logs.some((l) => l.includes("eaad-search parked retryInMs=")));
});

test("searchMusicEaad: ig_audio permission error falls to mobile GraphQL doc", async () => {
  resetEaadState();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/ig_audio")) return jsonResponse(permissionPayload, 400);
    return jsonResponse(fbCatalogPayload);
  };
  const logs = [];
  const tracks = await musicEngine.searchMusicEaad("saiyaara", {
    limit: 5,
    fetchImpl,
    deps: { fbAccessToken: TOKEN, igUserId: "17841400008460056", musicSearchDocId: "424242" },
    log: (l) => logs.push(l)
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioAssetId, "88001");
  assert.equal(tracks[0].source, "eaad");
  const gql = calls.find((c) => c.url === "https://graph.facebook.com/graphql");
  assert.ok(gql);
  assert.equal(gql.init.method, "POST");
  assert.ok(String(gql.init.body).includes("doc_id=424242"));
  assert.ok(!String(gql.init.body).includes(TOKEN));
  assert.ok(logs.some((l) => l.includes("eaad-search endpoint=graphql-doc tracks=1")));
});

test("searchMusicEaad: not configured returns null (silent skip)", async () => {
  resetEaadState();
  const tracks = await musicEngine.searchMusicEaad("mood off", {
    limit: 5,
    fetchImpl: async () => { throw new Error("must not fetch"); },
    deps: { fbAccessToken: "" },
    log: () => {}
  });
  assert.equal(tracks, null);
});

// ---------- searchMusic integration ----------

test("searchMusic: env doc capture outranks reel + EAAD (v3.0.4 order)", async () => {
  resetEaadState();
  let graphqlCalls = 0;
  const graphql = { postGraphql: async () => { graphqlCalls += 1; return fbCatalogPayload; } };
  const fetchImpl = async (url) => {
    if (String(url).includes("graph.facebook.com")) return jsonResponse(igAudioPayload);
    return jsonResponse(itunesPayload);
  };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl,
    fbAccessToken: TOKEN,
    igUserId: "17841400008460056",
    musicSearchDocId: "424242",
    log: () => {},
    searchGraceMs: 500
  });
  const result = await music.searchMusic("mood off", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].audioAssetId, "88001");
  assert.ok(graphqlCalls >= 1);
});

test("searchMusic: reel empty, then EAAD wins over discovered docs", async () => {
  resetEaadState();
  musicEngine.fbDocState.candidates = [];
  musicEngine.fbDocState.at = 0;
  musicEngine.fbDocState.parkedUntil = 0;
  musicEngine.fbDocState.inFlight = null;
  const seen = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      // v3.0.5 picker docs (MW + reel + library)
      // answer empty; the discovered doc would
      // answer tracks — EAAD must win first.
      if (["24439058322365411", "28390145833987158", "29428851906717346", "28724710223787312"].includes(opts.docId)) return { data: {} };
      return fbCatalogPayload;
    }
  };
  const fetchImpl = async (url) => {
    if (String(url).includes("graph.facebook.com")) return jsonResponse(igAudioPayload);
    return jsonResponse(itunesPayload);
  };
  const logs = [];
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl,
    fbAccessToken: TOKEN,
    igUserId: "17841400008460056",
    httpGet: async () => ({ text: `{"name":"CometMusicSearchQuery","id":"1234567890123"}` }),
    log: (l) => logs.push(l),
    searchGraceMs: 500
  });
  const result = await music.searchMusic("mood off", { limit: 5 });
  assert.equal(result.source, "eaad");
  assert.equal(result.tracks[0].audioAssetId, "587784541076604");
  assert.equal(seen[0].docId, "24439058322365411"); // v3.0.5: MW typeahead first
  assert.ok(!seen.some((s) => s.docId === "1234567890123"));
  const reelAt = logs.findIndex((l) => l.includes("fb-picker-search route=fb-reel tracks=0"));
  const eaadAt = logs.findIndex((l) => l.includes("[ZK Music] eaad-search endpoint=ig_audio tracks=1"));
  assert.ok(reelAt >= 0 && eaadAt > reelAt);
});

test("searchMusic: reel + EAAD failure falls through to the discovered FB doc", async () => {
  resetEaadState();
  musicEngine.fbDocState.candidates = [];
  musicEngine.fbDocState.at = 0;
  musicEngine.fbDocState.parkedUntil = 0;
  musicEngine.fbDocState.inFlight = null;
  const graphql = {
    postGraphql: async (opts) => {
      if (opts.docId === "28390145833987158" || opts.docId === "29428851906717346") return { data: {} };
      return fbCatalogPayload;
    }
  };
  const fetchImpl = async (url) => {
    if (String(url).includes("graph.facebook.com")) return jsonResponse(expiredPayload, 400);
    return jsonResponse(itunesPayload);
  };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl,
    fbAccessToken: TOKEN,
    igUserId: "17841400008460056",
    httpGet: async () => ({ text: `{"name":"CometMusicSearchQuery","id":"1234567890123"}` }),
    log: () => {},
    searchGraceMs: 500
  });
  const result = await music.searchMusic("saiyaara", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].audioAssetId, "88001");
});

test("searchMusic: no token configured keeps the old routes untouched", async () => {
  resetEaadState();
  const fetchImpl = async (url) => {
    if (String(url).includes("graph.facebook.com")) throw new Error("EAAD must not run unconfigured");
    return jsonResponse(itunesPayload);
  };
  const music = musicEngine.createMusic({ userID: "1" }, null, null, null, {
    fetchImpl,
    log: () => {},
    searchGraceMs: 500
  });
  const result = await music.searchMusic("mood off", { limit: 5 });
  assert.equal(result.source, "itunes");
});
