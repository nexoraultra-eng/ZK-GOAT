"use strict";

// v3.4.5 (ZK Zihad, 2026-12-22 19:55 +06): "autolink
// video link dile download hocche nah". Root causes:
// modern FB share links (/share/1AbC..., no v/r) and
// story.php?story_fbid= links never matched the trigger;
// Messenger-wrapped l.facebook.com/l.php?u= links were
// checked as-is instead of unwrapped; apiDownload took
// the first API answer (Promise.any) and never tried the
// second API when the first API's media URL was dead;
// saveStream's Range probe failing (CDN 403/416) failed
// the whole download with no plain-GET retry. Caption
// and author unchanged; failure still ❌ only.

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";
process.env.ZK_AUTOLINK_CACHE_DIR = require("node:path").join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v345");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const AUDIO_BUF = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(4096, 7)]);

let ladderCalls = [];
const zkMediaPath = require.resolve("../scripts/cmds/assets/zkMedia.js");
require.cache[zkMediaPath] = {
  id: zkMediaPath, filename: zkMediaPath, loaded: true,
  exports: {
    downloadWithSources: async ({ dest }) => {
      ladderCalls.push(dest);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, AUDIO_BUF);
      return { title: "YT Vid", sendPath: dest, source: "piped" };
    }
  }
};

const axios = require("axios");
let axiosImpl = async () => { throw new Error("net down (test stub)"); };
axios.get = (url, opts) => axiosImpl(url, opts);

const autolink = require("../scripts/cmds/autolink.js");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "scripts", "cmds", "autolink.js"), "utf8");
const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v345");
const cleanup = () => fs.rmSync(CACHE_DIR, { recursive: true, force: true });

function makeCtx() {
  const reactions = [], replies = [];
  return {
    reactions, replies,
    threadsData: { get: async () => undefined, set: async () => {} },
    api: {
      getCurrentUserID: () => "bot1",
      setMessageReaction: (emoji, messageID, cb) => { reactions.push(emoji); if (cb) cb(); }
    },
    message: { reply: async (arg) => { replies.push(arg); return {}; } }
  };
}

async function runChat(body, messageID = "m" + Math.random()) {
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: { body, threadID: "t1", senderID: "u1", messageID },
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  return ctx;
}

async function drain(reply) {
  if (!reply || !reply.attachment) return 0;
  return new Promise((resolve, reject) => {
    let n = 0;
    reply.attachment.on("data", (c) => { n += c.length; });
    reply.attachment.on("end", () => resolve(n));
    reply.attachment.on("error", reject);
  });
}

// API + CDN success stub: downloader APIs return a media
// URL, CDN serves the file (Range probe gets plain 200).
function apiOk(title = "API Vid") {
  return async (url) => {
    if (/alldown|alldl/.test(url)) return { data: { title, play: "https://cdn.example.com/v.mp4" } };
    if (/cdn\.example\.com/.test(url)) return { data: Readable.from([AUDIO_BUF]), headers: { "content-length": String(AUDIO_BUF.length) }, status: 200 };
    if (/tikwm\.com/.test(url)) return { data: { data: { title: "TT Vid", hdplay: "https://cdn.example.com/v.mp4" } } };
    throw new Error("unexpected url " + url);
  };
}

test("v3.4.5: caption + author kept", () => {
  assert.equal(autolink.config.author, "Zihad");
  assert.match(SOURCE, /┌─ 📥 VIDEO DOWNLOAD ♨/);
});

test("v3.4.5: every platform video link triggers and downloads", async () => {
  cleanup();
  const cases = [
    "https://www.facebook.com/share/1AbCdEfGh/",
    "https://www.facebook.com/share/r/1AbCdEfGh/",
    "https://www.facebook.com/reel/1234567890",
    "https://fb.watch/abc123XYZ/",
    "https://www.facebook.com/story.php?story_fbid=123456&id=789",
    "https://www.instagram.com/reel/Cabc123XYZ/",
    "https://instagr.am/p/Cabc123XYZ/",
    "https://www.tiktok.com/@user/video/7106594312292453675",
    "https://vm.tiktok.com/ZMabc123/",
    "https://x.com/user/status/1234567890",
    "https://www.youtube.com/shorts/aB3dEf7HiJk",
    "https://youtu.be/aB3dEf7HiJk"
  ];
  for (const url of cases) {
    axiosImpl = apiOk();
    ladderCalls = [];
    const ctx = await runChat(`dekho ${url}`);
    assert.deepEqual(ctx.reactions, ["⏳", "✅"], url);
    assert.equal(ctx.replies.length, 1, url);
    assert.equal(await drain(ctx.replies[0]), AUDIO_BUF.length, url);
  }
  cleanup();
});

test("v3.4.5: Messenger-wrapped l.facebook.com link unwraps and downloads", async () => {
  cleanup();
  axiosImpl = apiOk("Wrapped Vid");
  const inner = encodeURIComponent("https://www.facebook.com/reel/1234567890");
  const ctx = await runChat(`https://l.facebook.com/l.php?u=${inner}&h=ATxyz`);
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.match(ctx.replies[0].body, /Wrapped Vid/);
  await drain(ctx.replies[0]);
  cleanup();
});

test("v3.4.5: non-video links never trigger", async () => {
  cleanup();
  axiosImpl = async () => { throw new Error("must not be called"); };
  const cases = [
    "https://www.facebook.com/somepage",
    "https://www.facebook.com/photo/?fbid=123",
    "https://www.instagram.com/someuser/",
    "https://www.youtube.com/@channel",
    "https://www.tiktok.com/@user",
    "https://x.com/user",
    "https://example.com/video.mp4",
    "https://example.com/news/story"
  ];
  for (const url of cases) {
    const ctx = await runChat(url);
    assert.deepEqual(ctx.reactions, [], url);
    assert.equal(ctx.replies.length, 0, url);
  }
  cleanup();
});

test("v3.4.5: first API media dead — second API still delivers", async () => {
  cleanup();
  axiosImpl = async (url) => {
    if (/alldown/.test(url)) return { data: { title: "Dead", play: "https://dead.example.com/v.mp4" } };
    if (/alldl/.test(url)) return { data: { title: "Alive Vid", play: "https://cdn.example.com/v.mp4" } };
    if (/dead\.example\.com/.test(url)) throw new Error("403 dead media");
    if (/cdn\.example\.com/.test(url)) return { data: Readable.from([AUDIO_BUF]), headers: { "content-length": String(AUDIO_BUF.length) }, status: 200 };
    throw new Error("unexpected url " + url);
  };
  const ctx = await runChat("https://www.instagram.com/reel/CdeadAlive1/");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.match(ctx.replies[0].body, /Alive Vid/);
  await drain(ctx.replies[0]);
  cleanup();
});

test("v3.4.5: CDN refuses Range probe — plain GET retry delivers", async () => {
  cleanup();
  axiosImpl = async (url, opts) => {
    if (/alldown|alldl/.test(url)) return { data: { title: "Probe Vid", play: "https://cdn.example.com/v.mp4" } };
    if (/cdn\.example\.com/.test(url)) {
      if (opts && opts.headers && opts.headers.Range) throw new Error("416 range refused");
      return { data: Readable.from([AUDIO_BUF]), headers: { "content-length": String(AUDIO_BUF.length) }, status: 200 };
    }
    throw new Error("unexpected url " + url);
  };
  const ctx = await runChat("https://x.com/user/status/9876543210");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.match(ctx.replies[0].body, /Probe Vid/);
  await drain(ctx.replies[0]);
  cleanup();
});

test("v3.4.5: all routes fail — ❌ only, no error text", async () => {
  cleanup();
  axiosImpl = async () => { throw new Error("everything down (test stub)"); };
  const ctx = await runChat("https://www.instagram.com/reel/CfailAll123/");
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 0);
  cleanup();
});
