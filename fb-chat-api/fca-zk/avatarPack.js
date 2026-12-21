"use strict";

/**
 * FCA ZK — avatar sticker pack fetch (original code by
 * ZK Zihad, v3.0.0)
 *
 * Deep avatar-native research (2026-12-21, three
 * public-source rounds) settled the routes:
 *
 *   SEND: an avatar sticker is an ordinary sticker
 *   send — LS task label "46", send_type 2,
 *   sticker_id = the pack sticker's id (mautrix-meta
 *   SendType STICKER=2; legacy Mercury sends the same
 *   sticker_id). A received one lands as a
 *   SelfieSticker attachment (AttachmentType 10) with
 *   AvatarViewSize/AvatarCount/TargetId presentation
 *   fields — receive-side only; no send task accepts
 *   them, and no client-side create task exists.
 *
 *   FETCH (this module), in route order:
 *   1. AvatarStickerFlyoutStickerPaginatedSectionQuery
 *      — the viewer's OWN avatar stickers directly:
 *      viewer.actor.user_avatar.user_avatar_stickers
 *      {edges{node{sticker{id,label,image},
 *      sticker_template{id}}}}. Full AST documented in
 *      a saved public bundle; doc candidates
 *      24917301067858241 / 8705160089517252.
 *   2. CometStickerPickerAvatarStickersContentRootQuery
 *      — the sticker picker's AVATAR_PACK tab.
 *      Entrypoint params {feedbackTargetID,
 *      stickerHeight, stickerInterface, stickerWidth};
 *      doc candidates 24856687130582364 /
 *      9030465373647273 (variables medium-confidence).
 *   3. CometStickerPickerCardQuery (tray enumeration,
 *      mautrix-meta production doc 28475074195489368)
 *      → tray_packs[{id,name}], then
 *      CometStickerPickerPackContentRootQuery
 *      (25236323532672635) → sticker_pack stickers
 *      {id,label,accessibility_label,image}. The
 *      avatar pack is identified by a captured pack id
 *      (strongest) or a pack-name match.
 *   4. StickersFlyoutTagSelectorQuery sticker search
 *      (4642836929159953) with avatar + emotion terms,
 *      grouped by pack — documented legacy fallback.
 *
 *   CREATION: avatar save mutations exist by name on
 *   www (AvatarEditorSaveAvatarDynamicConfigStyle2
 *   Mutation) but their variables are undocumented and
 *   public doc_ids are stale (Oct 2024). Creating the
 *   avatar asset therefore stays an FB-app step
 *   (Menu > Avatars) until a live bundle harvest
 *   documents the save shape. Without the asset the
 *   server has no avatar pack: every route above
 *   returns empty and this module throws
 *   ZK_AVATAR_PACK_NOT_FOUND with creation guidance —
 *   never a guessed send.
 *
 *   EMOTION: no structured emotion field exists in
 *   any public sticker shape. Emotion maps from label
 *   text (GraphQL label / accessibility_label / LS
 *   AccessibilitySummaryText): phrase + word
 *   vocabulary, exact emotion names first, unlabeled
 *   stickers stay in `other`.
 *
 * Doc_ids rotate roughly monthly: every route tries
 * its candidate list, env overrides win
 * (ZK_AVATAR_FLYOUT_DOC_ID, ZK_AVATAR_TAB_DOC_ID,
 * ZK_STICKER_TRAY_DOC_ID, ZK_STICKER_PACK_DOC_ID,
 * ZK_STICKER_SEARCH_DOC_ID), and every attempt logs
 * its route + outcome. Session-dead verdicts
 * (auth/checkpoint) propagate immediately.
 *
 * v3.0.7 (live 2026-12-21: flyout field_exception,
 * tab 1675030, tray packs=8 avatarPack=none):
 * harvested variables from btarchive rev
 * 1051761901 — flyout {fetchAnimatedStickers,
 * height, scale, width} with small tray sizes
 * (128/2, then 60/1; the 512 request is the
 * field_exception suspect), tab {feedbackTargetID,
 * fetchAnimatedStickers, scale, stickerHeight,
 * stickerInterface:"MESSAGES", stickerWidth}
 * (fetchAnimatedStickers was missing). Failures
 * log fbCode + GraphQL error text, variable
 * variants advance per doc, and empty results log
 * the response shape keys so a still-empty pack
 * names what the server actually returned.
 */

const FLYOUT_FRIENDLY_NAME = "AvatarStickerFlyoutStickerPaginatedSectionQuery";
const FLYOUT_DOC_IDS = Object.freeze(["24917301067858241", "8705160089517252"]);
const AVATAR_TAB_FRIENDLY_NAME = "CometStickerPickerAvatarStickersContentRootQuery";
const AVATAR_TAB_DOC_IDS = Object.freeze(["24856687130582364", "9030465373647273"]);
const TRAY_FRIENDLY_NAME = "CometStickerPickerCardQuery";
const TRAY_DOC_IDS = Object.freeze(["28475074195489368", "10095807770482952"]);
const PACK_FRIENDLY_NAME = "CometStickerPickerPackContentRootQuery";
const PACK_DOC_IDS = Object.freeze(["25236323532672635"]);
const STICKER_SEARCH_DOC_ID = "4642836929159953";
const STICKER_SEARCH_FRIENDLY_NAME = "StickersFlyoutTagSelectorQuery";
const FETCH_TIMEOUT_MS = 10000;

// Emotion vocabulary for label matching + search terms.
// Avatar sticker labels are phrase-style ("On My Way",
// "OMG", "Congratulations" in consumer guides), so the
// matcher covers pose/phrase words, not only the four
// canonical emotion names. Multi-word phrases are
// checked before single words.
const EMOTION_PHRASES = Object.freeze({
  love: ["in love", "love you", "miss you", "thinking of you"],
  anger: ["so mad", "very angry"],
  laugh: ["ha ha", "can't stop laughing", "cant stop laughing"],
  cry: ["so sad", "miss you so much"]
});

const EMOTION_WORDS = Object.freeze({
  love: ["love", "heart", "hearts", "kiss", "hug", "hugs", "adore", "crush", "romantic", "sweetheart", "blush", "xoxo"],
  anger: ["angry", "anger", "mad", "rage", "furious", "annoyed", "grr", "fuming"],
  laugh: ["laugh", "laughing", "haha", "hahaha", "lol", "funny", "joy", "happy", "hilarious", "giggle", "rofl", "lmao", "cheerful", "excited", "yay"],
  cry: ["cry", "crying", "sad", "tears", "tear", "sob", "sobbing", "unhappy", "depressed", "heartbroken", "weep", "wail"]
});

// Search terms per emotion (the TagSelector query is
// emotion-tag indexed per public sticker docs).
const EMOTION_SEARCH_TERMS = Object.freeze({
  love: ["love", "heart"],
  anger: ["angry"],
  laugh: ["laugh", "happy"],
  cry: ["cry", "sad"]
});

const AVATAR_EMOTIONS = Object.freeze(["love", "anger", "laugh", "cry"]);

function packError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.zkErrorClass = "validation";
  return err;
}

function normalizeLabel(label) {
  return String(label == null ? "" : label)
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Map sticker label text to one of love/anger/laugh/cry, or null. */
function emotionOfLabel(label) {
  const text = normalizeLabel(label);
  if (!text) return null;
  for (const emotion of AVATAR_EMOTIONS) {
    for (const phrase of EMOTION_PHRASES[emotion]) {
      if (text.includes(phrase)) return emotion;
    }
  }
  const words = new Set(text.split(" "));
  // Exact emotion names first (a label literally named
  // "Laugh" must not be stolen by a weaker word hit).
  for (const emotion of AVATAR_EMOTIONS) {
    if (words.has(emotion)) return emotion;
  }
  for (const emotion of AVATAR_EMOTIONS) {
    for (const word of EMOTION_WORDS[emotion]) {
      if (words.has(word)) return emotion;
    }
  }
  return null;
}

/** Candidate avatar-pack display-name test (localized names vary). */
function isAvatarPackName(name) {
  return /avatar/i.test(String(name == null ? "" : name));
}

function firstString(obj, keys) {
  for (const key of keys) {
    const value = obj && obj[key];
    if (value != null && String(value).trim() !== "") return String(value);
  }
  return "";
}

function imageUrlOf(node) {
  const direct = firstString(node, ["url", "image_url", "imageUrl"]);
  if (direct) return direct;
  for (const key of ["image", "animated_image", "animatedImage", "sprite_image", "spriteImage"]) {
    const image = node && node[key];
    if (typeof image === "string" && image.trim() !== "") return image;
    if (image && typeof image === "object") {
      const uri = firstString(image, ["uri", "url", "src"]);
      if (uri) return uri;
    }
  }
  return "";
}

function labelOf(node) {
  return firstString(node, [
    "label", "accessibility_label", "accessibilityLabel",
    "accessibilitySummaryText", "accessibility_summary_text",
    "name", "description", "caption"
  ]);
}

function stickerFromNode(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  // Flyout shape: { id, sticker: {...}, sticker_template: {id} }
  const inner = node.sticker && typeof node.sticker === "object" ? node.sticker : null;
  const base = inner || node;
  const pack = base.pack && typeof base.pack === "object" ? base.pack : null;
  const packId = firstString(pack || {}, ["id", "pack_id", "packId"])
    || firstString(base, ["pack_id", "packId", "packID"]);
  const id = firstString(base, ["id", "sticker_id", "stickerId", "fbid"]);
  // A sticker node must carry its own id plus a pack,
  // an image, or the flyout sticker wrapper — the
  // documented nodes always have at least one. This
  // keeps generic GraphQL nodes (users, pack nodes
  // themselves) out of the results.
  if (!id || id === packId) return null;
  const label = labelOf(base);
  const url = imageUrlOf(base);
  if (!packId && !url && !inner) return null;
  const template = node.sticker_template && typeof node.sticker_template === "object"
    ? node.sticker_template
    : (base.sticker_template && typeof base.sticker_template === "object" ? base.sticker_template : null);
  const templateId = template ? firstString(template, ["id"]) : "";
  const image = base.image && typeof base.image === "object" ? base.image : {};
  return {
    id,
    label: label || null,
    packId: packId || null,
    packName: pack ? (firstString(pack, ["name", "title"]) || null) : null,
    templateId: templateId || null,
    url: url || null,
    width: Number(base.width || image.width) > 0 ? Number(base.width || image.width) : null,
    height: Number(base.height || image.height) > 0 ? Number(base.height || image.height) : null,
    emotion: emotionOfLabel(label)
  };
}

function collectStickers(parsed, edgeLists) {
  const stickers = [];
  const seen = new Set();
  const push = (node) => {
    const sticker = stickerFromNode(node);
    if (!sticker || seen.has(sticker.id)) return;
    seen.add(sticker.id);
    stickers.push(sticker);
  };
  let usedEdges = false;
  for (const edges of edgeLists) {
    if (!Array.isArray(edges)) continue;
    usedEdges = true;
    for (const edge of edges) push(edge && edge.node ? edge.node : edge);
  }
  if (!usedEdges && parsed && typeof parsed === "object") {
    const seenNodes = new WeakSet();
    (function walk(node, depth) {
      if (!node || typeof node !== "object" || depth > 8 || stickers.length >= 500) return;
      if (seenNodes.has(node)) return;
      seenNodes.add(node);
      if (!Array.isArray(node)) push(node);
      const children = Array.isArray(node) ? node : Object.values(node);
      for (const child of children) walk(child, depth + 1);
    })(parsed, 0);
  }
  return stickers;
}

function packsFromStickers(stickers) {
  const packsById = new Map();
  for (const sticker of stickers) {
    if (!sticker.packId) continue;
    const pack = packsById.get(sticker.packId) || {
      id: sticker.packId,
      name: sticker.packName || null,
      stickerCount: 0,
      avatarName: isAvatarPackName(sticker.packName)
    };
    pack.stickerCount += 1;
    if (!pack.name && sticker.packName) pack.name = sticker.packName;
    packsById.set(sticker.packId, pack);
  }
  return [...packsById.values()];
}

/** Flyout: viewer.actor.user_avatar.user_avatar_stickers edges. */
function parseAvatarFlyoutResponse(parsed) {
  const edges = parsed
    && parsed.data
    && parsed.data.viewer
    && parsed.data.viewer.actor
    && parsed.data.viewer.actor.user_avatar
    && parsed.data.viewer.actor.user_avatar.user_avatar_stickers
    && parsed.data.viewer.actor.user_avatar.user_avatar_stickers.edges;
  return collectStickers(parsed, [edges]);
}

/** Tray: picker_plugins.sticker_picker.sticker_store.tray_packs. */
function parseTrayResponse(parsed) {
  const store = parsed
    && parsed.data
    && parsed.data.picker_plugins
    && parsed.data.picker_plugins.sticker_picker
    && parsed.data.picker_plugins.sticker_picker.sticker_store;
  const edges = store && store.tray_packs && store.tray_packs.edges;
  const packs = [];
  if (Array.isArray(edges)) {
    for (const edge of edges) {
      const node = edge && edge.node ? edge.node : edge;
      const id = firstString(node || {}, ["id", "pack_id", "packId"]);
      if (!id) continue;
      const name = firstString(node, ["name", "title"]) || null;
      packs.push({ id, name, stickerCount: 0, avatarName: isAvatarPackName(name) });
    }
  }
  return { storeId: store ? firstString(store, ["id"]) || null : null, packs };
}

/** Pack content: sticker_pack.stickers edges (label + accessibility_label). */
function parsePackContentResponse(parsed) {
  const pack = parsed && parsed.data && parsed.data.sticker_pack;
  const edges = pack && pack.stickers && pack.stickers.edges;
  const stickers = collectStickers(parsed, [edges]);
  const packId = pack ? firstString(pack, ["id"]) : "";
  if (packId) {
    for (const sticker of stickers) {
      if (!sticker.packId) sticker.packId = packId;
    }
  }
  return stickers;
}

/**
 * v3.0.7: response shape keys for empty-result
 * diagnosis — key paths with value kinds to depth
 * 5 (e.g. data.viewer.actor.user_avatar:object),
 * capped so logs stay one line.
 */
function shapeKeys(parsed) {
  const out = [];
  const seen = new WeakSet();
  (function walk(node, path, depth) {
    if (out.length >= 48 || depth > 5) return;
    if (!node || typeof node !== "object") {
      if (path) out.push(`${path}:${node === null ? "null" : typeof node}`);
      return;
    }
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      out.push(`${path}:array(${node.length})`);
      if (node.length) walk(node[0], `${path}[]`, depth + 1);
      return;
    }
    if (path) out.push(`${path}:object`);
    for (const [key, value] of Object.entries(node)) {
      walk(value, path ? `${path}.${key}` : key, depth + 1);
      if (out.length >= 48) return;
    }
  })(parsed, "", 0);
  return out.join(",");
}

/** v3.0.7 harvested flyout variable variants (small tray sizes first). */
function buildFlyoutVariableVariants() {
  return [
    { fetchAnimatedStickers: true, height: 128, scale: 2, width: 128 },
    { fetchAnimatedStickers: true, height: 60, scale: 1, width: 60 },
    { fetchAnimatedStickers: false, height: 128, scale: 2, width: 128 }
  ];
}

/** v3.0.7 harvested avatar-tab variable variants (fetchAnimatedStickers included). */
function buildAvatarTabVariableVariants(viewer) {
  const base = {
    feedbackTargetID: viewer || null,
    fetchAnimatedStickers: true,
    stickerInterface: "MESSAGES"
  };
  return [
    { ...base, scale: 2, stickerHeight: 128, stickerWidth: 128 },
    { ...base, scale: 1, stickerHeight: 512, stickerWidth: 512 }
  ];
}

/** v3.0.7: GraphQL failure info (fbCode + message ≤200 chars) for diagnosis logs. */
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
  const message = String((first && (first.message || first.summary)) || source.message || "").slice(0, 200);
  return { code, message };
}

function buildStickerSearchVariables(query, opts = {}) {
  return {
    stickerWidth: Number(opts.width) > 0 ? Number(opts.width) : 64,
    stickerHeight: Number(opts.height) > 0 ? Number(opts.height) : 64,
    stickerInterface: "messages",
    query: String(query == null ? "" : query)
  };
}

/** Search: data.sticker_search.sticker_results edges. */
function parseStickerSearchResponse(parsed) {
  const edges = parsed
    && parsed.data
    && parsed.data.sticker_search
    && parsed.data.sticker_search.sticker_results
    && parsed.data.sticker_search.sticker_results.edges;
  const stickers = collectStickers(parsed, [edges]);
  return { stickers, packs: packsFromStickers(stickers) };
}

/**
 * Identify the avatar pack among fetched packs.
 * knownPackId (captured from a received SelfieSticker)
 * outranks name matching. Returns { pack, basis } with
 * basis "captured-pack-id" | "pack-name" | null.
 */
function identifyAvatarPack(packs, knownPackId) {
  const list = Array.isArray(packs) ? packs : [];
  if (knownPackId != null && String(knownPackId).trim() !== "") {
    const byId = list.find((p) => String(p.id) === String(knownPackId));
    if (byId) return { pack: byId, basis: "captured-pack-id" };
  }
  const byName = list.find((p) => p.avatarName || isAvatarPackName(p.name));
  if (byName) return { pack: byName, basis: "pack-name" };
  return { pack: null, basis: null };
}

/** Group stickers by emotion; unlabeled stickers land in `other`. */
function groupByEmotion(stickers) {
  const grouped = { love: [], anger: [], laugh: [], cry: [], other: [] };
  for (const sticker of Array.isArray(stickers) ? stickers : []) {
    const emotion = sticker.emotion || emotionOfLabel(sticker.label);
    if (emotion && grouped[emotion]) grouped[emotion].push(sticker);
    else grouped.other.push(sticker);
  }
  return grouped;
}

function pickByEmotion(stickers, emotion) {
  const wanted = String(emotion || "").toLowerCase();
  const grouped = groupByEmotion(stickers);
  if (grouped[wanted] && grouped[wanted].length) return grouped[wanted][0];
  return null;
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
 * Avatar pack fetcher. deps.postGraphql({docId,
 * friendlyName, variables, form}) is the FCA ZK
 * GraphQL transport; deps.getCurrentUserID supplies
 * `av` / feedbackTargetID.
 */
function createAvatarPack(deps = {}) {
  const postGraphql = typeof deps.postGraphql === "function" ? deps.postGraphql : null;
  const getCurrentUserID = typeof deps.getCurrentUserID === "function" ? deps.getCurrentUserID : null;
  const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
  const plog = (line) => {
    try { log(`[FCA ZK AvatarPack] ${line}`); } catch (_) { /* logging must never break a fetch */ }
  };
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : FETCH_TIMEOUT_MS;

  function viewerId() {
    try { return getCurrentUserID ? String(getCurrentUserID() || "") : ""; } catch (_) { return ""; }
  }

  function isSessionDead(err) {
    return err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint");
  }

  async function runQuery({ friendlyName, docIds, variables, variableVariants, label }) {
    if (!postGraphql) {
      throw packError(
        "ZK_AVATAR_GRAPHQL_UNAVAILABLE",
        "Avatar pack fetch needs the FCA ZK GraphQL transport, which is unavailable on this engine/session"
      );
    }
    const viewer = viewerId();
    // v3.0.7: variable variants advance per doc on
    // failure (1675012 / 1675030 / field_exception
    // are all variable-shape verdicts), and every
    // failure logs fbCode + the GraphQL error text.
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
            const err = packError("ZK_AVATAR_GRAPHQL_ERROR", info.message || "GraphQL error");
            err.fbCode = info.code;
            throw err;
          }
          return parsed;
        } catch (err) {
          if (isSessionDead(err)) throw err;
          lastErr = err;
          const info = graphqlErrorInfo(err);
          plog(`${label} doc=${docId} variant=${v} ok=no fbCode=${info.code == null ? "none" : info.code} error=${info.message || String((err && err.message) || err).slice(0, 200)}`);
        }
      }
    }
    throw lastErr || packError("ZK_AVATAR_QUERY_FAILED", `${label} failed for every doc candidate`);
  }

  async function searchStickers(query, opts = {}) {
    const parsed = await runQuery({
      friendlyName: STICKER_SEARCH_FRIENDLY_NAME,
      docIds: docCandidates("ZK_STICKER_SEARCH_DOC_ID", [STICKER_SEARCH_DOC_ID], opts.docId),
      variables: buildStickerSearchVariables(query, opts),
      label: "Sticker search"
    });
    return parseStickerSearchResponse(parsed);
  }

  function packResult({ pack, basis, verified, stickers, allPacks, route }) {
    const byEmotion = groupByEmotion(stickers);
    plog(
      `fetch route=${route} pack=${pack.id} basis=${basis} stickers=${stickers.length} ` +
        `love=${byEmotion.love.length} anger=${byEmotion.anger.length} laugh=${byEmotion.laugh.length} ` +
        `cry=${byEmotion.cry.length} other=${byEmotion.other.length}`
    );
    return { pack, basis, verified, route, stickers, byEmotion, allPacks: allPacks || [] };
  }

  async function tryFlyout(opts) {
    const parsed = await runQuery({
      friendlyName: FLYOUT_FRIENDLY_NAME,
      docIds: docCandidates("ZK_AVATAR_FLYOUT_DOC_ID", FLYOUT_DOC_IDS, opts.flyoutDocId),
      variableVariants: buildFlyoutVariableVariants(),
      label: "Avatar flyout"
    });
    const stickers = parseAvatarFlyoutResponse(parsed);
    if (!stickers.length) {
      plog(`flyout stickers=0 shape=${shapeKeys(parsed)}`);
      return null;
    }
    return packResult({
      pack: {
        id: opts.knownPackId ? String(opts.knownPackId) : "avatar",
        name: "Avatar stickers",
        stickerCount: stickers.length,
        avatarName: true
      },
      basis: "avatar-flyout",
      verified: true,
      stickers,
      route: "flyout"
    });
  }

  async function tryAvatarTab(opts) {
    const viewer = viewerId();
    const parsed = await runQuery({
      friendlyName: AVATAR_TAB_FRIENDLY_NAME,
      docIds: docCandidates("ZK_AVATAR_TAB_DOC_ID", AVATAR_TAB_DOC_IDS, opts.avatarTabDocId),
      variableVariants: buildAvatarTabVariableVariants(viewer),
      label: "Avatar tab"
    });
    const stickers = collectStickers(parsed, []);
    if (!stickers.length) {
      plog(`avatar-tab stickers=0 shape=${shapeKeys(parsed)}`);
      return null;
    }
    return packResult({
      pack: {
        id: opts.knownPackId ? String(opts.knownPackId) : "avatar",
        name: "Avatar stickers",
        stickerCount: stickers.length,
        avatarName: true
      },
      basis: "avatar-tab",
      verified: true,
      stickers,
      route: "avatar-tab"
    });
  }

  async function tryTrayPack(opts) {
    const trayParsed = await runQuery({
      friendlyName: TRAY_FRIENDLY_NAME,
      docIds: docCandidates("ZK_STICKER_TRAY_DOC_ID", TRAY_DOC_IDS, opts.trayDocId),
      variables: { feedbackID: null, scale: 1, stickerInterface: "MESSAGES" },
      label: "Sticker tray"
    });
    const { packs } = parseTrayResponse(trayParsed);
    if (!packs.length) {
      plog(`tray packs=0 shape=${shapeKeys(trayParsed)}`);
      return null;
    }
    const { pack, basis } = identifyAvatarPack(packs, opts.knownPackId);
    if (!pack) {
      const names = packs.slice(0, 8).map((p) => `${p.id}:${p.name || "?"}`).join("|");
      plog(`tray packs=${packs.length} avatarPack=none names=${names}`);
      return null;
    }
    const packParsed = await runQuery({
      friendlyName: PACK_FRIENDLY_NAME,
      docIds: docCandidates("ZK_STICKER_PACK_DOC_ID", PACK_DOC_IDS, opts.packDocId),
      variables: { packID: String(pack.id), scale: 1, stickerHeight: 512, stickerWidth: 512 },
      label: "Pack content"
    });
    const stickers = parsePackContentResponse(packParsed);
    if (!stickers.length) {
      plog(`pack-content pack=${pack.id} stickers=0 shape=${shapeKeys(packParsed)}`);
      return null;
    }
    pack.stickerCount = stickers.length;
    return packResult({
      pack,
      basis,
      verified: basis === "captured-pack-id",
      stickers,
      allPacks: packs,
      route: "tray-pack"
    });
  }

  async function trySearch(opts) {
    const queries = Array.isArray(opts.queries) && opts.queries.length
      ? opts.queries.map(String)
      : ["avatar", ...AVATAR_EMOTIONS.flatMap((e) => EMOTION_SEARCH_TERMS[e])];
    const byId = new Map();
    const packsById = new Map();
    let searches = 0;
    let lastErr = null;
    for (const query of queries) {
      try {
        const { stickers, packs } = await searchStickers(query, opts);
        searches += 1;
        for (const sticker of stickers) {
          if (!byId.has(sticker.id)) byId.set(sticker.id, sticker);
        }
        for (const pack of packs) {
          const existing = packsById.get(pack.id);
          if (!existing || pack.stickerCount > existing.stickerCount) packsById.set(pack.id, pack);
        }
      } catch (err) {
        if (isSessionDead(err)) throw err;
        lastErr = err;
      }
    }
    if (!searches) throw lastErr || packError("ZK_AVATAR_SEARCH_FAILED", "Sticker search failed for every term");
    const stickers = [...byId.values()];
    const packs = [...packsById.values()];
    const { pack, basis } = identifyAvatarPack(packs, opts.knownPackId);
    if (!pack) {
      plog(`search searches=${searches}/${queries.length} stickers=${stickers.length} packs=${packs.length} avatarPack=none`);
      return null;
    }
    const packStickers = stickers.filter((s) => String(s.packId) === String(pack.id));
    if (!packStickers.length) return null;
    return packResult({
      pack,
      basis,
      verified: basis === "captured-pack-id",
      stickers: packStickers,
      allPacks: packs,
      route: "search"
    });
  }

  /**
   * Fetch the bot account's avatar sticker pack.
   * Route order: flyout (own avatar stickers) →
   * avatar tab → tray+pack → sticker search.
   * opts.knownPackId: pack id captured from a received
   * SelfieSticker. opts.routes restricts the route
   * list (tests). Throws ZK_AVATAR_PACK_NOT_FOUND
   * with creation guidance when no route finds a pack.
   */
  async function fetchAvatarPack(opts = {}) {
    const routeFns = {
      flyout: tryFlyout,
      "avatar-tab": tryAvatarTab,
      "tray-pack": tryTrayPack,
      search: trySearch
    };
    const routes = Array.isArray(opts.routes) && opts.routes.length
      ? opts.routes.filter((r) => routeFns[r])
      : Object.keys(routeFns);
    let lastErr = null;
    for (const route of routes) {
      try {
        const result = await routeFns[route](opts);
        if (result) return result;
        plog(`route=${route} result=empty`);
      } catch (err) {
        if (isSessionDead(err)) throw err;
        lastErr = err;
        plog(`route=${route} ok=no reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      }
    }
    if (lastErr && lastErr.code === "ZK_AVATAR_GRAPHQL_UNAVAILABLE") throw lastErr;
    throw packError(
      "ZK_AVATAR_PACK_NOT_FOUND",
      "No avatar sticker pack found for this account. Create the avatar on the bot account " +
        "(Facebook app > Menu > Avatars) so the server mints the avatar pack, then retry."
    );
  }

  return { searchStickers, fetchAvatarPack };
}

module.exports = {
  createAvatarPack,
  buildStickerSearchVariables,
  buildFlyoutVariableVariants,
  buildAvatarTabVariableVariants,
  shapeKeys,
  graphqlErrorInfo,
  parseStickerSearchResponse,
  parseAvatarFlyoutResponse,
  parseTrayResponse,
  parsePackContentResponse,
  identifyAvatarPack,
  groupByEmotion,
  pickByEmotion,
  emotionOfLabel,
  isAvatarPackName,
  STICKER_SEARCH_DOC_ID,
  STICKER_SEARCH_FRIENDLY_NAME,
  FLYOUT_FRIENDLY_NAME,
  FLYOUT_DOC_IDS,
  AVATAR_TAB_FRIENDLY_NAME,
  AVATAR_TAB_DOC_IDS,
  TRAY_FRIENDLY_NAME,
  TRAY_DOC_IDS,
  PACK_FRIENDLY_NAME,
  PACK_DOC_IDS,
  AVATAR_EMOTIONS,
  EMOTION_SEARCH_TERMS
};
