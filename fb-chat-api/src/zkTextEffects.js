"use strict";

/**
 * ZK FCA — Messenger send effects support
 * Original code by ZK Zihad for ZK Bot (Goat-Bot-V2 fork)
 *
 * Messenger message effects (iPhone-style send effects).
 *
 * Mapping honesty (v2.9.5, researched 2026-12-18):
 *   - Text effects are Messenger "power-up" messages. The
 *     numeric ids come from mautrix/facebook's captured
 *     message_powerup_data enum and match Nexus-FCA's
 *     live-verified list (also fca-nx EFFECT_IDS):
 *     love=1, gift_wrap=2, celebration=3, fire=4. The LS
 *     send payload (task label 46) carries the numeric
 *     power_up_style plus metadata_dataclass.power_up
 *     .power_up_style (named: LOVE / GIFTWRAP /
 *     CELEBRATION / FIRE); ZK FCA sends those fields and
 *     keeps text_effect_id alongside for Mercury paths.
 *     magic/sparkles=5 has no captured power-up entry, so
 *     it stays an unverified candidate with a verified
 *     fallback (celebration=3).
 *   - Seasonal names (halloween, nom_nom_dash, new_years,
 *     valentines_day, anti_valentines) exist in Messenger
 *     clients, but their numeric ids are NOT verified from
 *     this codebase. They carry a best-effort candidate id
 *     plus a verified fallback id: send paths try the
 *     candidate first and degrade to the fallback (then to
 *     a plain send) if Facebook rejects it, so a wrong
 *     candidate can never lose the message.
 *   - Avatar effects (avatar_love/anger/laugh/cry) have NO
 *     numeric wire id anywhere in public sources: fca-nx's
 *     1000-1003 are flagged unverified in its own source
 *     and produced no animation live. A real Messenger
 *     avatar effect is a transparent animated 400x400
 *     WebP attachment — the app composites the sender's
 *     avatar + animated decorations + a text bubble
 *     on-device and sends it with an empty body
 *     (community-captured send_type 9 / source 65556).
 *     ZK FCA therefore generates that WebP itself
 *     (fb-chat-api/src/zkAvatarEffect.js) and sends it as
 *     the attachment; the verified text effect in
 *     fallbackId is used ONLY if the true avatar send
 *     fails, never as the primary mapping.
 *
 * Usage: api.sendMessage({ body: "Hello", effect: "confetti" }, threadID)
 *        api.sendMessage({ body: "Hello", textEffect: 3 }, threadID)
 */

// v2.9.5: a real avatar effect is an animated-WebP
// attachment send (empty body), community-captured as
// send_type 9 with source 65556 on the LS send task.
// No numeric text_effect_id exists for avatar effects.
const AVATAR_SEND_TYPE = 9;
const AVATAR_SOURCE = 65556;

const EFFECT_CATALOG = Object.freeze([
  { name: "love", kind: "text", id: "1", fallbackId: "1", verified: true, powerUpName: "LOVE", emoji: "❤️", label: "Hearts / Love" },
  { name: "gift_wrap", kind: "text", id: "2", fallbackId: "2", verified: true, powerUpName: "GIFTWRAP", emoji: "🎁", label: "Gift Wrap" },
  { name: "celebration", kind: "text", id: "3", fallbackId: "3", verified: true, powerUpName: "CELEBRATION", emoji: "🎉", label: "Celebration / Confetti" },
  { name: "fire", kind: "text", id: "4", fallbackId: "4", verified: true, powerUpName: "FIRE", emoji: "🔥", label: "Fire" },
  // magic/sparkles: no captured power-up entry (Nexus-FCA's
  // live-verified list stops at fire=4), so id 5 is an
  // unverified candidate that degrades to celebration.
  { name: "magic", kind: "text", id: "5", fallbackId: "3", verified: false, powerUpName: null, emoji: "✨", label: "Sparkles / Magic" },
  // Seasonal: candidate ids are best-effort and unverified;
  // fallbackId is the verified effect used if Facebook
  // rejects the candidate (send paths degrade, never fail).
  { name: "halloween", kind: "seasonal", id: "6", fallbackId: "4", verified: false, powerUpName: null, emoji: "🎃", label: "Halloween" },
  { name: "nom_nom_dash", kind: "seasonal", id: "7", fallbackId: "3", verified: false, powerUpName: null, emoji: "🍬", label: "Nom Nom Dash" },
  { name: "new_years", kind: "seasonal", id: "8", fallbackId: "3", verified: false, powerUpName: null, emoji: "🎆", label: "New Years" },
  { name: "valentines_day", kind: "seasonal", id: "9", fallbackId: "1", verified: false, powerUpName: null, emoji: "💝", label: "Valentines Day" },
  { name: "anti_valentines", kind: "seasonal", id: "10", fallbackId: "4", verified: false, powerUpName: null, emoji: "💔", label: "Anti Valentines" },
  // Avatar: id stays null — there is no numeric wire id.
  // mechanism "animated-webp": the FCA layer composites
  // the bot avatar + style animation + text bubble into
  // a transparent animated WebP (zkAvatarEffect.js) and
  // sends it as an attachment (send_type 9 / source
  // 65556 where the transport allows). fallbackId is the
  // verified text effect used ONLY if that send fails.
  { name: "avatar_love", kind: "avatar", id: null, fallbackId: "1", verified: false, mechanism: "animated-webp", style: "love", sendType: AVATAR_SEND_TYPE, source: AVATAR_SOURCE, emoji: "😍", label: "Avatar Love" },
  { name: "avatar_anger", kind: "avatar", id: null, fallbackId: "4", verified: false, mechanism: "animated-webp", style: "anger", sendType: AVATAR_SEND_TYPE, source: AVATAR_SOURCE, emoji: "😡", label: "Avatar Anger" },
  { name: "avatar_laugh", kind: "avatar", id: null, fallbackId: "3", verified: false, mechanism: "animated-webp", style: "laugh", sendType: AVATAR_SEND_TYPE, source: AVATAR_SOURCE, emoji: "😂", label: "Avatar Laugh" },
  { name: "avatar_cry", kind: "avatar", id: null, fallbackId: "3", verified: false, mechanism: "animated-webp", style: "cry", sendType: AVATAR_SEND_TYPE, source: AVATAR_SOURCE, emoji: "😢", label: "Avatar Cry" }
]);

const EFFECT_ALIASES = Object.freeze({
  hearts: "love",
  heart: "love",
  gift: "gift_wrap",
  present: "gift_wrap",
  box: "gift_wrap",
  giftbox: "gift_wrap",
  flame: "fire",
  hot: "fire",
  confetti: "celebration",
  party: "celebration",
  celebrate: "celebration",
  sparkles: "magic",
  sparkle: "magic",
  star: "magic",
  stars: "magic",
  halloween: "halloween",
  nomnom: "nom_nom_dash",
  nom_nom: "nom_nom_dash",
  newyear: "new_years",
  new_year: "new_years",
  valentine: "valentines_day",
  valentines: "valentines_day",
  antivalentine: "anti_valentines",
  anti_valentine: "anti_valentines"
});

const CATALOG_BY_NAME = new Map(EFFECT_CATALOG.map((e) => [e.name, e]));

const TEXT_EFFECTS = Object.freeze(
  Object.fromEntries(
    EFFECT_CATALOG.flatMap((entry) => {
      const pairs = [];
      if (entry.id) pairs.push([entry.name, entry.id]);
      return pairs;
    }).concat(
      Object.entries(EFFECT_ALIASES)
        .map(([alias, canonical]) => {
          const entry = CATALOG_BY_NAME.get(canonical);
          return entry && entry.id ? [alias, entry.id] : null;
        })
        .filter(Boolean)
    )
  )
);

const EFFECT_PROPERTIES = [
  "textEffect",
  "text_effect",
  "text_effect_id",
  "textEffectId",
  "textEffectID",
  "effect",
  "effect_id",
  "effectID",
  "text_effect_name",
  "effectName",
  "effect_name"
];

function normalizeEffectKey(value) {
  return String(value == null ? "" : value)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Resolve any effect name/alias to its catalog entry.
 * Returns null for unknown names (callers then send plain).
 */
function resolveEffectInfo(name) {
  if (name == null) return null;
  if (typeof name === "number" && Number.isFinite(name)) {
    const byId = EFFECT_CATALOG.find((e) => e.id === String(name));
    return byId || null;
  }
  const key = normalizeEffectKey(name);
  if (!key) return null;
  if (CATALOG_BY_NAME.has(key)) return CATALOG_BY_NAME.get(key);
  const canonical = EFFECT_ALIASES[key];
  if (canonical && CATALOG_BY_NAME.has(canonical)) return CATALOG_BY_NAME.get(canonical);
  if (/^\d+$/.test(key)) {
    return EFFECT_CATALOG.find((e) => e.id === key) || null;
  }
  return null;
}

function toTextEffectId(effect) {
  if (effect === null || effect === undefined) return null;
  if (typeof effect === "number" && Number.isFinite(effect)) return String(effect);
  if (typeof effect !== "string") return null;
  const value = effect.trim();
  if (!value) return null;
  const info = resolveEffectInfo(value);
  if (info) return info.id || info.fallbackId;
  return /^\d+$/.test(value) ? value : null;
}

function getTextEffectId(message) {
  if (!message || typeof message !== "object") return null;
  for (const property of EFFECT_PROPERTIES) {
    if (message[property] !== undefined && message[property] !== null) {
      const effectID = toTextEffectId(message[property]);
      if (effectID) return effectID;
    }
  }
  const rawIDs = Array.isArray(message.text_effect_ids)
    ? message.text_effect_ids
    : [message.text_effect_ids];
  for (const rawID of rawIDs) {
    const effectID = toTextEffectId(rawID);
    if (effectID) return effectID;
  }
  return null;
}

/** Effect info carried by a message object, or null. */
function getEffectInfo(message) {
  if (!message || typeof message !== "object") return null;
  // Name-like properties win over id-like ones: a normalized
  // message may carry both effect:"avatar_love" and a derived
  // textEffectId:"1", and the name is the richer signal.
  const nameProps = ["effect", "effectName", "effect_name", "text_effect_name"];
  for (const property of nameProps) {
    if (message[property] !== undefined && message[property] !== null) {
      const info = resolveEffectInfo(message[property]);
      if (info) return info;
    }
  }
  for (const property of EFFECT_PROPERTIES) {
    if (nameProps.includes(property)) continue;
    if (message[property] !== undefined && message[property] !== null) {
      const info = resolveEffectInfo(message[property]);
      if (info) return info;
    }
  }
  return null;
}

/**
 * Power-up wire fields for a text effect (v2.9.5). The LS
 * send task carries the numeric power_up_style AND the
 * named metadata_dataclass.power_up.power_up_style; both
 * come from the captured message_powerup_data enum
 * (love=1, giftwrap=2, celebration=3, fire=4). Returns
 * null for effects without a captured power-up entry
 * (magic, seasonal candidates, avatar effects) so send
 * paths only attach fields Messenger is known to read.
 */
function getPowerUpFields(effect) {
  const info = effect && typeof effect === "object" && effect.name
    ? effect
    : resolveEffectInfo(effect);
  if (!info || !info.powerUpName || !info.id) return null;
  return {
    power_up_style: Number(info.id),
    powerUpName: info.powerUpName,
    metadata_dataclass: { power_up: { power_up_style: info.powerUpName } }
  };
}

function randomFrom(list, randomFn) {
  const pick = typeof randomFn === "function" ? randomFn : Math.random;
  return list[Math.floor(pick() * list.length)] || list[0];
}

function randomTextEffect(randomFn) {
  return randomFrom(EFFECT_CATALOG.filter((e) => e.kind === "text"), randomFn);
}

function randomAvatarEffect(randomFn) {
  return randomFrom(EFFECT_CATALOG.filter((e) => e.kind === "avatar"), randomFn);
}

module.exports = {
  EFFECT_PROPERTIES,
  TEXT_EFFECTS,
  EFFECT_CATALOG,
  EFFECT_ALIASES,
  AVATAR_SEND_TYPE,
  AVATAR_SOURCE,
  getTextEffectId,
  toTextEffectId,
  resolveEffectInfo,
  getEffectInfo,
  getPowerUpFields,
  randomTextEffect,
  randomAvatarEffect
};
