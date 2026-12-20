"use strict";

// v2.9.76: TikTok must feel like real TikTok + a
// next-page system. VM evidence 2026-12-20: apex
// tikwm.com/api/challenge/search answers success JSON
// while www.tikwm.com fast-refuses the Ohio IP; Bing
// videos with site:tiktok.com/video puts real TikTok
// murls first but mixes YouTube/X (filter needed) and
// count=35 yields ~30 blocks for local paging.
//
// Run: node --test tests/zk-media-v2976.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Readable } = require("node:stream");

const FORK = path.join(__dirname, "..");
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const T = tiktok._test;

test("constants: v2.9.78", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.deepEqual(T.TIKWM_HOSTS.map((h) => h.id), ["apex", "www"]);
  assert.equal(T.TIKWM_HOSTS[0].base, "https://tikwm.com/api");
  assert.equal(T.BING_POOL_MAX, 35);
});

function makeResponse({ status = 200, json, text, headers = {} } = {}) {
  const bodyText = text ?? (json !== undefined ? JSON.stringify(json) : "");
  const bodyBuffer = Buffer.from(bodyText);
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (!headerMap.has("content-type")) headerMap.set("content-type", json !== undefined ? "application/json" : "text/plain");
  if (!headerMap.has("content-length")) headerMap.set("content-length", String(bodyBuffer.length));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headerMap.get(String(name).toLowerCase()) || null },
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
    arrayBuffer: async () => bodyBuffer.buffer.slice(bodyBuffer.byteOffset, bodyBuffer.byteOffset + bodyBuffer.byteLength),
    body: Readable.from([bodyBuffer])
  };
}

const CF_PAGE = makeResponse({ status: 403, text: "<html><title>Just a moment...</title>Cloudflare challenge</html>" });
const noSleep = async () => {};

function video(id, title) {
  return {
    id: String(id),
    title: title || `Video ${id} #tag`,
    author: { unique_id: `user${id}`, nickname: `User ${id}` },
    cover: `https://cdn.example/${id}.jpg`,
    play: `https://cdn.example/${id}.mp4`
  };
}

test("host order: apex answers first, www never called", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return makeResponse({ json: { code: 0, msg: "success", data: { challenge_list: [{ id: "1", cha_name: "sasuke", view_count: 10 }] } } });
  };
  const deps = { fetchImpl, sleep: noSleep };
  await T.tikwmCall("GET", "/challenge/search", { keywords: "sasuke", count: "10", cursor: "0" }, deps);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith("https://tikwm.com/api/challenge/search"), calls[0]);
  assert.equal(deps._tikwmHost, "apex");
});

test("host fallback: apex blocked twice -> www answers", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith("https://tikwm.com/")) return CF_PAGE;
    return makeResponse({ json: { code: 0, msg: "success", data: { videos: [video(1)] } } });
  };
  const deps = { fetchImpl, sleep: noSleep };
  const data = await T.tikwmCall("GET", "/feed/search", { keywords: "x" }, deps);
  assert.equal(data.data.videos.length, 1);
  assert.equal(deps._tikwmHost, "www");
  assert.equal(calls.filter((c) => c.startsWith("https://tikwm.com/")).length, 2, "apex tried + one fresh-socket retry");
  assert.equal(calls.filter((c) => c.startsWith("https://www.tikwm.com/")).length, 1);
});

test("challenge path: real titles/covers + cursor stored for paging", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("/challenge/search")) {
      return makeResponse({ json: { code: 0, data: { challenge_list: [{ id: "16802", cha_name: "sasuke", view_count: 999 }] } } });
    }
    if (u.includes("/challenge/posts")) {
      return makeResponse({
        json: {
          code: 0,
          data: {
            videos: Array.from({ length: 10 }, (_, i) => video(i + 1, `Sasuke edit ${i + 1} #sasuke @x`)),
            cursor: "777",
            hasMore: true
          }
        }
      });
    }
    throw new Error(`unexpected ${u}`);
  };
  const logs = [];
  const session = await T.searchSession("sasuke", { fetchImpl, sleep: noSleep, log: (l) => logs.push(l) });
  assert.equal(session.videos.length, 10);
  assert.equal(session.challengeId, "16802");
  assert.equal(session.cursor, "777");
  assert.equal(session.hasMore, true);
  assert.equal(T.displayTitle(session.videos[0]), "Sasuke edit 1", "cleaned real title, hashtags stripped");
  assert.ok(session.videos[0].cover.includes(".jpg"), "real cover kept");
  assert.ok(logs.some((l) => l.includes("search path=challenge host=apex results=10 cursor=yes")), logs.join(" | "));
});

test("advance: cursor page fetched once, duplicates filtered, page increments", async () => {
  let postsCalls = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("/challenge/posts")) {
      postsCalls++;
      return makeResponse({
        json: {
          code: 0,
          data: {
            videos: [video(10), ...Array.from({ length: 9 }, (_, i) => video(11 + i))],
            cursor: null,
            hasMore: false
          }
        }
      });
    }
    throw new Error(`unexpected ${u}`);
  };
  const state = {
    keyword: "sasuke",
    videos: Array.from({ length: 10 }, (_, i) => video(i + 1)),
    restVideos: [],
    challengeId: "16802",
    cursor: "777",
    hasMore: true,
    feed: false,
    challengeGet: true,
    bing: false,
    page: 1,
    seenIds: Array.from({ length: 10 }, (_, i) => String(i + 1))
  };
  const next = await T.advanceListState(state, { fetchImpl, sleep: noSleep });
  assert.equal(postsCalls, 1);
  assert.equal(next.page, 2);
  assert.equal(next.videos.length, 9, "id 10 already seen on page 1");
  assert.equal(next.videos[0].id, "11");
  assert.equal(T.stateHasNext(next), false, "no cursor, no rest -> last page");
  assert.equal(await T.advanceListState(next, { fetchImpl, sleep: noSleep }), null);
});

test("bing: site: query, tiktok-only filter, local paging from pool", async () => {
  const blocks = [];
  for (let i = 1; i <= 25; i++) {
    const id = `73000000000000000${String(i).padStart(2, "0")}`;
    const mmeta = JSON.stringify({
      mid: `M${i}`,
      murl: `https://www.tiktok.com/@user${i}/video/${id}`,
      turl: `https://ts.example/th?id=${i}&W=89&H=160`
    }).replace(/"/g, "&quot;");
    const vrhm = JSON.stringify({ mid: `M${i}`, vt: `Real title ${i}` }).replace(/"/g, "&quot;");
    blocks.push(`<div vrhm="${vrhm}" mmeta="${mmeta}"></div>`);
  }
  // Non-TikTok blocks Bing mixes in must be dropped.
  const ytMeta = JSON.stringify({ mid: "YT1", murl: "https://www.youtube.com/watch?v=abc", turl: "https://ts.example/yt" }).replace(/"/g, "&quot;");
  blocks.push(`<div mmeta="${ytMeta}"></div>`);
  let fetchedUrl = "";
  const fetchImpl = async (url) => {
    fetchedUrl = String(url);
    return makeResponse({ text: blocks.join("\n") });
  };
  const session = await T.searchViaBing("iron man", { fetchImpl, sleep: noSleep });
  assert.ok(decodeURIComponent(fetchedUrl).includes("site:tiktok.com/video iron man"), fetchedUrl);
  assert.ok(fetchedUrl.includes("count=35"), fetchedUrl);
  assert.equal(session.videos.length, 25, "YouTube block filtered out");
  assert.ok(session.videos.every((v) => v.author.unique_id.startsWith("user")));
  assert.equal(session.bing, true);

  // Local paging: page 2 + 3 come from the pool, no fetch.
  const state = T.listStateFromSession(
    { ...session, keyword: "iron man", page: 1 },
    session.videos.slice(0, 10),
    session.videos.slice(10)
  );
  const page2 = await T.advanceListState(state, { fetchImpl: async () => { throw new Error("must not fetch"); }, sleep: noSleep });
  assert.equal(page2.page, 2);
  assert.equal(page2.videos.length, 10);
  assert.equal(page2.videos[0].title, "Real title 11");
  const page3 = await T.advanceListState(page2, { sleep: noSleep });
  assert.equal(page3.page, 3);
  assert.equal(page3.videos.length, 5);
  assert.equal(T.stateHasNext(page3), false);
});

function fakeListCtx() {
  T.reactPagingState.clear();
  const replies = [];
  return {
    replies,
    message: {
      reply: async (payload) => {
        replies.push(payload);
        return { messageID: `r${replies.length}` };
      }
    },
    event: { senderID: "999", threadID: "123", messageID: "m1", body: "", attachments: [] },
    commandName: "tiktok"
  };
}

test("react: edits same message to next page, re-arms, last page disarms", async () => {
  const onReply = new Map();
  const onReaction = new Map();
  const ctx = fakeListCtx();
  const pool = Array.from({ length: 15 }, (_, i) => video(i + 1, `Clip ${i + 1}`));
  const deps = { sleep: noSleep, onReplyRegistry: onReply, onReactionRegistry: onReaction, log: () => {} };
  const sent = await T.sendSearchList(ctx, {
    keyword: "clip", videos: pool, challengeId: null, cursor: null, hasMore: false, feed: false, bing: true, page: 1
  }, deps);
  const listID = sent.messageID;
  assert.ok(onReaction.has(listID), "reaction armed while a next page exists");
  const reactionEntry = onReaction.get(listID);
  assert.equal(reactionEntry.page, 1);

  const edits = [];
  const logs = [];
  const result = await T.onReactionRun({
    event: { messageID: listID, threadID: "123", userID: "999", senderID: "bot", reaction: "❤️", reactionID: 1 },
    Reaction: reactionEntry,
    message: ctx.message,
    api: {}
  }, { ...deps, log: (l) => logs.push(l), editMessage: async (body, id) => { edits.push({ body, id }); } });

  assert.equal(result.edited, true);
  assert.equal(result.page, 2);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, listID, "same message edited");
  assert.ok(edits[0].body.includes("(page 2)"), edits[0].body);
  assert.ok(edits[0].body.includes("Clip 11"), "page 2 titles shown");
  assert.ok(logs.some((l) => l.includes("page=2 edit=ok")), logs.join(" | "));
  assert.equal(onReply.get(listID).page, 2, "reply session updated in place");
  assert.equal(onReply.get(listID).videos[0].id, "11");
  assert.ok(!onReaction.has(listID), "last page disarms the reaction");
});

test("react: edit failure falls back to fresh page + unsend", async () => {
  const onReply = new Map();
  const onReaction = new Map();
  const ctx = fakeListCtx();
  const pool = Array.from({ length: 12 }, (_, i) => video(i + 1, `Clip ${i + 1}`));
  const deps = { sleep: noSleep, onReplyRegistry: onReply, onReactionRegistry: onReaction, log: () => {} };
  const sent = await T.sendSearchList(ctx, {
    keyword: "clip", videos: pool, challengeId: null, cursor: null, hasMore: false, feed: false, bing: true, page: 1
  }, deps);
  const listID = sent.messageID;
  const unsent = [];
  const logs = [];
  const result = await T.onReactionRun({
    event: { messageID: listID, threadID: "123", userID: "999", senderID: "bot", reaction: "👍", reactionID: 2 },
    Reaction: onReaction.get(listID),
    message: ctx.message,
    api: { unsendMessage: async (id) => { unsent.push(id); } }
  }, { ...deps, log: (l) => logs.push(l), editMessage: async () => { throw new Error("edit refused"); } });

  assert.ok(result?.messageID && result.messageID !== listID, "fresh page message sent");
  assert.deepEqual(unsent, [listID], "old list unsent");
  assert.ok(logs.some((l) => l.includes("page=2 edit=fail") && l.includes("fallback=send-unsend")), logs.join(" | "));
  assert.equal(onReply.get(result.messageID).page, 2);
});

test("reply next: advances from pool and sends page 2 list", async () => {
  const onReply = new Map();
  const onReaction = new Map();
  const ctx = fakeListCtx();
  const pool = Array.from({ length: 12 }, (_, i) => video(i + 1, `Clip ${i + 1}`));
  const deps = { sleep: noSleep, onReplyRegistry: onReply, onReactionRegistry: onReaction, log: () => {} };
  const sent = await T.sendSearchList(ctx, {
    keyword: "clip", videos: pool, challengeId: null, cursor: null, hasMore: false, feed: false, bing: true, page: 1
  }, deps);
  const replyCtx = {
    ...ctx,
    event: { senderID: "999", threadID: "123", messageID: "m2", body: "next", attachments: [] },
    Reply: onReply.get(sent.messageID),
    api: { unsendMessage: async () => {} }
  };
  await T.handleReply(replyCtx, deps);
  const last = ctx.replies[ctx.replies.length - 1];
  const body = typeof last === "string" ? last : last?.body || "";
  assert.ok(body.includes("(page 2)"), body);
  assert.ok(body.includes("Clip 11"), body);
  assert.ok(!body.includes("next page"), "last page shows no next hint");
});

test("titles: every row titled (real title or @username), footer hints react", () => {
  const body = T.formatSearchResults("sasuke", [
    video(1, "Sasuke edit #sasuke"),
    { id: "2", title: "#onlyhashtags", author: { unique_id: "narutofan" } },
    { id: "3", title: "", author: { unique_id: "uchiha" } }
  ], { page: 1, hasNext: true });
  assert.ok(body.includes("1. Sasuke edit"));
  assert.ok(body.includes("2. @narutofan"));
  assert.ok(body.includes("3. @uchiha"));
  assert.ok(body.includes('Reply "next" or react'));
  assert.ok(body.includes("(page 1)"));
});
