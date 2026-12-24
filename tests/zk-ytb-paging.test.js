// 2026-12-24: _ytb/_video/_sing search — duration at
// row side, next page (react edits same message,
// reply "next"), cached results + expiry.
const test = require("node:test");
const assert = require("node:assert/strict");
const media = require("../scripts/cmds/assets/zkMedia.js");

const results = Array.from({ length: 14 }, (_, i) => ({
  id: `vid${String(i + 1).padStart(8, "0")}`,
  title: `Video ${i + 1}`,
  time: i === 0 ? "12:34" : "3:45",
  channel: "C"
}));

test("list page 1: duration side, page indicator, no links", () => {
  const body = media.formatSearchListPage({ query: "x", results, page: 1 });
  assert.match(body, /1\. Video 1 — ⏱ 12:34/);
  assert.match(body, /6\. Video 6 — ⏱ 3:45/);
  assert.doesNotMatch(body, /7\. Video 7/);
  assert.match(body, /Page 1\/3/);
  assert.doesNotMatch(body, /https?:\/\//);
});

test("react edits same message to next page, global numbers", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map(), config: { prefix: "_" } };
  const record = media.registerSearchList({
    commandName: "video", messageID: "list1", author: "u1", threadID: "t1",
    type: "video", query: "x", results, page: 1
  });
  assert.ok(global.GoatBot.onReaction.has("list1"));
  const edits = [];
  const ok = await media.handleSearchReaction(
    { event: { reaction: "👍", userID: "u1", messageID: "list1" }, Reaction: record, api: {}, message: {} },
    { editMessage: async (body, id) => edits.push([body, id]) }
  );
  assert.equal(ok, true);
  assert.equal(edits[0][1], "list1");
  assert.match(edits[0][0], /7\. Video 7 — ⏱ 3:45/);
  assert.match(edits[0][0], /Page 2\/3/);
  assert.equal(global.GoatBot.onReply.get("list1").page, 2);
  // Other user cannot page.
  const no = await media.handleSearchReaction(
    { event: { reaction: "👍", userID: "u2", messageID: "list1" }, Reaction: record, api: {}, message: {} },
    { editMessage: async () => { throw new Error("must not edit"); } }
  );
  assert.equal(no, false);
});

test("expired list does not page and unregisters", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map(), config: { prefix: "_" } };
  const record = media.registerSearchList({
    commandName: "ytb", messageID: "old1", author: "u1", type: "video",
    query: "x", results, page: 1, expiresAt: Date.now() - 1
  });
  const ok = await media.handleSearchReaction(
    { event: { reaction: "👍", userID: "u1", messageID: "old1" }, Reaction: record, api: {}, message: {} },
    { editMessage: async () => {} }
  );
  assert.equal(ok, false);
  assert.equal(global.GoatBot.onReply.has("old1"), false);
});

test("video search: 18 cached, text list, reply next then number pick", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map(), config: { prefix: "_" } };
  const replies = [];
  let searchLimit = null;
  await media.handleRequest(
    {
      type: "video", args: ["x"], commandName: "video",
      event: { senderID: "u1", threadID: "t1", messageID: "m1" },
      message: { reply: async (b) => { replies.push(b); return { messageID: "vlist" }; } },
      api: {}
    },
    { searchYouTube: async (_q, limit) => { searchLimit = limit; return results; } }
  );
  assert.equal(searchLimit, 18);
  assert.match(String(replies[0]), /1\. Video 1 — ⏱ 12:34/);
  const record = global.GoatBot.onReply.get("vlist");
  assert.equal(record.results.length, 14);
  assert.ok(record.expiresAt > Date.now());

  const edits = [];
  await media.handleReply(
    {
      type: "video",
      event: { senderID: "u1", threadID: "t1", body: "next" },
      message: { reply: async () => ({ messageID: "x" }) },
      Reply: record,
      api: { editMessage: async (b, id) => edits.push([b, id]), unsendMessage: async () => {} }
    },
    {}
  );
  assert.match(edits[0][0], /7\. Video 7/);
  assert.equal(record.page, 2);
});

test("sing -c 10 list: 10 rows page 1, next page cached", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map(), config: { prefix: "_" } };
  const replies = [];
  const songs = Array.from({ length: 25 }, (_, i) => ({
    id: `song${String(i + 1).padStart(7, "0")}`, title: `Song ${i + 1}`, time: "3:45", channel: "A"
  }));
  await media.handleRequest(
    {
      type: "audio", args: ["-c", "10", "gaan"], commandName: "sing",
      event: { senderID: "u1", threadID: "t1", messageID: "m1" },
      message: { reply: async (b) => { replies.push(b); return { messageID: "slist" }; } },
      api: {}
    },
    { searchYouTube: async () => songs }
  );
  assert.match(String(replies[0]), /10\. Song 10 — ⏱ 3:45/);
  assert.doesNotMatch(String(replies[0]), /11\. Song 11/);
  assert.match(String(replies[0]), /Page 1\/3/);
  const record = global.GoatBot.onReply.get("slist");
  const edits = [];
  const ok = await media.handleSearchReaction(
    { event: { reaction: "❤️", userID: "u1", messageID: "slist" }, Reaction: record, api: {}, message: {} },
    { editMessage: async (b, id) => edits.push([b, id]) }
  );
  assert.equal(ok, true);
  assert.match(edits[0][0], /11\. Song 11 — ⏱ 3:45/);
});
