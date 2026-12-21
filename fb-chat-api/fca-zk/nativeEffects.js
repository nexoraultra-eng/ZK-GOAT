"use strict";

/**
 * FCA ZK — true-native effects (original code by ZK Zihad)
 *
 * Two native surfaces stay (v3.1.0 cleanup — avatar and
 * bump removed at ZK Zihad's order, 2026-12-21):
 *   - TEXT EFFECTS: the LS label-46 send task carries
 *     text_effect_id + power_up_style +
 *     metadata_dataclass.power_up for the verified ids
 *     1-4 (love/gift_wrap/celebration/fire,
 *     zkTextEffects). Messenger itself renders the
 *     animation; gift + fire are live-proven
 *     (2026-12-21 09:32 +06). sendTextEffect is a
 *     strict LS-only send that never degrades to a
 *     plain message.
 *   - MUSIC STICKERS: true native via the XMA path
 *     (LS send_type 2/3 with media_content_fbid /
 *     audio_asset_id / attachment fbid, music.js).
 *     They need native ids (FB picker / IG catalog /
 *     EAAD / env doc); sendMusicNative refuses the
 *     audio fallback so a test result is never a
 *     lookalike. Native render+play proof is still
 *     pending on ZK Zihad's account — the public
 *     _music command keeps its audio fallback.
 *
 * Every send logs one line:
 *   [FCA ZK Native] kind=<effect|music> route=<ls|xma>
 *     ack=<messageID|otid|none> verify=<ok|fail|skip> ...
 * Native proof is the ack + fetch-back history. The
 * final render proof is always a human looking at
 * the chat.
 */

const zkErrors = require("../src/zkErrors");
const {
  resolveEffectInfo,
  getPowerUpFields,
  getCandidatePowerUpFields,
  EFFECT_CATALOG
} = require("../src/zkTextEffects");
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
 * the documented numeric power_up_style wire field and
 * marks the result candidate=true.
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
    // Candidate sends (nativetest-only, allowCandidate)
    // also carry the documented numeric power_up_style
    // wire field so the live proof tests the real
    // client shape, not text_effect_id alone.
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

  // Fetch-back verdict: true = message in history,
  // false = confirmed missing, null = history
  // unavailable (ack trusted, verdict unknown). Returns
  // { verdict, attachments } — attachments (when history
  // provided them) let callers log XMA evidence.
  async function verifyNative(threadID, messageID) {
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
        return { verdict: true, attachments, message: mine };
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
      // Name the XMA id candidate in the proof line —
      // the capture comparison reads asset vs cluster
      // straight off this log.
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
  listTextEffects,
  LS_SEND_LABEL,
  SEND_TYPE_TEXT,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA
};
