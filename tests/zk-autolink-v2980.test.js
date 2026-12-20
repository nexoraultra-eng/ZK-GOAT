"use strict";

// v2.9.81. ZK Zihad's own autolink.js restored
// BYTE-IDENTICAL to his file (~/workspace/
// autolink-user.js) at his word: "Kono kisu change
// kora lagbe na" — no changes needed. The v2.9.80
// touches (SHOW_ERRORS=false, simple caption,
// media-gate routing, _test export) are undone.
// These tests assert his ORIGINAL behavior through
// config/onStart/onChat stubs only; his file is not
// modified for tests (no _test export exists).

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const axios = require("axios");
let axiosCalls = 0;
let axiosImpl = async () => { throw new Error("net down (test stub)"); };
axios.get = (url, opts) => { axiosCalls++; return axiosImpl(url, opts); };

const autolink = require("../scripts/cmds/autolink.js");

const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "scripts", "cmds", "autolink.js"), "utf8");

function failNet() {
  axiosCalls = 0;
  axiosImpl = async () => { throw new Error("net down (test stub)"); };
}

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

function cleanup() {
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
}

test("loads: ZK Zihad's autolink config verbatim, v2.9.81", () => {
  assert.equal(require("../package.json").version, "2.9.81");
  assert.equal(autolink.config.name, "autolink");
  assert.equal(autolink.config.author, "Zihad");
  assert.equal(autolink.config.version, "2.0");
  assert.equal(typeof autolink.onStart, "function");
  assert.equal(typeof autolink.onChat, "function");
  assert.equal(autolink._test, undefined, "no test export added to his file");
});

test("source is his original: SHOW_ERRORS=true, box caption, no gate/_test touches", () => {
  assert.match(SOURCE, /const SHOW_ERRORS = true;/);
  assert.match(SOURCE, /┌─ 📥 VIDEO DOWNLOAD ♨/);
  assert.match(SOURCE, /├ 🌐 \$\{platform\}/);
  assert.match(SOURCE, /└ ⚡ \$\{secs\.toFixed\(1\)\} সেকেন্ডে/);
  assert.doesNotMatch(SOURCE, /zkMediaGate|runMediaJob/);
  assert.doesNotMatch(SOURCE, /_test/);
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

test("failure: SHOW_ERRORS=true sends his error reply + ❌ react", async () => {
  failNet();
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 1, "his original error text is sent");
  assert.match(String(ctx.replies[0]), /❌ ডাউনলোড করা গেল না/);
  assert.match(String(ctx.replies[0]), /https:\/\/www\.tiktok\.com\/@user\/video\/123456/);
  assert.match(String(ctx.replies[0]), /⚙️ কারণ:/);
  assert.ok(axiosCalls > 0, "download was attempted");
  cleanup();
});

test("extractLinks behavior: supported only, deduped, trailing punctuation stripped", async () => {
  failNet();
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent(
      "dekho https://www.tiktok.com/@user/video/123456. r abar https://www.tiktok.com/@user/video/123456 " +
      "https://www.instagram.com/reel/XYZ/ https://example.com/nope"
    ),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 2, "one error reply per unique supported link");
  const joined = ctx.replies.map(String).join("\n---\n");
  assert.match(joined, /https:\/\/www\.tiktok\.com\/@user\/video\/123456\n/);
  assert.doesNotMatch(joined, /123456\./);
  assert.match(joined, /https:\/\/www\.instagram\.com\/reel\/XYZ\//);
  assert.doesNotMatch(joined, /example\.com/);
  cleanup();
});

test("unsupported links only: onChat does nothing", async () => {
  failNet();
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://example.com/video https://foo.bar/x"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0);
});

test("success: original box caption with title/platform/size/secs + ✅", async () => {
  axiosCalls = 0;
  const buf = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(2048, 7)]);
  axiosImpl = async (url) => {
    if (/alldown|alldl/.test(url)) {
      return { data: { title: "Sasuke Edit #anime", play: "https://cdn.example.com/v.mp4" } };
    }
    if (/cdn\.example\.com/.test(url)) {
      return { data: Readable.from([buf]), headers: { "content-length": String(buf.length) } };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.instagram.com/reel/XYZ/"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.equal(ctx.replies.length, 1);
  const reply = ctx.replies[0];
  assert.ok(reply.attachment, "video attachment sent");
  const sentBytes = await new Promise((resolve, reject) => {
    let n = 0;
    reply.attachment.on("data", (c) => { n += c.length; });
    reply.attachment.on("end", () => resolve(n));
    reply.attachment.on("error", reject);
  });
  assert.equal(sentBytes, buf.length, "attachment streams the downloaded file");
  assert.match(reply.body, /┌─ 📥 VIDEO DOWNLOAD ♨/);
  assert.match(reply.body, /├ 🎬 Sasuke Edit/);
  assert.doesNotMatch(reply.body, /#anime/);
  assert.match(reply.body, /├ 🌐 Instagram/);
  assert.match(reply.body, /├ 📦 0\.00 MB/);
  assert.match(reply.body, /└ ⚡ \d+\.\d সেকেন্ডে/);
  cleanup();
});

test("disabled thread: onChat does nothing", async () => {
  failNet();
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

test("bot's own message is ignored", async () => {
  failNet();
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456", { senderID: "bot1" }),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0);
});
