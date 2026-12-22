"use strict";

/**
 * Boxinfo — ZK Bot (by ZK Zihad)
 * This group's info: name, ID, members, admins, prefix,
 * emoji, language. Same card as _settings [14] / _listbox
 * (one source: assets/zkGroupInfo.js).
 */

const { groupInfoText } = require("./assets/zkGroupInfo.js");

async function run(ctx) {
  if (!ctx.event.isGroup)
    return ctx.message.reply("⚠️ Use this in a group.");
  return ctx.message.reply(await groupInfoText(ctx, ctx.event.threadID));
}

module.exports = {
  config: {
    name: "boxinfo",
    aliases: ["groupinfo"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show this group's info: name, ID, members, admins, prefix, emoji"
    },
    shortDescription: "Group info",
    longDescription:
      "Show this group's name, ID, member count, admin count, prefix, emoji and language.",
    category: "info",
    guide: {
      en: "{pn} — this group's info"
    }
  },

  onStart: run,

  _test: { run }
};
