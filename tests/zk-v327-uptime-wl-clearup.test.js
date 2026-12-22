"use strict";

/**
 * ZK Bot v3.2.7 — _uptime one Running line + _wl global
 * admin switch + clear-up (user orders 2026-12-22 07:59,
 * 08:02, 08:04 +06).
 * Run: node --test tests/zk-v327-uptime-wl-clearup.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const uptime = require("../scripts/cmds/uptime.js");
const wl = require("../scripts/cmds/wl.js");
const zkWhitelist = require("../bot/handler/zkWhitelist.js");

test("uptime card: ONE Running line with full breakdown, rest unchanged", () => {
  const text = uptime._test.buildUptimeReport({}, Date.now(), {
    uptimeSec: 8 * 60 + 58, commands: 97, users: 7, threads: 1
  });
  assert.match(text, /│ Running: 0d 0h 8m 58s/);
  assert.equal((text.match(/Running:/g) || []).length, 1, "no duplicate Running line");
  assert.doesNotMatch(text, /│ 0d 0h 8m 58s/, "bare duration line removed");
  assert.match(text, /Days: 0 \| Hours: 0/);
  assert.match(text, /Minutes: 8 \| Seconds: 58/);
  assert.match(text, /SYSTEM/);
  assert.match(text, /Commands: 97/);
  assert.match(text, /Users: 7/);
  assert.match(text, /Threads: 1/);
});

function fakeGlobalData(store) {
  return {
    get: async (key, p, def) => {
      let row = store.find((u) => u.key === key);
      if (!row) { row = { key, data: structuredClone(def) }; store.push(row); }
      return structuredClone(row.data);
    },
    set: async (key, value) => {
      const row = store.find((u) => u.key === key);
      row.data = structuredClone(value);
      return structuredClone(row);
    }
  };
}

test("_wl: one global switch — on blocks member+thread admin everywhere, bot admin works, off restores, persisted", async () => {
  const store = [];
  const globalData = fakeGlobalData(store);
  const replies = [];
  const message = { reply: async (b) => { replies.push(b); } };

  // Bot admin turns ON (in "group A").
  await wl._test.run({ event: { senderID: "botadmin", threadID: "A" }, args: ["on"], message, role: 2, globalData, prefix: "_" });
  assert.match(replies[0], /Whitelist ON/);

  // Persisted: a fresh read of the store (restart) sees ON.
  global.db = { allGlobalData: store };
  zkWhitelist._test.resetCache();
  assert.equal(zkWhitelist.isEnabled(), true);

  // Global: same gate in any other thread — role is all that matters.
  assert.equal(zkWhitelist.shouldBlock(0), true, "member blocked");
  assert.equal(zkWhitelist.shouldBlock(1), true, "thread admin blocked");
  assert.equal(zkWhitelist.shouldBlock(2), false, "bot admin works");

  // _wl itself is bot-admin only.
  assert.equal(wl.config.role, 2);

  // Bot admin turns OFF -> everyone again.
  await wl._test.run({ event: { senderID: "botadmin", threadID: "B" }, args: ["off"], message, role: 2, globalData, prefix: "_" });
  assert.match(replies[1], /Whitelist OFF/);
  assert.equal(zkWhitelist.shouldBlock(0), false);
  assert.equal(zkWhitelist.shouldBlock(1), false);
  assert.equal(store[0].data.enabled, false, "persisted OFF");
});

test("clear-up: provably dead files removed", () => {
  assert.equal(fs.existsSync(path.join(FORK, "database/zk-avatar-catalog.json")), false,
    "empty avatar catalog (avatar removed v3.1.0, zero references)");
  assert.equal(fs.existsSync(path.join(FORK, "assets/banner.png")), false,
    "unreferenced banner.png (README uses banner.svg)");
  assert.equal(fs.existsSync(path.join(FORK, "assets/banner.svg")), true, "README banner kept");
});

test("version pins: 3.2.8", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.2.8");
  assert.match(fs.readFileSync(path.join(FORK, "README.md"), "utf8"), /Bot-v3\.2\.8/);
});
