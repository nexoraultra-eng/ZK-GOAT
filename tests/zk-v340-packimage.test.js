"use strict";

// Batch E: local canvas image pack (assets/zkPackImage.js + wrappers).
// No network: every card is rendered locally with the canvas package.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const pack = require("../scripts/cmds/assets/zkPackImage.js");
const { registry, names, render } = pack._test;

const EXPECTED = [
  "textcard", "quotecard", "namecard", "birthdaycard", "lovecard",
  "wantedposter", "jailcard", "ripcard", "certificate", "idcard",
  "profilecard", "bannertext", "logotext", "gradientcard", "neontext",
  "firetext", "icetext", "goldtext", "rainbowtext", "shadowtext",
  "polaroid", "memecaption", "asciiart", "clockimage", "calendarimage"
];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function isPng(buffer) {
  return Buffer.isBuffer(buffer) && PNG_MAGIC.every((b, i) => buffer[i] === b);
}

test("registry lists every image command once", () => {
  assert.deepEqual([...names].sort(), [...EXPECTED].sort());
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.ok(registry[name].desc, name);
});

test("render() returns a distinct PNG over 1KB for each command", () => {
  const hashes = new Set();
  for (const name of names) {
    const buffer = render(name, "ZK Zihad hello world");
    assert.ok(isPng(buffer), `${name}: PNG magic bytes`);
    assert.ok(buffer.length > 1024, `${name}: ${buffer.length} bytes`);
    hashes.add(crypto.createHash("sha1").update(buffer).digest("hex"));
  }
  assert.equal(hashes.size, names.length, "each card style is distinct");
});

test("render() caps and wraps very long text", () => {
  const buffer = render("textcard", "word ".repeat(200));
  assert.ok(isPng(buffer) && buffer.length > 1024);
  assert.ok(isPng(render("bannertext", "x".repeat(500))));
});

test("render() rejects an unknown command", () => {
  assert.throws(() => render("nosuchcard", "hi"), /Unknown image command/);
});

test("clock/calendar render with no label (Dhaka time/date)", () => {
  assert.ok(isPng(render("clockimage", "")));
  assert.ok(isPng(render("calendarimage", "")));
  const t = pack._test.dhakaParts(new Date("2026-12-22T03:29:56Z"));
  assert.deepEqual(
    { y: t.year, m: t.month, d: t.day, h: t.hour, min: t.minute },
    { y: 2026, m: 12, d: 22, h: 9, min: 29 }
  );
});

test("asciiart block letters cover A-Z and 0-9", () => {
  const art = pack._test.asciiText("ZK 09");
  assert.ok(art.includes("█"));
  assert.equal(art.split("\n").length, 5);
  assert.equal(pack._test.asciiText("!!!"), "");
});

test("every wrapper has the registry config shape", () => {
  for (const name of EXPECTED) {
    const cmd = require(path.join(__dirname, "..", "scripts", "cmds", `${name}.js`));
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(cmd.config.countDown, 5);
    assert.equal(cmd.config.role, 0);
    assert.equal(cmd.config.category, "image");
    assert.ok(cmd.config.description.en, name);
    assert.ok(cmd.config.shortDescription, name);
    assert.ok(cmd.config.guide.en.includes("{pn}"), name);
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd._test.run, "function");
  }
});

function mockCtx(args) {
  const sent = [];
  return {
    sent,
    ctx: {
      args,
      event: { messageID: "m1", threadID: "t1", senderID: "u1" },
      message: {
        reply: async (payload) => {
          if (payload && payload.attachment) {
            const chunks = [];
            for await (const chunk of payload.attachment) chunks.push(chunk);
            sent.push({ attachmentPath: payload.attachment.path, buffer: Buffer.concat(chunks) });
          } else {
            sent.push({ text: payload });
          }
          return { messageID: "r1" };
        }
      }
    }
  };
}

test("command success sends a PNG attachment and cleans the temp file", async () => {
  const cmd = require("../scripts/cmds/textcard.js");
  const { sent, ctx } = mockCtx(["Hello", "ZK"]);
  await cmd.onStart(ctx);
  assert.equal(sent.length, 1);
  assert.ok(isPng(sent[0].buffer) && sent[0].buffer.length > 1024);
  assert.equal(fs.existsSync(sent[0].attachmentPath), false, "temp file removed");
});

test("clockimage with no args still sends an attachment", async () => {
  const cmd = require("../scripts/cmds/clockimage.js");
  const { sent, ctx } = mockCtx([]);
  await cmd.onStart(ctx);
  assert.equal(sent.length, 1);
  assert.ok(isPng(sent[0].buffer));
});

test("asciiart success replies with block-letter text", async () => {
  const cmd = require("../scripts/cmds/asciiart.js");
  const { sent, ctx } = mockCtx(["ZK"]);
  await cmd.onStart(ctx);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("█"));
});

test("empty args reply with usage, no attachment", async () => {
  for (const name of ["textcard", "neontext", "asciiart"]) {
    const cmd = require(path.join(__dirname, "..", "scripts", "cmds", `${name}.js`));
    const { sent, ctx } = mockCtx([]);
    await cmd.onStart(ctx);
    assert.equal(sent.length, 1, name);
    assert.equal(sent[0].text, `Usage: _${name} <text>`, name);
  }
});

test("send failure throws so the handler reacts ❌ only", async () => {
  const cmd = require("../scripts/cmds/quotecard.js");
  const ctx = {
    args: ["hello"],
    event: { messageID: "m1" },
    message: { reply: async () => { throw new Error("send failed"); } }
  };
  await assert.rejects(() => cmd.onStart(ctx), /send failed/);
});
