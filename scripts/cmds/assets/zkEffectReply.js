// ============================================
//  ZKEFFECTREPLY.JS — native-effect reply helper
//  Author : ZK Zihad
//  Sends a reply riding the FCA ZK native text
//  effect wire (live-proven: gift/fire 2026-12-21
//  09:32 +06; love ack-proven, same wire). The
//  effect ROTATES per thread (ZK Zihad 2026-12-21
//  19:53 +06: "prefix dile prefix love card dey
//  Aber prefix dile fire card dey"): love -> fire
//  -> gift -> celebration -> love ... Each group
//  cycles independently; with no threadID a global
//  counter is used. If the effect path is
//  unavailable or fails, falls back to a plain
//  reply — the reply is never lost, and the cycle
//  still advances so the next reply shows the
//  next effect.
// ============================================

"use strict";

const EFFECT_CYCLE = ["love", "fire", "gift", "celebration"];
const DEFAULT_EFFECT = EFFECT_CYCLE[0];
const GLOBAL_ROTATION_KEY = "__global__";
const MAX_ROTATION_THREADS = 500;

// threadID (or the global key) -> next cycle index
const rotationByThread = new Map();

function rotationKey(threadID) {
  return threadID ? String(threadID) : GLOBAL_ROTATION_KEY;
}

function peekEffect(threadID) {
  const index = rotationByThread.get(rotationKey(threadID)) || 0;
  return EFFECT_CYCLE[index % EFFECT_CYCLE.length];
}

function nextEffect(threadID) {
  const key = rotationKey(threadID);
  const index = rotationByThread.get(key) || 0;
  const effect = EFFECT_CYCLE[index % EFFECT_CYCLE.length];
  rotationByThread.set(key, index + 1);
  if (rotationByThread.size > MAX_ROTATION_THREADS) {
    for (const oldest of rotationByThread.keys()) {
      if (rotationByThread.size <= MAX_ROTATION_THREADS) break;
      if (oldest !== key) rotationByThread.delete(oldest);
    }
  }
  return effect;
}

function resetEffectRotation() {
  rotationByThread.clear();
}

async function sendEffectReply({ api, event, message } = {}, text, effect) {
  const threadID = event && event.threadID;
  // No explicit effect (or "rotate") -> take the next effect in
  // this thread's cycle. Picking advances the cycle immediately,
  // so a failed send / plain fallback still moves to the next
  // effect. An explicit effect name is an override and leaves
  // the rotation untouched.
  const rotating = !effect || effect === "rotate";
  const chosenEffect = rotating ? nextEffect(threadID) : effect;
  const native = api && api.zkNative && typeof api.zkNative.sendTextEffect === "function"
    ? api.zkNative
    : null;
  if (native && threadID) {
    // Native effect sends bypass api.sendMessage, so they
    // must draw from the send pacer themselves or effect
    // replies burst unpaced. The plain fallback below goes
    // through sendMessage (already paced) — acquiring here
    // only on the native path avoids double-counting.
    try {
      const pacer = api && typeof api.__zkSendPacer === "function"
        ? api.__zkSendPacer()
        : (api && api.zkSendPacer && typeof api.zkSendPacer.acquire === "function" ? api.zkSendPacer : null);
      if (pacer && typeof pacer.acquire === "function") {
        const verdict = await pacer.acquire(threadID);
        if (verdict && verdict.dropped) {
          try {
            console.log(`[ZK EffectReply] effect=${chosenEffect} dropped=${verdict.reason || "stale"} (pacing queue)`);
          } catch (_) { /* logging only */ }
          return null;
        }
      }
    } catch (_) { /* pacing must never break a reply */ }
    try {
      const result = await native.sendTextEffect(chosenEffect, text, threadID, {
        replyToMessage: event.messageID
      });
      try {
        console.log(`[ZK EffectReply] effect=${chosenEffect} ack=${result && result.messageID} verify=${result && result.verified ? "ok" : "skip"}`);
      } catch (_) { /* logging only */ }
      return result;
    } catch (err) {
      try {
        console.log(`[ZK EffectReply] effect=${chosenEffect} ack=none fallback=plain reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      } catch (_) { /* logging only */ }
    }
  }
  return message.reply(text);
}

module.exports = {
  sendEffectReply,
  DEFAULT_EFFECT,
  EFFECT_CYCLE,
  nextEffect,
  peekEffect,
  resetEffectRotation,
  _test: { rotationByThread, rotationKey, GLOBAL_ROTATION_KEY, MAX_ROTATION_THREADS }
};
