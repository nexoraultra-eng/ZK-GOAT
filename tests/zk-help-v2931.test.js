"use strict";

/**
 * ZK Bot v2.9.31 — help: no blank lines, one-line headers.
 *
 * The live screenshot showed blank-looking spacer lines
 * between categories: the dash-heavy 34-char headers wrapped
 * in Messenger onto a second visual line. Headers are now
 * one continuous 28-char line (dashes + label + dashes,
 * no gaps), followed immediately by command rows, and the
 * output contains no empty lines at all.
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
  await help.onStart({
    message: {
      reply: async (payload) => {
        replies.push(payload);
        return { messageID: "help-1" };
      }
    },
    args: [],
    event: { threadID: "123" },
    role
  });
  assert.equal(replies.length, 1, "help list must be one message");
  return replies[0];
}

function assertNoBlankLines(text) {
  assert.ok(!text.includes("\n\n"), "output must not contain blank lines");
  for (const line of text.split("\n")) {
    assert.ok(line.trim().length > 0, `blank line in help output: ${JSON.stringify(line)}`);
  }
}

test("header is one continuous merged line, centered, no gaps", () => {
  const help = loadHelp(fakeCommands());
  const { formatCategoryHeader, HEADER_WIDTH, MAX_HELP_LINE_WIDTH } = help._test;

  assert.equal(HEADER_WIDTH, 28);
  assert.ok(HEADER_WIDTH < MAX_HELP_LINE_WIDTH, "header narrower than rows so Messenger never wraps it");

  for (const cat of ["INFO", "MEDIA", "OTHER", "DOWNLOAD", "CONTACTS ADMIN", "FUN"]) {
    const header = formatCategoryHeader(cat);
    // single line: no newline, no double spaces, dashes merged with the label
    assert.ok(!header.includes("\n"), `header must be one line: ${header}`);
    assert.ok(!header.includes("  "), `header must have no gaps: ${header}`);
    const match = header.match(/^├(─+) ([A-Z ]+) ⬡ (─+)$/);
    assert.ok(match, `continuous header shape: ${header}`);
    assert.equal(match[2], cat);
    assert.equal(header.length, HEADER_WIDTH, `header fills its width: ${header}`);
    assert.ok(Math.abs(match[1].length - match[3].length) <= 1, `label centered: ${header}`);
  }

  assert.equal(formatCategoryHeader("INFO"), `├${"─".repeat(9)} INFO ⬡ ${"─".repeat(10)}`);
});

test("help output has no blank lines and headers touch their rows", async () => {
  const help = loadHelp(fakeCommands());
  const text = await runHelp(help, 2);
  assertNoBlankLines(text);

  const lines = text.split("\n");
  let headers = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("├")) continue;
    headers++;
    // header is one continuous line and the very next line is a command row
    assert.match(lines[i], /^├─+ .+ ⬡ ─+$/, `continuous header: ${lines[i]}`);
    assert.ok(lines[i + 1] && lines[i + 1].startsWith("│ "), `no gap under header: ${lines[i]}`);
  }
  assert.ok(headers >= 5, `expected several category headers, got ${headers}`);
  assert.match(text, /^╭─「 ZK Bot Help 」\n├/);
  assert.match(text, /╰─ Total: 12 commands$/);
});

test("real command set: no blank lines, continuous headers, uniform columns", async () => {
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
  assertNoBlankLines(text);
  assert.match(text, new RegExp(`╰─ Total: ${commands.size} commands$`));

  const longest = Math.max(...[...commands.keys()].map(name => name.length));
  const expectedStart = 2 + Math.min(longest + 2, 34 - 3);
  const lines = text.split("\n");
  let pairedRows = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    assert.ok(line.length <= 34, `line exceeds 34 chars: ${line}`);
    if (line.startsWith("├")) {
      assert.equal(line.length, 28, `header one continuous line: ${line}`);
      assert.match(line, /^├─+ .+ ⬡ ─+$/, `continuous header: ${line}`);
      assert.ok(lines[i + 1] && lines[i + 1].startsWith("│ "), `no gap under header: ${line}`);
    }
    const row = line.match(/^│ (\S+)(\s+)(\S+)$/);
    if (row) {
      pairedRows++;
      assert.equal(2 + row[1].length + row[2].length, expectedStart, `right column ragged: ${line}`);
    }
  }
  assert.ok(pairedRows >= 20, `expected many paired rows, got ${pairedRows}`);
});
