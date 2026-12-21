// ============================================
//  NATIVETEST.JS — true-native effects test
//  Author : ZK Zihad
//  v2.9.96: admin-only live-proof bundle for FCA
//  ZK true-native effects. Public _effect/_avatar
//  stay removed until a native render is proven
//  live; this command is how the proof is run:
//    _nativetest effect love <text>
//    _nativetest avatar laugh
//    _nativetest music <song>
//    _nativetest list
//  Text effects ride the LS power-up wire (verified
//  ids 1-4). Avatar re-shares a captured
//  SelfieSticker (send a native avatar effect in
//  a bot group once — onAnyEvent captures it).
//  Music sends only with native ids (capture
//  catalog / IG session); no audio fallback here,
//  so a pass can never be a lookalike. Every send
//  logs [FCA ZK Native] kind=.. route=.. ack=...
// ============================================

"use strict";

const avatarCatalog = require("./assets/zkAvatarCatalog.js");

const AVATAR_EFFECT_NAMES = ["love", "anger", "laugh", "cry"];

function nlog(line) {
  try { console.log(`[ZK NativeTest] ${line}`); } catch (_) { /* logging must never break a send */ }
}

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

function nativeApi(api) {
  if (api && api.zkNative && typeof api.zkNative.sendTextEffect === "function") return api.zkNative;
  return null;
}

function resultLine(kind, result) {
  const verify = result.verified ? "ok" : "skip";
  return `Native ${kind} sent: route=${result.route} ack=${result.messageID} verify=${verify}`;
}

async function runEffect(ctx, args) {
  const { api, event, message } = ctx;
  const effect = String(args[0] || "").toLowerCase();
  const text = args.slice(1).join(" ").trim();
  if (!effect || !text) {
    return message.reply("Usage: _nativetest effect <love|gift_wrap|celebration|fire> <text>");
  }
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  react(ctx, "⏳");
  try {
    const result = await native.sendTextEffect(effect, text, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=effect route=${result.route} ack=${result.messageID} effect=${result.effect} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(resultLine("effect", result));
  } catch (err) {
    nlog(`kind=effect route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native effect failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runAvatar(ctx, args) {
  const { api, event, message } = ctx;
  const effect = String(args[0] || "laugh").toLowerCase();
  if (!AVATAR_EFFECT_NAMES.includes(effect)) {
    return message.reply(`Usage: _nativetest avatar <${AVATAR_EFFECT_NAMES.join("|")}>`);
  }
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  const entry = avatarCatalog.latestEntry();
  if (!entry) {
    nlog("kind=avatar route=ls ack=none reason=needs-capture");
    react(ctx, "❌");
    return message.reply(
      "No captured SelfieSticker yet. Send a native avatar effect in a bot group once " +
        "(it is captured automatically), then run _nativetest avatar again."
    );
  }
  react(ctx, "⏳");
  try {
    const result = await native.sendAvatarNative(entry, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=avatar route=${result.route} ack=${result.messageID} shape=${result.shape} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(
      `${resultLine("avatar", result)} shape=${result.shape} (effect label: ${effect}; captured sticker re-share)`
    );
  } catch (err) {
    nlog(`kind=avatar route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native avatar failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runMusic(ctx, args) {
  const { api, event, message } = ctx;
  const query = args.join(" ").trim();
  if (!query) return message.reply("Usage: _nativetest music <song>");
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  if (typeof api.searchMusic !== "function") return message.reply("Music search unavailable on this engine.");
  react(ctx, "⏳");
  try {
    const found = await api.searchMusic(query, { limit: 5 });
    const tracks = (found && found.tracks) || [];
    const track = tracks.find((t) => t && (t.mediaContentFbid || t.audioAssetId || t.fbMusicId || t.attachmentFbid));
    if (!track) {
      nlog("kind=music route=xma ack=none reason=no-native-ids");
      react(ctx, "❌");
      return message.reply(
        "No native music ids for that song yet. Send the native music sticker in a bot group once " +
          "(capture), or set ZK_IG_SESSIONID, then retry."
      );
    }
    const result = await native.sendMusicNative(track, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=music route=${result.route} ack=${result.messageID} shape=${result.shape} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(`${resultLine("music", result)} shape=${result.shape} (${result.title} - ${result.artist})`);
  } catch (err) {
    nlog(`kind=music route=xma ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native music failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runList(ctx) {
  const { api, message } = ctx;
  const native = nativeApi(api);
  const effects = native && typeof native.listTextEffects === "function"
    ? native.listTextEffects()
    : [];
  const verified = effects.filter((e) => e.verified).map((e) => `${e.name} (${e.id})`).join(", ");
  const candidates = effects.filter((e) => !e.verified).map((e) => e.name).join(", ");
  const entries = avatarCatalog.listEntries();
  return message.reply(
    [
      "Native test (admin only)",
      `Text effects (verified): ${verified || "none"}`,
      `Candidates (unverified): ${candidates || "none"}`,
      `Avatar: ${entries.length} captured SelfieSticker(s)`,
      "Music: native ids via capture catalog / IG session",
      "Usage: _nativetest effect love <text> | avatar laugh | music <song>"
    ].join("\n")
  );
}

module.exports = {
  config: {
    name: "nativetest",
    aliases: ["nt"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Admin-only true-native effects test (text effect / avatar / music sticker)"
    },
    category: "admin",
    guide: {
      en: "{pn} effect <love|gift_wrap|celebration|fire> <text>\n"
        + "{pn} avatar <love|anger|laugh|cry>\n"
        + "{pn} music <song>\n"
        + "{pn} list"
    }
  },

  langs: {
    en: {}
  },

  onStart: async function (ctx) {
    const args = Array.isArray(ctx.args) ? ctx.args : [];
    const sub = String(args[0] || "list").toLowerCase();
    const rest = args.slice(1);
    if (sub === "effect") return runEffect(ctx, rest);
    if (sub === "avatar") return runAvatar(ctx, rest);
    if (sub === "music") return runMusic(ctx, rest);
    return runList(ctx);
  },

  // v2.9.96: capture native avatar effects
  // (SelfieStickers) from incoming messages so
  // _nativetest avatar can re-share them natively.
  // Side-effect only; never replies, never throws.
  onAnyEvent: async function ({ event, api }) {
    try {
      if (!event || !Array.isArray(event.attachments) || !event.attachments.length) return;
      let botID = "";
      try {
        botID = api && typeof api.getCurrentUserID === "function" ? String(api.getCurrentUserID() || "") : "";
      } catch (_) { /* bot-id lookup is best-effort */ }
      avatarCatalog.captureFromEvent(event, { botID });
    } catch (_) {
      /* capture must never break the event path */
    }
  },

  _test: { runEffect, runAvatar, runMusic, runList, AVATAR_EFFECT_NAMES }
};
