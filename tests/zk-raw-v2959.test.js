"use strict";

// v2.9.59: ZK Zihad's own raw.js adopted VERBATIM.
// He corrected the v2.9.58 re-implementation at 16:44 +06:
// "Are Ami jeita raw file code dichi oita dibi code change
// korba nah oita Amar author file name dewa ache kintu bolci
// design simple thakbe" — use the code I gave, do not change
// it, my author name is on it, only the design stays simple.
// Allowed changes only: aliases ["rw", "rawlink"] and the
// simple three-line reply design. His Vercel placeholders,
// Bengali texts, and the Vercel → bpa.st → dpaste → paste.rs
// chain stay exactly as he wrote them.
//
// Run: node --test tests/zk-raw-v2959.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const RAW_PATH = path.join(FORK, "scripts/cmds/raw.js");
const source = fs.readFileSync(RAW_PATH, "utf8");
const rawCmd = require(RAW_PATH);

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply(body) {
      replies.push(body);
      return Promise.resolve({ messageID: "m1" });
    }
  };
}

test("config is his: name raw, version 4.0, author Zihad, role 2, category owner", () => {
  assert.equal(rawCmd.config.name, "raw");
  assert.equal(rawCmd.config.version, "4.0");
  assert.equal(rawCmd.config.author, "Zihad");
  assert.equal(rawCmd.config.countDown, 3);
  assert.equal(rawCmd.config.role, 2);
  assert.equal(rawCmd.config.category, "owner");
  assert.equal(rawCmd.config.description, "কমান্ড ফাইল, কোড বা টেক্সটের raw লিংক বানায়");
});

test("aliases are rw + rawlink (the one config change he asked for)", () => {
  assert.deepEqual(rawCmd.config.aliases, ["rw", "rawlink"]);
});

test("his chain functions are present verbatim", () => {
  for (const fn of ["viaVercel", "viaBpa", "viaDpaste", "viaPasteRs", "uploadRaw", "vercelReady"]) {
    assert.match(source, new RegExp(`function ${fn}\\b|async function ${fn}\\b`), `${fn} must exist`);
  }
  assert.match(source, /https:\/\/bpa\.st\/curl/);
  assert.match(source, /https:\/\/dpaste\.org\/api\/v2\//);
  assert.match(source, /https:\/\/paste\.rs\//);
  assert.match(source, /"x-api-key": API_KEY/);
  assert.match(source, /expiry: "1month"/);
  assert.match(source, /expiry_days: "365"/);
});

test("his Vercel placeholders stay as-is for him to fill", () => {
  assert.match(source, /const VERCEL_URL = "https:\/\/YOUR-APP\.vercel\.app";/);
  assert.match(source, /const API_KEY = "YOUR_API_KEY";/);
});

test("his Bengali guide and messages are untouched", () => {
  assert.match(source, /\{pn\} <কমান্ডের নাম> → বটের কমান্ড ফাইলের লিংক/);
  assert.match(source, /নামে কোনো ফাইল পাওয়া যায়নি।/);
  // v3.4.5 batch D: failure line kept, raw err.message stripped.
  assert.match(source, /❌ আপলোড ফেল হয়েছে। আবার চেষ্টা করো।/);
  assert.doesNotMatch(source, /আপলোড ফেল হয়েছে: " \+ err\.message/);
  assert.match(source, /• কোডে রিপ্লাই দিয়ে raw/);
});

test("reply design is the simple three-line box", () => {
  assert.match(source, /`╭─「 Raw 」\\n`/);
  assert.match(source, /`│ 📄 File: \$\{title\}\\n`/);
  assert.match(source, /`╰─ \$\{link\}`/);
  // His old design glyphs are gone.
  assert.doesNotMatch(source, /╭─▸ File/);
  assert.doesNotMatch(source, /╰──────────────◇/);
});

test("our zkRawStore logic no longer drives raw.js", () => {
  assert.doesNotMatch(source, /zkRawStore/);
  assert.doesNotMatch(source, /getContentRawLink/);
  assert.doesNotMatch(source, /_test/);
});

test("onStart with no input replies his Bengali usage", async () => {
  const m = fakeMessage();
  await rawCmd.onStart({ args: [], message: m, event: {} });
  assert.match(m.replies[0], /^ব্যবহার:/);
  assert.match(m.replies[0], /• raw <কোড লিখে>/);
});

test("onStart with an unknown single word replies his not-found text", async () => {
  const m = fakeMessage();
  await rawCmd.onStart({ args: ["nope"], message: m, event: {} });
  assert.equal(m.replies[0], "❌ nope.js নামে কোনো ফাইল পাওয়া যায়নি।");
});

test("store.js no longer imports formatRawBox from raw.js", () => {
  const storeSource = fs.readFileSync(path.join(FORK, "scripts/cmds/store.js"), "utf8");
  assert.doesNotMatch(storeSource, /require\("\.\/raw\.js"\)/);
  assert.match(storeSource, /function formatRawBox\(result\)/);
});
