"use strict";

/**
 * Whitelist (wl) — ZK Bot (by ZK Zihad)
 * ONE GLOBAL admin switch (like _noprefix):
 *   _wl on    -> everywhere, only the bot admin (role >= 2)
 *                can use commands; members get nothing.
 *   _wl off   -> admin + everyone can use the bot (default).
 *   _wl       -> show current status.
 *
 * _wl itself is bot-admin only (role 2). The gate lives in
 * bot/handler/handlerEvents.js and reads
 * bot/handler/zkWhitelist.js, which persists the state in
 * the globalData store (key "zkWhitelist") so it survives
 * restarts.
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
    enabled ? "🔒 Whitelist ON" : "🔓 Whitelist OFF"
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

    if (!(Number(role) >= 2))
      return message.reply(errorBox("Whitelist", "Only the bot admin can turn WL on/off."));

    if (choice === state.enabled)
      return message.reply(statusBox(state.enabled));

    const senderID = (event && (event.senderID || event.userID)) || "";
    const next = await zkWhitelist.setEnabled(globalData, choice, senderID);
    return message.reply(statusBox(next.enabled));
  } catch (err) {
    return message.reply(errorBox("Whitelist", `Could not save setting: ${err.message || err}`));
  }
}

module.exports = {
  config: {
    name: "wl",
    aliases: ["whitelist"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Global whitelist: when ON, only the bot admin can use commands (bot admin only)"
    },
    shortDescription: "Global whitelist on/off (bot admin only)",
    longDescription:
      "One global switch: when ON, only the bot admin can use commands in every group; members get no reply. When OFF (default), everyone can use the bot. Bot admin only.",
    category: "config",
    guide: {
      en: "{pn} on — bot admin only, everywhere\n{pn} off — everyone can use the bot\n{pn} status — current mode"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseToggle, statusBox, run }
};
