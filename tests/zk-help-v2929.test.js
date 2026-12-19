"use strict";

/**
 * ZK Bot v2.9.29 — help polish: centered category headers
 * and one uniform two-column width across all categories.
 *
 * Covers: header centering (label in the middle, dashes on
 * both sides, one continuous 28-char line), the global column width
 * (longest name overall + 2, capped), the right column
 * starting at the same position in every category, the
 * 34-character width cap, and every real command present.
 *
 * Run: node --test tests/zk-help-v2929.test.js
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
    ["ytb", mk("ytb", "download")],
    ["emojimix", mk("emojimix", "fun")],
    ["fact", mk("fact", "fun")],
    ["joke", mk("joke", "fun")],
    ["meme", mk("meme", "fun")],
    ["quote", mk("quote", "fun")],
    ["sticker", mk("sticker", "fun")],
    ["namaz", mk("namaz", "info")],
    ["ping", mk("ping", "info")],
    ["uptime", mk("uptime", "info")],
    ["antichangeinfobox", mk("antichangeinfobox", "owner", { role: 2 })],
    ["guard", mk("guard", "owner", { role: 2 })]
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

function assertTokenPresent(text, name) {
  assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `missing ${name}`);
}

function assertWidthCap(text) {
  for (const line of text.split("\n")) {
    assert.ok(line.length <= 34, `line exceeds 34 chars (${line.length}): ${line}`);
  }
}

test("formatCategoryHeader centers the label with dashes on both sides", () => {
  const help = loadHelp(fakeCommands());
  const { formatCategoryHeader, HEADER_WIDTH } = help._test;

  for (const cat of ["INFO", "MEDIA", "OTHER", "DOWNLOAD", "CONTACTS ADMIN", "FUN"]) {
    const header = formatCategoryHeader(cat);
    assert.equal(header.length, HEADER_WIDTH, `header must be one continuous line: ${header}`);
    const match = header.match(/^├(─+) ([A-Z ]+) ⬡ (─+)$/);
    assert.ok(match, `header shape: ${header}`);
    assert.equal(match[2], cat);
    const left = match[1].length;
    const right = match[3].length;
    assert.ok(Math.abs(left - right) <= 1, `label not centered (${left} vs ${right}): ${header}`);
    assert.ok(left >= 1 && right >= 1, `dashes on both sides: ${header}`);
  }

  // exact sample: INFO label sits in the middle of the 28-char line
  assert.equal(
    formatCategoryHeader("INFO"),
    `├${"─".repeat(9)} INFO ⬡ ${"─".repeat(10)}`
  );
});

test("computeColumnWidth is longest name overall + 2, capped to the box", () => {
  const help = loadHelp(fakeCommands());
  const { computeColumnWidth } = help._test;
  assert.equal(computeColumnWidth(["fact", "emojimix", "tiktok"]), 10); // 8 + 2
  assert.equal(computeColumnWidth(["antichangeinfobox", "all"]), 19); // 17 + 2
  assert.equal(computeColumnWidth([]), 2);
  assert.ok(computeColumnWidth(["x".repeat(60)]) <= 34 - 3);
});

test("formatCategoryRows pads to the shared column width when given one", () => {
  const help = loadHelp(fakeCommands());
  const rows = help._test.formatCategoryRows(["fact", "joke", "meme", "quote"], 19);
  assert.deepEqual(rows, [
    `│ ${"fact".padEnd(19)}joke`,
    `│ ${"meme".padEnd(19)}quote`
  ]);
  for (const row of rows) assert.ok(row.length <= 34, row);
});

test("help list: right column starts at the same position in every category", async () => {
  const commands = fakeCommands();
  const help = loadHelp(commands);
  const text = await runHelp(help, 2);

  // global width from the longest name overall (antichangeinfobox = 17)
  const expectedStart = 2 + 19; // "│ " + column width
  let pairedRows = 0;
  for (const line of text.split("\n")) {
    const match = line.match(/^│ (\S+)(\s+)(\S+)$/);
    if (!match) continue;
    pairedRows++;
    assert.equal(
      2 + match[1].length + match[2].length,
      expectedStart,
      `right column ragged in line: ${line}`
    );
  }
  assert.ok(pairedRows >= 5, `expected several paired rows, got ${pairedRows}`);

  // headers centered, tree borders and total kept
  for (const line of text.split("\n")) {
    if (line.startsWith("├")) assert.equal(line.length, 28, line);
  }
  assert.match(text, /^╭─「 ZK Bot Help 」/);
  assert.match(text, /╰─ Total: 13 commands$/);
  assertWidthCap(text);
  for (const name of commands.keys()) assertTokenPresent(text, name);
});

test("help list contains every real command, centered headers, uniform columns", async () => {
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
  for (const name of commands.keys()) assertTokenPresent(text, name);
  assert.match(text, new RegExp(`╰─ Total: ${commands.size} commands$`));
  assertWidthCap(text);

  const longest = Math.max(...[...commands.keys()].map(name => name.length));
  const expectedStart = 2 + Math.min(longest + 2, 34 - 3);
  let pairedRows = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("├")) {
      assert.equal(line.length, 28, `header must be one continuous line: ${line}`);
      const match = line.match(/^├(─+) .+ ⬡ (─+)$/);
      assert.ok(match, `header shape: ${line}`);
      assert.ok(Math.abs(match[1].length - match[2].length) <= 1, `header not centered: ${line}`);
    }
    const row = line.match(/^│ (\S+)(\s+)(\S+)$/);
    if (row) {
      pairedRows++;
      assert.equal(2 + row[1].length + row[2].length, expectedStart, `right column ragged: ${line}`);
    }
  }
  assert.ok(pairedRows >= 20, `expected many paired rows, got ${pairedRows}`);
});
