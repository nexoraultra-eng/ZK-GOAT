"use strict";

/**
 * ZK Bot v3.4.0 — _listbox add/out + _join refinement
 * (user orders 2026-12-22 09:20 + 09:21 +06).
 * _listbox: every GC the bot is in; reply a number to
 * select (submenu box info / out / GC admins), "add" for
 * pending invites (reply number accepts), "out <number>"
 * to leave with a confirm step.
 * _join: bot's GCs with ✅ where the admin already is a
 * member; reply a number and the bot adds the admin.
 * "_join pending" keeps the pending-invite flow.
 * Admin-only, failure ❌ only, never fake success.
 * Run: node --test tests/zk-v331-listbox.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const ADMIN = "61591196174982";
const BOT = "61597770214321";

global.GoatBot = {
  config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: [ADMIN] },
  onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-test-config.json" };

const listbox = require("../scripts/cmds/listbox.js");
const join = require("../scripts/cmds/join.js");
const { createActions } = require("../fb-chat-api/fca-zk/actions.js");

const GROUPS = [
  {
    threadID: "4752447851652499", threadName: "THIR 13 EN GHOSTS", isGroup: true,
    emoji: "🔥", adminIDs: [ADMIN, BOT],
    members: [
      { userID: ADMIN, name: "Admin", inGroup: true },
      { userID: BOT, name: "ZK Bot💀", inGroup: true },
      { userID: "999", name: "Member", inGroup: true }
    ],
    data: {}, banned: {}
  },
  {
    threadID: "666", threadName: "Other Group", isGroup: true,
    adminIDs: ["888"],
    members: [
      { userID: BOT, name: "ZK Bot💀", inGroup: true },
      { userID: "888", name: "Owner", inGroup: true }
    ],
    data: {}, banned: {}
  },
  { // bot not a member → never listed
    threadID: "777", threadName: "No Bot Group", isGroup: true,
    adminIDs: [], members: [{ userID: "888", inGroup: true }], data: {}, banned: {}
  },
  { // not a group → never listed
    threadID: "888", threadName: "Person", isGroup: false,
    adminIDs: [], members: [{ userID: BOT, inGroup: true }], data: {}, banned: {}
  }
];

let msgSeq = 0;
function makeCtx(overrides = {}) {
  const replies = [];
  const reactions = [];
  const calls = [];
  const ctx = {
    role: 2,
    args: [],
    event: {
      threadID: "4752447851652499",
      senderID: ADMIN,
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
      getCurrentUserID: () => BOT,
      leaveThread: async (tid) => { calls.push(["leaveThread", tid]); },
      addUserToGroup: async (uid, tid) => { calls.push(["addUserToGroup", uid, tid]); },
      handleMessageRequest: async (tid, accept) => { calls.push(["handleMessageRequest", tid, accept]); },
      getThreadList: async (limit, ts, tags) => {
        calls.push(["getThreadList", tags]);
        return [
          { threadID: "111", name: "Pending Group", isGroup: true },
          { threadID: "222", name: "Pending Person", isGroup: false }
        ];
      }
    },
    threadsData: {
      get: async (tid) => GROUPS.find((g) => g.threadID === String(tid)) || {
        threadID: String(tid), threadName: "Unknown", adminIDs: [], members: [], data: {}, banned: {}
      },
      getAll: async () => GROUPS
    },
    usersData: { getName: async (uid) => `User ${uid}` },
    ...overrides
  };
  ctx._replies = replies;
  ctx._reactions = reactions;
  ctx._calls = calls;
  return ctx;
}

async function drive(cmd, ctx, bodies) {
  await cmd.onStart(ctx);
  for (const body of bodies) {
    const Reply = [...global.GoatBot.onReply.values()].pop();
    assert.ok(Reply, "panel registered an onReply");
    await cmd.onReply({
      ...ctx,
      event: { ...ctx.event, body, messageID: `r${++msgSeq}` },
      Reply
    });
  }
  return ctx;
}

function reset() { global.GoatBot.onReply.clear(); }

// ---------- _listbox ----------

test("listbox: list render with add/out footer, bot groups only", async () => {
  reset();
  assert.equal(listbox.config.role, 2);
  const ctx = await drive(listbox, makeCtx(), []);
  assert.match(ctx._replies[0], /Groups \(2\)/);
  assert.match(ctx._replies[0], /1\. THIR 13 EN GHOSTS — 3 members/);
  assert.match(ctx._replies[0], /2\. Other Group — 2 members/);
  assert.ok(!ctx._replies[0].includes("No Bot Group"));
  assert.match(ctx._replies[0], /Reply "add"/);
  assert.match(ctx._replies[0], /Reply "out <number>"/);
});

test("listbox: select number → submenu → [1] box info, [3] GC admins", async () => {
  reset();
  let ctx = await drive(listbox, makeCtx(), ["1"]);
  assert.match(ctx._replies.at(-1), /\[1\] Box info/);
  assert.match(ctx._replies.at(-1), /\[2\] Out \(leave group\)/);
  assert.match(ctx._replies.at(-1), /\[3\] GC admins list/);

  ctx = await drive(listbox, makeCtx(), ["1", "1"]);
  assert.match(ctx._replies.at(-1), /Name: THIR 13 EN GHOSTS/);
  assert.match(ctx._replies.at(-1), /Group id: 4752447851652499/);

  ctx = await drive(listbox, makeCtx(), ["1", "3"]);
  assert.match(ctx._replies.at(-1), /Group admins \(2\)/);
  assert.match(ctx._replies.at(-1), new RegExp(ADMIN));

  ctx = await drive(listbox, makeCtx(), ["9"]);
  assert.deepEqual(ctx._reactions, ["❌"], "bad number fails honestly");
});

test("listbox: out <number> confirm leaves, cancel does not", async () => {
  reset();
  let ctx = await drive(listbox, makeCtx(), ["out 2", "yes"]);
  assert.deepEqual(ctx._calls, [["leaveThread", "666"]]);
  assert.match(ctx._replies.at(-1), /✅ Left group: Other Group/);

  ctx = await drive(listbox, makeCtx(), ["out 1", "no"]);
  assert.equal(ctx._calls.length, 0, "cancel leaves nothing");
  assert.match(ctx._replies.at(-1), /Cancelled/);

  // Submenu [2] Out goes through the same confirm.
  ctx = await drive(listbox, makeCtx(), ["2", "2", "yes"]);
  assert.deepEqual(ctx._calls, [["leaveThread", "666"]]);
});

test("listbox: add → pending invites → reply number accepts", async () => {
  reset();
  const ctx = await drive(listbox, makeCtx(), ["add", "1"]);
  assert.match(ctx._replies[1], /Pending group invites \(1\)/);
  assert.match(ctx._replies[1], /1\. Pending Group/);
  assert.ok(ctx._calls.some((c) => c[0] === "handleMessageRequest" && c[1] === "111" && c[2] === true));
  assert.match(ctx._replies.at(-1), /✅ Joined: Pending Group/);
});

test("listbox: leave failure throws, no fake ✅", async () => {
  reset();
  const ctx = makeCtx();
  ctx.api = { ...ctx.api, leaveThread: async () => { throw new Error("no permission"); } };
  await assert.rejects(drive(listbox, ctx, ["out 2", "yes"]));
  assert.ok(!ctx._replies.some((r) => r.includes("✅ Left")));
});

// ---------- _join ----------

test("join: list marks ✅ joined and (not joined)", async () => {
  reset();
  assert.equal(join.config.role, 2);
  const ctx = await drive(join, makeCtx(), []);
  assert.match(ctx._replies[0], /1\. THIR 13 EN GHOSTS — 3 members ✅/);
  assert.match(ctx._replies[0], /2\. Other Group — 2 members \(not joined\)/);
  assert.ok(!ctx._replies[0].includes("No Bot Group"));
});

test("join: reply number adds the admin (right UID + thread)", async () => {
  reset();
  const ctx = await drive(join, makeCtx(), ["2"]);
  assert.deepEqual(ctx._calls, [["addUserToGroup", ADMIN, "666"]]);
  assert.match(ctx._replies.at(-1), /✅ Added you to: Other Group/);
});

test("join: already-joined number is info only, no add call", async () => {
  reset();
  const ctx = await drive(join, makeCtx(), ["1"]);
  assert.equal(ctx._calls.length, 0);
  assert.match(ctx._replies.at(-1), /✅ Already in: THIR 13 EN GHOSTS/);
});

test("join: _join pending and reply \"pending\" keep invite flow", async () => {
  reset();
  let ctx = await drive(join, makeCtx({ args: ["pending"] }), ["1"]);
  assert.match(ctx._replies[0], /Pending Group/);
  assert.ok(ctx._calls.some((c) => c[0] === "handleMessageRequest" && c[1] === "111" && c[2] === true));
  assert.match(ctx._replies.at(-1), /✅ Joined: Pending Group/);

  ctx = await drive(join, makeCtx(), ["pending", "1"]);
  assert.ok(ctx._calls.some((c) => c[0] === "handleMessageRequest" && c[2] === true));
});

test("join: add failure throws, no fake ✅", async () => {
  reset();
  const ctx = makeCtx();
  ctx.api = { ...ctx.api, addUserToGroup: async () => { throw new Error("no permission"); } };
  await assert.rejects(drive(join, ctx, ["2"]));
  assert.ok(!ctx._replies.some((r) => r.includes("✅ Added")));
});

test("admin gate: member/thread-admin silence, intruder reply ignored", async () => {
  reset();
  for (const role of [0, 1]) {
    const member = makeCtx({ role });
    await listbox.onStart(member);
    await join.onStart(member);
    assert.equal(member._replies.length, 0);
  }
  const admin = makeCtx();
  await join.onStart(admin);
  const Reply = [...global.GoatBot.onReply.values()].pop();
  const intruder = makeCtx({ role: 0 });
  intruder.event = { ...intruder.event, senderID: "999", body: "2" };
  await join.onReply({ ...intruder, Reply });
  assert.equal(intruder._calls.length, 0, "intruder cannot add anyone");
});

// ---------- FCA ZK wire ----------

function makeActions(httpOverrides = {}) {
  const posts = [];
  const session = {
    userID: BOT,
    getCurrentUserID: () => BOT,
    fbDtsg: "dtsg-test",
    lsd: "lsd-test"
  };
  const http = {
    buildCommonForm: (extra) => ({ __user: BOT, fb_dtsg: "dtsg-test", ...(extra || {}) }),
    parseFacebookJson: (text) => JSON.parse(String(text).replace(/^for\(;;\);/, "")),
    postForm: async (url, form) => {
      posts.push([url, form]);
      return { status: 200, text: 'for(;;);{"payload":{}}' };
    },
    ...httpOverrides
  };
  return { actions: createActions(session, http, null, null), posts };
}

test("FCA ZK leaveThread/addUserToGroup: wire + honest failure", async () => {
  const { actions, posts } = makeActions();
  await actions.leaveThread("666");
  assert.equal(posts[0][0], "https://www.facebook.com/ajax/mercury/remove_participant.php");
  assert.equal(posts[0][1].thread_fbid, "666");
  assert.equal(posts[0][1].participant_id, BOT, "leave removes self");

  await actions.addUserToGroup(ADMIN, "666");
  assert.equal(posts[1][0], "https://www.facebook.com/ajax/mercury/add_participants.php");
  assert.equal(posts[1][1].thread_fbid, "666");
  assert.equal(posts[1][1]["participant_ids[0]"], ADMIN);

  // Non-JSON 200 (login/checkpoint HTML) is failure, not success.
  const bad = makeActions({
    postForm: async () => ({ status: 200, text: "<html>login</html>" })
  });
  await assert.rejects(bad.actions.leaveThread("666"));
  await assert.rejects(bad.actions.addUserToGroup(ADMIN, "666"));
  await assert.rejects(bad.actions.removeUserFromGroup("999", "666"));

  // Facebook error payload surfaces with its code.
  const fbErr = makeActions({
    postForm: async () => ({
      status: 200,
      text: 'for(;;);{"error":1357004,"errorDescription":"Not logged in"}'
    })
  });
  await assert.rejects(fbErr.actions.leaveThread("666"), /1357004|Not logged in/);
});

test("v3.4.0: version pins, LOADED expect 358", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(FORK, "package.json"), "utf8"));
  assert.equal(pkg.version, "3.4.4");
  const readme = fs.readFileSync(path.join(FORK, "README.md"), "utf8");
  assert.ok(readme.includes("Bot-v3.4.4"), "README version badge");
  assert.ok(readme.includes("Commands-358"), "README commands badge");
  const changelog = fs.readFileSync(path.join(FORK, "docs/CHANGELOG.md"), "utf8");
  assert.ok(changelog.includes("v3.4.0"), "CHANGELOG entry");
  const cmdFiles = fs.readdirSync(path.join(FORK, "scripts/cmds"))
    .filter((f) => f.endsWith(".js"));
  assert.equal(cmdFiles.length, 358, "LOADED expect 358");
  assert.equal(listbox.config.version, "1.1");
  assert.equal(join.config.version, "1.2");
});

// ---------- boxinfo design (screenshot 09:24 +06) ----------

const { formatGroupInfo, groupInfoText } = require("../scripts/cmds/assets/zkGroupInfo.js");
const boxinfo = require("../scripts/cmds/boxinfo.js");

test("boxinfo: tree-box design, every field real", async () => {
  const data = {
    threadName: "THIR 13 EN GHOSTS",
    approvalMode: false,
    emoji: "🔥",
    adminIDs: [ADMIN, BOT],
    members: [
      { userID: ADMIN, name: "Admin", gender: "MALE", count: 10, inGroup: true },
      { userID: BOT, name: "ZK Bot💀", count: 5, inGroup: true },
      { userID: "999", name: "Girl", gender: "FEMALE", count: 7, inGroup: true },
      { userID: "555", name: "Gone", gender: "MALE", count: 99, inGroup: false }
    ],
    data: { msgCountDaily: { date: "2026-12-22", total: 42 } }
  };
  const text = formatGroupInfo(data, "4752447851652499", {
    adminNames: ["Admin", "ZK Bot💀"]
  });
  assert.equal(text, [
    "╭─× Group Info ×─╮",
    "♡ ZK Bot💀",
    "Name: THIR 13 EN GHOSTS",
    "Group id: 4752447851652499",
    "Approval: 🔴 Turned OFF",
    "Emoji: 🔥",
    "👥 Members: 3",
    "♂️ Male: 1",
    "♀️ Female: 1",
    "👑 admins (2):",
    "• Admin",
    "• ZK Bot💀",
    "💬 Total Message: 42 msgs",
    "╰─× ×─╯"
  ].join("\n"));

  const on = formatGroupInfo({ ...data, approvalMode: true }, "1", {});
  assert.match(on, /Approval: 🟢 Turned ON/);

  // No msgcount data → recorded member counts; unknown
  // gender counted in neither; missing fields show —.
  const bare = formatGroupInfo({
    threadName: "X", adminIDs: [],
    members: [{ userID: "9", count: 3, inGroup: true }], data: {}
  }, "123", {});
  assert.match(bare, /Approval: —/);
  assert.match(bare, /Emoji: —/);
  assert.match(bare, /♂️ Male: —/);
  assert.match(bare, /♀️ Female: —/);
  assert.match(bare, /👑 admins \(0\):/);
  assert.match(bare, /💬 Total Message: 3 msgs/);

  const empty = formatGroupInfo({
    threadName: "X", adminIDs: [],
    members: [{ userID: "9", inGroup: true }], data: {}
  }, "123", {});
  assert.match(empty, /💬 Total Message: —/);
});

test("boxinfo command + groupInfoText resolve admin names", async () => {
  reset();
  const ctx = makeCtx();
  await boxinfo.onStart(ctx);
  assert.match(ctx._replies.at(-1), /╭─× Group Info ×─╮/);
  assert.match(ctx._replies.at(-1), /• Admin/);
  assert.match(ctx._replies.at(-1), /• ZK Bot💀/);
  const text = await groupInfoText(makeCtx(), "666");
  assert.match(text, /Name: Other Group/);
  assert.match(text, /• Owner/);
});
