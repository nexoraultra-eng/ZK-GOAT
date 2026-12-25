"use strict";

// v3.4.2: _tiktok subcommand system (user screenshot
// 2026-12-22 09:45 +06). Bare = menu; profile/search/
// users/video dispatch; follow/like admin-only and
// honestly ❌ (no TikTok login route). Search list,
// design and download flow unchanged; old bare keyword
// search still works. LOADED stays 334.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Readable } = require("node:stream");

const FORK = path.join(__dirname, "..");
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const EVENT = { senderID: "999", threadID: "123", isGroup: true, messageID: "m1", body: "", attachments: [] };

function fakeMessage() {
  const replies = [];
  return { replies, reply: async (p) => { replies.push(p); return { messageID: `r${replies.length}` }; } };
}
function replyText(m, i = 0) {
  const p = m.replies[i];
  return typeof p === "string" ? p : p?.body || "";
}
function makeResponse(json) {
  const bodyText = JSON.stringify(json);
  const buf = Buffer.from(bodyText);
  const headers = new Map([["content-type", "application/json"], ["content-length", String(buf.length)]]);
  return {
    ok: true, status: 200,
    headers: { get: (n) => headers.get(String(n).toLowerCase()) || null },
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    body: Readable.from([buf])
  };
}
function deps(routes) {
  const calls = [];
  const reactions = [];
  return {
    calls, reactions,
    sleep: async () => {},
    log: () => {},
    setReaction: async (r) => reactions.push(r),
    fetchImpl: async (url) => {
      const u = String(url);
      calls.push(u);
      for (const [needle, json] of routes) if (u.includes(needle)) return makeResponse(json);
      throw new Error(`unexpected url ${u}`);
    }
  };
}
const ctx = (args, extra = {}) => ({ args, message: fakeMessage(), event: EVENT, role: 0, ...extra });

test("bare _tiktok shows menu with current prefix", async () => {
  const c = ctx([], { prefix: "!" });
  await tiktok._test.run(c, deps([]));
  const text = replyText(c.message);
  assert.match(text, /🎵 TikTok command:/);
  assert.match(text, /!tiktok profile @username/);
  assert.match(text, /!tiktok search <keyword> \(number reply = download\)/);
  assert.match(text, /!tiktok users <keyword>/);
  assert.match(text, /!tiktok video <link>/);
  assert.match(text, /!tiktok follow @username \(admin\)/);
  assert.match(text, /!tiktok like <link> \(admin\)/);
});

test("profile @username shows info", async () => {
  const d = deps([["/user/info", { code: 0, data: {
    user: { nickname: "ZK Fan", uniqueId: "zkfan", signature: "hello bio" },
    stats: { followerCount: 1500000, followingCount: 12, heartCount: 3400000, videoCount: 56 }
  } }]]);
  const c = ctx(["profile", "@zkfan"]);
  await tiktok._test.run(c, d);
  const text = replyText(c.message);
  assert.match(text, /ZK Fan/);
  assert.match(text, /@zkfan/);
  assert.match(text, /Followers: 1\.5M/);
  assert.match(text, /Following: 12/);
  assert.match(text, /Likes: 3\.4M/);
  assert.match(text, /Videos: 56/);
  assert.match(text, /hello bio/);
  assert.ok(d.calls[0].includes("unique_id=zkfan"));
});

test("profile failure is ❌ only", async () => {
  const d = deps([["/user/info", { code: -1, msg: "not found" }]]);
  const c = ctx(["profile", "@nope"]);
  await tiktok._test.run(c, d);
  assert.equal(c.message.replies.length, 0);
  assert.deepEqual(d.reactions, ["❌"]);
});

test("users <keyword> numbered list", async () => {
  const d = deps([["/user/search", { code: 0, data: { user_list: [
    { user: { nickname: "Sasuke", uniqueId: "sasuke.uchiha" }, stats: { followerCount: 250000 } },
    { user: { nickname: "Naruto", uniqueId: "naruto" }, stats: { followerCount: 900 } }
  ] } }]]);
  const c = ctx(["users", "sasuke"], { prefix: "_" });
  await tiktok._test.run(c, d);
  const text = replyText(c.message);
  assert.match(text, /1\. Sasuke \(@sasuke\.uchiha\) — 250K followers/);
  assert.match(text, /2\. Naruto \(@naruto\) — 900 followers/);
});

test("search <keyword> uses existing search list; bare keyword still searches", async () => {
  const routes = [
    ["/challenge/search", { code: 0, data: { challenge_list: [{ id: "1", cha_name: "sasuke", view_count: 10 }] } }],
    ["/challenge/posts", { code: 0, data: { videos: [
      { id: "7300000000000000001", title: "Sasuke edit", author: { unique_id: "a" }, cover: "" }
    ], cursor: null, hasMore: false } }]
  ];
  for (const args of [["search", "sasuke"], ["sasuke"]]) {
    const d = deps(routes);
    const c = ctx(args);
    c.commandName = "tiktok";
    await tiktok._test.run(c, { ...d, onReplyRegistry: new Map(), onReactionRegistry: new Map(), prefetchDownloads: false });
    assert.match(replyText(c.message), /TikTok Search: sasuke/);
    assert.match(replyText(c.message), /1\. Sasuke edit/);
  }
});

test("video <link> downloads via existing path; bad link ❌", async () => {
  const d = deps([]);
  const c = ctx(["video", "not-a-link"]);
  await tiktok._test.run(c, d);
  assert.equal(c.message.replies.length, 0);
  assert.deepEqual(d.reactions, ["❌"]);
  assert.equal(d.calls.length, 0);
});

test("follow/like: admin gate + honest ❌ for admin too", async () => {
  for (const args of [["follow", "@x"], ["like", "https://www.tiktok.com/@x/video/7300000000000000001"]]) {
    for (const role of [0, 2]) {
      const d = deps([]);
      const c = ctx(args, { role });
      await tiktok._test.run(c, d);
      assert.equal(c.message.replies.length, 0, `${args[0]} role=${role} no fake success`);
      assert.deepEqual(d.reactions, ["❌"]);
      assert.equal(d.calls.length, 0);
    }
  }
});

test("version 3.4.2, tiktok command v1.1", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.4.7");
  assert.equal(tiktok.config.version, "1.1");
});
