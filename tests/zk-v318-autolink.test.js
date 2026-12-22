"use strict";

// v3.1.8 (ZK Zihad, 2026-12-21 21:50 +06): "YouTube
// short video link dile download Kore nah cross ache
// thik Koro Mani joto social video link dile download
// korbe r speed". Root cause: autolink's YouTube path
// was ytdl-core direct from the Ohio datacenter IP —
// YouTube bot-walls datacenter IPs (LOGIN_REQUIRED /
// PO-token) and googlevideo 403s bare datacenter
// requests, and getInfo/stream had no deadline, so
// Shorts failed slowly. Fix: Shorts/watch/youtu.be/
// live normalize to videoId and download through the
// proven zkMedia ladder (video cache -> FastVideo
// piped-cmf-proxy-first -> round-2 -> legacy race ->
// sequential fallback; ytdl-core only in the tail).
// Speed for every platform: per-step hard deadlines +
// race settle cap, keep-alive IPv4/DoH agents, stall
// abort, parallel Range chunks for big files, a
// canonical-key download cache for non-YouTube links,
// and a timing log line per download. v3.1.2 rules
// kept: video links only, failure = ❌ only, his
// success caption unchanged.

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";
process.env.ZK_AUTOLINK_CACHE_DIR = require("node:path").join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v318");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const AUDIO_BUF = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(4096, 7)]);

// --- zkMedia ladder stub (installed before autolink's
// lazy require; Shorts must choose this path) ---
let ladderCalls = [];
let ladderImpl = async () => { throw new Error("ladder stub not set"); };
const zkMediaPath = require.resolve("../scripts/cmds/assets/zkMedia.js");
require.cache[zkMediaPath] = {
  id: zkMediaPath,
  filename: zkMediaPath,
  loaded: true,
  exports: {
    downloadWithSources: async (args, deps) => {
      ladderCalls.push(args);
      return ladderImpl(args, deps);
    }
  }
};

// --- ytdl-core stub: direct path must NOT be the
// first choice anymore ---
let ytdlCalls = 0;
try {
  const ytdlPath = require.resolve("@distube/ytdl-core");
  require.cache[ytdlPath] = {
    id: ytdlPath,
    filename: ytdlPath,
    loaded: true,
    exports: {
      getInfo: async () => { ytdlCalls++; throw new Error("ytdl stub (test)"); },
      chooseFormat: () => { throw new Error("ytdl stub (test)"); },
      downloadFromInfo: () => { throw new Error("ytdl stub (test)"); }
    }
  };
} catch (_) {}

// --- axios stub (downloader APIs + CDN streams) ---
const axios = require("axios");
let apiCalls = 0;
let axiosImpl = async () => { throw new Error("net down (test stub)"); };
axios.get = (url, opts) => axiosImpl(url, opts);

const autolink = require("../scripts/cmds/autolink.js");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "scripts", "cmds", "autolink.js"), "utf8");
const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v318");

function cleanup() {
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
}

function makeCtx() {
  const reactions = [];
  const replies = [];
  return {
    reactions,
    replies,
    threadsData: { get: async () => undefined, set: async () => {} },
    api: {
      getCurrentUserID: () => "bot1",
      setMessageReaction: (emoji, messageID, cb) => { reactions.push(emoji); if (cb) cb(); }
    },
    message: { reply: async (arg) => { replies.push(arg); return {}; } }
  };
}

async function runChat(body, messageID = "m1") {
  const ctx = makeCtx();
  const lines = [];
  const original = console.log;
  console.log = (line) => { lines.push(String(line)); };
  try {
    await autolink.onChat({
      api: ctx.api,
      event: { body, threadID: "t1", senderID: "u1", messageID },
      message: ctx.message,
      threadsData: ctx.threadsData
    });
  } finally {
    console.log = original;
  }
  return { ctx, lines };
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

function ladderOk(source = "piped", title = "Shorts Title") {
  return async ({ dest }) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, AUDIO_BUF);
    return { title, sendPath: dest, source, format: "video/mp4", height: 720 };
  };
}

test("v3.1.8: version pins", () => {
  assert.equal(require("../package.json").version, "3.2.8");
  assert.equal(autolink.config.version, "2.2");
  assert.equal(autolink.config.author, "Zihad");
});

test("v3.1.8: source pins — ladder route, deadlines, timing, cache", () => {
  assert.match(SOURCE, /function normalizeYouTubeId/);
  assert.match(SOURCE, /downloadWithSources/);
  assert.match(SOURCE, /STEP_DEADLINE_MS/);
  assert.match(SOURCE, /RACE_SETTLE_MS/);
  assert.match(SOURCE, /\[autolink\] timing host=/);
  assert.match(SOURCE, /function canonicalCacheKey/);
  assert.match(SOURCE, /downloadParallel/);
  assert.doesNotMatch(SOURCE, /SHOW_ERRORS/);
  assert.match(SOURCE, /┌─ 📥 VIDEO DOWNLOAD ♨/, "his caption kept");
});

test("v3.1.8: Shorts link downloads via the zkMedia ladder (not ytdl direct)", async () => {
  cleanup();
  ladderCalls = []; ytdlCalls = 0; apiCalls = 0;
  ladderImpl = ladderOk("piped");
  axiosImpl = async () => { apiCalls++; throw new Error("api down (test stub)"); };
  const { ctx, lines } = await runChat("dekho https://www.youtube.com/shorts/aB3dEf7HiJk");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0].body, /├ 🎬 Shorts Title/);
  assert.match(ctx.replies[0].body, /├ 🌐 YouTube/);
  assert.equal(await drain(ctx.replies[0]), AUDIO_BUF.length);
  assert.equal(ladderCalls.length, 1, "ladder chosen");
  assert.equal(ladderCalls[0].videoId, "aB3dEf7HiJk", "shorts id normalized");
  assert.equal(ladderCalls[0].type, "video");
  assert.equal(ytdlCalls, 0, "ytdl-core direct not used first");
  assert.ok(lines.some((l) => /\[autolink\] timing host=www\.youtube\.com totalMs=\d+ winner=youtube-piped/.test(l)), lines.join("\n"));
  cleanup();
});

test("v3.1.8: YouTube URL normalization matrix", async () => {
  cleanup();
  const cases = [
    ["https://www.youtube.com/watch?v=Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"],
    ["https://www.youtube.com/watch?si=abc&v=Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"],
    ["https://youtu.be/Zx9Qw8Er7Ty?si=xyz", "Zx9Qw8Er7Ty"],
    ["https://www.youtube.com/live/Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"],
    ["https://www.youtube.com/embed/Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"],
    ["https://music.youtube.com/watch?v=Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"],
    ["https://m.youtube.com/shorts/Zx9Qw8Er7Ty", "Zx9Qw8Er7Ty"]
  ];
  ladderImpl = ladderOk("piped", "Matrix");
  axiosImpl = async () => { throw new Error("api down (test stub)"); };
  for (const [url, id] of cases) {
    ladderCalls = [];
    const { ctx } = await runChat(url, `mm-${id}-${Math.random()}`);
    assert.deepEqual(ctx.reactions, ["⏳", "✅"], url);
    assert.equal(ladderCalls.length, 1, url);
    assert.equal(ladderCalls[0].videoId, id, url);
    await drain(ctx.replies[0]);
  }
  cleanup();
});

test("v3.1.8: ladder cache hit surfaces as winner=youtube-cache", async () => {
  cleanup();
  ladderCalls = [];
  ladderImpl = ladderOk("cache", "Cached Short");
  axiosImpl = async () => { throw new Error("api down (test stub)"); };
  const { ctx, lines } = await runChat("https://www.youtube.com/shorts/CacheHit123");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.ok(lines.some((l) => /winner=youtube-cache/.test(l)), lines.join("\n"));
  await drain(ctx.replies[0]);
  cleanup();
});

test("v3.1.8: ladder fails — downloader API fallback still delivers", async () => {
  cleanup();
  ladderCalls = [];
  ladderImpl = async () => { throw new Error("ladder down (test stub)"); };
  axiosImpl = async (url) => {
    if (/alldown|alldl/.test(url)) return { data: { title: "Fallback Vid", play: "https://cdn.example.com/v.mp4" } };
    if (/cdn\.example\.com/.test(url)) return { data: Readable.from([AUDIO_BUF]), headers: { "content-length": String(AUDIO_BUF.length) } };
    throw new Error("unexpected url " + url);
  };
  const { ctx, lines } = await runChat("https://www.youtube.com/shorts/FallBack123");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.match(ctx.replies[0].body, /├ 🎬 Fallback Vid/);
  assert.ok(lines.some((l) => /winner=api/.test(l)), lines.join("\n"));
  await drain(ctx.replies[0]);
  cleanup();
});

test("v3.1.8: everything fails — ❌ only, zero messages, winner=none timing", async () => {
  cleanup();
  ladderImpl = async () => { throw new Error("ladder down (test stub)"); };
  axiosImpl = async () => { throw new Error("net down (test stub)"); };
  const { ctx, lines } = await runChat("https://www.youtube.com/shorts/DeadVideo12");
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.equal(ctx.replies.length, 0, "failure sends zero messages");
  assert.ok(lines.some((l) => /\[autolink\] timing host=www\.youtube\.com totalMs=\d+ winner=none/.test(l)), lines.join("\n"));
  cleanup();
});

test("v3.1.8: repeat non-YouTube link sends from cache (no second download)", async () => {
  cleanup();
  apiCalls = 0;
  axiosImpl = async (url) => {
    if (/alldown|alldl/.test(url)) { apiCalls++; return { data: { title: "Cache Reel", play: "https://cdn.example.com/r.mp4" } }; }
    if (/cdn\.example\.com/.test(url)) return { data: Readable.from([AUDIO_BUF]), headers: { "content-length": String(AUDIO_BUF.length) } };
    throw new Error("unexpected url " + url);
  };
  const link = "https://www.instagram.com/reel/V318CACHE1/";
  const first = await runChat(link, "cache-m1");
  assert.deepEqual(first.ctx.reactions, ["⏳", "✅"]);
  assert.ok(apiCalls > 0, "first run downloaded");
  await drain(first.ctx.replies[0]);

  const callsAfterFirst = apiCalls;
  const second = await runChat(link, "cache-m2");
  assert.deepEqual(second.ctx.reactions, ["⏳", "✅"]);
  assert.equal(apiCalls, callsAfterFirst, "second run made no API download call");
  assert.ok(second.lines.some((l) => /winner=cache/.test(l)), second.lines.join("\n"));
  assert.equal(await drain(second.ctx.replies[0]), AUDIO_BUF.length);
  cleanup();
});

test("v3.1.8: big file downloads in parallel Range chunks", async () => {
  cleanup();
  const big = Buffer.concat([Buffer.from("....hdlr12345678soun...."), Buffer.alloc(9 * 1024 * 1024, 9)]);
  let rangeCalls = 0;
  axiosImpl = async (url, opts = {}) => {
    if (/alldown|alldl/.test(url)) return { data: { title: "Big Reel", play: "https://cdn.example.com/big.mp4" } };
    if (/cdn\.example\.com/.test(url)) {
      const range = (opts.headers && opts.headers.Range) || "";
      const m = range.match(/bytes=(\d+)-(\d+)/);
      if (m) {
        rangeCalls++;
        const start = Number(m[1]);
        const end = Number(m[2]);
        return {
          status: 206,
          headers: { "content-range": `bytes ${start}-${end}/${big.length}`, "content-length": String(end - start + 1) },
          data: Readable.from([big.subarray(start, end + 1)])
        };
      }
      return { status: 200, headers: { "content-length": String(big.length) }, data: Readable.from([big]) };
    }
    throw new Error("unexpected url " + url);
  };
  const { ctx, lines } = await runChat("https://www.instagram.com/reel/V318BIG01/", "big-m1");
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
  assert.ok(rangeCalls >= 4, `parallel chunks used (rangeCalls=${rangeCalls})`);
  assert.equal(await drain(ctx.replies[0]), big.length, "assembled file complete");
  assert.ok(lines.some((l) => /\[autolink\] timing host=www\.instagram\.com totalMs=\d+ winner=api/.test(l)), lines.join("\n"));
  cleanup();
});
