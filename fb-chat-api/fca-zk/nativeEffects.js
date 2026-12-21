"use strict";

/**
 * FCA ZK — true-native effects (original code by ZK Zihad, v2.9.96)
 *
 * Audit classification (2026-12-21):
 *   - TEXT EFFECTS are true native already: the LS label-46
 *     send task carries text_effect_id + power_up_style +
 *     metadata_dataclass.power_up for the verified ids 1-4
 *     (love/gift_wrap/celebration/fire, zkTextEffects).
 *     Messenger itself renders the animation. What was
 *     missing is a strict LS-only send that never degrades
 *     to a plain message, plus honest ack/verify logging —
 *     sendTextEffect below.
 *   - AVATAR EFFECTS in avatarEffect.js are IMAGE
 *     COMPOSITING (canvas frames + sharp animated WebP),
 *     presented with the unverified send_type 9 / source
 *     65556 pair. The visual is baked into an attachment —
 *     GIF-like, not Messenger-native rendering. Repo
 *     evidence for the true-native wire: a received native
 *     avatar effect lands as a SelfieSticker attachment
 *     (history typename SelfieSticker; mautrix-meta
 *     AttachmentType SelfieSticker=10). The derivable
 *     true-native send is therefore a re-share of a
 *     captured SelfieSticker (LS sticker/media shapes,
 *     same pattern as the music catalog). Creating a new
 *     selfie sticker from scratch has no wire shape in
 *     this repo — it needs a live capture, so
 *     sendAvatarNative throws ZK_NATIVE_NEEDS_CAPTURE
 *     when no captured entry is available instead of
 *     guessing or compositing.
 *   - MUSIC STICKERS are true native via the existing XMA
 *     path (LS send_type 2/3 with media_content_fbid /
 *     audio_asset_id / attachment fbid, music.js). They
 *     need native ids (capture catalog / IG session /
 *     configured doc); sendMusicNative refuses the audio
 *     fallback so a test result is never a lookalike.
 *
 * Every send logs one line:
 *   [FCA ZK Native] kind=<effect|avatar|music> route=<ls|xma>
 *     ack=<messageID|otid|none> verify=<ok|fail|skip> ...
 * Native proof is the ack + fetch-back history (for avatar:
 * a SelfieSticker-typed attachment in history). The final
 * render proof is always a human looking at the chat.
 *
 * v2.9.97 (US-region native IDs research, 2026-12-21):
 *   - Avatar power-ups AVATAR_LOVE/ANGER/LAUGH/CRY =
 *     1000-1003 (unverified, ghowk-fca 7.8.0 docs) ride
 *     payload.power_up_style on a label-46 text send —
 *     sendAvatarPowerUp, candidate-only, admin
 *     _nativetest avatarpower. This is the create-from-
 *     scratch avatar candidate; the SelfieSticker
 *     capture/re-share path above remains the other.
 *   - Candidate text effects (magic/seasonal) now carry
 *     the numeric power_up_style wire field on
 *     allowCandidate sends, so the proof tests the real
 *     client shape.
 *   - Music verify logs server XMA evidence
 *     (xmaLayout/xmaTemplate/xmaContent) read from
 *     history attachments via music.readXmaFields.
 *   - Geo-gating caveat: music/avatar features roll out
 *     by region/account; an ack does not prove render.
 *     Everything new stays verified=false until a live
 *     render is proven on ZK Zihad's account.
 */

const zkErrors = require("../src/zkErrors");
const {
  resolveEffectInfo,
  getPowerUpFields,
  getCandidatePowerUpFields,
  resolveAvatarPowerUp,
  listAvatarPowerUps,
  EFFECT_CATALOG
} = require("../src/zkTextEffects");
const musicCore = require("./music");
const avatarPackCore = require("./avatarPack");
const avatarCreateCore = require("./avatarCreate");

const LS_SEND_LABEL = "46";
const LS_SEND_TASK_ID = 400;
const LS_SEND_VERSION_ID = "24804310205905615";
const LS_SEND_SOURCE = 2097153;
const LS_TASK_TIMEOUT_MS = 8000;
const SEND_TYPE_TEXT = 1;
const SEND_TYPE_STICKER = 2;
const SEND_TYPE_MEDIA = 3;
// v3.0.0: native forward ("bump"). Messenger forwarding
// is a label-46 SendMessageTask variant: send_type 5
// (FORWARD) + forwarded_msg_id naming the original
// message, thread_id = destination thread (mautrix-meta
// SendMessageTask fields ForwardedMsgId /
// StripForwardedMsgCaption; table SendType FORWARD=5).
// The server copies the original content and stamps the
// forwarded marker (LSInsertMessage IsForwarded /
// ForwardScore) — no re-upload, no lookalike re-send.
const SEND_TYPE_FORWARD = 5;

function nativeError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.zkErrorClass = "validation";
  return err;
}

function classifiedError(err) {
  if (err && typeof err === "object" && !err.zkErrorClass) {
    try {
      err.zkErrorClass = zkErrors.classifyError(err).class;
    } catch (_) {
      /* frozen error object */
    }
  }
  return err;
}

function isSessionDead(err) {
  return Boolean(err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint"));
}

function isRateLimited(err) {
  if (!err) return false;
  if (err.zkErrorClass === "rate-limit") return true;
  const text = `${err.message || ""} ${err.code || ""} ${err.error || ""}`;
  return /rate.?limit|too many requests|temporarily blocked|RATE_LIMITED/i.test(text) || Number(err.code) === 32;
}

function errorText(err) {
  if (!err) return "";
  return String(err.message || err.error || err || "");
}

function generateOtid() {
  const high = BigInt(Date.now()) << 22n;
  const low = BigInt(Math.floor(Math.random() * 4194304));
  return String(high | low);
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

function dual(promise, callback) {
  if (typeof callback === "function") {
    promise.then((v) => callback(null, v), (e) => callback(e));
  }
  return promise;
}

// ---------- text effects (true native, LS power-up) ----------

/** Verified native text effects (captured power-up ids 1-4). */
function listTextEffects() {
  return EFFECT_CATALOG
    .filter((e) => e.kind === "text")
    .map((e) => ({
      name: e.name,
      id: e.id,
      emoji: e.emoji,
      label: e.label,
      verified: e.verified === true,
      powerUpName: e.powerUpName || null,
      source: e.source || null
    }));
}

/**
 * Label-46 payload for a native text effect. Strict mode
 * (default) only sends verified power-up effects (1-4);
 * unverified candidates (magic/seasonal) throw
 * ZK_NATIVE_UNVERIFIED_EFFECT so a test can never pass on
 * a guessed id. opts.allowCandidate (admin _nativetest
 * only) sends the candidate id with text_effect_id plus
 * the documented numeric power_up_style wire field
 * (v2.9.97) and marks the result candidate=true.
 */
function buildTextEffectLsPayload(effectInput, text, threadID, opts = {}) {
  const info = resolveEffectInfo(effectInput);
  if (!info) {
    throw nativeError(
      "ZK_NATIVE_UNKNOWN_EFFECT",
      `Unknown text effect. Use one of: ${listTextEffects().map((e) => e.name).join(", ")}`
    );
  }
  const candidate = info.verified !== true;
  if (candidate && opts.allowCandidate !== true) {
    throw nativeError(
      "ZK_NATIVE_UNVERIFIED_EFFECT",
      `Effect "${info.name}" has no verified native power-up id yet (candidate ${info.id}). ` +
        "Verified native effects: love, gift_wrap, celebration, fire."
    );
  }
  const body = String(text == null ? "" : text).trim();
  if (!body) throw nativeError("ZK_NATIVE_EMPTY_TEXT", "Text effect needs message text");
  if (threadID == null || String(threadID).trim() === "")
    throw nativeError("ZK_NATIVE_NO_THREAD", "Please pass a threadID");
  const otid = String(opts.otid || generateOtid());
  const metadata = { media_accessibility_metadata: { alt_text: null } };
  const payload = {
    thread_id: String(threadID),
    otid,
    source: LS_SEND_SOURCE,
    send_type: SEND_TYPE_TEXT,
    sync_group: 1,
    text: body,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: /(https?:\/\/|www\.)/i.test(body) ? 1 : 0,
    multitab_env: 0,
    text_effect_id: Number(info.id),
    metadata_dataclass: JSON.stringify(metadata)
  };
  const powerUp = getPowerUpFields(info.id);
  if (powerUp && String(powerUp.power_up_style) === String(info.id)) {
    payload.power_up_style = powerUp.power_up_style;
    metadata.power_up = powerUp.metadata_dataclass.power_up;
    payload.metadata_dataclass = JSON.stringify(metadata);
  } else if (candidate) {
    // v2.9.97: candidate sends (nativetest-only,
    // allowCandidate) also carry the documented numeric
    // power_up_style wire field so the live proof tests
    // the real client shape, not text_effect_id alone.
    const candidateFields = getCandidatePowerUpFields(info);
    if (candidateFields) {
      payload.power_up_style = candidateFields.power_up_style;
      if (candidateFields.metadata_dataclass) {
        metadata.power_up = candidateFields.metadata_dataclass.power_up;
        payload.metadata_dataclass = JSON.stringify(metadata);
      }
    }
  }
  if (opts.replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(opts.replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return { payload, otid, info, candidate };
}

function buildTextEffectLsTask(effectInput, text, threadID, opts = {}) {
  const { payload, otid, info, candidate } = buildTextEffectLsPayload(effectInput, text, threadID, opts);
  return {
    otid,
    info,
    candidate,
    lsTaskOpts: {
      taskType: "send_message_mqtt",
      versionId: LS_SEND_VERSION_ID,
      tasks: [{
        label: LS_SEND_LABEL,
        payload: JSON.stringify(payload),
        queue_name: String(threadID),
        task_id: LS_SEND_TASK_ID,
        failure_count: null
      }]
    }
  };
}

// ---------- avatar power-ups (candidate ids 1000-1003) ----------

/**
 * Label-46 payload for an avatar power-up send
 * (v2.9.97). AVATAR_LOVE/ANGER/LAUGH/CRY = 1000-1003
 * ride payload.power_up_style on a plain-text send
 * (ghowk-fca 7.8.0 docs table, unverified there too).
 * Always a candidate: reachable only through
 * api.zkNative.sendAvatarPowerUp (admin _nativetest),
 * never through public send paths — the catalog lives
 * outside EFFECT_CATALOG for exactly that reason.
 * Text defaults to a single space (the documented
 * avatar-effect usage sends a blank body and the
 * engine attaches the animation).
 */
function buildAvatarPowerUpLsPayload(nameInput, text, threadID, opts = {}) {
  const info = resolveAvatarPowerUp(nameInput);
  if (!info) {
    throw nativeError(
      "ZK_NATIVE_UNKNOWN_AVATAR_POWERUP",
      `Unknown avatar power-up. Use one of: ${listAvatarPowerUps().map((e) => e.short).join(", ")}`
    );
  }
  if (threadID == null || String(threadID).trim() === "")
    throw nativeError("ZK_NATIVE_NO_THREAD", "Please pass a threadID");
  const body = text == null || String(text).trim() === "" ? " " : String(text);
  const otid = String(opts.otid || generateOtid());
  const metadata = { media_accessibility_metadata: { alt_text: null } };
  const fields = getCandidatePowerUpFields(info);
  if (fields && fields.metadata_dataclass) {
    metadata.power_up = fields.metadata_dataclass.power_up;
  }
  const payload = {
    thread_id: String(threadID),
    otid,
    source: LS_SEND_SOURCE,
    send_type: SEND_TYPE_TEXT,
    sync_group: 1,
    text: body,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: /(https?:\/\/|www\.)/i.test(body) ? 1 : 0,
    multitab_env: 0,
    text_effect_id: Number(info.id),
    power_up_style: Number(info.id),
    metadata_dataclass: JSON.stringify(metadata)
  };
  if (opts.replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(opts.replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return { payload, otid, info, candidate: true };
}

function buildAvatarPowerUpLsTask(nameInput, text, threadID, opts = {}) {
  const { payload, otid, info, candidate } = buildAvatarPowerUpLsPayload(nameInput, text, threadID, opts);
  return {
    otid,
    info,
    candidate,
    lsTaskOpts: {
      taskType: "send_message_mqtt",
      versionId: LS_SEND_VERSION_ID,
      tasks: [{
        label: LS_SEND_LABEL,
        payload: JSON.stringify(payload),
        queue_name: String(threadID),
        task_id: LS_SEND_TASK_ID,
        failure_count: null
      }]
    }
  };
}

// ---------- avatar: captured SelfieSticker re-share ----------

/**
 * LS re-share tasks for a captured SelfieSticker entry
 * ({ stickerId, attachmentFbid }). Sticker shape first
 * (send_type 2 + sticker_id — the sticker's own id),
 * then media shape (send_type 3 + attachment_fbids).
 * Returns [] when the entry carries no usable id.
 */
function buildSelfieReshareTasks(entry, threadID, opts = {}) {
  if (!entry || typeof entry !== "object") return [];
  if (threadID == null || String(threadID).trim() === "") return [];
  const tid = String(threadID);
  const shapes = [];
  const stickerId = entry.stickerId != null && String(entry.stickerId).trim() !== ""
    ? String(entry.stickerId)
    : "";
  const attachmentFbid = entry.attachmentFbid != null && String(entry.attachmentFbid).trim() !== ""
    ? String(entry.attachmentFbid)
    : "";
  if (stickerId) shapes.push({ shape: "sticker", sendType: SEND_TYPE_STICKER, sendId: stickerId });
  if (attachmentFbid) shapes.push({ shape: "media", sendType: SEND_TYPE_MEDIA, sendId: attachmentFbid });
  const seen = new Set();
  const tasks = [];
  for (const { shape, sendType, sendId } of shapes) {
    const key = `${sendType}:${sendId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const otid = generateOtid();
    const payload = {
      thread_id: tid,
      otid,
      source: LS_SEND_SOURCE,
      send_type: sendType,
      sync_group: 1,
      text: null,
      initiating_source: 0,
      skip_url_preview_gen: 1,
      text_has_links: 0,
      multitab_env: 0,
      metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
    };
    if (sendType === SEND_TYPE_STICKER) payload.sticker_id = sendId;
    if (sendType === SEND_TYPE_MEDIA) payload.attachment_fbids = [sendId];
    if (opts.replyToMessage) {
      payload.reply_metadata = {
        reply_source_id: String(opts.replyToMessage),
        reply_source_type: 1,
        reply_type: 0
      };
    }
    tasks.push({
      shape,
      otid,
      lsTaskOpts: {
        taskType: "send_message_mqtt",
        versionId: LS_SEND_VERSION_ID,
        tasks: [{
          label: LS_SEND_LABEL,
          payload: JSON.stringify(payload),
          queue_name: tid,
          task_id: LS_SEND_TASK_ID,
          failure_count: null
        }]
      }
    });
  }
  return tasks;
}

/**
 * LS task for sending one avatar-pack sticker by id
 * (v3.0.0). Avatar stickers are ordinary pack stickers
 * once the server mints the pack: the native send is
 * send_type 2 + sticker_id (mautrix-meta SendType
 * STICKER=2; legacy Mercury sends the same sticker_id).
 * A received avatar sticker lands as a SelfieSticker
 * attachment, so verify accepts sticker OR selfie
 * history evidence and logs selfie=yes/no — the render
 * proof stays a human looking at the chat.
 */
function buildAvatarStickerLsTask(stickerId, threadID, opts = {}) {
  const id = stickerId != null ? String(stickerId).trim() : "";
  if (!id) throw nativeError("ZK_NATIVE_NO_STICKER_ID", "Avatar sticker send needs a sticker id");
  if (threadID == null || String(threadID).trim() === "")
    throw nativeError("ZK_NATIVE_NO_THREAD", "Please pass a threadID");
  const tid = String(threadID);
  const otid = String(opts.otid || generateOtid());
  const payload = {
    thread_id: tid,
    otid,
    source: LS_SEND_SOURCE,
    send_type: SEND_TYPE_STICKER,
    sync_group: 1,
    text: null,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: 0,
    multitab_env: 0,
    sticker_id: id,
    metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
  };
  if (opts.replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(opts.replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return {
    otid,
    stickerId: id,
    lsTaskOpts: {
      taskType: "send_message_mqtt",
      versionId: LS_SEND_VERSION_ID,
      tasks: [{
        label: LS_SEND_LABEL,
        payload: JSON.stringify(payload),
        queue_name: tid,
        task_id: LS_SEND_TASK_ID,
        failure_count: null
      }]
    }
  };
}

/** True when a history attachment is any sticker (plain or selfie). */
function isStickerAttachment(a) {
  if (!a || typeof a !== "object") return false;
  if (isSelfieStickerAttachment(a)) return true;
  const type = String(a.type || "");
  if (type === "sticker") return true;
  if (/sticker/i.test(String(a.typename || a.__typename || ""))) return true;
  return false;
}

/** True when a history attachment is a native SelfieSticker. */
function isSelfieStickerAttachment(a) {
  if (!a || typeof a !== "object") return false;
  if (String(a.type || "") === "selfie_sticker") return true;
  if (/selfie/i.test(String(a.typename || a.__typename || ""))) return true;
  // Legacy history formatter shape for unknown typenames.
  if (typeof a.error === "string" && /SelfieSticker/i.test(a.error)) return true;
  return false;
}

// ---------- engine core ----------

// ---------- native forward / bump (v3.0.0) ----------

/**
 * Label-46 payload for a native forward. The original
 * message is referenced by forwarded_msg_id exactly as
 * received (full "mid.$..." id); the server copies its
 * content into thread_id and marks it forwarded.
 * strip_forwarded_msg_caption: 0 keeps the original
 * caption/text, 1 strips it (opts.stripCaption).
 * No text/attachment fields ride along — the content
 * comes from the source message server-side.
 */
function buildForwardLsPayload(messageID, threadID, opts = {}) {
  const src = messageID == null ? "" : String(messageID).trim();
  if (!src) throw nativeError("ZK_NATIVE_NO_MESSAGE", "Forward needs the original messageID");
  if (threadID == null || String(threadID).trim() === "")
    throw nativeError("ZK_NATIVE_NO_THREAD", "Please pass a destination threadID");
  const otid = String(opts.otid || generateOtid());
  const metadata = { media_accessibility_metadata: { alt_text: null } };
  const payload = {
    thread_id: String(threadID),
    otid,
    source: LS_SEND_SOURCE,
    send_type: SEND_TYPE_FORWARD,
    sync_group: 1,
    text: null,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: 0,
    multitab_env: 0,
    forwarded_msg_id: src,
    strip_forwarded_msg_caption: opts.stripCaption === true ? 1 : 0,
    metadata_dataclass: JSON.stringify(metadata)
  };
  return { payload, otid, sourceMessageID: src };
}

function buildForwardLsTask(messageID, threadID, opts = {}) {
  const { payload, otid, sourceMessageID } = buildForwardLsPayload(messageID, threadID, opts);
  return {
    otid,
    sourceMessageID,
    lsTaskOpts: {
      taskType: "send_message_mqtt",
      versionId: LS_SEND_VERSION_ID,
      tasks: [{
        label: LS_SEND_LABEL,
        payload: JSON.stringify(payload),
        queue_name: String(threadID),
        task_id: LS_SEND_TASK_ID,
        failure_count: null
      }]
    }
  };
}

function createNativeEffects(deps = {}) {
  const lsTask = typeof deps.lsTask === "function" ? deps.lsTask : null;
  const verifySent = typeof deps.verifySent === "function" ? deps.verifySent : null;
  const fetchHistoryMessage = typeof deps.fetchHistoryMessage === "function"
    ? deps.fetchHistoryMessage
    : null;
  const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
  const nlog = (line) => {
    try { log(`[FCA ZK Native] ${line}`); } catch (_) { /* logging must never break a send */ }
  };
  const verifyDelayMs = Number(deps.verifyDelayMs) >= 0 ? Number(deps.verifyDelayMs) : 1200;
  const lsTimeoutMs = Number(deps.lsTimeoutMs) > 0 ? Number(deps.lsTimeoutMs) : LS_TASK_TIMEOUT_MS;

  function requireLs() {
    if (!lsTask) {
      throw nativeError(
        "ZK_NATIVE_LS_UNAVAILABLE",
        "Native effects need the Lightspeed transport (MQTT /ls_req), which is unavailable on this engine/session"
      );
    }
  }

  async function runLsTask(lsTaskOpts, label) {
    requireLs();
    return withTimeout(lsTask(lsTaskOpts), lsTimeoutMs, label);
  }

  // Fetch-back verdict: true = message in history (and,
  // when expectSelfie, carries a SelfieSticker attachment),
  // false = confirmed missing/wrong kind, null = history
  // unavailable (ack trusted, verdict unknown). Returns
  // { verdict, attachments } — attachments (when history
  // provided them) let callers log XMA/selfie evidence
  // (v2.9.97).
  async function verifyNative(threadID, messageID, { expectSelfie = false } = {}) {
    if (!messageID) return { verdict: null, attachments: [] };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && verifyDelayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
      if (fetchHistoryMessage) {
        let mine;
        try {
          mine = await withTimeout(
            fetchHistoryMessage(String(threadID), String(messageID)),
            6000,
            "Native send verify"
          );
        } catch (_) {
          return { verdict: null, attachments: [] };
        }
        if (mine == null) return { verdict: null, attachments: [] };
        if (mine === false) continue;
        const attachments = Array.isArray(mine.attachments) ? mine.attachments : [];
        if (!expectSelfie) return { verdict: true, attachments, message: mine };
        return { verdict: attachments.some(isSelfieStickerAttachment), attachments, message: mine };
      }
      if (verifySent) {
        let verdict;
        try {
          verdict = await withTimeout(
            verifySent(String(threadID), String(messageID)),
            6000,
            "Native send verify"
          );
        } catch (_) {
          return { verdict: null, attachments: [] };
        }
        if (verdict === true) return { verdict: true, attachments: [] };
        if (verdict === null) return { verdict: null, attachments: [] };
        continue;
      }
      return { verdict: null, attachments: [] };
    }
    return { verdict: false, attachments: [] };
  }

  // Compact XMA evidence from history attachments
  // (music stickers are server-built XMAs; the layout/
  // template/content ids prove what the server built).
  function xmaLogFields(attachments) {
    if (!Array.isArray(attachments) || !attachments.length) return "";
    if (typeof musicCore.readXmaFields !== "function") return "";
    for (const a of attachments) {
      const x = musicCore.readXmaFields(a);
      if (x && (x.xmaLayoutType != null || x.xmasTemplateType != null || x.loggingContentType)) {
        const parts = [];
        if (x.xmaLayoutType != null) parts.push(`xmaLayout=${x.xmaLayoutType}`);
        if (x.xmasTemplateType != null) parts.push(`xmaTemplate=${x.xmasTemplateType}`);
        if (x.loggingContentType) parts.push(`xmaContent=${String(x.loggingContentType).slice(0, 40)}`);
        return parts.length ? ` ${parts.join(" ")}` : "";
      }
    }
    return "";
  }

  function ackMessageID(ack, otid) {
    const id = ack && (ack.messageID || ack.messageId || ack.mid);
    return id ? String(id) : String(otid);
  }

  async function sendTextEffectImpl(effectInput, text, threadID, opts = {}) {
    const { lsTaskOpts, otid, info, candidate } = buildTextEffectLsTask(effectInput, text, threadID, opts);
    let ack;
    try {
      ack = await runLsTask(lsTaskOpts, "Native text effect LS task");
    } catch (err) {
      nlog(`kind=effect route=ls ack=none effect=${info.name} id=${info.id} verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    const messageID = ackMessageID(ack, otid);
    const { verdict } = await verifyNative(threadID, messageID);
    nlog(
      `kind=effect route=ls ack=${messageID} effect=${info.name} id=${info.id}` +
        `${candidate ? " candidate=yes" : ""} verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"}`
    );
    if (verdict === false) {
      const err = new Error(`Native text effect acked but not visible in thread (effect=${info.name})`);
      err.zkErrorClass = "network";
      err.code = "ZK_NATIVE_NOT_VISIBLE";
      throw err;
    }
    return {
      threadID: String(threadID),
      messageID,
      timestamp: Date.now(),
      kind: "effect",
      route: "ls",
      effect: info.name,
      effectId: info.id,
      candidate,
      verified: verdict === true,
      native: true
    };
  }

  async function forwardMessageImpl(messageID, threadID, opts = {}) {
    const { lsTaskOpts, otid, sourceMessageID } = buildForwardLsTask(messageID, threadID, opts);
    let ack;
    try {
      ack = await runLsTask(lsTaskOpts, "Native forward LS task");
    } catch (err) {
      nlog(`kind=forward route=ls ack=none src=${sourceMessageID} verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    const newMessageID = ackMessageID(ack, otid);
    const { verdict, message } = await verifyNative(threadID, newMessageID);
    // Forwarded-marker evidence from history: the server
    // stamps forwarded copies (LS IsForwarded). History
    // formatting exposes isForwarded when the field is
    // present; absent field = unknown, never a pass/fail
    // gate on its own — visibility is the gate, the
    // marker (and the "Forwarded" label in chat) is the
    // native proof.
    const forwarded = message && message.isForwarded === true
      ? "yes"
      : message && message.isForwarded === false ? "no" : "unknown";
    nlog(
      `kind=forward route=ls ack=${newMessageID} src=${sourceMessageID} ` +
        `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"} forwarded=${forwarded}`
    );
    if (verdict === false) {
      const err = new Error(`Native forward acked but not visible in thread (src=${sourceMessageID})`);
      err.zkErrorClass = "network";
      err.code = "ZK_NATIVE_NOT_VISIBLE";
      throw err;
    }
    return {
      threadID: String(threadID),
      messageID: newMessageID,
      sourceMessageID,
      timestamp: Date.now(),
      kind: "forward",
      route: "ls",
      forwarded: forwarded === "yes" ? true : forwarded === "no" ? false : null,
      verified: verdict === true,
      native: true
    };
  }

  async function sendAvatarPowerUpImpl(nameInput, text, threadID, opts = {}) {
    const { lsTaskOpts, otid, info } = buildAvatarPowerUpLsTask(nameInput, text, threadID, opts);
    let ack;
    try {
      ack = await runLsTask(lsTaskOpts, "Native avatar power-up LS task");
    } catch (err) {
      nlog(`kind=avatarpower route=ls ack=none effect=${info.name} id=${info.id} candidate=yes verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    const messageID = ackMessageID(ack, otid);
    const { verdict, attachments } = await verifyNative(threadID, messageID);
    const selfie = attachments.some(isSelfieStickerAttachment)
      ? "yes"
      : attachments.length ? "no" : "unknown";
    nlog(
      `kind=avatarpower route=ls ack=${messageID} effect=${info.name} id=${info.id} candidate=yes ` +
        `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"} selfie=${selfie}`
    );
    if (verdict === false) {
      const err = new Error(`Avatar power-up acked but not visible in thread (effect=${info.name})`);
      err.zkErrorClass = "network";
      err.code = "ZK_NATIVE_NOT_VISIBLE";
      throw err;
    }
    return {
      threadID: String(threadID),
      messageID,
      timestamp: Date.now(),
      kind: "avatarpower",
      route: "ls",
      effect: info.name,
      effectId: info.id,
      candidate: true,
      selfie: selfie === "yes",
      verified: verdict === true,
      native: true
    };
  }

  async function sendAvatarNativeImpl(entry, threadID, opts = {}) {
    const tasks = buildSelfieReshareTasks(entry, threadID, opts);
    if (!tasks.length) {
      nlog("kind=avatar route=ls ack=none verify=skip reason=needs-capture");
      throw nativeError(
        "ZK_NATIVE_NEEDS_CAPTURE",
        "No captured SelfieSticker to re-share. Send a native avatar effect in a bot group once " +
          "(it is captured automatically), then retry. Creating a selfie sticker from scratch " +
          "needs a live capture of the native send shape."
      );
    }
    let lastErr = null;
    for (const task of tasks) {
      let ack;
      try {
        ack = await runLsTask(task.lsTaskOpts, "Native avatar LS task");
      } catch (err) {
        if (isSessionDead(err) || isRateLimited(err)) throw classifiedError(err);
        lastErr = err;
        nlog(`kind=avatar route=ls ack=none shape=${task.shape} verify=skip reason=${errorText(err).slice(0, 80)}`);
        continue;
      }
      const messageID = ackMessageID(ack, task.otid);
      const { verdict } = await verifyNative(threadID, messageID, { expectSelfie: true });
      nlog(
        `kind=avatar route=ls ack=${messageID} shape=${task.shape} ` +
          `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"}`
      );
      if (verdict === true) {
        return {
          threadID: String(threadID),
          messageID,
          timestamp: Date.now(),
          kind: "avatar",
          route: "ls",
          shape: task.shape,
          verified: true,
          native: true
        };
      }
      if (verdict === null) {
        // Ack landed, history unavailable: trust the ack
        // but report verified=false (render proof pending).
        return {
          threadID: String(threadID),
          messageID,
          timestamp: Date.now(),
          kind: "avatar",
          route: "ls",
          shape: task.shape,
          verified: false,
          native: true
        };
      }
      lastErr = new Error(`Avatar re-share (${task.shape}) acked but no SelfieSticker in history`);
      lastErr.zkErrorClass = "network";
      lastErr.code = "ZK_NATIVE_NOT_VISIBLE";
    }
    throw classifiedError(lastErr || nativeError("ZK_NATIVE_NOT_VISIBLE", "Avatar re-share not visible"));
  }

  // v3.0.0: avatar pack fetch + by-id avatar sticker
  // send. The pack fetcher rides the documented
  // sticker-search GraphQL surface (avatarPack.js);
  // the send is the native LS sticker task.
  const avatarPack = avatarPackCore.createAvatarPack({
    postGraphql: typeof deps.postGraphql === "function" ? deps.postGraphql : null,
    getCurrentUserID: typeof deps.getCurrentUserID === "function" ? deps.getCurrentUserID : null,
    log: (line) => { try { log(line); } catch (_) { /* logging must never break a fetch */ } }
  });

  async function fetchAvatarPackImpl(opts = {}) {
    let result;
    try {
      result = await avatarPack.fetchAvatarPack(opts);
    } catch (err) {
      nlog(`kind=avatarpack route=graphql ack=none verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    nlog(
      `kind=avatarpack route=${result.route || "graphql"} pack=${result.pack.id} basis=${result.basis} ` +
        `stickers=${result.stickers.length} love=${result.byEmotion.love.length} ` +
        `anger=${result.byEmotion.anger.length} laugh=${result.byEmotion.laugh.length} ` +
        `cry=${result.byEmotion.cry.length} other=${result.byEmotion.other.length}`
    );
    return result;
  }

  async function sendAvatarStickerImpl(sticker, threadID, opts = {}) {
    const stickerId = sticker && typeof sticker === "object"
      ? (sticker.id != null ? sticker.id : sticker.stickerId)
      : sticker;
    const { lsTaskOpts, otid } = buildAvatarStickerLsTask(stickerId, threadID, opts);
    let ack;
    try {
      ack = await runLsTask(lsTaskOpts, "Native avatar sticker LS task");
    } catch (err) {
      nlog(`kind=avatarsticker route=ls ack=none sticker=${String(stickerId)} verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    const messageID = ackMessageID(ack, otid);
    const { verdict, attachments } = await verifyNative(threadID, messageID);
    const selfie = attachments.some(isSelfieStickerAttachment)
      ? "yes"
      : attachments.some(isStickerAttachment) ? "no" : attachments.length ? "no" : "unknown";
    const stickerVisible = attachments.some(isStickerAttachment);
    nlog(
      `kind=avatarsticker route=ls ack=${messageID} sticker=${String(stickerId)} ` +
        `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"} selfie=${selfie} stickerVisible=${stickerVisible ? "yes" : "no"}`
    );
    if (verdict === false) {
      const err = new Error("Avatar sticker acked but not visible in thread");
      err.zkErrorClass = "network";
      err.code = "ZK_NATIVE_NOT_VISIBLE";
      throw err;
    }
    return {
      threadID: String(threadID),
      messageID,
      timestamp: Date.now(),
      kind: "avatarsticker",
      route: "ls",
      stickerId: String(stickerId),
      selfie: selfie === "yes",
      stickerVisible,
      verified: verdict === true,
      native: true
    };
  }

  // v3.0.0: programmatic avatar creation for accounts
  // whose FB app has no Avatars option (BD app). The
  // creator probes first (idempotent), harvests editor
  // default config entries, saves once per candidate
  // shape, and verifies via the avatar pack fetch.
  const avatarCreator = avatarCreateCore.createAvatarCreator({
    postGraphql: typeof deps.postGraphql === "function" ? deps.postGraphql : null,
    getCurrentUserID: typeof deps.getCurrentUserID === "function" ? deps.getCurrentUserID : null,
    fetchAvatarPack: (opts) => avatarPack.fetchAvatarPack(opts),
    log: (line) => { try { log(line); } catch (_) { /* logging must never break creation */ } }
  });

  async function createAvatarDefaultImpl(opts = {}) {
    let result;
    try {
      result = await avatarCreator.createAvatarDefault(opts);
    } catch (err) {
      nlog(`kind=avatarcreate route=graphql ack=none verify=skip reason=${errorText(err).slice(0, 80)}`);
      throw classifiedError(err);
    }
    nlog(
      `kind=avatarcreate route=graphql created=${result.created ? "yes" : "no"} existed=${result.alreadyExisted ? "yes" : "no"} ` +
        `verified=${result.verified ? "ok" : "skip"} stickers=${result.stickers.length} entries=${result.entries.length}` +
        `${result.save ? ` style=${result.save.style} shape=${result.save.shape}` : ""}`
    );
    return result;
  }

  async function sendMusicNativeImpl(track, threadID, opts = {}) {
    const t = musicCore.normalizeTrack(track, track && track.source) || {};
    if (!musicCore.hasNativeMusicIds(t)) {
      nlog("kind=music route=xma ack=none verify=skip reason=no-native-ids");
      throw nativeError(
        "ZK_NATIVE_NO_MUSIC_IDS",
        "Track has no native music ids (media_content_fbid / audio_asset_id). " +
          "Native music needs a captured sticker, an IG session (ZK_IG_SESSIONID), or a configured search doc."
      );
    }
    const attempts = musicCore.buildNativeMusicTasks(t, threadID, opts);
    if (!attempts.length) {
      throw nativeError("ZK_NATIVE_NO_MUSIC_IDS", "No native music send shape could be built for this track");
    }
    let lastErr = null;
    for (const attempt of attempts) {
      let ack;
      try {
        ack = await runLsTask(attempt.lsTaskOpts, "Native music LS task");
      } catch (err) {
        if (isSessionDead(err) || isRateLimited(err)) throw classifiedError(err);
        lastErr = err;
        nlog(`kind=music route=xma ack=none shape=${attempt.kind} verify=skip reason=${errorText(err).slice(0, 80)}`);
        continue;
      }
      const messageID = ackMessageID(ack, attempt.otid);
      const { verdict, attachments } = await verifyNative(threadID, messageID);
      // v2.9.99: name the XMA id candidate in the proof
      // line — the capture comparison reads asset vs
      // cluster straight off this log.
      const idField = typeof musicCore.igXmaIdField === "function" ? musicCore.igXmaIdField(opts) : "asset";
      nlog(
        `kind=music route=xma ack=${messageID} shape=${attempt.kind} ` +
          `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"}${xmaLogFields(attachments)} ` +
          `source=${t.source || "unknown"} idfield=${idField} asset=${t.audioAssetId ? "yes" : "no"} ` +
          `cluster=${t.audioClusterId ? "yes" : "no"} canonical=${t.musicCanonicalId ? "yes" : "no"} ` +
          `candidate=${t.verified ? "no" : "yes"}`
      );
      if (verdict === false) {
        lastErr = new Error(`Native music (${attempt.kind}) acked but not visible in thread`);
        lastErr.zkErrorClass = "network";
        lastErr.code = "ZK_NATIVE_NOT_VISIBLE";
        continue;
      }
      return {
        threadID: String(threadID),
        messageID,
        timestamp: Date.now(),
        kind: "music",
        route: "xma",
        shape: attempt.kind,
        title: t.title,
        artist: t.artist,
        source: t.source || "unknown",
        idField: typeof musicCore.igXmaIdField === "function" ? musicCore.igXmaIdField(opts) : "asset",
        candidate: !t.verified,
        verified: verdict === true,
        native: true
      };
    }
    throw classifiedError(lastErr || nativeError("ZK_NATIVE_NOT_VISIBLE", "Native music send not visible"));
  }

  return {
    sendTextEffect: (effect, text, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendTextEffectImpl(effect, text, threadID, opts || {}), callback);
    },
    sendAvatarNative: (entry, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendAvatarNativeImpl(entry, threadID, opts || {}), callback);
    },
    sendAvatarPowerUp: (name, text, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendAvatarPowerUpImpl(name, text, threadID, opts || {}), callback);
    },
    sendMusicNative: (track, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendMusicNativeImpl(track, threadID, opts || {}), callback);
    },
    sendAvatarSticker: (sticker, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendAvatarStickerImpl(sticker, threadID, opts || {}), callback);
    },
    forwardMessage: (messageID, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(forwardMessageImpl(messageID, threadID, opts || {}), callback);
    },
    fetchAvatarPack: (opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(fetchAvatarPackImpl(opts || {}), callback);
    },
    createAvatarDefault: (opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(createAvatarDefaultImpl(opts || {}), callback);
    },
    listTextEffects,
    listAvatarPowerUps
  };
}

module.exports = {
  createNativeEffects,
  buildTextEffectLsPayload,
  buildTextEffectLsTask,
  buildAvatarPowerUpLsPayload,
  buildAvatarPowerUpLsTask,
  buildSelfieReshareTasks,
  buildAvatarStickerLsTask,
  buildForwardLsPayload,
  buildForwardLsTask,
  isSelfieStickerAttachment,
  isStickerAttachment,
  listTextEffects,
  listAvatarPowerUps,
  LS_SEND_LABEL,
  SEND_TYPE_TEXT,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA,
  SEND_TYPE_FORWARD
};
