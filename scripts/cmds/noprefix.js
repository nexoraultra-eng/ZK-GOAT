"use strict";

/**
 * NoPrefix — ZK Bot (by ZK Zihad)
 * Global admin no-prefix mode on/off.
 *
 * Usage (bot admin only):
 *   _noprefix on    -> bot admins can run commands without
 *                      prefix, in every group
 *   _noprefix off   -> prefix required for everyone
 *   _noprefix       -> show current mode
 *
 * Implementation: the mode is GLOBAL (one switch for the
 * whole bot, persisted in the globalData store under
 * "zkNoPrefix" — see bot/handler/zkNoPrefix.js). While ON,
 * only bot admins (config.adminBot, role 2) may skip the
 * prefix; members still use it. Thread prefixes are never
 * touched, so the prefix card always shows the real prefix.
 */

const { errorBox } = require("./assets/zkBox.js");
const zkNoPrefix = require("../../bot/handler/zkNoPrefix.js");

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

// v2.9.9: replies are one short line only (user request).
function statusText(enabled) {
  return enabled ? "✅ No Prefix ON (admin)" : "✅ No Prefix OFF";
}

async function run({ event, args = [], message, globalData, prefix }) {
  const usagePrefix = typeof prefix === "string" && prefix ? prefix : globalPrefix();

  try {
    const choice = parseToggle(args[0]);

    if (!args[0] || String(args[0]).toLowerCase() === "status") {
      const state = await zkNoPrefix.getState(globalData);
      return message.reply(statusText(state.enabled));
    }

    if (choice === null) {
      return message.reply(`❌ ${usagePrefix}noprefix on/off`);
    }

    const state = await zkNoPrefix.setEnabled(globalData, choice, event?.senderID || event?.userID);
    return message.reply(statusText(state.enabled));
  } catch (err) {
    return message.reply(errorBox("No Prefix", `Could not save setting: ${err.message || err}`));
  }
}

module.exports = {
  config: {
    name: "noprefix",
    aliases: ["nopfx", "prefixless"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Global admin no-prefix mode on/off (bot admin)"
    },
    shortDescription: "Admin commands without prefix on/off",
    longDescription:
      "Turn the global admin no-prefix mode on or off. When on, bot admins can run commands by name only (help, ping, uptime) in every group; members still need the prefix. When off, the prefix is required for everyone.",
    category: "config",
    guide: {
      en: "{pn} on — admin no-prefix on (every group)\n{pn} off — prefix required for everyone\n{pn} status — current mode"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseToggle, statusText, run }
};
