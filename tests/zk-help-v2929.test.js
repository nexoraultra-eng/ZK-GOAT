"use strict";

/**
 * ZK Bot v2.9.29 — help list (redesigned v2.9.64).
 *
 * Covers: one box per category (『 CATEGORY 』 header,
 * names joined with " • ", ╰─◇ footer), the 34-character
 * width cap, and every real command present.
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

test("formatCategoryBox header names the category in 『 』", () => {
  const help = loadHelp(fakeCommands());
  const { formatCategoryBox } = help._test;

  for (const cat of ["INFO", "MEDIA", "OTHER", "DOWNLOAD", "CONTACTS ADMIN", "FUN"]) {
    const box = formatCategoryBox(cat, ["ping"]);
    assert.equal(box.split("\n")[0], `╭─『 ${cat} 』`, `box header: ${box}`);
    assert.equal(box.split("\n").pop(), "╰─◇", `box footer: ${box}`);
  }
});

test("formatCategoryBox flows names with • and wraps at the cap", () => {
  const help = loadHelp(fakeCommands());
  const box = help._test.formatCategoryBox("FUN", ["fact", "joke", "meme", "quote"]);
  assert.deepEqual(box.split("\n"), [
    "╭─『 FUN 』",
    "│ fact • joke • meme • quote",
    "╰─◇"
  ]);
  for (const line of box.split("\n")) assert.ok(line.length <= 34, line);
});

test("help list: one box per category, names joined with •", async () => {
  const commands = fakeCommands();
  const help = loadHelp(commands);
  const text = await runHelp(help, 2);

  const boxes = text.split("\n\n");
  // v3.4.2: two pages joined with one newline — the
  // page-1 footer and page-2 header share a block
  // (2 headers, 4 category boxes, 2 footers = 7 blocks)
  assert.equal(boxes.length, 7, text);
  assert.equal(boxes[0], "╭─「 ZK BOT 」\n│ Prefix: _ • Commands: 13\n╰─◇");
  for (const box of boxes) {
    if (box.startsWith("Page ")) continue; // footer (+ page-2 header when joined)
    assert.match(box, /^╭─[『「] [A-Z ]+ [』」]\n│ [\s\S]+\n╰─◇$/, `box shape: ${box}`);
  }
  assert.match(text, /╭─『 OWNER 』\n│ antichangeinfobox • guard\n╰─◇/);
  assert.doesNotMatch(text, /Total commands:/);
  assertWidthCap(text);
  for (const name of commands.keys()) assertTokenPresent(text, name);
});

test("help list contains every real command in category boxes", async () => {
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

  // every category of the real set gets its own box
  const cats = new Set([...commands.values()].map(cmd => (cmd.config.category || "OTHER").toUpperCase()));
  for (const cat of cats) {
    assert.ok(text.includes(`╭─『 ${cat} 』`), `missing box for ${cat}`);
  }
  const footers = text.split("\n").filter(line => line === "╰─◇").length;
  assert.equal(footers, cats.size + 2, "one ╰─◇ footer per category box + ZK BOT header on both pages (v3.4.2)");
});
