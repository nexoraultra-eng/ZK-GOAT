"use strict";

/**
 * NoPrefix — ZK Bot (by ZK Zihad)
 * Turn prefix-less command use on/off for this thread.
 *
 * Usage:
 *   _noprefix on    -> commands work without prefix (help, ping...)
 *   _noprefix off   -> restore the previous/default prefix
 *   _noprefix       -> show current mode
 *
 * Implementation: thread data keeps `data.noPrefix=true`,
 * `data.prefix=""`, and `data.prefixBeforeNoPrefix` (the
 * prefix to restore). utils.getPrefix() returns "" for such
 * threads, and the dispatcher only treats a message as a
 * command when its first word resolves to a real command,
 * so normal chat stays silent. The old/global prefix still
 * works as a convenience while no-prefix is on.
 */

const { errorBox } = require("./assets/zkBox.js");

const ON_WORDS = new Set(["on", "enable", "enabled", "true", "1", "yes"]);
const OFF_WORDS = new Set(["off", "disable", "disabled", "false", "0", "no", "reset"]);

function parseToggle(value) {
  const word = String(value || "").trim().toLowerCase();
  if (ON_WORDS.has(word)) return true;
  if (OFF_WORDS.has(word)) return false;
  return null;
}

function globalPrefix() {
  return global.GoatBot?.config?.prefix || global.config?.prefix || "_";
}

async function readThreadData(threadsData, threadID) {
  if (threadsData && typeof threadsData.get === "function") {
    try {
      const data = await threadsData.get(threadID, "data");
      if (data && typeof data === "object") return data;
    } catch (_) {}
  }
  const found = global.db?.allThreadData?.find((t) => t.threadID == threadID);
  return found?.data || {};
}

function isNoPrefixData(data) {
  return data?.noPrefix === true || data?.prefix === "";
}

function effectivePrefix(data) {
  if (isNoPrefixData(data)) return "";
  return data?.prefix || globalPrefix();
}

// v2.9.9: replies are one short line only (user request) —
// no examples, no usage block, no big box.
function statusBox(data) {
  return isNoPrefixData(data) ? "✅ No Prefix ON" : "✅ No Prefix OFF";
}

async function setNoPrefix(threadsData, threadID, data) {
  const previous = isNoPrefixData(data)
    ? data.prefixBeforeNoPrefix || globalPrefix()
    : data.prefix || globalPrefix();
  await threadsData.set(threadID, previous, "data.prefixBeforeNoPrefix");
  await threadsData.set(threadID, "", "data.prefix");
  await threadsData.set(threadID, true, "data.noPrefix");
  return previous;
}

async function clearNoPrefix(threadsData, threadID, data) {
  const restore = data.prefixBeforeNoPrefix || null;
  const restoreValue = restore && restore !== globalPrefix() ? restore : null;
  await threadsData.set(threadID, restoreValue, "data.prefix");
  await threadsData.set(threadID, false, "data.noPrefix");
  await threadsData.set(threadID, null, "data.prefixBeforeNoPrefix");
  return restore || globalPrefix();
}

async function run({ event, args = [], message, threadsData, prefix }) {
  const threadID = event?.threadID;
  if (!threadID) return message.reply(errorBox("No Prefix", "Thread ID not found."));
  if (!threadsData || typeof threadsData.set !== "function") {
    return message.reply(errorBox("No Prefix", "Thread database is not ready, try again later."));
  }

  const usagePrefix = typeof prefix === "string" ? prefix : globalPrefix();

  try {
    const data = await readThreadData(threadsData, threadID);
    const choice = parseToggle(args[0]);

    if (!args[0] || String(args[0]).toLowerCase() === "status") {
      return message.reply(statusBox(data));
    }

    if (choice === null) {
      return message.reply(`❌ ${usagePrefix}noprefix on/off`);
    }

    if (choice === true) {
      if (isNoPrefixData(data)) {
        return message.reply("✅ No Prefix ON");
      }
      await setNoPrefix(threadsData, threadID, data);
      return message.reply("✅ No Prefix ON");
    }

    if (!isNoPrefixData(data)) {
      return message.reply("✅ No Prefix OFF");
    }

    await clearNoPrefix(threadsData, threadID, data);
    return message.reply("✅ No Prefix OFF");
  } catch (err) {
    return message.reply(errorBox("No Prefix", `Could not save setting: ${err.message || err}`));
  }
}

module.exports = {
  config: {
    name: "noprefix",
    aliases: ["nopfx", "prefixless"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 1,
    description: {
      en: "Turn prefix-less command use on/off for this thread (group admin)"
    },
    shortDescription: "Commands without prefix on/off",
    longDescription:
      "Enable or disable prefix-less commands for this thread. When on, commands work by name only (help, ping, uptime); normal chat messages that are not command names stay silent. Turning it off restores the previous prefix.",
    category: "config",
    guide: {
      en: "{pn} on — commands without prefix on\n{pn} off — restore previous prefix\n{pn} status — current mode"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseToggle, isNoPrefixData, effectivePrefix, statusBox, setNoPrefix, clearNoPrefix, run }
};
