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

function formatGroupInfo(data, threadID, prefix, fallbackLang) {
  const lines = [
    `Group: ${(data && data.threadName) || "Unnamed group"}`,
    `ID: ${threadID}`,
    `Members: ${memberCount(data)}`,
    `Admins: ${Array.isArray(data && data.adminIDs) ? data.adminIDs.length : 0}`,
    `Prefix: ${prefix || "_"}`
  ];
  if (data && data.emoji) lines.push(`Emoji: ${data.emoji}`);
  lines.push(`Language: ${(data && data.data && data.data.lang) || fallbackLang || "en"}`);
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

async function groupInfoText(ctx, threadID) {
  const data = await ctx.threadsData.get(threadID);
  const lang = global.GoatBot && global.GoatBot.config && global.GoatBot.config.language;
  return formatGroupInfo(data, threadID, threadPrefix(threadID), lang);
}

module.exports = { formatGroupInfo, memberCount, groupInfoText, threadPrefix };
