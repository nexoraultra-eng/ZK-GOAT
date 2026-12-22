"use strict";

// v2.9.40: help shows the FULL command list to everyone
// (ZK Zihad's call: admins saw everything, members saw a
// reduced list — now both see all commands). Execution
// role checks are unchanged: an admin-only command still
// refuses a member when run; help only lists/describes.
// Also pins the v2.9.40 command removals (avt, effect,
// aniwallpaper, sticker) out of the registry and help.
//
// Run: node --test tests/zk-help-v2940.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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

function fakeCommands() {
  return new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["kick", mk("kick", "group", { role: 1 })],
    ["guard", mk("guard", "owner", { role: 2 })],
    ["wl", mk("wl", "owner", { role: 2 })]
  ]);
}

async function runHelp(help, args, role) {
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

test("help list: role 0 sees admin commands too (full list)", async () => {
  const help = loadHelp(fakeCommands());
  const text = await runHelp(help, [], 0);
  assert.match(text, /╭─『 OWNER 』\n│ guard • wl\n╰─◇/);
  assert.match(text, /╭─『 GROUP 』\n│ kick\n╰─◇/);
  assert.match(text, /Prefix: _ • Commands: 5\n/);
});

test("help list: members and admins get the identical full list", async () => {
  const help = loadHelp(fakeCommands());
  const member = await runHelp(help, [], 0);
  const groupAdmin = await runHelp(help, [], 1);
  const botAdmin = await runHelp(help, [], 2);
  assert.equal(member, groupAdmin);
  assert.equal(member, botAdmin);
});

test("help details: role 0 can view an admin command's details", async () => {
  const help = loadHelp(fakeCommands());
  const text = await runHelp(help, ["guard"], 0);
  assert.match(text, /^╭─「 guard 」\n│ 📌 Name: guard/);
  assert.match(text, /│ 👤 Role: Bot admin/);
  assert.match(text, /│ 📝 About: guard description/);
});

function loadRealCommands() {
  if (!global.utils) global.utils = {};
  const cmdsDir = path.join(FORK, "scripts/cmds");
  const commands = new Map();
  const aliases = new Map();
  for (const file of fs.readdirSync(cmdsDir)) {
    if (!file.endsWith(".js")) continue;
    let mod;
    try {
      mod = require(path.join(cmdsDir, file));
    } catch (_) {
      continue;
    }
    if (!mod?.config?.name) continue;
    const name = String(mod.config.name).toLowerCase();
    commands.set(name, mod);
    for (const alias of mod.config.aliases || [])
      aliases.set(String(alias).toLowerCase(), name);
  }
  return { commands, aliases };
}

test("removed commands are absent from the registry and help", async () => {
  const { commands, aliases } = loadRealCommands();
  assert.ok(commands.size >= 70, `expected most commands to load, got ${commands.size}`);

  // v2.9.99: _effect restored (native text effects
  // live-proven 2026-12-21; "shudu native gula
  // thakbe"). avt/aniwallpaper/sticker stay removed,
  // and the DiceBear avatar command is gone too.
  for (const gone of ["avt", "aniwallpaper", "sticker", "avatar"])
    assert.ok(!commands.has(gone), `${gone} must not load`);
  assert.ok(commands.has("effect"), "effect must load (restored v2.9.99)");
  for (const goneAlias of ["avatarfx", "texteffect", "aniwall", "animewallpaper", "waifu", "stk"])
    assert.ok(!aliases.has(goneAlias), `alias ${goneAlias} must not resolve`);

  const help = loadHelp(commands, aliases);
  const text = await runHelp(help, [], 0);
  for (const gone of ["avt", "aniwallpaper", "sticker"])
    assert.doesNotMatch(text, new RegExp(`(^|\\s)${gone}(\\s|$)`, "m"), `help must not list ${gone}`);
  assert.match(text, /(^|\s)effect(\s|$)/m, "help must list effect");

  const missing = await runHelp(help, ["avt"], 0);
  assert.match(missing, /❌ Command "avt" not found\./);
});

test("real help list: role 0 gets every command, admin ones included", async () => {
  const { commands, aliases } = loadRealCommands();
  const help = loadHelp(commands, aliases);
  const text = await runHelp(help, [], 0);
  for (const name of commands.keys())
    assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `help list missing ${name}`);
  assert.match(text, new RegExp(`Prefix: _ • Commands: ${commands.size}\\n`));

  // Execution gates unchanged: admin commands keep their
  // role in config, so the handler still refuses members.
  assert.equal(commands.get("guard").config.role, 2);
});
