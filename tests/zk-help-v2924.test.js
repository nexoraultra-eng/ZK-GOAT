"use strict";

/**
 * ZK Bot v2.9.24 — compact two-column help list.
 *
 * Covers: two commands per line with category-based padding,
 * the 34-character mobile width cap (including long-name
 * fallbacks), one-message output with every command present,
 * full list for every role (v2.9.40), and the real command set fitting the cap.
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

test("formatCategoryRows pairs two commands with category padding", () => {
  const help = loadHelp(fakeCommands());
  assert.equal(help._test.MAX_HELP_LINE_WIDTH, 34);
  assert.deepEqual(help._test.formatCategoryRows(["quote", "fact", "joke", "meme"]), [
    "│ fact   joke",
    "│ meme   quote"
  ]);
  assert.deepEqual(help._test.formatCategoryRows(["ytb", "tiktok"]), [
    "│ tiktok  ytb"
  ]);
  assert.deepEqual(help._test.formatCategoryRows(["fact", "joke", "meme"]), [
    "│ fact  joke",
    "│ meme"
  ]);
});

test("formatCategoryRows keeps long-name pairs inside the width cap", () => {
  const help = loadHelp(fakeCommands());
  const swapped = help._test.formatCategoryRows([
    "all",
    "antichangeinfobox",
    "autosetname",
    "badwords"
  ]);
  assert.match(swapped[0], /^│ antichangeinfobox\s+all$/);
  for (const line of swapped) assert.ok(line.length <= 34, line);

  const split = help._test.formatCategoryRows([
    "abcdefghijklmnop",
    "qrstuvwxyzabcdef"
  ]);
  assert.deepEqual(split, ["│ abcdefghijklmnop", "│ qrstuvwxyzabcdef"]);
});

test("help list is short, two-column, full for every role, and one message", async () => {
  const commands = fakeCommands();
  const help = loadHelp(commands);
  // v2.9.40: role 0 sees the full list, admin commands too.
  const text = await runHelp(help, 0);

  assert.match(text, /^╭─「 ZK Bot Help 」/);
  assert.match(text, /DOWNLOAD ⬡/);
  assert.match(text, /│ tiktok\s+ytb/);
  assert.match(text, /FUN ⬡/);
  assert.match(text, /│ emojimix\s+fact\n│ joke\s+meme\n│ quote\s+sticker/);
  assert.match(text, /INFO ⬡/);
  assert.match(text, /│ namaz\s+ping\n│ uptime/);
  assert.match(text, /OWNER ⬡ ─+\n│ guard/);
  assert.match(text, /╰─ Total: 12 commands$/);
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
  assert.match(text, new RegExp(`╰─ Total: ${commands.size} commands$`));
  assertWidthCap(text);
});
