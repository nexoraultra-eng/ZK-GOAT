"use strict";

/**
 * zkAngryUnsend.js — ZK Bot angry-react unsend (by ZK Zihad)
 *
 * When an admin (bot admin = role 2, thread admin = role 1)
 * reacts 😡 to one of the BOT's own messages, the bot unsends
 * that message. Non-admin angry reactions do nothing, and
 * messages from anyone else are never touched.
 *
 * Reaction events (all engines) carry { threadID, messageID
 * (the reacted message), reaction, userID/senderID (the
 * reactor) } — they do NOT say who wrote the reacted
 * message, so bot-ownership is proven two ways:
 *   1. a sent-message registry: handlerEvents wraps
 *      message.reply/message.send so every messageID the bot
 *      sends through the handler is remembered here;
 *   2. api.getMessage(threadID, messageID).senderID compared
 *      with the bot's own ID (covers direct api.sendMessage
 *      sends; ZK FCA has no getMessage, so the registry is
 *      its path).
 * If ownership cannot be proven, nothing is unsent.
 *
 * Angry = 😡 (U+1F621); ZK FCA also exposes the numeric
 * reactionID (5 = angry, see fb-chat-api/zk-fca/events.js).
 */

const ANGRY_EMOJI = "\u{1F621}"; // 😡
const ANGRY_REACTION_ID = 5;
const SENT_CAP = 2000;
const SENT_TTL_MS = 24 * 60 * 60 * 1000;
const GET_MESSAGE_TIMEOUT_MS = 6000;

const sentMessages = new Map(); // messageID -> sentAt
const unsentDone = new Map(); // messageID -> unsentAt (dedupe)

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
  const sender = msg.senderID != null ? msg.senderID : msg.senderId;
  return sender == null ? null : String(sender);
}

/** Prove the reacted message belongs to the bot. */
async function isBotOwnMessage(api, event, botID) {
  const messageID = String((event && event.messageID) || "");
  if (!messageID) return false;
  if (sentMessages.has(messageID)) return true;
  if (botID == null || String(botID) === "") return false;
  if (api && typeof api.getMessage === "function") {
    try {
      const msg = await withTimeout(
        api.getMessage(event.threadID, messageID),
        GET_MESSAGE_TIMEOUT_MS,
        "AngryUnsend getMessage"
      );
      const sender = senderOfMessage(msg, messageID);
      if (sender != null) return sender === String(botID);
    } catch (_) { /* unproven -> do not unsend */ }
  }
  return false;
}

/**
 * Handle one reaction event. Returns true when the target
 * message was unsent (or already unsent by an earlier admin
 * angry reaction), false otherwise. Never throws.
 */
async function handleAngryUnsend({ event, role, api, message, botID } = {}) {
  try {
    if (!isAngry(event)) return false;
    if (!(Number(role) >= 1)) return false; // admins only
    const messageID = String((event && event.messageID) || "");
    if (!messageID) return false;
    if (unsentDone.has(messageID)) return true;

    const own = await isBotOwnMessage(api, event, botID);
    if (!own) return false;

    if (message && typeof message.unsend === "function")
      await message.unsend(messageID);
    else if (api && typeof api.unsendMessage === "function")
      await api.unsendMessage(messageID);
    else
      return false;

    unsentDone.set(messageID, Date.now());
    prune(unsentDone, SENT_CAP, SENT_TTL_MS);
    sentMessages.delete(messageID);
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
  isAngry,
  isBotOwnMessage,
  handleAngryUnsend,
  _test: {
    sentMessages,
    unsentDone,
    reset() { sentMessages.clear(); unsentDone.clear(); }
  }
};
