"use strict";

// v2.9.52: GoatStore design v2 — ◆ marker blocks.
// ZK Zihad (15:47 +06 screenshot): the v2.9.51 branch
// design "mile nah" (doesn't match); make it like his
// reference store's information structure (header,
// per-result name + ID/Type/Author/Version/Category/
// Upload, reply-to-install footer) but a DIFFERENT,
// simple, original design — ◆ markers, not the
// reference glyphs. Details in the same ◆ style.
//
// Run: node --test tests/zk-goatstore-v2952.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));
const { formatSearch, formatDetails } = goatCmd._test;

function entry(over = {}) {
  return {
    name: "music",
    displayName: "",
    id: "5989",
    kind: "command",
    framework: "goat",
    author: "Neoaz 🦎",
    version: "2.0",
    category: "media",
    aliases: [],
    desc: "",
    likes: 0,
    views: 0,
    installs: 0,
    uploadDate: "2026-11-21T10:00:00.000Z",
    url: "https://store.cloudrx.cyou/raw/5989",
    ...over
  };
}

test("search: exact branch render with paging line", () => {
  const out = formatSearch({
    query: "music",
    page: 1,
    pages: 2,
    pageSize: 10,
    total: 12,
    results: [
      entry(),
      entry({ id: "5888", author: "raihan07", version: "8.0.0", uploadDate: "2026-11-06T10:00:00.000Z" })
    ]
  });
  assert.equal(out, [
    "╭─「 GoatStore 」",
    "├─► Search : music",
    "╭─► 📦 1. music",
    "├─► 🆔 ID : 5989",
    "├─► 🏷️ Type : G-Bot",
    "├─► 👤 Author : Neoaz 🦎",
    "├─► 🔢 Version : 2.0",
    "├─► 📂 Category : media",
    "╰─◇",
    "⬆️ Upload : Sat Nov 21 2026",
    "",
    "╭─► 📦 2. music",
    "├─► 🆔 ID : 5888",
    "├─► 🏷️ Type : G-Bot",
    "├─► 👤 Author : raihan07",
    "├─► 🔢 Version : 8.0.0",
    "├─► 📂 Category : media",
    "╰─◇",
    "⬆️ Upload : Fri Nov 06 2026",
    "├─► Reply a number for details",
    "├─► Page 1/2 • react or reply next for more",
    "╰─► Reply in <id> to install (admin)"
  ].join("\n"));
});

test("search: last page shows page without next; single page omits paging", () => {
  const last = formatSearch({
    query: "music",
    page: 2,
    pages: 2,
    pageSize: 10,
    total: 12,
    results: [entry({ id: "1474", author: "SIYAM" })]
  });
  assert.match(last, /╭─► 📦 11\. music/);
  assert.match(last, /├─► Page 2\/2$/m);
  assert.doesNotMatch(last, /reply next/);

  const single = formatSearch({
    query: "music",
    page: 1,
    pages: 1,
    pageSize: 10,
    total: 1,
    results: [entry()]
  });
  assert.doesNotMatch(single, /├─► Page/);
  assert.match(single, /╰─► Reply in <id> to install \(admin\)$/);
});

test("search: title context line and local-fallback note use branch glyphs", () => {
  const out = formatSearch(
    {
      query: "",
      page: 1,
      pages: 1,
      pageSize: 10,
      total: 1,
      source: "local-fallback",
      results: [entry({ name: "welcome", kind: "event", id: "77", uploadDate: "" })]
    },
    "Events"
  );
  const lines = out.split("\n");
  assert.equal(lines[0], "╭─「 GoatStore 」");
  assert.equal(lines[1], "├─► Events");
  assert.match(out, /╭─► 📦 1\. welcome/);
  assert.match(out, /├─► 🏷️ Type : Event/);
  assert.match(out, /├─► Cloud store unreachable — showing local store\./);
  assert.doesNotMatch(out, /Upload :/);
});

test("details: exact branch render", () => {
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

test("search + details: branch glyphs only, no ◆ or reference markers", () => {
  const search = formatSearch({
    query: "music",
    page: 1,
    pages: 1,
    pageSize: 10,
    total: 1,
    results: [entry()]
  });
  const details = formatDetails(entry());
  for (const out of [search, details]) {
    assert.doesNotMatch(out, /◆|⭓|⌾|📅/);
    assert.match(out, /^╭─「 GoatStore 」/);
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
  assert.match(replies[0], /╭─► 📦 music/);
  assert.match(replies[0], /╰─► Reply "in" to install \(admin\)/);

  const member = {
    ...ctx,
    event: { threadID: "t1", senderID: "u1", body: "in 5989" }
  };
  replies.length = 0;
  await goatCmd._test.onReplyRun(member, {});
  assert.match(replies[0], /Bot admin only/);
});
