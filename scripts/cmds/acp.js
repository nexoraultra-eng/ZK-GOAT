"use strict";

/**
 * ACP (Accept Friend Requests) — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2).
 *
 *   _acp               list who sent friend requests
 *                      (numbered name + UID)
 *   reply <number>     accept that request
 *   reply reject <n>   reject that request
 *   _acp reject <n>    same, direct
 *
 * Runs on FCA ZK getFriendRequests/handleFriendRequest
 * (legacy ajax wire). Failure is a ❌ reaction only —
 * never fake success.
 */

const { createPanel } = require("./assets/zkPanel.js");

const LIST_LIMIT = 15;

async function fetchRequests(ctx, h) {
  const list = await h.callApi(ctx.api.getFriendRequests, ctx.api, []);
  return (Array.isArray(list) ? list : [])
    .filter((u) => u && u.userID != null)
    .slice(0, LIST_LIMIT)
    .map((u) => ({
      userID: String(u.userID),
      name: u.name && String(u.name).trim() ? String(u.name).trim() : "Facebook user"
    }));
}

const panel = createPanel({
  name: "acp",
  title: "ZK Bot Friend Requests",
  items: [
    {
      label: "Friend requests",
      async run(ctx, h) {
        const requests = await fetchRequests(ctx, h);
        if (!requests.length)
          return h.reply("No friend requests. ✅");
        const lines = requests.map(
          (u, i) => `${i + 1}. ${u.name} (${u.userID})`
        );
        return h.prompt(
          `Friend requests (${requests.length}):\n${lines.join("\n")}\n\nReply with a number to accept, or "reject <number>".`,
          async (body, c, hh) => {
            const match = body.trim().toLowerCase()
              .match(/^(reject\s+)?(\d{1,2})$/);
            if (!match) return hh.fail();
            const target = requests[parseInt(match[2], 10) - 1];
            if (!target) return hh.fail();
            const accept = !match[1];
            await hh.callApi(
              c.api.handleFriendRequest, c.api, [target.userID, accept]
            );
            return hh.reply(accept
              ? `✅ Accepted: ${target.name} (${target.userID})`
              : `🚫 Rejected: ${target.name} (${target.userID})`);
          }
        );
      }
    }
  ]
});

// _acp opens the request list directly; replies flow
// through the panel engine.
async function onStart(ctx) {
  if (!(Number(ctx.role) >= 2)) return;
  const args = (ctx.args || []).map((a) => String(a).toLowerCase());
  const h = panel.helpers(ctx);
  if (args[0] === "reject" || args[0] === "accept") {
    const requests = await fetchRequests(ctx, h);
    // Strict number only: "_acp reject 1abc" rejects nobody.
    if (!/^\d{1,2}$/.test(String(args[1] || ""))) return h.fail();
    const target = requests[parseInt(args[1], 10) - 1];
    if (!target) return h.fail();
    const accept = args[0] === "accept";
    await h.callApi(ctx.api.handleFriendRequest, ctx.api, [target.userID, accept]);
    return h.reply(accept
      ? `✅ Accepted: ${target.name} (${target.userID})`
      : `🚫 Rejected: ${target.name} (${target.userID})`);
  }
  return panel.items[0].run(ctx, h);
}

module.exports = {
  config: {
    name: "acp",
    aliases: ["acceptfriend"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Accept friend requests (bot admin only): list who sent requests, reply a number to accept"
    },
    shortDescription: "Accept friend requests (bot admin only)",
    longDescription:
      "Lists incoming friend requests (numbered name + UID); reply with a number to accept that request, or reject <number> to reject it. Bot admin only.",
    category: "config",
    guide: {
      en: "{pn} — friend request list, reply with a number to accept\n{pn} reject <number> — reject a request"
    }
  },

  onStart,
  onReply: panel.onReply,

  _test: { panel, fetchRequests, onStart }
};
