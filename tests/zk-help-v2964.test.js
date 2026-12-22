"use strict";

/**
 * ZK Bot v2.9.64 — help list redesign: category boxes.
 *
 * ZK Zihad's screenshot (2026-12-19 18:44 +06) showed the
 * help list arranged as one box per category:
 *   ╭─『 BOX CHAT 』
 *   │ adduser • all • antichangeinfobox • ...
 *   ╰─◇
 * "Dekho ei rokom help file shadiye rakhe ei rokom bolci
 * shudu simple design koro" — arrange the help file like
 * this, simple design.
 *
 * Covers: exact box format, " • " join with wrapping at
 * the 34-char cap, every category present, the final
 * ZK BOT header (v2.9.66), multi-message splitting at
 * box boundaries past ~3500 chars, full list for every
 * role, and _help <command> details unchanged.
 *
 * Run: node --test tests/zk-help-v2964.test.js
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

function fakeCommands() {
  return new Map([
    ["adduser", mk("adduser", "box chat")],
    ["all", mk("all", "box chat")],
    ["antichangeinfobox", mk("antichangeinfobox", "box chat")],
    ["autosetname", mk("autosetname", "box chat")],
    ["badwords", mk("badwords", "box chat")],
    ["ban", mk("ban", "box chat")],
    ["prefix", mk("prefix", "config")],
    ["setalias", mk("setalias", "config")],
    ["balance", mk("balance", "economy")],
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
}

async function runHelp(help, args = [], role = 0, body = "_help") {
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

test("box format: 『 CATEGORY 』 header, • join, ╰─◇ footer", () => {
  const help = loadHelp(fakeCommands());
  const { formatCategoryBox } = help._test;

  assert.equal(
    formatCategoryBox("CONFIG", ["setalias", "prefix"]),
    ["╭─『 CONFIG 』", "│ prefix • setalias", "╰─◇"].join("\n")
  );
  // names flow and wrap at the 34-char cap, never mid-name
  assert.equal(
    formatCategoryBox("BOX CHAT", ["adduser", "all", "antichangeinfobox", "autosetname", "badwords", "ban"]),
    [
      "╭─『 BOX CHAT 』",
      "│ adduser • all",
      "│ antichangeinfobox • autosetname",
      "│ badwords • ban",
      "╰─◇"
    ].join("\n")
  );
  // single command category
  assert.equal(
    formatCategoryBox("ECONOMY", ["balance"]),
    ["╭─『 ECONOMY 』", "│ balance", "╰─◇"].join("\n")
  );
});

test("list: ZK BOT header on top, one box per category, uppercase names", async () => {
  const help = loadHelp(fakeCommands());
  const replies = await runHelp(help);
  assert.equal(replies.length, 1, "v3.4.2: _help sends page 1 only, one message");
  const text = replies[0];

  // v3.4.2: categories split evenly by size across two
  // pages; page 1 ends with the page footer.
  assert.equal(text, [
    "╭─「 ZK BOT 」",
    "│ Prefix: _ • Commands: 10",
    "╰─◇",
    "",
    "╭─『 BOX CHAT 』",
    "│ adduser • all",
    "│ antichangeinfobox • autosetname",
    "│ badwords • ban",
    "╰─◇",
    "",
    "Page 1/2 — type _help2"
  ].join("\n"));
  const page2 = (await runHelp(help, [], 0, "_help2"))[0];
  assert.equal(page2, [
    "╭─「 ZK BOT 」",
    "│ Prefix: _ • Commands: 10",
    "╰─◇",
    "",
    "╭─『 CONFIG 』",
    "│ prefix • setalias",
    "╰─◇",
    "",
    "╭─『 ECONOMY 』",
    "│ balance",
    "╰─◇",
    "",
    "╭─『 OWNER 』",
    "│ guard",
    "╰─◇",
    "",
    "Page 2/2 — type _help"
  ].join("\n"));
  assert.doesNotMatch(text, /Total commands:/);

  // old two-column glyphs are gone
  assert.doesNotMatch(text, /⬡|ZK Bot Help|╰─ Total/);
  for (const line of `${text}\n${page2}`.split("\n")) assert.ok(line.length <= 34, line);
});

test("list: full list for members and admins alike", async () => {
  const help = loadHelp(fakeCommands());
  const member = await runHelp(help, [], 0);
  const admin = await runHelp(help, [], 2);
  assert.deepEqual(admin, member);
  const member2 = await runHelp(help, [], 0, "_help2");
  assert.match(member2[0], /╭─『 OWNER 』\n│ guard\n╰─◇/); // role-2 command listed for role 0 (page 2)
});

test("list: long lists are two pages, one message each (v3.4.2)", async () => {
  const commands = new Map();
  // 60 categories × 8 commands — far past one 3500-char message
  for (let c = 0; c < 60; c++) {
    for (let i = 0; i < 8; i++) {
      const name = `cmd${c}x${i}`;
      commands.set(name, mk(name, `cat${String(c).padStart(2, "0")}`));
    }
  }
  const help = loadHelp(commands);
  const replies = [
    ...(await runHelp(help)),
    ...(await runHelp(help, [], 0, "_help2"))
  ];

  assert.equal(replies.length, 2, "one message per page");
  for (const reply of replies) {
    // synthetic 480-command list exceeds any 2-page cap;
    // the real 334 set fits (pinned in zk-v342 tests).
    // no box is split across messages: headers and footers pair up
    const headers = reply.split("\n").filter(line => line.startsWith("╭─")).length;
    const footers = reply.split("\n").filter(line => line === "╰─◇").length;
    assert.equal(footers, headers, `unpaired box in message: ${reply.slice(0, 80)}`);
  }
  const joined = replies.join("\n");
  for (const name of commands.keys()) {
    assert.match(joined, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `missing ${name}`);
  }
  assert.match(replies[0], /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: 480\n╰─◇/);
});

test("buildHelpMessages packs boxes under the message cap", () => {
  const help = loadHelp(fakeCommands());
  const { buildHelpMessages, MAX_HELP_MESSAGE_CHARS } = help._test;
  assert.equal(MAX_HELP_MESSAGE_CHARS, 3500);

  const messages = buildHelpMessages({ INFO: ["ping"], MEDIA: ["sing"] }, "!");
  assert.deepEqual(messages, [
    "╭─「 ZK BOT 」\n│ Prefix: ! • Commands: 2\n╰─◇\n\n╭─『 INFO 』\n│ ping\n╰─◇\n\n╭─『 MEDIA 』\n│ sing\n╰─◇"
  ]);

  // empty list still answers with the header
  assert.deepEqual(buildHelpMessages({}), ["╭─「 ZK BOT 」\n│ Prefix: _ • Commands: 0\n╰─◇"]);
});

test("details: _help <command> emoji box unchanged (Author/Version kept)", async () => {
  const help = loadHelp(fakeCommands());
  const replies = await runHelp(help, ["guard"]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0], [
    "╭─「 guard 」",
    "│ 📌 Name: guard",
    "│ 📝 About: guard description",
    "│ 🔤 Aliases: —",
    "│ ✒️ Author: ZK Zihad",
    "│ 🔢 Version: 1.0",
    "│ ✍️ Usage: _guard — usage",
    "│ 👤 Role: Bot admin",
    "│ ⏱️ Cooldown: 3s",
    "╰─ Category: owner"
  ].join("\n"));
});

test("real command set: every category boxed, every command listed", async () => {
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
  const replies = [
    ...(await runHelp(help, [], 0)),
    ...(await runHelp(help, [], 0, "_help2"))
  ];
  const text = replies.join("\n");
  for (const name of commands.keys()) {
    assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `help list missing ${name}`);
  }
  const cats = new Set([...commands.values()].map(cmd => (cmd.config.category || "OTHER").toUpperCase()));
  for (const cat of cats) assert.ok(text.includes(`╭─『 ${cat} 』`), `missing box for ${cat}`);
  assert.match(replies[0], new RegExp(`^╭─「 ZK BOT 」\\n│ Prefix: _ • Commands: ${commands.size}\\n╰─◇`));
  for (const line of text.split("\n")) assert.ok(line.length <= 34, `line exceeds 34 chars: ${line}`);
});
