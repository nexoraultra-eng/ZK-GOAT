"use strict";

/**
 * Listbox — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2). Lists every group the bot is
 * added in (numbered, name + member count).
 *
 * Reply to the list:
 *   <number>       select that group → submenu
 *   add            pending group invites (reply a number
 *                  to accept/join, same flow as _join)
 *   out <number>   leave that group (confirm with "yes")
 *
 * Group submenu:
 *   [1] Box info   [2] Out (leave, confirm)
 *   [3] GC admins list
 *
 * Leaving uses FCA ZK leaveThread (remove self); failure
 * is a ❌ reaction only, never fake success.
 */

const { createPanel } = require("./assets/zkPanel.js");
const { groupInfoText, groupAdminsText, memberCount, botGroups } = require("./assets/zkGroupInfo.js");
const joinCmd = require("./join.js");

const LIST_CAP = 30;

function groupName(t) {
  // Same fallback as _join's threadLabel: name, then
  // threadName, then participant names, then unnamed.
  const name = t && (t.name || t.threadName);
  if (name && String(name).trim()) return String(name).trim();
  const participants = t && Array.isArray(t.participants) ? t.participants : [];
  const names = participants.map((p) => p && p.name).filter(Boolean);
  return names.length ? names.slice(0, 3).join(", ") : "Unnamed group";
}

async function leaveGroup(ctx, h, target) {
  const botID = String(ctx.api.getCurrentUserID());
  if (typeof ctx.api.leaveThread === "function")
    await h.callApi(ctx.api.leaveThread, ctx.api, [target.threadID]);
  else
    await h.callApi(ctx.api.removeUserFromGroup, ctx.api, [botID, target.threadID]);
}

function confirmOut(ctx, h, target) {
  return h.prompt(
    `Leave group: ${groupName(target)}?\nReply "yes" to confirm, anything else to cancel.`,
    async (body, c, hh) => {
      if (body.trim().toLowerCase() !== "yes")
        return hh.reply("Cancelled. ✅");
      await leaveGroup(c, hh, target); // throws → handler ❌, no fake success
      try {
        return await hh.reply(`✅ Left group: ${groupName(target)}`);
      } catch (_) {
        // Panel was opened inside the group just left;
        // the leave already happened, reply may not land.
        return undefined;
      }
    }
  );
}

function groupSubmenu(ctx, h, target) {
  return h.prompt(
    `${groupName(target)} — ${memberCount(target)} members\n` +
      "[1] Box info\n[2] Out (leave group)\n[3] GC admins list\n\n" +
      "Reply with a number.",
    async (body, c, hh) => {
      const pick = body.trim();
      if (pick === "1") return hh.reply(await groupInfoText(c, target.threadID));
      if (pick === "2") return confirmOut(c, hh, target);
      if (pick === "3") return hh.reply(await groupAdminsText(c, target.threadID));
      return hh.fail();
    }
  );
}

async function showList(ctx, h) {
  const groups = (await botGroups(ctx)).slice(0, LIST_CAP);
  if (!groups.length) {
    // Still offer add: pending invites may exist.
    return h.prompt(
      "⚠️ The bot is in no groups.\n\nReply \"add\" for pending group invites.",
      async (body, c, hh) => {
        if (body.trim().toLowerCase() === "add")
          return joinCmd._test.showPendingInvites(c, hh);
        return hh.fail();
      }
    );
  }
  const lines = groups.map(
    (t, i) => `${i + 1}. ${groupName(t)} — ${memberCount(t)} members`
  );
  return h.prompt(
    `Groups (${groups.length}):\n${lines.join("\n")}\n\n` +
      "Reply a number to select a group.\n" +
      "Reply \"add\" for pending group invites.\n" +
      "Reply \"out <number>\" to leave a group.",
    async (body, c, hh) => {
      const text = body.trim().toLowerCase();
      if (text === "add") return joinCmd._test.showPendingInvites(c, hh);
      const out = text.match(/^out\s+(\d{1,2})$/);
      if (out) {
        const target = groups[parseInt(out[1], 10) - 1];
        if (!target) return hh.fail();
        return confirmOut(c, hh, target);
      }
      const target = groups[parseInt(text, 10) - 1];
      if (!target || !/^\d{1,2}$/.test(text)) return hh.fail();
      return groupSubmenu(c, hh, target);
    }
  );
}

const panel = createPanel({
  name: "listbox",
  title: "ZK Bot Groups",
  items: [
    {
      label: "Group list",
      run: showList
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
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "List groups the bot is in (bot admin only); reply a number, add or out <number>"
    },
    shortDescription: "Group list (bot admin only)",
    longDescription:
      "Numbered list of every group the bot is in, with member counts. Reply a number to select a group (box info / out / GC admins), \"add\" for pending group invites, or \"out <number>\" to leave a group. Bot admin only.",
    category: "info",
    guide: {
      en: "{pn} — group list; reply a number, \"add\", or \"out <number>\""
    }
  },

  onStart,
  onReply: panel.onReply,

  _test: { panel, botGroups, showList, groupSubmenu, confirmOut, leaveGroup, groupName, onStart }
};
