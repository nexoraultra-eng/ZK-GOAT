"use strict";

// v2.9.51: GoatStore search/details branch-block restyle
// (ZK Zihad's screenshots: search results as branch
// blocks with ID/Type/Author/Version/Category/Upload,
// details simple and neat in the same style; no
// Likes/Views/Raw link clutter).
//
// Run: node --test tests/zk-goatstore-v2951.test.js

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

test("search: branch blocks with header, fields and install footer", () => {
  const out = formatSearch({
    query: "uptime",
    page: 1,
    pages: 1,
    pageSize: 10,
    total: 2,
    results: [
      entry(),
      entry({ name: "uptime", id: "5995", framework: "mirai", author: "rX", version: "1.6.0", uploadDate: "2026-11-21T10:00:00.000Z" })
    ]
  });
  const lines = out.split("\n");
  assert.equal(lines[0], "╭─「 GoatStore 」");
  assert.equal(lines[1], "├─► Search : uptime");
  assert.match(out, /╭─► 📦 1\. uptime3/);
  assert.match(out, /├─► 🆔 ID : 6117/);
  assert.match(out, /├─► 🏷️ Type : G-Bot/);
  assert.match(out, /├─► 👤 Author : xalman/);
  assert.match(out, /├─► 🔢 Version : 4\.1/);
  assert.match(out, /├─► 📂 Category : system/);
  assert.match(out, /⬆️ Upload : Fri Nov 27 2026/);
  assert.match(out, /╭─► 📦 2\. uptime/);
  assert.match(out, /├─► 🏷️ Type : Mirai/);
  assert.match(out, /⬆️ Upload : Sat Nov 21 2026/);
  assert.equal(lines[lines.length - 1], `╰─► Reply in <id> to install (admin)`);
  assert.match(out, /├─► Reply a number for details/);
  assert.doesNotMatch(out, /├─► Page/);
  assert.doesNotMatch(out, /next/);
  assert.doesNotMatch(out, /Likes|Raw link/);
});

test("search: paging footer hints next only when more pages", () => {
  const out = formatSearch({
    query: "filler",
    page: 1,
    pages: 3,
    pageSize: 10,
    total: 25,
    results: [entry({ name: "filler0", id: "1" })]
  });
  assert.match(out, /├─► Page 1\/3 • react or reply next for more/);
});

test("search: event type and missing upload date omit cleanly", () => {
  const out = formatSearch({
    query: "welcome",
    page: 2,
    pages: 2,
    pageSize: 10,
    total: 11,
    results: [entry({ name: "welcome", kind: "event", id: "77", uploadDate: "" })]
  });
  assert.match(out, /╭─► 📦 11\. welcome/);
  assert.match(out, /├─► 🏷️ Type : Event/);
  assert.doesNotMatch(out, /Upload :/);
});

test("details: short branch block with raw link, no stats", () => {
  const out = formatDetails(entry({
    name: "syntaxcheck",
    id: "5604",
    author: "Zihad",
    version: "1.0",
    category: "tools",
    aliases: ["syntax", "jscheck"],
    desc: "Checks JS syntax\nquickly",
    likes: 3,
    views: 9,
    installs: 2,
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
  assert.doesNotMatch(out, /Likes|Views|Installs|Framework/);
});

test("details: local entry without id/date stays clean", () => {
  const out = formatDetails(entry({ name: "music", id: "", uploadDate: "", desc: "" }));
  assert.doesNotMatch(out, /ID :|Upload :|About :|Aliases :/);
  assert.match(out, /╭─► 📦 music/);
  assert.match(out, /╰─► Reply "in" to install \(admin\)/);
});
