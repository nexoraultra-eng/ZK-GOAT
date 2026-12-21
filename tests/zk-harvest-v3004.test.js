"use strict";

// v3.0.4: harvested Meta codes (FB web btarchive rev
// 1051761901, verified snippets 2026-12-21).
// Music: ReelComposerAudioSearchResultsContainerFBQuery
// (doc 28390145833987158, fb_music_picker_container) +
// ReelComposerAudioSearchResultsContainerQuery (doc
// 29428851906717346, music_picker_container) with the
// $params variables shape; display_id = XMA candidate
// #1, song_id #2 (ZK_FB_XMA_ID_FIELD flip); reel route
// runs before EAAD/IG, env doc capture outranks it.
// Avatar: Style2 save variables fixed to the harvested
// save_mutation_input shape (doc 9099431110162141).

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

test("v3.0.4 version", () => {
  assert.equal(require("../package.json").version, "3.1.0");
});

// ---------- reel music: variables + extraction ----------

const reelFbPayload = {
  data: {
    fb_music_picker_container: {
      items: [
        {
          item: {
            display_id: "587784541076604",
            song_id: "112233445566778",
            display_title: { text: "Mood Off" },
            display_subtitle: { text: "K.Freshh" },
            display_image: { uri: "https://img.example/mood-off.jpg" },
            progressive_download: [{ url: "https://audio.example/mood-off.m4a" }],
            duration_in_ms: 214000,
            tags: [{ name: "mood" }, { name: "sad" }]
          }
        },
        {
          item: {
            display_id: "587784541076604",
            song_id: "112233445566778",
            display_title: { text: "Mood Off" },
            display_subtitle: { text: "K.Freshh" }
          }
        },
        { item: { display_title: { text: "No Ids" } } }
      ]
    }
  }
};

const reelPayload = {
  data: {
    music_picker_container: {
      items: [{
        item: {
          display_id: "998877665544332",
          song_id: "776655443322110",
          display_title: { text: "Saiyaara" },
          display_subtitle: { text: "Tanishk Bagchi" },
          duration_in_ms: 371000
        }
      }]
    }
  }
};

const itunesPayload = {
  results: [{
    trackId: 42,
    trackName: "Mood Off",
    artistName: "K.Freshh",
    artworkUrl100: "https://img.example/100x100bb.jpg",
    previewUrl: "https://audio.example/itunes.m4a",
    trackTimeMillis: 214000
  }]
};

function itunesResponse() {
  return { ok: true, status: 200, json: async () => itunesPayload, text: async () => JSON.stringify(itunesPayload) };
}

test("REEL_MUSIC_DOCS carry the harvested doc ids + friendly names", () => {
  assert.deepEqual(
    musicEngine.REEL_MUSIC_DOCS.map((d) => [d.docId, d.friendlyName, d.container]),
    [
      ["28390145833987158", "ReelComposerAudioSearchResultsContainerFBQuery", "fb_music_picker_container"],
      ["29428851906717346", "ReelComposerAudioSearchResultsContainerQuery", "music_picker_container"]
    ]
  );
  const overridden = musicEngine.reelMusicDocs({ reelFbDocId: "111" });
  assert.equal(overridden[0].docId, "111");
  assert.equal(overridden[1].docId, "29428851906717346");
});

test("buildReelMusicVariables matches the harvested $params shape", () => {
  const variables = musicEngine.buildReelMusicVariables("mood off", 5, {
    actorId: "61597770214321",
    browseSessionId: "browse-1"
  });
  assert.deepEqual(variables, {
    params: {
      first: 20,
      creation_tools_actor_id: "61597770214321",
      product: "CREATOR_STUDIO",
      search_text: "mood off",
      browse_session_id: "browse-1",
      caller_id: "www_cpx_reel_composer"
    }
  });
  const minted = musicEngine.buildReelMusicVariables("x", 5, { actorId: "1" });
  assert.ok(minted.params.browse_session_id.length > 0);
});

test("extractReelTracks parses fb_music_picker_container items (deduped, id-less skipped)", () => {
  const tracks = musicEngine.extractReelTracks(reelFbPayload, 5);
  assert.equal(tracks.length, 1);
  const t = tracks[0];
  assert.equal(t.source, "facebook");
  assert.equal(t.displayId, "587784541076604");
  assert.equal(t.fbSongId, "112233445566778");
  assert.equal(t.audioAssetId, "587784541076604");
  assert.equal(t.fbMusicId, "587784541076604");
  assert.equal(t.title, "Mood Off");
  assert.equal(t.artist, "K.Freshh");
  assert.equal(t.coverUrl, "https://img.example/mood-off.jpg");
  assert.equal(t.previewUrl, "https://audio.example/mood-off.m4a");
  assert.equal(t.durationMs, 214000);
  assert.deepEqual(t.tags, ["mood", "sad"]);
  assert.equal(t.verified, false);
  assert.equal(musicEngine.hasNativeMusicIds(t), true);
});

test("extractReelTracks parses music_picker_container too", () => {
  const tracks = musicEngine.extractReelTracks(reelPayload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].displayId, "998877665544332");
  assert.equal(tracks[0].title, "Saiyaara");
  assert.deepEqual(musicEngine.extractReelTracks({ data: {} }, 5), []);
  assert.deepEqual(musicEngine.extractReelTracks(null, 5), []);
});

test("fbXmaIdField flip: display default, song flips the send id", () => {
  const [track] = musicEngine.extractReelTracks(reelFbPayload, 5);
  assert.equal(musicEngine.fbXmaIdField({}), "display");
  assert.equal(musicEngine.fbXmaIdField({ fbXmaIdField: "song" }), "song");
  assert.equal(musicEngine.fbXmaIdOf(track, {}), "587784541076604");
  assert.equal(musicEngine.fbXmaIdOf(track, { fbXmaIdField: "song" }), "112233445566778");
  assert.equal(musicEngine.xmaAudioIdOf(track, {}), "587784541076604");
  assert.equal(musicEngine.xmaAudioIdOf(track, { fbXmaIdField: "song" }), "112233445566778");

  const displayPayload = musicEngine.buildMusicLsPayload(track, "111", { sendType: 2, otid: "9", idKind: "audio" });
  assert.equal(displayPayload.sticker_id, "587784541076604");
  const songPayload = musicEngine.buildMusicLsPayload(track, "111", { sendType: 2, otid: "9", idKind: "audio", fbXmaIdField: "song" });
  assert.equal(songPayload.sticker_id, "112233445566778");
  const mediaPayload = musicEngine.buildMusicLsPayload(track, "111", { sendType: 3, otid: "9", fbXmaIdField: "song" });
  assert.deepEqual(mediaPayload.attachment_fbids, ["112233445566778"]);

  const attempts = musicEngine.buildNativeMusicTasks(track, "111", { fbXmaIdField: "song" });
  const stickerIds = attempts.map((a) => JSON.parse(a.lsTaskOpts.tasks[0].payload).sticker_id).filter(Boolean);
  assert.ok(stickerIds.includes("112233445566778"));
  assert.ok(!stickerIds.includes("587784541076604"));
});

test("searchMusicFbReel: FB doc wins after MW misses, variables carry the bot UID, log line named", async () => {
  const seen = [];
  const logs = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      // v3.0.5: MW typeahead routes run first; answer
      // them empty so the reel FB doc wins.
      if (opts.docId === "24439058322365411") return { data: { xfb_music_picker_connection_container: { items: { edges: [] } } } };
      return reelFbPayload;
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("mood off", {
    limit: 5,
    graphql,
    deps: {},
    log: (l) => logs.push(l),
    actorId: "61597770214321"
  });
  assert.equal(tracks.length, 1);
  assert.equal(seen.length, 7); // 5 MW products + stories + reel FB doc
  assert.equal(seen[0].docId, "24439058322365411");
  assert.equal(seen[0].variables.product, "MSGR_DIRECT_MUSIC_STICKER");
  assert.equal(seen[5].docId, "23943555345255534"); // stories selector
  const reelCall = seen[6];
  assert.equal(reelCall.docId, "28390145833987158");
  assert.equal(reelCall.friendlyName, "ReelComposerAudioSearchResultsContainerFBQuery");
  assert.equal(reelCall.variables.params.creation_tools_actor_id, "61597770214321");
  assert.equal(reelCall.variables.params.search_text, "mood off");
  assert.equal(reelCall.variables.params.product, "CREATOR_STUDIO");
  assert.equal(reelCall.variables.params.caller_id, "www_cpx_reel_composer");
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=fb-reel tracks=1")));
});

test("searchMusicFbReel: empty FB container falls to the plain reel doc", async () => {
  const seen = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return opts.docId === "28390145833987158" ? { data: { fb_music_picker_container: { items: [] } } } : reelPayload;
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("saiyaara", {
    limit: 5,
    graphql,
    deps: {},
    log: () => {},
    actorId: "1"
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].displayId, "998877665544332");
  // v3.0.10: 5 MW products + stories (reel payload
  // parses to 0 MW tracks), then FB reel empty, then
  // plain reel.
  assert.deepEqual(seen.map((s) => s.docId), [
    "24439058322365411", "24439058322365411", "24439058322365411", "24439058322365411", "24439058322365411",
    "23943555345255534",
    "28390145833987158", "29428851906717346"
  ]);
  assert.equal(seen[6].variables.params.browse_session_id, seen[7].variables.params.browse_session_id);
  // v3.0.10: caller_id rides only the FB-endpoint params.
  assert.equal(seen[6].variables.params.caller_id, "www_cpx_reel_composer");
  assert.equal(seen[7].variables.params.caller_id, undefined);
});

test("searchMusicFbReel: doc rejection tries the sibling; session-dead throws", async () => {
  const graphql = {
    postGraphql: async (opts) => {
      if (opts.docId === "28390145833987158") throw new Error("Incorrect Query");
      return reelPayload;
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("saiyaara", { limit: 5, graphql, deps: {}, log: () => {}, actorId: "1" });
  assert.equal(tracks.length, 1);

  const authErr = new Error("checkpoint");
  authErr.zkErrorClass = "checkpoint";
  await assert.rejects(
    musicEngine.searchMusicFbReel("x", {
      limit: 5,
      graphql: { postGraphql: async () => { throw authErr; } },
      deps: {},
      log: () => {},
      actorId: "1"
    }),
    (err) => err.zkErrorClass === "checkpoint"
  );
  assert.deepEqual(await musicEngine.searchMusicFbReel("x", { graphql: null }), []);
});

// ---------- reel music: search integration ----------

test("searchMusic: reel route wins first (facebook source, native ids, no IG/EAAD)", async () => {
  const seen = [];
  const logs = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return reelFbPayload;
    }
  };
  const music = musicEngine.createMusic({ userID: "61597770214321" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    log: (l) => logs.push(l),
    searchGraceMs: 500
  });
  const result = await music.searchMusic("mood off", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].displayId, "587784541076604");
  assert.equal(result.tracks[0].fbSongId, "112233445566778");
  // v3.0.5: MW routes first (reel payload = 0 MW
  // tracks), then the reel FB doc wins.
  assert.equal(seen[0].docId, "24439058322365411");
  const reelCall = seen.find((s) => s.docId === "28390145833987158");
  assert.ok(reelCall);
  assert.equal(reelCall.variables.params.creation_tools_actor_id, "61597770214321");
  assert.ok(logs.some((l) => l.includes("[ZK Music] fb-picker-search route=fb-reel tracks=1")));
  assert.ok(logs.some((l) => l.includes("search done") && l.includes("source=facebook")));
});

test("searchMusic: reel failure falls through to iTunes", async () => {
  const logs = [];
  const graphql = { postGraphql: async () => { throw new Error("Incorrect Query"); } };
  const music = musicEngine.createMusic({ userID: "1" }, null, graphql, null, {
    fetchImpl: async () => itunesResponse(),
    log: (l) => logs.push(l),
    searchGraceMs: 500
  });
  const result = await music.searchMusic("mood off", { limit: 5 });
  assert.equal(result.source, "itunes");
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=mw-msgr_direct_music_sticker FAIL")));
});

// ---------- avatar: harvested save shape ----------

const ENTRIES = [
  { entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" },
  { entry_key: "hair_style", serialized_entry_value: "hair:asset:id:12345" }
];
// v3.0.7: wire shape adds entry_value: null
const WIRE_ENTRIES = ENTRIES.map((e) => ({ entry_key: e.entry_key, entry_value: null, serialized_entry_value: e.serialized_entry_value }));

