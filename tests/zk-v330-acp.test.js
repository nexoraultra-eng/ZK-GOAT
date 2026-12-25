"use strict";

/**
 * ZK Bot v3.3.0 — _acp accept friend requests (user order
 * 2026-12-22 09:00 +06, corrected 09:01: NOT a control
 * panel — _acp lists friend requests, reply a number to
 * accept). FCA ZK getFriendRequests/handleFriendRequest
 * built original on the legacy ajax wire; proven here with
 * mocks at both layers. Bot-admin only, failure ❌ only.
 * Run: node --test tests/zk-v330-acp.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: ["61591196174982"] },
  onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-test-config.json" };

const acp = require("../scripts/cmds/acp.js");
const { createActions } = require("../fb-chat-api/fca-zk/actions.js");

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
      getFriendRequests: async () => [
        { userID: "111222333", name: "Rahim Uddin" },
        { userID: "444555666", name: "Karim Islam" }
      ],
      handleFriendRequest: async (uid, accept) => {
        calls.push(["handleFriendRequest", uid, accept]);
      }
    },
    ...overrides
  };
  ctx._replies = replies;
  ctx._reactions = reactions;
  ctx._calls = calls;
  return ctx;
}

async function drive(ctx, bodies) {
  await acp.onStart(ctx);
  for (const body of bodies) {
    const Reply = [...global.GoatBot.onReply.values()].pop();
    assert.ok(Reply, "acp registered an onReply");
    await acp.onReply({
      ...ctx,
      event: { ...ctx.event, body, messageID: `r${++msgSeq}` },
      Reply
    });
  }
  return ctx;
}

function reset() {
  global.GoatBot.onReply.clear();
}

test("list render: numbered name + UID, role 2", async () => {
  reset();
  assert.equal(acp.config.role, 2);
  assert.equal(acp.config.name, "acp");
  assert.equal(acp.config.author, "ZK Zihad");
  const ctx = await drive(makeCtx(), []);
  assert.ok(ctx._replies[0].includes("Friend requests (2)"));
  assert.ok(ctx._replies[0].includes("1. Rahim Uddin (111222333)"));
  assert.ok(ctx._replies[0].includes("2. Karim Islam (444555666)"));
});

test("reply number accepts with the right UID", async () => {
  reset();
  const ctx = await drive(makeCtx(), ["2"]);
  assert.deepEqual(ctx._calls, [["handleFriendRequest", "444555666", true]]);
  assert.ok(ctx._replies.some((r) => r.includes("✅ Accepted: Karim Islam")));
});

test("reply reject <n> and _acp reject <n> reject truly", async () => {
  reset();
  const a = await drive(makeCtx(), ["reject 1"]);
  assert.deepEqual(a._calls, [["handleFriendRequest", "111222333", false]]);
  assert.ok(a._replies.some((r) => r.includes("🚫 Rejected: Rahim Uddin")));
  reset();
  const b = makeCtx({ args: ["reject", "2"] });
  await acp.onStart(b);
  assert.deepEqual(b._calls, [["handleFriendRequest", "444555666", false]]);
});

test("admin gate: member/thread-admin get silence", async () => {
  reset();
  for (const role of [0, 1]) {
    const ctx = makeCtx({ role });
    await acp.onStart(ctx);
    assert.equal(ctx._replies.length, 0, `role ${role} silent`);
    assert.equal(ctx._calls.length, 0);
  }
  const admin = makeCtx();
  await acp.onStart(admin);
  const Reply = [...global.GoatBot.onReply.values()].pop();
  const intruder = makeCtx({ role: 0 });
  intruder.event = { ...intruder.event, senderID: "999", body: "1" };
  await acp.onReply({ ...intruder, Reply });
  assert.equal(intruder._calls.length, 0, "member reply accepts nothing");
});

test("empty list message", async () => {
  reset();
  const ctx = makeCtx();
  ctx.api.getFriendRequests = async () => [];
  await acp.onStart(ctx);
  assert.deepEqual(ctx._replies, ["No friend requests. ✅"]);
});

test("failure: ❌ only, no fake success", async () => {
  reset();
  const ctx = await drive(makeCtx(), ["99"]);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.equal(ctx._calls.length, 0);

  reset();
  const failing = makeCtx();
  failing.api.handleFriendRequest = async () => {
    const err = new Error("Facebook error 1357004");
    err.code = 1357004;
    throw err;
  };
  await assert.rejects(drive(failing, ["1"]), /1357004/);
  assert.ok(!failing._replies.some((r) => r.includes("Accepted")),
    "no success text on failure");
});

// ---- FCA ZK layer (original ajax wire) ----

function makeActions(httpOverrides = {}) {
  const posts = [];
  const session = {
    userID: "61597770214321",
    getCurrentUserID: () => "61597770214321",
    fbDtsg: "dtsg-test",
    lsd: "lsd-test"
  };
  const http = {
    buildCommonForm: (extra) => ({ __user: "61597770214321", fb_dtsg: "dtsg-test", ...(extra || {}) }),
    parseFacebookJson: (text) => JSON.parse(String(text).replace(/^for\(;;\);/, "")),
    get: async () => ({
      status: 200,
      finalUrl: "https://www.facebook.com/friends/requests/",
      text: [
        '<html><script>{"friending":{"edges":[',
        '{"node":{"id":"111222333","name":"Rahim Uddin","friend_request_status":"INCOMING"}},',
        '{"node":{"id":"444555666","name":"Karim Islam","friend_request_status":"INCOMING"}},',
        '{"node":{"id":"61597770214321","name":"ZK Bot","friend_request_status":"SELF"}},',
        '{"node":{"id":"777888999","name":"Random Page"}}',
        "]}}</script></html>"
      ].join("")
    }),
    postForm: async (url, form) => {
      posts.push([url, form]);
      return { status: 200, text: 'for(;;);{"payload":{}}' };
    },
    ...httpOverrides
  };
  return { actions: createActions(session, http, null, null), posts };
}

test("FCA ZK getFriendRequests: parses requesters, excludes self/non-friending", async () => {
  const { actions } = makeActions();
  const list = await actions.getFriendRequests();
  assert.deepEqual(list, [
    { userID: "111222333", name: "Rahim Uddin" },
    { userID: "444555666", name: "Karim Islam" }
  ]);
});

test("FCA ZK handleFriendRequest: confirm/delete wire, honest failure", async () => {
  const { actions, posts } = makeActions();
  await actions.handleFriendRequest("111222333", true);
  assert.equal(posts[0][0], "https://www.facebook.com/ajax/friends/requests/response/");
  assert.equal(posts[0][1].to_friend, "111222333");
  assert.equal(posts[0][1].action, "confirm");
  await actions.handleFriendRequest("444555666", false);
  assert.equal(posts[1][1].action, "delete");

  // Non-JSON 200 (login/checkpoint HTML) is failure, not success.
  const bad = makeActions({
    postForm: async () => ({ status: 200, text: "<html>login</html>" })
  });
  await assert.rejects(bad.actions.handleFriendRequest("111222333", true));

  // Facebook error payload surfaces with its code.
  const fbErr = makeActions({
    postForm: async () => ({
      status: 200,
      text: 'for(;;);{"error":1357004,"errorDescription":"Not logged in"}'
    })
  });
  await assert.rejects(
    fbErr.actions.handleFriendRequest("111222333", true),
    /1357004|Not logged in/
  );
});

test("FCA ZK getFriendRequests: checkpoint redirect is a classified failure", async () => {
  const { actions } = makeActions({
    get: async () => ({
      status: 200,
      finalUrl: "https://www.facebook.com/checkpoint/",
      text: "<html>friend checkpoint</html>"
    })
  });
  await assert.rejects(actions.getFriendRequests(), (err) => {
    assert.equal(err.zkErrorClass, "checkpoint");
    return true;
  });
});

test("v3.4.0: version pins, LOADED expect 362", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(FORK, "package.json"), "utf8"));
  assert.equal(pkg.version, "3.4.7");
  const readme = fs.readFileSync(path.join(FORK, "README.md"), "utf8");
  assert.ok(readme.includes("Bot-v3.4.7"), "README version badge");
  assert.ok(readme.includes("Commands-362"), "README commands badge");
  const changelog = fs.readFileSync(path.join(FORK, "docs/CHANGELOG.md"), "utf8");
  assert.ok(changelog.includes("3.4.0"), "CHANGELOG entry");
  const cmdFiles = fs.readdirSync(path.join(FORK, "scripts/cmds"))
    .filter((f) => f.endsWith(".js"));
  assert.equal(cmdFiles.length, 362, "LOADED expect 362");
});
