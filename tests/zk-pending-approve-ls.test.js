"use strict";
/**
 * _pending approve fix (prepared 2026-12-23, NOT deployed —
 * user declared a no-deploy run).
 * Live failure: reply 1 on the pending list -> "Failed
 * [unknown]", nothing in Render logs. Root cause: approve
 * rode only the old Mercury change_folder.php form.
 * Fix: FCA ZK handleMessageRequest rides the Lightspeed
 * accept task (label 66) / delete-thread task (label 146),
 * Mercury form only as fallback; pending.js logs the
 * caught error server-side (scrubbed) while the chat reply
 * stays simple.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));
const { createActions } = require(path.join(FORK, "fb-chat-api/fca-zk/actions.js"));
const { createSession } = require(path.join(FORK, "fb-chat-api/fca-zk/session.js"));

function makeActions(senderHelpers) {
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
  return { actions: createActions(session, http, null, senderHelpers), httpCalls };
}

test("handleMessageRequest accept rides LS label 66", async () => {
  const lsTasks = [];
  const { actions, httpCalls } = makeActions({
    lsAvailable: () => true,
    publishLsTask: async (opts) => { lsTasks.push(opts); return { ack: true }; }
  });
  await actions.handleMessageRequest("1015147814289100", true);
  assert.equal(lsTasks.length, 1);
  assert.equal(lsTasks[0].taskType, "accept_message_request");
  assert.equal(lsTasks[0].tasks[0].label, "66");
  const payload = JSON.parse(lsTasks[0].tasks[0].payload);
  assert.equal(payload.thread_key, 1015147814289100);
  assert.equal(payload.sync_group, 1);
  assert.equal(lsTasks[0].tasks[0].queue_name, "message_request");
  assert.equal(httpCalls.length, 0, "no Mercury form on LS success");
});

test("handleMessageRequest reject rides LS label 146 delete_thread", async () => {
  const lsTasks = [];
  const { actions, httpCalls } = makeActions({
    lsAvailable: () => true,
    publishLsTask: async (opts) => { lsTasks.push(opts); return { ack: true }; }
  });
  await actions.handleMessageRequest("222", false);
  assert.equal(lsTasks[0].taskType, "delete_thread");
  assert.equal(lsTasks[0].tasks[0].label, "146");
  assert.equal(JSON.parse(lsTasks[0].tasks[0].payload).thread_key, 222);
  assert.equal(httpCalls.length, 0);
});

test("handleMessageRequest LS rejection falls back to Mercury form", async () => {
  const { actions, httpCalls } = makeActions({
    lsAvailable: () => true,
    publishLsTask: async () => {
      const err = new Error("rejected");
      err.zkErrorClass = "unknown";
      err.code = "LS_TASK_REJECTED";
      throw err;
    }
  });
  await actions.handleMessageRequest("333", true);
  assert.equal(httpCalls.length, 1);
  assert.match(httpCalls[0].url, /move_thread\.php/);
  assert.equal(httpCalls[0].form.client, "mercury");
  assert.equal(httpCalls[0].form["inbox[0]"], "333");
});

test("handleMessageRequest hard class never falls back", async () => {
  const { actions, httpCalls } = makeActions({
    lsAvailable: () => true,
    publishLsTask: async () => {
      const err = new Error("checkpoint");
      err.zkErrorClass = "checkpoint";
      throw err;
    }
  });
  await assert.rejects(actions.handleMessageRequest("333", true), /checkpoint/);
  assert.equal(httpCalls.length, 0);
});

test("pending: approve failure is logged server-side, scrubbed", async () => {
  global.GoatBot = { onReply: new Map(), config: { prefix: "_" } };
  pending._test.activeLists.clear();
  pending._test.listCache.clear();
  if (pending._test.handledThreads) pending._test.handledThreads.clear();
  const api = {
    getThreadList: (limit, ts, tags, cb) => cb(null, [
      { threadID: "111", name: "Alice", participantIDs: ["1"], folder: "PENDING" }
    ]),
    handleMessageRequest: (threadID, accept, cb) => {
      const err = new Error("FB error 1357004 token=abcdefghijklmnopqrstuvwxyz0123456789ABCD");
      err.code = "FB_1357004";
      cb(err);
    }
  };
  const replies = [];
  const message = { reply: async (body) => { replies.push(String(body)); return { messageID: "mid.$list1" }; } };
  const logs = [];
  const origError = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    await pending.onStart({
      event: { threadID: "999", senderID: "61591196174982", body: "_pending" },
      args: [], message, api
    });
    await pending.onChat({
      event: { threadID: "999", senderID: "61591196174982", body: "1" },
      message, api, role: 2
    });
  } finally {
    console.error = origError;
  }
  assert.equal(logs.length, 1);
  assert.match(logs[0], /\[ZK Pending\] approve failed class=/);
  assert.match(logs[0], /code=FB_1357004/);
  assert.match(logs[0], /thread=111/);
  assert.doesNotMatch(logs[0], /abcdefghijklmnopqrstuvwxyz0123456789ABCD/);
  assert.match(replies.at(-1), /Failed \[/);
});
