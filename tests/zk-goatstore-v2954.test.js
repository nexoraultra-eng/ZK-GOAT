"use strict";

// v2.9.54: GoatStore design v3 — branch blocks.
// ZK Zihad (15:56 +06): the v2.9.52 ◆ design "valo
// lage nah"; he sent a reference picture of the branch
// design he wants — per result: ╭─► 📦 name, ├─► field
// lines (ID/Type/Author/Version/Category), ╰─◇ close,
// ☆ Upload line, ╰─► reply-to-install footer. Simple,
// our wording. Details in the same block style.
//
// Run: node --test tests/zk-goatstore-v2954.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));
const { formatSearch, formatDetails } = goatCmd._test;

function entry(over = {}) {
  return {
    name: "uptime3",
    displayName: "",
    id: "6117",
    kind: "command",
    framework: "goat",
    author: "xalman",
    version: "4.1",
    category: "system",
    aliases: [],
    desc: "",
    likes: 0,
    views: 0,
    installs: 0,
    uploadDate: "2026-11-27T10:00:00.000Z",
    url: "https://store.cloudrx.cyou/raw/6117",
    ...over
  };
}

test("search: exact branch render with blank-line separation and paging", () => {
  const out = formatSearch({
    query: "uptime",
    page: 1,
    pages: 2,
    pageSize: 10,
    total: 12,
    results: [
      entry(),
      entry({ name: "uptime", id: "5995", framework: "mirai", author: "rX", version: "1.6.0", uploadDate: "2026-11-21T10:00:00.000Z" })
    ]
  });
  assert.equal(out, [
    "╭─「 GoatStore 」",
    "├─► Search : uptime",
    "╭─► 📦 1. uptime3",
    "├─► 🆔 ID : 6117",
    "├─► 🏷️ Type : G-Bot",
    "├─► 👤 Author : xalman",
    "├─► 🔢 Version : 4.1",
    "├─► 📂 Category : system",
    "╰─◇",
    "⬆️ Upload : Fri Nov 27 2026",
    "",
    "╭─► 📦 2. uptime",
    "├─► 🆔 ID : 5995",
    "├─► 🏷️ Type : Mirai",
    "├─► 👤 Author : rX",
    "├─► 🔢 Version : 1.6.0",
    "├─► 📂 Category : system",
    "╰─◇",
    "⬆️ Upload : Sat Nov 21 2026",
    "├─► Reply a number for details",
    "├─► Page 1/2 • react or reply next for more",
    "╰─► Reply in <id> to install (admin)"
  ].join("\n"));
});

test("search: single page omits paging; missing date omits ☆ line", () => {
  const out = formatSearch({
    query: "welcome",
    page: 1,
    pages: 1,
    pageSize: 10,
    total: 1,
    results: [entry({ name: "welcome", kind: "event", id: "77", uploadDate: "" })]
  });
  assert.doesNotMatch(out, /├─► Page/);
  assert.doesNotMatch(out, /☆ Upload/);
  assert.match(out, /╭─► 📦 1\. welcome/);
  assert.match(out, /├─► 🏷️ Type : Event/);
  assert.match(out, /╰─◇/);
  assert.match(out, /╰─► Reply in <id> to install \(admin\)$/);
});

test("details: exact branch render with aliases and about", () => {
  const out = formatDetails(entry({
    name: "syntaxcheck",
    id: "5604",
    author: "Zihad",
    version: "1.0",
    category: "tools",
    aliases: ["syntax", "jscheck"],
    desc: "Checks JS syntax\nquickly",
    uploadDate: "2026-10-19T10:00:00.000Z"
  }));
  assert.equal(out, [
    "╭─「 GoatStore 」",
    "╭─► 📦 syntaxcheck",
    "├─► 🆔 ID : 5604",
    "├─► 🏷️ Type : G-Bot",
    "├─► 👤 Author : Zihad",
    "├─► 🔢 Version : 1.0",
    "├─► 📂 Category : tools",
    "├─► 🔀 Aliases : syntax, jscheck",
    "├─► 📝 About : Checks JS syntax quickly",
    "├─► 🔗 Raw : https://zk-goatstore-api.onrender.com/raw/5604",
    "╰─◇",
    "⬆️ Upload : Mon Oct 19 2026",
    `╰─► Reply "in" to install (admin)`
  ].join("\n"));
});

test("search + details: no ◆ glyphs remain", () => {
  const search = formatSearch({
    query: "uptime",
    page: 1,
    pages: 1,
    pageSize: 10,
    total: 1,
    results: [entry()]
  });
  const details = formatDetails(entry());
  for (const out of [search, details]) {
    assert.doesNotMatch(out, /◆/);
    assert.match(out, /^╭─「 GoatStore 」/);
    assert.match(out, /╰─◇/);
  }
});

test("reply flows unchanged: number → branch details, member in → admin only", async () => {
  const replies = [];
  const ctx = {
    event: { threadID: "t1", senderID: "u1", body: "1" },
    message: {
      reply: async (text) => {
        replies.push(text);
        return { messageID: "m1" };
      }
    },
    role: 0,
    Reply: {
      author: "u1",
      at: Date.now(),
      page: 1,
      totalPages: 1,
      offset: 0,
      results: [entry()]
    }
  };
  await goatCmd._test.onReplyRun(ctx, {});
  assert.match(replies[0], /╭─► 📦 uptime3/);
  assert.match(replies[0], /╰─► Reply "in" to install \(admin\)/);

  const member = {
    ...ctx,
    event: { threadID: "t1", senderID: "u1", body: "in 6117" }
  };
  replies.length = 0;
  await goatCmd._test.onReplyRun(member, {});
  assert.match(replies[0], /Bot admin only/);
});
