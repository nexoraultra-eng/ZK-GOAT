"use strict";

// v3.0.7: avatar Style2 save flow variants +
// migration path + pack variable fixes.
// Live state that drove this (2026-12-21):
// EditorRoot works (entries=179, categories=16);
// style2 save 1675012 on all shapes; style1 save
// ok=yes avatar=no; probe hasAvatar=true (legacy
// avatar exists); pack flyout field_exception,
// tab 1675030, tray packs=8 avatarPack=none;
// avatarpower selfie=no.
// Harvested (btarchive rev 1051761901):
// AvatarEditorUserFlow enum drives flow_type;
// save input carries avatar_id +
// should_only_assign_avatar + referrer_surface
// "WEB_"+entryPoint; flyout/tab variables as
// below.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const avatarCreate = require(path.join(FORK, "fb-chat-api/fca-zk/avatarCreate.js"));
const avatarPack = require(path.join(FORK, "fb-chat-api/fca-zk/avatarPack.js"));

const ENTRIES = [
  { entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" },
  { entry_key: "hair_style", serialized_entry_value: "hair:asset:id:12345" }
];

test("version 3.0.7", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.0.9");
});

test("avatar: flow candidates — fresh creation leads STYLE_2_NUX, migration leads MUX", () => {
  assert.deepEqual(avatarCreate.flowTypeCandidates({}), ["STYLE_2_NUX", "MUX", "STYLE_2_RUX", "STYLE_2_MAX_SWITCHING"]);
  assert.deepEqual(
    avatarCreate.flowTypeCandidates({ avatarId: "av-1" }),
    ["MUX", "STYLE_2_MAX_SWITCHING", "STYLE_2_NUX", "STYLE_2_RUX"]
  );
  // A harvested/env value leads and dedupes.
  assert.deepEqual(
    avatarCreate.flowTypeCandidates({ flowType: "STYLE_2_RUX" }),
    ["STYLE_2_RUX", "STYLE_2_NUX", "MUX", "STYLE_2_MAX_SWITCHING"]
  );
  for (const flow of avatarCreate.FLOW_TYPE_VARIANTS) {
    assert.ok(avatarCreate.AVATAR_EDITOR_USER_FLOWS.includes(flow), flow);
  }
});

test("avatar: save shapes carry flow_type, WEB_<entryPoint> referrer, avatar_id migration fields", () => {
  // v3.0.9: the minimal bisection variants lead;
  // the harvested flow shapes follow.
  const fresh = avatarCreate.buildSaveVariableShapes(ENTRIES, "61597770214321", { avatarSessionId: "s1" });
  const lead = fresh[0].variables.input.save_mutation_input;
  assert.equal(fresh[0].name, "minimal.mux");
  assert.equal(lead.flow_type, "MUX");
  assert.equal(lead.raw_logging_data.referrer_surface, "WEB_NEWS_FEED");
  assert.equal(lead.raw_logging_data.referrer_mechanism, "");
  assert.equal(lead.raw_logging_data.surface_type, "WEB");
  assert.equal(lead.is_public, true);
  assert.equal(lead.should_render_with_legacy_assets, false);
  assert.ok(!("should_only_assign_avatar" in lead));
  assert.ok(!("avatar_id" in lead));
  assert.ok(!("client_mutation_id" in lead));
  const freshFlow = fresh.find((s) => s.name === "harvested.flow_style_2_nux");
  assert.equal(freshFlow.variables.input.save_mutation_input.flow_type, "STYLE_2_NUX");
  assert.equal(freshFlow.variables.input.save_mutation_input.should_only_assign_avatar, null);
  assert.equal(freshFlow.variables.input.save_mutation_input.client_mutation_id, "");

  const migration = avatarCreate.buildSaveVariableShapes(ENTRIES, "61597770214321", {
    avatarSessionId: "s1",
    avatarId: "avatar-legacy-7",
    entryPoint: "SELF_PROFILE"
  });
  assert.equal(migration[0].name, "minimal.mux");
  assert.equal(migration[1].name, "minimal.mux_avatar_id");
  assert.equal(migration[1].variables.input.save_mutation_input.avatar_id, "avatar-legacy-7");
  const mux = migration.find((s) => s.name === "harvested.flow_mux").variables.input.save_mutation_input;
  assert.equal(mux.avatar_id, "avatar-legacy-7");
  assert.equal(mux.should_only_assign_avatar, true);
  assert.equal(mux.raw_logging_data.referrer_surface, "WEB_SELF_PROFILE");
  // The MAX_SWITCHING variant carries the convergence key.
  const maxSwitch = migration.find((s) => s.name === "harvested.flow_style_2_max_switching");
  assert.ok(maxSwitch);
  assert.ok("avatar_convergence2_max_push_profiles" in maxSwitch.variables.input.save_mutation_input);
  // No-flow harvested shape + fallbacks stay.
  assert.ok(migration.some((s) => s.name === "harvested.save_mutation_input"));
  assert.ok(migration.some((s) => s.name === "input.config_entries"));
});

test("avatar: save plan leads with minimal variants on the Style2 doc, capped at 10", () => {
  // v3.0.9: minimal bisection variants lead, then
  // the harvested flow shapes; cap raised 8 -> 10.
  const creator = avatarCreate.createAvatarCreator({ postGraphql: async () => ({}), log: () => {} });
  const plan = creator.buildSaveAttemptPlan(ENTRIES, { avatarSessionId: "s1" });
  assert.equal(plan.length, 10);
  assert.deepEqual(
    plan.slice(0, 5).map((s) => s.shape.name),
    ["minimal.mux", "minimal.mux_assign_null", "minimal.style_2_nux", "minimal.mux_ref_empty", "minimal.mux_no_public"]
  );
  assert.ok(plan.slice(0, 5).every((s) => s.style === "style2" && s.docId === "9099431110162141"));
  assert.equal(plan[5].shape.name, "harvested.flow_style_2_nux");
  assert.equal(plan[6].docId, "7552814304811983");
  assert.equal(plan[6].shape.name, "harvested.flow_style_2_nux");
  assert.equal(plan[7].shape.name, "harvested.save_mutation_input");
  assert.equal(plan[8].style, "style1");
  // Migration ordering: avatar_id variant second.
  const migPlan = creator.buildSaveAttemptPlan(ENTRIES, { avatarSessionId: "s1", avatarId: "av-9" });
  assert.equal(migPlan[0].shape.name, "minimal.mux");
  assert.equal(migPlan[1].shape.name, "minimal.mux_avatar_id");
  assert.equal(migPlan[1].shape.variables.input.save_mutation_input.avatar_id, "av-9");
  assert.equal(migPlan[6].shape.name, "harvested.flow_mux");
});

test("avatar: save failures log fbCode + GraphQL error text", async () => {
  const logs = [];
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName }) => {
      if (friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation") {
        const err = new Error("A server error noncoercible_variable_value occured. Check server logs for details.");
        err.fbErrors = [{ code: 1675012, message: "A server error noncoercible_variable_value occured. Check server logs for details." }];
        throw err;
      }
      return { errors: [{ code: 1675012, message: "missing_required_variable_value" }] };
    },
    getCurrentUserID: () => "61597770214321",
    log: (line) => logs.push(line)
  });
  await assert.rejects(() => creator.saveAvatar(ENTRIES, { avatarSessionId: "s1" }), /ZK_AVATAR_CREATE_FAILED|Avatar save failed/);
  const saveLines = logs.filter((l) => l.includes("save style="));
  assert.equal(saveLines.length, 10);
  assert.match(saveLines[0], /shape=minimal\.mux ok=no fbCode=1675012 error=.*noncoercible_variable_value/);
  assert.ok(saveLines.some((l) => /style=style1 .*fbCode=1675012 error=missing_required_variable_value/.test(l)));
});

test("avatar: existing legacy avatar without a pack runs the migration save", async () => {
  const calls = [];
  const logs = [];
  let packCalls = 0;
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName, variables, docId }) => {
      calls.push({ friendlyName, variables, docId });
      if (friendlyName === "CometAvatarEditorRootQuery") {
        return {
          data: {
            viewer: {
              actor: {
                user_avatar: { id: "avatar-legacy-7" },
                avatar_editor: {
                  categories: [{ grouping: "HAIR", entry_key: "hair_style", id: "c1" }],
                  dyn_editor_info: { config_entries: ENTRIES }
                }
              }
            }
          }
        };
      }
      if (friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation") {
        return { data: { save: { user_avatar: { id: "avatar-legacy-7" } } } };
      }
      return { data: {} };
    },
    getCurrentUserID: () => "61597770214321",
    fetchAvatarPack: async () => {
      packCalls += 1;
      if (packCalls === 1) {
        const err = new Error("no pack");
        err.code = "ZK_AVATAR_PACK_NOT_FOUND";
        throw err;
      }
      return { route: "flyout", stickers: [{ id: "9101", label: "Laugh" }] };
    },
    log: (line) => logs.push(line)
  });
  const result = await creator.createAvatarDefault({ avatarSessionId: "s-mig" });
  assert.equal(result.created, true);
  assert.equal(result.alreadyExisted, false);
  assert.equal(result.migrated, true);
  assert.equal(result.avatarId, "avatar-legacy-7");
  assert.equal(result.verified, true);
  // v3.0.9: the minimal.mux variant leads the
  // migration save (no avatar_id member).
  assert.equal(result.save.shape, "minimal.mux");
  const saveCall = calls.find((c) => c.friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation");
  assert.ok(!("avatar_id" in saveCall.variables.input.save_mutation_input));
  assert.equal(saveCall.variables.input.save_mutation_input.flow_type, "MUX");
  assert.ok(logs.some((l) => l.includes("Style2 migration save")));
});

test("avatar: existing avatar WITH stickers still short-circuits", async () => {
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async () => { throw new Error("must not be called"); },
    fetchAvatarPack: async () => ({ route: "flyout", stickers: [{ id: "1", label: "Laugh" }] }),
    log: () => {}
  });
  const result = await creator.createAvatarDefault({});
  assert.equal(result.alreadyExisted, true);
  assert.equal(result.verified, true);
  assert.equal(result.created, false);
});

test("avatar: detectExistingAvatar returns the avatar id", () => {
  const detected = avatarCreate.detectExistingAvatar({
    data: { viewer: { actor: { user_avatar: { id: "av-42" } } } }
  });
  assert.equal(detected.hasAvatar, true);
  assert.equal(detected.avatarId, "av-42");
  assert.equal(avatarCreate.detectExistingAvatar({ data: {} }).avatarId, "");
});

test("pack: flyout/tab variable variants are the harvested shapes", () => {
  const flyout = avatarPack.buildFlyoutVariableVariants();
  assert.deepEqual(flyout[0], { fetchAnimatedStickers: true, height: 128, scale: 2, width: 128 });
  assert.deepEqual(flyout[1], { fetchAnimatedStickers: true, height: 60, scale: 1, width: 60 });
  const tab = avatarPack.buildAvatarTabVariableVariants("61597770214321");
  assert.equal(tab[0].feedbackTargetID, "61597770214321");
  assert.equal(tab[0].fetchAnimatedStickers, true);
  assert.equal(tab[0].stickerInterface, "MESSAGES");
  assert.equal(tab[0].stickerHeight, 128);
  assert.equal(tab[0].scale, 2);
});

test("pack: flyout variant advances on field_exception, empty result logs shape keys", async () => {
  const logs = [];
  const seen = [];
  const fetcher = avatarPack.createAvatarPack({
    postGraphql: async ({ friendlyName, variables }) => {
      seen.push(variables);
      if (friendlyName === "AvatarStickerFlyoutStickerPaginatedSectionQuery" && variables.height === 128) {
        const err = new Error("field_exception");
        err.fbErrors = [{ code: 1675030, message: "field_exception" }];
        throw err;
      }
      return { data: { viewer: { actor: { user_avatar: null } } } };
    },
    getCurrentUserID: () => "61597770214321",
    log: (line) => logs.push(line)
  });
  await assert.rejects(
    () => fetcher.fetchAvatarPack({ routes: ["flyout"] }),
    (err) => err.code === "ZK_AVATAR_PACK_NOT_FOUND"
  );
  // 128/2 failed on both docs (2 calls each doc pair order:
  // doc0 v0, doc0 v1 ok-empty -> stops) — the 60/1 variant
  // answered, so exactly 2 calls.
  assert.equal(seen.length, 2);
  assert.equal(seen[1].height, 60);
  assert.ok(logs.some((l) => l.includes("fbCode=1675030") && l.includes("field_exception")));
  assert.ok(logs.some((l) => l.includes("flyout stickers=0 shape=") && l.includes("data.viewer.actor.user_avatar:null")));
});

test("pack: tray with no avatar pack logs pack names", async () => {
  const logs = [];
  const fetcher = avatarPack.createAvatarPack({
    postGraphql: async ({ friendlyName }) => {
      if (friendlyName === "CometStickerPickerCardQuery") {
        return {
          data: {
            picker_plugins: {
              sticker_picker: {
                sticker_store: {
                  id: "store-1",
                  tray_packs: {
                    edges: [
                      { node: { id: "p1", name: "Cats" } },
                      { node: { id: "p2", name: "Dogs" } }
                    ]
                  }
                }
              }
            }
          }
        };
      }
      return { data: {} };
    },
    getCurrentUserID: () => "61597770214321",
    log: (line) => logs.push(line)
  });
  await assert.rejects(
    () => fetcher.fetchAvatarPack({ routes: ["tray-pack"] }),
    (err) => err.code === "ZK_AVATAR_PACK_NOT_FOUND"
  );
  assert.ok(logs.some((l) => l.includes("tray packs=2 avatarPack=none names=p1:Cats|p2:Dogs")));
});

test("pack: shapeKeys renders paths with kinds, capped", () => {
  const shape = avatarPack.shapeKeys({ data: { viewer: { actor: { user_avatar: { id: "x" } } } }, extensions: {} });
  assert.ok(shape.includes("data:object"));
  assert.ok(shape.includes("data.viewer.actor.user_avatar:object"));
  assert.ok(shape.includes("data.viewer.actor.user_avatar.id:string"));
  assert.equal(avatarPack.shapeKeys(null), "");
});
