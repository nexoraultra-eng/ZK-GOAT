"use strict";

/**
 * Join — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2). Facebook gives a bot account no
 * way to join a group by invite link or thread ID by itself,
 * so _join does the real thing: it lists pending group
 * invites (message-request folder) and replying with a
 * number accepts that invite, joining the group.
 */

const { createPanel } = require("./assets/zkPanel.js");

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

const panel = createPanel({
  name: "join",
  title: "ZK Bot Join",
  items: [
    {
      label: "Pending group invites",
      async run(ctx, h) {
        const groups = await pendingGroups(ctx, h);
        if (!groups.length)
          return h.reply("No pending group invites. Add the bot to a group and it will show here. ✅");
        const lines = groups.map((t, i) => `${i + 1}. ${threadLabel(t)}`);
        return h.prompt(
          `Pending group invites (${groups.length}):\n${lines.join("\n")}\n\nReply with a number to join that group.`,
          async (body, c, hh) => {
            const target = groups[parseInt(body.trim(), 10) - 1];
            if (!target) return hh.fail();
            await hh.callApi(c.api.handleMessageRequest, c.api, [target.threadID, true]);
            return hh.reply(`✅ Joined: ${threadLabel(target)}`);
          }
        );
      }
    }
  ]
});

// _join opens the invite list directly; replies flow
// through the panel engine.
async function onStart(ctx) {
  if (!(Number(ctx.role) >= 2)) return;
  return panel.items[0].run(ctx, panel.helpers(ctx));
}

module.exports = {
  config: {
    name: "join",
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Join a group from pending invites (bot admin only); reply a number to accept"
    },
    shortDescription: "Join group from invites (bot admin only)",
    longDescription:
      "Lists pending group invites from the message-request folder; reply with a number to accept and join that group. Bot admin only.",
    category: "info",
    guide: {
      en: "{pn} — pending group invites, reply with a number to join"
    }
  },

  onStart,
  onReply: panel.onReply,

  _test: { panel, pendingGroups, onStart }
};
