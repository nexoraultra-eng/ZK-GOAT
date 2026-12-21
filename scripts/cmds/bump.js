// ============================================
//  BUMP.JS — native message forward
//  Author : ZK Zihad
//  v3.0.0: bump is back, native this time. Reply
//  to a message and _bump forwards it with
//  Messenger's own forward wire (FCA ZK LS
//  label-46 send_type 5 + forwarded_msg_id) —
//  the server copies the content and stamps the
//  "Forwarded" marker. No re-upload, no
//  lookalike re-send (the v2.9.12 composite that
//  stored no native marker is gone).
//  _bump <threadID> forwards to another thread
//  (bot admins only). Failure = ❌ reaction
//  only, no error text.
// ============================================

"use strict";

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

function forwardFn(api) {
  if (api && typeof api.forwardMessage === "function") return api.forwardMessage.bind(api);
  if (api && api.zkNative && typeof api.zkNative.forwardMessage === "function")
    return api.zkNative.forwardMessage.bind(api.zkNative);
  return null;
}

module.exports = {
  config: {
    name: "bump",
    aliases: ["b", "forward", "fwd"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Forward a message natively (reply to it)"
    },
    category: "utility",
    guide: {
      en: "Reply to a message: {pn}\nAdmin: {pn} <threadID>"
    }
  },

  langs: {
    en: {
      usage: "Reply to a message, then type _bump to forward it."
    }
  },

  onStart: async function (ctx) {
    const { api, event, args, message, getLang, role } = ctx;
    // v3.0.1: read the reply target from every normalized
    // spelling — nested messageReply first, then the flat
    // accessors FCA ZK sets alongside it.
    const replied = event && event.messageReply;
    const sourceID =
      (replied && (replied.messageID || replied.messageId || replied.message_id || replied.mid)) ||
      (event && (event.replyToMessageId || event.repliedToMessageId || event.replySourceId));
    if (!sourceID) return message.reply(getLang("usage"));

    const destArg = String(args[0] || "").trim();
    let destThreadID = String(event.threadID);
    if (destArg) {
      // Cross-thread forwarding is a bot-admin tool;
      // members bump inside their own thread only.
      if (!/^\d+$/.test(destArg) || (typeof role === "number" && role < 2)) {
        react(ctx, "❌");
        return;
      }
      destThreadID = destArg;
    }

    const forward = forwardFn(api);
    if (!forward) {
      react(ctx, "❌");
      return;
    }
    try {
      const result = await forward(String(sourceID), destThreadID, {});
      try {
        console.log(
          `[ZK Bump] src=${sourceID} dest=${destThreadID} ack=${result.messageID} ` +
            `verify=${result.verified ? "ok" : "skip"} forwarded=${result.forwarded === true ? "yes" : result.forwarded === false ? "no" : "unknown"}`
        );
      } catch (_) { /* logging only */ }
      react(ctx, "✅");
    } catch (err) {
      try {
        console.log(`[ZK Bump] src=${sourceID} dest=${destThreadID} ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
      } catch (_) { /* logging only */ }
      react(ctx, "❌");
    }
  }
};
