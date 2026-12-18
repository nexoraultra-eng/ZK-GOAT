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
const anisearch = require(path.join(FORK, "scripts/cmds/anisearch.js"));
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
const aniwallpaper = require(path.join(FORK, "scripts/cmds/aniwallpaper.js"));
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
  const commands = [noprefix, tiktok, anisearch, pinterest, fact, joke, quote, define, currency, calc, qr, wallpaper, meme, aniwallpaper];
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
  assert.equal(noprefix.config.role, 1);
  assert.equal(tiktok.config.category, "download");
  assert.equal(anisearch.config.category, "anime");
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

test("noprefix: on saves previous prefix; off restores custom prefix", async () => {
  const threadsData = fakeThreadsData({ prefix: "!" });
  const message = fakeMessage();

  await noprefix._test.run({ event: EVENT, args: ["on"], message, threadsData, prefix: "!" });
  assert.match(replyText(message), /No Prefix ON/);
  assert.equal(threadsData.state.data.noPrefix, true);
  assert.equal(threadsData.state.data.prefix, "");
  assert.equal(threadsData.state.data.prefixBeforeNoPrefix, "!");

  await noprefix._test.run({ event: EVENT, args: ["off"], message, threadsData, prefix: "" });
  assert.match(replyText(message, 1), /No Prefix OFF/);
  assert.match(replyText(message, 1), /Prefix fire esheche: !/);
  assert.equal(threadsData.state.data.noPrefix, false);
  assert.equal(threadsData.state.data.prefix, "!");
  assert.equal(threadsData.state.data.prefixBeforeNoPrefix, null);
});

test("noprefix: off with default previous prefix resets to global default", async () => {
  const threadsData = fakeThreadsData({});
  const message = fakeMessage();
  await noprefix._test.run({ event: EVENT, args: ["on"], message, threadsData, prefix: "_" });
  assert.equal(threadsData.state.data.prefixBeforeNoPrefix, "_");
  await noprefix._test.run({ event: EVENT, args: ["off"], message, threadsData, prefix: "" });
  assert.equal(threadsData.state.data.prefix, null);
  assert.match(replyText(message, 1), /Prefix fire esheche: _/);
});

test("noprefix: status and invalid args are friendly", async () => {
  const threadsData = fakeThreadsData({ noPrefix: true, prefix: "", prefixBeforeNoPrefix: "_" });
  const message = fakeMessage();
  await noprefix._test.run({ event: EVENT, args: [], message, threadsData, prefix: "" });
  assert.match(replyText(message), /Mode: ON/);
  await noprefix._test.run({ event: EVENT, args: ["maybe"], message, threadsData, prefix: "" });
  assert.match(replyText(message, 1), /Bujhlam na/);
});

test("utils.getPrefix returns empty string for no-prefix threads", () => {
  global.db.allThreadData = [
    { threadID: "123", data: { noPrefix: true, prefix: "", prefixBeforeNoPrefix: "_" } },
    { threadID: "456", data: { prefix: "!" } },
    { threadID: "789", data: {} }
  ];
  assert.equal(utils.getPrefix("123"), "");
  assert.equal(utils.getPrefix("456"), "!");
  assert.equal(utils.getPrefix("789"), "_");
});

test("help: no-prefix thread list uses tree box with bare command names", async () => {
  global.GoatBot.commands.clear();
  global.GoatBot.commands.set("ping", {
    config: { name: "ping", category: "info", author: "ZK Zihad", role: 0, description: { en: "Ping" }, guide: { en: "{pn} — usage" } }
  });
  global.GoatBot.commands.set("guard", {
    config: { name: "guard", category: "owner", author: "ZK Zihad", role: 2, description: { en: "Guard" }, guide: { en: "{pn}" } }
  });

  const message = fakeMessage();
  await help.onStart({ message, args: [], event: EVENT, role: 0 });
  const text = replyText(message);
  assert.match(text, /^┌───── INFO ⬤/);
  assert.match(text, /│ ping/);
  assert.doesNotMatch(text, /guard/); // role-2 command hidden from role 0
  assert.match(text, /Currently, the bot has 1 commands/);
  assert.match(text, /└──────────⬤$/);

  // Details on a no-prefix thread show the bare command name.
  const detail = fakeMessage();
  await help.onStart({ message: detail, args: ["ping"], event: EVENT, role: 0 });
  assert.match(replyText(detail), /│ ping — usage/);
  assert.doesNotMatch(replyText(detail), /_ping/);
});

test("dispatcher: no-prefix thread dispatches bare + prefixed commands, ignores chat", async () => {
  const calls = [];
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async (ctx) => {
      calls.push({ args: ctx.args, stripped: ctx.removeCommandNameFromBody() });
    }
  };
  global.GoatBot.commands = new Map([["ping", ping]]);
  global.GoatBot.aliases = new Map([["p", "ping"]]);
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
    data: { noPrefix: true, prefix: "", prefixBeforeNoPrefix: "_" },
    banned: { status: false }
  }];
  global.db.allUserData = [{ userID: "999", name: "Test User", banned: { status: false } }];
  global.db.receivedTheFirstMessage = { 123: true };

  const factory = require(path.join(FORK, "bot/handler/handlerEvents.js"));
  const handler = factory({}, {}, {}, {}, {}, {}, {}, {}, { get: async () => ({}), set: async () => {} });

  const chatMessage = fakeMessage();
  let handlers = await handler({ body: "hello everyone, kemon acho?", threadID: "123", senderID: "999", isGroup: true, messageID: "m1" }, chatMessage);
  await handlers.onStart();
  assert.equal(calls.length, 0);
  assert.equal(chatMessage.replies.length, 0);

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
  assert.equal(tiktok._test.pickDownload(TIKTOK_INFO).label, "HD no watermark");
  assert.equal(tiktok._test.pickDownload({ ...TIKTOK_INFO, hd_size: 999 * 1024 * 1024 }).label, "No watermark");
  assert.equal(tiktok._test.videoUrlFor(TIKTOK_INFO), "https://www.tiktok.com/@testauthor/video/7244190446103104774");
});

test("tiktok: download sends video attachment with caption", async () => {
  const message = fakeMessage();
  const fetchImpl = async (url) => {
    if (String(url).includes("tikwm.com/api")) return makeResponse({ json: { code: 0, msg: "success", data: TIKTOK_INFO } });
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: String(url) });
  };
  await tiktok._test.run(
    { event: EVENT, args: ["https://www.tiktok.com/@testauthor/video/7244190446103104774"], message },
    { fetchImpl, cleanupDelayMs: 0 }
  );
  assert.match(replyText(message), /Test TikTok title/);
  assert.ok(message.replies[0].attachment, "video attachment expected");
});

test("tiktok: search lists results; Cloudflare block falls back to search page", async () => {
  const message = fakeMessage();
  const fetchImpl = async () => makeResponse({
    json: { code: 0, data: { videos: [TIKTOK_INFO] } }
  });
  await tiktok._test.run({ event: EVENT, args: ["search", "cat"], message }, { fetchImpl });
  assert.match(replyText(message), /TikTok Search: cat/);
  assert.match(replyText(message), /Test Author/);

  const blocked = fakeMessage();
  await tiktok._test.run(
    { event: EVENT, args: ["search", "cat"], message: blocked },
    { fetchImpl: async () => makeResponse({ status: 403, text: "Just a moment... Cloudflare" }) }
  );
  assert.match(replyText(blocked).replace(/║/g, " ").replace(/\s+/g, " "), /block koreche/);
  assert.match(replyText(blocked), /tiktok\.com\/search\?q=cat/);
});

// ---------- anisearch / pinterest ----------

test("anisearch: Kitsu result formats and sends cover", async () => {
  const item = {
    id: "1555",
    attributes: {
      canonicalTitle: "Naruto: Shippuuden",
      slug: "naruto-shippuden",
      averageRating: "82.5",
      episodeCount: 500,
      status: "finished",
      subtype: "TV",
      startDate: "2007-02-15",
      synopsis: "Naruto returns after training.",
      posterImage: { large: "https://cdn.test/poster.jpg" }
    }
  };
  const message = fakeMessage();
  const fetchImpl = async (url) => {
    if (String(url).includes("kitsu.io")) return makeResponse({ json: { data: [item] } });
    return makeResponse({ buffer: Buffer.from("jpg"), headers: { "content-type": "image/jpeg" }, url: String(url) });
  };
  await anisearch._test.run({ event: EVENT, args: ["Naruto"], message }, { fetchImpl, cleanupDelayMs: 0 });
  assert.match(replyText(message), /Naruto: Shippuuden/);
  assert.match(replyText(message), /Score: 8\.3\/10/);
  assert.match(replyText(message), /Episodes: 500/);
  assert.ok(message.replies[0].attachment);
});

test("pinterest: parse args, search JSON and send images", async () => {
  assert.deepEqual(pinterest._test.parseArgs(["cat", "wallpaper", "2"]), { query: "cat wallpaper", count: 2 });
  assert.deepEqual(pinterest._test.parseArgs(["cat"]), { query: "cat", count: 4 });

  const pin = {
    type: "pin",
    id: "pin1",
    title: "Cute cat",
    images: { "736x": { url: "https://i.pinimg.com/736x/cat.jpg" } },
    pinner: { username: "catlover" }
  };
  const message = fakeMessage();
  const fetchImpl = async (url) => {
    if (String(url).includes("BaseSearchResource")) {
      return makeResponse({ json: { resource_response: { data: { results: [{ type: "story", title: "skip" }, pin] } } } });
    }
    return makeResponse({ buffer: Buffer.from("jpg"), headers: { "content-type": "image/jpeg" }, url: String(url) });
  };
  await pinterest._test.run({ event: EVENT, args: ["cat", "1"], message }, { fetchImpl, cleanupDelayMs: 0 });
  assert.match(replyText(message), /Pinterest: cat/);
  assert.match(replyText(message), /Cute cat — @catlover/);
  assert.ok(message.replies[0].attachment);
});

// ---------- fun local commands ----------

test("fact/joke/quote: local lists meet size requirements and format boxes", async () => {
  assert.ok(fact._test.FACTS.length >= 50);
  assert.ok(joke._test.JOKES.length >= 40);
  assert.ok(quote._test.QUOTES.length >= 40);

  const factMessage = fakeMessage();
  await fact._test.run({ event: EVENT, args: [], message: factMessage }, { random: () => 0 });
  assert.match(replyText(factMessage), /Did You Know/);
  assert.match(replyText(factMessage), /Octopus/);

  const apiFallback = fakeMessage();
  await fact._test.run(
    { event: EVENT, args: ["api"], message: apiFallback },
    { random: () => 0, fetchImpl: async () => makeResponse({ status: 500, text: "down" }) }
  );
  assert.match(replyText(apiFallback), /local fact dilam/);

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
  assert.match(replyText(missing).replace(/║/g, " ").replace(/\s+/g, " "), /pawa jayni/);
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

// ---------- qr / wallpaper / meme / aniwallpaper ----------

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

test("aniwallpaper: category validation, nekos.best UA and credit caption", async () => {
  assert.equal(aniwallpaper._test.parseCategory([]), "waifu");
  assert.equal(aniwallpaper._test.parseCategory(["neko"]), "neko");
  assert.equal(aniwallpaper._test.parseCategory(["bad"]), null);

  let seenUa = "";
  const fetchImpl = async (url, options) => {
    if (String(url).includes("nekos.best/api")) {
      seenUa = options.headers["User-Agent"];
      return makeResponse({
        json: { results: [{ url: "https://nekos.best/api/v2/neko/test.png", artist_name: "Artist", source_url: "https://example.test/art", dimensions: { width: 800, height: 1200 } }] }
      });
    }
    return makeResponse({ buffer: Buffer.from("png"), headers: { "content-type": "image/png" }, url: String(url) });
  };
  const message = fakeMessage();
  await aniwallpaper._test.run({ event: EVENT, args: ["neko"], message }, { fetchImpl, cleanupDelayMs: 0 });
  assert.match(seenUa, /ZKBot\/2\.7/);
  assert.match(replyText(message), /Category: neko/);
  assert.match(replyText(message), /Artist: Artist/);
  assert.ok(message.replies[0].attachment);
});
