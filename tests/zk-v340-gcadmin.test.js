"use strict";
/** _gcadmin self-promote (user order 2026-12-22 09:30 +06):
 * bare _gcadmin by bot admin (role>=2) in a group where the
 * bot is GC admin but he is not -> bot promotes him. */
const test = require("node:test");
const assert = require("node:assert/strict");
global.GoatBot = { config: { prefix: "_", nickNameBot: "ZK Bot💀", adminBot: ["111"] }, onReply: new Map() };
global.utils = { getPrefix: () => "_" };
const gcadmin = require("../scripts/cmds/gcadmin.js");
const BOT = "222", ADMIN = "111", TID = "333";
function makeCtx({ role = 2, senderID = ADMIN, adminIDs = [BOT], failApi = false, args = [] } = {}) {
  const replies = [], reactions = [], calls = [];
  return {
    role, args,
    event: { threadID: TID, senderID, messageID: "m1", isGroup: true, mentions: {} },
    message: { reply: async (t) => { replies.push(String(t)); return { messageID: "r1" }; },
               reaction: async (e) => { reactions.push(e); } },
    api: { getCurrentUserID: () => BOT,
           changeAdminStatus: async (tid, uid, a) => { calls.push([tid, uid, a]); if (failApi) throw new Error("nope"); } },
    threadsData: { get: async () => ({ threadID: TID, adminIDs, members: [] }) },
    usersData: { getName: async (uid) => `User ${uid}` },
    _replies: replies, _reactions: reactions, _calls: calls
  };
}
test("bare _gcadmin: bot admin self-promotes via changeAdminStatus(admin UID)", async () => {
  const ctx = makeCtx();
  await gcadmin.onStart(ctx);
  assert.deepEqual(ctx._calls, [[TID, ADMIN, true]]);
  assert.match(ctx._replies.at(-1), /✅.*group admin/i);
});
test("already GC admin: ✅ already, no API call", async () => {
  const ctx = makeCtx({ adminIDs: [BOT, ADMIN] });
  await gcadmin.onStart(ctx);
  assert.equal(ctx._calls.length, 0);
  assert.match(ctx._replies.at(-1), /✅ Already/);
});
test("member/thread-admin cannot self-promote", async () => {
  let ctx = makeCtx({ role: 0, senderID: "999" });
  await gcadmin.onStart(ctx);
  assert.equal(ctx._calls.length, 0); assert.equal(ctx._replies.length, 0);
  ctx = makeCtx({ role: 1, senderID: "999", adminIDs: [BOT, "999"] });
  await gcadmin.onStart(ctx);
  assert.equal(ctx._calls.length, 0);
  assert.match(ctx._replies.at(-1), /Group admins/);
});
test("bot not GC admin / API failure: ❌ only", async () => {
  let ctx = makeCtx({ adminIDs: [] });
  await gcadmin.onStart(ctx);
  assert.equal(ctx._calls.length, 0); assert.deepEqual(ctx._reactions, ["❌"]); assert.equal(ctx._replies.length, 0);
  ctx = makeCtx({ failApi: true });
  await gcadmin.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r.includes("✅")));
});
test("list/add/remove still work", async () => {
  let ctx = makeCtx({ args: ["list"], adminIDs: [BOT, ADMIN] });
  await gcadmin.onStart(ctx); assert.match(ctx._replies.at(-1), /Group admins \(2\)/);
  ctx = makeCtx({ args: ["add", "999000111"] });
  await gcadmin.onStart(ctx); assert.deepEqual(ctx._calls, [[TID, "999000111", true]]);
  ctx = makeCtx({ args: ["remove", "999000111"], adminIDs: [BOT, "999000111"] });
  await gcadmin.onStart(ctx); assert.deepEqual(ctx._calls, [[TID, "999000111", false]]);
});
