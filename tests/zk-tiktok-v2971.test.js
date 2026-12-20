"use strict";

// v2.9.71: TikTok search fix. VM evidence 2026-12-20:
// tikwm POST /feed/search answers a Cloudflare
// challenge from datacenter IPs, GET /feed/search is
// empty/CF, but GET /api/challenge/search and
// /api/challenge/posts answer 200 with real videos.
// Search order is now feed GET -> challenge GET path
// (keyword + space-stripped variant, best challenge by
// view_count among name-similar, posts count=10 with
// cursor paging) -> the older POST challenge flow.
// Lists/captions show the cleaned title only (no
// hashtags/mentions/URLs, no links anywhere), and the
// all-paths-failed error is one plain line.
//
// Run: node --test tests/zk-tiktok-v2971.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Readable } = require("node:stream");

const FORK = path.join(__dirname, "..");
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));

const EVENT = { senderID: "999", threadID: "123", isGroup: true, messageID: "m1", body: "", attachments: [] };

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (payload) => {
      replies.push(payload);
      return { messageID: `r${replies.length}` };
    }
  };
}

function replyText(message, index = 0) {
  const payload = message.replies[index];
  return typeof payload === "string" ? payload : payload?.body || "";
}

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

function tikwmFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const u = String(url);
    calls.push({ url: u, method: options.method || "GET" });
    for (const [needle, handler] of routes) {
      if (u.includes(needle)) return typeof handler === "function" ? handler(u, options) : handler;
    }
    throw new Error(`unexpected url ${u}`);
  };
  return { fetchImpl, calls };
}

const CF_PAGE = makeResponse({ status: 403, text: "<html><title>Just a moment...</title>Cloudflare challenge</html>" });

test("cleanTikTokTitle: strips hashtags, mentions, URLs, extra space", () => {
  const clean = tiktok._test.cleanTikTokTitle;
  assert.equal(clean("Iron Man edit #ironman #marvel @someone"), "Iron Man edit");
  assert.equal(clean("watch this https://www.tiktok.com/@x/video/1 now"), "watch this now");
  assert.equal(clean("  spaced   out\t title  "), "spaced out title");
  assert.equal(clean("link www.example.com/video here"), "link here");
  assert.equal(clean("#only #hashtags"), "TikTok video");
  assert.equal(clean(""), "TikTok video");
  assert.equal(clean(null), "TikTok video");
  assert.equal(clean("@mention only"), "only");
  assert.equal(clean("@mention"), "TikTok video");
});

test("pickBestChallenge: highest view_count among name-similar", () => {
  const pick = tiktok._test.pickBestChallenge;
  const best = pick([
    { id: "1", cha_name: "ironman", view_count: 100 },
    { id: "2", cha_name: "ironmanedit", view_count: 500 },
    { id: "3", cha_name: "cat", view_count: 999999 }
  ], "iron man");
  assert.equal(best.id, "2", "similar pool wins over the unrelated giant");
  const fallback = pick([{ id: "9", cha_name: "zzz", view_count: 5 }], "iron man");
  assert.equal(fallback.id, "9", "no similar challenge -> best available");
  assert.equal(pick([], "iron man"), null);
});

// v2.9.73 spec change: challenge GET path leads now;
// feed is only reached when challenge fails/empties.
test("search: challenge GET path leads, videos mapped", async () => {
  const sleeps = [];
  const { fetchImpl, calls } = tikwmFetch([
    ["/feed/search", CF_PAGE],
    ["/challenge/search", makeResponse({
      json: {
        code: 0,
        msg: "success",
        data: {
          challenge_list: [
            { id: "13037", cha_name: "ironman", view_count: 123456 },
            { id: "777", cha_name: "cat", view_count: 999999999 }
          ]
        }
      }
    })],
    ["/challenge/posts", makeResponse({
      json: {
        code: 0,
        msg: "success",
        data: {
          cursor: "10",
          hasMore: true,
          videos: [
            {
              video_id: "7300000000000000001",
              title: "Iron Man suit up #ironman #marvel",
              cover: "https://cdn.test/cover.jpg",
              play: "https://cdn.test/play.mp4",
              author: "ironfan"
            },
            {
              video_id: "7300000000000000002",
              title: "#onlyhashtags",
              cover: "https://cdn.test/cover2.jpg",
              play: "https://cdn.test/play2.mp4",
              author: { unique_id: "marvelfan", nickname: "Marvel Fan" }
            }
          ]
        }
      }
    })]
  ]);
  const session = await tiktok._test.searchSession("iron man", {
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms)
  });
  assert.equal(session.challengeId, "13037", "name-similar challenge picked, not the cat giant");
  assert.equal(session.challengeGet, true);
  assert.equal(session.videos.length, 2);
  assert.equal(session.videos[0].id, "7300000000000000001", "video_id normalized to id");
  assert.equal(session.videos[0].author.unique_id, "ironfan", "string author normalized");
  assert.equal(session.videos[0].play, "https://cdn.test/play.mp4");
  assert.equal(session.cursor, "10");
  assert.equal(session.hasMore, true);

  const paths = calls.map((c) => new URL(c.url).pathname);
  // v2.9.73 spec change: challenge first, feed untouched.
  assert.equal(paths[0], "/api/challenge/search", "challenge GET tried first");
  assert.equal(paths.includes("/api/feed/search"), false, "feed not spent when challenge answers");
  assert.ok(paths.includes("/api/challenge/posts"));
  const searchUrls = calls.filter((c) => c.url.includes("/challenge/search")).map((c) => decodeURIComponent(c.url));
  assert.ok(searchUrls.some((u) => u.includes("keywords=iron man") || u.includes("keywords=iron+man")), "keyword as-is searched");
  assert.ok(searchUrls.some((u) => u.includes("keywords=ironman")), "space-stripped variant searched");
  const postsUrl = calls.find((c) => c.url.includes("/challenge/posts")).url;
  assert.ok(postsUrl.includes("count=10"), "posts fetched with count=10");
  assert.ok(postsUrl.includes("challenge_id=13037"));
  assert.ok(sleeps.includes(1100), "1 req/s pacing between TikWM calls");
});

// v2.9.73 spec change: feed is second now — it wins
// only after the challenge path fails/empties.
test("search: challenge empty falls to feed GET with videos", async () => {
  const { fetchImpl, calls } = tikwmFetch([
    ["/challenge/search", makeResponse({
      json: { code: 0, msg: "success", data: { challenge_list: [] } }
    })],
    ["/feed/search", makeResponse({
      json: { code: 0, msg: "success", data: { videos: [{ id: "555", title: "Feed hit #x", author: { unique_id: "a" } }] } }
    })]
  ]);
  const session = await tiktok._test.searchSession("cat", { fetchImpl, sleep: async () => {} });
  assert.equal(session.feed, true);
  assert.equal(session.videos[0].id, "555");
  const paths = calls.map((c) => new URL(c.url).pathname);
  assert.equal(paths[0], "/api/challenge/search", "challenge tried before feed");
  assert.ok(paths.includes("/api/feed/search"));
});

test("next page: challenge GET session pages over GET with the cursor", async () => {
  const { fetchImpl, calls } = tikwmFetch([
    ["/challenge/posts", makeResponse({
      json: { code: 0, msg: "success", data: { cursor: "20", hasMore: false, videos: [{ video_id: "9", title: "page two", author: "x" }] } }
    })]
  ]);
  const next = await tiktok._test.fetchNextSessionPage(
    { feed: false, challengeGet: true, challengeId: "13037", cursor: "10", hasMore: true },
    "iron man",
    { fetchImpl, sleep: async () => {} }
  );
  assert.equal(next.videos[0].id, "9");
  assert.equal(next.cursor, "20");
  assert.equal(next.challengeGet, true);
  assert.ok(calls[0].url.includes("cursor=10"), "cursor paging");
  assert.ok(calls[0].url.includes("count=10"));
});

test("caption: cleaned title only, no links, no author/stats", () => {
  const caption = tiktok._test.formatVideoCaption({
    id: "7300000000000000001",
    title: "Iron Man edit #ironman @ironfan https://www.tiktok.com/@ironfan/video/1",
    author: { nickname: "Iron Fan", unique_id: "ironfan" },
    duration: 15,
    play_count: 123456,
    digg_count: 789
  }, { label: "HD no watermark" });
  assert.match(caption, /Iron Man edit/);
  assert.doesNotMatch(caption, /https?:\/\//, "no links in the caption");
  assert.doesNotMatch(caption, /#ironman|@ironfan/);
  assert.doesNotMatch(caption, /Iron Fan|Author|Views|Likes|Quality|Duration/);
});

test("search list: title-only rows, no author, no links", () => {
  const body = tiktok._test.formatSearchResults("iron man", [
    { title: "Suit up scene #ironman", author: { nickname: "Iron Fan", unique_id: "ironfan" } },
    { title: "#marvel #edit", author: { nickname: "Marvel Fan", unique_id: "marvelfan" } }
  ], { page: 1, hasNext: true });
  assert.match(body, /1\. Suit up scene/);
  // v2.9.74 spec change: hashtag-only title falls back
  // to "@username", never the generic "TikTok video"
  // when the username is known (user screenshot).
  assert.match(body, /2\. @marvelfan/, "hashtag-only title falls back to @username");
  assert.doesNotMatch(body, /TikTok video/);
  assert.doesNotMatch(body, /Iron Fan|Marvel Fan|https?:\/\//);
});

test("all search paths fail: ❌ reaction only, no text", async () => {
  // v2.9.78 spec change: final failures are ❌
  // reactions on the command message, no error text.
  const message = fakeMessage();
  const reactions = [];
  message.reaction = async (emoji) => { reactions.push(emoji); };
  await tiktok._test.run(
    { event: EVENT, args: ["search", "cat"], message },
    { fetchImpl: async () => CF_PAGE, sleep: async () => {} }
  );
  assert.equal(message.replies.length, 0, "no error text");
  assert.deepEqual(reactions, ["❌"]);
});
