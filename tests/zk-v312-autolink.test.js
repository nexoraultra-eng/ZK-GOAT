"use strict";

// v3.1.2 (ZK Zihad, 2026-12-21 19:05 +06): autolink
// triggers ONLY on video links. "ektu link paile
// dorbe kno" — any link used to trigger. Now:
// hostname + video path pattern must both match
// (FB/IG/YT/TikTok/X/Dailymotion/Vimeo/Streamable/
// Reddit video URLs). Non-video links (profiles,
// posts, news, direct media files, other sites) are
// ignored completely: no reaction, no message.
// Download failure = ❌ reaction only, zero error
// text (SHOW_ERRORS exception overridden by his new
// instruction). Success path unchanged.

process.env.YTDLP_PATH = "/nonexistent/yt-dlp";
process.env.ZK_AUTOLINK_CACHE_DIR = require("node:path").join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v312");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Stub ytdl-core before autolink's lazy require so
// YouTube URLs never touch the network in tests.
try {
  const ytdlPath = require.resolve("@distube/ytdl-core");
  require.cache[ytdlPath] = {
    id: ytdlPath,
    filename: ytdlPath,
    loaded: true,
    exports: {
      getInfo: async () => { throw new Error("ytdl stub (test)"); },
      chooseFormat: () => { throw new Error("ytdl stub (test)"); },
      downloadFromInfo: () => { throw new Error("ytdl stub (test)"); }
    }
  };
} catch (_) {}

const axios = require("axios");
let axiosCalls = 0;
axios.get = async () => { axiosCalls++; throw new Error("net down (test stub)"); };

const autolink = require("../scripts/cmds/autolink.js");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "scripts", "cmds", "autolink.js"), "utf8");
const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache", "autolink-v312");

function makeCtx() {
  const reactions = [];
  const replies = [];
  return {
    reactions,
    replies,
    threadsData: {
      get: async () => undefined,
      set: async () => {}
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

async function runChat(body, extra = {}) {
  axiosCalls = 0;
  const ctx = makeCtx();
  await autolink.onChat({
    api: ctx.api,
    event: { body, threadID: "t1", senderID: "u1", messageID: "m1", ...extra },
    message: ctx.message,
    threadsData: ctx.threadsData
  });
  return ctx;
}

function cleanup() {
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
}

const VIDEO_URLS = [
  "https://www.facebook.com/reel/123456",
  "https://www.facebook.com/reels/123456",
  "https://www.facebook.com/watch/?v=123456",
  "https://www.facebook.com/watch?v=123456",
  "https://www.facebook.com/somepage/videos/123456",
  "https://fb.watch/abc123/",
  "https://www.facebook.com/share/v/1AbCdEf/",
  "https://www.facebook.com/share/r/1AbCdEf/",
  "https://m.facebook.com/reel/123456",
  "https://www.instagram.com/reel/XYZabc/",
  "https://www.instagram.com/reels/XYZabc/",
  "https://www.instagram.com/p/XYZabc/",
  "https://www.instagram.com/tv/XYZabc/",
  "https://www.youtube.com/watch?v=abc123",
  "https://www.youtube.com/shorts/abc123",
  "https://www.youtube.com/live/abc123",
  "https://youtu.be/abc123",
  "https://www.tiktok.com/@user/video/123456",
  "https://vm.tiktok.com/ZMabc123/",
  "https://vt.tiktok.com/ZSabc123/",
  "https://www.tiktok.com/t/ZTabc123/",
  "https://x.com/user/status/123456",
  "https://twitter.com/user/status/123456",
  "https://www.dailymotion.com/video/x123abc",
  "https://vimeo.com/123456",
  "https://streamable.com/abc123",
  "https://www.reddit.com/r/videos/comments/abc123/some_title/",
  "https://v.redd.it/abc123"
];

const NON_VIDEO_URLS = [
  "https://www.facebook.com/someuser",
  "https://www.facebook.com/somepage/posts/123456",
  "https://www.facebook.com/photo/?fbid=123456",
  "https://www.facebook.com/groups/123456",
  "https://www.instagram.com/someuser/",
  "https://www.instagram.com/explore/",
  "https://www.youtube.com/@somechannel",
  "https://www.youtube.com/results?search_query=cat",
  "https://www.youtube.com/playlist?list=PL123",
  "https://www.tiktok.com/@someuser",
  "https://x.com/someuser",
  "https://www.reddit.com/r/videos/",
  "https://vimeo.com/channels/staffpicks",
  "https://www.prothomalo.com/bangladesh/some-news",
  "https://example.com/watch?v=123",
  "https://example.com/clip.mp4",
  "https://cdn.example.com/video.mp4",
  "https://v.redd.it/abc123/DASH_720.mp4",
  "https://scontent.cdninstagram.com/v/photo.jpg",
  "https://facebook.com.evil.com/reel/123",
  "https://www.threads.net/@user/post/abc123",
  "https://www.pinterest.com/pin/123456/",
  "https://soundcloud.com/artist/some-track",
  "https://www.twitch.tv/somechannel",
  "https://www.linkedin.com/posts/some-post"
];

test("v3.1.2: version pins", () => {
  assert.equal(require("../package.json").version, "3.4.1");
  assert.equal(autolink.config.version, "2.2");
  assert.equal(autolink.config.author, "Zihad");
});

test("v3.1.2: no error-text path remains in source", () => {
  assert.doesNotMatch(SOURCE, /SHOW_ERRORS/);
  assert.doesNotMatch(SOURCE, /ডাউনলোড করা গেল না/);
  assert.doesNotMatch(SOURCE, /ডাউনলোড লিংক/);
  assert.match(SOURCE, /function isVideoLink/);
});

for (const url of VIDEO_URLS) {
  test(`v3.1.2 trigger: ${url}`, async () => {
    const ctx = await runChat(`dekho ${url}`);
    assert.deepEqual(ctx.reactions, ["⏳", "❌"], "video link triggers (download attempted, net stub fails)");
    assert.ok(axiosCalls > 0, "download attempted");
    assert.equal(ctx.replies.length, 0, "failure sends zero messages");
    cleanup();
  });
}

for (const url of NON_VIDEO_URLS) {
  test(`v3.1.2 ignore: ${url}`, async () => {
    const ctx = await runChat(`dekho ${url}`);
    assert.deepEqual(ctx.reactions, [], "non-video link: no reaction");
    assert.equal(ctx.replies.length, 0, "non-video link: no message");
    assert.equal(axiosCalls, 0, "non-video link: no download attempted");
    cleanup();
  });
}

test("v3.1.2: mixed message — only the video link triggers", async () => {
  const ctx = await runChat(
    "https://www.prothomalo.com/news/1 https://www.facebook.com/someuser https://www.tiktok.com/@user/video/999"
  );
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.ok(axiosCalls > 0);
  assert.equal(ctx.replies.length, 0);
  cleanup();
});

test("v3.1.2: text without any link — nothing happens", async () => {
  const ctx = await runChat("hello sobai kemon acho");
  assert.deepEqual(ctx.reactions, []);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0);
});

test("v3.1.2: share attachment with non-video FB post link — ignored", async () => {
  const ctx = await runChat("", {
    attachments: [{
      type: "share",
      facebookUrl: "https://www.facebook.com/somepage/posts/123456",
      url: "https://www.facebook.com/somepage/posts/123456"
    }]
  });
  assert.deepEqual(ctx.reactions, []);
  assert.equal(ctx.replies.length, 0);
  assert.equal(axiosCalls, 0);
  cleanup();
});

test("v3.1.2: share attachment with FB reel link — triggers", async () => {
  const ctx = await runChat("", {
    attachments: [{
      type: "share",
      facebookUrl: "https://www.facebook.com/reel/123456",
      url: "https://www.facebook.com/share/r/1AbCdEf/"
    }]
  });
  assert.deepEqual(ctx.reactions, ["⏳", "❌"]);
  assert.ok(axiosCalls > 0);
  assert.equal(ctx.replies.length, 0, "failure sends zero messages");
  cleanup();
});
