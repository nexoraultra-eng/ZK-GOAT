"use strict";

// ============================================
//  AVT.JS — animated avatar effects
//  Author : ZK Zihad
//  Place  : scripts/cmds/avt.js
//
//  Sends a Messenger avatar effect: the bot account's
//  profile picture with an animated effect (love, anger,
//  laugh, cry), composited and sent natively by ZK FCA
//  (api.sendAvatarEffect). _avt lists the effects and a
//  number reply sends the chosen one; _avt <effect>
//  [text] sends directly. The bot account needs a real
//  profile photo — without one the command says so
//  instead of sending a silhouette.
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
const { withReactionFeedback } = require("./assets/zkFca.js");

const LIST_TTL_MS = 10 * 60 * 1000;
const NO_PIC_TEXT =
  "Bot account has no profile picture.\nSet a profile photo on the bot account, then try again.";
const INVALID_CHOICE_TEXT = "Reply with a number from 1 to 4.";

// Fallback catalog if the engine list is unavailable;
// mirrors fb-chat-api/zk-fca/avatarEffect.js.
const FALLBACK_EFFECTS = [
  { number: 1, name: "love", emoji: "😍", label: "Love" },
  { number: 2, name: "anger", emoji: "😡", label: "Anger" },
  { number: 3, name: "laugh", emoji: "😂", label: "Laugh" },
  { number: 4, name: "cry", emoji: "😢", label: "Cry" }
];

function effectCatalog(api) {
  try {
    if (api && typeof api.listAvatarEffects === "function") {
      const list = api.listAvatarEffects();
      if (Array.isArray(list) && list.length) return list;
    }
  } catch (_) {
    /* fallback below */
  }
  return FALLBACK_EFFECTS;
}

function listBox(effects) {
  const lines = effects.map((e) => `${e.number}. ${e.emoji} ${e.name} — ${e.label}`);
  lines.push("Reply with a number to send.");
  lines.push("Direct: _avt love hello");
  return simpleBox("Avatar Effects", lines, "🎭");
}

// args: [] -> list; ["love", "hello", ...] -> direct send;
// ["2", "hi"] -> direct send by number.
function parseAvtArgs(args, effects) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  if (!list.length) return { mode: "list" };
  const head = list[0].trim().toLowerCase().replace(/[\s-]+/g, "_");
  const byNumber = /^[1-9]\d*$/.test(head) ? effects[Number(head) - 1] : null;
  const byName = effects.find((e) => e.name === head) || null;
  const effect = byNumber || byName;
  if (!effect) return { mode: "invalid", requested: list[0] };
  return { mode: "send", effect, text: list.slice(1).join(" ").trim() };
}

function errorTextFor(err) {
  if (err && err.code === "ZK_AVATAR_NO_PIC") return NO_PIC_TEXT;
  const cls = err && err.zkErrorClass;
  if (cls === "auth" || cls === "checkpoint")
    return "Bot session problem. Try again later.";
  if (cls === "rate-limit")
    return "Facebook is rate limiting right now. Try again in a few minutes.";
  if (cls === "validation" && err.message) return String(err.message);
  return "Could not send the avatar effect. Try again in a bit.";
}

function registerListReply(messageID, event) {
  const store = global.GoatBot?.onReply;
  if (!messageID || !store) return;
  store.set(messageID, {
    commandName: "avt",
    messageID,
    author: event.senderID,
    threadID: event.threadID,
    at: Date.now()
  });
}

async function sendEffect({ api, message, event, effect, text }) {
  await withReactionFeedback({ message, api, event }, async () => {
    try {
      await api.sendAvatarEffect(effect.name, event.threadID, {
        text: text || "",
        replyToMessage: event.messageID,
        isSingleUser: event.isGroup === false
      });
    } catch (err) {
      await message.reply(simpleBox("Avatar Effects", [errorTextFor(err)], "❌"));
      throw err;
    }
  });
}

module.exports = {
  config: {
    name: "avt",
    aliases: ["avatarfx"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Send an animated avatar effect with the bot profile picture"
    },
    shortDescription: "Animated avatar effects",
    longDescription:
      "Send a Messenger avatar effect (love, anger, laugh, cry) built from the bot account's profile picture. _avt lists the effects; reply with a number to send, or use _avt <effect> [text] directly. The bot account needs a profile photo set.",
    category: "fun",
    guide: {
      en: "{pn} — list avatar effects (reply with a number)\n{pn} <effect> [text] — send avatar effect\nEffects: love, anger, laugh, cry"
    }
  },

  langs: {
    en: {
      invalidChoice: INVALID_CHOICE_TEXT,
      noPic: NO_PIC_TEXT
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const effects = effectCatalog(api);
    const parsed = parseAvtArgs(args, effects);
    if (parsed.mode === "list") {
      const sent = await message.reply(listBox(effects));
      registerListReply(sent && sent.messageID, event);
      return;
    }
    if (parsed.mode === "invalid") {
      return message.reply(simpleBox("Avatar Effects", [
        `Unknown effect "${parsed.requested}".`,
        "Use: love, anger, laugh, cry",
        "Or send _avt to see the list."
      ], "❌"));
    }
    try {
      await sendEffect({ api, message, event, effect: parsed.effect, text: parsed.text });
    } catch (_) {
      /* reaction feedback already marked ❌ */
    }
  },

  onReply: async function ({ event, message, Reply, api }) {
    const at = (Reply && Reply.at) || 0;
    if (at && Date.now() - at > LIST_TTL_MS) {
      return message.reply(simpleBox("Avatar Effects", [
        "This list has expired — send _avt again."
      ], "⏳"));
    }
    const effects = effectCatalog(api);
    const choice = parseInt(String(event.body || "").trim(), 10);
    if (Number.isNaN(choice) || choice < 1 || choice > effects.length) {
      return message.reply(simpleBox("Avatar Effects", [INVALID_CHOICE_TEXT], "❌"));
    }
    try {
      await sendEffect({ api, message, event, effect: effects[choice - 1], text: "" });
    } catch (_) {
      /* reaction feedback already marked ❌ */
    }
  },

  // Exported for tests
  _test: {
    parseAvtArgs,
    listBox,
    errorTextFor,
    registerListReply,
    effectCatalog,
    FALLBACK_EFFECTS,
    NO_PIC_TEXT,
    INVALID_CHOICE_TEXT,
    LIST_TTL_MS
  }
};
