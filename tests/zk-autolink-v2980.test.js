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
//
// v2.9.82 spec change (his go: "thik Koro r speed
// taratari dey"): share-attachment messages carry
// no URL in the body, so onChat returned silently
// (live 2026-12-20 17:13 +06, zero [autolink]
// output). Fixes, his design/texts/SHOW_ERRORS
// untouched: attachment URL extraction
// (facebookUrl/url), "[autolink] link found <host>"
// + "[autolink] skip <reason>" entry logs, and the
// site step races apiDownload in parallel (his two
// APIs already raced inside apiDownload) with
// yt-dlp kept as the last fallback.
//
// v2.9.84 spec change (ZK Zihad, 2026-12-20 18:21
// +06): "jei gula http gula link thake oita download
// Hobe" — pictures/videos sent WITHOUT a link were
// downloading, because v2.9.82 read attachment
// url/facebookUrl from direct media attachments too.
// Fix: attachment links count only for share-type
// attachments, link matching is by parsed hostname
// allowlist (never substring over the whole URL, so
// fbcdn/CDN links and facebook.com.evil.com never
// match), and media-only messages log
// "[autolink] skip media-attachment".
//
// v3.1.2 spec change (ZK Zihad, 2026-12-21 19:05
// +06): "ektu link paile dorbe kno" — only VIDEO
// links trigger (hostname + video path pattern);
// non-video links are ignored completely (no react,
// no message), and download failure sends NO error
// text anymore — ❌ reaction only (his SHOW_ERRORS
// exception is overridden by his new instruction).
// Success path (his caption/texts) unchanged.

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";
process.env.ZK_AUTOLINK_CACHE_DIR = require("node:path").join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v2980");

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

const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v2980");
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

test("loads: ZK Zihad's autolink config, v3.1.2 video-only trigger", () => {
  assert.equal(require("../package.json").version, "3.2.8"); // v3.1.2 spec change: version bump (autolink video-only)
  assert.equal(autolink.config.name, "autolink");
  assert.equal(autolink.config.author, "Zihad");
  assert.equal(autolink.config.version, "2.2");
  assert.equal(typeof autolink.onStart, "function");
  assert.equal(typeof autolink.onChat, "function");
  assert.equal(autolink._test, undefined, "no test export added to his file");
});

test("source: v3.1.2 video-only trigger, ❌-only failure, his box caption kept", () => {
  // v3.1.2: no error text path at all.
  assert.doesNotMatch(SOURCE, /SHOW_ERRORS/);
  assert.doesNotMatch(SOURCE, /ডাউনলোড করা গেল না/);
  assert.doesNotMatch(SOURCE, /⚙️ কারণ:/);
  // His success caption/design unchanged.
  assert.match(SOURCE, /┌─ 📥 VIDEO DOWNLOAD ♨/);
  assert.match(SOURCE, /├ 🌐 \$\{platform\}/);
  assert.match(SOURCE, /└ ⚡ \$\{secs\.toFixed\(1\)\} সেকেন্ডে/);
  assert.doesNotMatch(SOURCE, /zkMediaGate|runMediaJob/);
  assert.doesNotMatch(SOURCE, /_test/);
  // v2.9.82 spec change: firing + speed fixes only.
  assert.match(SOURCE, /function extractAttachmentLinks/);
  assert.match(SOURCE, /\[autolink\] link found/);
  assert.match(SOURCE, /\[autolink\] skip/);
  assert.match(SOURCE, /function raceSteps/);
  // v3.1.2 spec change: video-link-only triggering.
  assert.match(SOURCE, /function isVideoLink/);
  assert.doesNotMatch(SOURCE, /function isSiteLink/);
  assert.match(SOURCE, /function isShareAttachment/);
  assert.match(SOURCE, /\[autolink\] skip media-attachment/);
  assert.match(SOURCE, /\[autolink\] skip non-video-link/);
  assert.doesNotMatch(SOURCE, /SITES\.test\(/);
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

test("v3.1.2 failure: ❌ react only, zero messages sent", async () => {
  failNet();
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 0, "no error text on failure");
  assert.ok(axiosCalls > 0, "download was attempted");
  cleanup();
});

test("extractLinks behavior: video links only, deduped, trailing punctuation stripped", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent(
      "dekho https://www.tiktok.com/@user/video/123456. r abar https://www.tiktok.com/@user/video/123456 " +
      "https://www.instagram.com/reel/XYZ/ https://example.com/nope https://www.facebook.com/someuser"
    ),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 0, "failures send no text");
  const found = lines.filter((l) => l.startsWith("[autolink] link found"));
  assert.deepEqual(found, [
    "[autolink] link found www.tiktok.com",
    "[autolink] link found www.instagram.com"
  ], "deduped video links only; example.com + FB profile ignored");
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

async function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (line) => { lines.push(String(line)); };
  try { await fn(); } finally { console.log = original; }
  return lines;
}

test("v2.9.82: share-attachment event fires onChat (attachment facebookUrl)", async () => {
  axiosCalls = 0;
  const buf = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(2048, 7)]);
  axiosImpl = async (url) => {
    if (/alldown|alldl/.test(url)) {
      return { data: { title: "তামিল লুক চাচ্ছেন? | LuXury Mart BD", play: "https://cdn.example.com/v.mp4" } };
    }
    if (/cdn\.example\.com/.test(url)) {
      return { data: Readable.from([buf]), headers: { "content-length": String(buf.length) } };
    }
    if (/facebook\.com/.test(url)) {
      return { data: "<html><head><title>fb</title></head><body>no video here</body></html>" };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("", {
      attachments: [{
        type: "share",
        facebookUrl: "https://www.facebook.com/reel/1677453014071521",
        url: "https://www.facebook.com/share/r/1JXmm4qKTV/"
      }]
    }),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.deepEqual(ctx.reactions, ["⏳", "✅"], "share attachment now downloads");
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0].body, /├ 🎬 তামিল লুক চাচ্ছেন\?/);
  assert.match(ctx.replies[0].body, /├ 🌐 Facebook/);
  assert.ok(lines.some((l) => l === "[autolink] link found www.facebook.com"), lines.join("\n"));
  await new Promise((resolve, reject) => {
    ctx.replies[0].attachment.on("data", () => {});
    ctx.replies[0].attachment.on("end", resolve);
    ctx.replies[0].attachment.on("error", reject);
  });
  cleanup();
});

test("v2.9.82: entry logs — skip reasons are visible", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://example.com/video"),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.ok(lines.some((l) => l === "[autolink] skip non-video-link"), lines.join("\n"));
  assert.equal(ctx.replies.length, 0);

  const offCtx = makeCtx({ enabled: false });
  const offLines = await captureLogs(() => autolink.onChat({
    api: offCtx.api,
    event: chatEvent("https://www.tiktok.com/@user/video/123456"),
    message: offCtx.message,
    threadsData: offCtx.threadsData
  }));
  assert.ok(offLines.some((l) => l === "[autolink] link found www.tiktok.com"), offLines.join("\n"));
  assert.ok(offLines.some((l) => l === "[autolink] skip disabled"), offLines.join("\n"));
  assert.equal(offCtx.replies.length, 0);
  cleanup();
});

test("v2.9.82: parallel race — fast API wins over slow Facebook scrape", async () => {
  axiosCalls = 0;
  const calls = [];
  const buf = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(2048, 7)]);
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  axiosImpl = async (url) => {
    calls.push(url);
    if (/alldown|alldl/.test(url)) {
      await delay(30);
      return { data: { title: "Fast API Title", play: "https://cdn.example.com/fast.mp4" } };
    }
    if (/cdn\.example\.com/.test(url)) {
      return { data: Readable.from([buf]), headers: { "content-length": String(buf.length) } };
    }
    if (/facebook\.com/.test(url)) {
      await delay(400);
      return {
        data: '<html><head><meta property="og:title" content="Slow FB Title"></head>' +
          '<body>{"playable_url":"https://cdn.example.com/slow.mp4"}</body></html>'
      };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = makeCtx();
  const startedAt = Date.now();
  await autolink.onChat({
    api: ctx.api,
    event: chatEvent("https://www.facebook.com/reel/999888777"),
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.match(ctx.replies[0].body, /├ 🎬 Fast API Title/, "first valid success wins");
  assert.ok(calls.some((u) => /facebook\.com/.test(u)), "facebook scrape started in parallel");
  assert.ok(calls.some((u) => /alldown|alldl/.test(u)), "API started in parallel");
  assert.ok(elapsed < 350, `race settled in ${elapsed}ms, not behind the 400ms scrape`);
  await new Promise((resolve, reject) => {
    ctx.replies[0].attachment.on("data", () => {});
    ctx.replies[0].attachment.on("end", resolve);
    ctx.replies[0].attachment.on("error", reject);
  });
  // Let the losing scrape settle (its file is cleaned
  // by the race) before removing the cache dir.
  await delay(500);
  cleanup();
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

test("v2.9.84: photo attachment only — no download, skip media-attachment", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("", {
      attachments: [{
        type: "photo",
        url: "https://scontent.xx.fbcdn.net/v/t39.30808-6/photo.jpg"
      }]
    }),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.equal(ctx.reactions.length, 0, "no ⏳ react for a plain photo");
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0, "no download attempted");
  assert.ok(lines.some((l) => l === "[autolink] skip media-attachment"), lines.join("\n"));
});

test("v2.9.84: direct video attachment (fbcdn url) — no download", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("", {
      attachments: [{
        type: "video",
        url: "https://video-iad3-1.xx.fbcdn.net/o1/v/t2/f2/m412/abc.mp4"
      }]
    }),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0, "direct media attachment never downloads");
  assert.ok(lines.some((l) => l === "[autolink] skip media-attachment"), lines.join("\n"));
});

test("v2.9.84: share attachment with facebook reel URL still downloads", async () => {
  axiosCalls = 0;
  const buf = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(2048, 7)]);
  axiosImpl = async (url) => {
    if (/alldown|alldl/.test(url)) {
      return { data: { title: "Reel Title", play: "https://cdn.example.com/reel.mp4" } };
    }
    if (/cdn\.example\.com/.test(url)) {
      return { data: Readable.from([buf]), headers: { "content-length": String(buf.length) } };
    }
    if (/facebook\.com/.test(url)) {
      return { data: "<html><head><title>fb</title></head><body>no video here</body></html>" };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("", {
      attachments: [{
        type: "share",
        facebookUrl: "https://www.facebook.com/reel/1677453014071521",
        url: "https://www.facebook.com/reel/1677453014071521"
      }]
    }),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.deepEqual(ctx.reactions, ["⏳", "✅"], "share attachment still triggers");
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0].body, /├ 🎬 Reel Title/);
  assert.ok(lines.some((l) => l === "[autolink] link found www.facebook.com"), lines.join("\n"));
  await new Promise((resolve, reject) => {
    ctx.replies[0].attachment.on("data", () => {});
    ctx.replies[0].attachment.on("end", resolve);
    ctx.replies[0].attachment.on("error", reject);
  });
  cleanup();
});

test("v2.9.84: share attachment with lookalike host — no download", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("", {
      attachments: [{
        type: "share",
        facebookUrl: "https://facebook.com.evil.com/reel/123",
        url: "https://evil.com/?next=facebook.com/reel/123"
      }]
    }),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0, "hostname match only — substring lookalikes rejected");
  assert.ok(lines.some((l) => l === "[autolink] skip non-video-link"), lines.join("\n"));
});

test("v2.9.84: body text tiktok link downloads", async () => {
  axiosCalls = 0;
  const buf = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(2048, 7)]);
  axiosImpl = async (url) => {
    if (/tikwm\.com/.test(url)) {
      return { data: { data: { title: "TikTok Dance", play: "https://cdn.example.com/tt.mp4" } } };
    }
    if (/alldown|alldl/.test(url)) {
      return { data: { title: "TikTok Dance", play: "https://cdn.example.com/tt.mp4" } };
    }
    if (/cdn\.example\.com/.test(url)) {
      return { data: Readable.from([buf]), headers: { "content-length": String(buf.length) } };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent("dekho https://www.tiktok.com/@user/video/123456"),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0].body, /├ 🌐 TikTok/);
  assert.ok(lines.some((l) => l === "[autolink] link found www.tiktok.com"), lines.join("\n"));
  await new Promise((resolve, reject) => {
    ctx.replies[0].attachment.on("data", () => {});
    ctx.replies[0].attachment.on("end", resolve);
    ctx.replies[0].attachment.on("error", reject);
  });
  cleanup();
});

test("v2.9.84: body text with CDN url only — no download", async () => {
  failNet();
  const ctx = makeCtx();
  const lines = await captureLogs(() => autolink.onChat({
    api: ctx.api,
    event: chatEvent(
      "https://video-iad3-1.xx.fbcdn.net/o1/v/t2/abc.mp4 https://scontent.cdninstagram.com/v/x.mp4"
    ),
    message: ctx.message,
    threadsData: ctx.threadsData
  }));
  assert.equal(ctx.reactions.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0, "CDN hosts are not site hosts");
  assert.ok(lines.some((l) => l === "[autolink] skip non-video-link"), lines.join("\n"));
});
