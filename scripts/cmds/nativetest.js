// ============================================
//  NATIVETEST.JS — true-native effects test
//  Author : ZK Zihad
//  Admin-only live-proof bundle for FCA ZK
//  true-native sends:
//    _nativetest effect love <text>
//    _nativetest list
//  Text effects ride the LS power-up wire
//  (verified ids 1-4; gift + fire live-proven
//  2026-12-21). Candidate text effects
//  (magic/seasonal) may be proof-sent here with
//  allowCandidate (admin-only; public paths stay
//  strict) and log candidate=yes. Every send
//  logs [FCA ZK Native] kind=effect route=ls
//  ack=... v3.1.0: avatar + bump test paths
//  removed; v3.1.1: music test path removed
//  (native sticker chase dropped — _music is
//  fast audio-only).
// ============================================

"use strict";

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
    return message.reply(
      "Usage: _nativetest effect <love|gift_wrap|celebration|fire> <text>\n" +
      "Candidates (unverified, proof-only): magic, halloween, nom_nom_dash, new_years, valentines_day, anti_valentines"
    );
  }
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  react(ctx, "⏳");
  try {
    const result = await native.sendTextEffect(effect, text, event.threadID, {
      replyToMessage: event.messageID,
      allowCandidate: true
    });
    nlog(`kind=effect route=${result.route} ack=${result.messageID} effect=${result.effect}${result.candidate ? " candidate=yes" : ""} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(resultLine("effect", result) + (result.candidate ? " candidate=yes (unverified id — check the render)" : ""));
  } catch (err) {
    nlog(`kind=effect route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native effect failed: ${String((err && err.message) || err).slice(0, 160)}`);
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
  return message.reply(
    [
      "Native test (admin only)",
      `Text effects (verified): ${verified || "none"}`,
      `Candidates (unverified): ${candidates || "none"}`,
      "Usage: _nativetest effect love <text>"
    ].join("\n")
  );
}

module.exports = {
  config: {
    name: "nativetest",
    aliases: ["nt"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Admin-only true-native effects test (text effects)"
    },
    category: "admin",
    guide: {
      en: "{pn} effect <love|gift_wrap|celebration|fire> <text>\n"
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
    return runList(ctx);
  },

  _test: { runEffect, runList }
};
