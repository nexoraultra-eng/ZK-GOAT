"use strict";

/**
 * ZK FCA engine (original, by ZK Zihad) — outbound messaging.
 *
 * Send paths:
 *   MQTT  publish /send_message2 and wait for the ack (mqtt.js
 *         waitForAck, 12s). An ack timeout throws so the zkEngine
 *         adapter can make its single HTTP fallback attempt.
 *   HTTP  POST /messaging/send/ (OldMessage / zkSendHttp) — used
 *         directly when MQTT is not connected, and by the adapter
 *         after an MQTT failure.
 *
 * Attachments are uploaded first (uploadAttachment) and referenced
 * by id. Text effects go through ../src/zkTextEffects: the MQTT
 * and HTTP payloads carry text_effect_id plus the captured
 * power-up fields (power_up_style + metadata_dataclass.power_up)
 * for the verified ids 1-4. Avatar effects (v2.9.5) have no
 * numeric id — a real one is a transparent animated WebP
 * attachment composited on-device by Messenger, so ZK FCA
 * composites it locally (../src/zkAvatarEffect) and sends it
 * with send_type 9 / source 65556 on MQTT (attachment + empty
 * body on HTTP); the verified text effect is only a fallback
 * when the avatar send itself fails.
 *
 * All public methods use the callback/promise duality: pass a
 * callback or await the returned promise.
 */

const fs = require("fs");
const path = require("path");
const zkErrors = require("../src/zkErrors");
const { getTextEffectId, getEffectInfo, getPowerUpFields, resolveEffectInfo } = require("../src/zkTextEffects");
const zkAvatarEffect = require("../src/zkAvatarEffect");

const SEND_URL = "https://www.facebook.com/messaging/send/";
const UPLOAD_URL = "https://www.facebook.com/ajax/mercury/upload.php?__a=1";
const TYPING_URL = "https://www.facebook.com/ajax/messaging/typ.php";
const MQTT_SEND_TOPIC = "/send_message2";
const MQTT_TYPING_TOPIC = "/thread_typing";
const ACK_TIMEOUT_MS = 12000;
const MAX_STREAM_BYTES = 100 * 1024 * 1024;

const EMOJI_SIZES = { small: "1", medium: "2", large: "3" };

let extToMime = null;
function mimeForFilename(filename) {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  if (!ext || ext === String(filename || "").toLowerCase()) return "application/octet-stream";
  if (!extToMime) {
    extToMime = {};
    try {
      const db = require("mime-db");
      for (const mime of Object.keys(db)) {
        const entry = db[mime];
        if (entry && Array.isArray(entry.extensions)) {
          for (const e of entry.extensions) {
            if (!extToMime[e]) extToMime[e] = mime;
          }
        }
      }
    } catch (_) {
      extToMime = {};
    }
  }
  return extToMime[ext] || "application/octet-stream";
}

function validationError(message) {
  const err = new Error(message);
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
  if (
    err &&
    typeof err === "object" &&
    (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")
  ) {
    zkErrors.setSessionState("dead", err.zkErrorClass);
  }
  return err;
}

function dual(promise, callback) {
  if (typeof callback === "function") {
    promise.then((v) => callback(null, v), (e) => callback(e));
  }
  return promise;
}

function generateOfflineThreadingId() {
  // 64-bit id: millisecond timestamp in the high bits, random low bits.
  const high = BigInt(Date.now()) << 22n;
  const low = BigInt(Math.floor(Math.random() * 4194304));
  return String(high | low);
}

function createSender(session, http, graphql, getMqtt, deps = {}) {
  // graphql is part of the factory contract; the send paths below
  // are MQTT + Mercury HTTP and do not need it today.
  void graphql;

  function mqttOf() {
    try {
      if (typeof getMqtt === "function") return getMqtt() || null;
      return getMqtt || null;
    } catch (_) {
      return null;
    }
  }

  function mqttConnected(mqtt) {
    if (!mqtt) return false;
    try {
      if (typeof mqtt.isConnected === "function") return mqtt.isConnected() === true;
      if (typeof mqtt.isMqttConnected === "function") return mqtt.isMqttConnected() === true;
      if (typeof mqtt.connected === "boolean") return mqtt.connected;
    } catch (_) {
      return false;
    }
    return false;
  }

  // ---------- Part A http compatibility ----------

  // Session-shaped keys that must never leak into a form body if a
  // builder is called with the wrong argument convention.
  const SESSION_FORM_KEYS = [
    "jar", "options", "deps", "setOptions", "getAppState", "getCurrentUserID",
    "keyNames", "syncIdentityFromJar", "requestCounter", "userID", "iUserID",
    "clientID", "sessionId", "mqttEndpoint", "region", "irisSeqId",
    "fbDtsg", "lsd", "spinR", "spinT"
  ];

  function callCommonFormBuilder(builder, extra) {
    // Part A's client exposes a session-bound buildCommonForm(extra);
    // the module-level builder is buildCommonForm(session, extra).
    // Arity distinguishes them; extra is merged again by the caller.
    const form = builder.length >= 2 ? builder(session, {}) : builder({});
    return form && typeof form === "object" ? form : null;
  }

  function commonForm(extra) {
    const fields = extra || {};
    let form = null;
    const builder =
      (http && typeof http.buildCommonForm === "function" && http.buildCommonForm) ||
      (deps && deps.buildCommonForm) ||
      null;
    if (builder) {
      try {
        form = callCommonFormBuilder(builder, fields);
      } catch (_) {
        form = null;
      }
    }
    if (!form) {
      try {
        const httpModule = require("./http");
        if (typeof httpModule.buildCommonForm === "function") {
          form = httpModule.buildCommonForm(session, {});
        }
      } catch (_) {
        /* fall through to the local builder */
      }
    }
    if (!form || typeof form !== "object") {
      const userID =
        session && typeof session.getCurrentUserID === "function"
          ? session.getCurrentUserID()
          : (session && session.userID) || "";
      form = {
        __user: userID || "",
        __a: "1",
        fb_dtsg: (session && session.fbDtsg) || "",
        lsd: (session && session.lsd) || "",
        __spin_r: (session && session.spinR) || "",
        __spin_b: "trunk",
        __spin_t: String(Math.floor(Date.now() / 1000))
      };
      if (form.fb_dtsg) {
        let sum = 0;
        const dtsg = String(form.fb_dtsg);
        for (let i = 0; i < dtsg.length; i++) sum += dtsg.charCodeAt(i);
        form.jazoest = `2${sum}`;
      }
    }
    const out = { ...form };
    for (const key of SESSION_FORM_KEYS) delete out[key];
    return { ...out, ...fields };
  }

  function parseResponseJson(text) {
    if (http && typeof http.parseFacebookJson === "function") {
      return http.parseFacebookJson(text);
    }
    try {
      const httpModule = require("./http");
      if (typeof httpModule.parseFacebookJson === "function") {
        return httpModule.parseFacebookJson(text);
      }
    } catch (_) {
      /* local parse below */
    }
    let body = String(text || "").trim();
    while (body.startsWith("for(;;);")) body = body.slice("for(;;);".length).trim();
    if (!body) return null;
    return JSON.parse(body);
  }

  function fbErrorFrom(parsed) {
    if (!parsed || typeof parsed !== "object") return null;
    const candidates = [parsed, parsed.payload].filter(
      (c) => c && typeof c === "object"
    );
    for (const c of candidates) {
      const code = c.error != null ? Number(c.error) : null;
      if (code != null && Number.isFinite(code) && code !== 0) {
        const err = new Error(
          c.errorDescription || c.errorSummary || c.error_description || `Facebook error ${code}`
        );
        err.code = code;
        err.error = code;
        return classifiedError(err);
      }
      if (Array.isArray(c.errors) && c.errors.length) {
        const first = c.errors[0] || {};
        const err = new Error(first.message || first.summary || "Facebook returned an error");
        if (first.code != null) err.code = first.code;
        return classifiedError(err);
      }
      if (typeof c.errorSummary === "string" && c.errorSummary) {
        return classifiedError(new Error(c.errorSummary));
      }
    }
    return null;
  }

  function normalizeHttpResponse(res) {
    if (res == null) return null;
    if (typeof res === "string") {
      let parsed = null;
      try {
        parsed = parseResponseJson(res);
      } catch (_) {
        parsed = null;
      }
      const fbErr = fbErrorFrom(parsed);
      if (fbErr) throw fbErr;
      return parsed;
    }
    const status =
      typeof res.status === "number"
        ? res.status
        : typeof res.statusCode === "number"
          ? res.statusCode
          : null;
    let parsed = null;
    if (typeof res.json === "function") {
      try {
        parsed = res.json();
      } catch (_) {
        parsed = null;
      }
    } else if (res.json && typeof res.json === "object") {
      parsed = res.json;
    } else if (res.data && typeof res.data === "object") {
      parsed = res.data;
    } else {
      const text =
        typeof res.body === "string"
          ? res.body
          : typeof res.text === "string"
            ? res.text
            : Buffer.isBuffer(res.body)
              ? res.body.toString("utf8")
              : "";
      if (text) {
        try {
          parsed = parseResponseJson(text);
        } catch (_) {
          parsed = null;
        }
      }
    }
    const fbErr = fbErrorFrom(parsed);
    if (fbErr) throw fbErr;
    if (status != null && status >= 400) {
      const err = new Error(`HTTP ${status} from Facebook endpoint`);
      err.statusCode = status;
      throw classifiedError(err);
    }
    return parsed;
  }

  async function postForm(url, form) {
    if (!http || typeof http.postForm !== "function") {
      const err = new Error("HTTP layer unavailable (postForm missing)");
      err.zkErrorClass = "network";
      throw err;
    }
    try {
      const res = await http.postForm(url, form);
      return normalizeHttpResponse(res);
    } catch (err) {
      throw classifiedError(err);
    }
  }

  async function postMultipart(url, fields, file) {
    if (http && typeof http.postMultipart === "function") {
      try {
        const res = await http.postMultipart(url, {
          ...fields,
          file: {
            buffer: file.buffer,
            filename: file.filename,
            contentType: file.contentType
          }
        });
        return normalizeHttpResponse(res);
      } catch (err) {
        throw classifiedError(err);
      }
    }
    // Fallback: direct fetch with the session cookie header.
    if (typeof fetch !== "function") {
      const err = new Error("HTTP layer unavailable (postMultipart missing)");
      err.zkErrorClass = "network";
      throw err;
    }
    const fd = new FormData();
    for (const key of Object.keys(fields)) {
      if (fields[key] != null) fd.append(key, String(fields[key]));
    }
    fd.append(
      "file",
      new Blob([file.buffer], { type: file.contentType }),
      file.filename
    );
    const headers = {};
    try {
      if (session && session.jar && typeof session.jar.headerFor === "function") {
        const cookie = await session.jar.headerFor("https://www.facebook.com/");
        if (cookie) headers.Cookie = String(cookie);
      }
    } catch (_) {
      /* proceed without an explicit cookie header */
    }
    const res = await fetch(url, { method: "POST", headers, body: fd });
    const text = await res.text();
    return normalizeHttpResponse({ status: res.status, body: text });
  }

  // ---------- message normalisation ----------

  function assertThreadID(threadID) {
    if (threadID == null || String(threadID).trim() === "") {
      throw validationError("Please pass a threadID to send the message to");
    }
    return String(threadID);
  }

  function normalizeMentionsForSend(msg, body) {
    const out = [];
    const raw = msg.mentions;
    if (!raw) return out;
    const pushMention = (id, tag) => {
      if (id == null || String(id) === "") return;
      const uid = String(id);
      const needle = typeof tag === "string" ? tag : "";
      if (!needle) return;
      const offset = body.indexOf(needle);
      if (offset < 0) return; // tag not present in body: skip, still send
      out.push({ id: uid, offset, length: needle.length });
    };
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        pushMention(item.id != null ? item.id : item.uid, item.tag || item.name);
      }
    } else if (typeof raw === "object") {
      for (const uid of Object.keys(raw)) pushMention(uid, raw[uid]);
    }
    return out;
  }

  function normalizeMessage(msg) {
    const source =
      typeof msg === "string"
        ? { body: msg }
        : msg && typeof msg === "object"
          ? msg
          : { body: msg == null ? "" : String(msg) };
    const out = { ...source };
    if (out.emoji != null && String(out.emoji) !== "" && !out.body) {
      out.body = String(out.emoji);
    }
    out.body = out.body == null ? "" : String(out.body);
    const attachments =
      out.attachment == null
        ? []
        : Array.isArray(out.attachment)
          ? out.attachment
          : [out.attachment];
    out.attachment = attachments;
    if (attachments.length) {
      const validation = zkErrors.validateAttachments(attachments);
      if (!validation.ok) throw validationError(validation.error);
    }
    const earlyEffectInfo = getEffectInfo(out);
    const hasContent =
      out.body.trim() !== "" ||
      attachments.length > 0 ||
      (out.sticker != null && String(out.sticker) !== "") ||
      (out.emoji != null && String(out.emoji) !== "") ||
      out.location != null ||
      (earlyEffectInfo && earlyEffectInfo.kind === "avatar") ||
      (out.url != null && String(out.url) !== "");
    if (!hasContent) {
      throw validationError("Message should have a body, attachment, sticker or emoji");
    }
    out.mentionsList = normalizeMentionsForSend(out, out.body);
    out.textEffectId = getTextEffectId(out);
    out.effectInfo = getEffectInfo(out);
    // ZK v2.9.5 avatar effects: no numeric wire id exists —
    // the send paths composite an animated WebP (bot avatar
    // + style animation + text bubble) via zkAvatarEffect
    // and send it as the attachment. An explicit attachment
    // from the caller always wins (the effect then cannot
    // apply and the attachment sends plain). The body is
    // the bubble text; an empty body falls back to the
    // style emoji so the bubble is never blank.
    out.avatarEffect = null;
    if (out.effectInfo && out.effectInfo.kind === "avatar" && !attachments.length) {
      out.avatarEffect = { name: out.effectInfo.name, style: out.effectInfo.style };
      if (!out.body) out.body = out.effectInfo.emoji || "";
    }
    return out;
  }

  function emojiSizeValue(msg) {
    if (msg.emojiSize == null) return null;
    const raw = String(msg.emojiSize).toLowerCase();
    return EMOJI_SIZES[raw] || (/^\d+$/.test(raw) ? raw : null);
  }

  // ---------- attachments ----------

  async function streamToBuffer(stream) {
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_STREAM_BYTES) {
        throw validationError("Attachment stream exceeds the maximum upload size");
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  async function fetchToBuffer(url) {
    if (typeof fetch !== "function") {
      throw validationError("Cannot fetch attachment URL without fetch support");
    }
    // v2.9.2: hard timeout — a hung cover/preview fetch must
    // surface as a classified network error (callers fall back
    // to a caption), never hang the send indefinitely.
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    if (timer && typeof timer.unref === "function") timer.unref();
    let res;
    try {
      res = await fetch(url, { signal: controller ? controller.signal : undefined });
    } catch (err) {
      if (controller && controller.signal.aborted) {
        const timeoutErr = new Error("Attachment URL fetch timed out after 10000ms");
        timeoutErr.zkErrorClass = "network";
        timeoutErr.code = "ZK_TIMEOUT";
        throw timeoutErr;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res.ok) {
      const err = new Error(`Attachment URL fetch failed (HTTP ${res.status})`);
      err.zkErrorClass = "network";
      err.statusCode = res.status;
      throw err;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_STREAM_BYTES) {
      throw validationError("Attachment exceeds the maximum upload size");
    }
    return {
      buffer: buf,
      contentType: res.headers.get("content-type") || undefined
    };
  }

  async function attachmentToFile(attachment) {
    if (attachment == null) throw validationError("Attachment should not be empty");
    let buffer = null;
    let filename = "";
    let contentType = "";

    if (Buffer.isBuffer(attachment)) {
      buffer = attachment;
    } else if (typeof attachment === "string") {
      if (/^https?:\/\//i.test(attachment)) {
        const fetched = await fetchToBuffer(attachment);
        buffer = fetched.buffer;
        contentType = fetched.contentType || "";
        filename = path.basename(new URL(attachment).pathname) || "file";
      } else {
        buffer = await fs.promises.readFile(attachment);
        filename = path.basename(attachment);
      }
    } else if (typeof attachment === "object") {
      filename =
        attachment.filename ||
        attachment.fileName ||
        attachment.name ||
        (attachment.path ? path.basename(String(attachment.path)) : "") ||
        "";
      contentType =
        attachment.contentType ||
        attachment.content_type ||
        attachment.mimeType ||
        (attachment.headers &&
          (attachment.headers["content-type"] || attachment.headers["Content-Type"])) ||
        "";
      if (Buffer.isBuffer(attachment.buffer)) buffer = attachment.buffer;
      else if (Buffer.isBuffer(attachment.data)) buffer = attachment.data;
      else if (attachment instanceof Uint8Array) buffer = Buffer.from(attachment);
      else if (typeof attachment.arrayBuffer === "function") {
        buffer = Buffer.from(await attachment.arrayBuffer());
      } else if (typeof attachment.pipe === "function" || typeof attachment.on === "function") {
        buffer = await streamToBuffer(attachment);
        if (!filename && attachment.path) filename = path.basename(String(attachment.path));
      } else if (typeof attachment.path === "string" && attachment.path) {
        buffer = await fs.promises.readFile(attachment.path);
      } else if (typeof attachment.url === "string" && /^https?:\/\//i.test(attachment.url)) {
        const fetched = await fetchToBuffer(attachment.url);
        buffer = fetched.buffer;
        if (!contentType) contentType = fetched.contentType || "";
        if (!filename) filename = path.basename(new URL(attachment.url).pathname) || "file";
      }
    }
    if (!buffer) {
      throw validationError("Attachment should be a stream, buffer, file path or URL");
    }
    if (!filename) filename = "file";
    if (!contentType) contentType = mimeForFilename(filename);
    const check = zkErrors.validateAttachments([{ size: buffer.length, filename }]);
    if (!check.ok) throw validationError(check.error);
    return { buffer, filename, contentType };
  }

  function findUploadMetadata(parsed, depth) {
    if (!parsed || typeof parsed !== "object" || (depth || 0) > 5) return null;
    if (Array.isArray(parsed.metadata) && parsed.metadata.length) {
      return parsed.metadata[0];
    }
    for (const key of Object.keys(parsed)) {
      const found = findUploadMetadata(parsed[key], (depth || 0) + 1);
      if (found) return found;
    }
    return null;
  }

  async function uploadAttachmentImpl(attachment) {
    const file = await attachmentToFile(attachment);
    const parsed = await postMultipart(UPLOAD_URL, commonForm(), file);
    const meta = findUploadMetadata(parsed, 0) || {};
    const id =
      meta.id ||
      meta.fbid ||
      meta.image_id ||
      meta.video_id ||
      meta.file_id ||
      meta.audio_id ||
      meta.attachment_id ||
      meta.attachmentID ||
      "";
    if (!id) {
      const err = new Error("Upload failed: no attachment id in Facebook response");
      err.zkErrorClass = "unknown";
      throw err;
    }
    let kind = "file";
    if (meta.image_id) kind = "image";
    else if (meta.video_id) kind = "video";
    else if (meta.audio_id) kind = "audio";
    else if (meta.file_id) kind = "file";
    else kind = zkErrors.detectAttachmentKind({ filename: file.filename, contentType: file.contentType });
    return {
      ID: String(id),
      id: String(id),
      attachmentID: String(id),
      kind,
      ids: [String(id)]
    };
  }

  function uploadAttachment(attachment, callback) {
    return dual(uploadAttachmentImpl(attachment).catch((e) => { throw classifiedError(e); }), callback);
  }

  async function uploadAll(attachments) {
    const uploaded = [];
    for (const att of attachments) {
      uploaded.push(await uploadAttachmentImpl(att));
    }
    return uploaded;
  }

  // ---------- MQTT send ----------

  function mqttPublish(mqtt, topic, payload, opts) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      try {
        const result = mqtt.publish(topic, payload, opts || { qos: 0 }, (err) =>
          done(err || null)
        );
        if (result && typeof result.then === "function") {
          result.then(() => done(null), (err) => done(err));
        } else if (mqtt.publish.length < 4) {
          done(null);
        }
      } catch (err) {
        done(err);
      }
    });
  }

  // ---------- effects (v2.9.5) ----------

  const sendLog = (deps && deps.log) || null;
  function logEffectSend(text) {
    try {
      if (sendLog && typeof sendLog.info === "function") sendLog.info("sendMessage", text);
      else require("npmlog").info("sendMessage", text);
    } catch (_) { /* logging must never break a send */ }
  }

  function botUserID() {
    try {
      if (session && typeof session.getCurrentUserID === "function")
        return String(session.getCurrentUserID() || "");
    } catch (_) { /* fall through */ }
    return session && session.userID ? String(session.userID) : "";
  }

  // Composite the avatar-effect WebP for a normalized message.
  // Returns the builder result ({buffer, truncated, ...}) or
  // null when compositing is unavailable/fails — send paths
  // then use the verified text-effect fallback.
  async function prepareAvatarWebp(msg) {
    const builder =
      (deps && typeof deps.buildAvatarEffect === "function" && deps.buildAvatarEffect) ||
      zkAvatarEffect.buildAvatarEffectWebp;
    const fetchAvatar =
      (deps && typeof deps.fetchAvatarBuffer === "function" && deps.fetchAvatarBuffer) ||
      zkAvatarEffect.fetchAvatarBuffer;
    let avatarBuffer = null;
    try {
      avatarBuffer = await fetchAvatar(botUserID(), {
        fetchImpl: (deps && deps.fetchImpl) || undefined
      });
    } catch (_) {
      avatarBuffer = null;
    }
    try {
      return await builder({
        effect: msg.avatarEffect.name,
        style: msg.avatarEffect.style,
        text: msg.body,
        avatarBuffer,
        userID: botUserID(),
        deps: { fetchImpl: (deps && deps.fetchImpl) || undefined }
      });
    } catch (_) {
      return null;
    }
  }

  function avatarFallbackEffectId(msg) {
    const info = (msg && msg.effectInfo) || resolveEffectInfo(msg && msg.avatarEffect && msg.avatarEffect.name);
    return info && info.fallbackId ? String(info.fallbackId) : null;
  }

  // Verified text-effect wire fields: text_effect_id plus the
  // captured power-up pair (numeric power_up_style and the
  // named metadata_dataclass.power_up.power_up_style) for
  // ids 1-4. Unverified candidates (magic/seasonal) keep
  // text_effect_id only — no invented power-up fields. The
  // power-up lookup keys off textEffectId (not effectInfo)
  // so a seasonal/avatar fallback retry — whose effectInfo
  // still names the candidate — gets the fallback's fields.
  function applyTextEffectToPayload(payload, msg) {
    if (!msg.textEffectId) return;
    payload.text_effect_id = msg.textEffectId;
    const powerUp = getPowerUpFields(msg.textEffectId);
    if (powerUp && String(powerUp.power_up_style) === String(msg.textEffectId)) {
      payload.power_up_style = powerUp.power_up_style;
      payload.metadata_dataclass = JSON.stringify(powerUp.metadata_dataclass);
    }
  }

  function applyTextEffectToForm(form, msg) {
    if (!msg.textEffectId) return;
    form.text_effect_id = msg.textEffectId;
    form["text_effect_ids[0]"] = msg.textEffectId;
    const powerUp = getPowerUpFields(msg.textEffectId);
    if (powerUp && String(powerUp.power_up_style) === String(msg.textEffectId)) {
      form.power_up_style = String(powerUp.power_up_style);
      form.metadata_dataclass = JSON.stringify(powerUp.metadata_dataclass);
    }
  }

  async function sendViaMqtt(msg, threadID, replyToMessage, isSingleUser) {
    const mqtt = mqttOf();
    if (!mqtt || !mqttConnected(mqtt)) {
      const err = new Error("MQTT not connected");
      err.zkErrorClass = "network";
      err.code = "MQTT_NOT_CONNECTED";
      throw err;
    }
    const uploaded = await uploadAll(msg.attachment);
    const offlineId = generateOfflineThreadingId();
    const payload = {
      body: msg.body,
      thread_id: threadID,
      message_id: offlineId,
      offline_threading_id: offlineId,
      timestamp: Date.now(),
      send_type: 1,
      is_group_thread: isSingleUser !== true
    };
    // v2.9.5 avatar effect: composite + upload the animated
    // WebP and send it the way Messenger does (send_type 9,
    // source 65556, empty body — the text lives in the
    // bubble). If the bubble had to truncate, the full text
    // stays as the body so nothing is lost. Compositing
    // failure degrades to the verified text effect.
    let avatarSent = false;
    if (msg.avatarEffect) {
      const built = await prepareAvatarWebp(msg);
      if (built && built.buffer) {
        const up = await uploadAttachmentImpl({
          buffer: built.buffer,
          filename: "zk-avatar-effect.webp",
          contentType: "image/webp"
        });
        uploaded.push(up);
        // Field names/types aligned with fca-nx's LS
        // label-46 send task (v2.9.6 cross-check):
        // numeric send_type/source, attachment_fbids as
        // string ids, empty body unless truncated.
        payload.send_type = 9;
        payload.source = 65556;
        payload.sync_group = 1;
        payload.body = built.truncated ? msg.body : "";
        payload.attachment_fbids = uploaded.map((u) => String(u.id));
        avatarSent = true;
        logEffectSend(
          `[ZK Send] via=mqtt effect=${msg.avatarEffect.name} wire=animated-webp send_type=9 bytes=${built.buffer.length} truncated=${Boolean(built.truncated)} (ZK Bot)`
        );
      } else {
        const fallbackId = avatarFallbackEffectId(msg);
        logEffectSend(
          `[ZK Send] via=mqtt effect=${msg.avatarEffect.name} wire=animated-webp FAILED — verified text fallback wireId=${fallbackId} (ZK Bot)`
        );
        if (fallbackId) msg = { ...msg, textEffectId: fallbackId, effectInfo: resolveEffectInfo(fallbackId) };
      }
    }
    if (!avatarSent) applyTextEffectToPayload(payload, msg);
    if (msg.sticker != null && String(msg.sticker) !== "") {
      payload.sticker_id = String(msg.sticker);
    }
    if (uploaded.length) payload.attachment_ids = uploaded.map((u) => u.id);
    const replyId = replyToMessage || msg.replyToMessage || msg.repliedToMessageId;
    if (replyId) payload.reply_to_message_id = String(replyId);
    if (msg.mentionsList.length) payload.mentions = msg.mentionsList;
    const emojiSize = emojiSizeValue(msg);
    if (emojiSize) payload.emoji_size = emojiSize;
    if (msg.location && typeof msg.location === "object") {
      payload.location = {
        latitude: msg.location.latitude,
        longitude: msg.location.longitude,
        current: Boolean(msg.location.current)
      };
    }
    if (msg.url) payload.share_url = String(msg.url);

    if (typeof mqtt.waitForAck !== "function") {
      const err = new Error("MQTT ack tracking unavailable");
      err.zkErrorClass = "network";
      throw err;
    }
    // Register the ack waiter BEFORE publishing so a fast echo
    // cannot race past it.
    const ackPromise = mqtt.waitForAck(offlineId, (deps && deps.ackTimeoutMs) || ACK_TIMEOUT_MS);
    ackPromise.catch(() => {});
    await mqttPublish(mqtt, MQTT_SEND_TOPIC, JSON.stringify(payload), { qos: 0 });
    const ack = await ackPromise;
    return {
      threadID,
      messageID: (ack && ack.messageID) || offlineId,
      timestamp: (ack && ack.timestamp) || Date.now()
    };
  }

  // ---------- HTTP send ----------

  function findMessageId(parsed, depth) {
    if (!parsed || typeof parsed !== "object" || (depth || 0) > 6) return "";
    const direct = parsed.message_id || parsed.messageId || parsed.messageID;
    if (direct) return String(direct);
    for (const key of Object.keys(parsed)) {
      const found = findMessageId(parsed[key], (depth || 0) + 1);
      if (found) return found;
    }
    return "";
  }

  async function sendViaHttp(msg, threadID, replyToMessage, isSingleUser) {
    const uploaded = await uploadAll(msg.attachment);
    // v2.9.5 avatar effect over HTTP: same composited WebP
    // as an image attachment with an empty body (full text
    // kept as body only when the bubble truncated).
    // Compositing failure degrades to the verified text
    // effect below.
    let avatarSent = false;
    let formBody = msg.body;
    if (msg.avatarEffect) {
      const built = await prepareAvatarWebp(msg);
      if (built && built.buffer) {
        const up = await uploadAttachmentImpl({
          buffer: built.buffer,
          filename: "zk-avatar-effect.webp",
          contentType: "image/webp"
        });
        uploaded.push(up);
        formBody = built.truncated ? msg.body : "";
        avatarSent = true;
        logEffectSend(
          `[ZK Send] via=http effect=${msg.avatarEffect.name} wire=animated-webp send_type=9 bytes=${built.buffer.length} truncated=${Boolean(built.truncated)} (ZK Bot)`
        );
      } else {
        const fallbackId = avatarFallbackEffectId(msg);
        logEffectSend(
          `[ZK Send] via=http effect=${msg.avatarEffect.name} wire=animated-webp FAILED — verified text fallback wireId=${fallbackId} (ZK Bot)`
        );
        if (fallbackId) msg = { ...msg, textEffectId: fallbackId, effectInfo: resolveEffectInfo(fallbackId) };
      }
    }
    const offlineId = generateOfflineThreadingId();
    const form = commonForm({
      client: "mercury",
      action_type: "ma-type:user-generated-message",
      message_id: offlineId,
      offline_threading_id: offlineId,
      source: "source:chat:web",
      body: formBody,
      has_attachment: uploaded.length ? "true" : "false",
      timestamp: String(Date.now()),
      signature_id: generateOfflineThreadingId().slice(-8)
    });
    if (isSingleUser === true) form.other_user_fbid = threadID;
    else form.thread_fbid = threadID;
    if (avatarSent) form.send_type = "9";

    if (msg.sticker != null && String(msg.sticker) !== "") {
      form.sticker_id = String(msg.sticker);
    }
    if (!avatarSent) applyTextEffectToForm(form, msg);
    const replyId = replyToMessage || msg.replyToMessage || msg.repliedToMessageId;
    if (replyId) form.replied_to_message_id = String(replyId);
    const emojiSize = emojiSizeValue(msg);
    if (emojiSize) form.emoji_size = emojiSize;
    if (msg.location && typeof msg.location === "object") {
      form["location[latitude]"] = String(msg.location.latitude != null ? msg.location.latitude : "");
      form["location[longitude]"] = String(msg.location.longitude != null ? msg.location.longitude : "");
      form["location[current]"] = msg.location.current ? "true" : "false";
    }
    if (msg.url) {
      form["shareable_attachment[share_type]"] = "100";
      form["shareable_attachment[share_url]"] = String(msg.url);
    }
    msg.mentionsList.forEach((mention, i) => {
      form[`profile_xmd[${i}][id]`] = mention.id;
      form[`profile_xmd[${i}][offset]`] = String(mention.offset);
      form[`profile_xmd[${i}][length]`] = String(mention.length);
      form[`profile_xmd[${i}][type]`] = "p";
    });
    const counters = { image: 0, video: 0, audio: 0, file: 0 };
    uploaded.forEach((up, i) => {
      const kindKey = counters[up.kind] != null ? up.kind : "file";
      form[`${kindKey}_ids[${counters[kindKey]}]`] = up.id;
      counters[kindKey] += 1;
      form[`attachment_ids[${i}]`] = up.id;
    });

    const parsed = await postForm(SEND_URL, form);
    const messageID = findMessageId(parsed, 0) || offlineId;
    return { threadID, messageID, timestamp: Date.now() };
  }

  // ---------- public send API ----------

  // ZK v2.8.0: unverified seasonal candidate ids degrade to
  // their verified fallback id once, then to whatever the
  // caller/adapter does next. Auth/checkpoint/rate-limit
  // failures never retry (they are not effect problems).
  async function withSeasonalFallback(normalized, attempt) {
    try {
      return await attempt(normalized);
    } catch (err) {
      const info = normalized && normalized.effectInfo;
      const cls = (err && err.zkErrorClass) || null;
      const retryable =
        info &&
        info.kind !== "avatar" &&
        info.verified === false &&
        info.fallbackId &&
        String(info.fallbackId) !== String(normalized.textEffectId) &&
        cls !== "auth" &&
        cls !== "checkpoint" &&
        cls !== "rate-limit";
      if (!retryable) throw err;
      const retryMsg = { ...normalized, textEffectId: String(info.fallbackId) };
      return attempt(retryMsg);
    }
  }

  // ZK v2.9.5: if the true avatar send (WebP upload/publish)
  // fails, retry ONCE as the verified text effect so the
  // message still lands with an animation. Auth/checkpoint/
  // rate-limit failures never retry, and neither does an ack
  // timeout (the avatar message may already have landed —
  // retrying would duplicate it).
  async function withAvatarFallback(normalized, attempt) {
    try {
      return await attempt(normalized);
    } catch (err) {
      const cls = (err && err.zkErrorClass) || null;
      const text = String((err && (err.error || err.message)) || err || "");
      const ackTimeout = /ack/i.test(text) && /timed out|timeout/i.test(text);
      const fallbackId = normalized && normalized.avatarEffect ? avatarFallbackEffectId(normalized) : null;
      const retryable =
        normalized &&
        normalized.avatarEffect &&
        fallbackId &&
        !ackTimeout &&
        cls !== "auth" &&
        cls !== "checkpoint" &&
        cls !== "rate-limit";
      if (!retryable) throw err;
      logEffectSend(
        `[ZK Send] effect=${normalized.avatarEffect.name} wire=animated-webp send failed class=${cls || "unknown"} — verified text fallback wireId=${fallbackId} (ZK Bot)`
      );
      const retryMsg = {
        ...normalized,
        avatarEffect: null,
        textEffectId: fallbackId,
        effectInfo: resolveEffectInfo(fallbackId),
        body: normalized.body || (normalized.effectInfo && normalized.effectInfo.emoji) || ""
      };
      return attempt(retryMsg);
    }
  }

  function sendMessage(msg, threadID, callback, replyToMessage, isSingleUser) {
    const promise = (async () => {
      const tid = assertThreadID(threadID);
      const normalized = normalizeMessage(msg);
      return withAvatarFallback(normalized, (m) =>
        withSeasonalFallback(m, async (mm) => {
          const mqtt = mqttOf();
          if (mqtt && mqttConnected(mqtt)) {
            return sendViaMqtt(mm, tid, replyToMessage, isSingleUser);
          }
          return sendViaHttp(mm, tid, replyToMessage, isSingleUser);
        })
      );
    })().catch((e) => { throw classifiedError(e); });
    return dual(promise, callback);
  }

  function OldMessage(msg, threadID, callback, replyToMessage, isSingleUser) {
    const promise = (async () => {
      const tid = assertThreadID(threadID);
      const normalized = normalizeMessage(msg);
      return withAvatarFallback(normalized, (m) =>
        withSeasonalFallback(m, (mm) => sendViaHttp(mm, tid, replyToMessage, isSingleUser))
      );
    })().catch((e) => { throw classifiedError(e); });
    return dual(promise, callback);
  }

  function zkSendHttp(msg, threadID, callbackOrReply, replyOrSingle, maybeSingle) {
    let callback = null;
    let replyToMessage;
    let isSingleUser;
    if (typeof callbackOrReply === "function") {
      callback = callbackOrReply;
      replyToMessage = replyOrSingle;
      isSingleUser = maybeSingle;
    } else {
      replyToMessage = callbackOrReply;
      isSingleUser = replyOrSingle;
    }
    return OldMessage(msg, threadID, callback, replyToMessage, isSingleUser);
  }

  // ---------- typing ----------

  async function doTyping(threadID, isTyping, opts) {
    const tid = String(threadID);
    const mqtt = mqttOf();
    if (mqtt && mqttConnected(mqtt)) {
      try {
        const userID =
          session && typeof session.getCurrentUserID === "function"
            ? session.getCurrentUserID()
            : (session && session.userID) || "";
        await mqttPublish(
          mqtt,
          MQTT_TYPING_TOPIC,
          JSON.stringify({
            thread_id: tid,
            is_typing: isTyping ? 1 : 0,
            sender_fbid: String(userID || "")
          }),
          { qos: 0 }
        );
        return;
      } catch (_) {
        /* fall through to HTTP */
      }
    }
    const form = commonForm({ typ: isTyping ? "1" : "0" });
    if (opts && opts.isSingleUser) form.other_user_fbid = tid;
    else form.thread_fbid = tid;
    await postForm(TYPING_URL, form);
  }

  function sendTypingIndicator(threadID, isTyping, options, callback) {
    // Legacy contract: sendTypingIndicator(threadID, callback) -> end(cb)
    if (typeof isTyping === "function") {
      const startCallback = isTyping;
      let started = false;
      const promise = (async () => {
        if (threadID == null || String(threadID) === "") return;
        await doTyping(threadID, true, {});
        started = true;
      })();
      promise.then(
        () => { try { startCallback(null); } catch (_) {} },
        (err) => { try { startCallback(classifiedError(err)); } catch (_) {} }
      );
      return function end(cb) {
        const finish = () => { if (typeof cb === "function") cb(null); };
        if (!started && threadID == null) {
          finish();
          return;
        }
        doTyping(threadID, false, {}).then(finish, finish);
      };
    }
    let opts = options;
    let cb = callback;
    if (typeof opts === "function") {
      cb = opts;
      opts = {};
    }
    opts = opts && typeof opts === "object" ? opts : {};
    const promise = (async () => {
      if (threadID == null || String(threadID) === "") {
        throw validationError("Please pass a threadID for the typing indicator");
      }
      await doTyping(threadID, Boolean(isTyping), opts);
      if (isTyping && opts.autoStop === true && Number(opts.duration) > 0) {
        const timer = setTimeout(() => {
          doTyping(threadID, false, opts).catch(() => {});
        }, Number(opts.duration));
        if (timer && typeof timer.unref === "function") timer.unref();
      }
    })().catch((e) => { throw classifiedError(e); });
    return dual(promise, cb);
  }

  return {
    sendMessage,
    OldMessage,
    zkSendHttp,
    sendTypingIndicator,
    uploadAttachment
  };
}

module.exports = {
  createSender,
  generateOfflineThreadingId
};
