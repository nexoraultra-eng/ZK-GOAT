"use strict";

/**
 * ZK FCA — Messenger send effects support
 * Original code by ZK Zihad for ZK Bot (Goat-Bot-V2 fork)
 *
 * Messenger message effects (iPhone-style send effects).
 *
 * Mapping honesty (v2.8.0):
 *   - love=1, gift=2, fire=3, confetti/celebration=4 and
 *     magic/sparkles=5 are the long-standing numeric
 *     text_effect ids observed on the Messenger wire.
 *   - Seasonal names (halloween, nom_nom_dash, new_years,
 *     valentines_day, anti_valentines) exist in Messenger
 *     clients, but their numeric ids are NOT verified from
 *     this codebase. They carry a best-effort candidate id
 *     plus a verified fallback id: send paths try the
 *     candidate first and degrade to the fallback (then to
 *     a plain send) if Facebook rejects it, so a wrong
 *     candidate can never lose the message.
 *   - Avatar effects (avatar_love/anger/laugh/cry) are not
 *     plain text effects in Messenger: the client animates
 *     the sender's avatar. ZK FCA emulates them by sending
 *     the bot avatar image with the closest verified text
 *     effect (see zkFca.sendWithEffect / zkEngine). On
 *     fca-nx they degrade to the closest verified text
 *     effect too (v2.9.2): fca-nx's AVATAR_* wire ids
 *     1000-1003 are unverified in its own source and live
 *     sends with them produced no animation.
 *
 * Usage: api.sendMessage({ body: "Hello", effect: "confetti" }, threadID)
 *        api.sendMessage({ body: "Hello", textEffect: 3 }, threadID)
 */

const EFFECT_CATALOG = Object.freeze([
  { name: "love", kind: "text", id: "1", fallbackId: "1", verified: true, emoji: "❤️", label: "Hearts / Love" },
  { name: "gift_wrap", kind: "text", id: "2", fallbackId: "2", verified: true, emoji: "🎁", label: "Gift Wrap" },
  { name: "fire", kind: "text", id: "3", fallbackId: "3", verified: true, emoji: "🔥", label: "Fire" },
  { name: "celebration", kind: "text", id: "4", fallbackId: "4", verified: true, emoji: "🎉", label: "Celebration / Confetti" },
  { name: "magic", kind: "text", id: "5", fallbackId: "5", verified: true, emoji: "✨", label: "Sparkles / Magic" },
  // Seasonal: candidate ids are best-effort and unverified;
  // fallbackId is the verified effect used if Facebook
  // rejects the candidate (send paths degrade, never fail).
  { name: "halloween", kind: "seasonal", id: "6", fallbackId: "3", verified: false, emoji: "🎃", label: "Halloween" },
  { name: "nom_nom_dash", kind: "seasonal", id: "7", fallbackId: "4", verified: false, emoji: "🍬", label: "Nom Nom Dash" },
  { name: "new_years", kind: "seasonal", id: "8", fallbackId: "4", verified: false, emoji: "🎆", label: "New Years" },
  { name: "valentines_day", kind: "seasonal", id: "9", fallbackId: "1", verified: false, emoji: "💝", label: "Valentines Day" },
  { name: "anti_valentines", kind: "seasonal", id: "10", fallbackId: "3", verified: false, emoji: "💔", label: "Anti Valentines" },
  // Avatar: id stays null (no verified numeric id); the
  // send layer attaches the bot avatar image and applies
  // fallbackId so something always animates.
  { name: "avatar_love", kind: "avatar", id: null, fallbackId: "1", verified: false, emoji: "😍", label: "Avatar Love" },
  { name: "avatar_anger", kind: "avatar", id: null, fallbackId: "3", verified: false, emoji: "😡", label: "Avatar Anger" },
  { name: "avatar_laugh", kind: "avatar", id: null, fallbackId: "4", verified: false, emoji: "😂", label: "Avatar Laugh" },
  { name: "avatar_cry", kind: "avatar", id: null, fallbackId: "5", verified: false, emoji: "😢", label: "Avatar Cry" }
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
  getTextEffectId,
  toTextEffectId,
  resolveEffectInfo,
  getEffectInfo,
  randomTextEffect,
  randomAvatarEffect
};
