"use strict";

/**
 * ZK Bot v2.7.0 — new command batch mock tests.
 *
 * Covers: noprefix toggle + dispatcher no-prefix behaviour,
 * TikTok download/search, anime search, Pinterest, fact,
 * joke, quote, define, currency, calc parser, QR,
 * wallpaper, meme and anime wallpaper. All network calls
 * are faked; no real Facebook connection.
 *
 * Run: node --test tests/zk-commands-v270.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const FORK = path.join(__dirname, "..");

// utils.js reads global.GoatBot.config.credentials at load time.
global.GoatBot = {
  config: {
    prefix: "_",
    credentials: { gmailAccount: {} },
    antiSuspend: {},
    adminBot: [],
    database: { autoRefreshThreadInfoFirstTime: false },
    hideNotiMessage: {},
    language: "en",
    adminOnly: { enable: false, ignoreCommand: [] }
  },
  configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
  commands: new Map(),
  aliases: new Map()
};
global.db = { allThreadData: [], allUserData: [], receivedTheFirstMessage: {} };
global.temp = { createThreadDataError: [] };
global.client = { countDown: {} };

const utils = require(path.join(FORK, "utils.js"));
global.utils = utils; // help.js destructures getPrefix from global.utils at load
const zkWeb = require(path.join(FORK, "scripts/cmds/assets/zkWeb.js"));
const noprefix = require(path.join(FORK, "scripts/cmds/noprefix.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const pinterest = require(path.join(FORK, "scripts/cmds/pinterest.js"));
const fact = require(path.join(FORK, "scripts/cmds/fact.js"));
const joke = require(path.join(FORK, "scripts/cmds/joke.js"));
const quote = require(path.join(FORK, "scripts/cmds/quote.js"));
const define = require(path.join(FORK, "scripts/cmds/define.js"));
const currency = require(path.join(FORK, "scripts/cmds/currency.js"));
const calc = require(path.join(FORK, "scripts/cmds/calc.js"));
const qr = require(path.join(FORK, "scripts/cmds/qr.js"));
const wallpaper = require(path.join(FORK, "scripts/cmds/wallpaper.js"));
const meme = require(path.join(FORK, "scripts/cmds/meme.js"));
const help = require(path.join(FORK, "scripts/cmds/help.js"));

const EVENT = { senderID: "999", threadID: "123", isGroup: true, messageID: "m1" };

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
    arrayBuffer: async () => bodyBuffer.buffer.slice(bodyBuffer.byteOffset, bodyBuffer.byteOffset + bodyBuffer.byteLength),
    body: Readable.from([bodyBuffer])
  };
}

function fakeThreadsData(initialData = {}) {
  const state = { data: { ...initialData }, sets: [] };
  return {
    state,
    get: async (_threadID, key) => {
      if (key === "data") return state.data;
      if (key?.startsWith("data.")) return state.data[key.slice(5)];
      return undefined;
    },
    set: async (_threadID, value, key) => {
      state.sets.push([key, value]);
      if (key?.startsWith("data.")) state.data[key.slice(5)] = value;
      return state.data;
    }
  };
}

// ---------- configs ----------

test("configs: all v2.7.0 commands are ZK Zihad originals with categories", () => {
  const commands = [noprefix, tiktok, pinterest, fact, joke, quote, define, currency, calc, qr, wallpaper, meme];
  const names = new Set();
  const aliases = new Set();
  for (const cmd of commands) {
    assert.equal(cmd.config.author, "ZK Zihad", cmd.config.name);
    assert.ok(cmd.config.category, cmd.config.name);
    assert.equal(typeof cmd.onStart, "function", cmd.config.name);
    assert.ok(!names.has(cmd.config.name), `duplicate ${cmd.config.name}`);
    names.add(cmd.config.name);
    for (const alias of cmd.config.aliases || []) {
      assert.ok(!aliases.has(alias), `duplicate alias ${alias}`);
      aliases.add(alias);
    }
  }
  assert.equal(noprefix.config.role, 2); // v3.1.7: bot-admin only
  assert.equal(tiktok.config.category, "download");
  assert.equal(pinterest.config.category, "image");
});

// ---------- zkWeb ----------

test("zkWeb: fetchJson parses JSON and classifies Cloudflare/HTTP errors", async () => {
  const ok = await zkWeb.fetchJson("https://example.test/data", {
    fetchImpl: async () => makeResponse({ json: { hello: "world" } })
  });
  assert.deepEqual(ok, { hello: "world" });

  await assert.rejects(
    zkWeb.fetchJson("https://example.test/blocked", {
      fetchImpl: async () => makeResponse({ status: 403, text: "Just a moment... Cloudflare" })
    }),
    (err) => err.code === "ZK_CLOUDFLARE"
  );
  await assert.rejects(
    zkWeb.fetchJson("https://example.test/missing", {
      fetchImpl: async () => makeResponse({ status: 404, text: "nope" })
    }),
    (err) => err.code === "ZK_HTTP" && err.status === 404
  );
});

test("zkWeb: fetchBuffer and downloadToTemp enforce size limits", async () => {
  await assert.rejects(
    zkWeb.fetchBuffer("https://example.test/big", {
      maxBytes: 4,
      fetchImpl: async () => makeResponse({ buffer: Buffer.from("12345"), headers: { "content-type": "image/png" } })
    }),
    (err) => err.code === "ZK_TOO_LARGE"
  );

  const file = await zkWeb.downloadToTemp("https://example.test/video.mp4", {
    maxBytes: 1024,
    prefix: "testdl",
    fetchImpl: async () => makeResponse({ buffer: Buffer.from("fake-video"), headers: { "content-type": "video/mp4" }, url: "https://cdn.test/video.mp4" })
  });
  assert.equal(file.size, 10);
  assert.match(file.path, /\.mp4$/);
  assert.equal(fs.readFileSync(file.path, "utf8"), "fake-video");
  await zkWeb.cleanupFiles(file.path, 0);
  assert.equal(fs.existsSync(file.path), false);
});

// ---------- noprefix ----------

test("noprefix: parseToggle accepts on/off words only", () => {
  assert.equal(noprefix._test.parseToggle("on"), true);
  assert.equal(noprefix._test.parseToggle("ENABLE"), true);
  assert.equal(noprefix._test.parseToggle("off"), false);
  assert.equal(noprefix._test.parseToggle("reset"), false);
  assert.equal(noprefix._test.parseToggle("maybe"), null);
});

// v3.1.7: no-prefix is a GLOBAL admin-only mode persisted
// in the globalData store (zkNoPrefix), not per-thread data.
function fakeGlobalData() {
  const store = new Map();
  return {
    store,
    get: async (key, _path, fallback) => {
      if (!store.has(key)) store.set(key, { ...(fallback || {}) });
      return store.get(key);
    },
    set: async (key, value) => { store.set(key, value); return value; }
  };
}

test("noprefix: on/off toggles the global admin mode", async () => {
  const globalData = fakeGlobalData();
  const message = fakeMessage();

  await noprefix._test.run({ event: EVENT, args: ["on"], message, globalData, prefix: "_" });
  assert.equal(replyText(message), "✅ No Prefix ON (admin)");
  assert.equal(globalData.store.get("zkNoPrefix").enabled, true);
  assert.equal(globalData.store.get("zkNoPrefix").updatedBy, "999");

  await noprefix._test.run({ event: EVENT, args: ["off"], message, globalData, prefix: "_" });
  assert.equal(replyText(message, 1), "✅ No Prefix OFF");
  assert.equal(globalData.store.get("zkNoPrefix").enabled, false);
});

test("noprefix: status and invalid args are one short line", async () => {
  const globalData = fakeGlobalData();
  await globalData.set("zkNoPrefix", { enabled: true });
  const message = fakeMessage();
  await noprefix._test.run({ event: EVENT, args: [], message, globalData, prefix: "_" });
  assert.equal(replyText(message), "✅ No Prefix ON (admin)");
  await noprefix._test.run({ event: EVENT, args: ["maybe"], message, globalData, prefix: "_" });
  assert.equal(replyText(message, 1), "❌ _noprefix on/off");
  assert.ok(!replyText(message).includes("\n"), "status reply is a single line");
});

test("utils.getPrefix always returns a real prefix (v3.1.7)", () => {
  global.db.allThreadData = [
    // legacy per-thread no-prefix data is ignored now
    { threadID: "123", data: { noPrefix: true, prefix: "", prefixBeforeNoPrefix: "_" } },
    { threadID: "456", data: { prefix: "!" } },
    { threadID: "789", data: {} }
  ];
  assert.equal(utils.getPrefix("123"), "_");
  assert.equal(utils.getPrefix("456"), "!");
  assert.equal(utils.getPrefix("789"), "_");
});

test("help: list uses tree box; details show the real prefix (v3.1.7)", async () => {
  global.GoatBot.commands.clear();
  global.GoatBot.commands.set("ping", {
    config: { name: "ping", category: "info", author: "ZK Zihad", role: 0, description: { en: "Ping" }, guide: { en: "{pn} — usage" } }
  });
  global.GoatBot.commands.set("guard", {
    config: { name: "guard", category: "owner", author: "ZK Zihad", role: 2, description: { en: "Guard" }, guide: { en: "{pn}" } }
  });

  const message = fakeMessage();
  await help.onStart({ message, args: [], event: { ...EVENT, body: "_help" }, role: 0 });
  assert.equal(message.replies.length, 1); // v3.4.2: page 1 only
  const text = replyText(message);
  assert.match(text, /^╭─「 ZK BOT 」\n│ Prefix: .* • Commands: \d+\n╰─◇\n\n╭─『 INFO 』\n│ ping\n╰─◇/);
  assert.match(text, /Page 1\/2 — type _help2$/);
  assert.match(text, /Prefix: .* • Commands: 2\n/);
  const page2 = fakeMessage();
  await help.onStart({ message: page2, args: [], event: { ...EVENT, body: "_help2" }, role: 0 });
  assert.match(replyText(page2), /╭─『 OWNER 』\n│ guard\n╰─◇/); // v2.9.40: full list for role 0 too

  // Details show the real prefix (thread prefix is always
  // real since v3.1.7; legacy noPrefix data is ignored).
  const detail = fakeMessage();
  await help.onStart({ message: detail, args: ["ping"], event: EVENT, role: 0 });
  assert.match(replyText(detail), /│ ✍️ Usage: _ping — usage/);
});

test("dispatcher: global admin no-prefix — admin bare works, member bare ignored (v3.1.7)", async () => {
  const calls = [];
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async (ctx) => {
      calls.push({ args: ctx.args, stripped: ctx.removeCommandNameFromBody() });
    }
  };
  global.GoatBot.commands = new Map([["ping", ping]]);
  global.GoatBot.aliases = new Map([["p", "ping"]]);
  global.GoatBot.config.adminBot = ["999"]; // sender 999 = bot admin
  global.utils = {
    ...utils,
    removeHomeDir: (x) => x,
    log: { info() {}, err() {} },
    getTime: () => "01/01/2026 00:00:00",
    getText: (_head, key, ...args) => `${key}:${args.join("|")}`,
    isNumber: (v) => !isNaN(parseFloat(v))
  };
  global.db.allThreadData = [{
    threadID: "123",
    adminIDs: [],
    settings: {},
    data: {},
    banned: { status: false }
  }];
  global.db.allUserData = [
    { userID: "999", name: "Admin User", banned: { status: false } },
    { userID: "555", name: "Member User", banned: { status: false } }
  ];
  global.db.receivedTheFirstMessage = { 123: true };
  // global no-prefix mode ON
  global.db.allGlobalData = [{ key: "zkNoPrefix", data: { enabled: true } }];

  const factory = require(path.join(FORK, "bot/handler/handlerEvents.js"));
  const handler = factory({}, {}, {}, {}, {}, {}, {}, {}, { get: async () => ({}), set: async () => {} });

  const chatMessage = fakeMessage();
  let handlers = await handler({ body: "hello everyone, kemon acho?", threadID: "123", senderID: "999", isGroup: true, messageID: "m1" }, chatMessage);
  await handlers.onStart();
  assert.equal(calls.length, 0);
  assert.equal(chatMessage.replies.length, 0);

  // member bare command: ignored (prefix required)
  const memberBare = fakeMessage();
  handlers = await handler({ body: "ping hi there", threadID: "123", senderID: "555", isGroup: true, messageID: "m1b" }, memberBare);
  await handlers.onStart();
  assert.equal(calls.length, 0);
  assert.equal(memberBare.replies.length, 0);

  // bot admin bare command: dispatched
  const bareMessage = fakeMessage();
  handlers = await handler({ body: "ping hi there", threadID: "123", senderID: "999", isGroup: true, messageID: "m2" }, bareMessage);
  await handlers.onStart();
  assert.deepEqual(calls[0], { args: ["hi", "there"], stripped: "hi there" });

  const prefixedMessage = fakeMessage();
  handlers = await handler({ body: "_ping again", threadID: "123", senderID: "999", isGroup: true, messageID: "m3" }, prefixedMessage);
  await handlers.onStart();
  assert.deepEqual(calls[1], { args: ["again"], stripped: "again" });

  const aliasMessage = fakeMessage();
  handlers = await handler({ body: "p alias works", threadID: "123", senderID: "999", isGroup: true, messageID: "m3b" }, aliasMessage);
  await handlers.onStart();
  assert.deepEqual(calls[2], { args: ["alias", "works"], stripped: "alias works" });

  const unknownMessage = fakeMessage();
  handlers = await handler({ body: "_unknowncmd", threadID: "123", senderID: "999", isGroup: true, messageID: "m4" }, unknownMessage);
  await handlers.onStart();
  assert.match(replyText(unknownMessage), /commandNotFound/);
});

// ---------- tiktok ----------

const TIKTOK_INFO = {
  id: "7244190446103104774",
  title: "Test TikTok title",
  duration: 12,
  play: "https://cdn.test/play.mp4",
  wmplay: "https://cdn.test/wm.mp4",
  hdplay: "https://cdn.test/hd.mp4",
  size: 1000,
  wm_size: 900,
  hd_size: 1200,
  play_count: 12345,
  digg_count: 678,
  author: { nickname: "Test Author", unique_id: "testauthor" }
};

test("tiktok: URL extraction and download choice", () => {
  assert.equal(tiktok._test.extractTikTokUrl("dekho https://vm.tiktok.com/abc123/ please"), "https://vm.tiktok.com/abc123/");
  assert.equal(tiktok._test.extractTikTokUrl("https://example.com/video"), null);
  // v2.9.77 spec change: SD no-watermark wins over HD
  // (the Facebook upload is the slow leg; smaller file
  // = faster send). HD only when SD is missing/oversized.
  assert.equal(tiktok._test.pickDownload(TIKTOK_INFO).label, "No watermark");
  assert.equal(tiktok._test.pickDownload({ ...TIKTOK_INFO, hd_size: 999 * 1024 * 1024 }).label, "No watermark");
  assert.equal(tiktok._test.videoUrlFor(TIKTOK_INFO), "https://www.tiktok.com/@testauthor/video/7244190446103104774");
});

test("tiktok: URL downloads via Lovetik primary (TikWM fallback unused)", async () => {
  const message = fakeMessage();
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("lovetik.app")) {
      return makeResponse({ json: { status: "ok", data: `<h3>Lovetik Title</h3><a href="https://v16m.tiktokcdn-us.com/x/video.mp4?mime_type=video_mp4">dl</a>` } });
    }
    if (u.includes("tikwm.com/api")) return makeResponse({ json: { code: 0, msg: "success", data: TIKTOK_INFO } });
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: u });
  };
  await tiktok._test.run(
    { event: EVENT, args: ["https://www.tiktok.com/@testauthor/video/7244190446103104774"], message },
    { fetchImpl, cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /Lovetik Title/);
  assert.ok(message.replies[0].attachment, "video attachment expected");
  assert.ok(!calls.some((u) => u.includes("tikwm.com/api/")), "TikWM not needed when Lovetik works");
});

test("tiktok: Lovetik failure falls back to TikWM download", async () => {
  const message = fakeMessage();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("lovetik.app")) return makeResponse({ json: { status: "error" } });
    if (u.includes("tikwm.com/api")) return makeResponse({ json: { code: 0, msg: "success", data: TIKTOK_INFO } });
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: u });
  };
  await tiktok._test.run(
    { event: EVENT, args: ["https://www.tiktok.com/@testauthor/video/7244190446103104774"], message },
    { fetchImpl, cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /Test TikTok title/);
  assert.ok(message.replies[0].attachment);
});

test("tiktok: plain text searches directly; list of 10, number downloads, next pages", async () => {
  const mkVideo = (i) => ({
    id: `70000000000000000${String(i).padStart(2, "0")}`,
    title: `Sasuke edit ${i}`,
    author: { nickname: `Editor ${i}`, unique_id: `editor${i}` }
  });
  const page1 = Array.from({ length: 12 }, (_, i) => mkVideo(i + 1));
  const page2 = [mkVideo(101)];
  const postCalls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("lovetik.app")) {
      return makeResponse({ json: { status: "ok", data: `<h3>Chosen Video</h3><a href="https://v16m.tiktokcdn-us.com/y/video.mp4?mime_type=video_mp4">dl</a>` } });
    }
    if (u.includes("/challenge/search")) {
      return makeResponse({ json: { code: 0, data: { challenge_list: [{ id: "cha1", cha_name: "sasukeuchiha" }] } } });
    }
    if (u.includes("/challenge/posts")) {
      // v2.9.71: challenge posts ride GET now — cursor
      // arrives in the query string (POST body kept as
      // the last-resort fallback path).
      const body = new URLSearchParams(opts.body || "");
      const cursor = new URL(u).searchParams.get("cursor") || body.get("cursor");
      postCalls.push(cursor);
      if (cursor === "cursor-2") {
        return makeResponse({ json: { code: 0, data: { videos: page2, cursor: null, hasMore: false } } });
      }
      return makeResponse({ json: { code: 0, data: { videos: page1, cursor: "cursor-2", hasMore: true } } });
    }
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: u });
  };

  const registry = new Map();
  const message = fakeMessage();
  await tiktok._test.run(
    { event: EVENT, args: ["Sasuke", "Uchiha"], message, commandName: "tiktok" },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  const listText = replyText(message);
  assert.match(listText, /TikTok Search: Sasuke Uchiha/);
  // v2.9.71 spec change: list rows are the cleaned
  // title only (no author suffix).
  assert.match(listText, /1\. Sasuke edit 1/);
  assert.doesNotMatch(listText, /Editor 1/);
  assert.match(listText, /10\. Sasuke edit 10/);
  assert.doesNotMatch(listText, /11\. Sasuke edit 11/);
  assert.match(listText, /next/);
  const session = [...registry.values()].at(-1);
  assert.equal(session.videos.length, 10);
  assert.equal(session.restVideos.length, 2);

  // number reply -> download that video
  const dlMessage = fakeMessage();
  await tiktok._test.handleReply(
    { event: { ...EVENT, body: "3" }, message: dlMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.ok(dlMessage.replies[0].attachment, "number reply downloads the video");
  assert.match(replyText(dlMessage), /Chosen Video/);

  // next -> local rest page, then cursor page
  const nextMessage = fakeMessage();
  await tiktok._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: nextMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.match(replyText(nextMessage), /1\. Sasuke edit 11/);
  const session2 = [...registry.values()].at(-1);
  const next2Message = fakeMessage();
  await tiktok._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: next2Message, Reply: session2, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.match(replyText(next2Message), /1\. Sasuke edit 101/);
  assert.ok(postCalls.includes("cursor-2"), "cursor paging used");

  // invalid number -> Banglish guidance
  const badMessage = fakeMessage();
  await tiktok._test.handleReply(
    { event: { ...EVENT, body: "99" }, message: badMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.match(replyText(badMessage), /Reply with a number from 1-10/);
});

test("tiktok: search block fails with ❌ reaction only", async () => {
  // v2.9.78 spec change: final failures are ❌
  // reactions on the command message, no error text.
  const blocked = fakeMessage();
  const reactions = [];
  blocked.reaction = async (emoji) => { reactions.push(emoji); };
  await tiktok._test.run(
    { event: EVENT, args: ["cat"], message: blocked },
    { fetchImpl: async () => makeResponse({ status: 403, text: "Just a moment... Cloudflare" }), sleep: async () => {} }
  );
  assert.equal(blocked.replies.length, 0, "no error text");
  assert.deepEqual(reactions, ["❌"]);
});

// ---------- pinterest ----------

test("pinterest: list of 10, reply number sends image, next pages, -v sends video", async () => {
  assert.deepEqual(pinterest._test.parseArgs(["cat", "wallpaper", "2"]), { query: "cat wallpaper", count: 2, mode: "image" });
  assert.deepEqual(pinterest._test.parseArgs(["cat"]), { query: "cat", count: 4, mode: "image" });
  assert.deepEqual(pinterest._test.parseArgs(["-v", "cat"]), { query: "cat", count: 4, mode: "video" });

  const mkPin = (i) => ({
    type: "pin",
    id: `pin${i}`,
    title: `Cat ${i}`,
    images: { "736x": { url: `https://i.pinimg.com/736x/cat${i}.jpg` } },
    pinner: { username: "catlover" }
  });
  const page1 = Array.from({ length: 12 }, (_, i) => mkPin(i + 1));
  const page2 = [mkPin(101), mkPin(102)];
  const searchCalls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("BaseSearchResource")) {
      const data = JSON.parse(decodeURIComponent(u.split("data=")[1]));
      searchCalls.push(data.options);
      if (data.options.scope === "videos") {
        const vpin = { ...mkPin(7), videos: { video_list: { V_720P: { url: "https://v1.pinimg.com/videos/cat.mp4", width: 720, height: 1280, duration: 5000 } } } };
        return makeResponse({ json: { resource_response: { data: { results: [vpin] }, bookmark: null } } });
      }
      if (data.options.bookmarks) {
        return makeResponse({ json: { resource_response: { data: { results: page2 }, bookmark: null } } });
      }
      return makeResponse({ json: { resource_response: { data: { results: [{ type: "story", title: "skip" }, ...page1] }, bookmark: "bm-page-2" } } });
    }
    if (u.endsWith(".mp4")) return makeResponse({ buffer: Buffer.from("mp4data"), headers: { "content-type": "video/mp4" }, url: u });
    return makeResponse({ buffer: Buffer.from("jpg"), headers: { "content-type": "image/jpeg" }, url: u });
  };

  const registry = new Map();
  const message = fakeMessage();
  await pinterest._test.run(
    { event: EVENT, args: ["cat"], message, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  const listText = replyText(message);
  assert.match(listText, /1\. Cat 1/);
  assert.match(listText, /10\. Cat 10/);
  assert.doesNotMatch(listText, /11\. Cat 11/);
  assert.match(listText, /next/);
  assert.equal(registry.size, 1);
  const [listID, session] = [...registry.entries()][0];
  assert.equal(session.pins.length, 10);
  assert.equal(session.restPins.length, 2);

  // reply number -> image
  const imgMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "3" }, message: imgMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.ok(imgMessage.replies[0].attachment, "number reply sends the image");
  assert.match(replyText(imgMessage), /Cat 3/);

  // reply next -> restPins page (2 pins), then bookmark page fetch
  const nextMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: nextMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.match(replyText(nextMessage), /1\. Cat 11/);
  assert.match(replyText(nextMessage), /page 2/);
  const session2 = [...registry.values()].at(-1);
  const next2Message = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: next2Message, Reply: session2, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.match(replyText(next2Message), /1\. Cat 101/);
  assert.ok(searchCalls.some((o) => Array.isArray(o.bookmarks) && o.bookmarks[0] === "bm-page-2"), "bookmark paging used");

  // -v video flow
  const vRegistry = new Map();
  const vMessage = fakeMessage();
  await pinterest._test.run(
    { event: EVENT, args: ["-v", "cat"], message: vMessage, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: vRegistry }
  );
  assert.match(replyText(vMessage), /🎬 Cat 7/);
  const [, vSession] = [...vRegistry.entries()][0];
  const vSendMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "1" }, message: vSendMessage, Reply: vSession, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: vRegistry }
  );
  assert.ok(vSendMessage.replies[0].attachment, "video reply sends the video file");
});

// ---------- fun local commands ----------

test("fact/joke/quote: local lists meet size requirements and format boxes", async () => {
  assert.ok(fact._test.FACTS.length >= 50);
  assert.ok(joke._test.JOKES.length >= 40);
  assert.ok(quote._test.QUOTES.length >= 40);

  const factMessage = fakeMessage();
  await fact._test.run({ event: EVENT, args: [], message: factMessage }, { random: () => 0 });
  assert.match(replyText(factMessage), /Did You Know/);
  assert.match(replyText(factMessage), /octopus/i);

  const apiFallback = fakeMessage();
  await fact._test.run(
    { event: EVENT, args: ["api"], message: apiFallback },
    { random: () => 0, fetchImpl: async () => makeResponse({ status: 500, text: "down" }) }
  );
  assert.match(replyText(apiFallback), /local fact/);

  const jokeMessage = fakeMessage();
  await joke._test.run({ event: EVENT, args: [], message: jokeMessage }, { random: () => 0 });
  assert.match(replyText(jokeMessage), /ZK Bot Joke/);

  const quoteMessage = fakeMessage();
  await quote._test.run({ event: EVENT, args: [], message: quoteMessage }, { random: () => 0 });
  assert.match(replyText(quoteMessage), /Steve Jobs/);
});

// ---------- define / currency / calc ----------

test("define: formats meanings and handles 404", async () => {
  const entry = {
    word: "brave",
    phonetic: "/breɪv/",
    phonetics: [{ text: "/breɪv/", audio: "https://cdn.test/brave.mp3" }],
    meanings: [{
      partOfSpeech: "adjective",
      synonyms: ["bold"],
      definitions: [{ definition: "Ready to face danger.", example: "She was brave.", synonyms: ["fearless"] }]
    }]
  };
  const message = fakeMessage();
  await define._test.run(
    { event: EVENT, args: ["brave"], message },
    { fetchImpl: async () => makeResponse({ json: [entry] }) }
  );
  assert.match(replyText(message), /Pronunciation: \/breɪv\//);
  assert.match(replyText(message), /Ready to face danger/);
  assert.match(replyText(message), /Synonyms: bold, fearless/);

  const missing = fakeMessage();
  await define._test.run(
    { event: EVENT, args: ["zzzz"], message: missing },
    { fetchImpl: async () => makeResponse({ status: 404, json: { title: "No Definitions Found" } }) }
  );
  assert.match(replyText(missing).replace(/║/g, " ").replace(/\s+/g, " "), /was not found/);
});

test("currency: parses args, converts and caches rates", async () => {
  assert.deepEqual(currency._test.parseCurrencyArgs(["100", "usd", "to", "bdt"]), { amount: 100, from: "USD", to: "BDT" });
  assert.deepEqual(currency._test.parseCurrencyArgs(["EUR", "USD"]), { amount: 1, from: "EUR", to: "USD" });

  currency._test.rateCache.clear();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return makeResponse({ json: { result: "success", rates: { BDT: 120.5 }, time_last_update_utc: "Fri, 18 Dec 2026" } });
  };
  const message = fakeMessage();
  await currency._test.run({ event: EVENT, args: ["100", "USD", "BDT"], message }, { fetchImpl, now: () => 1000 });
  assert.match(replyText(message), /12,050/);
  assert.match(replyText(message), /1 USD = 120\.5 BDT/);

  const second = fakeMessage();
  await currency._test.run({ event: EVENT, args: ["2", "USD", "BDT"], message: second }, { fetchImpl, now: () => 2000 });
  assert.equal(calls, 1, "second conversion should use cache");
});

test("calc: parser handles precedence, powers, functions and rejects unsafe input", async () => {
  const calcFn = calc._test.calculate;
  assert.equal(calcFn("2+3*4"), 14);
  assert.equal(calcFn("(2+3)*4"), 20);
  assert.equal(calcFn("2^3^2"), 512);
  assert.equal(calcFn("-5+sqrt(81)"), 4);
  assert.equal(calcFn("min(5,9)+max(2,7)"), 12);
  assert.equal(calcFn("10%3"), 1);
  assert.equal(calcFn("1.5e3+2E-2"), 1500.02);
  assert.ok(Math.abs(calcFn("sin(pi/2)") - 1) < 1e-12);
  assert.throws(() => calcFn("1/0"), /Division by zero/);
  assert.throws(() => calcFn("process.exit()"), /Unsupported character|Unknown name|Invalid number/);
  assert.throws(() => calcFn("1;2"), /Unsupported character/);
  assert.throws(() => calcFn("foo(1)"), /Unknown name/);
  assert.throws(() => calcFn("2^^3"), /Unexpected token/);

  const message = fakeMessage();
  await calc._test.run({ event: EVENT, args: ["(12+8)*3/4"], message });
  assert.match(replyText(message), /Result: 15/);
});

// ---------- qr / wallpaper / meme ----------

test("qr: builds URL, sends PNG and rejects overlong text", async () => {
  assert.match(qr._test.qrUrl("hello world"), /api\.qrserver\.com/);
  const message = fakeMessage();
  await qr._test.run(
    { event: EVENT, args: ["hello", "world"], message },
    { fetchImpl: async () => makeResponse({ buffer: Buffer.from("png"), headers: { "content-type": "image/png" } }), cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /QR Code/);
  assert.ok(message.replies[0].attachment);

  const long = fakeMessage();
  await qr._test.run({ event: EVENT, args: ["x".repeat(1001)], message: long }, {});
  assert.match(replyText(long), /Max 1000/);
});

test("wallpaper: seed URL and image send", async () => {
  assert.equal(wallpaper._test.wallpaperUrl("zk test"), "https://picsum.photos/seed/zk%20test/1920/1080");
  const message = fakeMessage();
  await wallpaper._test.run(
    { event: EVENT, args: ["nature"], message },
    { fetchImpl: async () => makeResponse({ buffer: Buffer.from("jpg"), headers: { "content-type": "image/jpeg" }, url: "https://fastly.picsum.photos/id/1/1920/1080.jpg" }), cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /Seed: nature/);
  assert.ok(message.replies[0].attachment);
});

test("meme: skips NSFW results and sends safe meme", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("meme-api.com")) {
      calls++;
      return makeResponse({
        json: calls === 1
          ? { title: "bad", url: "https://i.redd.it/bad.png", nsfw: true, spoiler: false }
          : { title: "Funny cat", url: "https://i.redd.it/cat.png", nsfw: false, spoiler: false, subreddit: "memes", author: "tester", ups: 42, postLink: "https://redd.it/test" }
      });
    }
    return makeResponse({ buffer: Buffer.from("png"), headers: { "content-type": "image/png" }, url: String(url) });
  };
  const message = fakeMessage();
  await meme._test.run({ event: EVENT, args: [], message }, { fetchImpl, cleanupDelayMs: 0 });
  // v2.9.9: candidates fetch concurrently (3 parallel gimme
  // calls); the NSFW one is skipped, a safe one is sent.
  assert.equal(calls, 3);
  assert.match(replyText(message), /Funny cat/);
  assert.match(replyText(message), /r\/memes/);
  assert.ok(message.replies[0].attachment);
});
