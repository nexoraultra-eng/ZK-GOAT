"use strict";

/**
 * Gcadmin — ZK Bot (by ZK Zihad)
 * Group admin management. Group admins + bot admin only.
 *
 *   _gcadmin                  bot admin: promote self to GC admin
 *                             (others: list this group's admins)
 *   _gcadmin list             list this group's admins
 *   _gcadmin add @tag|UID     make a member group admin
 *   _gcadmin remove @tag|UID  remove group admin
 *
 * The bot itself must be a group admin for add/remove;
 * failure is a ❌ reaction only, never fake success.
 */

const { callApi } = require("./assets/zkPanel.js");
const { groupAdminsText } = require("./assets/zkGroupInfo.js");

async function fail(ctx) {
  try {
    if (ctx.message && typeof ctx.message.reaction === "function")
      await ctx.message.reaction("❌", ctx.event.messageID);
  } catch (_) { /* reaction is best-effort */ }
}

function targetUid(ctx) {
  const mentions = ctx.event.mentions || {};
  const mentioned = Object.keys(mentions)[0];
  if (mentioned) return String(mentioned);
  const arg = (ctx.args || [])[1];
  if (arg && /^\d{5,}$/.test(arg)) return arg;
  if (ctx.event.messageReply && ctx.event.messageReply.senderID)
    return String(ctx.event.messageReply.senderID);
  return null;
}

async function run(ctx) {
  const { event, message, threadsData } = ctx;
  if (!event.isGroup) return message.reply("⚠️ Use this in a group.");

  const data = await threadsData.get(event.threadID);
  const adminIDs = (Array.isArray(data.adminIDs) ? data.adminIDs : []).map(String);
  const senderID = String(event.senderID);
  const isBotAdmin = Number(ctx.role) >= 2;
  if (!isBotAdmin && !adminIDs.includes(senderID)) return; // silent gate

  const action = String((ctx.args || [])[0] || "").toLowerCase();

  if (action === "list")
    return message.reply(await groupAdminsText(ctx, event.threadID));

  if (!action) {
    // Bare _gcadmin by the BOT ADMIN: self-promote to GC
    // admin (user order 2026-12-22 09:30 +06). Strictly
    // role>=2; members/thread admins keep the list view.
    if (!isBotAdmin)
      return message.reply(await groupAdminsText(ctx, event.threadID));
    if (adminIDs.includes(senderID))
      return message.reply("✅ Already a group admin.");
    const botID = String(ctx.api.getCurrentUserID());
    if (!adminIDs.includes(botID)) return fail(ctx);
    try {
      await callApi(ctx.api.changeAdminStatus, ctx.api, [event.threadID, senderID, true]);
    } catch (_) {
      return fail(ctx);
    }
    return message.reply("✅ You are now a group admin.");
  }

  if (action !== "add" && action !== "remove") return fail(ctx);

  const uid = targetUid(ctx);
  if (!uid) return fail(ctx);

  const botID = String(ctx.api.getCurrentUserID());
  if (!adminIDs.includes(botID))
    return message.reply("⚠️ Make the bot a group admin first.");

  if (action === "add" && adminIDs.includes(uid))
    return message.reply("⚠️ Already a group admin.");
  if (action === "remove" && !adminIDs.includes(uid))
    return message.reply("⚠️ Not a group admin.");

  try {
    await callApi(ctx.api.changeAdminStatus, ctx.api, [event.threadID, uid, action === "add"]);
  } catch (_) {
    return fail(ctx);
  }
  return message.reply(action === "add"
    ? `✅ Group admin added: ${uid}`
    : `✅ Group admin removed: ${uid}`);
}

module.exports = {
  config: {
    name: "gcadmin",
    aliases: ["groupadmin"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 1,
    description: {
      en: "Group admins: list, add or remove (group admins + bot admin)"
    },
    shortDescription: "Group admin list/add/remove",
    longDescription:
      "List this group's admins, or add/remove a group admin by mention or UID. Group admins and the bot admin can use it; the bot must be a group admin for add/remove.",
    category: "box chat",
    guide: {
      en: "{pn} — bot admin: become GC admin\n{pn} list — admin list\n{pn} add @tag — make group admin\n{pn} remove @tag — remove group admin"
    }
  },

  onStart: run,

  _test: { run, targetUid }
};
