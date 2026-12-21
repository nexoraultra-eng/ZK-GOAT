"use strict";

// v3.0.9: avatar save minimal bisection variants.
// Live state that drove this (2026-12-21): every
// Style2 save — all harvested flow shapes —
// answered 1675012 noncoercible_variable_value,
// while the toDynamicConfig entry shape
// {entry_key, entry_value: null,
// serialized_entry_value} is confirmed. Suspects:
// should_only_assign_avatar, avatar_id presence,
// avatar_convergence2_max_push_profiles, is_public,
// referrer_surface format, client_mutation_id.
// The save now leads with the smallest harvested
// input and re-adds/alters one suspect at a time;
// the plan is capped at 10 attempts and every
// attempt logs its variant name + server error.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const avatarCreate = require(path.join(FORK, "fb-chat-api/fca-zk/avatarCreate.js"));

const ENTRIES = [
  { entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" },
  { entry_key: "hair_style", serialized_entry_value: "hair:asset:id:12345" }
];
const WIRE_ENTRIES = ENTRIES.map((e) => ({
  entry_key: e.entry_key,
  entry_value: null,
  serialized_entry_value: e.serialized_entry_value
}));

function minimalShapes(shapes) {
  return shapes.filter((s) => s.name.startsWith("minimal."));
}
function saveInput(shape) {
  return shape.variables.input.save_mutation_input;
}

test("version 3.0.9", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.0.9");
});

test("avatar: minimal.mux is the exact smallest harvested input", () => {
  const shapes = avatarCreate.buildSaveVariableShapes(ENTRIES, "61597770214321", { avatarSessionId: "s1" });
  assert.equal(shapes[0].name, "minimal.mux");
  assert.deepEqual(shapes[0].variables, {
    input: {
      is_new_avatar_catalog: true,
      is_style_2_assets: true,
      offer_ids: [],
      save_mutation_input: {
        config_entries: WIRE_ENTRIES,
        flow_type: "MUX",
        is_public: true,
        raw_logging_data: {
          avatar_session_id: "s1",
          referrer_mechanism: "",
          referrer_surface: "WEB_NEWS_FEED",
          surface_type: "WEB"
        },
        should_render_with_legacy_assets: false
      }
    }
  });
  // No suspect members ride on the minimal input.
  const input = saveInput(shapes[0]);
  for (const key of ["avatar_id", "should_only_assign_avatar", "avatar_convergence2_max_push_profiles", "client_mutation_id"]) {
    assert.ok(!(key in input), key);
  }
});

test("avatar: minimal variants each change exactly one suspect", () => {
  const shapes = avatarCreate.buildSaveVariableShapes(ENTRIES, "61597770214321", {
    avatarSessionId: "s1",
    avatarId: "avatar-legacy-7"
  });
  const minimals = minimalShapes(shapes);
  assert.deepEqual(minimals.map((s) => s.name), avatarCreate.MINIMAL_SAVE_SHAPE_NAMES);
  const byName = new Map(minimals.map((s) => [s.name, saveInput(s)]));

  // (2) minimal + avatar_id — and nothing else changes.
  assert.equal(byName.get("minimal.mux_avatar_id").avatar_id, "avatar-legacy-7");
  assert.ok(!("should_only_assign_avatar" in byName.get("minimal.mux_avatar_id")));
  assert.equal(byName.get("minimal.mux_avatar_id").flow_type, "MUX");
  assert.equal(byName.get("minimal.mux_avatar_id").is_public, true);

  // (3) minimal + should_only_assign_avatar: null.
  assert.ok("should_only_assign_avatar" in byName.get("minimal.mux_assign_null"));
  assert.equal(byName.get("minimal.mux_assign_null").should_only_assign_avatar, null);
  assert.ok(!("avatar_id" in byName.get("minimal.mux_assign_null")));

  // (4) flow STYLE_2_NUX minimal.
  assert.equal(byName.get("minimal.style_2_nux").flow_type, "STYLE_2_NUX");
  assert.equal(byName.get("minimal.style_2_nux").is_public, true);

  // (5) referrer_surface: "".
  assert.equal(byName.get("minimal.mux_ref_empty").raw_logging_data.referrer_surface, "");
  assert.equal(byName.get("minimal.mux_ref_empty").raw_logging_data.surface_type, "WEB");
  assert.equal(byName.get("minimal.mux_ref_empty").flow_type, "MUX");

  // (6) is_public omitted.
  assert.ok(!("is_public" in byName.get("minimal.mux_no_public")));
  assert.equal(byName.get("minimal.mux_no_public").flow_type, "MUX");

  // Every minimal keeps the confirmed entry shape.
  for (const shape of minimals) {
    assert.deepEqual(saveInput(shape).config_entries, WIRE_ENTRIES, shape.name);
    assert.equal(saveInput(shape).should_render_with_legacy_assets, false, shape.name);
  }
});

test("avatar: fresh creation skips the avatar_id variant; harvested shapes stay", () => {
  const fresh = avatarCreate.buildSaveVariableShapes(ENTRIES, "61597770214321", { avatarSessionId: "s1" });
  assert.deepEqual(
    minimalShapes(fresh).map((s) => s.name),
    ["minimal.mux", "minimal.mux_assign_null", "minimal.style_2_nux", "minimal.mux_ref_empty", "minimal.mux_no_public"]
  );
  // The full harvested flow shapes + fallbacks follow the minimals.
  assert.ok(fresh.some((s) => s.name === "harvested.flow_style_2_nux"));
  assert.ok(fresh.some((s) => s.name === "harvested.flow_mux"));
  assert.ok(fresh.some((s) => s.name === "harvested.save_mutation_input"));
  assert.ok(fresh.some((s) => s.name === "input.config_entries"));
  const flowMux = fresh.find((s) => s.name === "harvested.flow_mux");
  assert.ok("should_only_assign_avatar" in saveInput(flowMux));
  assert.equal(saveInput(flowMux).client_mutation_id, "");
});

test("avatar: save plan leads with minimals, capped at 10, style1 fallback kept", () => {
  const creator = avatarCreate.createAvatarCreator({ postGraphql: async () => ({}), log: () => {} });
  assert.equal(avatarCreate.SAVE_ATTEMPT_CAP, 10);

  const freshPlan = creator.buildSaveAttemptPlan(ENTRIES, { avatarSessionId: "s1" });
  assert.equal(freshPlan.length, 10);
  assert.deepEqual(
    freshPlan.slice(0, 5).map((s) => s.shape.name),
    ["minimal.mux", "minimal.mux_assign_null", "minimal.style_2_nux", "minimal.mux_ref_empty", "minimal.mux_no_public"]
  );
  assert.ok(freshPlan.slice(0, 5).every((s) => s.style === "style2" && s.docId === "9099431110162141"));
  assert.equal(freshPlan[5].shape.name, "harvested.flow_style_2_nux");
  assert.equal(freshPlan[6].docId, "7552814304811983");
  assert.equal(freshPlan[6].shape.name, "harvested.flow_style_2_nux");
  assert.equal(freshPlan[7].shape.name, "harvested.save_mutation_input");
  assert.equal(freshPlan[8].style, "style1");
  assert.equal(freshPlan[8].shape.name, "input.config_entries");
  assert.equal(freshPlan[9].shape.name, "harvested.flow_mux");

  const migPlan = creator.buildSaveAttemptPlan(ENTRIES, { avatarSessionId: "s1", avatarId: "av-9" });
  assert.equal(migPlan.length, 10);
  assert.deepEqual(migPlan.slice(0, 6).map((s) => s.shape.name), avatarCreate.MINIMAL_SAVE_SHAPE_NAMES);
  assert.equal(saveInput(migPlan[1].shape).avatar_id, "av-9");
  assert.equal(migPlan[6].shape.name, "harvested.flow_mux");
  assert.equal(migPlan[7].docId, "7552814304811983");
  assert.equal(migPlan[8].shape.name, "harvested.save_mutation_input");
  assert.equal(migPlan[9].style, "style1");
  // No duplicate (doc, shape) attempts.
  const keys = migPlan.map((s) => `${s.docId}|${s.shape.name}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("avatar: every failed attempt logs variant name + fbCode + error", async () => {
  const logs = [];
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async () => {
      const err = new Error("A server error noncoercible_variable_value occured. Check server logs for details.");
      err.fbErrors = [{ code: 1675012, message: "A server error noncoercible_variable_value occured. Check server logs for details." }];
      throw err;
    },
    getCurrentUserID: () => "61597770214321",
    log: (line) => logs.push(line)
  });
  await assert.rejects(
    () => creator.saveAvatar(ENTRIES, { avatarSessionId: "s1", avatarId: "av-9" }),
    (err) => err.code === "ZK_AVATAR_CREATE_FAILED" && err.attempts.length === 10
  );
  const planLine = logs.find((l) => l.includes("save plan attempts="));
  assert.ok(planLine);
  assert.match(planLine, /attempts=10/);
  assert.match(planLine, /minimal\.mux\|minimal\.mux_avatar_id\|minimal\.mux_assign_null/);
  const saveLines = logs.filter((l) => l.includes("save style="));
  assert.equal(saveLines.length, 10);
  assert.match(saveLines[0], /shape=minimal\.mux ok=no fbCode=1675012 error=.*noncoercible_variable_value/);
  assert.match(saveLines[1], /shape=minimal\.mux_avatar_id ok=no fbCode=1675012/);
  assert.match(saveLines[5], /shape=minimal\.mux_no_public ok=no fbCode=1675012/);
  assert.match(saveLines[9], /style=style1 .*shape=input\.config_entries ok=no fbCode=1675012/);
});

test("avatar: bisection advances — minimal.mux rejected, mux_avatar_id accepted", async () => {
  const seen = [];
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName, variables }) => {
      seen.push(variables);
      const input = variables && variables.input && variables.input.save_mutation_input;
      if (friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation" && input && input.avatar_id) {
        return { data: { save: { user_avatar: { id: "av-9" } } } };
      }
      const err = new Error("noncoercible_variable_value");
      err.fbErrors = [{ code: 1675012, message: "noncoercible_variable_value" }];
      throw err;
    },
    getCurrentUserID: () => "61597770214321",
    log: () => {}
  });
  const save = await creator.saveAvatar(ENTRIES, { avatarSessionId: "s1", avatarId: "av-9" });
  assert.equal(save.shape, "minimal.mux_avatar_id");
  assert.equal(save.style, "style2");
  assert.equal(save.attempts.length, 2);
  assert.equal(save.attempts[0].shape, "minimal.mux");
  assert.equal(save.attempts[0].fbCode, 1675012);
  assert.equal(seen.length, 2);
});

test("avatar: migration create leads with minimal.mux", async () => {
  const calls = [];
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
    log: () => {}
  });
  const result = await creator.createAvatarDefault({ avatarSessionId: "s-mig" });
  assert.equal(result.created, true);
  assert.equal(result.migrated, true);
  assert.equal(result.verified, true);
  assert.equal(result.save.shape, "minimal.mux");
  const saveCall = calls.find((c) => c.friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation");
  assert.equal(saveCall.docId, "9099431110162141");
  assert.equal(saveCall.variables.input.save_mutation_input.flow_type, "MUX");
  assert.ok(!("avatar_id" in saveCall.variables.input.save_mutation_input));
  assert.ok(!("should_only_assign_avatar" in saveCall.variables.input.save_mutation_input));
});
