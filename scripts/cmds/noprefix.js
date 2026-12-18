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

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");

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

function statusBox(data, prefixForUsage) {
  const on = isNoPrefixData(data);
  const restore = data?.prefixBeforeNoPrefix || globalPrefix();
  return zkBox({
    title: "No Prefix",
    icon: "✨",
    sections: [
      {
        lines: [
          { label: "Mode", value: on ? "ON (prefix chara command cholbe)" : "OFF (prefix lagbe)" },
          { label: "Current prefix", value: on ? "(none)" : effectivePrefix(data) },
          { label: "Restore prefix", value: restore }
        ]
      },
      {
        heading: "Usage",
        lines: [
          `${prefixForUsage}noprefix on — prefix chara command on koro`,
          `${prefixForUsage}noprefix off — ager prefix fire ano`,
          on ? "Example: help / ping / uptime" : `Example: ${effectivePrefix(data)}help`
        ]
      }
    ]
  });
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
  if (!threadID) return message.reply(errorBox("No Prefix", "Thread ID pawa jayni."));
  if (!threadsData || typeof threadsData.set !== "function") {
    return message.reply(errorBox("No Prefix", "Thread database ready na, pore abar try koro."));
  }

  const usagePrefix = typeof prefix === "string" ? prefix : globalPrefix();

  try {
    const data = await readThreadData(threadsData, threadID);
    const choice = parseToggle(args[0]);

    if (!args[0] || String(args[0]).toLowerCase() === "status") {
      return message.reply(statusBox(data, usagePrefix));
    }

    if (choice === null) {
      return message.reply(simpleBox("No Prefix", [
        "Bujhlam na. Usage:",
        `${usagePrefix}noprefix on`,
        `${usagePrefix}noprefix off`,
        `${usagePrefix}noprefix status`
      ], "✨"));
    }

    if (choice === true) {
      if (isNoPrefixData(data)) {
        return message.reply(simpleBox("No Prefix", [
          "No-prefix mode already ON ache.",
          "Example: help / ping / uptime"
        ], "✨"));
      }
      const previous = await setNoPrefix(threadsData, threadID, data);
      return message.reply(zkBox({
        title: "No Prefix ON",
        icon: "✅",
        sections: [
          {
            lines: [
              "Ekhon prefix charai command cholbe.",
              "Example: help / ping / uptime / sing <song>",
              { label: "Ager prefix", value: previous },
              { label: "Off korte", value: "noprefix off" }
            ]
          }
        ]
      }));
    }

    if (!isNoPrefixData(data)) {
      return message.reply(simpleBox("No Prefix", [
        "No-prefix mode already OFF ache.",
        { label: "Current prefix", value: effectivePrefix(data) }
      ], "✨"));
    }

    const restored = await clearNoPrefix(threadsData, threadID, data);
    return message.reply(zkBox({
      title: "No Prefix OFF",
      icon: "✅",
      sections: [
        {
          lines: [
            { label: "Prefix fire esheche", value: restored },
            `Example: ${restored}help`
          ]
        }
      ]
    }));
  } catch (err) {
    return message.reply(errorBox("No Prefix", `Setting save korte parlam na: ${err.message || err}`));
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
    shortDescription: "Prefix chara command on/off",
    longDescription:
      "Enable or disable prefix-less commands for this thread. When on, commands work by name only (help, ping, uptime); normal chat messages that are not command names stay silent. Turning it off restores the previous prefix.",
    category: "config",
    guide: {
      en: "{pn} on — prefix chara command on\n{pn} off — ager prefix restore\n{pn} status — current mode"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseToggle, isNoPrefixData, effectivePrefix, statusBox, setNoPrefix, clearNoPrefix, run }
};
