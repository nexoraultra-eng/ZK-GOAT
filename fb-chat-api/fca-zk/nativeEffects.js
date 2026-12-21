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
 */

const zkErrors = require("../src/zkErrors");
const { resolveEffectInfo, getPowerUpFields, EFFECT_CATALOG } = require("../src/zkTextEffects");
const musicCore = require("./music");

const LS_SEND_LABEL = "46";
const LS_SEND_TASK_ID = 400;
const LS_SEND_VERSION_ID = "24804310205905615";
const LS_SEND_SOURCE = 2097153;
const LS_TASK_TIMEOUT_MS = 8000;
const SEND_TYPE_TEXT = 1;
const SEND_TYPE_STICKER = 2;
const SEND_TYPE_MEDIA = 3;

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
      powerUpName: e.powerUpName || null
    }));
}

/**
 * Label-46 payload for a native text effect. Strict mode
 * (default) only sends verified power-up effects (1-4);
 * unverified candidates (magic/seasonal) throw
 * ZK_NATIVE_UNVERIFIED_EFFECT so a test can never pass on
 * a guessed id. opts.allowCandidate sends the candidate
 * id with text_effect_id only (no invented power-up
 * fields) and marks the result candidate=true.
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
  // unavailable (ack trusted, verdict unknown).
  async function verifyNative(threadID, messageID, { expectSelfie = false } = {}) {
    if (!messageID) return null;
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
          return null;
        }
        if (mine == null) return null;
        if (mine === false) continue;
        if (!expectSelfie) return true;
        const attachments = Array.isArray(mine.attachments) ? mine.attachments : [];
        return attachments.some(isSelfieStickerAttachment) ? true : false;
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
          return null;
        }
        if (verdict === true) return true;
        if (verdict === null) return null;
        continue;
      }
      return null;
    }
    return false;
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
    const verdict = await verifyNative(threadID, messageID);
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
      const verdict = await verifyNative(threadID, messageID, { expectSelfie: true });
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
      const verdict = await verifyNative(threadID, messageID);
      nlog(
        `kind=music route=xma ack=${messageID} shape=${attempt.kind} ` +
          `verify=${verdict === true ? "ok" : verdict === false ? "fail" : "skip"}`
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
    sendMusicNative: (track, threadID, opts, callback) => {
      if (typeof opts === "function") { callback = opts; opts = {}; }
      return dual(sendMusicNativeImpl(track, threadID, opts || {}), callback);
    },
    listTextEffects
  };
}

module.exports = {
  createNativeEffects,
  buildTextEffectLsPayload,
  buildTextEffectLsTask,
  buildSelfieReshareTasks,
  isSelfieStickerAttachment,
  listTextEffects,
  LS_SEND_LABEL,
  SEND_TYPE_TEXT,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA
};
