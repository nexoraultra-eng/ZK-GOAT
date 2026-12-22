"use strict";

/**
 * ZK Bot v2.9.31 — help list (redesigned v2.9.64).
 *
 * The list is one box per category: a "╭─『 CATEGORY 』"
 * header, the names flowing joined with " • ", and a
 * "╰─◇" footer. Boxes are separated by exactly one blank
 * line; inside a box there are no blank lines, and the
 * header touches its first name line.
 *
 * Run: node --test tests/zk-help-v2931.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const HELP_PATH = path.join(FORK, "scripts/cmds/help.js");

function loadHelp(commands, aliases = new Map()) {
  global.utils = { getPrefix: () => "_" };
  global.GoatBot = { commands, aliases };
  delete require.cache[require.resolve(HELP_PATH)];
  return require(HELP_PATH);
}

function fakeCommands() {
  const mk = (name, category, extra = {}) => ({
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
  });
  return new Map([
    ["tiktok", mk("tiktok", "download")],
    ["emojimix", mk("emojimix", "fun")],
    ["fact", mk("fact", "fun")],
    ["joke", mk("joke", "fun")],
    ["meme", mk("meme", "fun")],
    ["namaz", mk("namaz", "info")],
    ["ping", mk("ping", "info")],
    ["uptime", mk("uptime", "info")],
    ["lyrics", mk("lyrics", "media")],
    ["sing", mk("sing", "media")],
    ["video", mk("video", "media")],
    ["weather", mk("weather", "other")]
  ]);
}

async function runHelp(help, role = 0) {
  const replies = [];
  // v3.4.2: _help = page 1, _help2 = page 2, one
  // message each; join both pages for assertions.
  for (const body of ["_help", "_help2"]) {
    await help.onStart({
      message: {
        reply: async (payload) => {
          replies.push(payload);
          return { messageID: "help-1" };
        }
      },
      args: [],
      event: { threadID: "123", body },
      role
    });
  }
  assert.equal(replies.length, 2, "v3.4.2: one message per help page");
  return replies.join("\n");
}

// v2.9.64 box design: exactly one blank line BETWEEN boxes
// (and before the total), never inside a box, never doubled.
function assertBoxSpacing(text) {
  assert.ok(!text.includes("\n\n\n"), "no doubled blank lines");
  assert.ok(!text.startsWith("\n") && !text.endsWith("\n"), "no blank line at the edges");
  for (const chunk of text.split("\n\n")) {
    assert.ok(chunk.trim().length > 0, "empty chunk between blank lines");
    for (const line of chunk.split("\n")) {
      assert.ok(line.trim().length > 0, `blank line inside a box: ${JSON.stringify(line)}`);
    }
  }
}

test("box header is one line naming the category", () => {
  const help = loadHelp(fakeCommands());
  const { formatCategoryBox, MAX_HELP_LINE_WIDTH } = help._test;

  assert.equal(MAX_HELP_LINE_WIDTH, 34);
  for (const cat of ["INFO", "MEDIA", "OTHER", "DOWNLOAD", "CONTACTS ADMIN", "FUN"]) {
    const box = formatCategoryBox(cat, ["ping"]);
    const header = box.split("\n")[0];
    assert.equal(header, `╭─『 ${cat} 』`, `box header: ${header}`);
    assert.ok(header.length <= MAX_HELP_LINE_WIDTH, `header inside the cap: ${header}`);
  }
});

test("help output: boxes separated by one blank line, headers touch their names", async () => {
  const help = loadHelp(fakeCommands());
  const text = await runHelp(help, 2);
  assertBoxSpacing(text);

  const lines = text.split("\n");
  let headers = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("╭─『")) continue;
    headers++;
    assert.match(lines[i], /^╭─『 [A-Z ]+ 』$/, `box header: ${lines[i]}`);
    assert.ok(lines[i + 1] && lines[i + 1].startsWith("│ "), `no gap under header: ${lines[i]}`);
  }
  assert.ok(headers >= 5, `expected several category boxes, got ${headers}`);
  assert.match(text, /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇\n\n╭─『 DOWNLOAD 』\n│ tiktok\n╰─◇/);
  assert.match(text, /│ Prefix: _ • Commands: 12\n/);
});

test("real command set: category boxes, capped lines, total", async () => {
  const cmdsDir = path.join(FORK, "scripts/cmds");
  const commands = new Map();
  for (const file of fs.readdirSync(cmdsDir)) {
    if (!file.endsWith(".js")) continue;
    let mod;
    try {
      mod = require(path.join(cmdsDir, file));
    } catch (_) {
      continue;
    }
    if (!mod?.config?.name) continue;
    commands.set(String(mod.config.name).toLowerCase(), mod);
  }
  assert.ok(commands.size >= 70, `expected most commands to load, got ${commands.size}`);

  const help = loadHelp(commands);
  const text = await runHelp(help, 2);
  assertBoxSpacing(text);
  assert.match(text, new RegExp(`Prefix: _ • Commands: ${commands.size}\\n`));

  const lines = text.split("\n");
  let headers = 0;
  let footers = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    assert.ok(line.length <= 34, `line exceeds 34 chars: ${line}`);
    if (line.startsWith("╭─『")) {
      headers++;
      assert.match(line, /^╭─『 .+ 』$/, `box header: ${line}`);
      assert.ok(lines[i + 1] && lines[i + 1].startsWith("│ "), `no gap under header: ${line}`);
    }
    if (line === "╰─◇") footers++;
  }
  assert.ok(headers >= 5, `expected several category boxes, got ${headers}`);
  assert.equal(footers, headers + 2, "every box closes with ╰─◇ (header box on both pages, v3.4.2)");
});
