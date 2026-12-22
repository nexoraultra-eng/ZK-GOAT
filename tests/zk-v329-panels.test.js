"use strict";

/**
 * ZK Bot v3.2.9 — _settings + _config panels, _boxinfo,
 * _listbox, _join, _gcadmin (user orders 2026-12-22
 * 08:51–08:54 +06: "Jeno sob kisu kaj Kore" — every menu
 * item must actually work, proven end to end with mocks).
 * Run: node --test tests/zk-v329-panels.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

// --- global scaffolding the commands read ---
global.GoatBot = {
  config: {
    prefix: "_",
    nickNameBot: "ZK Bot💀",
    language: "en",
    adminBot: ["61591196174982"]
  },
  onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-test-config.json" };

const settings = require("../scripts/cmds/settings.js");
const configCmd = require("../scripts/cmds/config.js");
const boxinfo = require("../scripts/cmds/boxinfo.js");
const listbox = require("../scripts/cmds/listbox.js");
const join = require("../scripts/cmds/join.js");
const gcadmin = require("../scripts/cmds/gcadmin.js");

const writtenConfigs = [];
settings._test.setDeps({
  writeConfig(cfg) { writtenConfigs.push(structuredClone(cfg)); },
  findUid: async () => "123456789012345",
  catalogTotal: async () => 4516,
  sleep: async () => {}
});
configCmd._test.setDeps({ sleep: async () => {} });

let msgSeq = 0;
function makeCtx(overrides = {}) {
  const replies = [];
  const reactions = [];
  const calls = [];
  const threadStore = new Map();
  const ctx = {
    role: 2,
    args: [],
    event: {
      threadID: "4752447851652499",
      senderID: "61591196174982",
      messageID: "req1",
      isGroup: true,
      body: "",
      mentions: {}
    },
    message: {
      reply: async (text) => {
        replies.push(String(text));
        return { messageID: `m${++msgSeq}` };
      },
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    api: {
      getCurrentUserID: () => "61597770214321",
      sendMessage: async (text, tid) => { calls.push(["sendMessage", text, tid]); return { messageID: "s1" }; },
      changeThreadEmoji: async (emoji, tid) => { calls.push(["changeThreadEmoji", emoji, tid]); },
      setTitle: async (name, tid) => { calls.push(["setTitle", name, tid]); },
      changeNickname: async (nick, tid, uid) => { calls.push(["changeNickname", nick, tid, uid]); },
      handleMessageRequest: async (tid, accept) => { calls.push(["handleMessageRequest", tid, accept]); },
      changeAdminStatus: async (tid, uid, admin) => { calls.push(["changeAdminStatus", tid, uid, admin]); },
      getThreadList: async (limit, ts, tags) => {
        calls.push(["getThreadList", tags]);
        if (tags.includes("PENDING")) return [
          { threadID: "111", name: "Pending Group", isGroup: true, unreadCount: 1 },
          { threadID: "222", name: "Pending Person", isGroup: false, unreadCount: 1 }
        ];
        return [
          { threadID: "333", name: "Group A", isGroup: true, unreadCount: 2 },
          { threadID: "444", name: "Group B", isGroup: true, unreadCount: 0 },
          { threadID: "555", name: "Person C", isGroup: false, unreadCount: 3 }
        ];
      }
    },
    threadsData: {
      get: async (tid) => threadStore.get(String(tid)) || {
        threadID: String(tid),
        threadName: "THIR 13 EN GHOSTS",
        emoji: "🔥",
        adminIDs: ["61591196174982", "61597770214321"],
        members: [
          { userID: "61591196174982", name: "Admin", inGroup: true },
          { userID: "61597770214321", name: "ZK Bot💀", inGroup: true },
          { userID: "999", name: "Member", inGroup: true }
        ],
        data: {},
        banned: {},
        isGroup: true
      },
      set: async (tid, value, p) => { calls.push(["threadsData.set", tid, value, p]); },
      getAll: async () => [
        {
          threadID: "4752447851652499", threadName: "THIR 13 EN GHOSTS", isGroup: true,
          emoji: "🔥", adminIDs: ["61591196174982"],
          members: [{ userID: "61597770214321", inGroup: true }, { userID: "999", inGroup: true }],
          data: {}, banned: {}
        },
        {
          threadID: "666", threadName: "Banned Group", isGroup: true,
          adminIDs: [], members: [{ userID: "61597770214321", inGroup: true }],
          data: {}, banned: { status: true, reason: "spam", date: "22/12/2026" }
        }
      ]
    },
    usersData: {
      getName: async (uid) => `User ${uid}`,
      getAll: async () => [
        { userID: "777", name: "Bad User", banned: { status: true, reason: "spam", date: "22/12/2026" } },
        { userID: "888", name: "Good User", banned: {} }
      ],
      set: async (uid, value) => { calls.push(["usersData.set", uid, value]); }
    },
    ...overrides
  };
  ctx._replies = replies;
  ctx._reactions = reactions;
  ctx._calls = calls;
  return ctx;
}

// Drive a panel: open it, then reply with each body in order,
// always replying to the latest registered panel message.
async function drive(cmd, ctx, bodies) {
  await cmd.onStart(ctx);
  for (const body of bodies) {
    const entries = [...global.GoatBot.onReply.values()];
    const Reply = entries[entries.length - 1];
    assert.ok(Reply, "panel registered an onReply");
    await cmd.onReply({
      ...ctx,
      event: { ...ctx.event, body, messageID: `r${++msgSeq}` },
      Reply
    });
  }
  return ctx;
}

function resetConfig() {
  global.GoatBot.config = {
    prefix: "_",
    nickNameBot: "ZK Bot💀",
    language: "en",
    adminBot: ["61591196174982"]
  };
  global.GoatBot.onReply.clear();
  writtenConfigs.length = 0;
}

test("menus: settings 14 items, config only working items, excluded absent", () => {
  const s = settings._test.panel.menuText();
  for (const label of ["Prefix", "Bot name", "Admin list", "Language", "Auto-restart",
    "Check updates", "Banned users list", "Banned groups list",
    "Send announcement to all groups", "Find UID by username",
    "Find group ID by name", "Change group emoji", "Change group name", "View group info"])
    assert.ok(s.includes(label), `settings menu has ${label}`);
  assert.equal(settings._test.items.length, 14);

  const c = configCmd._test.panel.menuText();
  assert.equal(configCmd._test.items.length, 4);
  for (const dead of ["bio", "Block", "friend", "avatar", "post", "spam", "Log out", "notes"])
    assert.ok(!c.toLowerCase().includes(dead.toLowerCase()), `config menu must not show ${dead}`);
});

test("admin gate: member cannot open panels or drive replies", async () => {
  resetConfig();
  const member = makeCtx({ role: 0 });
  await settings.onStart(member);
  await configCmd.onStart(member);
  await listbox.onStart(member);
  await join.onStart(member);
  assert.equal(member._replies.length, 0);

  const admin = makeCtx();
  await settings.onStart(admin);
  const Reply = [...global.GoatBot.onReply.values()].pop();
  const intruder = makeCtx({ role: 0 });
  intruder.event = { ...intruder.event, senderID: "999", body: "1" };
  await settings.onReply({ ...intruder, Reply });
  assert.equal(intruder._replies.length, 0, "member reply to menu is silent");
});

test("settings [1] prefix: group change persists, global writes config, reset works", async () => {
  resetConfig();
  let ctx = await drive(settings, makeCtx(), ["1", "!"]);
  assert.ok(ctx._calls.some((c) => c[0] === "threadsData.set" && c[2] === "!" && c[3] === "data.prefix"));
  assert.match(ctx._replies.at(-1), /Group prefix: !/);

  ctx = await drive(settings, makeCtx(), ["1", "# -g"]);
  assert.equal(global.GoatBot.config.prefix, "#");
  assert.ok(writtenConfigs.length >= 1, "global prefix written to config");
  resetConfig();

  ctx = await drive(settings, makeCtx(), ["1", "reset"]);
  assert.ok(ctx._calls.some((c) => c[0] === "threadsData.set" && c[2] === null && c[3] === "data.prefix"));
});

test("settings [2] bot name + [3] admin add/remove + [4] language", async () => {
  resetConfig();
  let ctx = await drive(settings, makeCtx(), ["2", "ZK Bot X"]);
  assert.equal(global.GoatBot.config.nickNameBot, "ZK Bot X");
  assert.ok(writtenConfigs.length >= 1);

  ctx = await drive(settings, makeCtx(), ["3", "add 12345678901"]);
  assert.ok(global.GoatBot.config.adminBot.includes("12345678901"));
  ctx = await drive(settings, makeCtx(), ["3", "remove 12345678901"]);
  assert.ok(!global.GoatBot.config.adminBot.includes("12345678901"));
  ctx = await drive(settings, makeCtx(), ["3", "remove 61591196174982"]);
  assert.ok(global.GoatBot.config.adminBot.includes("61591196174982"), "self/last admin protected");

  ctx = await drive(settings, makeCtx(), ["4", "en"]);
  assert.equal(global.GoatBot.config.language, "en");
  assert.ok(ctx._calls.some((c) => c[0] === "threadsData.set" && c[3] === "data.lang"));
  ctx = await drive(settings, makeCtx(), ["4", "bn"]);
  assert.deepEqual(ctx._reactions, ["❌"], "unsupported language fails honestly");
});

test("settings [5] auto-restart shows OFF and cannot be enabled", async () => {
  resetConfig();
  const ctx = await drive(settings, makeCtx(), ["5"]);
  assert.match(ctx._replies.at(-1), /Auto-restart: OFF/);
  const before = structuredClone(global.GoatBot.config);
  const Reply = [...global.GoatBot.onReply.values()].pop();
  await settings.onReply({ ...ctx, event: { ...ctx.event, body: "on" }, Reply });
  assert.deepEqual(global.GoatBot.config, before, "no config change from trying to enable");
  assert.equal(writtenConfigs.length, 0);
});

test("settings [6] updates, [7]/[8] ban lists unban by number", async () => {
  resetConfig();
  let ctx = await drive(settings, makeCtx(), ["6"]);
  assert.match(ctx._replies.at(-1), /ZK Bot v3\.4\.5/);
  assert.match(ctx._replies.at(-1), /GoatStore commands: 4516/);

  ctx = await drive(settings, makeCtx(), ["7", "1"]);
  assert.ok(ctx._calls.some((c) => c[0] === "usersData.set" && c[1] === "777"));
  assert.match(ctx._replies.at(-1), /Unbanned: Bad User/);

  ctx = await drive(settings, makeCtx(), ["8", "1"]);
  assert.ok(ctx._calls.some((c) => c[0] === "threadsData.set" && c[1] === "666"));
  assert.match(ctx._replies.at(-1), /Unbanned group: Banned Group/);
});

test("settings [9] announcement needs confirm, then sends paced to groups", async () => {
  resetConfig();
  let ctx = await drive(settings, makeCtx(), ["9", "Hello all", "no"]);
  assert.equal(ctx._calls.filter((c) => c[0] === "sendMessage").length, 0, "cancel sends nothing");

  ctx = await drive(settings, makeCtx(), ["9", "Hello all", "yes"]);
  const sends = ctx._calls.filter((c) => c[0] === "sendMessage");
  assert.equal(sends.length, 2, "both bot groups receive it");
  assert.match(ctx._replies.at(-1), /sent to 2 group/);
});

test("settings [10] find UID, [11] find group, [12] emoji, [13] name, [14] info", async () => {
  resetConfig();
  let ctx = await drive(settings, makeCtx(), ["10", "someuser"]);
  assert.match(ctx._replies.at(-1), /UID: 123456789012345/);

  ctx = await drive(settings, makeCtx(), ["11", "thir"]);
  assert.match(ctx._replies.at(-1), /THIR 13 EN GHOSTS/);
  assert.match(ctx._replies.at(-1), /4752447851652499/);

  ctx = await drive(settings, makeCtx(), ["12", "❤️"]);
  assert.ok(ctx._calls.some((c) => c[0] === "changeThreadEmoji" && c[1] === "❤️"));

  ctx = await drive(settings, makeCtx(), ["13", "New Group Name"]);
  assert.ok(ctx._calls.some((c) => c[0] === "setTitle" && c[1] === "New Group Name"));

  ctx = await drive(settings, makeCtx(), ["14"]);
  // v3.4.0 tree-box design (user screenshot 09:24 +06).
  assert.match(ctx._replies.at(-1), /╭─× Group Info ×─╮/);
  assert.match(ctx._replies.at(-1), /Name: THIR 13 EN GHOSTS/);
  assert.match(ctx._replies.at(-1), /👥 Members: 3/);
  assert.match(ctx._replies.at(-1), /Emoji: 🔥/);
});

test("config [1] nicknames all groups, [2] pending approve/reject, [3] unread, [4] send by ID", async () => {
  resetConfig();
  let ctx = await drive(configCmd, makeCtx(), ["1", "ZK Bot💀"]);
  const nicks = ctx._calls.filter((c) => c[0] === "changeNickname");
  assert.equal(nicks.length, 2, "both inbox groups, not the person thread");
  assert.ok(nicks.every((c) => c[3] === "61597770214321"));

  ctx = await drive(configCmd, makeCtx(), ["2", "1"]);
  assert.ok(ctx._calls.some((c) => c[0] === "handleMessageRequest" && c[1] === "111" && c[2] === true));
  ctx = await drive(configCmd, makeCtx(), ["2", "reject 2"]);
  assert.ok(ctx._calls.some((c) => c[0] === "handleMessageRequest" && c[2] === false));

  ctx = await drive(configCmd, makeCtx(), ["3"]);
  assert.match(ctx._replies.at(-1), /Group A — 2 unread/);
  assert.match(ctx._replies.at(-1), /Person C — 3 unread/);
  assert.ok(!ctx._replies.at(-1).includes("Group B"), "read threads not listed");

  ctx = await drive(configCmd, makeCtx(), ["4", "12345678901 | Hello there"]);
  assert.ok(ctx._calls.some((c) => c[0] === "sendMessage" && c[1] === "Hello there" && c[2] === "12345678901"));
  ctx = await drive(configCmd, makeCtx(), ["4", "bad format"]);
  assert.deepEqual(ctx._reactions, ["❌"]);
});

test("boxinfo + listbox number flow + join accept", async () => {
  resetConfig();
  const ctx = makeCtx();
  await boxinfo.onStart(ctx);
  assert.match(ctx._replies.at(-1), /♡ ZK Bot💀/);
  assert.match(ctx._replies.at(-1), /Name: THIR 13 EN GHOSTS/);
  assert.match(ctx._replies.at(-1), /Group id: 4752447851652499/);

  // v3.4.0: select → submenu → [1] box info.
  const lb = await drive(listbox, makeCtx(), ["1", "1"]);
  assert.match(lb._replies[0], /1\. THIR 13 EN GHOSTS — 2 members/);
  assert.match(lb._replies.at(-1), /Group id: 4752447851652499/);

  // v3.4.0: pending invites moved to _join pending.
  const jn = await drive(join, makeCtx({ args: ["pending"] }), ["1"]);
  assert.match(jn._replies[0], /Pending Group/);
  assert.ok(!jn._replies[0].includes("Pending Person"), "only group invites listed");
  assert.ok(jn._calls.some((c) => c[0] === "handleMessageRequest" && c[1] === "111" && c[2] === true));
  assert.match(jn._replies.at(-1), /Joined: Pending Group/);
});

test("gcadmin list/add/remove, gate, bot-not-admin, failure ❌", async () => {
  resetConfig();
  let ctx = makeCtx({ args: ["list"] });
  await gcadmin.onStart(ctx);
  assert.match(ctx._replies.at(-1), /Group admins \(2\)/);
  assert.match(ctx._replies.at(-1), /61591196174982/);

  ctx = makeCtx({ args: ["add", "999000111222"] });
  await gcadmin.onStart(ctx);
  assert.ok(ctx._calls.some((c) => c[0] === "changeAdminStatus" && c[2] === "999000111222" && c[3] === true));

  ctx = makeCtx({ args: ["remove"], });
  ctx.event = { ...ctx.event, mentions: { "61591196174982": "@Admin" } };
  await gcadmin.onStart(ctx);
  assert.ok(ctx._calls.some((c) => c[0] === "changeAdminStatus" && c[3] === false));

  // Member gate: silent.
  ctx = makeCtx({ role: 0 });
  ctx.event = { ...ctx.event, senderID: "999" };
  await gcadmin.onStart(ctx);
  assert.equal(ctx._replies.length, 0);

  // Group admin (role 1) may run it.
  ctx = makeCtx({ role: 1, args: ["add", "999000111222"] });
  await gcadmin.onStart(ctx);
  assert.ok(ctx._calls.some((c) => c[0] === "changeAdminStatus"));

  // FCA failure: ❌ only, no success text.
  ctx = makeCtx({ args: ["add", "999000111222"] });
  ctx.api = { ...ctx.api, changeAdminStatus: async () => { throw new Error("nope"); } };
  await gcadmin.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r.includes("✅")));
});

test("version pins: 3.4.0, 358 commands, help categories exist", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.4.5");
  const readme = fs.readFileSync(path.join(FORK, "README.md"), "utf8");
  assert.match(readme, /Bot-v3\.4\.5/);
  assert.match(readme, /Commands-358/);
  const cmds = fs.readdirSync(path.join(FORK, "scripts/cmds")).filter((f) => f.endsWith(".js"));
  assert.equal(cmds.length, 358, "97 + settings/config/boxinfo/listbox/join/gcadmin/acp/flux/aiimage/aichat");
  for (const name of ["settings", "config", "boxinfo", "listbox", "join", "gcadmin"]) {
    const cmd = require(path.join(FORK, "scripts/cmds", `${name}.js`));
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.ok(cmd.config.category, `${name} has a help category`);
    assert.ok(cmd.config.description.en, `${name} has help text`);
  }
});
