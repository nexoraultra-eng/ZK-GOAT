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
const avatarCreate = require("../fb-chat-api/fca-zk/avatarCreate");

test("v3.0.5 version", () => {
  assert.equal(require("../package.json").version, "3.0.6");
});

// ---------- music: harvested route shapes ----------

test("MW typeahead: harvested doc + variables (FB_NOTES product)", () => {
  const doc = musicEngine.mwMusicDoc({});
  assert.equal(doc.docId, "24439058322365411");
  assert.equal(doc.friendlyName, "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery");
  assert.deepEqual(musicEngine.buildMwMusicVariables("mood off", 5, {}), {
    params: { first: 5, search_text: "mood off" },
    product: "FB_NOTES"
  });
  assert.deepEqual(musicEngine.MW_MUSIC_PRODUCTS, ["FB_NOTES", "MESSENGER", "FB_LASSO_BLUE", "MUSIC_NOTES"]);
});

test("reel library: harvested entrypoint variables", () => {
  const doc = musicEngine.reelLibraryDoc({});
  assert.equal(doc.docId, "28724710223787312");
  assert.deepEqual(musicEngine.buildReelLibraryVariables("saiyaara", 5), {
    fbParams: { caller_id: "www_reels_composer", first: 5, product: "FB_REELS_COMET", search_text: "saiyaara" },
    musicPickerUXImprovementsEnabled: false,
    params: { first: 5, search_text: "saiyaara" },
    useFBEndpoint: true
  });
});

test("reel LASSO variant: FB_LASSO_BLUE + PRE_CAPTURE params", () => {
  const vars = musicEngine.buildReelMusicVariables("x", 5, { actorId: "7", browseSessionId: "s1", variant: "lasso" });
  assert.equal(vars.params.product, "FB_LASSO_BLUE");
  assert.equal(vars.params.music_picker_mode, "PRE_CAPTURE");
  assert.equal(vars.params.creation_tools_actor_id, "7");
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
  assert.deepEqual(seen[0].variables, { params: { first: 5, search_text: "mood off" }, product: "FB_NOTES" });
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=mw-fb_notes tracks=2")));
});

test("searchMusicFbReel: MW product variants, then reel, lasso, library order", async () => {
  const routes = [];
  const graphql = {
    postGraphql: async (opts) => {
      routes.push(`${opts.docId}:${opts.variables.product || opts.variables.params?.product || (opts.variables.useFBEndpoint ? "LIBRARY" : "?")}`);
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
    "24439058322365411:FB_NOTES",
    "24439058322365411:MESSENGER",
    "24439058322365411:FB_LASSO_BLUE",
    "24439058322365411:MUSIC_NOTES",
    "28390145833987158:CREATOR_STUDIO",
    "29428851906717346:CREATOR_STUDIO",
    "28390145833987158:FB_LASSO_BLUE",
    "29428851906717346:FB_LASSO_BLUE",
    "28724710223787312:LIBRARY"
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
  assert.ok(logs.some((l) => l.includes("route=mw-fb_notes FAIL") && l.includes("class=validation")));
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
  assert.ok(calls < 9, `budget stopped the route set after ${calls} calls`);
});

// ---------- avatar: harvested editor shapes ----------

test("editor docs: harvested current doc ids lead", () => {
  assert.equal(avatarCreate.EDITOR_ROOT_DOC_IDS[0], "24758791783821166");
  const style2 = avatarCreate.CHOICES_QUERIES.find((q) => q.friendlyName === "useAvatarEditorChoicesStyle2QueryRootQuery");
  const category = avatarCreate.CHOICES_QUERIES.find((q) => q.friendlyName === "UseAvatarCategoryChoicesQueriesRootQuery");
  assert.equal(style2.docIds[0], "33917002814612662");
  assert.equal(category.docIds[0], "26761160003495598");
});

test("editor root variables: entryPoint variants for 1675012", () => {
  // v3.0.6: harvested enum values, never null
  assert.deepEqual(avatarCreate.buildEditorRootVariables("NEWS_FEED"), {
    entryPoint: "NEWS_FEED",
    npcID: null,
    postID: null
  });
  assert.deepEqual(avatarCreate.EDITOR_ENTRY_POINTS, ["NEWS_FEED", "SELF_PROFILE", "CHAT_STICKER_TRAY"]);
});

test("graphqlErrorInfo: code + 200-char message; 1675012 is a variable error", () => {
  const err = new Error("x".repeat(300));
  err.fbErrors = [{ code: 1675012, message: "Variable $entryPoint is required" }];
  const info = avatarCreate.graphqlErrorInfo(err);
  assert.equal(info.code, 1675012);
  assert.ok(info.message.includes("entryPoint"));
  assert.equal(avatarCreate.isVariableError(info), true);
  const parsedInfo = avatarCreate.graphqlErrorInfo({ errors: [{ code: 1675012, message: "bad variable" }] });
  assert.equal(avatarCreate.isVariableError(parsedInfo), true);
  assert.equal(avatarCreate.isVariableError({ code: 1357001, message: "checkpoint" }), false);
});

test("harvestEditorCategories: grouping + entry_key pairs from root response", () => {
  const root = {
    data: {
      avatar_editor_info: {
        categories: [
          { grouping: "HAIR", entry_key: "hair_style", id: "c1" },
          { grouping: "FACE", entry_key: "face_shape", id: "c2" },
          { grouping: "HAIR", entry_key: "hair_style", id: "c1" }
        ]
      }
    }
  };
  const categories = avatarCreate.harvestEditorCategories(root);
  assert.equal(categories.length, 2);
  assert.deepEqual(categories[0], { entryKey: "hair_style", grouping: "HAIR", id: "c1" });
});

test("choices variables: harvested Style2 + Category shapes", () => {
  const input = avatarCreate.buildChoicesInput(
    { entryKey: "hair_style", grouping: "HAIR" },
    [{ entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" }],
    { avatarSessionId: "sess-1" }
  );
  // v3.0.6: toDynamicConfig entry shape carries entry_value: null
  assert.deepEqual(input, {
    avatar_config_entries: [{ entry_key: "skin_tone", entry_value: null, serialized_entry_value: "FLOAT_RANGE:float:0.5" }],
    avatar_session_id: "sess-1",
    render_style: "MANNEQUIN",
    surface_type: "WEB",
    entry_path: "hair_style"
  });
  assert.deepEqual(avatarCreate.buildChoicesVariables("style2", input), {
    count: 24,
    cursor: null,
    input,
    is_color_category: false,
    is_style_2_illustration_category: false,
    request_preview_image: true
  });
  assert.deepEqual(avatarCreate.buildChoicesVariables("category", input), { after: null, first: 24, input });
});

test("fetchEditorDefaults: root categories drive per-category choices; entries harvested", async () => {
  const seen = [];
  const postGraphql = async (opts) => {
    seen.push(opts);
    if (opts.friendlyName === "CometAvatarEditorRootQuery") {
      return {
        data: {
          avatar_editor_info: {
            categories: [{ grouping: "HAIR", entry_key: "hair_style", id: "c1" }],
            config: [{ entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" }]
          }
        }
      };
    }
    if (opts.friendlyName === "useAvatarEditorChoicesStyle2QueryRootQuery") {
      return { data: { choices: [{ entry_key: "hair_style", serialized_entry_value: "hair:asset:id:12345" }] } };
    }
    return { data: {} };
  };
  const creator = avatarCreate.createAvatarCreator({
    postGraphql,
    getCurrentUserID: () => "61597770214321",
    log: () => {}
  });
  const { entries, categories } = await creator.fetchEditorDefaults({ avatarSessionId: "sess-1" });
  assert.equal(categories.length, 1);
  const keys = entries.map((e) => e.entry_key).sort();
  assert.deepEqual(keys, ["hair_style", "skin_tone"]);
  const style2Call = seen.find((s) => s.friendlyName === "useAvatarEditorChoicesStyle2QueryRootQuery");
  assert.equal(style2Call.docId, "33917002814612662");
  assert.equal(style2Call.variables.count, 24);
  assert.equal(style2Call.variables.input.entry_path, "hair_style");
  assert.equal(style2Call.variables.input.render_style, "MANNEQUIN");
  const rootCall = seen.find((s) => s.friendlyName === "CometAvatarEditorRootQuery");
  assert.equal(rootCall.docId, "24758791783821166");
  assert.deepEqual(rootCall.variables, { entryPoint: "NEWS_FEED", npcID: null, postID: null });
});

test("fetchEditorDefaults: 1675012 on root advances the entryPoint variant", async () => {
  const rootVariables = [];
  const postGraphql = async (opts) => {
    if (opts.friendlyName === "CometAvatarEditorRootQuery") {
      rootVariables.push(opts.variables.entryPoint);
      if (opts.variables.entryPoint === "NEWS_FEED") {
        const err = new Error("Variable validation failed");
        err.fbErrors = [{ code: 1675012, message: "noncoercible_variable_value" }];
        throw err;
      }
      return { data: { avatar_editor_info: { categories: [] } } };
    }
    return { data: {} };
  };
  const logs = [];
  const creator = avatarCreate.createAvatarCreator({
    postGraphql,
    getCurrentUserID: () => "1",
    log: (l) => logs.push(l)
  });
  await creator.fetchEditorDefaults({ avatarSessionId: "sess-1" });
  assert.deepEqual(rootVariables, ["NEWS_FEED", "SELF_PROFILE"]);
  assert.ok(logs.some((l) => l.includes("fbCode=1675012") && l.includes("noncoercible_variable_value")));
});

test("fetchEditorDefaults: no categories -> input fallbacks still run", async () => {
  const style2Inputs = [];
  const postGraphql = async (opts) => {
    if (opts.friendlyName === "useAvatarEditorChoicesStyle2QueryRootQuery") {
      style2Inputs.push(opts.variables.input);
      return { data: { choices: [{ entry_key: "hair_style", serialized_entry_value: "hair:asset:id:9" }] } };
    }
    return { data: {} };
  };
  const creator = avatarCreate.createAvatarCreator({
    postGraphql,
    getCurrentUserID: () => "1",
    log: () => {}
  });
  const { entries } = await creator.fetchEditorDefaults({ avatarSessionId: "sess-1" });
  // v3.0.6: fallback entry_path candidates, entry_path always present
  assert.equal(style2Inputs.length, 5);
  assert.equal(style2Inputs[0].entry_path, "SKIN_TONE");
  assert.equal(style2Inputs[1].entry_path, "HAIR");
  assert.ok(entries.some((e) => e.entry_key === "hair_style"));
});
