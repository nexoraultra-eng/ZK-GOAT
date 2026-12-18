"use strict";

/**
 * ZK Bot v2.9.16 — daily message counter (_msgcount) tests.
 * Run: node --test tests/zk-msgcount-v2916.test.js
 *
 * Covers: config + alias collisions, onChat counting (bot
 * self-skip, DM skip, unsend-type skip), per-thread lock
 * serialization under concurrency, midnight date rollover,
 * own/tag/reply views, top/all/groups/topall outputs,
 * bot-admin gating, group-only gating, the midnight clear,
 * English-only texts, and the removal of the old _count
 * command (file gone, fast-list swapped).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const moment = require("moment-timezone");

const FORK = path.join(__dirname, "..");
const msgcount = require("../scripts/cmds/msgcount.js");
const zkAntiSuspend = require("../bot/login/zkAntiSuspend.js");

const BOT_ID = "999000111";
const ADMIN_ID = "61572117462630";
const FIXED_NOW = "2026-12-18 20:00:00";

// ---------- clock ----------

function setFixedClock() {
  msgcount._test.setNowProvider(() => moment.tz(FIXED_NOW, "Asia/Dhaka"));
}
function clearClock() {
  msgcount._test.setNowProvider(null);
}

// ---------- fakes ----------

function fakeThreadsData(seed = []) {
  const store = new Map();
  for (const t of seed) store.set(String(t.threadID), structuredClone(t));
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const getPath = (obj, p) => p.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
  const setPath = (obj, p, value) => {
    const keys = p.split(".");
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (o[keys[i]] == null || typeof o[keys[i]] !== "object") o[keys[i]] = {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = value;
  };
  return {
    store,
    get: async (threadID, p, defaultValue) => {
      await tick();
      const t = store.get(String(threadID));
      if (!t) return structuredClone(defaultValue === undefined ? null : defaultValue);
      if (!p) return structuredClone(t);
      const v = getPath(t, p);
      return structuredClone(v === undefined ? (defaultValue === undefined ? null : defaultValue) : v);
    },
    set: async (threadID, value, p) => {
      await tick();
      let t = store.get(String(threadID));
      if (!t) {
        t = { threadID: String(threadID), data: {} };
        store.set(String(threadID), t);
      }
      if (p) setPath(t, p, structuredClone(value));
      else Object.assign(t, structuredClone(value));
      return structuredClone(t);
    },
    getAll: async () => {
      await tick();
      return structuredClone([...store.values()]);
    }
  };
}

const NAMES = {
  "111": "Alice",
  "222": "Bob",
  "333": "Carol",
  "444": "Dave",
  [ADMIN_ID]: "ZK Zihad"
};
function fakeUsersData() {
  return {
    getName: async (uid) => NAMES[String(uid)] || null
  };
}

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (body) => {
      replies.push(body);
      return { messageID: `r${replies.length}` };
    }
  };
}

function fakeApi() {
  return { getCurrentUserID: () => BOT_ID };
}

function seedThread(threadID, threadName, users, date = "2026-12-18") {
  const total = Object.values(users).reduce((s, n) => s + n, 0);
  return { threadID, threadName, data: { msgCountDaily: { date, total, users } } };
}

function groupEvent(overrides = {}) {
  return {
    type: "message",
    threadID: "1001",
    senderID: "111",
    isGroup: true,
    body: "hello",
    mentions: {},
    ...overrides
  };
}

async function runStart({ threadsData, event, args = [], role = 0 }) {
  const message = fakeMessage();
  await msgcount.onStart({
    message,
    event,
    args,
    threadsData,
    usersData: fakeUsersData(),
    role
  });
  return message.replies.join("\n");
}

// ---------- config ----------

test("config: msgcount identity, aliases, author, role, category", () => {
  assert.equal(msgcount.config.name, "msgcount");
  assert.deepEqual(msgcount.config.aliases, ["mgc", "msgs", "today"]);
  assert.equal(msgcount.config.author, "ZK Zihad");
  assert.equal(msgcount.config.countDown, 5);
  assert.equal(msgcount.config.role, 0);
  assert.equal(msgcount.config.category, "group");
  assert.equal(typeof msgcount.onChat, "function");
  assert.equal(typeof msgcount.onStart, "function");
  assert.equal(typeof msgcount.onLoad, "function");
});

test("aliases: mgc/msgs/today collide with no other command file", () => {
  const cmdsDir = path.join(FORK, "scripts", "cmds");
  const owners = { mgc: [], msgs: [], today: [], msgcount: [] };
  for (const file of fs.readdirSync(cmdsDir)) {
    if (!file.endsWith(".js")) continue;
    const text = fs.readFileSync(path.join(cmdsDir, file), "utf8");
    for (const m of text.matchAll(/aliases\s*:\s*\[([^\]]*)\]/g)) {
      for (const a of m[1].matchAll(/["']([^"']+)["']/g)) {
        if (owners[a[1]]) owners[a[1]].push(file);
      }
    }
    for (const m of text.matchAll(/name\s*:\s*["'](mgc|msgs|today|msgcount)["']/g)) {
      owners[m[1]].push(file);
    }
  }
  assert.deepEqual(owners.mgc, ["msgcount.js"]);
  assert.deepEqual(owners.msgs, ["msgcount.js"]);
  assert.deepEqual(owners.today, ["msgcount.js"]);
  assert.deepEqual(owners.msgcount, ["msgcount.js"]);
});

test("count removal: count.js is gone, msgcount is fast, count is not", () => {
  assert.equal(fs.existsSync(path.join(FORK, "scripts", "cmds", "count.js")), false);
  assert.equal(fs.existsSync(path.join(FORK, "scripts", "cmds", "msgcount.js")), true);
  assert.equal(zkAntiSuspend.isFastCommand("msgcount"), true);
  assert.equal(zkAntiSuspend.isFastCommand("count"), false);
});

test("texts: msgcount.js carries no Banglish user strings", () => {
  const text = fs.readFileSync(path.join(FORK, "scripts", "cmds", "msgcount.js"), "utf8");
  assert.doesNotMatch(
    text,
    /\b(ajke|shudhu|ekhon|korte|parbe|hobe|porer|dekhte|kew|dayni|hoyni|milie|shob|raat|ashtese|pawa|khali|esheche|upojukto)\b/i
  );
});

// ---------- counting ----------

test("onChat: counts group messages per user and total", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", {})]);
    const api = fakeApi();
    await msgcount.onChat({ event: groupEvent({ senderID: "111" }), threadsData, api });
    await msgcount.onChat({ event: groupEvent({ senderID: "111" }), threadsData, api });
    await msgcount.onChat({ event: groupEvent({ senderID: "222" }), threadsData, api });

    const data = await msgcount._test.getToday(threadsData, "1001");
    assert.equal(data.date, "2026-12-18");
    assert.equal(data.users["111"], 2);
    assert.equal(data.users["222"], 1);
    assert.equal(data.total, 3);
  } finally {
    clearClock();
  }
});

test("onChat: skips bot messages, DMs, unsends, and missing sender", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", {})]);
    const api = fakeApi();
    await msgcount.onChat({ event: groupEvent({ senderID: BOT_ID }), threadsData, api });
    await msgcount.onChat({
      event: groupEvent({ threadID: "111", senderID: "111", isGroup: false }),
      threadsData,
      api
    });
    await msgcount.onChat({
      event: groupEvent({ type: "message_unsend", senderID: "111" }),
      threadsData,
      api
    });
    await msgcount.onChat({ event: groupEvent({ senderID: "" }), threadsData, api });
    await msgcount.onChat({
      event: groupEvent({ type: "message_reply", senderID: "333" }),
      threadsData,
      api
    });

    const data = await msgcount._test.getToday(threadsData, "1001");
    assert.equal(data.total, 1, "only the real reply message counts");
    assert.equal(data.users["333"], 1);
    assert.equal(data.users[BOT_ID], undefined);
  } finally {
    clearClock();
  }
});

test("onChat: per-thread lock serializes concurrent writes (no lost counts)", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", {})]);
    const api = fakeApi();
    const jobs = [];
    for (let i = 0; i < 30; i++) {
      jobs.push(
        msgcount.onChat({
          event: groupEvent({ senderID: i % 3 === 0 ? "111" : i % 3 === 1 ? "222" : "333" }),
          threadsData,
          api
        })
      );
    }
    await Promise.all(jobs);

    const data = await msgcount._test.getToday(threadsData, "1001");
    assert.equal(data.total, 30);
    assert.equal(data.users["111"], 10);
    assert.equal(data.users["222"], 10);
    assert.equal(data.users["333"], 10);
  } finally {
    clearClock();
  }
});

test("rollover: stale date becomes a fresh day on count and on view", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 50, "222": 40 }, "2026-12-17")
    ]);
    const api = fakeApi();
    await msgcount.onChat({ event: groupEvent({ senderID: "222" }), threadsData, api });

    const data = await msgcount._test.getToday(threadsData, "1001");
    assert.equal(data.date, "2026-12-18");
    assert.equal(data.total, 1);
    assert.equal(data.users["222"], 1);
    assert.equal(data.users["111"], undefined, "yesterday's counts are gone");

    const staleOnly = fakeThreadsData([
      seedThread("1002", "Group B", { "111": 9 }, "2026-12-17")
    ]);
    const text = await runStart({
      threadsData: staleOnly,
      event: groupEvent({ threadID: "1002" })
    });
    assert.match(text, /No messages counted today yet\./);
  } finally {
    clearClock();
  }
});

test("midnight clear: resets groups with data, leaves others untouched", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 5 }),
      seedThread("1002", "Group B", { "222": 3 }, "2026-12-17"),
      { threadID: "1003", threadName: "Group C", data: {} }
    ]);
    const cleared = await msgcount._test.clearAllDailyData(threadsData);
    assert.equal(cleared, 2);

    const a = await msgcount._test.getToday(threadsData, "1001");
    assert.deepEqual(a, { date: "2026-12-18", total: 0, users: {} });
    const rawC = threadsData.store.get("1003");
    assert.equal(rawC.data.msgCountDaily, undefined);
  } finally {
    clearClock();
  }
});

test("onLoad: arms the midnight timer exactly once", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([]);
    await msgcount.onLoad({ threadsData });
    const first = global.__msgcountTimer;
    assert.ok(first, "timer armed");
    await msgcount.onLoad({ threadsData });
    assert.ok(global.__msgcountTimer, "timer re-armed");
    assert.notEqual(global.__msgcountTimer, first, "old timer replaced");
    clearTimeout(global.__msgcountTimer);
    delete global.__msgcountTimer;
  } finally {
    clearClock();
  }
});

test("timeUntilReset: fixed 20:00 Dhaka clock reads 4h 0m", () => {
  setFixedClock();
  try {
    assert.equal(msgcount._test.today(), "2026-12-18");
    assert.equal(msgcount._test.timeUntilReset(), "4h 0m");
    assert.match(msgcount._test.metaLine(), /18 Dec 2026 \| 🔄 Reset in 4h 0m/);
  } finally {
    clearClock();
  }
});

// ---------- views ----------

test("view: own count shows name, today, rank, group total, reset", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 5, "222": 9, "333": 2 })
    ]);
    const text = await runStart({ threadsData, event: groupEvent({ senderID: "111" }) });
    assert.match(text, /^┌───── Today's Messages ⬤/);
    assert.match(text, /│ 📅 18 Dec 2026 \| 🔄 Reset in 4h 0m/);
    assert.match(text, /│ 👤 Alice/);
    assert.match(text, /│ 💬 Today: 5/);
    assert.match(text, /│ 🏅 Rank: #2 \/ 3/);
    assert.match(text, /│ 📊 Group total: 16/);
    assert.match(text, /└──────────⬤$/);
  } finally {
    clearClock();
  }
});

test("view: reply and mention target that user; zero-count rank is N/A", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 5, "222": 9 })
    ]);
    const viaReply = await runStart({
      threadsData,
      event: groupEvent({ senderID: "111", messageReply: { senderID: "222", messageID: "m1" } })
    });
    assert.match(viaReply, /│ 👤 Bob/);
    assert.match(viaReply, /│ 💬 Today: 9/);
    assert.match(viaReply, /│ 🏅 Rank: #1 \/ 2/);

    const viaMention = await runStart({
      threadsData,
      event: groupEvent({ senderID: "111", mentions: { "444": "@Dave" } })
    });
    assert.match(viaMention, /│ 👤 Dave/);
    assert.match(viaMention, /│ 💬 Today: 0/);
    assert.match(viaMention, /│ 🏅 Rank: N\/A/);
  } finally {
    clearClock();
  }
});

test("view: top shows medals then numbers, capped at 10", async () => {
  setFixedClock();
  try {
    const users = { "111": 30, "222": 25, "333": 20, "444": 15 };
    for (let i = 0; i < 9; i++) users[String(500 + i)] = 9 - i;
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", users)]);
    const text = await runStart({ threadsData, event: groupEvent(), args: ["top"] });
    assert.match(text, /^┌───── Top 10 Today ⬤/);
    assert.match(text, /│ 📨 Group total: 135/);
    assert.match(text, /│ 🥇 Alice: 30/);
    assert.match(text, /│ 🥈 Bob: 25/);
    assert.match(text, /│ 🥉 Carol: 20/);
    assert.match(text, /│ 4\. Dave: 15/);
    assert.match(text, /│ 10\. ID 505: 4/);
    assert.doesNotMatch(text, /11\./);
  } finally {
    clearClock();
  }
});

test("view: all lists every active member with totals", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 3, "222": 7, "333": 1 })
    ]);
    const text = await runStart({ threadsData, event: groupEvent(), args: ["all"] });
    assert.match(text, /^┌───── All Active Members ⬤/);
    assert.match(text, /│ 📨 Group total: 11 \| 👥 Active: 3/);
    assert.match(text, /│ 1\. Bob: 7/);
    assert.match(text, /│ 2\. Alice: 3/);
    assert.match(text, /│ 3\. Carol: 1/);
  } finally {
    clearClock();
  }
});

test("view: groups and topall are bot-admin only and aggregate correctly", async () => {
  setFixedClock();
  const prevGoatBot = global.GoatBot;
  global.GoatBot = { config: { adminBot: [ADMIN_ID], timeZone: "Asia/Dhaka" } };
  try {
    const threadsData = fakeThreadsData([
      seedThread("1001", "Group A", { "111": 5, "222": 9 }),
      seedThread("1002", "Group B", { "111": 10, "333": 4 }),
      seedThread("1003", "Group C", { "444": 99 }, "2026-12-17")
    ]);

    const denied = await runStart({ threadsData, event: groupEvent(), args: ["groups"], role: 0 });
    assert.match(denied, /Only bot admins can use this\./);

    const deniedThreadAdmin = await runStart({
      threadsData,
      event: groupEvent(),
      args: ["topall"],
      role: 1
    });
    assert.match(deniedThreadAdmin, /Only bot admins can use this\./);

    const groups = await runStart({
      threadsData,
      event: groupEvent({ senderID: ADMIN_ID }),
      args: ["groups"],
      role: 2
    });
    assert.match(groups, /^┌───── All Groups Today ⬤/);
    assert.match(groups, /│ 📨 Total: 28 \| 👥 Active groups: 2/);
    assert.match(groups, /│ 🥇 Group A: 14/);
    assert.match(groups, /│ 🥈 Group B: 14/);
    assert.doesNotMatch(groups, /Group C/, "stale group excluded");

    const topall = await runStart({
      threadsData,
      event: groupEvent({ senderID: ADMIN_ID }),
      args: ["topall"],
      role: 2
    });
    assert.match(topall, /^┌───── Top 10 Across Groups ⬤/);
    assert.match(topall, /│ 🥇 Alice: 15/);
    assert.match(topall, /│ 🥈 Bob: 9/);
    assert.match(topall, /│ 🥉 Carol: 4/);
  } finally {
    global.GoatBot = prevGoatBot;
    clearClock();
  }
});

test("view: groups works for a listed bot admin even without role 2", async () => {
  setFixedClock();
  const prevGoatBot = global.GoatBot;
  global.GoatBot = { config: { adminBot: [ADMIN_ID], timeZone: "Asia/Dhaka" } };
  try {
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", { "111": 2 })]);
    const text = await runStart({
      threadsData,
      event: groupEvent({ senderID: ADMIN_ID, threadID: ADMIN_ID, isGroup: false }),
      args: ["groups"],
      role: 0
    });
    assert.match(text, /All Groups Today/);
    assert.match(text, /│ 🥇 Group A: 2/);
  } finally {
    global.GoatBot = prevGoatBot;
    clearClock();
  }
});

test("view: non-group use is refused; empty group reads cleanly", async () => {
  setFixedClock();
  try {
    const threadsData = fakeThreadsData([seedThread("1001", "Group A", {})]);
    const dm = await runStart({
      threadsData,
      event: groupEvent({ threadID: "111", senderID: "111", isGroup: false })
    });
    assert.match(dm, /Group only\./);

    const empty = await runStart({ threadsData, event: groupEvent() });
    assert.match(empty, /No messages counted today yet\./);

    const emptyGroups = await runStart({
      threadsData,
      event: groupEvent(),
      args: ["groups"],
      role: 2
    });
    assert.match(emptyGroups, /No group has any counted messages today yet\./);
  } finally {
    clearClock();
  }
});
