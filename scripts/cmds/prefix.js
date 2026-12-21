"use strict";

/**
 * Prefix — ZK Bot (by ZK Zihad)
 * Bot er prefix dekha / change kora.
 *
 *   _prefix              → prefix info card
 *   prefix (bare word)   → same card
 *   _prefix <new>        → react diye confirm korle group prefix change
 *   _prefix <new> -g     → global prefix change (bot admin only)
 *   _prefix reset        → group prefix default e fire
 *
 * No-prefix mode global + admin-only (v3.1.7): card e
 * group prefix sobsomoy real prefix dekhay, mode ON thakle
 * pase "(admin noprefix)" marker thake.
 */

const fs = require("fs-extra");
// Card replies ride the native text-effect wire with a rotating
// effect (love -> fire -> gift -> celebration, per thread).
const { sendEffectReply } = require("./assets/zkEffectReply.js");
let zkNoPrefix = { isEnabled: () => false };
try {
  zkNoPrefix = require("../../bot/handler/zkNoPrefix.js");
} catch (_) { /* marker only; card must not depend on it */ }

const ONCE_GUARD_MS = 30 * 1000;
const seenBarePrefix = new Map(); // messageID -> timestamp

function globalPrefix() {
  return global.GoatBot?.config?.prefix || "_";
}

function threadPrefix(threadID, utilsImpl) {
  const utils = utilsImpl || global.utils;
  let prefix = "";
  try {
    prefix = typeof utils?.getPrefix === "function" ? utils.getPrefix(threadID) : globalPrefix();
  } catch (_) {
    prefix = globalPrefix();
  }
  // v3.1.7: always the effective prefix (thread, else
  // global) — never "(no prefix)".
  return prefix || globalPrefix();
}

function noPrefixMarker(noPrefixImpl) {
  const impl = noPrefixImpl || zkNoPrefix;
  try {
    return impl.isEnabled() ? " (admin noprefix)" : "";
  } catch (_) {
    return "";
  }
}

// Compact card (no box borders): Messenger does not render the
// native text-effect background on the long boxed card, so keep
// the same header + info lines without the border lines.
function prefixCard(threadID, utilsImpl, noPrefixImpl) {
  return [
    "「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎",
    `🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx : ${globalPrefix()}`,
    `🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : ${threadPrefix(threadID, utilsImpl)}${noPrefixMarker(noPrefixImpl)}`
  ].join("\n");
}

function seenRecently(messageID, now = Date.now()) {
  if (!messageID) return false;
  const last = seenBarePrefix.get(String(messageID)) || 0;
  if (now - last < ONCE_GUARD_MS) return true;
  seenBarePrefix.set(String(messageID), now);
  if (seenBarePrefix.size > 200) {
    for (const [id, ts] of seenBarePrefix) {
      if (now - ts >= ONCE_GUARD_MS) seenBarePrefix.delete(id);
    }
  }
  return false;
}

async function onStart({ api, message, role, args = [], commandName, event, threadsData }) {
  if (!args[0]) {
    return sendEffectReply({ api, event, message }, prefixCard(event.threadID));
  }

  if (String(args[0]).toLowerCase() === "reset") {
    await threadsData.set(event.threadID, null, "data.prefix");
    return sendEffectReply({ api, event, message }, prefixCard(event.threadID));
  }

  const newPrefix = args[0];
  const setGlobal = args[1] === "-g";

  if (setGlobal) {
    if (role < 2) {
      return message.reply("❌ Only a bot admin can change the global prefix.");
    }
    global.GoatBot.config.prefix = newPrefix;
    fs.writeFileSync(global.client.dirConfig, JSON.stringify(global.GoatBot.config, null, 2));
    return sendEffectReply({ api, event, message }, prefixCard(event.threadID));
  }

  const info = await message.reply("React to this message to confirm the group prefix change.");
  if (info?.messageID && global.GoatBot?.onReaction) {
    global.GoatBot.onReaction.set(info.messageID, {
      commandName,
      messageID: info.messageID,
      author: event.senderID,
      newPrefix,
      setGlobal: false
    });
  }
  return info;
}

async function onReaction({ api, message, threadsData, event, Reaction }) {
  const { author, newPrefix } = Reaction;
  if (String(event.userID) !== String(author)) return;
  await threadsData.set(event.threadID, newPrefix, "data.prefix");
  return sendEffectReply({ api, event, message }, prefixCard(event.threadID));
}

async function onChat({ api, event, message }) {
  if (!event?.body || String(event.body).trim().toLowerCase() !== "prefix") return;
  if (seenRecently(event.messageID)) return;
  return () => sendEffectReply({ api, event, message }, prefixCard(event.threadID));
}

module.exports = {
  config: {
    name: "prefix",
    version: "2.4",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show or change the bot prefix for this group or globally (bot admin)"
    },
    category: "config",
    guide: {
      en: "{pn} — prefix info card\n{pn} <new prefix> — group prefix change (react to confirm)\n{pn} <new prefix> -g — global prefix change (bot admin)\n{pn} reset — group prefix default"
    }
  },

  onStart,
  onReaction,
  onChat,

  _test: { prefixCard, threadPrefix, noPrefixMarker, seenRecently, onStart, onReaction, onChat, seenBarePrefix, ONCE_GUARD_MS }
};
