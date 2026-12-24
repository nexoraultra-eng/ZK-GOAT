"use strict";
/**
 * _pending refresh fix (2026-12-24 live screenshot):
 * approve acked "Approved ... now in the inbox" but the
 * refresh list right below still showed the same group.
 * Root cause: FCA ZK getThreadList rides a 10-minute
 * cache, so the post-approve fetch returned the
 * pre-approve copy. Fix: invalidate engine cache before
 * pending fetches, filter handled thread ids for 30 min,
 * edit the old list message in place.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));

function setup() {
  global.GoatBot = { onReply: new Map(), config: { prefix: "_" } };
  pending._test.activeLists.clear();
  pending._test.listCache.clear();
  pending._test.handledThreads.clear();
  const calls = { invalidate: 0, handle: [], edit: [] };
  const api = {
    // Stale-cache simulation: always returns the group,
    // even after approve — exactly the live screenshot.
    getThreadList: (limit, ts, tags, cb) => cb(null, calls.handle.length >= 2 ? [] : [
      { threadID: "555", name: "EryXenX Dev", participantIDs: ["1", "2"], folder: "OTHER" }
    ]),
    invalidateThreadListCache: () => { calls.invalidate++; },
    handleMessageRequest: (threadID, accept, cb) => { calls.handle.push([threadID, accept]); cb(null); },
    editMessage: (text, messageID, cb) => { calls.edit.push([text, messageID]); cb(null, { messageID }); }
  };
  const replies = [];
  let n = 0;
  const message = {
    reply: async (body) => { replies.push(String(body)); return { messageID: `mid.$list${++n}` }; }
  };
  return { api, message, replies, calls };
}

test("approve: refresh list does not show approved group again", async () => {
  const { api, message, replies, calls } = setup();
  const event = { threadID: "999", senderID: "61591196174982", body: "_pending" };
  await pending.onStart({ event, args: [], message, api });
  assert.match(replies[0], /EryXenX Dev/);

  await pending.onChat({
    event: { threadID: "999", senderID: "61591196174982", body: "1", messageID: "m1" },
    message, api, role: 2
  });
  assert.deepEqual(calls.handle, [["555", true], ["555", true]], "LS then Mercury verify fallback");
  assert.ok(calls.invalidate >= 2, "cache invalidated before fetches");
  assert.equal(calls.edit.length, 1, "old list edited in place");
  assert.match(calls.edit[0][0], /Approved: EryXenX Dev/);
  assert.ok(replies.some((r) => /Approved/.test(r)), "confirmation sent");
  assert.ok(replies.some((r) => /No more pending/.test(r)), "refresh empty, group gone");
  assert.ok(!replies.slice(1).some((r) => /Pending message requests/.test(r) && /EryXenX/.test(r)),
    "no refreshed list containing approved group");
});

test("re-running _pending does not show handled group", async () => {
  const { api, message, replies } = setup();
  pending._test.markHandled("555");
  await pending.onStart({
    event: { threadID: "999", senderID: "61591196174982", body: "_pending" },
    args: [], message, api
  });
  assert.match(replies[0], /empty/);
  assert.doesNotMatch(replies[0], /EryXenX/);
});
