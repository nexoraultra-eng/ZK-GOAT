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
const CHOICES_QUERIES = Object.freeze([
  { friendlyName: "useAvatarEditorChoicesStyle2QueryRootQuery", docIds: ["9698871773539492", "7827735430646616"] },
  { friendlyName: "UseAvatarCategoryChoicesQueriesRootQuery", docIds: ["7627932380621143"] },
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
 * {hasAvatar: true|false|null} — null when the
 * response carries no signal either way.
 */
function detectExistingAvatar(parsed) {
  let signal = null;
  const seen = new WeakSet();
  (function walk(node, depth) {
    if (signal === true || !node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (!Array.isArray(node)) {
      if (node.has_existing_avatar === true || node.hasExistingAvatar === true) { signal = true; return; }
      if (node.has_existing_avatar === false || node.hasExistingAvatar === false) signal = false;
      const avatarNode = node.user_avatar || node.userAvatar;
      if (avatarNode && typeof avatarNode === "object") {
        const id = firstString(avatarNode, ["id", "avatar_id", "avatarId"]);
        if (id) { signal = true; return; }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return { hasAvatar: signal };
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
 * Save variable shapes. The harvested Style2 shape
 * (v3.0.4, btarchive rev 1051761901) leads; the
 * older documented-format candidates stay as
 * fallbacks. opts: { flowType, avatarSessionId } —
 * flow_type is included only when a value is known
 * (harvested from an editor response, opts, or
 * ZK_AVATAR_FLOW_TYPE).
 */
function buildSaveVariableShapes(entries, viewerId, opts = {}) {
  const configEntries = (Array.isArray(entries) ? entries : []).map((e) => ({
    entry_key: e.entry_key,
    serialized_entry_value: e.serialized_entry_value
  }));
  const mutationId = String(Date.now());
  const flowType = String(opts.flowType || process.env.ZK_AVATAR_FLOW_TYPE || "").trim();
  const saveMutationInput = {
    config_entries: configEntries,
    ...(flowType ? { flow_type: flowType } : {}),
    is_public: true,
    raw_logging_data: {
      avatar_session_id: String(opts.avatarSessionId || avatarSessionUuid()),
      referrer_mechanism: "",
      referrer_surface: "WEB",
      surface_type: "WEB"
    },
    should_render_with_legacy_assets: false,
    client_mutation_id: ""
  };
  return [
    {
      name: "harvested.save_mutation_input",
      variables: {
        input: {
          is_new_avatar_catalog: true,
          is_style_2_assets: true,
          offer_ids: [],
          save_mutation_input: saveMutationInput
        }
      }
    },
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

  async function runQuery({ friendlyName, docIds, variables, label }) {
    if (!postGraphql) {
      throw createError(
        "ZK_AVATAR_GRAPHQL_UNAVAILABLE",
        "Avatar creation needs the FCA ZK GraphQL transport, which is unavailable on this engine/session"
      );
    }
    const viewer = viewerId();
    let lastErr = null;
    for (const docId of docIds) {
      try {
        return await withTimeout(
          postGraphql({
            docId,
            friendlyName,
            variables: variables || {},
            form: viewer ? { av: viewer } : {}
          }),
          timeoutMs,
          label
        );
      } catch (err) {
        if (isSessionDead(err)) throw err;
        lastErr = err;
        plog(`${label} doc=${docId} ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      }
    }
    throw lastErr || createError("ZK_AVATAR_QUERY_FAILED", `${label} failed for every doc candidate`);
  }

  /** Probe: does the account already have avatar stickers? */
  async function probeExistingAvatar(opts = {}) {
    if (fetchAvatarPack) {
      try {
        const pack = await fetchAvatarPack({ routes: ["flyout", "avatar-tab"], knownPackId: opts.knownPackId });
        return { hasAvatar: true, source: pack.route, stickers: pack.stickers };
      } catch (err) {
        if (isSessionDead(err)) throw err;
        if (err && err.code !== "ZK_AVATAR_PACK_NOT_FOUND") {
          plog(`probe pack ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
        }
      }
    }
    try {
      const root = await runQuery({
        friendlyName: EDITOR_ROOT_FRIENDLY_NAME,
        docIds: docCandidates("ZK_AVATAR_EDITOR_DOC_ID", EDITOR_ROOT_DOC_IDS, opts.editorDocId),
        variables: {},
        label: "Editor root"
      });
      const detected = detectExistingAvatar(root);
      plog(`probe editor-root hasAvatar=${detected.hasAvatar === null ? "unknown" : detected.hasAvatar}`);
      return { hasAvatar: detected.hasAvatar === true, source: "editor-root", stickers: [], rootResponse: root };
    } catch (err) {
      if (isSessionDead(err)) throw err;
      plog(`probe editor-root ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      return { hasAvatar: false, source: "none", stickers: [] };
    }
  }

  /** Fetch editor defaults and harvest config entries. */
  async function fetchEditorDefaults(opts = {}) {
    const byKey = new Map();
    const sources = [];
    let flowType = "";
    const queries = [
      { friendlyName: EDITOR_ROOT_FRIENDLY_NAME, docIds: docCandidates("ZK_AVATAR_EDITOR_DOC_ID", EDITOR_ROOT_DOC_IDS, opts.editorDocId), label: "Editor root" },
      ...CHOICES_QUERIES.map((q) => ({
        friendlyName: q.friendlyName,
        docIds: docCandidates("ZK_AVATAR_CHOICES_DOC_ID", q.docIds, opts.choicesDocId),
        label: q.friendlyName
      }))
    ];
    for (const query of queries) {
      try {
        const parsed = await runQuery({ ...query, variables: {} });
        const entries = harvestConfigEntries(parsed);
        if (!flowType) flowType = harvestFlowType(parsed);
        for (const entry of entries) byKey.set(entry.entry_key, entry);
        sources.push({ name: query.friendlyName, entries: entries.length });
        plog(`defaults query=${query.friendlyName} entries=${entries.length} total=${byKey.size}`);
      } catch (err) {
        if (isSessionDead(err)) throw err;
        sources.push({ name: query.friendlyName, entries: 0, error: String((err && (err.code || err.message)) || err).slice(0, 80) });
      }
    }
    if (flowType) plog(`defaults flow_type=${flowType}`);
    return { entries: [...byKey.values()], sources, flowType };
  }

  /**
   * Ordered save-attempt plan, capped at 8 attempts:
   * the bot account is young and checkpoint-prone, so
   * creation must never become a mutation storm. The
   * harvested Style2 shape (v3.0.4) leads; the older
   * documented-format shapes follow as fallbacks.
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
    // v3.0.4: the harvested Style2 shape leads (doc
    // 9099431110162141); older shapes stay as
    // fallbacks. The harvested input is Style2-scoped
    // (is_style_2_assets), so style1 attempts keep
    // the documented-format shapes.
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], "harvested.save_mutation_input");
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], "input.config_entries");
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[1], "harvested.save_mutation_input");
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], "input.dynamic_config_entries");
    add("style2", SAVE_STYLE2_FRIENDLY_NAME, style2Docs[0], "config_entries-top");
    add("style1", SAVE_FRIENDLY_NAME, style1Docs[0], "input.config_entries");
    add("style1", SAVE_FRIENDLY_NAME, style1Docs[1], "input.config_entries");
    add("style1", SAVE_FRIENDLY_NAME, style1Docs[0], "input.dynamic_config_entries");
    return plan.slice(0, 8);
  }

  /** Execute the capped save plan; returns the winning attempt or throws. */
  async function saveAvatar(entries, opts = {}) {
    const plan = buildSaveAttemptPlan(entries, opts);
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
        const gqlErrors = parsed && Array.isArray(parsed.errors) && parsed.errors.length
          ? String((parsed.errors[0] && parsed.errors[0].message) || "graphql error").slice(0, 120)
          : null;
        attempts.push({ style: step.style, docId: step.docId, shape: step.shape.name, ok: !gqlErrors, hasAvatar, error: gqlErrors });
        plog(`save style=${step.style} doc=${step.docId} shape=${step.shape.name} ok=${gqlErrors ? "no" : "yes"} avatar=${hasAvatar ? "yes" : "no"}${gqlErrors ? ` reason=${gqlErrors}` : ""}`);
        if (!gqlErrors) return { style: step.style, docId: step.docId, shape: step.shape.name, hasAvatar, attempts };
      } catch (err) {
        if (isSessionDead(err)) throw err;
        attempts.push({ style: step.style, docId: step.docId, shape: step.shape.name, ok: false, hasAvatar: false, error: String((err && (err.code || err.message)) || err).slice(0, 120) });
        plog(`save style=${step.style} doc=${step.docId} shape=${step.shape.name} ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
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
    if (probe.hasAvatar) {
      plog(`probe hasAvatar=yes source=${probe.source} — creation skipped (idempotent)`);
      return {
        created: false,
        alreadyExisted: true,
        verified: probe.stickers.length > 0,
        stickers: probe.stickers,
        entries: [],
        save: null
      };
    }
    const { entries, sources, flowType } = await fetchEditorDefaults(opts);
    if (!entries.length) {
      throw createError(
        "ZK_AVATAR_CREATE_NO_DEFAULTS",
        "Editor defaults queries returned no config entries (doc_ids may have rotated). " +
          `Sources: ${sources.map((s) => `${s.name}=${s.entries}`).join(", ")}`
      );
    }
    plog(`defaults entries=${entries.length} — attempting save`);
    const save = await saveAvatar(entries, { ...opts, flowType: opts.flowType || flowType || undefined });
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
    return { created: true, alreadyExisted: false, verified, stickers, entries, save };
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
  SAVE_STYLE2_FRIENDLY_NAME,
  SAVE_STYLE2_DOC_IDS,
  SAVE_FRIENDLY_NAME,
  SAVE_DOC_IDS,
  EDITOR_ROOT_FRIENDLY_NAME,
  EDITOR_ROOT_DOC_IDS,
  CHOICES_QUERIES
};
