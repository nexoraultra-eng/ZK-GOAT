"use strict";

/**
 * Listbox — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2). Lists the groups the bot is in
 * (numbered, name + member count); reply with a number to
 * see that group's info (same card as _boxinfo).
 */

const { createPanel } = require("./assets/zkPanel.js");
const { groupInfoText, memberCount } = require("./assets/zkGroupInfo.js");

const LIST_CAP = 30;

async function botGroups(ctx) {
  const botID = String(ctx.api.getCurrentUserID());
  const all = await ctx.threadsData.getAll();
  return (all || []).filter(
    (t) => t && t.isGroup && Array.isArray(t.members)
      && t.members.some((m) => String(m.userID) === botID && m.inGroup)
  );
}

const panel = createPanel({
  name: "listbox",
  title: "ZK Bot Groups",
  items: [
    {
      label: "Group list",
      async run(ctx, h) {
        const groups = (await botGroups(ctx)).slice(0, LIST_CAP);
        if (!groups.length) return h.reply("⚠️ The bot is in no groups.");
        const lines = groups.map(
          (t, i) => `${i + 1}. ${t.threadName || "Unnamed group"} — ${memberCount(t)} members`
        );
        return h.prompt(
          `Groups (${groups.length}):\n${lines.join("\n")}\n\nReply with a number for group info.`,
          async (body, c, hh) => {
            const target = groups[parseInt(body.trim(), 10) - 1];
            if (!target) return hh.fail();
            return hh.reply(await groupInfoText(c, target.threadID));
          }
        );
      }
    }
  ]
});

// _listbox opens the list directly (no one-item menu first):
// onStart runs the single item; replies flow through the panel.
async function onStart(ctx) {
  if (!(Number(ctx.role) >= 2)) return;
  return panel.items[0].run(ctx, panel.helpers(ctx));
}

module.exports = {
  config: {
    name: "listbox",
    aliases: ["boxlist"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "List groups the bot is in (bot admin only); reply a number for group info"
    },
    shortDescription: "Group list (bot admin only)",
    longDescription:
      "Numbered list of the groups the bot is in, with member counts. Reply with a number to see that group's info. Bot admin only.",
    category: "info",
    guide: {
      en: "{pn} — group list, reply with a number"
    }
  },

  onStart,
  onReply: panel.onReply,

  _test: { panel, botGroups, onStart }
};
