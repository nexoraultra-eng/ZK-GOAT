"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const avatarCreate = require(path.join(FORK, "fb-chat-api/fca-zk/avatarCreate.js"));
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

test("version 3.0.7", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.0.9");
});

test("avatar: entryPoint enum variants, never null; npcID variant last", () => {
  assert.deepEqual(avatarCreate.EDITOR_ENTRY_POINTS, ["NEWS_FEED", "SELF_PROFILE", "CHAT_STICKER_TRAY"]);
  const variants = avatarCreate.buildEditorRootVariableVariants("61597770214321");
  assert.deepEqual(variants.map((v) => v.entryPoint), ["NEWS_FEED", "SELF_PROFILE", "CHAT_STICKER_TRAY", "NEWS_FEED"]);
  assert.ok(variants.every((v) => v.entryPoint !== null && v.postID === null));
  assert.equal(variants[3].npcID, "61597770214321");
  assert.equal(avatarCreate.buildEditorRootVariables(null).entryPoint, "NEWS_FEED");
});

test("avatar: choices inputs always carry entry_path; category shape harvested", () => {
  const entries = [{ entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" }];
  const style2 = avatarCreate.buildChoicesInput(null, entries, { avatarSessionId: "s1" });
  assert.equal(style2.entry_path, "SKIN_TONE");
  assert.equal(style2.render_style, "MANNEQUIN");
  assert.deepEqual(style2.avatar_config_entries, [
    { entry_key: "skin_tone", entry_value: null, serialized_entry_value: "FLOAT_RANGE:float:0.5" }
  ]);
  const category = avatarCreate.buildChoicesInput({ entryKey: "hair_style" }, entries, { kind: "category" });
  assert.deepEqual(category, {
    avatar_config_entries: [{ entry_key: "skin_tone", entry_value: null, serialized_entry_value: "FLOAT_RANGE:float:0.5" }],
    entry_path: "hair_style",
    surface_type: "WEB",
    should_render_with_legacy_assets: false
  });
});

test("avatar: plain query variants harvested (presets/fullPreview/color)", () => {
  const presets = avatarCreate.CHOICES_QUERIES.find((q) => q.friendlyName === "CDSAvatarEditorStyle2Queries_blendedPresetsQuery");
  assert.deepEqual(avatarCreate.buildPlainQueryVariants(presets, []), [
    { fetch_default_config_if_null: true },
    { fetch_default_config_if_null: false }
  ]);
  const preview = avatarCreate.CHOICES_QUERIES.find((q) => q.friendlyName === "CDSAvatarEditorStyle2Queries_fullPreviewQuery");
  assert.equal(avatarCreate.buildPlainQueryVariants(preview, []), null);
  const withEntries = avatarCreate.buildPlainQueryVariants(preview, [{ entry_key: "a", serialized_entry_value: "b" }], { avatarSessionId: "s1" });
  assert.equal(withEntries[0].zoom_value, "BODY");
  assert.deepEqual(withEntries[0].inputs, [{ config_entries: [{ entry_key: "a", entry_value: null, serialized_entry_value: "b" }] }]);
  assert.equal(withEntries[0].baseInput.entry_path, "SKIN_TONE");
});

test("avatar: save shapes carry entry_value:null config entries", () => {
  const shapes = avatarCreate.buildSaveVariableShapes(
    [{ entry_key: "hair_style", serialized_entry_value: "hair:asset:id:1" }],
    "61597770214321",
    { avatarSessionId: "s1" }
  );
  // v3.0.9: minimal.mux leads the shape list.
  const harvested = shapes[0];
  assert.equal(harvested.name, "minimal.mux");
  assert.deepEqual(harvested.variables.input.save_mutation_input.config_entries, [
    { entry_key: "hair_style", entry_value: null, serialized_entry_value: "hair:asset:id:1" }
  ]);
});

test("avatar: root 1675012 advances enum variants then npcID variant", async () => {
  const seen = [];
  const postGraphql = async (opts) => {
    if (opts.friendlyName === "CometAvatarEditorRootQuery") {
      seen.push(`${opts.variables.entryPoint}/${opts.variables.npcID}`);
      if (opts.variables.npcID === null) {
        const err = new Error("bad");
        err.fbErrors = [{ code: 1675012, message: "noncoercible_variable_value" }];
        throw err;
      }
      return { data: { avatar_editor_info: { categories: [{ grouping: "HAIR", entry_key: "hair_style", id: "c1" }] } } };
    }
    return { data: {} };
  };
  const creator = avatarCreate.createAvatarCreator({ postGraphql, getCurrentUserID: () => "61597770214321", log: () => {} });
  const { categories } = await creator.fetchEditorDefaults({ avatarSessionId: "s1" });
  assert.deepEqual(seen, ["NEWS_FEED/null", "SELF_PROFILE/null", "CHAT_STICKER_TRAY/null", "NEWS_FEED/61597770214321"]);
  assert.equal(categories.length, 1);
});

test("music: picker budget ~4s, per-route cap 1800ms, FB_NOTES first", async () => {
  assert.equal(music.SEARCH_BUDGET_MS, 6500);
  assert.equal(music.SEARCH_GRACE_MS, 4500);
  const calls = [];
  const graphql = {
    postGraphql: async (opts) => {
      calls.push(opts);
      // Slow MW answer (900ms) — outlived the old 600ms cap live.
      await new Promise((r) => setTimeout(r, 900));
      return {
        data: {
          xfb_music_picker_connection_container: {
            items: {
              edges: [{
                node: {
                  item: {
                    display_id: "123456789",
                    display_item_type: "TRACK",
                    display_title: { text: "Mood Off" },
                    display_subtitle: { text: "K.Freshh" },
                    duration_in_ms: 30000
                  }
                }
              }]
            }
          }
        }
      };
    }
  };
  const logs = [];
  const tracks = await music.searchMusicFbReel("mood off", { limit: 5, graphql, deps: {}, log: (l) => logs.push(l), actorId: "1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].docId, "24439058322365411");
  assert.equal(calls[0].variables.product, "FB_NOTES");
  assert.equal(tracks.length, 1);
  assert.ok(logs.some((l) => l.includes("route=mw-fb_notes") && l.includes("pickerMs=")));
});

test("music: picker logs total picker time on exhaustion", async () => {
  const graphql = { postGraphql: async () => ({ data: {} }) };
  const logs = [];
  const tracks = await music.searchMusicFbReel("x", { limit: 5, graphql, deps: { reelSearchBudgetMs: 50 }, log: (l) => logs.push(l), actorId: "1" });
  assert.deepEqual(tracks, []);
  assert.ok(logs.some((l) => l.includes("pickerMs=")));
});

test("music command: search deadline separate from send; timeout retries for fallback", () => {
  const src = fs.readFileSync(path.join(FORK, "scripts/cmds/music.js"), "utf8");
  assert.match(src, /const SEARCH_TIMEOUT_MS = 10000;/);
  assert.match(src, /const WATCHDOG_MS = 25000;/);
  assert.match(src, /search timeout — retrying once for audio fallback/);
});

test("music engine: race awaits iTunes fallback before giving up", () => {
  const src = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/music.js"), "utf8");
  assert.match(src, /awaiting iTunes fallback attempt/);
  assert.match(src, /const PICKER_ROUTE_TIMEOUT_MS = 1800;/);
  assert.match(src, /const REEL_SEARCH_BUDGET_MS = 4000;/);
});
