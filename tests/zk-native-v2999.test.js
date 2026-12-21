// v2.9.99 US native routes: IG catalog hardening.
// No public Polaris music-search doc_id exists; the
// mobile private REST surface is the route. IG tracks
// carry three ids; audio_asset_id is XMA candidate #1,
// audio_cluster_id #2 (ZK_IG_XMA_ID_FIELD flips it).
// IG results cache 6h; a 429 parks the route 10 min.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const music = require("../fb-chat-api/fca-zk/music.js");

const IG_TRACK = {
  id: "354372829354341",
  title: "Test Song",
  display_artist: "Test Artist",
  audio_asset_id: "354372829354341",
  audio_cluster_id: "410742646320351",
  music_canonical_id: "18159860503036324",
  duration_in_ms: 210000,
  highlight_start_times_in_ms: [45000],
  cover_artwork_thumbnail_uri: "https://example.invalid/cover.jpg",
  progressive_download_url: "https://example.invalid/preview.mp3",
  territory_validity_periods: [{ start: 0 }]
};

function igDeps(extra = {}) {
  return {
    igSessionId: "123456789%3Aabcdef%3A1",
    igDsUserId: "123456789",
    ...extra
  };
}

function resetIgState() {
  music.igCatalogState.cache.clear();
  music.igCatalogState.parkedUntil = 0;
}

test("v2.9.99 version", () => {
  assert.equal(require("../package.json").version, "2.9.99");
});

test("IG endpoint plans include keyword_search last", () => {
  const plans = music.igEndpointPlans("test song");
  assert.deepEqual(
    plans.map((p) => p.name),
    ["music/search", "music/audio_global_search", "music/search_v2", "music/keyword_search"]
  );
  const kw = plans[3];
  assert.equal(kw.method, "GET");
  assert.match(kw.url, /\/music\/keyword_search\/\?/);
  assert.match(kw.url, /query=test\+song/);
});

test("normalizeTrack captures all three IG ids + highlight start", () => {
  const t = music.normalizeTrack(IG_TRACK, "instagram");
  assert.equal(t.audioAssetId, "354372829354341");
  assert.equal(t.audioClusterId, "410742646320351");
  assert.equal(t.musicCanonicalId, "18159860503036324");
  assert.equal(t.highlightStartMs, 45000);
  assert.equal(t.startTime, 45000);
  assert.equal(t.hasTerritoryValidity, true);
  assert.equal(t.verified, false);
  assert.equal(t.source, "instagram");
});

test("explicit start_time outranks the highlight marker", () => {
  const t = music.normalizeTrack({ ...IG_TRACK, start_time: 12000 }, "instagram");
  assert.equal(t.startTime, 12000);
  assert.equal(t.highlightStartMs, 45000);
});

test("extractIgTracks keeps the three-id shape", () => {
  const tracks = music.extractIgTracks({ items: [{ track: IG_TRACK }] }, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].audioClusterId, "410742646320351");
  assert.equal(tracks[0].musicCanonicalId, "18159860503036324");
});

test("igXmaIdField defaults to asset, cluster only when asked", () => {
  const prev = process.env.ZK_IG_XMA_ID_FIELD;
  delete process.env.ZK_IG_XMA_ID_FIELD;
  try {
    assert.equal(music.igXmaIdField(), "asset");
    assert.equal(music.igXmaIdField({ xmaIdField: "cluster" }), "cluster");
    assert.equal(music.igXmaIdField({ xmaIdField: "bogus" }), "asset");
    process.env.ZK_IG_XMA_ID_FIELD = "cluster";
    assert.equal(music.igXmaIdField(), "cluster");
  } finally {
    if (prev == null) delete process.env.ZK_IG_XMA_ID_FIELD;
    else process.env.ZK_IG_XMA_ID_FIELD = prev;
  }
});

test("buildNativeMusicTasks audio shapes honor the id field switch", () => {
  const assetTasks = music.buildNativeMusicTasks(IG_TRACK, "12345", {});
  const assetPayloads = assetTasks.map((a) => JSON.parse(a.lsTaskOpts.tasks[0].payload));
  const assetAudio = assetPayloads.find((p) => p.sticker_id === "354372829354341");
  assert.ok(assetAudio, "asset id rides the sticker-audio shape by default");

  const clusterTasks = music.buildNativeMusicTasks(IG_TRACK, "12345", { xmaIdField: "cluster" });
  const clusterPayloads = clusterTasks.map((a) => JSON.parse(a.lsTaskOpts.tasks[0].payload));
  const clusterAudio = clusterPayloads.find((p) => p.sticker_id === "410742646320351");
  assert.ok(clusterAudio, "cluster id rides the sticker-audio shape when switched");
  // Note: IG track.id == audio_asset_id in real payloads,
  // so the media shapes may still carry that same numeric
  // value via fbMusicId — the switch governs the audio
  // shapes, which is the XMA candidate under proof.
  // The canonical grouping id is never sent on any shape.
  for (const p of [...assetPayloads, ...clusterPayloads]) {
    assert.notEqual(p.sticker_id, "18159860503036324");
    assert.ok(!(p.attachment_fbids || []).includes("18159860503036324"));
  }
});

test("IG search caches results for 6h", async () => {
  resetIgState();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ items: [{ track: IG_TRACK }] })
    };
  };
  const t0 = 1_000_000;
  const first = await music.searchMusicInstagram("test song", {
    limit: 5, fetchImpl, deps: igDeps({ igNow: () => t0 })
  });
  assert.equal(first.length, 1);
  assert.equal(calls, 1);
  const second = await music.searchMusicInstagram("test song", {
    limit: 5, fetchImpl, deps: igDeps({ igNow: () => t0 + 60_000 })
  });
  assert.equal(second.length, 1);
  assert.equal(calls, 1, "second search served from cache");
  const third = await music.searchMusicInstagram("test song", {
    limit: 5, fetchImpl, deps: igDeps({ igNow: () => t0 + music.IG_CATALOG_CACHE_TTL_MS + 1 })
  });
  assert.equal(third.length, 1);
  assert.equal(calls, 2, "expired cache refetches");
});

test("IG 429 parks the route and serves stale cache", async () => {
  resetIgState();
  const t0 = 2_000_000;
  const okFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ items: [{ track: IG_TRACK }] })
  });
  await music.searchMusicInstagram("park song", {
    limit: 5, fetchImpl: okFetch, deps: igDeps({ igNow: () => t0 })
  });
  // Expire the cache, then hit a 429.
  const t1 = t0 + music.IG_CATALOG_CACHE_TTL_MS + 1;
  let calls = 0;
  const limitedFetch = async () => {
    calls += 1;
    return { ok: false, status: 429, text: async () => JSON.stringify({ message: "rate_limit_error" }) };
  };
  const during = await music.searchMusicInstagram("park song", {
    limit: 5, fetchImpl: limitedFetch, deps: igDeps({ igNow: () => t1 })
  });
  assert.equal(calls, 1, "429 stops the endpoint chain immediately");
  assert.equal(during.length, 0);
  assert.equal(music.igCatalogState.parkedUntil, t1 + music.IG_PARK_MS);
  const parked = await music.searchMusicInstagram("park song", {
    limit: 5, fetchImpl: limitedFetch, deps: igDeps({ igNow: () => t1 + 1000 })
  });
  assert.equal(calls, 1, "parked route makes no new request");
  assert.equal(parked.length, 1, "stale cache serves while parked");
});

// ---------- "shudu native gula thakbe" ----------

test("public _effect sends verified native effects, gift alias maps", async () => {
  const cmd = require("../scripts/cmds/effect.js");
  assert.equal(cmd.config.name, "effect");
  assert.equal(cmd.config.role, 0);
  assert.equal(cmd.config.author, "ZK Zihad");
  const sent = [];
  const reactions = [];
  const ctx = {
    api: {
      zkNative: {
        sendTextEffect: async (effect, text, threadID, opts) => {
          sent.push({ effect, text, threadID, opts });
          return { messageID: "mid.fx1", verified: true };
        }
      }
    },
    event: { threadID: "55", messageID: "mid.cmd1", senderID: "1001" },
    args: ["gift", "hello", "world"],
    message: {
      reply: async () => {},
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    getLang: (key) => key
  };
  await cmd.onStart(ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].effect, "gift_wrap");
  assert.equal(sent[0].text, "hello world");
  assert.equal(sent[0].threadID, "55");
  assert.deepEqual(reactions, ["✅"]);
});

test("public _effect failure is a ❌ reaction only, no error text", async () => {
  const cmd = require("../scripts/cmds/effect.js");
  const replies = [];
  const reactions = [];
  const ctx = {
    api: {
      zkNative: {
        sendTextEffect: async () => { throw Object.assign(new Error("boom"), { code: "X" }); }
      }
    },
    event: { threadID: "55", messageID: "mid.cmd2", senderID: "1001" },
    args: ["fire", "hi"],
    message: {
      reply: async (text) => { replies.push(text); },
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    getLang: (key) => key
  };
  await cmd.onStart(ctx);
  assert.deepEqual(reactions, ["❌"]);
  assert.deepEqual(replies, []);
});

test("public _effect never offers candidate effects", async () => {
  const cmd = require("../scripts/cmds/effect.js");
  const replies = [];
  let sent = 0;
  const ctx = {
    api: { zkNative: { sendTextEffect: async () => { sent += 1; return { messageID: "x" }; } } },
    event: { threadID: "55", messageID: "mid.cmd3", senderID: "1001" },
    args: ["magic", "sparkle"],
    message: { reply: async (text) => { replies.push(text); }, reaction: async () => {} },
    getLang: (key) => key
  };
  await cmd.onStart(ctx);
  assert.equal(sent, 0);
  assert.equal(replies.length, 1); // usage only
});

test("avatar power-ups carry the live-render-failed mark", () => {
  const { listAvatarPowerUps } = require("../fb-chat-api/src/zkTextEffects.js");
  const powers = listAvatarPowerUps();
  assert.equal(powers.length, 4);
  for (const p of powers) {
    assert.equal(p.verified, false);
    assert.match(String(p.liveRenderFailed), /2026-12-21 09:49/);
  }
});

test("compositing avatar send is off by default", async () => {
  const { createAvatarEffect } = require("../fb-chat-api/fca-zk/avatarEffect.js");
  const core = createAvatarEffect({}, null, null, {}, {
    getCurrentUserID: () => "42",
    getUserInfo: async () => ({ 42: { profilePicture: "https://example.invalid/p.jpg" } }),
    log: () => {}
  });
  await assert.rejects(
    core.sendAvatarEffect("laugh", "55", { text: "haha" }),
    (err) => err.code === "ZK_NATIVE_NEEDS_CAPTURE"
  );
});

test("IG search without a session stays unconfigured (null)", async () => {
  resetIgState();
  const prev = process.env.ZK_IG_SESSIONID;
  delete process.env.ZK_IG_SESSIONID;
  try {
    const out = await music.searchMusicInstagram("anything", { deps: {} });
    assert.equal(out, null);
  } finally {
    if (prev != null) process.env.ZK_IG_SESSIONID = prev;
  }
});
