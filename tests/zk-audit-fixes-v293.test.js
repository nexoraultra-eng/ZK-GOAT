"use strict";

/**
 * ZK Bot v2.9.3 — command-audit fixes (by ZK Zihad).
 *
 * Covers the 2026-12-18 command audit fixes:
 *  - setrankup: unknown subcommand replies SyntaxError (no silence)
 *  - translate: AbortController timeouts, 429/quota fallthrough to
 *    Pollinations, Banglish error box, every path replies
 *  - appstore: timed fetch; network error vs empty results differ
 *  - rank: allUser[rank-1] guard (absent user renders fallback card)
 *  - emojimean: scrape timeout + local fallback + Banglish error box
 *  - tiktok: search via TikWM challenge/search + challenge/posts
 *    (live-verified 2026-12-18; /feed/search is Cloudflare 403),
 *    rate-limit retry, feed fallback, clearer blocked message;
 *    download path unchanged
 *  - hubble: zkWeb timeouts with text-only local fallback
 *
 * All network calls are faked; no real Facebook connection.
 *
 * Run: node --test tests/zk-audit-fixes-v293.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const FORK = path.join(__dirname, "..");

// Load-time globals used by the commands under test.
global.GoatBot = {
  config: { language: "en", prefix: "_" },
  commands: new Map(),
  aliases: new Map()
};
global.client = {};
global.utils = {
  drive: { uploadFile: async () => ({ id: "drive-id" }) },
  getStreamFromURL: async () => { throw new Error("no stream in tests"); },
  getExtFromUrl: () => "jpg",
  getTime: () => 1234567890,
  uploadZippyshare: async () => null,
  randomString: (n) => "x".repeat(n)
};

const setrankup = require(path.join(FORK, "scripts/cmds/setrankup.js"));
const translateCmd = require(path.join(FORK, "scripts/cmds/translate.js"));
const appstore = require(path.join(FORK, "scripts/cmds/appstore.js"));
const rank = require(path.join(FORK, "scripts/cmds/rank.js"));
const emojimean = require(path.join(FORK, "scripts/cmds/emojimean.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const hubble = require(path.join(FORK, "scripts/cmds/hubble.js"));

const EVENT = { senderID: "999", threadID: "123", isGroup: true, messageID: "m1", body: "", attachments: [] };

function fakeMessage() {
  const replies = [];
  const state = { syntaxErrors: 0 };
  return {
    replies,
    state,
    reply: async (payload) => {
      replies.push(payload);
      return { messageID: `r${replies.length}` };
    },
    SyntaxError: async () => {
      state.syntaxErrors += 1;
      replies.push("SYNTAX_ERROR");
      return { messageID: "syntax" };
    }
  };
}

function replyText(message, index = 0) {
  const payload = message.replies[index];
  return typeof payload === "string" ? payload : payload?.body || "";
}

function makeResponse({ status = 200, json, text, buffer, headers = {}, url = "" } = {}) {
  const bodyText = text ?? (json !== undefined ? JSON.stringify(json) : "");
  const bodyBuffer = buffer || Buffer.from(bodyText);
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (!headerMap.has("content-type")) headerMap.set("content-type", json !== undefined ? "application/json" : "text/plain");
  if (!headerMap.has("content-length")) headerMap.set("content-length", String(bodyBuffer.length));
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (name) => headerMap.get(String(name).toLowerCase()) || null },
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
    arrayBuffer: async () => bodyBuffer.buffer.slice(bodyBuffer.byteOffset, bodyBuffer.byteOffset + bodyBuffer.byteLength),
    body: Readable.from([bodyBuffer])
  };
}

// A fetch that hangs until its AbortSignal fires (like a stuck socket).
function hangingFetch() {
  return (url, options = {}) =>
    new Promise((_, reject) => {
      const signal = options.signal;
      if (!signal) return; // hangs forever without a signal
      if (signal.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
}

const getLangStub = (templates) => (key, ...args) => {
  let out = templates[key] || key;
  args.forEach((value, i) => {
    out = out.replace(`%${i + 1}`, String(value));
  });
  return out;
};

// ---------- 1. setrankup ----------

test("setrankup: unknown subcommand replies SyntaxError instead of silence", async () => {
  const message = fakeMessage();
  await setrankup.onStart({
    args: ["hello"],
    message,
    event: { ...EVENT, body: "_setrankup hello" },
    threadsData: { get: async () => ({ data: {} }), set: async () => {} },
    getLang: getLangStub({})
  });
  assert.equal(message.state.syntaxErrors, 1);
  assert.equal(message.replies.length, 1, "exactly one reply, no silence");
});

test("setrankup: no subcommand replies SyntaxError", async () => {
  const message = fakeMessage();
  await setrankup.onStart({
    args: [],
    message,
    event: { ...EVENT, body: "_setrankup" },
    threadsData: { get: async () => ({ data: {} }), set: async () => {} },
    getLang: getLangStub({})
  });
  assert.equal(message.state.syntaxErrors, 1);
});

test("setrankup: text subcommand still works", async () => {
  const message = fakeMessage();
  const sets = [];
  await setrankup.onStart({
    args: ["text", "hi"],
    message,
    event: { ...EVENT, body: "_setrankup text Congrats {userName}" },
    threadsData: {
      get: async () => ({ data: {} }),
      set: async (...a) => sets.push(a)
    },
    getLang: getLangStub({ changedMessage: "Changed rankup message to: %1" })
  });
  assert.equal(message.state.syntaxErrors, 0);
  assert.match(replyText(message), /Changed rankup message to:/);
  assert.equal(sets.length, 1);
});

// ---------- 2. translate ----------

test("translate: timedFetch aborts a hung socket with ZK_TIMEOUT", async () => {
  await assert.rejects(
    translateCmd._test.timedFetch("https://example.test/slow", {}, 50, hangingFetch()),
    (err) => err.code === "ZK_TIMEOUT" && /timeout/i.test(err.message)
  );
});

test("translate: Google 429 + MyMemory quota falls through to Pollinations", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("translate.googleapis.com")) return makeResponse({ status: 429, text: "rate limited" });
    if (u.includes("mymemory")) {
      return makeResponse({ json: { responseData: { translatedText: "MYMEMORY WARNING: USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" } } });
    }
    if (u.includes("pollinations")) return makeResponse({ text: "Halo dunia" });
    throw new Error(`unexpected url ${u}`);
  };
  const result = await translateCmd._test.translate("Hello world", "id", { fetchImpl, timeoutMs: 1000 });
  assert.equal(result.text, "Halo dunia");
});

test("translate: Google success path joins segments", async () => {
  const fetchImpl = async () =>
    makeResponse({ json: [[["Hola ", "Hello "], ["mundo", "world"]], null, "en"] });
  const result = await translateCmd._test.translate("Hello world", "es", { fetchImpl, timeoutMs: 1000 });
  assert.equal(result.text, "Hola mundo");
  assert.equal(result.lang, "en");
});

test("translate: every failure path replies with an English error box", async () => {
  const message = fakeMessage();
  const fetchImpl = async () => makeResponse({ status: 429, text: "rate limited" });
  await translateCmd._test.translateAndSendMessage(
    "Hello",
    "bn",
    message,
    getLangStub({ translateTo: "Translate from %1 to %2" }),
    { fetchImpl, timeoutMs: 1000 }
  );
  assert.equal(message.replies.length, 1, "must reply, never hang or stay silent");
  const text = replyText(message);
  assert.ok(text.includes("┌"), "zkBox tree-box style");
  assert.match(text, /Could not translate/);
  assert.match(text, /[Tt]ry again/);
});

test("translate: hung sockets end in a timeout error box, not a hang", async () => {
  const message = fakeMessage();
  await translateCmd._test.translateAndSendMessage(
    "Hello",
    "bn",
    message,
    getLangStub({ translateTo: "Translate from %1 to %2" }),
    { fetchImpl: hangingFetch(), timeoutMs: 50 }
  );
  assert.equal(message.replies.length, 1);
  assert.match(replyText(message), /timeout/i);
});

// ---------- 3. appstore ----------

const appstoreCtx = (message, args = ["pubg"]) => ({
  message,
  args,
  commandName: "appstore",
  envCommands: { appstore: { limitResult: 3 } },
  getLang: getLangStub({
    missingKeyword: "You haven't entered any keyword",
    noResult: "No result found for keyword %1"
  })
});

test("appstore: network/HTTP failure is an error box, not 'no result'", async () => {
  const message = fakeMessage();
  await appstore._test.run(appstoreCtx(message), {
    fetchImpl: async () => makeResponse({ status: 500, text: "server down" }),
    timeoutMs: 1000
  });
  const text = replyText(message);
  assert.ok(text.includes("┌"), "zkBox tree-box style");
  assert.match(text, /network\/server problem/);
  assert.doesNotMatch(text, /No result found/);
});

test("appstore: hung fetch times out into the error box", async () => {
  const message = fakeMessage();
  await appstore._test.run(appstoreCtx(message), {
    fetchImpl: hangingFetch(),
    timeoutMs: 50
  });
  const text = replyText(message);
  assert.match(text, /Could not search for apps/);
  assert.match(text, /took too long to respond/);
  assert.doesNotMatch(text, /No result found/);
});

test("appstore: empty results keep the noResult reply", async () => {
  const message = fakeMessage();
  await appstore._test.run(appstoreCtx(message, ["zzzznoapp"]), {
    fetchImpl: async () => makeResponse({ json: { resultCount: 0, results: [] } }),
    timeoutMs: 1000
  });
  assert.equal(replyText(message), "No result found for keyword zzzznoapp");
});

test("appstore: results list names and ratings", async () => {
  const message = fakeMessage();
  await appstore._test.run(appstoreCtx(message), {
    fetchImpl: async () =>
      makeResponse({
        json: {
          results: [
            {
              trackCensoredName: "Test Game",
              artistName: "Test Dev",
              formattedPrice: "Free",
              averageUserRating: 4.5,
              trackViewUrl: "https://apps.apple.com/app/test"
            }
          ]
        }
      }),
    timeoutMs: 1000
  });
  assert.match(replyText(message), /Test Game by Test Dev/);
  assert.match(replyText(message), /4\.5\/5/);
});

// ---------- 4. rank ----------

test("rank: resolveRankInfo guards absent users and empty lists", () => {
  const users = [
    { userID: "1", name: "A", exp: 50 },
    { userID: "2", name: "B", exp: 30 }
  ];
  assert.deepEqual(rank._test.resolveRankInfo(users, "2", "Fallback"), { rank: 2, total: 2, name: "B" });
  assert.deepEqual(rank._test.resolveRankInfo(users, "missing", "New User"), { rank: 3, total: 3, name: "New User" });
  assert.deepEqual(rank._test.resolveRankInfo(users, "missing"), { rank: 3, total: 3, name: "Unknown" });
  assert.deepEqual(rank._test.resolveRankInfo([], "missing", "Solo"), { rank: 1, total: 1, name: "Solo" });
  assert.deepEqual(rank._test.resolveRankInfo(undefined, "x"), { rank: 1, total: 1, name: "Unknown" });
});

test("rank: makeRankCard renders for a user absent from getAll (no crash)", async () => {
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
  const usersData = {
    get: async () => ({ exp: 10, name: "Fresh User" }),
    getAll: async () => [
      { userID: "other-1", name: "Other One", exp: 100 },
      { userID: "other-2", name: "Other Two", exp: 50 }
    ],
    getAvatarUrl: async () => png1x1
  };
  const threadsData = { get: async () => ({}) };
  const api = { resolvePhotoUrl: async (u) => u };
  const stream = await rank._test.makeRankCard("brand-new-user", usersData, threadsData, "123", 5, api);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.ok(Buffer.concat(chunks).length > 100, "a PNG card stream is produced");
});

// ---------- 5. emojimean ----------

test("emojimean: scrape fetch times out with ZK_TIMEOUT", async () => {
  await assert.rejects(
    emojimean._test.fetchText("https://www.emojiall.com/en/emoji/x", { fetchImpl: hangingFetch(), timeoutMs: 50 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
  await assert.rejects(
    emojimean._test.getEmojiMeaning("🔥", "en", { fetchImpl: hangingFetch(), timeoutMs: 50 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

test("emojimean: local fallback covers common emoji", () => {
  assert.match(emojimean._test.lookupLocalMeaning("🔥"), /Fire/);
  assert.match(emojimean._test.lookupLocalMeaning("❤️"), /Red heart/);
  assert.equal(emojimean._test.lookupLocalMeaning("🦄"), null);
});

test("emojimean: parses meaning from emojiall HTML", async () => {
  const meaningHtml =
    '<div class="emoji_card_list pages">' +
    '<div class="emoji_card_content px-4 py-3">Fire means hot or trending</div>' +
    '<div class="emoji_card_content px-4 py-3">Also used for excitement</div>' +
    "</div>";
  const fetchImpl = async (url) =>
    String(url).includes("/image/") ? makeResponse({ text: "<html></html>" }) : makeResponse({ text: meaningHtml });
  const result = await emojimean._test.getEmojiMeaning("🔥", "en", { fetchImpl, timeoutMs: 1000 });
  assert.equal(result.meaning, "Fire means hot or trending");
  assert.equal(result.moreMeaning, "Also used for excitement");
});

test("emojimean: failure path replies with an English error box (source)", () => {
  const src = fs.readFileSync(path.join(FORK, "scripts/cmds/emojimean.js"), "utf8");
  assert.ok(src.includes('errorBox("Emoji Meaning"'), "error replies use zkBox");
  assert.ok(src.includes("lookupLocalMeaning(emoji)"), "local fallback is consulted on scrape failure");
  assert.ok(src.includes("AbortController"), "scrape is time-boxed");
});

// ---------- 6. tiktok ----------

const CHALLENGE_VIDEO = {
  video_id: "7487984133965106450",
  title: "Cat video #cat",
  duration: 5,
  play_count: 259325090,
  digg_count: 1000,
  author: { unique_id: "catlover", nickname: "Cat Lover" }
};

function tikwmFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const u = String(url);
    calls.push(u);
    for (const [needle, handler] of routes) {
      if (u.includes(needle)) return typeof handler === "function" ? handler(u, options) : handler;
    }
    throw new Error(`unexpected url ${u}`);
  };
  return { fetchImpl, calls };
}

test("tiktok: search uses challenge/search + challenge/posts and normalizes video_id", async () => {
  const sleeps = [];
  const { fetchImpl, calls } = tikwmFetch([
    ["/challenge/search", makeResponse({ json: { code: 0, msg: "success", data: { challenge_list: [{ id: "7551", cha_name: "cat" }] } } })],
    ["/challenge/posts", makeResponse({ json: { code: 0, msg: "success", data: { videos: [CHALLENGE_VIDEO] } } })]
  ]);
  const videos = await tiktok._test.searchVideos("cat", { fetchImpl, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(videos.length, 1);
  assert.equal(videos[0].id, "7487984133965106450");
  assert.equal(tiktok._test.videoUrlFor(videos[0]), "https://www.tiktok.com/@catlover/video/7487984133965106450");
  assert.ok(calls.some((u) => u.includes("/challenge/search")));
  assert.ok(calls.some((u) => u.includes("/challenge/posts")));
  assert.ok(sleeps.includes(1100), "waits between TikWM calls for the 1 req/s free limit");
});

test("tiktok: search retries once on the TikWM 1 req/s limit reply", async () => {
  let searchCalls = 0;
  const { fetchImpl } = tikwmFetch([
    [
      "/challenge/search",
      () => {
        searchCalls += 1;
        if (searchCalls === 1) return makeResponse({ json: { code: -1, msg: "Free Api Limit: 1 request/second." } });
        return makeResponse({ json: { code: 0, msg: "success", data: { challenge_list: [{ id: "7551", cha_name: "cat" }] } } });
      }
    ],
    ["/challenge/posts", makeResponse({ json: { code: 0, msg: "success", data: { videos: [CHALLENGE_VIDEO] } } })]
  ]);
  const videos = await tiktok._test.searchVideos("cat", { fetchImpl, sleep: async () => {} });
  assert.equal(searchCalls, 2, "one patient retry after the limit reply");
  assert.equal(videos.length, 1);
});

test("tiktok: search falls back to feed/search when the challenge path is blocked", async () => {
  const { fetchImpl } = tikwmFetch([
    ["/challenge/search", makeResponse({ status: 403, text: "Just a moment... Cloudflare" })],
    ["/feed/search", makeResponse({ json: { code: 0, msg: "success", data: { videos: [{ ...CHALLENGE_VIDEO, id: "111" }] } } })]
  ]);
  const videos = await tiktok._test.searchVideos("cat", { fetchImpl, sleep: async () => {} });
  assert.equal(videos.length, 1);
  assert.equal(videos[0].id, "111");
});

test("tiktok: blocked search replies with a clear English message and link", async () => {
  const message = fakeMessage();
  await tiktok._test.run(
    { event: EVENT, args: ["search", "cat"], message },
    { fetchImpl: async () => makeResponse({ status: 403, text: "Just a moment... Cloudflare" }), sleep: async () => {} }
  );
  const text = replyText(message);
  assert.ok(text.includes("┌"), "zkBox tree-box style");
  // v2.9.71 spec change: the all-paths-failed error is
  // one plain line with no links (the search-yourself
  // URL line was dropped at ZK Zihad's direction).
  assert.match(text, /TikTok search failed\. Try again in a bit\./);
  assert.doesNotMatch(text, /https?:\/\//);
});

test("tiktok: search results render through run()", async () => {
  const message = fakeMessage();
  const { fetchImpl } = tikwmFetch([
    ["/challenge/search", makeResponse({ json: { code: 0, data: { challenge_list: [{ id: "7551", cha_name: "cat" }] } } })],
    ["/challenge/posts", makeResponse({ json: { code: 0, data: { videos: [CHALLENGE_VIDEO] } } })]
  ]);
  await tiktok._test.run({ event: EVENT, args: ["search", "cat"], message, commandName: "tiktok" }, { fetchImpl, sleep: async () => {}, onReplyRegistry: new Map() });
  assert.match(replyText(message), /TikTok Search: cat/);
  // v2.9.71 spec change: list rows are the cleaned
  // title only — no author line ("Cat video #cat" ->
  // "Cat video").
  assert.match(replyText(message), /1\. Cat video/);
  assert.doesNotMatch(replyText(message), /Cat Lover/);
  assert.match(replyText(message), /Reply with a number/);
});

test("tiktok: download path still works (unchanged)", async () => {
  const message = fakeMessage();
  const info = {
    id: "7244190446103104774",
    title: "Test TikTok title",
    duration: 12,
    play: "https://cdn.test/play.mp4",
    hdplay: "https://cdn.test/hd.mp4",
    size: 1000,
    hd_size: 1200,
    author: { nickname: "Test Author", unique_id: "testauthor" }
  };
  const fetchImpl = async (url) => {
    if (String(url).includes("tikwm.com/api")) return makeResponse({ json: { code: 0, msg: "success", data: info } });
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: String(url) });
  };
  await tiktok._test.run(
    { event: EVENT, args: ["https://www.tiktok.com/@testauthor/video/7244190446103104774"], message },
    { fetchImpl, cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /Test TikTok title/);
  assert.ok(message.replies[0].attachment, "video attachment expected");
});

// ---------- 7. hubble ----------

test("hubble: parseDateText validates mm-dd input", () => {
  assert.equal(hubble._test.parseDateText("01-01"), "January 1");
  assert.equal(hubble._test.parseDateText("12/25"), "December 25");
  assert.equal(hubble._test.parseDateText("13-01"), null);
  assert.equal(hubble._test.parseDateText("hello"), null);
  assert.equal(hubble._test.parseDateText(undefined), null);
});

test("hubble: resolveImage extracts og:image and returns null without one", async () => {
  const withImage = await hubble._test.resolveImage("https://science.nasa.gov/asset/test", {
    fetchImpl: async () => makeResponse({ text: '<meta property="og:image" content="https://nasa.test/img.jpg?a=1&amp;b=2">' }),
    timeoutMs: 1000
  });
  assert.equal(withImage, "https://nasa.test/img.jpg?a=1&b=2");

  const withoutImage = await hubble._test.resolveImage("https://science.nasa.gov/asset/test", {
    fetchImpl: async () => makeResponse({ text: "<html>no image here</html>" }),
    timeoutMs: 1000
  });
  assert.equal(withoutImage, null, "null keeps the text-only local fallback");
});

test("hubble: resolveImage times out instead of stalling", async () => {
  await assert.rejects(
    hubble._test.resolveImage("https://science.nasa.gov/asset/slow", { fetchImpl: hangingFetch(), timeoutMs: 50 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

test("hubble: network steps are time-boxed via zkWeb (source)", () => {
  const src = fs.readFileSync(path.join(FORK, "scripts/cmds/hubble.js"), "utf8");
  assert.ok(src.includes("timeoutMs: deps.timeoutMs ?? 8000"), "page fetch capped at 8s");
  assert.ok(src.includes("timeoutMs: 10000"), "image download capped at 10s (v2.9.9 speed)");
  assert.ok(!src.includes("httpGetBuffer"), "old uncapped helpers gone");
  assert.ok(src.includes("Local fallback"), "text-only fallback kept");
});
