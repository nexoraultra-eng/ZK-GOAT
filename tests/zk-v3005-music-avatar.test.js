"use strict";

// v3.0.5: live-failure fixes (2026-12-21).
// Music: the CREATOR_STUDIO reel params answered
// tracks=0 live, so the FB picker route set now
// leads with Messenger's MW music-note typeahead
// (harvested variables {params:{first,search_text},
// product:"FB_NOTES"}), then reel docs, reel
// FB_LASSO_BLUE/PRE_CAPTURE params, and the reel
// music-library doc — each route logging tracks +
// first error class inside a ~2.5s budget.
// Avatar: editor queries answered fbCode 1675012
// with stale docs + empty variables; docs and
// variable shapes are now the harvested ones
// (EditorRoot entryPoint variants, per-category
// choices inputs), with GraphQL error text logged.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/fca-zk/music");

test("v3.0.5 version", () => {
  assert.equal(require("../package.json").version, "3.1.0");
});

// ---------- music: harvested route shapes ----------

test("MW typeahead: harvested doc + variables (Messenger sticker products lead)", () => {
  const doc = musicEngine.mwMusicDoc({});
  assert.equal(doc.docId, "24439058322365411");
  assert.equal(doc.friendlyName, "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery");
  // v3.0.10: first:20 (harvested data-source limit);
  // the Messenger sticker product leads — the old
  // "MESSENGER"/"MUSIC_NOTES" values are not in the
  // harvested AudioLibraryProduct enum and answered
  // noncoercible_variable_value live.
  assert.deepEqual(musicEngine.buildMwMusicVariables("mood off", 5, {}), {
    params: { first: 20, search_text: "mood off" },
    product: "MSGR_DIRECT_MUSIC_STICKER"
  });
  assert.deepEqual(musicEngine.buildMwMusicVariables("mood off", 5, { product: "FB_NOTES" }), {
    params: { first: 20, search_text: "mood off" },
    product: "FB_NOTES"
  });
  assert.deepEqual(musicEngine.MW_MUSIC_PRODUCTS, [
    "MSGR_DIRECT_MUSIC_STICKER",
    "FB_MUSIC_STICKER_MSGR_SEND_MIXTAPE_CONNECTION_HUB",
    "FB_NOTES",
    "MSGR_NOTES",
    "FB_LASSO_BLUE"
  ]);
});

test("reel library: harvested entrypoint variables", () => {
  const doc = musicEngine.reelLibraryDoc({});
  assert.equal(doc.docId, "28724710223787312");
  // v3.0.10: harvested entrypoint first:10; both
  // endpoint values are tried (justknob 5583 gates
  // the web choice).
  assert.deepEqual(musicEngine.buildReelLibraryVariables("saiyaara", 5), {
    fbParams: { caller_id: "www_reels_composer", first: 10, product: "FB_REELS_COMET", search_text: "saiyaara" },
    musicPickerUXImprovementsEnabled: false,
    params: { first: 10, search_text: "saiyaara" },
    useFBEndpoint: true
  });
  assert.equal(musicEngine.buildReelLibraryVariables("saiyaara", 5, { useFBEndpoint: false }).useFBEndpoint, false);
});

test("reel LASSO variant: harvested dashboard literal shape", () => {
  const vars = musicEngine.buildReelMusicVariables("x", 5, { actorId: "7", browseSessionId: "s1", variant: "lasso" });
  assert.equal(vars.params.product, "FB_LASSO_BLUE");
  assert.equal(vars.params.music_picker_mode, "PRE_CAPTURE");
  // v3.0.10: the harvested FB_LASSO_BLUE call is the
  // professional-dashboard literal — dashboard caller,
  // no creation_tools_actor_id (the creator-actor mix
  // field_exception'd on the FB doc live).
  assert.equal(vars.params.caller_id, "www_professional_dashboard");
  assert.equal(vars.params.creation_tools_actor_id, undefined);
});

const mwPayload = {
  data: {
    xfb_music_picker_connection_container: {
      items: {
        edges: [
          {
            node: {
              item: { display_item_type: "TAG", display_title: { text: "Trending" } },
              sub_items: [
                {
                  display_id: "111222333444555",
                  song_id: "999888777666555",
                  display_title: { text: "Mood Off" },
                  display_subtitle: { text: "K.Freshh" },
                  display_image: { uri: "https://img.example/cover.jpg" },
                  progressive_download: [{ url: "https://cdn.example/preview.mp3" }],
                  duration_in_ms: 30000
                }
              ]
            }
          },
          {
            node: {
              item: {
                display_item_type: "TRACK",
                display_id: "222333444555666",
                song_id: "888777666555444",
                display_title: { text: "It's You" },
                display_subtitle: { text: "Ali Gatie" },
                display_image: { uri: "https://img.example/2.jpg" },
                progressive_download: [{ url: "https://cdn.example/2.mp3" }],
                duration_in_ms: 30000
              },
              sub_items: []
            }
          }
        ]
      }
    }
  }
};

test("extractMwTracks: TAG sub_items + TRACK items parse with native ids", () => {
  const tracks = musicEngine.extractMwTracks(mwPayload, 5);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].title, "Mood Off");
  assert.equal(tracks[0].displayId, "111222333444555");
  assert.equal(tracks[0].fbSongId, "999888777666555");
  assert.equal(tracks[0].source, "facebook");
  assert.equal(tracks[1].displayId, "222333444555666");
  assert.deepEqual(musicEngine.extractMwTracks({ data: {} }, 5), []);
  assert.deepEqual(musicEngine.extractMwTracks(null, 5), []);
});

test("searchMusicFbReel: MW route wins first with harvested variables", async () => {
  const seen = [];
  const logs = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return mwPayload;
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("mood off", {
    limit: 5,
    graphql,
    deps: {},
    log: (l) => logs.push(l),
    actorId: "1"
  });
  assert.equal(tracks.length, 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].docId, "24439058322365411");
  assert.deepEqual(seen[0].variables, { params: { first: 20, search_text: "mood off" }, product: "MSGR_DIRECT_MUSIC_STICKER" });
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=mw-msgr_direct_music_sticker tracks=2")));
});

test("searchMusicFbReel: MW product variants, then reel, lasso, library order", async () => {
  const routes = [];
  const graphql = {
    postGraphql: async (opts) => {
      routes.push(`${opts.docId}:${opts.variables.product || opts.variables.params?.product || (opts.variables.useFBEndpoint ? "LIBRARY" : "LIBRARY-PLAIN")}`);
      return { data: {} };
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("x", {
    limit: 5,
    graphql,
    deps: {},
    log: () => {},
    actorId: "1"
  });
  assert.deepEqual(tracks, []);
  assert.deepEqual(routes, [
    "24439058322365411:MSGR_DIRECT_MUSIC_STICKER",
    "24439058322365411:FB_MUSIC_STICKER_MSGR_SEND_MIXTAPE_CONNECTION_HUB",
    "24439058322365411:FB_NOTES",
    "24439058322365411:MSGR_NOTES",
    "24439058322365411:FB_LASSO_BLUE",
    "23943555345255534:FB_CAMERA",
    "28390145833987158:CREATOR_STUDIO",
    "29428851906717346:CREATOR_STUDIO",
    "28390145833987158:FB_LASSO_BLUE",
    "29428851906717346:FB_LASSO_BLUE",
    "28724710223787312:LIBRARY",
    "28724710223787312:LIBRARY-PLAIN"
  ]);
});

test("searchMusicFbReel: route failure logs error class, next route still tried", async () => {
  const logs = [];
  const graphql = {
    postGraphql: async (opts) => {
      if (opts.docId === "24439058322365411") {
        const err = new Error("Incorrect Query");
        err.zkErrorClass = "validation";
        throw err;
      }
      return mwPayload.data ? { data: { fb_music_picker_container: { items: [{ item: mwPayload.data.xfb_music_picker_connection_container.items.edges[0].node.sub_items[0] }] } } } : { data: {} };
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("mood off", {
    limit: 5,
    graphql,
    deps: {},
    log: (l) => logs.push(l),
    actorId: "1"
  });
  assert.equal(tracks.length, 1);
  assert.ok(logs.some((l) => l.includes("route=mw-msgr_direct_music_sticker FAIL") && l.includes("class=validation")));
  assert.ok(logs.some((l) => l.includes("route=fb-reel tracks=1")));
});

test("searchMusicFbReel: budget caps the route set", async () => {
  let calls = 0;
  const graphql = {
    postGraphql: async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { data: {} };
    }
  };
  const tracks = await musicEngine.searchMusicFbReel("x", {
    limit: 5,
    graphql,
    deps: { reelSearchBudgetMs: 100 },
    log: () => {},
    actorId: "1"
  });
  assert.deepEqual(tracks, []);
  assert.ok(calls < 12, `budget stopped the route set after ${calls} calls`);
});

// ---------- avatar: harvested editor shapes ----------

