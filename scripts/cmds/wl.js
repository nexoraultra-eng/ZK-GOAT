"use strict";

/**
 * Whitelist (wl) — ZK Bot (by ZK Zihad)
 * Bot-wide whitelist mode:
 *   _wl on    -> only admins can use the bot (bot admins +
 *                thread admins); non-admin command attempts
 *                are silently ignored.
 *   _wl off   -> everyone can use the bot again (default).
 *   _wl       -> show current status.
 *
 * Changing the mode requires an admin (role >= 1). The gate
 * itself lives in bot/handler/handlerEvents.js and reads
 * bot/handler/zkWhitelist.js, which persists the state in
 * the globalData store (key "zkWhitelist") so it survives
 * restarts. This command is role 0 so anyone can view the
 * status while the whitelist is off; while it is on, the
 * gate silently drops non-admin attempts (including _wl).
 */

const { simpleBox, errorBox } = require("./assets/zkBox.js");
const zkWhitelist = require("../../bot/handler/zkWhitelist.js");

const ON_WORDS = new Set(["on", "enable", "enabled", "true", "1", "yes"]);
const OFF_WORDS = new Set(["off", "disable", "disabled", "false", "0", "no", "reset"]);

function parseToggle(value) {
  const word = String(value || "").trim().toLowerCase();
  if (ON_WORDS.has(word)) return true;
  if (OFF_WORDS.has(word)) return false;
  return null;
}

function statusBox(enabled) {
  return simpleBox("Whitelist", [
    enabled ? "🔒 Whitelist ON" : "🔓 Whitelist OFF",
    enabled
      ? "Ekhon shudhu admin-ra bot use korte parbe."
      : "Ekhon sobai bot use korte parbe."
  ]);
}

async function run({ event, args = [], message, role, globalData, prefix } = {}) {
  const usagePrefix = typeof prefix === "string" && prefix !== "" ? prefix : "_";
  try {
    const state = await zkWhitelist.getState(globalData);

    if (!args[0] || String(args[0]).toLowerCase() === "status")
      return message.reply(statusBox(state.enabled));

    const choice = parseToggle(args[0]);
    if (choice === null)
      return message.reply(errorBox("Whitelist", `Use: ${usagePrefix}wl on/off`));

    if (!(Number(role) >= 1))
      return message.reply(errorBox("Whitelist", "Shudhu admin WL on/off korte parbe."));

    if (choice === state.enabled)
      return message.reply(statusBox(state.enabled));

    const senderID = (event && (event.senderID || event.userID)) || "";
    const next = await zkWhitelist.setEnabled(globalData, choice, senderID);
    return message.reply(statusBox(next.enabled));
  } catch (err) {
    return message.reply(errorBox("Whitelist", `Setting save korte parlam na: ${err.message || err}`));
  }
}

module.exports = {
  config: {
    name: "wl",
    aliases: ["whitelist"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Whitelist mode: when ON, only admins can use the bot (toggle: admin only)"
    },
    shortDescription: "Whitelist on/off (admin only mode)",
    longDescription:
      "Turn the bot-wide whitelist on or off. When ON, only bot admins and thread admins can use commands; non-admin attempts are silently ignored. When OFF (default), everyone can use the bot. Changing the mode requires an admin; anyone can view the status.",
    category: "config",
    guide: {
      en: "{pn} on — shudhu admin-ra bot use korte parbe\n{pn} off — sobai bot use korte parbe\n{pn} status — current mode"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseToggle, statusBox, run }
};
