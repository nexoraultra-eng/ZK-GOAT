"use strict";

/**
 * ZK Bot v3.4.2 — help pages (user order 2026-12-22
 * 10:17 +06): with 358 commands _help sent two
 * messages; now _help = page 1 only, _help2 = page 2,
 * same design (ZK BOT header, one box per category),
 * page footers pointing at each other. help2 is an
 * alias of help, so LOADED count is unchanged by it.
 * Run: node --test tests/zk-v342-help-pages.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const HELP_PATH = path.join(FORK, "scripts/cmds/help.js");

function loadHelp(commands, aliases = new Map(), prefix = "_") {
  global.utils = { getPrefix: () => prefix };
  global.GoatBot = { commands, aliases };
  delete require.cache[require.resolve(HELP_PATH)];
  return require(HELP_PATH);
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

async function runHelp(help, body, args = [], role = 0) {
  const replies = [];
  await help.onStart({
    message: {
      reply: async (payload) => {
        replies.push(payload);
        return { messageID: `help-${replies.length}` };
      }
    },
    args,
    event: { threadID: "123", body },
    role
  });
  return replies;
}

function listedNames(page) {
  const names = [];
  for (const line of page.split("\n")) {
    if (line.startsWith("│ ") && !line.includes("Prefix:"))
      names.push(...line.slice(2).split(" • "));
  }
  return names;
}

function realCommands() {
  global.GoatBot = {
    commands: new Map(),
    aliases: new Map(),
    config: { prefix: "_", adminBot: [] },
    configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
    onReply: new Map()
  };
  global.utils = { getPrefix: () => "_" };
  global.client = {};
  global.db = { allThreadData: [], allUserData: [] };
  const commands = new Map();
  const cmdsDir = path.join(FORK, "scripts/cmds");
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
  return commands;
}

test("help2 is an alias of help (no extra LOADED command)", () => {
  const help = loadHelp(new Map());
  assert.equal(help.config.name, "help");
  assert.deepEqual(help.config.aliases, ["help2"]);
});

test("_help sends page 1 only (one message) with footer", async () => {
  const commands = realCommands();
  const help = loadHelp(commands);
  const replies = await runHelp(help, "_help");
  assert.equal(replies.length, 1, "one message only");
  assert.match(replies[0], /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇/);
  assert.match(replies[0], /\n\nPage 1\/2 — type _help2$/);
  assert.ok(replies[0].length <= help._test.MAX_HELP_MESSAGE_CHARS,
    `page 1 fits one message: ${replies[0].length}`);
});

test("_help2 sends page 2 only with footer", async () => {
  const commands = realCommands();
  const help = loadHelp(commands);
  const replies = await runHelp(help, "_help2");
  assert.equal(replies.length, 1, "one message only");
  assert.match(replies[0], /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇/);
  assert.match(replies[0], /\n\nPage 2\/2 — type _help$/);
  assert.ok(replies[0].length <= help._test.MAX_HELP_MESSAGE_CHARS,
    `page 2 fits one message: ${replies[0].length}`);
});

test("every command appears across the two pages exactly once", async () => {
  const commands = realCommands();
  const help = loadHelp(commands);
  const page1 = (await runHelp(help, "_help"))[0];
  const page2 = (await runHelp(help, "_help2"))[0];
  const listed = [...listedNames(page1), ...listedNames(page2)];
  assert.equal(listed.length, commands.size, "no command missing or duplicated");
  assert.deepEqual([...listed].sort(), [...commands.keys()].sort());
  // design unchanged: one box per category across pages
  const cats = new Set([...commands.values()]
    .map(cmd => (cmd.config.category || "OTHER").toUpperCase()));
  for (const cat of cats)
    assert.ok(`${page1}\n${page2}`.includes(`╭─『 ${cat} 』`), `missing box ${cat}`);
  for (const line of `${page1}\n${page2}`.split("\n"))
    assert.ok(line.length <= 34, `line exceeds 34 chars: ${line}`);
});

test("pages split categories evenly by size", () => {
  const help = loadHelp(new Map());
  const categories = {};
  for (let c = 0; c < 20; c++)
    categories[`CAT${String(c).padStart(2, "0")}`] =
      Array.from({ length: 8 }, (_, i) => `cmd${c}x${i}`);
  const pages = help._test.buildHelpPages(categories, "_");
  assert.equal(pages.length, 2);
  const diff = Math.abs(pages[0].length - pages[1].length);
  assert.ok(diff < 300, `pages even: ${pages[0].length} vs ${pages[1].length}`);
});

test("thread prefix used in footers; bare help2 works (noprefix)", async () => {
  const commands = new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
  const help = loadHelp(commands, new Map(), "!");
  const page1 = (await runHelp(help, "!help"))[0];
  assert.match(page1, /Page 1\/2 — type !help2$/);
  const page2 = (await runHelp(help, "help2"))[0];
  assert.match(page2, /Page 2\/2 — type !help$/);
});

test("_help <command> detail unchanged", async () => {
  const commands = new Map([
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
  const help = loadHelp(commands);
  const replies = await runHelp(help, "_help guard", ["guard"]);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /^╭─「 guard 」\n│ 📌 Name: guard/);
  assert.match(replies[0], /│ ✒️ Author: ZK Zihad/);
  assert.match(replies[0], /│ 🔢 Version: 1\.0/);
  assert.doesNotMatch(replies[0], /Page \d\/2/);
});
