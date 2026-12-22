"use strict";

/**
 * zkAngryUnsend.js — ZK Bot angry-react unsend (by ZK Zihad)
 *
 * When an admin (bot admin = role 2, thread admin = role 1)
 * reacts 😡 to one of the BOT's own messages, the bot unsends
 * that message. Non-admin angry reactions do nothing, and
 * messages from anyone else are never touched.
 *
 * Reaction events carry the legacy contract on both
 * engines: senderID = the reacted message's AUTHOR,
 * userID = the reactor (deltaMessageReaction
 * senderId/userId; FCA ZK normalized to this in v2.9.88).
 * So senderID === botID (with userID !== senderID) proves
 * the message is the bot's — no fetch needed. Ownership
 * fallbacks: (1) a sent-message registry (handlerEvents
 * wraps message.reply/send) and (2) api.getMessage
 * (threadID, messageID) sender/author compared with the
 * bot's own ID.
 * If ownership cannot be proven, nothing is unsent.
 *
 * Dispatch note (v2.9.89): FCA ZK's MQTT self-filter must
 * key reactions on the REACTOR (userID), not the author
 * (senderID) — keying on senderID dropped every reaction
 * to the bot's own messages before this handler ran.
 *
 * Unsend wire: the former nx engine unsendMessage(messageID, threadID)
 * needs the threadID (LS task label 33 thread_key); the
 * legacy/ZK unsendMessage(messageID) does not. zkEngine's
 * adapter normalizes both to (messageID, threadID,
 * callback) and sets api.__zkUnsendThreadAware. This module
 * passes threadID only to thread-aware/3-arity unsend
 * functions, and bounds the call with a timeout (the nx
 * unsend promise only settles on an /ls_resp ack, so a
 * server-ignored task would otherwise hang forever).
 *
 * Every angry event logs one diagnostic line:
 *   [ZK Angry] userID=.. role=.. own=.. via=.. action=..
 * so live behavior is visible in the Render logs.
 *
 * Angry = 😡 (U+1F621); FCA ZK also exposes the numeric
 * reactionID (5 = angry, see fb-chat-api/fca-zk/events.js).
 */

const ANGRY_EMOJI = "\u{1F621}"; // 😡
const ANGRY_REACTION_ID = 5;
const SENT_CAP = 2000;
const SENT_TTL_MS = 24 * 60 * 60 * 1000;
const GET_MESSAGE_TIMEOUT_MS = 6000;
const UNSEND_TIMEOUT_MS = 10000;

const sentMessages = new Map(); // messageID -> sentAt
const unsentDone = new Map(); // messageID -> unsentAt (dedupe, success only)
const unsendInFlight = new Set(); // messageIDs with an unsend in progress

function prune(map, cap, ttlMs) {
  const now = Date.now();
  for (const [id, at] of map) {
    if (now - at > ttlMs) map.delete(id);
  }
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** Remember a messageID the bot just sent. */
function noteBotMessage(messageID) {
  if (messageID == null || String(messageID) === "") return;
  sentMessages.set(String(messageID), Date.now());
  prune(sentMessages, SENT_CAP, SENT_TTL_MS);
}

function noteFromInfo(info) {
  if (!info || typeof info !== "object") return;
  noteBotMessage(info.messageID || info.messageId);
}

/**
 * Wrap a per-event `message` object (utils.message) so the
 * bot's own sends are registered. Preserves both the promise
 * and the (err, info) callback styles; wrapping is
 * idempotent per message object.
 */
function trackMessage(message) {
  if (!message || typeof message !== "object" || message.__zkTracked) return;
  message.__zkTracked = true;
  for (const name of ["reply", "send"]) {
    const original = message[name];
    if (typeof original !== "function") continue;
    message[name] = function (...args) {
      const cbIndex = args.findIndex((a) => typeof a === "function");
      if (cbIndex >= 0) {
        const callback = args[cbIndex];
        args[cbIndex] = function (err, info) {
          try { if (!err) noteFromInfo(info); } catch (_) { /* tracking only */ }
          return callback(err, info);
        };
        const result = original.apply(this, args);
        if (result && typeof result.then === "function")
          result.then((info) => noteFromInfo(info)).catch(() => {});
        return result;
      }
      const result = original.apply(this, args);
      if (result && typeof result.then === "function")
        return result.then((info) => { noteFromInfo(info); return info; });
      noteFromInfo(result);
      return result;
    };
  }
}

/**
 * v3.4.3: also register direct api.sendMessage sends
 * (many commands bypass message.reply/send), so the
 * registry proves ownership for those bot messages too.
 * Idempotent per api object; preserves callback + promise.
 */
function trackApi(api) {
  if (!api || typeof api !== "object" || api.__zkAngryTracked) return;
  if (typeof api.sendMessage !== "function") return;
  api.__zkAngryTracked = true;
  const original = api.sendMessage;
  api.sendMessage = function (...args) {
    const cbIndex = args.findIndex((a) => typeof a === "function");
    if (cbIndex >= 0) {
      const callback = args[cbIndex];
      args[cbIndex] = function (err, info) {
        try { if (!err) noteFromInfo(info); } catch (_) { /* tracking only */ }
        return callback(err, info);
      };
      const result = original.apply(this, args);
      if (result && typeof result.then === "function")
        result.then((info) => noteFromInfo(info)).catch(() => {});
      return result;
    }
    const result = original.apply(this, args);
    if (result && typeof result.then === "function")
      return result.then((info) => { noteFromInfo(info); return info; });
    noteFromInfo(result);
    return result;
  };
}

/** Is this reaction event an angry reaction? */
function isAngry(event) {
  if (!event || typeof event !== "object") return false;
  if (Number(event.reactionID) === ANGRY_REACTION_ID) return true;
  const reaction = String(event.reaction || "").replace(/\uFE0F/g, "").trim();
  return reaction === ANGRY_EMOJI || reaction === String(ANGRY_REACTION_ID);
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout`)), ms))
  ]);
}

function senderOfMessage(msg, messageID) {
  if (!msg) return null;
  if (Array.isArray(msg)) {
    const hit = msg.find((m) => m && String(m.messageID || m.messageId || "") === String(messageID)) || msg[0];
    return senderOfMessage(hit, messageID);
  }
  const sender = msg.senderID != null ? msg.senderID
    : msg.senderId != null ? msg.senderId
    : msg.author;
  return sender == null ? null : String(sender);
}

/**
 * Prove the reacted message belongs to the bot.
 * Returns { own, via } — via: "event-sender" | "registry" |
 * "getMessage" | "none".
 */
async function proveBotOwnMessage(api, event, botID) {
  const messageID = String((event && event.messageID) || "");
  if (!messageID) return { own: false, via: "none" };
  const bot = botID == null ? "" : String(botID);
  // v3.4.3: live 2026-12-22 the admin 😡 arrived with the
  // two ids effectively swapped for our checks (admin in
  // senderID, another id in userID) and skip-role fired.
  // Ownership proof therefore accepts the bot UID string
  // in EITHER id field (the other id must differ — a
  // self-reaction carries senderID === userID and proves
  // nothing), plus the sent-message registry below. The
  // admin proof in handleAngryUnsend is symmetric, so a
  // member reacting to a bot message still does nothing
  // and an admin reacting to a member message still
  // cannot unsend it (no bot id, not in the registry).
  const ids = [event.senderID, event.userID]
    .filter((v) => v != null && String(v) !== "")
    .map(String);
  if (bot && ids.includes(bot) && ids.some((id) => id !== bot))
    return { own: true, via: "event-sender" };
  if (sentMessages.has(messageID)) return { own: true, via: "registry" };
  if (!bot) return { own: false, via: "none" };
  if (api && typeof api.getMessage === "function") {
    try {
      const msg = await withTimeout(
        api.getMessage(event.threadID, messageID),
        GET_MESSAGE_TIMEOUT_MS,
        "AngryUnsend getMessage"
      );
      const sender = senderOfMessage(msg, messageID);
      if (sender != null) return { own: sender === bot, via: "getMessage" };
    } catch (_) { /* unproven -> do not unsend */ }
  }
  return { own: false, via: "none" };
}

/** Prove the reacted message belongs to the bot. */
async function isBotOwnMessage(api, event, botID) {
  return (await proveBotOwnMessage(api, event, botID)).own;
}

/**
 * Unsend via the engine api (thread-aware when supported),
 * else message.unsend. Bounded: the nx unsend promise only
 * settles on an /ls_resp ack.
 */
async function unsendTarget(api, message, event, messageID) {
  if (api && typeof api.unsendMessage === "function") {
    const threadAware = api.__zkUnsendThreadAware === true || api.unsendMessage.length >= 3;
    const call = threadAware
      ? api.unsendMessage(messageID, event && event.threadID)
      : api.unsendMessage(messageID);
    await withTimeout(call, UNSEND_TIMEOUT_MS, "AngryUnsend unsend");
    return;
  }
  if (message && typeof message.unsend === "function") {
    await withTimeout(message.unsend(messageID), UNSEND_TIMEOUT_MS, "AngryUnsend unsend");
    return;
  }
  throw new Error("no unsend surface");
}

function angryLog(log, line) {
  try {
    if (typeof log === "function") log(line);
    else if (log && typeof log.info === "function") log.info("ZK Angry", line);
    else console.log(line);
  } catch (_) { /* diagnostics only */ }
}

/**
 * Handle one reaction event. Returns true when the target
 * message was unsent (or already unsent by an earlier admin
 * angry reaction), false otherwise. Never throws.
 * `role` must be the REACTOR's role (event.userID), computed
 * by the caller.
 */
async function handleAngryUnsend({ event, role, roles, api, message, botID, log } = {}) {
  const reactorID = String((event && (event.userID || event.senderID)) || "");
  const messageID = String((event && event.messageID) || "");
  // ZK v2.9.89: entry log BEFORE any early return, so a live
  // miss is visible in one line. The 2026-12-20 20:29 +06
  // failure (reaction parsed + logged by FCA ZK, zero
  // [ZK Angry] lines) was invisible from the handler side
  // because the old code only logged after isAngry passed —
  // and the event in fact never arrived (mqtt self-filter).
  angryLog(log,
    `[ZK Angry] seen emoji=${(event && (event.reaction || (event.reactionID != null ? event.reactionID : ""))) || "none"} user=${reactorID || "?"} sender=${(event && event.senderID) || "?"} thread=${(event && event.threadID) || "?"}`);
  // v3.4.3: `roles` maps each candidate id (userID and
  // senderID) to its role; the reactor is whichever id is
  // an admin and is not the bot itself. Falls back to the
  // legacy single `role` (reactor = userID) for old callers.
  const bot = botID == null ? "" : String(botID);
  const candidateRoles = roles && typeof roles === "object"
    ? Object.entries(roles)
    : [[reactorID, role]];
  const adminCandidate = candidateRoles.find(([id, r]) =>
    Number(r) >= 1 && String(id) !== "" && String(id) !== bot);
  const effectiveRole = adminCandidate ? Number(adminCandidate[1]) : (Number(role) || 0);
  const diag = (own, via, action) => angryLog(log,
    `[ZK Angry] userID=${reactorID || "?"} role=${effectiveRole} own=${own} via=${via} action=${action} messageID=${messageID || "?"} threadID=${(event && event.threadID) || "?"}`);
  try {
    if (!isAngry(event)) return false;
    if (!messageID) { diag(false, "none", "skip-no-message"); return false; }
    if (!adminCandidate) { diag(false, "none", "skip-role"); return false; }
    if (unsentDone.has(messageID)) { diag(true, "dedupe", "already-unsent"); return true; }
    if (unsendInFlight.has(messageID)) { diag(true, "inflight", "already-unsent"); return true; }

    const { own, via } = await proveBotOwnMessage(api, event, botID);
    if (!own) { diag(false, via, "skip-not-own"); return false; }

    unsendInFlight.add(messageID);
    try {
      await unsendTarget(api, message, event, messageID);
    } catch (err) {
      diag(true, via, `unsend-failed:${(err && err.message) || err}`);
      return false; // not deduped: a later 😡 may retry
    } finally {
      unsendInFlight.delete(messageID);
    }

    unsentDone.set(messageID, Date.now());
    prune(unsentDone, SENT_CAP, SENT_TTL_MS);
    sentMessages.delete(messageID);
    diag(true, via, "unsent");
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  ANGRY_EMOJI,
  ANGRY_REACTION_ID,
  noteBotMessage,
  trackMessage,
  trackApi,
  isAngry,
  isBotOwnMessage,
  proveBotOwnMessage,
  handleAngryUnsend,
  _test: {
    sentMessages,
    unsentDone,
    reset() { sentMessages.clear(); unsentDone.clear(); unsendInFlight.clear(); }
  }
};
