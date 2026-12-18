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

function isTruthyMarker(value) {
  if (value === true) return true;
  if (typeof value === "number") return value > 0;
  if (typeof value === "string") return value.trim() !== "" && value.trim().toLowerCase() !== "false";
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return false;
}

/**
 * Scan a fetched message object for server-stored bump
 * markers (any truthy bump-named key, or a bump entry
 * inside metadata_dataclass given as object or JSON
 * string). Bounded deep scan; returns { native, paths }.
 */
function detectBumpMarker(raw) {
  const paths = [];
  let nodes = 0;
  const seen = new Set();

  function scan(value, path, depth) {
    if (paths.length >= 8 || depth > MAX_SCAN_DEPTH || nodes > MAX_SCAN_NODES) return;
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    nodes += 1;
    for (const key of Object.keys(value)) {
      const child = value[key];
      const childPath = path ? `${path}.${key}` : key;
      if (BUMP_KEY_RE.test(key) && isTruthyMarker(child)) paths.push(childPath);
      if (key === "metadata_dataclass" || key === "metadataDataclass") {
        let dc = child;
        if (typeof dc === "string") {
          try { dc = JSON.parse(dc); } catch (_) { dc = null; }
        }
        if (dc && typeof dc === "object") scan(dc, childPath, depth + 1);
        continue;
      }
      if (child && typeof child === "object") scan(child, childPath, depth + 1);
      if (paths.length >= 8 || nodes > MAX_SCAN_NODES) return;
    }
  }

  scan(raw, "", 0);
  return { native: paths.length > 0, paths };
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
  detectBumpMarker,
  createBumpSender
};
