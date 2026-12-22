"use strict";

// v2.9.55: _help <command> details restyled as a simple
// emoji box (ZK Zihad: "help file details info gula emoji
// moto shadiye Koro simple moto"). One emoji line per
// field, empty fields omitted, aliases show "—" when none.
// The full two-column _help list is unchanged: compact,
// centered headers, no blank lines, no emoji fields.
//
// Run: node --test tests/zk-help-v2955.test.js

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
  // v3.4.2: bare list is two pages (_help + _help2), one
  // message each; join both pages for assertions.
  const bodies = args.length ? ["_help"] : ["_help", "_help2"];
  for (const body of bodies) {
    await help.onStart({
      message: { reply: async (payload) => { replies.push(payload); return { messageID: "h1" }; } },
      args,
      event: { threadID: "123", body },
      role
    });
  }
  assert.equal(replies.length, bodies.length);
  return replies.join("\n");
}

test("details: exact emoji render for a full config", async () => {
  const commands = new Map([
    ["sing", mk("sing", "media", {
      aliases: ["sg"],
      countDown: 5,
      description: { en: "Download a full song" },
      guide: { en: "{pn} <song name>" }
    })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["sing"]);
  assert.equal(text, [
    "╭─「 sing 」",
    "│ 📌 Name: sing",
    "│ 📝 About: Download a full song",
    "│ 🔤 Aliases: sg",
    "│ ✒️ Author: ZK Zihad",
    "│ 🔢 Version: 1.0",
    "│ ✍️ Usage: _sing <song name>",
    "│ 👤 Role: Everyone",
    "│ ⏱️ Cooldown: 5s",
    "╰─ Category: media"
  ].join("\n"));
});

test("details: role labels for 0/1/2 and unknown roles", async () => {
  const help = loadHelp(new Map());
  const { roleLabel } = help._test;
  assert.equal(roleLabel(0), "Everyone");
  assert.equal(roleLabel(1), "Group admin");
  assert.equal(roleLabel(2), "Bot admin");
  assert.equal(roleLabel(7), "Role 7");

  const commands = new Map([
    ["kick", mk("kick", "group", { role: 1 })],
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
  const loaded = loadHelp(commands);
  assert.match(await runHelp(loaded, ["kick"]), /│ 👤 Role: Group admin/);
  assert.match(await runHelp(loaded, ["guard"]), /│ 👤 Role: Bot admin/);
});

test("details: no aliases shows a dash, several aliases join with commas", async () => {
  const commands = new Map([
    ["ping", mk("ping", "info")],
    ["music", mk("music", "media", { aliases: ["ms", "musicsticker"] })]
  ]);
  const help = loadHelp(commands);
  assert.match(await runHelp(help, ["ping"]), /│ 🔤 Aliases: —/);
  assert.match(await runHelp(help, ["music"]), /│ 🔤 Aliases: ms, musicsticker/);
});

test("details: multi-line guide shows only the first usage line (v2.9.56)", async () => {
  const commands = new Map([
    ["ytb", mk("ytb", "media", {
      guide: { en: "{pn} <query>\n{pn} -v <query>\n{pn} -a <query>" }
    })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["ytb"]);
  assert.match(text, /│ ✍️ Usage: _ytb <query>\n│ 👤 Role: Everyone/);
  assert.doesNotMatch(text, /-v <query>|-a <query>/);
});

test("details: empty About and Usage are omitted, category falls back to other", async () => {
  const commands = new Map([
    ["bare", mk("bare", undefined, { description: { en: "" }, guide: { en: "" } })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["bare"]);
  assert.equal(text, [
    "╭─「 bare 」",
    "│ 📌 Name: bare",
    "│ 🔤 Aliases: —",
    "│ ✒️ Author: ZK Zihad",
    "│ 🔢 Version: 1.0",
    "│ 👤 Role: Everyone",
    "│ ⏱️ Cooldown: 3s",
    "╰─ Category: other"
  ].join("\n"));
  assert.doesNotMatch(text, /About:|Usage:/);
});

test("details: string description/guide and missing cooldown still render", async () => {
  const commands = new Map([
    ["old", {
      config: {
        name: "old",
        category: "info",
        role: 0,
        description: "Legacy string description",
        guide: "{pn} go",
        aliases: ["o"]
      }
    }]
  ]);
  const help = loadHelp(commands, new Map([["o", "old"]]));
  const text = await runHelp(help, ["o"]); // via alias
  assert.match(text, /│ 📝 About: Legacy string description/);
  assert.match(text, /│ ✍️ Usage: _old go/);
  assert.match(text, /│ ⏱️ Cooldown: 1s/);
});

test("details: no old tree-box glyphs remain", async () => {
  const commands = new Map([["ping", mk("ping", "info")]]);
  const help = loadHelp(commands);
  const text = await runHelp(help, ["ping"]);
  assert.doesNotMatch(text, /NAME ⬤|INFO ⬡|USAGE ⬡|┌|├|└/);
  assert.doesNotMatch(text, /Description:/);
  // v2.9.57: Author/Version are back, in emoji form.
  assert.match(text, /│ ✒️ Author: ZK Zihad/);
  assert.match(text, /│ 🔢 Version: 1\.0/);
});

test("list: full _help list is category boxes (no emoji fields)", async () => {
  const commands = new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["guard", mk("guard", "owner", { role: 2 })]
  ]);
  const help = loadHelp(commands);
  const text = await runHelp(help, []);
  assert.match(text, /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇\n\n╭─『 INFO 』\n│ ping\n╰─◇/);
  assert.match(text, /╭─『 OWNER 』\n│ guard\n╰─◇/);
  assert.match(text, /Prefix: _ • Commands: 3\n/);
  assert.doesNotMatch(text, /📌|📝|🔤|✒️|🔢|✍️|👤|⏱️/);
});

test("details: unknown command reply is unchanged", async () => {
  const help = loadHelp(new Map());
  const text = await runHelp(help, ["zzz"]);
  assert.match(text, /❌ Command "zzz" not found\./);
});
