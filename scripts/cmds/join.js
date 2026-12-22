"use strict";

/**
 * Join — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2).
 *
 *   _join          list every group the bot is added in;
 *                  groups the admin is already in are
 *                  marked ✅, the rest "(not joined)".
 *                  Reply a number → the bot adds the
 *                  admin to that group.
 *   _join pending  pending group invites (message-request
 *                  folder); reply a number to accept and
 *                  join that group. _listbox "add" reuses
 *                  this same flow.
 *
 * Adding uses FCA ZK addUserToGroup with the admin's UID;
 * failure (no permission etc.) is a ❌ reaction only,
 * never fake success.
 */

const { createPanel } = require("./assets/zkPanel.js");
const { botGroups, isMember, memberCount } = require("./assets/zkGroupInfo.js");

const LIST_CAP = 30;

function threadLabel(thread) {
  const name = thread && (thread.name || thread.threadName);
  if (name && String(name).trim()) return String(name).trim();
  const participants = thread && Array.isArray(thread.participants) ? thread.participants : [];
  const names = participants.map((p) => p && p.name).filter(Boolean);
  return names.length ? names.slice(0, 3).join(", ") : "Unnamed group";
}

async function pendingGroups(ctx, h) {
  const list = await h.callApi(ctx.api.getThreadList, ctx.api, [50, null, ["PENDING", "OTHER"]]);
  return (Array.isArray(list) ? list : [])
    .filter((t) => t && t.threadID != null && t.isGroup)
    .slice(0, 10);
}

// Shared invite list + accept flow (_join pending and
// _listbox "add").
async function showPendingInvites(ctx, h) {
  const groups = await pendingGroups(ctx, h);
  if (!groups.length)
    return h.reply("No pending group invites. Add the bot to a group and it will show here. ✅");
  const lines = groups.map((t, i) => `${i + 1}. ${threadLabel(t)}`);
  return h.prompt(
    `Pending group invites (${groups.length}):\n${lines.join("\n")}\n\nReply with a number to join that group.`,
    async (body, c, hh) => {
      // Strict number only: "1abc" must not join group 1.
      const text = body.trim();
      if (!/^\d{1,2}$/.test(text)) return hh.fail();
      const target = groups[parseInt(text, 10) - 1];
      if (!target) return hh.fail();
      await hh.callApi(c.api.handleMessageRequest, c.api, [target.threadID, true]);
      return hh.reply(`✅ Joined: ${threadLabel(target)}`);
    }
  );
}

// _join main list: bot's groups, admin membership marked.
async function showJoinList(ctx, h) {
  const adminID = String(ctx.event.senderID);
  const groups = (await botGroups(ctx)).slice(0, LIST_CAP);
  if (!groups.length)
    return h.reply("⚠️ The bot is in no groups. Use _join pending for invites.");
  const lines = groups.map((t, i) => {
    const mark = isMember(t, adminID) ? " ✅" : " (not joined)";
    return `${i + 1}. ${threadLabel(t)} — ${memberCount(t)} members${mark}`;
  });
  return h.prompt(
    `Groups (${groups.length}):\n${lines.join("\n")}\n\n` +
      "Reply a number to join that group.\n" +
      "Reply \"pending\" for pending group invites.",
    async (body, c, hh) => {
      const text = body.trim().toLowerCase();
      if (text === "pending") return showPendingInvites(c, hh);
      if (!/^\d{1,2}$/.test(text)) return hh.fail();
      const target = groups[parseInt(text, 10) - 1];
      if (!target) return hh.fail();
      if (isMember(target, adminID))
        return hh.reply(`✅ Already in: ${threadLabel(target)}`);
      // Throws on failure → handler answers ❌ only.
      await hh.callApi(c.api.addUserToGroup, c.api, [adminID, target.threadID]);
      return hh.reply(`✅ Added you to: ${threadLabel(target)}`);
    }
  );
}

const panel = createPanel({
  name: "join",
  title: "ZK Bot Join",
  items: [
    {
      label: "Join a group",
      run: showJoinList
    }
  ]
});

// _join opens the group list directly; "_join pending"
// opens pending invites. Replies flow through the panel.
async function onStart(ctx) {
  if (!(Number(ctx.role) >= 2)) return;
  const h = panel.helpers(ctx);
  if (String((ctx.args || [])[0] || "").toLowerCase() === "pending")
    return showPendingInvites(ctx, h);
  return showJoinList(ctx, h);
}

module.exports = {
  config: {
    name: "join",
    version: "1.2",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Join a bot group (bot admin only); reply a number, _join pending for invites"
    },
    shortDescription: "Join group (bot admin only)",
    longDescription:
      "Lists every group the bot is in; groups you are already in are marked ✅. Reply a number and the bot adds you to that group. _join pending lists pending group invites to accept. Bot admin only.",
    category: "info",
    guide: {
      en: "{pn} — bot groups, reply a number to join\n{pn} pending — pending group invites"
    }
  },

  onStart,
  onReply: panel.onReply,

  _test: { panel, pendingGroups, showPendingInvites, showJoinList, onStart }
};
