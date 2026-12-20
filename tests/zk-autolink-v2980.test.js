"use strict";

// v2.9.80. ZK Zihad's own autolink.js (author file,
// code verbatim) added as scripts/cmds/autolink.js:
// onChat auto-downloads YT/FB/TikTok/IG/X/etc links
// via tikwm / FB page scrape / 2 downloader APIs /
// yt-dlp / ytdl-core, ffmpeg-compresses >24MB.
// Minimal touches only: SHOW_ERRORS=false (failures
// react ❌ only, no error text), simple caption
// (title + size line), downloads routed through the
// media gate per-user slot (busy = silent skip, ⏳
// stays), _test export for these tests.

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const axios = require("axios");
let axiosCalls = 0;
axios.get = async () => { axiosCalls++; throw new Error("net down (test stub)"); };

const autolink = require("../scripts/cmds/autolink.js");
const { runMediaJob, resetMediaGate } = require("../scripts/cmds/assets/zkMediaGate.js");

const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink");

function makeCtx({ enabled } = {}) {
  const store = new Map();
  if (enabled !== undefined) store.set("data.autolink", enabled);
  const reactions = [];
  const replies = [];
  return {
    store,
    reactions,
    replies,
    threadsData: {
      get: async (threadID, key) => store.get(key),
      set: async (threadID, value, key) => { store.set(key, value); }
    },
    api: {
      getCurrentUserID: () => "bot1",
      setMessageReaction: (emoji, messageID, cb) => { reactions.push(emoji); if (cb) cb(); }
    },
    message: {
      reply: async (arg) => { replies.push(arg); return {}; }
    }
  };
}

function chatEvent(body, extra = {}) {
  return { body, threadID: "t1", senderID: "u1", messageID: "m1", ...extra };
}

test("loads: ZK Zihad's autolink config verbatim, v2.9.80", () => {
  assert.equal(require("../package.json").version, "2.9.80");
  assert.equal(autolink.config.name, "autolink");
  assert.equal(autolink.config.author, "Zihad");
  assert.equal(autolink.config.version, "2.0");
  assert.equal(typeof autolink.onStart, "function");
  assert.equal(typeof autolink.onChat, "function");
  assert.equal(autolink._test.SHOW_ERRORS, false);
});

test("extractLinks detects YT/TikTok/FB/IG links, filters others", () => {
  const { extractLinks } = autolink._test;
  const links = extractLinks(
    "dekho https://www.youtube.com/watch?v=abc123 r https://youtu.be/xyz789 " +
    "https://www.tiktok.com/@user/video/123456 https://vm.tiktok.com/ZSabc/ " +
    "https://www.facebook.com/reel/999 https://fb.watch/abcd/ " +
    "https://www.instagram.com/reel/XYZ/ https://example.com/nope " +
    "https://www.youtube.com/watch?v=abc123."
  );
  assert.deepEqual(links, [
    "https://www.youtube.com/watch?v=abc123",
    "https://youtu.be/xyz789",
    "https://www.tiktok.com/@user/video/123456",
    "https://vm.tiktok.com/ZSabc/",
    "https://www.facebook.com/reel/999",
    "https://fb.watch/abcd/",
    "https://www.instagram.com/reel/XYZ/"
  ]);
  assert.deepEqual(extractLinks("no links here"), []);
});

test("caption is simple: title + size only", () => {
  const { buildCaption } = autolink._test;
  const cap = buildCaption({ title: "Sasuke Edit", platform: "TikTok", sizeMB: 1.456, origMB: 0, secs: 3.2 });
  const lines = cap.split("\n");
  assert.ok(lines.length <= 2, cap);
  assert.match(cap, /Sasuke Edit/);
  assert.match(cap, /1\.46 MB/);
  assert.doesNotMatch(cap, /TikTok|সেকেন্ড|┌|├|└/);
  const noTitle = buildCaption({ title: "", platform: "YouTube", sizeMB: 2, origMB: 30.5, secs: 9 });
  assert.equal(noTitle.split("\n").length, 1);
  assert.match(noTitle, /2\.00 MB/);
});

test("on/off toggle via threadsData", async () => {
  const ctx = makeCtx();
  const event = chatEvent("autolink off");
  await autolink.onStart({ message: ctx.message, args: ["off"], event, threadsData: ctx.threadsData });
  assert.equal(ctx.store.get("data.autolink"), false);
  assert.match(String(ctx.replies.at(-1)), /বন্ধ/);

  await autolink.onStart({ message: ctx.message, args: [], event, threadsData: ctx.threadsData });
  assert.match(String(ctx.replies.at(-1)), /বন্ধ ❌/);

  await autolink.onStart({ message: ctx.message, args: ["on"], event, threadsData: ctx.threadsData });
  assert.equal(ctx.store.get("data.autolink"), true);
  assert.match(String(ctx.replies.at(-1)), /চালু/);
});

test("failure reacts ❌ only, no error text (SHOW_ERRORS=false)", async () => {
  resetMediaGate();
  axiosCalls = 0;
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 0, "no error text reply");
  assert.ok(axiosCalls > 0, "download was attempted");
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
});

test("gate busy: autolink skips silently, ⏳ stays, no download", async () => {
  resetMediaGate();
  const ctx = makeCtx();
  let release;
  const blocker = new Promise((r) => { release = r; });
  const occupying = runMediaJob(
    { threadID: "t1", senderID: "u1", command: "sing", query: "song", event: { messageID: "m0" }, api: ctx.api },
    () => blocker
  );
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  axiosCalls = 0;
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.equal(axiosCalls, 0, "no download attempted while gate busy");
  assert.equal(ctx.replies.length, 0, "no busy text");
  assert.deepEqual(ctx.reactions, ["⏳", "⏳"], "⏳ left in place, no ❌");

  release();
  await occupying;
  resetMediaGate();
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
});

test("disabled thread: onChat does nothing", async () => {
  resetMediaGate();
  axiosCalls = 0;
  const ctx = makeCtx({ enabled: false });
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.youtube.com/watch?v=abc123"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0);
});
