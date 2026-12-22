"use strict";

/**
 * ZK Bot v3.4.2 — NO watermark anywhere (user order
 * 2026-12-22 10:23 +06) + silent-command fixes from the
 * full 358-command smoke check (10:23 order).
 * Audit: Pollinations images carry nologo=true; TikTok
 * downloads never pick the wmplay (watermarked) file;
 * generated cards carry no branding text; direct-image
 * APIs (dog/cat/fox/duck/waifu/picsum/meme/pinterest/
 * NASA) serve the source image with no overlay.
 * Run: node --test tests/zk-v342-watermark.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: { prefix: "_", adminBot: ["61591196174982"] },
  commands: new Map(), aliases: new Map(), onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: path.join(FORK, "config.json") };
global.db = { allThreadData: [], allUserData: [] };

test("pollinations image URLs carry nologo=true everywhere", () => {
  for (const rel of [
    "scripts/cmds/assets/zkAi.js",
    "scripts/cmds/gpt.js",
    "scripts/cmds/texttoimage.js"
  ]) {
    const src = fs.readFileSync(path.join(FORK, rel), "utf8");
    assert.ok(src.includes("image.pollinations.ai"), rel);
    assert.ok(src.includes("nologo=true"), `${rel}: nologo=true required`);
  }
});

test("tiktok pickDownload never picks the watermarked file", () => {
  const tiktok = require("../scripts/cmds/tiktok.js");
  const MB = 1024 * 1024;
  // only watermarked file exists -> no download (❌), never wm
  assert.equal(tiktok._test.pickDownload({
    wmplay: "https://cdn.example/wm.mp4", wm_size: 2 * MB
  }), null);
  const picked = tiktok._test.pickDownload({
    play: "https://cdn.example/sd.mp4", size: 30 * MB,
    wmplay: "https://cdn.example/wm.mp4", wm_size: 2 * MB
  });
  assert.equal(picked.url, "https://cdn.example/sd.mp4");
});

test("autolink tiktok path uses hdplay/play only, never wmplay", () => {
  const src = fs.readFileSync(path.join(FORK, "scripts/cmds/autolink.js"), "utf8");
  assert.ok(!src.includes("wmplay"), "no wmplay in autolink");
});

test("generated cards carry no branding/watermark text", () => {
  const src = fs.readFileSync(
    path.join(FORK, "scripts/cmds/assets/zkPackImage.js"), "utf8");
  assert.ok(!/fillText\("ZK"/.test(src), "no ZK seal text");
  assert.ok(!/fillText\("[^"]*(ZK Bot|zkbot|watermark)/i.test(src));
});

test("smoke fixes: bare badwords/eval/setlang/setname reply usage", async () => {
  const replies = [];
  const message = {
    reply: async (m) => { replies.push(m); return { messageID: "r1" }; },
    reaction: async () => {},
    SyntaxError: async () => { replies.push("syntax"); }
  };
  const event = {
    threadID: "123", senderID: "999", messageID: "m1",
    isGroup: true, body: "", mentions: {}
  };
  const data = {
    get: async (id, keyPath, def) => def,
    set: async () => ({}),
    getName: async () => "ZK Zihad"
  };

  const badwords = require("../scripts/cmds/badwords.js");
  await badwords.onStart({
    message, event, args: [], threadsData: data, usersData: data,
    role: 2, getLang: () => ""
  });
  assert.match(String(replies.at(-1)), /Usage: _badwords/);

  const evalCmd = require("../scripts/cmds/eval.js");
  await evalCmd.onStart({
    message, event, args: [], role: 2, getLang: () => "",
    api: {}, threadsData: data, usersData: data
  });
  assert.match(String(replies.at(-1)), /Usage: _eval/);

  const setlang = require("../scripts/cmds/setlang.js");
  await setlang.onStart({
    message, event, args: [], role: 2, getLang: () => "", threadsData: data
  });
  assert.equal(replies.at(-1), "syntax", "SyntaxError actually called");

  const setname = require("../scripts/cmds/setname.js");
  await setname.onStart({
    message, event, args: [], usersData: data, getLang: () => "",
    api: { changeNickname: async () => { throw new Error("must not be called"); } }
  });
  assert.match(String(replies.at(-1)), /Usage: _setname/);
});
