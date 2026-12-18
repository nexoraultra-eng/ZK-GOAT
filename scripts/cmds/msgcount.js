"use strict";

/**
 * msgcount — ZK Bot (by ZK Zihad)
 * Daily message counter for groups.
 *
 * Every group message is counted per user for the current
 * day (bot timezone, Asia/Dhaka). At midnight the counts
 * reset: a timer armed in onLoad clears every group, and
 * any stale date found later is treated as a fresh day.
 *
 *   _msgcount          your count today (+ rank, group total)
 *   _msgcount @tag     count of the tagged or replied user
 *   _msgcount top      top 10 active members today
 *   _msgcount all      all active members today
 *   _msgcount groups   all groups today (bot admin only)
 *   _msgcount topall   top users across groups (bot admin only)
 *
 * Data lives in threadsData at data.msgCountDaily:
 *   { date: "YYYY-MM-DD", total: n, users: { uid: count } }
 * Writes for one thread run through a per-thread lock queue
 * so concurrent messages never lose a count.
 */

const moment = require("moment-timezone");
const { simpleBox, errorBox } = require("./assets/zkBox.js");

const DATA_PATH = "data.msgCountDaily";
const MEDALS = ["🥇", "🥈", "🥉"];
const ALL_LIST_CAP = 100;

function getTimezone() {
  const tz =
    (typeof global !== "undefined" &&
      global.GoatBot &&
      global.GoatBot.config &&
      global.GoatBot.config.timeZone) ||
    "Asia/Dhaka";
  return moment.tz.zone(tz) ? tz : "Asia/Dhaka";
}

// Injectable clock for tests; null means real time.
let nowProvider = null;
function now() {
  return nowProvider ? nowProvider() : moment.tz(getTimezone());
}
function setNowProvider(fn) {
  nowProvider = typeof fn === "function" ? fn : null;
}

const today = () => now().format("YYYY-MM-DD");
const freshDay = () => ({ date: today(), total: 0, users: {} });

/* ---------- per-thread write lock (no lost counts) ---------- */
const locks = new Map();
function withLock(key, fn) {
  const lockKey = String(key);
  const prev = locks.get(lockKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(fn)
    .catch((err) => console.error("[msgcount]", err));
  locks.set(lockKey, next);
  next.finally(() => {
    if (locks.get(lockKey) === next) locks.delete(lockKey);
  });
  return next;
}

/* ---------- today's data (stale date = fresh day) ---------- */
function normalizeDay(saved) {
  if (!saved || saved.date !== today()) return freshDay();
  const users =
    saved.users && typeof saved.users === "object" && !Array.isArray(saved.users)
      ? saved.users
      : {};
  const total =
    typeof saved.total === "number" && Number.isFinite(saved.total)
      ? saved.total
      : Object.values(users).reduce((sum, n) => sum + (Number(n) || 0), 0);
  return { date: saved.date, total, users };
}

async function getToday(threadsData, threadID) {
  const saved = await threadsData.get(threadID, DATA_PATH, null);
  return normalizeDay(saved);
}

// Every group's data for today, in one read.
async function getAllGroupsToday(threadsData) {
  const all = await threadsData.getAll();
  const date = today();
  const result = [];
  for (const t of all || []) {
    const d = t && t.data ? t.data.msgCountDaily : null;
    if (d && d.date === date && d.total > 0) {
      result.push({
        threadID: t.threadID,
        name: t.threadName || String(t.threadID),
        ...normalizeDay(d)
      });
    }
  }
  return result;
}

function timeUntilReset() {
  const current = now();
  const ms = current.clone().add(1, "day").startOf("day").diff(current);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h}h ${m}m`;
}

function metaLine() {
  return `📅 ${now().format("DD MMM YYYY")} | 🔄 Reset in ${timeUntilReset()}`;
}

/* ---------- midnight reset ---------- */
async function clearAllDailyData(threadsData) {
  const all = await threadsData.getAll();
  let cleared = 0;
  for (const t of all || []) {
    if (!t || !t.data || !t.data.msgCountDaily) continue;
    await withLock(t.threadID, async () => {
      await threadsData.set(t.threadID, freshDay(), DATA_PATH);
    });
    cleared++;
  }
  console.log(`[msgcount] Midnight reset: cleared daily data for ${cleared} group(s).`);
  return cleared;
}

function scheduleMidnightReset(threadsData) {
  const current = now();
  const ms = current.clone().add(1, "day").startOf("day").diff(current) + 1000;
  const timer = setTimeout(async () => {
    try {
      await clearAllDailyData(threadsData);
    } catch (err) {
      console.error("[msgcount] reset error:", err);
    }
    scheduleMidnightReset(threadsData); // arm again for the next midnight
  }, ms);
  if (timer && typeof timer.unref === "function") timer.unref();
  global.__msgcountTimer = timer;
  return timer;
}

/* ---------- helpers ---------- */
function isGroupEvent(event) {
  if (!event) return false;
  if (event.isGroup === true) return true;
  if (event.isGroup === false) return false;
  // Fallback: in a direct chat the thread id equals the sender id.
  return (
    event.threadID != null &&
    event.senderID != null &&
    String(event.threadID) !== String(event.senderID)
  );
}

function isBotAdminUser(event, role) {
  if (Number(role) >= 2) return true;
  const adminBot =
    (typeof global !== "undefined" &&
      global.GoatBot &&
      global.GoatBot.config &&
      global.GoatBot.config.adminBot) ||
    [];
  const senderID = event ? event.senderID : null;
  if (senderID == null) return false;
  return (Array.isArray(adminBot) ? adminBot : []).some(
    (id) => String(id) === String(senderID)
  );
}

async function safeName(usersData, userID) {
  try {
    const name = usersData ? await usersData.getName(userID) : null;
    return name ? String(name) : `ID ${userID}`;
  } catch (_) {
    return `ID ${userID}`;
  }
}

function sortedUsers(data) {
  return Object.entries((data && data.users) || {})
    .map(([id, count]) => [String(id), Number(count) || 0])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function rankLabel(index) {
  return MEDALS[index] || `${index + 1}.`;
}

async function rankedLines(usersData, entries) {
  const lines = [];
  for (let i = 0; i < entries.length; i++) {
    const name = await safeName(usersData, entries[i][0]);
    lines.push(`${rankLabel(i)} ${name}: ${entries[i][1]}`);
  }
  return lines;
}

function resolveTargetID(event) {
  if (event && event.messageReply && event.messageReply.senderID != null)
    return event.messageReply.senderID;
  const mentions = (event && event.mentions) || {};
  const mentioned = Object.keys(mentions);
  if (mentioned.length > 0) return mentioned[0];
  return event ? event.senderID : null;
}

module.exports = {
  config: {
    name: "msgcount",
    aliases: ["mgc", "msgs", "today"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Today's message count per member (resets at midnight)"
    },
    shortDescription: "Daily message count (resets at midnight)",
    longDescription:
      "Counts group messages per member for the current day (bot timezone) and resets at midnight. Shows your count and rank, the top 10, or all active members. Bot admins can also view totals across all groups.",
    category: "group",
    guide: {
      en:
        "{pn}: your count today"
        + "\n{pn} @tag: count of the tagged or replied user"
        + "\n{pn} top: top 10 active members today"
        + "\n{pn} all: all active members today"
        + "\n{pn} groups: all groups today (bot admin)"
        + "\n{pn} topall: top users across groups (bot admin)"
    }
  },

  // Arm the midnight reset timer once at boot.
  onLoad: async function ({ threadsData }) {
    if (global.__msgcountTimer) clearTimeout(global.__msgcountTimer);
    scheduleMidnightReset(threadsData);
  },

  // Count every group message (the bot's own messages excluded).
  onChat: async function ({ event, threadsData, api }) {
    if (!event || !threadsData) return;
    const { threadID, senderID } = event;
    if (!threadID || !senderID) return;
    if (event.type && event.type !== "message" && event.type !== "message_reply") return;
    if (!isGroupEvent(event)) return;

    let botID = null;
    try {
      botID = api && typeof api.getCurrentUserID === "function" ? api.getCurrentUserID() : null;
    } catch (_) {}
    if (botID != null && String(senderID) === String(botID)) return;

    await withLock(threadID, async () => {
      const data = await getToday(threadsData, threadID);
      const key = String(senderID);
      data.users[key] = (Number(data.users[key]) || 0) + 1;
      data.total += 1;
      await threadsData.set(threadID, data, DATA_PATH);
    });
  },

  onStart: async function ({ message, event, args = [], threadsData, usersData, role }) {
    const { threadID, senderID } = event || {};
    const sub = String(args[0] || "").toLowerCase();
    const isBotAdmin = isBotAdminUser(event, role);

    try {
      /* ===== all groups (bot admin only) ===== */
      if (sub === "groups" || sub === "topall") {
        if (!isBotAdmin)
          return message.reply(errorBox("Message Count", "Only bot admins can use this."));

        const groups = await getAllGroupsToday(threadsData);
        if (groups.length === 0)
          return message.reply(
            simpleBox("All Groups Today", [metaLine(), "No group has any counted messages today yet."])
          );

        if (sub === "groups") {
          groups.sort((a, b) => b.total - a.total);
          const grand = groups.reduce((sum, g) => sum + g.total, 0);
          const lines = [metaLine(), `📨 Total: ${grand} | 👥 Active groups: ${groups.length}`];
          groups.slice(0, 15).forEach((g, i) => {
            lines.push(`${rankLabel(i)} ${g.name}: ${g.total}`);
          });
          return message.reply(simpleBox("All Groups Today", lines));
        }

        // topall: per-user sums across every group
        const sums = {};
        for (const g of groups) {
          for (const [uid, count] of Object.entries(g.users || {})) {
            sums[uid] = (sums[uid] || 0) + (Number(count) || 0);
          }
        }
        const top = Object.entries(sums)
          .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
          .slice(0, 10);
        const lines = [metaLine(), ...(await rankedLines(usersData, top))];
        return message.reply(simpleBox("Top 10 Across Groups", lines));
      }

      /* ===== group-only from here ===== */
      if (!isGroupEvent(event))
        return message.reply(errorBox("Message Count", "Group only."));

      const data = await getToday(threadsData, threadID);
      const sorted = sortedUsers(data);

      if (sorted.length === 0)
        return message.reply(
          simpleBox("Today's Messages", [metaLine(), "No messages counted today yet."])
        );

      // top 10
      if (sub === "top") {
        const lines = [
          metaLine(),
          `📨 Group total: ${data.total}`,
          ...(await rankedLines(usersData, sorted.slice(0, 10)))
        ];
        return message.reply(simpleBox("Top 10 Today", lines));
      }

      // all active members
      if (sub === "all") {
        const lines = [
          metaLine(),
          `📨 Group total: ${data.total} | 👥 Active: ${sorted.length}`
        ];
        const shown = sorted.slice(0, ALL_LIST_CAP);
        for (let i = 0; i < shown.length; i++) {
          const name = await safeName(usersData, shown[i][0]);
          lines.push(`${i + 1}. ${name}: ${shown[i][1]}`);
        }
        if (sorted.length > shown.length)
          lines.push(`…and ${sorted.length - shown.length} more. Use top for the top 10.`);
        return message.reply(simpleBox("All Active Members", lines));
      }

      // one user: self, tagged, or replied-to
      const targetID = resolveTargetID(event);
      const count = Number(data.users[String(targetID)]) || 0;
      const rankIndex = sorted.findIndex(([id]) => String(id) === String(targetID));
      const rank = rankIndex >= 0 ? rankIndex + 1 : 0;
      const name = await safeName(usersData, targetID);

      return message.reply(
        simpleBox("Today's Messages", [
          metaLine(),
          `👤 ${name}`,
          `💬 Today: ${count}`,
          `🏅 Rank: ${rank > 0 ? `#${rank} / ${sorted.length}` : "N/A"}`,
          `📊 Group total: ${data.total}`
        ])
      );
    } catch (err) {
      return message.reply(errorBox("Message Count", "Something went wrong. Please try again."));
    }
  },

  _test: {
    today,
    freshDay,
    normalizeDay,
    getToday,
    getAllGroupsToday,
    timeUntilReset,
    metaLine,
    withLock,
    clearAllDailyData,
    scheduleMidnightReset,
    setNowProvider,
    isGroupEvent,
    isBotAdminUser,
    sortedUsers,
    resolveTargetID,
    DATA_PATH
  }
};
