"use strict";

/**
 * zkGroupInfo.js — one group-info source (ZK Bot)
 * Author : ZK Zihad
 *
 * Shared by _settings [14], _boxinfo and _listbox so the
 * group card never drifts between commands.
 */

function memberCount(data) {
  return Array.isArray(data && data.members)
    ? data.members.filter((m) => m && m.inGroup).length
    : 0;
}

// v3.3.1 design (user screenshot 2026-12-22 09:24 +06):
// tree-box, simple, emojis. Every field is real thread
// data; missing data shows "—", never a fake number.
// Gender counts only members whose gender is known
// (unknown counted in neither). Total Message comes from
// the msgcount data for the thread (data.msgCountDaily),
// falling back to the recorded per-member counts.
function genderCounts(data) {
  const members = (Array.isArray(data && data.members) ? data.members : [])
    .filter((m) => m && m.inGroup);
  let male = 0;
  let female = 0;
  let known = 0;
  for (const m of members) {
    const g = String(m.gender || "").toUpperCase();
    if (g === "MALE") { male++; known++; }
    else if (g === "FEMALE") { female++; known++; }
  }
  return { male, female, known };
}

function totalMessages(data) {
  const daily = data && data.data && data.data.msgCountDaily;
  if (daily && typeof daily.total === "number" && Number.isFinite(daily.total))
    return daily.total;
  const members = Array.isArray(data && data.members) ? data.members : [];
  let sum = 0;
  let seen = false;
  for (const m of members) {
    if (m && typeof m.count === "number" && Number.isFinite(m.count)) {
      sum += m.count;
      seen = true;
    }
  }
  return seen ? sum : null;
}

function approvalText(data) {
  if (!data || typeof data.approvalMode !== "boolean") return "—";
  return data.approvalMode ? "🟢 Turned ON" : "🔴 Turned OFF";
}

function formatGroupInfo(data, threadID, opts = {}) {
  const adminIDs = (Array.isArray(data && data.adminIDs) ? data.adminIDs : []).map(String);
  const adminNames = Array.isArray(opts.adminNames) ? opts.adminNames : adminIDs;
  const { male, female, known } = genderCounts(data);
  const total = totalMessages(data);
  const lines = [
    "╭─× Group Info ×─╮",
    `♡ ${opts.botName || "ZK Bot💀"}`,
    `Name: ${(data && data.threadName) || "Unnamed group"}`,
    `Group id: ${threadID}`,
    `Approval: ${approvalText(data)}`,
    `Emoji: ${(data && data.emoji) || "—"}`,
    `👥 Members: ${memberCount(data)}`,
    `♂️ Male: ${known ? male : "—"}`,
    `♀️ Female: ${known ? female : "—"}`,
    `👑 admins (${adminIDs.length}):`
  ];
  for (const name of adminNames) lines.push(`• ${name}`);
  lines.push(`💬 Total Message: ${total == null ? "—" : `${total} msgs`}`);
  lines.push("╰─× ×─╯");
  return lines.join("\n");
}

function threadPrefix(threadID) {
  try {
    return global.utils.getPrefix(threadID)
      || (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix)
      || "_";
  } catch (_) {
    return "_";
  }
}

async function adminNamesFor(ctx, data) {
  const adminIDs = (Array.isArray(data && data.adminIDs) ? data.adminIDs : []).map(String);
  const names = [];
  for (const uid of adminIDs) {
    const member = ((data && data.members) || []).find((m) => String(m.userID) === uid);
    if (member && member.name) { names.push(member.name); continue; }
    let name = null;
    if (ctx.usersData && typeof ctx.usersData.getName === "function") {
      try { name = await ctx.usersData.getName(uid); } catch (_) { /* keep */ }
    }
    names.push(name || uid);
  }
  return names;
}

async function groupInfoText(ctx, threadID) {
  const data = await ctx.threadsData.get(threadID);
  const botName = global.GoatBot && global.GoatBot.config
    && global.GoatBot.config.nickNameBot;
  return formatGroupInfo(data, threadID, {
    botName: botName || "ZK Bot💀",
    adminNames: await adminNamesFor(ctx, data)
  });
}

// v3.3.1: one admins-list source for _gcadmin and the
// _listbox group submenu.
async function groupAdminsText(ctx, threadID) {
  const data = await ctx.threadsData.get(threadID);
  const adminIDs = (Array.isArray(data && data.adminIDs) ? data.adminIDs : []).map(String);
  if (!adminIDs.length) return "No group admins found.";
  const lines = [];
  for (let i = 0; i < adminIDs.length; i++) {
    let name = "Facebook user";
    const member = ((data && data.members) || []).find((m) => String(m.userID) === adminIDs[i]);
    if (member && member.name) name = member.name;
    else if (ctx.usersData && typeof ctx.usersData.getName === "function") {
      try { name = (await ctx.usersData.getName(adminIDs[i])) || name; } catch (_) { /* keep */ }
    }
    lines.push(`${i + 1}. ${name} (${adminIDs[i]})`);
  }
  return `Group admins (${adminIDs.length}):\n${lines.join("\n")}`;
}

// Groups the bot itself is a member of (one source for
// _listbox and _join).
async function botGroups(ctx) {
  const botID = String(ctx.api.getCurrentUserID());
  const all = await ctx.threadsData.getAll();
  return (all || []).filter(
    (t) => t && t.isGroup && Array.isArray(t.members)
      && t.members.some((m) => String(m.userID) === botID && m.inGroup)
  );
}

function isMember(thread, userID) {
  return Array.isArray(thread && thread.members)
    && thread.members.some((m) => String(m.userID) === String(userID) && m.inGroup);
}

module.exports = {
  formatGroupInfo, memberCount, groupInfoText, groupAdminsText,
  genderCounts, totalMessages, approvalText,
  botGroups, isMember, threadPrefix
};
