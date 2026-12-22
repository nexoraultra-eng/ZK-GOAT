"use strict";

/**
 * ZK Bot v2.9.24 — help list (redesigned v2.9.64).
 *
 * Covers: one box per category with names joined by " • ",
 * the 34-character mobile width cap, one-message output
 * with every command present, full list for every role
 * (v2.9.40), and the real command set fitting the cap.
 *
 * Run: node --test tests/zk-help-v2924.test.js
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
    ["guard", mk("guard", "owner", { role: 2 })]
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

function assertTokenPresent(text, name) {
  assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `missing ${name}`);
}

function assertWidthCap(text) {
  for (const line of text.split("\n")) {
    assert.ok(line.length <= 34, `line exceeds 34 chars (${line.length}): ${line}`);
  }
}

test("formatCategoryBox joins names with • inside one category box", () => {
  const help = loadHelp(fakeCommands());
  assert.equal(help._test.MAX_HELP_LINE_WIDTH, 34);
  assert.equal(
    help._test.formatCategoryBox("FUN", ["quote", "fact", "joke", "meme"]),
    ["╭─『 FUN 』", "│ fact • joke • meme • quote", "╰─◇"].join("\n")
  );
  assert.equal(
    help._test.formatCategoryBox("DOWNLOAD", ["ytb", "tiktok"]),
    ["╭─『 DOWNLOAD 』", "│ tiktok • ytb", "╰─◇"].join("\n")
  );
});

test("formatCategoryBox wraps flowing names inside the width cap", () => {
  const help = loadHelp(fakeCommands());
  const box = help._test.formatCategoryBox("BOX CHAT", [
    "all",
    "antichangeinfobox",
    "autosetname",
    "badwords"
  ]);
  const lines = box.split("\n");
  assert.equal(lines[0], "╭─『 BOX CHAT 』");
  assert.equal(lines[lines.length - 1], "╰─◇");
  for (const line of lines) assert.ok(line.length <= 34, line);
  assert.match(box, /all • antichangeinfobox/);
  assert.match(box, /autosetname • badwords/);

  const split = help._test.formatCategoryBox("X", [
    "abcdefghijklmnop",
    "qrstuvwxyzabcdef"
  ]);
  assert.deepEqual(split.split("\n"), [
    "╭─『 X 』",
    "│ abcdefghijklmnop",
    "│ qrstuvwxyzabcdef",
    "╰─◇"
  ]);
});

test("help list is category boxes, full for every role, and one message", async () => {
  const commands = fakeCommands();
  const help = loadHelp(commands);
  // v2.9.40: role 0 sees the full list, admin commands too.
  const text = await runHelp(help, 0);

  assert.match(text, /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇\n\n╭─『 DOWNLOAD 』\n│ tiktok • ytb\n╰─◇/);
  assert.match(text, /╭─『 FUN 』\n│ emojimix • fact • joke • meme\n│ quote • sticker\n╰─◇/);
  assert.match(text, /╭─『 INFO 』\n│ namaz • ping • uptime\n╰─◇/);
  assert.match(text, /╭─『 OWNER 』\n│ guard\n╰─◇/);
  assert.match(text, /│ Prefix: _ • Commands: 12\n/);
  assertWidthCap(text);

  for (const name of commands.keys()) assertTokenPresent(text, name);

  const adminText = await runHelp(help, 2);
  assert.equal(adminText, text); // identical full list for admins
  assertWidthCap(adminText);
});

test("help list contains every real command and fits the width cap", async () => {
  global.utils = { getPrefix: () => "_" };
  global.GoatBot = { commands: new Map(), aliases: new Map() };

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
  assert.match(text, new RegExp(`Prefix: _ • Commands: ${commands.size}\\n`));
  assertWidthCap(text);
});
