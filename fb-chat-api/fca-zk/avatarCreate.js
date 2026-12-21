"use strict";

/**
 * FCA ZK — programmatic avatar creation (original
 * code by ZK Zihad, v3.0.0)
 *
 * ZK Zihad's BD Facebook app shows no Avatars option,
 * so the bot account's avatar must be created through
 * the facebook.com GraphQL editor surface instead.
 *
 * Research state (2026-12-21): the Comet web editor's
 * save mutations exist by name in public bundle
 * trackers — AvatarEditorSaveAvatarDynamicConfig
 * Mutation (doc 7981616108537699) and the Style2
 * variant (doc 7552814304811983), Oct 2024 snapshot.
 * The editor saves "dynamic config entries"
 * ({entry_key, serialized_entry_value}; the Horizon
 * editor query documents the format, e.g.
 * FLOAT_RANGE:float:0.5, BOOL:bool:true,
 * <asset>:id:<item>). Editor load/choices queries
 * enumerate categories and default choices:
 * CometAvatarEditorRootQuery (7343099025793550),
 * UseAvatarCategoryChoicesQueriesRootQuery
 * (7627932380621143), UseAvatarFetchNoneAndDefault
 * ColorStyleChoiceQuery (7695287913899373),
 * useAvatarEditorChoicesStyle2QueryRootQuery
 * (7827735430646616).
 *
 * This module therefore:
 *   1. Probes whether the account already has an
 *      avatar (flyout sticker fetch — idempotent: an
 *      existing avatar is reported, never re-saved).
 *   2. Fetches editor defaults (root + choices
 *      queries) and harvests config entries from the
 *      responses (deep-walk for entry_key /
 *      serialized_entry_value pairs).
 *   3. Attempts ONE save per candidate shape (Style2
 *      first), with the harvested default entries.
 *   4. Verifies by re-fetching the avatar flyout:
 *      stickers present = the server minted the
 *      avatar + pack.
 *
 * Honesty rules: every attempt logs its shape +
 * server verdict, session-dead errors propagate
 * immediately, and a failed save reports
 * ZK_AVATAR_CREATE_FAILED with the server reason
 * instead of retrying blindly. Doc candidates + env
 * overrides (ZK_AVATAR_SAVE_DOC_ID,
 * ZK_AVATAR_EDITOR_DOC_ID, ZK_AVATAR_CHOICES_DOC_ID)
 * absorb doc_id rotation.
 *
 * v3.0.4 harvested save shape (FB web btarchive rev
 * 1051761901, verified snippets 2026-12-21): the
 * Style2 save (doc 9099431110162141) takes
 * { input: { is_new_avatar_catalog: true,
 * is_style_2_assets: true, offer_ids: [],
 * save_mutation_input: { config_entries,
 * flow_type?, is_public: true, raw_logging_data:
 * { avatar_session_id, referrer_mechanism: "",
 * referrer_surface: "WEB", surface_type: "WEB" },
 * should_render_with_legacy_assets: false,
 * client_mutation_id: "" } } }. flow_type rides
 * only when harvested (editor response / opts /
 * ZK_AVATAR_FLOW_TYPE); the older candidate shapes
 * stay as fallbacks after the harvested lead.
 *
 * v3.0.7 (live 2026-12-21: EditorRoot works —
 * entries=179, categories=16 — but every Style2
 * save answered 1675012, the style1 save acked
 * ok=yes avatar=no, and the probe found a legacy
 * avatar already on the account): the harvested
 * save input's flow_type is the editor's userFlow
 * (AvatarEditorUserFlow enum: STYLE_2_NUX, MUX,
 * STYLE_2_RUX, STYLE_2_MAX_SWITCHING, ...). The
 * save now tries the harvested flow variants with
 * referrer_surface "WEB_"+entryPoint, avatar_id
 * (when the probe found an existing avatar — the
 * migration path) and should_only_assign_avatar,
 * and every save failure logs fbCode + the GraphQL
 * error text. An existing avatar with no sticker
 * pack no longer short-circuits creation: the
 * Style2 save runs as a migration.
 *
 * v3.0.9 (live 2026-12-21: every Style2 save —
 * all flow shapes — still answered 1675012
 * noncoercible_variable_value; the toDynamicConfig
 * entry shape {entry_key, entry_value: null,
 * serialized_entry_value} is confirmed, so the
 * rejected member is one of the harvested input's
 * extra fields): the save now leads with minimal
 * bisection variants — the smallest harvested
 * input ({config_entries, flow_type: "MUX",
 * is_public: true, raw_logging_data,
 * should_render_with_legacy_assets: false}, no
 * avatar_id / should_only_assign_avatar /
 * convergence key / client_mutation_id) — then
 * one-suspect-at-a-time variants (+avatar_id,
 * +should_only_assign_avatar: null, flow
 * STYLE_2_NUX, referrer_surface: "", is_public
 * omitted). Each attempt logs its variant name +
 * fbCode + server error, so the first accepted
 * variant names the bad member. The harvested
 * flow shapes, the no-flow shape and the style1
 * fallback stay after the minimals; the whole
 * plan is capped at 10 attempts.
 */

const avatarPackCore = require("./avatarPack");

// Doc candidates: Jan-2026 registry (rev 1031867840)
// first, Oct-2024 fbtm values after. Doc_ids rotate
// per web rev; env overrides win.
const SAVE_STYLE2_FRIENDLY_NAME = "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation";
const SAVE_STYLE2_DOC_IDS = Object.freeze(["9099431110162141", "7552814304811983"]);
const SAVE_FRIENDLY_NAME = "AvatarEditorSaveAvatarDynamicConfigMutation";
const SAVE_DOC_IDS = Object.freeze(["24018944091044518", "7981616108537699", "6154773307912986"]);
const EDITOR_ROOT_FRIENDLY_NAME = "CometAvatarEditorRootQuery";
const EDITOR_ROOT_DOC_IDS = Object.freeze(["24758791783821166", "7343099025793550", "8740411045978103"]);
// v3.0.5 (btarchive rev 1051761901): the live
// editor queries answered fbCode 1675012 (variable
// error) with the older docs + empty variables.
// Current docs: Style2 choices 33917002814612662,
// CategoryChoices 26761160003495598, EditorRoot
// 24758791783821166 — with their harvested variable
// shapes (entryPoint/npcID/postID on the root;
// count/cursor/input/... on Style2 choices;
// after/first/input on CategoryChoices).
//
// v3.0.6: live 1675012 split into
// noncoercible_variable_value (wrong enum values)
// and missing_required_variable_value (null). The
// harvested AvatarEditorCometEntryPoint GraphQL
// enum is uppercase (NEWS_FEED, SELF_PROFILE,
// CHAT_STICKER_TRAY, ...); the EditorRoot call
// site sends entryPoint: fromJSEnum(...) ??
// "NEWS_FEED" — never null, never AVATAR_EDITOR /
// MESSENGER / PROFILE. Choices inputs likewise
// always carry entry_path, and config entries ride
// as {entry_key, entry_value: null,
// serialized_entry_value} (toDynamicConfig shape).
const EDITOR_ENTRY_POINTS = Object.freeze(["NEWS_FEED", "SELF_PROFILE", "CHAT_STICKER_TRAY"]);
// v3.0.7: the save input's flow_type is the editor's
// userFlow — harvested AvatarEditorUserFlow GraphQL
// enum (btarchive rev 1051761901, Mirrored enum).
// Fresh Style2 creation is STYLE_2_NUX; an account
// with a legacy avatar migrates via MUX /
// STYLE_2_MAX_SWITCHING; STYLE_2_RUX is the return
// flow. The save plan tries these in order (MUX
// first when an avatar_id is known).
const AVATAR_EDITOR_USER_FLOWS = Object.freeze([
  "MAX_SWITCHER", "MUX", "MUX_AUTOMIGRATION", "NUX_MAX_SWITCHER", "SNUX", "SRUX",
  "STYLE_1_NUX", "STYLE_1_NUX_LEGACY", "STYLE_1_RUX", "STYLE_1_RUX_LEGACY",
  "STYLE_2_MAX_SWITCHING", "STYLE_2_NUX", "STYLE_2_NUX_FROM_MAX",
  "STYLE_2_NUX_PREVIEW", "STYLE_2_RUX", "STYLE_2_RUX_PREVIEW"
]);
const FLOW_TYPE_VARIANTS = Object.freeze(["STYLE_2_NUX", "MUX", "STYLE_2_RUX", "STYLE_2_MAX_SWITCHING"]);
const FLOW_TYPE_VARIANTS_WITH_AVATAR = Object.freeze(["MUX", "STYLE_2_MAX_SWITCHING", "STYLE_2_NUX", "STYLE_2_RUX"]);
// v3.0.9: minimal save bisection variants, in
// attempt order. minimal.mux_avatar_id is built
// only when an avatar_id is known (migration).
const MINIMAL_SAVE_SHAPE_NAMES = Object.freeze([
  "minimal.mux",
  "minimal.mux_avatar_id",
  "minimal.mux_assign_null",
  "minimal.style_2_nux",
  "minimal.mux_ref_empty",
  "minimal.mux_no_public"
]);
const SAVE_ATTEMPT_CAP = 10;
const CHOICES_QUERIES = Object.freeze([
  { friendlyName: "useAvatarEditorChoicesStyle2QueryRootQuery", docIds: ["33917002814612662", "9698871773539492", "7827735430646616"], kind: "style2" },
  { friendlyName: "UseAvatarCategoryChoicesQueriesRootQuery", docIds: ["26761160003495598", "7627932380621143"], kind: "category" },
  { friendlyName: "UseAvatarFetchNoneAndDefaultColorStyleChoiceQuery", docIds: ["7695287913899373"] },
  // Blended presets = Style2 starter avatars (preset
  // configs); autogen = server-recommended config
  // (photo-dependent — may return nothing for a bot
  // account, harmless to try).
  { friendlyName: "CDSAvatarEditorStyle2Queries_blendedPresetsQuery", docIds: ["24700483002938422", "7711450508978237"] },
  { friendlyName: "CDSAvatarEditorAutogenQuery", docIds: ["9466849333427699", "6357904027576995"] },
  { friendlyName: "CDSAvatarEditorStyle2Queries_fullPreviewQuery", docIds: ["10071081059578418", "7966872443402516"] }
]);
const CREATE_TIMEOUT_MS = 15000;

function createError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.zkErrorClass = "validation";
  return err;
}

function firstString(obj, keys) {
  for (const key of keys) {
    const value = obj && obj[key];
    if (value != null && String(value).trim() !== "") return String(value);
  }
  return "";
}

/**
 * Harvest dynamic-config entries from an editor
 * response. The documented entry shape is
 * {entry_key, serialized_entry_value}; the walk also
 * accepts camelCase spellings. Returns deduped
 * [{entry_key, serialized_entry_value}] (last write
 * wins per key, matching editor semantics).
 */
function harvestConfigEntries(parsed) {
  const byKey = new Map();
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      const key = firstString(node, ["entry_key", "entryKey"]);
      const value = firstString(node, ["serialized_entry_value", "serializedEntryValue"]);
      if (key && value) byKey.set(key, { entry_key: key, serialized_entry_value: value });
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return [...byKey.values()];
}

/**
 * Detect an existing avatar from an editor-root
 * response: has_existing_avatar / avatar id fields
 * under user_avatar-ish objects. Returns
 * {hasAvatar: true|false|null, avatarId} — null
 * when the response carries no signal either way.
 * v3.0.7: avatarId feeds the Style2 migration save
 * (the harvested save input carries avatar_id when
 * an avatar already exists).
 */
function detectExistingAvatar(parsed) {
  let signal = null;
  let avatarId = "";
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      if (node.has_existing_avatar === true || node.hasExistingAvatar === true) signal = true;
      if (node.has_existing_avatar === false || node.hasExistingAvatar === false) signal = false;
      const avatarNode = node.user_avatar || node.userAvatar;
      if (avatarNode && typeof avatarNode === "object") {
        const id = firstString(avatarNode, ["id", "avatar_id", "avatarId"]);
        if (id) { signal = true; if (!avatarId) avatarId = id; }
      }
      if (!avatarId) {
        const direct = firstString(node, ["avatar_id", "avatarId"]);
        if (direct) { signal = true; avatarId = direct; }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return { hasAvatar: signal, avatarId };
}

function avatarSessionUuid() {
  try {
    return require("node:crypto").randomUUID();
  } catch (_) {
    return `zk-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

/**
 * Harvest a flow_type from an editor response (the
 * save input's flow_type is editor-flow-scoped; the
 * harvested shape omits it when no value is known).
 * Returns "" when the response carries none.
 */
function harvestFlowType(parsed) {
  let found = "";
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (found || !node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      const value = firstString(node, ["flow_type", "flowType"]);
      if (value) { found = value; return; }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return found;
}

/**
 * v3.0.5: GraphQL failure info from a thrown
 * transport error or a parsed errors payload.
 * Returns { code, message } with the server message
 * capped at 200 chars for diagnosis logs. fbCode
 * 1675012 is Facebook's variable-validation error —
 * the signal to try the next variable variant.
 */
function graphqlErrorInfo(source) {
  if (!source || typeof source !== "object") return { code: null, message: "" };
  const fbErrors = Array.isArray(source.fbErrors) ? source.fbErrors : [];
  const parsedErrors = Array.isArray(source.errors) ? source.errors : [];
  const first = fbErrors[0] || parsedErrors[0] || null;
  let code = null;
  const rawCode = (first && (first.code != null ? first.code : first.error_code)) != null
    ? (first.code != null ? first.code : first.error_code)
    : source.code;
  if (rawCode != null && /^\d+$/.test(String(rawCode))) code = Number(rawCode);
  const message = String(
    (first && (first.message || first.summary)) || source.message || ""
  ).slice(0, 200);
  return { code, message };
}

function isVariableError(info) {
  return Boolean(info) && (info.code === 1675012 || /variable|1675012/i.test(info.message || ""));
}

/**
 * v3.0.5: harvest editor categories from an
 * EditorRoot response — objects carrying a
 * `grouping` (and usually an entry_key / id). The
 * choices queries take one category at a time via
 * input.entry_path, so the root's categories drive
 * the choices calls. Returns deduped
 * [{ entryKey, grouping, id }] (entryKey may be "").
 */
function harvestEditorCategories(parsed) {
  const categories = [];
  const seenKeys = new Set();
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || categories.length >= 24) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      const grouping = firstString(node, ["grouping"]);
      const entryKey = firstString(node, ["entry_key", "entryKey"]);
      const id = firstString(node, ["id"]);
      // Config entries ({entry_key, serialized_entry_value})
      // are defaults, not categories — a category must
      // carry a grouping.
      const isConfigEntry = Boolean(firstString(node, ["serialized_entry_value", "serializedEntryValue"]));
      if (grouping && !isConfigEntry) {
        const key = `${entryKey}|${grouping}|${id}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          categories.push({ entryKey, grouping, id });
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return categories;
}

/**
 * v3.0.6 harvested EditorRoot variables:
 * { entryPoint: <AvatarEditorCometEntryPoint enum>,
 * npcID, postID }. entryPoint is never null (null
 * answered missing_required_variable_value live).
 */
function buildEditorRootVariables(entryPoint, npcID = null) {
  return {
    entryPoint: entryPoint || EDITOR_ENTRY_POINTS[0],
    npcID: npcID == null ? null : String(npcID),
    postID: null
  };
}

/**
 * v3.0.6 EditorRoot variable variants: each harvested
 * enum value with npcID null, then NEWS_FEED with the
 * bot UID as npcID (the call site passes an npc id
 * for NPC-editor flows; the viewer id is the only
 * candidate a bot session has).
 */
function buildEditorRootVariableVariants(viewerId = "") {
  const variants = EDITOR_ENTRY_POINTS.map((entryPoint) => buildEditorRootVariables(entryPoint, null));
  if (viewerId) variants.push(buildEditorRootVariables("NEWS_FEED", viewerId));
  return variants;
}

/**
 * v3.0.6: config entries in the harvested
 * toDynamicConfig shape — {entry_key,
 * entry_value: null, serialized_entry_value}. The
 * entry_value:null member is part of the input
 * type; omitting it risks noncoercible rejection.
 */
function toDynamicConfigEntries(entries) {
  return (Array.isArray(entries) ? entries : []).map((e) => ({
    entry_key: e.entry_key,
    entry_value: null,
    serialized_entry_value: e.serialized_entry_value
  }));
}

// v3.0.6: entry_path is required on every choices
// input (the harvested call sites always pass
// r.entryKey / h[0].entryKey). When the root yields
// no categories, these harvested navigation keys are
// tried as entry_path candidates.
const FALLBACK_ENTRY_PATHS = Object.freeze(["SKIN_TONE", "HAIR", "FACE", "EYES", "CLOTHING"]);

/**
 * v3.0.6 harvested choices inputs.
 * Style2 call site: { avatar_config_entries,
 * avatar_session_id, entry_path,
 * render_style: "MANNEQUIN", surface_type: "WEB" }.
 * Category call site: { avatar_config_entries,
 * entry_path, should_render_with_legacy_assets,
 * surface_type: "WEB" }.
 * entry_path is always present (category entry key,
 * else opts.entryPath, else the first fallback).
 */
function buildChoicesInput(category, entries, opts = {}) {
  const entryPath = String(
    (category && (category.entryKey || category.entry_path)) || opts.entryPath || FALLBACK_ENTRY_PATHS[0]
  );
  const base = {
    avatar_config_entries: toDynamicConfigEntries(entries),
    entry_path: entryPath,
    surface_type: "WEB"
  };
  if (opts.kind === "category") {
    return { ...base, should_render_with_legacy_assets: false };
  }
  return {
    ...base,
    avatar_session_id: String(opts.avatarSessionId || avatarSessionUuid()),
    render_style: "MANNEQUIN"
  };
}

/**
 * v3.0.6 variables for the plain editor queries,
 * harvested from their argumentDefinitions:
 * - blendedPresets: { fetch_default_config_if_null }
 *   — true asks the server for the default config
 *   (the bot account has none yet), false is the
 *   plain read.
 * - fullPreview: { baseInput, inputs:
 *   [{ config_entries }], zoom_value: "BODY" } —
 *   needs harvested entries; skipped without them.
 * - autogen / fetchNoneAndDefaultColor: no
 *   harvested argumentDefinitions in the archive;
 *   empty variables stay, with one input-carrying
 *   variant for the color query.
 */
function buildPlainQueryVariants(query, entries, opts = {}) {
  const name = query && query.friendlyName;
  if (name === "CDSAvatarEditorStyle2Queries_blendedPresetsQuery") {
    return [{ fetch_default_config_if_null: true }, { fetch_default_config_if_null: false }];
  }
  if (name === "CDSAvatarEditorStyle2Queries_fullPreviewQuery") {
    if (!Array.isArray(entries) || !entries.length) return null; // needs a config to preview
    return [{
      baseInput: buildChoicesInput(null, entries, { ...opts, kind: "style2" }),
      inputs: [{ config_entries: toDynamicConfigEntries(entries) }],
      zoom_value: "BODY"
    }];
  }
  if (name === "UseAvatarFetchNoneAndDefaultColorStyleChoiceQuery") {
    return [{}, { input: buildChoicesInput(null, entries, { ...opts, kind: "category" }) }];
  }
  return [{}];
}

/** v3.0.5 harvested choices variables per query kind. */
function buildChoicesVariables(kind, input) {
  if (kind === "style2") {
    return {
      count: 24,
      cursor: null,
      input,
      is_color_category: false,
      is_style_2_illustration_category: false,
      request_preview_image: true
    };
  }
  if (kind === "category") {
    return { after: null, first: 24, input };
  }
  return {};
}

/**
 * v3.0.7: ordered flow_type candidates for the
 * Style2 save. A harvested/env value leads; then
 * the AvatarEditorUserFlow variants (migration
 * flows first when an avatar_id is known).
 */
function flowTypeCandidates(opts = {}) {
  const known = String(opts.flowType || process.env.ZK_AVATAR_FLOW_TYPE || "").trim();
  const base = opts.avatarId ? FLOW_TYPE_VARIANTS_WITH_AVATAR : FLOW_TYPE_VARIANTS;
  const out = [];
  for (const flow of [known, ...base]) {
    if (flow && !out.includes(flow)) out.push(flow);
  }
  return out;
}

/**
 * Save variable shapes. The harvested Style2 shape
 * (v3.0.4, btarchive rev 1051761901) leads; the
 * older documented-format candidates stay as
 * fallbacks. opts: { flowType, avatarId, entryPoint,
 * avatarSessionId }.
 *
 * v3.0.7: live Style2 saves answered 1675012 on
 * every shape — the missing piece was flow_type
 * (the editor's userFlow, AvatarEditorUserFlow
 * enum). The harvested save input (call-site
 * verified) is { avatar_convergence2_max_push_
 * profiles?, avatar_id (when existing),
 * config_entries: toDynamicConfig(config),
 * flow_type, is_public, raw_logging_data:
 * { avatar_session_id, referrer_mechanism: "",
 * referrer_surface: "WEB_"+entryPoint,
 * surface_type: "WEB" }, should_only_assign_avatar
 * (avatar exists ? true : null),
 * should_render_with_legacy_assets: false,
 * client_mutation_id: "" }. One shape per flow
 * candidate leads, then the no-flow harvested
 * shape, then the documented-format fallbacks.
 *
 * v3.0.9: the minimal bisection variants (see
 * MINIMAL_SAVE_SHAPE_NAMES) lead the shape list —
 * live, every full harvested shape answered 1675012
 * noncoercible_variable_value, so the smallest
 * input goes first and each variant re-adds or
 * alters exactly one suspect member.
 */
function buildSaveVariableShapes(entries, viewerId, opts = {}) {
  // v3.0.6: save config_entries ride in the same
  // toDynamicConfig shape ({entry_key,
  // entry_value: null, serialized_entry_value}).
  const configEntries = toDynamicConfigEntries(entries);
  const mutationId = String(Date.now());
  const avatarId = String(opts.avatarId || "").trim();
  const entryPoint = String(opts.entryPoint || EDITOR_ENTRY_POINTS[0]).trim() || EDITOR_ENTRY_POINTS[0];
  const sessionId = String(opts.avatarSessionId || avatarSessionUuid());
  const harvestedInput = (flowType) => ({
    ...(avatarId ? { avatar_id: avatarId } : {}),
    config_entries: configEntries,
    ...(flowType ? { flow_type: flowType } : {}),
    is_public: true,
    raw_logging_data: {
      avatar_session_id: sessionId,
      referrer_mechanism: "",
      referrer_surface: `WEB_${entryPoint}`,
      surface_type: "WEB"
    },
    should_only_assign_avatar: avatarId ? true : null,
    should_render_with_legacy_assets: false,
    ...(flowType === "STYLE_2_MAX_SWITCHING" ? { avatar_convergence2_max_push_profiles: null } : {}),
    client_mutation_id: ""
  });
  const style2Shape = (name, flowType) => ({
    name,
    variables: {
      input: {
        is_new_avatar_catalog: true,
        is_style_2_assets: true,
        offer_ids: [],
        save_mutation_input: harvestedInput(flowType)
      }
    }
  });
  // v3.0.9 minimal bisection variants: the
  // smallest harvested save input, then one
  // suspect field changed at a time. Live, every
  // full harvested shape answered 1675012
  // noncoercible_variable_value while the
  // toDynamicConfig entry shape is confirmed — so
  // the rejected member is among avatar_id,
  // should_only_assign_avatar,
  // avatar_convergence2_max_push_profiles,
  // is_public, referrer_surface format, or
  // client_mutation_id. The minimal input carries
  // none of the optional members; each variant
  // re-adds or alters exactly one.
  const minimalRawLogging = (referrerSurface) => ({
    avatar_session_id: sessionId,
    referrer_mechanism: "",
    referrer_surface: referrerSurface,
    surface_type: "WEB"
  });
  const minimalInput = (mutate) => {
    const input = {
      config_entries: configEntries,
      flow_type: "MUX",
      is_public: true,
      raw_logging_data: minimalRawLogging(`WEB_${entryPoint}`),
      should_render_with_legacy_assets: false
    };
    if (typeof mutate === "function") mutate(input);
    return input;
  };
  const minimalShape = (name, mutate) => ({
    name,
    variables: {
      input: {
        is_new_avatar_catalog: true,
        is_style_2_assets: true,
        offer_ids: [],
        save_mutation_input: minimalInput(mutate)
      }
    }
  });
  const minimalShapes = [
    minimalShape("minimal.mux"),
    ...(avatarId ? [minimalShape("minimal.mux_avatar_id", (input) => { input.avatar_id = avatarId; })] : []),
    minimalShape("minimal.mux_assign_null", (input) => { input.should_only_assign_avatar = null; }),
    minimalShape("minimal.style_2_nux", (input) => { input.flow_type = "STYLE_2_NUX"; }),
    minimalShape("minimal.mux_ref_empty", (input) => { input.raw_logging_data = minimalRawLogging(""); }),
    minimalShape("minimal.mux_no_public", (input) => { delete input.is_public; })
  ];
  return [
    ...minimalShapes,
    ...flowTypeCandidates(opts).map((flow) => style2Shape(`harvested.flow_${flow.toLowerCase()}`, flow)),
    style2Shape("harvested.save_mutation_input", ""),
    {
      name: "input.config_entries",
      variables: {
        input: {
          client_mutation_id: mutationId,
          config_entries: configEntries
        }
      }
    },
    {
      name: "input.dynamic_config_entries",
      variables: {
        input: {
          client_mutation_id: mutationId,
          dynamic_config_entries: configEntries
        }
      }
    },
    {
      name: "config_entries-top",
      variables: {
        config_entries: configEntries,
        actor_id: viewerId || undefined
      }
    }
  ];
}

/** True when a save-mutation response carries an avatar id / user_avatar. */
function saveResponseHasAvatar(parsed) {
  if (!parsed || typeof parsed !== "object") return false;
  if (parsed.errors) return false;
  return detectExistingAvatar(parsed).hasAvatar === true;
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.zkErrorClass = "network";
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

function docCandidates(envName, defaults, override) {
  const list = [];
  const push = (value) => {
    const text = value != null ? String(value).trim() : "";
    if (text && !list.includes(text)) list.push(text);
  };
  push(override);
  push(process.env[envName]);
  for (const docId of defaults) push(docId);
  return list;
}

/**
 * Avatar creator. deps.postGraphql is the FCA ZK
 * GraphQL transport; deps.fetchAvatarPack (optional)
 * is the avatarPack fetcher used for probe/verify;
 * deps.getCurrentUserID supplies `av`.
 */
function createAvatarCreator(deps = {}) {
  const postGraphql = typeof deps.postGraphql === "function" ? deps.postGraphql : null;
  const getCurrentUserID = typeof deps.getCurrentUserID === "function" ? deps.getCurrentUserID : null;
  const fetchAvatarPack = typeof deps.fetchAvatarPack === "function" ? deps.fetchAvatarPack : null;
  const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
  const plog = (line) => {
    try { log(`[FCA ZK AvatarCreate] ${line}`); } catch (_) { /* logging must never break creation */ }
  };
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : CREATE_TIMEOUT_MS;

  function viewerId() {
    try { return getCurrentUserID ? String(getCurrentUserID() || "") : ""; } catch (_) { return ""; }
  }

  function isSessionDead(err) {
    return err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint");
  }

  /**
   * Run one editor query across doc candidates and
   * (v3.0.5) variable variants. A 1675012 variable
   * error advances to the next variant on the same
   * doc; other failures advance to the next doc.
   * Every failure logs the GraphQL error message
   * text (first 200 chars) for diagnosis. A parsed
   * response carrying errors[] counts as a failure
   * for that attempt, never as data.
   */
  async function runQuery({ friendlyName, docIds, variables, variableVariants, label }) {
    if (!postGraphql) {
      throw createError(
        "ZK_AVATAR_GRAPHQL_UNAVAILABLE",
        "Avatar creation needs the FCA ZK GraphQL transport, which is unavailable on this engine/session"
      );
    }
    const viewer = viewerId();
    const variants = Array.isArray(variableVariants) && variableVariants.length
      ? variableVariants
      : [variables || {}];
    let lastErr = null;
    for (const docId of docIds) {
      for (let v = 0; v < variants.length; v++) {
        try {
          const parsed = await withTimeout(
            postGraphql({
              docId,
              friendlyName,
              variables: variants[v],
              form: viewer ? { av: viewer } : {}
            }),
            timeoutMs,
            label
          );
          const info = graphqlErrorInfo(parsed);
          if (parsed && Array.isArray(parsed.errors) && parsed.errors.length) {
            const err = createError("ZK_AVATAR_GRAPHQL_ERROR", info.message || "GraphQL error");
            err.fbCode = info.code;
            throw err;
          }
          return parsed;
        } catch (err) {
          if (isSessionDead(err)) throw err;
          lastErr = err;
          const info = graphqlErrorInfo(err);
          plog(`${label} doc=${docId} variant=${v} ok=no fbCode=${info.code == null ? "none" : info.code} error=${info.message || String((err && err.message) || err).slice(0, 200)}`);
          if (!isVariableError(info)) break; // next doc, not next variant
        }
      }
    }
    throw lastErr || createError("ZK_AVATAR_QUERY_FAILED", `${label} failed for every doc candidate`);
  }

  function editorRootQuery(opts = {}) {
    return {
      friendlyName: EDITOR_ROOT_FRIENDLY_NAME,
      docIds: docCandidates("ZK_AVATAR_EDITOR_DOC_ID", EDITOR_ROOT_DOC_IDS, opts.editorDocId),
      variableVariants: buildEditorRootVariableVariants(viewerId()),
      label: "Editor root"
    };
  }

  /** Probe: does the account already have avatar stickers? */
  async function probeExistingAvatar(opts = {}) {
    if (fetchAvatarPack) {
      try {
        const pack = await fetchAvatarPack({ routes: ["flyout", "avatar-tab"], knownPackId: opts.knownPackId });
        return { hasAvatar: true, source: pack.route, stickers: pack.stickers, avatarId: "" };
      } catch (err) {
        if (isSessionDead(err)) throw err;
        if (err && err.code !== "ZK_AVATAR_PACK_NOT_FOUND") {
          plog(`probe pack ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
        }
      }
    }
    try {
      const root = await runQuery(editorRootQuery(opts));
      const detected = detectExistingAvatar(root);
      plog(`probe editor-root hasAvatar=${detected.hasAvatar === null ? "unknown" : detected.hasAvatar} avatarId=${detected.avatarId ? "yes" : "no"}`);
      return { hasAvatar: detected.hasAvatar === true, source: "editor-root", stickers: [], avatarId: detected.avatarId || "", rootResponse: root };
    } catch (err) {
      if (isSessionDead(err)) throw err;
      plog(`probe editor-root ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      return { hasAvatar: false, source: "none", stickers: [], avatarId: "" };
    }
  }

  /**
   * Fetch editor defaults and harvest config entries.
   * v3.0.5: the root runs with harvested variables
   * (entryPoint variants on 1675012) and its
   * categories drive the choices queries — one call
   * per category (capped), input built from the
   * harvested Style2 call-site shape. With no
   * categories harvested, fallbacks try input {}
   * then a HAIR grouping input. Plain queries
   * (presets/autogen/preview) keep empty variables.
   */
  async function fetchEditorDefaults(opts = {}) {
    const byKey = new Map();
    const sources = [];
    let flowType = "";
    let avatarId = "";
    let categories = [];
    const avatarSessionId = String(opts.avatarSessionId || avatarSessionUuid());
    const record = (name, parsed) => {
      const entries = harvestConfigEntries(parsed);
      if (!flowType) flowType = harvestFlowType(parsed);
      for (const entry of entries) byKey.set(entry.entry_key, entry);
      sources.push({ name, entries: entries.length });
      plog(`defaults query=${name} entries=${entries.length} total=${byKey.size}`);
      return entries;
    };
    const recordError = (name, err) => {
      const info = graphqlErrorInfo(err);
      sources.push({ name, entries: 0, error: (info.message || String((err && err.message) || err)).slice(0, 200) });
    };

    // 1) Editor root (categories + any inline entries).
    try {
      const root = await runQuery(editorRootQuery(opts));
      record(EDITOR_ROOT_FRIENDLY_NAME, root);
      categories = harvestEditorCategories(root);
      avatarId = detectExistingAvatar(root).avatarId || "";
      plog(`defaults categories=${categories.length} avatarId=${avatarId ? "yes" : "no"}`);
    } catch (err) {
      if (isSessionDead(err)) throw err;
      recordError(EDITOR_ROOT_FRIENDLY_NAME, err);
    }

    // 2) Choices queries, per harvested category.
    const MAX_CATEGORY_CALLS = 12;
    for (const q of CHOICES_QUERIES) {
      const docIds = docCandidates("ZK_AVATAR_CHOICES_DOC_ID", q.docIds, opts.choicesDocId);
      if (q.kind === "style2" || q.kind === "category") {
        const inputs = categories.length
          ? categories.slice(0, MAX_CATEGORY_CALLS).map((category) => buildChoicesInput(category, [...byKey.values()], { avatarSessionId, kind: q.kind }))
          : FALLBACK_ENTRY_PATHS.map((entryPath) => buildChoicesInput(null, [...byKey.values()], { avatarSessionId, kind: q.kind, entryPath }));
        let total = 0;
        for (let i = 0; i < inputs.length; i++) {
          try {
            const parsed = await runQuery({
              friendlyName: q.friendlyName,
              docIds,
              variables: buildChoicesVariables(q.kind, inputs[i]),
              label: `${q.friendlyName}[${i}]`
            });
            total += record(`${q.friendlyName}[${i}]`, parsed).length;
          } catch (err) {
            if (isSessionDead(err)) throw err;
            recordError(`${q.friendlyName}[${i}]`, err);
          }
        }
        plog(`defaults query=${q.friendlyName} categoryCalls=${inputs.length} entries=${total}`);
        continue;
      }
      const variants = buildPlainQueryVariants(q, [...byKey.values()], { avatarSessionId });
      if (!variants) {
        plog(`defaults query=${q.friendlyName} skipped reason=no-entries-to-preview`);
        sources.push({ name: q.friendlyName, entries: 0, error: "skipped: no entries to preview" });
        continue;
      }
      try {
        const parsed = await runQuery({ friendlyName: q.friendlyName, docIds, variableVariants: variants, label: q.friendlyName });
        record(q.friendlyName, parsed);
      } catch (err) {
        if (isSessionDead(err)) throw err;
        recordError(q.friendlyName, err);
      }
    }
    if (flowType) plog(`defaults flow_type=${flowType}`);
    return { entries: [...byKey.values()], sources, flowType, categories, avatarId };
  }

  /**
   * Ordered save-attempt plan, capped at 10
   * attempts: the bot account is young and
   * checkpoint-prone, so creation must never become
   * a mutation storm.
   *
   * v3.0.9 order: the minimal bisection variants
   * lead on the Style2 doc (live: every full
   * harvested shape answered 1675012
   * noncoercible_variable_value); then the lead
   * harvested flow shape on both Style2 docs
   * (doc rotation), the no-flow harvested shape,
   * and the style1 documented-format fallback
   * (the one save that acked ok=yes live). Any
   * remaining harvested flow shapes fill the cap.
   * The harvested input is Style2-scoped
   * (is_style_2_assets), so style1 attempts keep
   * the documented-format shapes.
   */
  function buildSaveAttemptPlan(entries, opts = {}) {
    const shapes = buildSaveVariableShapes(entries, viewerId(), opts);
    const byName = new Map(shapes.map((s) => [s.name, s]));
    const style2Docs = docCandidates("ZK_AVATAR_SAVE_DOC_ID", SAVE_STYLE2_DOC_IDS, opts.saveDocId);
    const style1Docs = docCandidates("ZK_AVATAR_SAVE_DOC_ID", SAVE_DOC_IDS, opts.saveDocId);
    const plan = [];
    const add = (style, friendlyName, docId, shapeName) => {
      if (!docId || !byName.has(shapeName)) return;
      plan.push({ style, friendlyName, docId, shape: byName.get(shapeName) });
    };
    const minimalShapes = shapes.filter((s) => s.name.startsWith("minimal.")).map((s) => s.name);
    const flowShapes = shapes.filter((s) => s.name.startsWith("harvested.flow_")).map((s) => s.name);
    for (const name of minimalShapes) add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], name);
    if (flowShapes.length) {
      add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], flowShapes[0]);
      add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[1], flowShapes[0]);
    }
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], "harvested.save_mutation_input");
    add("style1", SAVE_FRIENDLY_NAME, style1Docs[0], "input.config_entries");
    for (const name of flowShapes.slice(1)) add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], name);
    add("style1", SAVE_FRIENDLY_NAME, style1Docs[1], "input.config_entries");
    return plan.slice(0, SAVE_ATTEMPT_CAP);
  }

  /** Execute the capped save plan; returns the winning attempt or throws. */
  async function saveAvatar(entries, opts = {}) {
    const plan = buildSaveAttemptPlan(entries, opts);
    // v3.0.9: name the whole variant ladder up
    // front; each attempt below logs its variant
    // name + fbCode + server error, so the live
    // log shows exactly which variant the server
    // accepted (or rejected last).
    plog(`save plan attempts=${plan.length} variants=${plan.map((s) => s.shape.name).join("|")}`);
    const attempts = [];
    for (const step of plan) {
      try {
        const parsed = await withTimeout(
          postGraphql({
            docId: step.docId,
            friendlyName: step.friendlyName,
            variables: step.shape.variables,
            form: viewerId() ? { av: viewerId() } : {}
          }),
          timeoutMs,
          "Avatar save"
        );
        const hasAvatar = saveResponseHasAvatar(parsed);
        // v3.0.7: save failures log fbCode + the
        // GraphQL error text (live saves only showed
        // reason=1675012, which hid which variable
        // the server rejected).
        const info = graphqlErrorInfo(parsed);
        const gqlErrors = parsed && Array.isArray(parsed.errors) && parsed.errors.length
          ? (info.message || "graphql error")
          : null;
        attempts.push({ style: step.style, docId: step.docId, shape: step.shape.name, ok: !gqlErrors, hasAvatar, error: gqlErrors, fbCode: info.code });
        plog(`save style=${step.style} doc=${step.docId} shape=${step.shape.name} ok=${gqlErrors ? "no" : "yes"} avatar=${hasAvatar ? "yes" : "no"}${gqlErrors ? ` fbCode=${info.code == null ? "none" : info.code} error=${gqlErrors}` : ""}`);
        if (!gqlErrors) return { style: step.style, docId: step.docId, shape: step.shape.name, hasAvatar, attempts };
      } catch (err) {
        if (isSessionDead(err)) throw err;
        const info = graphqlErrorInfo(err);
        const message = info.message || String((err && (err.code || err.message)) || err).slice(0, 200);
        attempts.push({ style: step.style, docId: step.docId, shape: step.shape.name, ok: false, hasAvatar: false, error: message, fbCode: info.code });
        plog(`save style=${step.style} doc=${step.docId} shape=${step.shape.name} ok=no fbCode=${info.code == null ? "none" : info.code} error=${message}`);
      }
    }
    const err = createError(
      "ZK_AVATAR_CREATE_FAILED",
      `Avatar save failed for every candidate shape (${attempts.length} attempts). ` +
        `Last server reason: ${(attempts.length && attempts[attempts.length - 1].error) || "unknown"}`
    );
    err.attempts = attempts;
    throw err;
  }

  /**
   * Create the account's avatar with editor defaults.
   * Idempotent: an existing avatar short-circuits.
   * Returns {created, alreadyExisted, verified,
   * stickers, entries, save} — verified means the
   * flyout fetch found the minted avatar stickers.
   */
  async function createAvatarDefault(opts = {}) {
    const probe = await probeExistingAvatar(opts);
    if (probe.hasAvatar && probe.stickers.length > 0) {
      plog(`probe hasAvatar=yes source=${probe.source} stickers=${probe.stickers.length} — creation skipped (idempotent)`);
      return {
        created: false,
        alreadyExisted: true,
        verified: true,
        stickers: probe.stickers,
        entries: [],
        save: null,
        avatarId: probe.avatarId || "",
        migrated: false
      };
    }
    // v3.0.7: an existing (legacy) avatar with no
    // sticker pack is the migration case, not a
    // skip — live: probe hasAvatar=true, pack empty,
    // avatarpower rendered plain text. The Style2
    // save runs with avatar_id + migration flows.
    const migrating = probe.hasAvatar === true;
    if (migrating) plog(`probe hasAvatar=yes source=${probe.source} stickers=0 — Style2 migration save`);
    const { entries, sources, flowType, avatarId: defaultsAvatarId } = await fetchEditorDefaults(opts);
    if (!entries.length) {
      throw createError(
        "ZK_AVATAR_CREATE_NO_DEFAULTS",
        "Editor defaults queries returned no config entries (doc_ids may have rotated). " +
          `Sources: ${sources.map((s) => `${s.name}=${s.entries}`).join(", ")}`
      );
    }
    const avatarId = probe.avatarId || defaultsAvatarId || "";
    plog(`defaults entries=${entries.length} avatarId=${avatarId ? "yes" : "no"} — attempting save`);
    const save = await saveAvatar(entries, { ...opts, flowType: opts.flowType || flowType || undefined, avatarId: opts.avatarId || avatarId || undefined });
    let verified = save.hasAvatar === true;
    let stickers = [];
    if (fetchAvatarPack) {
      try {
        const pack = await fetchAvatarPack({ routes: ["flyout", "avatar-tab", "tray-pack"], knownPackId: opts.knownPackId });
        stickers = pack.stickers;
        verified = stickers.length > 0;
        plog(`verify route=${pack.route} stickers=${stickers.length} verified=${verified ? "yes" : "no"}`);
      } catch (err) {
        if (isSessionDead(err)) throw err;
        plog(`verify ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      }
    }
    return { created: true, alreadyExisted: false, verified, stickers, entries, save, avatarId, migrated: migrating };
  }

  return { probeExistingAvatar, fetchEditorDefaults, saveAvatar, createAvatarDefault, buildSaveAttemptPlan };
}

module.exports = {
  createAvatarCreator,
  harvestConfigEntries,
  harvestFlowType,
  detectExistingAvatar,
  buildSaveVariableShapes,
  saveResponseHasAvatar,
  graphqlErrorInfo,
  isVariableError,
  harvestEditorCategories,
  buildEditorRootVariables,
  buildEditorRootVariableVariants,
  buildChoicesInput,
  buildChoicesVariables,
  buildPlainQueryVariants,
  toDynamicConfigEntries,
  flowTypeCandidates,
  EDITOR_ENTRY_POINTS,
  AVATAR_EDITOR_USER_FLOWS,
  FLOW_TYPE_VARIANTS,
  FLOW_TYPE_VARIANTS_WITH_AVATAR,
  MINIMAL_SAVE_SHAPE_NAMES,
  SAVE_ATTEMPT_CAP,
  FALLBACK_ENTRY_PATHS,
  SAVE_STYLE2_FRIENDLY_NAME,
  SAVE_STYLE2_DOC_IDS,
  SAVE_FRIENDLY_NAME,
  SAVE_DOC_IDS,
  EDITOR_ROOT_FRIENDLY_NAME,
  EDITOR_ROOT_DOC_IDS,
  CHOICES_QUERIES
};
