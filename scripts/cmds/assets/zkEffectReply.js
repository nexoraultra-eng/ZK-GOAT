// ============================================
//  ZKEFFECTREPLY.JS — native-effect reply helper
//  Author : ZK Zihad
//  Sends a reply riding the FCA ZK native text
//  effect wire (live-proven: gift/fire 2026-12-21
//  09:32 +06; love ack-proven, same wire). If the
//  effect path is unavailable or fails, falls back
//  to a plain reply — the reply is never lost.
// ============================================

"use strict";

const DEFAULT_EFFECT = "love";

async function sendEffectReply({ api, event, message } = {}, text, effect = DEFAULT_EFFECT) {
  const native = api && api.zkNative && typeof api.zkNative.sendTextEffect === "function"
    ? api.zkNative
    : null;
  if (native && event && event.threadID) {
    try {
      const result = await native.sendTextEffect(effect, text, event.threadID, {
        replyToMessage: event.messageID
      });
      try {
        console.log(`[ZK EffectReply] effect=${effect} ack=${result && result.messageID} verify=${result && result.verified ? "ok" : "skip"}`);
      } catch (_) { /* logging only */ }
      return result;
    } catch (err) {
      try {
        console.log(`[ZK EffectReply] effect=${effect} ack=none fallback=plain reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      } catch (_) { /* logging only */ }
    }
  }
  return message.reply(text);
}

module.exports = { sendEffectReply, DEFAULT_EFFECT };
