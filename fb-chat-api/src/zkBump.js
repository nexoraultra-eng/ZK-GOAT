"use strict";

/**
 * ZK Bump — native Messenger bump wire (v2.9.12).
 *
 * Research summary (2026-12-18):
 * - E2EE (Armadillo) bump is a dedicated content type:
 *   Armadillo.Content.bumpExistingMessage = 11, carrying
 *   BumpExistingMessage { WACommon.MessageKey key = 1 }
 *   (fca-nx vendored ArmadilloApplication.proto; mautrix-meta
 *   bridges it as "Bumped a message" with the key as reply
 *   override). A MessageKey is { thread, fromMe, id, sender }.
 * - Non-E2EE Lightspeed: no public capture exists. mautrix-meta
 *   and meta-extra have no bump task label, no bump send_type
 *   and no bump column in LSInsertMessage (indexes 0-80);
 *   LSBumpThread is inbox thread bumping, unrelated. Known
 *   SendType values: 1 text, 2 sticker, 3 media, 5 forward,
 *   6 share, 7 external media, 9 avatar effect. The only
 *   plausible inbound carriers for a bump marker are
 *   MetadataDataclass (LSInsertMessage index 67), ReplyType
 *   (42), MessageRenderingType (13) or unrecognized indexes.
 * - The only FCA implementations of bumpMessage are
 *   neokex-lineage (not used here) or placeholders.
 *
 * So the LS send below mirrors the E2EE semantics with the
 * LS payload conventions used by sibling features:
 * reference fields next to reply_metadata (forward uses
 * forwarded_msg_id the same way), plus a bump entry in
 * metadata_dataclass (power-ups ride the dataclass the same
 * way). Success requires a messageID-bearing ack; a
 * fetch-back scan then looks for server-stored bump markers
 * so the caller can tell a native bump from a plain quote.
 * Native rendering itself can only be confirmed live.
 */

const BUMP_LS_LABEL = "46";
const BUMP_LS_VERSION_ID = "24804310205905615";
const BUMP_LS_SOURCE = 2097153; // JEWEL_THREAD_LIST, same as other ZK LS sends
const SEND_TYPE_TEXT = 1;

function generateBumpOtid(now = Date.now()) {
  return (BigInt(now) << 22n).toString();
}

/**
 * metadata_dataclass bump entry. Mirrors the MessageKey
 * shape of the E2EE BumpExistingMessage: original message
 * id + original sender + original timestamp when known.
 */
function buildBumpDataclass({ messageID, originalSenderID, originalTimestampMs } = {}) {
  const bump = { bumped_message_id: String(messageID) };
  if (originalSenderID != null && String(originalSenderID) !== "")
    bump.bumped_sender_id = String(originalSenderID);
  const ts = Number(originalTimestampMs);
  if (Number.isFinite(ts) && ts > 0) bump.bumped_timestamp_ms = Math.trunc(ts);
  return { bump };
}

/**
 * Lightspeed label-46 payload for a native bump. The bump
 * reference rides three convention-consistent carriers so
 * whichever the server honors takes effect; unknown keys
 * are ignored by LS payload parsing, and reply_metadata
 * guarantees the result still quotes the original at the
 * chat bottom if every bump field is ignored.
 */
function buildBumpLsPayload({ messageID, threadID, text, originalSenderID, originalTimestampMs, otid } = {}) {
  const mid = String(messageID);
  return {
    thread_id: String(threadID),
    otid: String(otid || generateBumpOtid()),
    source: BUMP_LS_SOURCE,
    send_type: SEND_TYPE_TEXT,
    sync_group: 1,
    text: text ? String(text) : null,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: 0,
    multitab_env: 0,
    bumped_msg_id: mid,
    bump_message_id: mid,
    metadata_dataclass: JSON.stringify(
      buildBumpDataclass({ messageID: mid, originalSenderID, originalTimestampMs })
    ),
    reply_metadata: {
      reply_source_id: mid,
      reply_source_type: 1,
      reply_type: 0
    }
  };
}

/** lsTask option bag for the bump send (send_message_mqtt ack routing). */
function buildBumpLsTask({ messageID, threadID, text, originalSenderID, originalTimestampMs, otid } = {}) {
  const payload = buildBumpLsPayload({ messageID, threadID, text, originalSenderID, originalTimestampMs, otid });
  return {
    taskType: "send_message_mqtt",
    versionId: BUMP_LS_VERSION_ID,
    tasks: [{
      label: BUMP_LS_LABEL,
      payload: JSON.stringify(payload),
      queue_name: String(threadID),
      task_id: 0,
      failure_count: null
    }]
  };
}

const BUMP_KEY_RE = /bump/i;
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_NODES = 400;
const MAX_BUMP_HITS = 8;

function isTruthyMarker(value) {
  if (value === true) return true;
  if (typeof value === "number") return value > 0;
  if (typeof value === "string") return value.trim() !== "" && value.trim().toLowerCase() !== "false";
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return false;
}

// Keys whose VALUES must never reach a capture log line
// (cookie/token material). Matched per key name only.
const SENSITIVE_KEY_RE = /dtsg|app_?state|cookie|password|passwd|secret|credential|access_?token|auth_?token|session_?id/i;
const SENSITIVE_KEYS = new Set(["xs", "datr", "sb", "fr", "c_user", "i_user", "wd", "presence"]);

function isSensitiveKey(key) {
  const k = String(key);
  return SENSITIVE_KEYS.has(k) || SENSITIVE_KEY_RE.test(k);
}

function truncStr(value, max = 120) {
  const s = String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Bounded scalar summary for capture logs; undefined = skip. */
function scalarSummary(value, max = 120) {
  if (value === null) return null;
  if (typeof value === "string") return truncStr(value, max);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  return undefined;
}

/** Bounded summary of any value (objects become truncated JSON). */
function valueSummary(value, max = 160) {
  const scalar = scalarSummary(value, max);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value)) return `[array:${value.length}]`;
  if (value && typeof value === "object") {
    try {
      const json = JSON.stringify(value, (key, v) => {
        if (key && isSensitiveKey(key)) return undefined;
        return typeof v === "string" ? truncStr(v, 80) : v;
      });
      return truncStr(json || "{}", max);
    } catch (_) {
      return "[object]";
    }
  }
  return undefined;
}

/**
 * Scan a message object for server-stored bump markers
 * (any truthy bump-named key, or a bump entry inside
 * metadata_dataclass given as object or JSON string).
 * Bounded deep scan; returns [{ path, value }] hits with
 * bounded value summaries (v2.9.14 capture logging).
 */
function collectBumpHits(raw) {
  const hits = [];
  let nodes = 0;
  const seen = new Set();

  function scan(value, path, depth) {
    if (hits.length >= MAX_BUMP_HITS || depth > MAX_SCAN_DEPTH || nodes > MAX_SCAN_NODES) return;
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    nodes += 1;
    for (const key of Object.keys(value)) {
      const child = value[key];
      const childPath = path ? `${path}.${key}` : key;
      if (BUMP_KEY_RE.test(key) && isTruthyMarker(child))
        hits.push({ path: childPath, value: valueSummary(child) });
      if (key === "metadata_dataclass" || key === "metadataDataclass") {
        let dc = child;
        if (typeof dc === "string") {
          try { dc = JSON.parse(dc); } catch (_) { dc = null; }
        }
        if (dc && typeof dc === "object") scan(dc, childPath, depth + 1);
        continue;
      }
      if (child && typeof child === "object") scan(child, childPath, depth + 1);
      if (hits.length >= MAX_BUMP_HITS || nodes > MAX_SCAN_NODES) return;
    }
  }

  scan(raw, "", 0);
  return hits;
}

/**
 * Scan a fetched message object for server-stored bump
 * markers. Bounded deep scan; returns { native, paths }.
 */
function detectBumpMarker(raw) {
  const paths = collectBumpHits(raw).map((h) => h.path);
  return { native: paths.length > 0, paths };
}

/* ---------------- v2.9.14 bump wire capture ----------------
 * Live result for the v2.9.12 send: acked (via=ls-bump) but
 * nativeVerified=false — the server stored no bump marker
 * under our guessed field names. The next step is a live
 * capture: ZK Zihad bumps a message from his Messenger app
 * in a test group and the bot logs the raw incoming shape
 * of that bumped message so the real fields can be diffed.
 *
 * Two layers, both wired in zkEngine's deliver():
 *  - always-on: any incoming bump marker (collectBumpHits)
 *    logs one "[ZK BumpCap] marker-found ..." line;
 *  - gated by ZK_BUMP_CAPTURE=1: every incoming message
 *    logs one bounded "[ZK BumpCap] {...}" line with all
 *    scalar fields, reply metadata, the raw dataclass,
 *    rendering/reply types, bump-named keys anywhere, and
 *    a bounded dump of any raw LS row / numeric indexes.
 * Capture never logs cookie/token values (sensitive keys
 * are skipped), never logs message body text (presence +
 * length only), caps each line at ~2KB, and is wrapped so
 * it can never break message handling.
 */

const BUMP_CAPTURE_MAX_LEN = 2048;
const CAPTURE_TYPES = new Set(["message", "event", "log"]);
const RAW_ROW_KEYS = ["raw", "_raw", "lsRow", "ls_row", "row", "delta", "_delta", "payload", "lsInsertMessage", "insertMessage"];
const NESTED_CONTAINERS = ["messageMetadata", "metadata", "logMessageData", "delta"];
const KNOWN_LS_MAX_INDEX = 80; // LSInsertMessage indexes 0-80 are documented

function isBumpCaptureEnabled(env) {
  const v = env ? env.ZK_BUMP_CAPTURE : undefined;
  if (v === true) return true;
  if (typeof v !== "string") return false;
  const s = v.trim().toLowerCase();
  return s === "1" || s === "true";
}

function isCapturableEvent(event) {
  if (!event || typeof event !== "object") return false;
  if (CAPTURE_TYPES.has(event.type)) return true;
  return Boolean(
    event.messageID != null ||
    event.body != null ||
    event.messageReply ||
    Array.isArray(event.attachments)
  );
}

function capLine(line, maxLen = BUMP_CAPTURE_MAX_LEN) {
  const s = String(line);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(0, maxLen - 16))}…[truncated]`;
}

function scalarFieldsOf(obj, { maxKeys = 60, skip = null } = {}) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  let count = 0;
  for (const key of Object.keys(obj)) {
    if (count >= maxKeys) break;
    if (isSensitiveKey(key)) continue;
    if (skip && skip.has(key)) continue;
    const summary = scalarSummary(obj[key]);
    if (summary === undefined) continue;
    out[key] = summary;
    count += 1;
  }
  return out;
}

function rawRowSummary(event) {
  // Numeric keys on the event itself (a raw LS row surfaced
  // as an object), plus known raw-row container keys.
  const numeric = {};
  const unknownIndexes = [];
  for (const key of Object.keys(event)) {
    if (!/^\d+$/.test(key)) continue;
    const summary = scalarSummary(event[key]);
    if (summary === undefined) continue;
    numeric[key] = summary;
    if (Number(key) > KNOWN_LS_MAX_INDEX) unknownIndexes.push(key);
  }
  const parts = [];
  if (Object.keys(numeric).length > 0)
    parts.push({ source: "event", indexes: numeric, unknownIndexes });

  for (const key of RAW_ROW_KEYS) {
    const raw = event[key];
    if (raw == null || typeof raw !== "object") continue;
    if (Array.isArray(raw)) {
      const indexes = {};
      const unknown = [];
      raw.forEach((v, i) => {
        const summary = scalarSummary(v);
        if (summary === undefined) return;
        indexes[String(i)] = summary;
        if (i > KNOWN_LS_MAX_INDEX) unknown.push(String(i));
      });
      parts.push({ source: key, kind: "array", length: raw.length, indexes, unknownIndexes: unknown });
    } else {
      parts.push({
        source: key,
        kind: "object",
        keys: Object.keys(raw).slice(0, 60),
        scalars: scalarFieldsOf(raw)
      });
    }
  }
  return parts.length > 0 ? parts : null;
}

function dataclassRawOf(event) {
  const candidates = [
    event.metadata_dataclass,
    event.metadataDataclass,
    event.messageMetadata && event.messageMetadata.metadata_dataclass,
    event.messageMetadata && event.messageMetadata.metadataDataclass,
    event.metadata && event.metadata.metadata_dataclass
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c !== "") return truncStr(c, 500);
    if (c && typeof c === "object") return valueSummary(c, 500);
  }
  return null;
}

/**
 * Build the bounded capture summary of one incoming event.
 * Pure + cycle-safe: only scalar summaries, key lists and
 * truncated strings are copied out of the raw event.
 */
function buildBumpCapture(event) {
  const ev = event && typeof event === "object" ? event : {};
  const reply = ev.messageReply && typeof ev.messageReply === "object" ? ev.messageReply : null;
  const nested = {};
  for (const key of NESTED_CONTAINERS) {
    const container = ev[key];
    if (container && typeof container === "object" && !Array.isArray(container)) {
      const scalars = scalarFieldsOf(container, { maxKeys: 30 });
      if (Object.keys(scalars).length > 0) nested[key] = scalars;
    }
  }
  const replyFields = {};
  for (const key of Object.keys(ev)) {
    if (!/reply/i.test(key) || key === "messageReply" || isSensitiveKey(key)) continue;
    const summary = scalarSummary(ev[key]);
    if (summary !== undefined) replyFields[key] = summary;
  }
  return {
    type: scalarSummary(ev.type),
    messageID: scalarSummary(ev.messageID),
    senderID: scalarSummary(ev.senderID),
    threadID: scalarSummary(ev.threadID),
    timestamp: scalarSummary(ev.timestamp),
    hasBody: typeof ev.body === "string" && ev.body !== "",
    bodyLen: typeof ev.body === "string" ? ev.body.length : 0,
    attachments: Array.isArray(ev.attachments) ? ev.attachments.length : 0,
    reply: reply
      ? {
          messageID: scalarSummary(reply.messageID),
          senderID: scalarSummary(reply.senderID),
          threadID: scalarSummary(reply.threadID),
          hasBody: typeof reply.body === "string" && reply.body !== ""
        }
      : null,
    replyFields,
    dataclass: dataclassRawOf(ev),
    rendering: {
      renderingType: scalarSummary(ev.renderingType),
      messageRenderingType: scalarSummary(ev.messageRenderingType),
      rendering_type: scalarSummary(ev.rendering_type),
      replyType: scalarSummary(ev.replyType),
      reply_type: scalarSummary(ev.reply_type)
    },
    bumpHits: collectBumpHits(ev),
    scalars: scalarFieldsOf(ev, { skip: new Set(["body"]) }),
    nested,
    keys: Object.keys(ev).slice(0, 60),
    raw: rawRowSummary(ev)
  };
}

function formatBumpCaptureLine(event, opts = {}) {
  const maxLen = opts.maxLen || BUMP_CAPTURE_MAX_LEN;
  let json;
  try {
    json = JSON.stringify(buildBumpCapture(event));
  } catch (_) {
    json = '{"captureError":true}';
  }
  return capLine(`[ZK BumpCap] ${json}`, maxLen);
}

/**
 * Incoming-message bump capture hook (called from
 * zkEngine deliver()). Always-on marker logging + gated
 * full capture. Never throws. Returns { marker, captured,
 * paths } for tests/diagnostics.
 */
function captureIncomingBump(event, deps = {}) {
  const out = { marker: false, captured: false, paths: [] };
  try {
    if (!event || typeof event !== "object") return out;
    const log = deps.log || null;
    const env = deps.env || process.env;
    const maxLen = deps.maxLen || BUMP_CAPTURE_MAX_LEN;

    const hits = collectBumpHits(event);
    if (hits.length > 0) {
      out.marker = true;
      out.paths = hits.map((h) => h.path);
      try {
        if (log && typeof log.info === "function") {
          const line = capLine(
            `[ZK BumpCap] marker-found ${JSON.stringify({
              messageID: scalarSummary(event.messageID),
              senderID: scalarSummary(event.senderID),
              threadID: scalarSummary(event.threadID),
              hits
            })}`,
            maxLen
          );
          log.info("bump", line);
        }
      } catch (_) { /* logging must never break handling */ }
    }

    if (isBumpCaptureEnabled(env) && isCapturableEvent(event)) {
      try {
        if (log && typeof log.info === "function")
          log.info("bump", formatBumpCaptureLine(event, { maxLen }));
        out.captured = true;
      } catch (_) { /* logging must never break handling */ }
    }
  } catch (_) {
    // Capture is diagnostic only — swallow everything.
  }
  return out;
}

/**
 * Bump sender over an LS task surface.
 * deps: { lsTask(opts)->ack, getMessage(threadID,messageID)?, log? }
 * Resolves { messageID, threadID, via, nativeVerified }.
 * via "ls-bump-native" when fetch-back finds a bump marker,
 * "ls-bump" when only the ack proves acceptance. Rejects
 * (so callers can fall back) when the LS surface is missing
 * or the ack carries no messageID.
 */
function createBumpSender(deps = {}) {
  const lsTask = typeof deps.lsTask === "function" ? deps.lsTask : null;
  const getMessage = typeof deps.getMessage === "function" ? deps.getMessage : null;
  const log = deps.log || null;

  async function bumpMessage(messageID, threadID, text, opts = {}) {
    if (!lsTask) {
      const err = new Error("Lightspeed task surface unavailable for bump");
      err.zkErrorClass = "network";
      throw err;
    }
    const task = buildBumpLsTask({
      messageID,
      threadID,
      text,
      originalSenderID: opts.originalSenderID,
      originalTimestampMs: opts.originalTimestampMs
    });
    const ack = await lsTask(task);
    const ackMessageID = ack && (ack.messageID || ack.messageId || ack.mid);
    if (!ackMessageID) {
      const err = new Error("Bump LS task ack carried no messageID");
      err.zkErrorClass = "network";
      throw err;
    }

    let nativeVerified = false;
    if (getMessage) {
      try {
        const fetched = await getMessage(String(threadID), String(ackMessageID));
        nativeVerified = detectBumpMarker(fetched).native;
      } catch (_) {
        nativeVerified = false; // verification is best-effort; the bump already landed
      }
    }

    const via = nativeVerified ? "ls-bump-native" : "ls-bump";
    if (log && typeof log.info === "function")
      log.info("bump", `[ZK Bump] via=${via} nativeVerified=${nativeVerified} (ZK Bot)`);
    return { messageID: String(ackMessageID), threadID: String(threadID), via, nativeVerified };
  }

  return { bumpMessage };
}

module.exports = {
  BUMP_LS_LABEL,
  BUMP_LS_VERSION_ID,
  BUMP_LS_SOURCE,
  SEND_TYPE_TEXT,
  generateBumpOtid,
  buildBumpDataclass,
  buildBumpLsPayload,
  buildBumpLsTask,
  collectBumpHits,
  detectBumpMarker,
  createBumpSender,
  // v2.9.14 bump wire capture
  BUMP_CAPTURE_MAX_LEN,
  isBumpCaptureEnabled,
  isCapturableEvent,
  buildBumpCapture,
  formatBumpCaptureLine,
  captureIncomingBump
};
