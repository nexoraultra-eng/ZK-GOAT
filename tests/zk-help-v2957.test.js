"use strict";

// v2.9.57: _help <command> details restore the Author
// and Version lines dropped in v2.9.55. ZK Zihad's
// 16:27 +06 screenshot of the live v2.9.56 details:
// "Author koi 😒 bolci na sob thik thakbe" — where is
// Author; all old fields must stay. Author sits after
// Aliases, Version right after Author, both before
// Usage, each with one emoji. A field is omitted only
// when truly absent (missing/empty/whitespace).
// Everything else from v2.9.56 stays: short box, first
// usage line only, no links, list unchanged.
//
// Run: node --test tests/zk-help-v2957.test.js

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

test("details: Author and Version restored after Aliases, before Usage", async () => {
  const commands = new Map([
    ["sing", mk("sing", "media", {
      aliases: ["sg"],
      version: "1.1",
      countDown: 10,
      description: { en: "Search and download a song from YouTube as MP3" },
      guide: { en: "{pn} <song name> — send the best matching song directly" }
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
    "│ 🔢 Version: 1.1",
    "│ ✍️ Usage: _sing <song name> — send the best matching song directly",
    "│ 👤 Role: Everyone",
    "│ ⏱️ Cooldown: 10s",
    "╰─ Category: media"
  ].join("\n"));
});

test("details: Author/Version omitted only when truly absent", async () => {
  const commands = new Map([
    ["noauthor", mk("noauthor", "info", { author: undefined })],
    ["noversion", mk("noversion", "info", { version: "" })],
    ["blank", mk("blank", "info", { author: "  ", version: undefined })],
    ["neither", {
      config: {
        name: "neither",
        category: "info",
        role: 0,
        description: "Legacy config without author/version",
        guide: "{pn} go",
        aliases: []
      }
    }]
  ]);
  const help = loadHelp(commands);

  const noauthor = await runHelp(help, ["noauthor"]);
  assert.doesNotMatch(noauthor, /Author:/);
  assert.match(noauthor, /│ 🔢 Version: 1\.0/);

  const noversion = await runHelp(help, ["noversion"]);
  assert.match(noversion, /│ ✒️ Author: ZK Zihad/);
  assert.doesNotMatch(noversion, /Version:/);

  const blank = await runHelp(help, ["blank"]);
  assert.doesNotMatch(blank, /Author:|Version:/);

  const neither = await runHelp(help, ["neither"]);
  assert.doesNotMatch(neither, /Author:|Version:/);
  assert.match(neither, /│ ✍️ Usage: _neither go/);
});

test("details: author/version values are trimmed, numeric version renders", async () => {
  const commands = new Map([
    ["trimmed", mk("trimmed", "info", { author: "  ZK Zihad  ", version: 2 })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["trimmed"]);
  assert.match(text, /│ ✒️ Author: ZK Zihad\n/);
  assert.match(text, /│ 🔢 Version: 2\n/);
});

test("details: real sing and goatstore configs show Author + Version, still no links", async () => {
  const sing = require(path.join(FORK, "scripts/cmds/sing.js"));
  const goatstore = require(path.join(FORK, "scripts/cmds/goatstore.js"));
  const commands = new Map([["sing", sing], ["goatstore", goatstore]]);
  const help = loadHelp(commands);

  const singText = await runHelp(help, ["sing"]);
  assert.match(singText, /│ 🔤 Aliases: sg\n│ ✒️ Author: ZK Zihad\n│ 🔢 Version: 1\.1\n│ ✍️ Usage: _sing <song name>/);
  assert.doesNotMatch(singText, /http/i);
  assert.doesNotMatch(singText, /Example:/);
  assert.equal(singText.split("\n").length, 10);

  const storeText = await runHelp(help, ["goatstore"]);
  assert.match(storeText, /│ 🔤 Aliases: gs, cmdstore\n│ ✒️ Author: ZK Zihad\n│ 🔢 Version: 2\.3\n│ ✍️ Usage: _goatstore — short menu/);
  assert.doesNotMatch(storeText, /http/i);
});

test("list: full _help list unchanged (no emoji fields incl. Author/Version emojis)", async () => {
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
