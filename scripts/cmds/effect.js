// ============================================
//  EFFECT.JS — native text effects
//  Author : ZK Zihad
//  v2.9.99: public _effect restored. Text effects
//  ride the FCA ZK native LS power-up wire
//  (power_up_style 1-4) — Messenger itself renders
//  the animation. Gift + fire are live-proven
//  (2026-12-21 09:32 +06); love + celebration use
//  the same wire. Only verified native effects are
//  offered here; candidates stay in _nativetest.
//  Failure = ❌ reaction only, no error text.
// ============================================

"use strict";

const EFFECT_ALIASES = {
  love: "love",
  hearts: "love",
  heart: "love",
  gift: "gift_wrap",
  gift_wrap: "gift_wrap",
  giftwrap: "gift_wrap",
  celebration: "celebration",
  confetti: "celebration",
  fire: "fire"
};

const EFFECT_LIST = [
  "❤️ love",
  "🎁 gift",
  "🎉 celebration",
  "🔥 fire"
];

function react(ctx, emoji) {
  try {
    const { message, event, api } = ctx || {};
    if (message && typeof message.reaction === "function" && event && event.messageID) {
      const p = message.reaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return;
    }
    if (api && typeof api.setMessageReaction === "function" && event && event.messageID) {
      const p = api.setMessageReaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) { /* reactions are feedback only */ }
}

module.exports = {
  config: {
    name: "effect",
    aliases: ["fx"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Send a native Messenger text effect"
    },
    category: "fun",
    guide: {
      en: "{pn} <love|gift|celebration|fire> <text>\n{pn} list"
    }
  },

  langs: {
    en: {
      usage: "Usage: _effect <love|gift|celebration|fire> <text>",
      list: "Native effects:\n%1\n\nExample: _effect love hello"
    }
  },

  onStart: async function ({ api, event, args, message, getLang }) {
    const first = String(args[0] || "").toLowerCase();
    if (!first || first === "list" || first === "help") {
      return message.reply(getLang("list", EFFECT_LIST.join("\n")));
    }
    const effect = EFFECT_ALIASES[first];
    const text = args.slice(1).join(" ").trim();
    if (!effect || !text) return message.reply(getLang("usage"));

    const native = api && api.zkNative && typeof api.zkNative.sendTextEffect === "function"
      ? api.zkNative
      : null;
    if (!native) {
      react({ message, event, api }, "❌");
      return;
    }
    try {
      const result = await native.sendTextEffect(effect, text, event.threadID, {
        replyToMessage: event.messageID
      });
      try {
        console.log(`[ZK Effect] effect=${effect} ack=${result.messageID} verify=${result.verified ? "ok" : "skip"}`);
      } catch (_) { /* logging only */ }
      react({ message, event, api }, "✅");
    } catch (err) {
      try {
        console.log(`[ZK Effect] effect=${effect} ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      } catch (_) { /* logging only */ }
      react({ message, event, api }, "❌");
    }
  }
};
