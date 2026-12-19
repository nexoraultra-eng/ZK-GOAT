"use strict";

// v2.9.56: _help <command> details back to the OLD short
// layout with emojis only. ZK Zihad's 16:21 +06 screenshot
// of v2.9.55: "Amon kno eto gula kno r link kno ... shudu
// help info ager moto Khali emoji boshaiba" — too many
// lines and a link; keep the old help info, just put
// emojis on it. Usage now shows the FIRST guide line only
// (no multi-line dump, no Example section) and guide
// lines containing http are dropped, so no link can reach
// the details box. The full two-column list is unchanged.
//
// Run: node --test tests/zk-help-v2956.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

function loadHelp(commands, aliases = new Map()) {
  global.utils = { getPrefix: () => "_" };
  global.GoatBot = { commands, aliases };
  const helpPath = path.join(FORK, "scripts/cmds/help.js");
  delete require.cache[require.resolve(helpPath)];
  return require(helpPath);
}

function mk(name, category, extra = {}) {
  return {
    config: {
      name,
      category,
      author: "ZK Zihad",
      version: "1.0",
      countDown: 3,
      role: 0,
      description: { en: `${name} description` },
      guide: { en: "{pn} — usage" },
      aliases: [],
      ...extra
    }
  };
}

async function runHelp(help, args, role = 0) {
  const replies = [];
  await help.onStart({
    message: { reply: async (payload) => { replies.push(payload); return { messageID: "h1" }; } },
    args,
    event: { threadID: "123" },
    role
  });
  assert.equal(replies.length, 1);
  return replies[0];
}

test("details: sing-style guide renders the short old layout, no link, no Example", async () => {
  const commands = new Map([
    ["sing", mk("sing", "media", {
      aliases: ["sg"],
      countDown: 10,
      description: { en: "Search and download a song from YouTube as MP3" },
      guide: {
        en:
          "{pn} <song name> — send the best matching song directly\n" +
          "{pn} -c <count> <song name> — show a list to choose from\n" +
          "{pn} <song name> -c <count> — same, flag after the name\n" +
          "{pn} <YouTube link> — download audio from a link\n" +
          "Example:\n" +
          "  {pn} Tumi Robe Nirobe\n" +
          "  {pn} saiyara -c 10\n" +
          "  {pn} https://youtu.be/dQw4w9WgXcQ"
      }
    })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["sing"]);
  assert.equal(text, [
    "╭─「 sing 」",
    "│ 📌 Name: sing",
    "│ 📝 About: Search and download a song from YouTube as MP3",
    "│ 🔤 Aliases: sg",
    "│ ✒️ Author: ZK Zihad",
    "│ 🔢 Version: 1.0",
    "│ ✍️ Usage: _sing <song name> — send the best matching song directly",
    "│ 👤 Role: Everyone",
    "│ ⏱️ Cooldown: 10s",
    "╰─ Category: media"
  ].join("\n"));
  assert.doesNotMatch(text, /http/i);
  assert.doesNotMatch(text, /Example:/);
  // v2.9.57: Author + Version restored (8 -> 10 lines).
  assert.equal(text.split("\n").length, 10);
});

test("details: a link line is dropped even when it is the only guide line", async () => {
  const commands = new Map([
    ["linky", mk("linky", "info", { guide: { en: "{pn} https://example.com/x" } })],
    ["mixed", mk("mixed", "info", {
      guide: { en: "{pn} https://example.com/first\n{pn} <query> — real usage" }
    })]
  ]);
  const help = loadHelp(commands);
  const linky = await runHelp(help, ["linky"]);
  assert.doesNotMatch(linky, /http/i);
  assert.doesNotMatch(linky, /Usage:/);
  const mixed = await runHelp(help, ["mixed"]);
  assert.doesNotMatch(mixed, /http/i);
  assert.match(mixed, /│ ✍️ Usage: _mixed <query> — real usage/);
});

test("details: one emoji per field label, old box header/footer kept", async () => {
  const commands = new Map([["ping", mk("ping", "info")]]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["ping"]);
  const lines = text.split("\n");
  assert.equal(lines[0], "╭─「 ping 」");
  assert.equal(lines[lines.length - 1], "╰─ Category: info");
  for (const label of ["📌 Name:", "📝 About:", "🔤 Aliases:", "✒️ Author:", "🔢 Version:", "✍️ Usage:", "👤 Role:", "⏱️ Cooldown:"])
    assert.match(text, new RegExp(`│ ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  // No extra lines beyond header + 8 fields + footer
  // (v2.9.57 restored Author + Version).
  assert.equal(lines.length, 10);
});

test("details: real sing config renders short with no http", async () => {
  const sing = require(path.join(FORK, "scripts/cmds/sing.js"));
  const commands = new Map([["sing", sing]]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["sing"]);
  assert.doesNotMatch(text, /http/i);
  assert.doesNotMatch(text, /Example:/);
  assert.match(text, /│ ✒️ Author: ZK Zihad/);
  assert.match(text, /│ 🔢 Version: 1\.1/);
  assert.match(text, /│ ✍️ Usage: _sing <song name>/);
  assert.ok(text.split("\n").length <= 10, `details too long: ${text.split("\n").length} lines`);
});

test("list: full _help list unchanged (no emoji fields, no blank lines)", async () => {
  const commands = new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, []);
  assert.match(text, /^╭─「 ZK Bot Help 」/);
  assert.match(text, /╰─ Total: 3 commands$/);
  assert.doesNotMatch(text, /📌|📝|🔤|✒️|🔢|✍️|👤|⏱️/);
  assert.ok(!text.split("\n").some(line => line.trim() === ""), "list must have no blank lines");
});
