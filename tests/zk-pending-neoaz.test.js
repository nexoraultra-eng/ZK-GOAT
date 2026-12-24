"use strict";
/**
 * Pending like Neoaz fork (user order 2026-12-24):
 * Mercury move_thread.php form client=mercury inbox[0]=id
 * (reject other[0]=id); after verified approve the bot
 * sends Group Approved + prefix + help into the TARGET GC
 * and sets its nickname ZK Bot💀.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));
const { createActions } = require(path.join(FORK, "fb-chat-api/fca-zk/actions.js"));
const { createSession } = require(path.join(FORK, "fb-chat-api/fca-zk/session.js"));

function makeActions() {
  const session = createSession({
    appState: [{ key: "c_user", value: "111", domain: "facebook.com", path: "/" }],
    options: { userAgent: "ZKTestAgent/1.0" }
  });
  session.fbDtsg = "dtsg-token";
  const httpCalls = [];
  const http = {
    postForm: async (url, form) => {
      httpCalls.push({ url, form });
      return { status: 200, text: "{}", json: () => ({}) };
    }
  };
  return { actions: createActions(session, http, null, { lsAvailable: () => false }), httpCalls };
}

test("move_thread accept form: client=mercury inbox[0]", async () => {
  const { actions, httpCalls } = makeActions();
  await actions.handleMessageRequest("1458728016364877", true);
  assert.equal(httpCalls.length, 1);
  assert.match(httpCalls[0].url, /\/ajax\/mercury\/move_thread\.php$/);
  assert.equal(httpCalls[0].form.client, "mercury");
  assert.equal(httpCalls[0].form["inbox[0]"], "1458728016364877");
});

test("move_thread reject form: other[0]", async () => {
  const { actions, httpCalls } = makeActions();
  await actions.handleMessageRequest("222", false);
  assert.match(httpCalls[0].url, /move_thread\.php/);
  assert.equal(httpCalls[0].form["other[0]"], "222");
});

test("approve sends Group Approved to target GC + nickname", async () => {
  global.GoatBot = { onReply: new Map(), config: { prefix: "_", nickNameBot: "ZK Bot💀" } };
  pending._test.activeLists.clear();
  pending._test.listCache.clear();
  pending._test.handledThreads.clear();
  let pendingList = [{ threadID: "555", name: "EryXenX Zone", participantIDs: ["1", "2"], folder: "OTHER" }];
  const sent = [];
  const nicks = [];
  const api = {
    getThreadList: (limit, ts, tags, cb) => cb(null, pendingList),
    handleMessageRequest: (threadID, accept, cb) => { pendingList = []; cb(null); },
    sendMessage: (body, threadID, cb) => { sent.push({ body, threadID }); if (cb) cb(null, { messageID: "m1" }); },
    changeNickname: (nick, threadID, userID, cb) => { nicks.push({ nick, threadID, userID }); cb(null); },
    getCurrentUserID: () => "999",
    invalidateThreadListCache: () => {},
    editMessage: (body, mid, cb) => cb(null)
  };
  const replies = [];
  const message = { reply: async (body) => { replies.push(String(body)); return { messageID: "mid.$list" }; } };
  await pending.onStart({
    event: { threadID: "777", senderID: "61591196174982", body: "_pending" },
    args: [], message, api
  });
  await pending.onChat({
    event: { threadID: "777", senderID: "61591196174982", body: "1" },
    message, api, role: 2
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].threadID, "555", "approved message goes to target GC");
  assert.match(sent[0].body, /Group Approved ✅/);
  assert.match(sent[0].body, /Prefix: _/);
  assert.match(sent[0].body, /_help/);
  assert.deepEqual(nicks, [{ nick: "ZK Bot💀", threadID: "555", userID: "999" }]);
  assert.match(replies.join("\n"), /Approved/);
});
