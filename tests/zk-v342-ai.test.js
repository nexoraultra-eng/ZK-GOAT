"use strict";

/**
 * ZK Bot v3.4.2 — many AI commands (user order
 * 2026-12-22 10:19 +06, last deploy then 10+ day run):
 * picture style variants (anime/photo/logo/wallpaper/
 * avatar/poster/cartoon/3d/pixel/sketch/watercolor/
 * cyberpunk/fantasy) via the Pollinations/Flux pipeline
 * with per-style prompt enhancement; _aivideo = AI
 * image + ffmpeg zoom/pan motion MP4 (labelled honestly
 * as animated video — no free AI-video route exists);
 * AI text types (story/poem/essay/codeai/translateai/
 * summarize/rewrite/captionai/nameai/explainai) via the
 * _gpt Gemini/Pollinations ladder. APIs mocked;
 * failure ❌ only, empty prompt = usage.
 * Run: node --test tests/zk-v342-ai.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: ["61591196174982"] },
  onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-test-config.json" };

const pack = require("../scripts/cmds/assets/zkPackAi.js");
const zkAi = require("../scripts/cmds/assets/zkAi.js");

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(4096, 7)
]);

let msgSeq = 0;
function makeCtx(args = []) {
  const replies = [];
  const reactions = [];
  const ctx = {
    role: 0,
    args,
    event: {
      threadID: "4752447851652499",
      senderID: "999",
      messageID: "req1",
      isGroup: true,
      body: "",
      mentions: {}
    },
    message: {
      reply: async (msg) => {
        replies.push(msg);
        return { messageID: `m${++msgSeq}` };
      },
      reaction: async (emoji) => { reactions.push(emoji); },
      unsend: async () => {}
    }
  };
  ctx._replies = replies;
  ctx._reactions = reactions;
  return ctx;
}

test("pack registers 24 AI commands, all category ai, author ZK Zihad", () => {
  assert.equal(pack._test.names.length, 24);
  for (const name of pack._test.names) {
    const cmd = require(path.join(FORK, "scripts/cmds", `${name}.js`));
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.category, "ai", name);
    assert.equal(cmd.config.author, "ZK Zihad", name);
    assert.equal(typeof cmd.onStart, "function", name);
  }
});

test("style commands: enhanced prompt, flux model, dims, labelled caption", async () => {
  const cases = [
    ["aianime", /anime style/, "width=1024&height=1024", /🎨 Anime: sigma boy/],
    ["aiphoto", /photorealistic/, "width=1024&height=1024", /🎨 Realistic photo: sigma boy/],
    ["ailogo", /logo design/, "width=1024&height=1024", /🎨 Logo: sigma boy/],
    ["aiwallpaper", /wallpaper/, "width=720&height=1280", /🎨 Wallpaper: sigma boy/],
    ["aiavatar", /avatar portrait/, "width=1024&height=1024", /🎨 Avatar: sigma boy/],
    ["aiposter", /poster/, "width=832&height=1216", /🎨 Poster: sigma boy/],
    ["aicartoon", /cartoon style/, "width=1024&height=1024", /🎨 Cartoon: sigma boy/],
    ["ai3d", /3D render/, "width=1024&height=1024", /🎨 3D render: sigma boy/],
    ["aipixel", /pixel art/, "width=1024&height=1024", /🎨 Pixel art: sigma boy/],
    ["aisketch", /pencil sketch/, "width=1024&height=1024", /🎨 Sketch: sigma boy/],
    ["aiwatercolor", /watercolor/, "width=1024&height=1024", /🎨 Watercolor: sigma boy/],
    ["aicyberpunk", /cyberpunk/, "width=1024&height=1024", /🎨 Cyberpunk: sigma boy/],
    ["aifantasy", /fantasy art/, "width=1024&height=1024", /🎨 Fantasy: sigma boy/]
  ];
  for (const [name, suffixRe, dims, captionRe] of cases) {
    let url = "";
    const cmd = require(path.join(FORK, "scripts/cmds", `${name}.js`));
    const ctx = makeCtx(["sigma", "boy"]);
    await cmd._test.run(ctx, {
      httpGetBuffer: async (u) => { url = u; return JPEG; }
    });
    const decoded = decodeURIComponent(url);
    assert.match(decoded, /^https:\/\/image\.pollinations\.ai\/prompt\/sigma boy, /, name);
    assert.match(decoded, suffixRe, `${name} style suffix in prompt`);
    assert.ok(url.includes(dims), `${name} dims ${dims}: ${url}`);
    assert.ok(url.includes("model=flux"), `${name} flux model`);
    const sent = ctx._replies.find((r) => r && typeof r === "object");
    assert.ok(sent && sent.attachment, `${name} attachment sent`);
    assert.match(sent.body, captionRe, `${name} caption`);
    assert.deepEqual(ctx._reactions, [], name);
  }
});

test("style failure / empty prompt: ❌ only / usage", async () => {
  const cmd = require("../scripts/cmds/aianime.js");
  let ctx = makeCtx(["cat"]);
  await cmd._test.run(ctx, {
    httpGetBuffer: async () => { throw new Error("down"); }
  });
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r && r.attachment));

  ctx = makeCtx([]);
  await cmd._test.run(ctx, {
    httpGetBuffer: async () => { throw new Error("must not be called"); }
  });
  assert.match(String(ctx._replies[0]), /Usage: _aianime <prompt>/);
  assert.deepEqual(ctx._reactions, []);
});

test("text tasks: system prompt per type via chat ladder, emoji reply", async () => {
  const cases = [
    ["story", /storyteller/, /📖 Once upon/],
    ["poem", /poet/, /🌸 Once upon/],
    ["essay", /essay/, /📝 Once upon/],
    ["codeai", /coding assistant/, /💻 Once upon/],
    ["translateai", /translator/, /🌐 Once upon/],
    ["summarize", /summarizer/, /📌 Once upon/],
    ["rewrite", /Rewrite/, /✍️ Once upon/],
    ["captionai", /caption/, /📸 Once upon/],
    ["nameai", /naming assistant/, /💡 Once upon/],
    ["explainai", /teacher/, /🧠 Once upon/]
  ];
  for (const [name, systemRe, replyRe] of cases) {
    let seen = null;
    const cmd = require(path.join(FORK, "scripts/cmds", `${name}.js`));
    const ctx = makeCtx(["sigma", "boy"]);
    await cmd._test.run(ctx, {
      chatCompletion: async (messages) => { seen = messages; return "Once upon a time."; }
    });
    assert.equal(seen[0].role, "system", name);
    assert.match(seen[0].content, systemRe, `${name} system prompt`);
    assert.equal(seen[1].content, "sigma boy", name);
    assert.match(String(ctx._replies[0]), replyRe, `${name} reply`);
    assert.deepEqual(ctx._reactions, [], name);
  }
});

test("text task failure / empty input: ❌ only / usage", async () => {
  const cmd = require("../scripts/cmds/story.js");
  let ctx = makeCtx(["cat"]);
  await cmd._test.run(ctx, {
    chatCompletion: async () => { throw new Error("down"); }
  });
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.equal(ctx._replies.length, 0);

  ctx = makeCtx([]);
  await cmd._test.run(ctx, {
    chatCompletion: async () => { throw new Error("must not be called"); }
  });
  assert.match(String(ctx._replies[0]), /Usage: _story <topic>/);
});

test("aivideo: AI image + ffmpeg zoompan MP4, honest animated label", async () => {
  const cmd = require("../scripts/cmds/aivideo.js");
  assert.match(cmd.config.guide.en, /animated video/);
  assert.match(cmd.config.description.en, /animated video/);

  let ffmpegArgs = null;
  const ctx = makeCtx(["sigma", "boy"]);
  await cmd._test.run(ctx, {
    httpGetBuffer: async () => JPEG,
    ffmpegPath: "/usr/bin/ffmpeg",
    execFile: (bin, args, opts, cb) => {
      if (args[0] === "-version") return cb(null, "", "");
      ffmpegArgs = args;
      // write a non-empty mp4 where ffmpeg would
      fs.writeFileSync(args[args.length - 1], Buffer.alloc(2048, 1));
      cb(null, "", "");
    }
  });
  assert.ok(ffmpegArgs, "ffmpeg called");
  const vf = ffmpegArgs[ffmpegArgs.indexOf("-vf") + 1];
  assert.match(vf, /zoompan=/, "zoom/pan motion filter");
  assert.ok(ffmpegArgs.includes("libx264"));
  const sent = ctx._replies.find((r) => r && typeof r === "object");
  assert.ok(sent && sent.attachment, "video attachment sent");
  assert.match(sent.body, /🎬 Animated video: sigma boy/);
  assert.deepEqual(ctx._reactions, []);
});

test("aivideo failure / empty prompt: ❌ only / usage, no fake video", async () => {
  const cmd = require("../scripts/cmds/aivideo.js");
  let ctx = makeCtx(["cat"]);
  await cmd._test.run(ctx, {
    httpGetBuffer: async () => { throw new Error("down"); }
  });
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r && r.attachment));

  ctx = makeCtx(["cat"]);
  await cmd._test.run(ctx, {
    httpGetBuffer: async () => JPEG,
    ffmpegPath: "/usr/bin/ffmpeg",
    execFile: (bin, args, opts, cb) => cb(new Error("render failed"))
  });
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r && r.attachment));

  ctx = makeCtx([]);
  await cmd._test.run(ctx, {});
  assert.match(String(ctx._replies[0]), /Usage: _aivideo <prompt>/);
});

test("zoompanArgs: 5s 720x720 h264 faststart", () => {
  const args = zkAi.zoompanArgs("in.jpg", "out.mp4");
  assert.equal(args[args.length - 1], "out.mp4");
  assert.ok(args.includes("libx264"));
  assert.ok(args.includes("+faststart"));
  assert.match(args.join(" "), /s=720x720:fps=25/);
});
