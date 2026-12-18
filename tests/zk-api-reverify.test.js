"use strict";

/**
 * ZK Bot — external API re-verification fixes (2026-12-18, by ZK Zihad).
 *
 * Live re-test findings covered here:
 *  - translate: Google gtx 429s from datacenter IPs and MyMemory's
 *    per-IP quota exhausts (429); Pollinations' alias routing
 *    intermittently 400s, so the AI fallback is POST-first with a
 *    transient retry, then GET (model=openai-fast).
 *  - gpt: Pollinations POST retries transient alias/rate-limit
 *    errors, GET fallback asks for openai-fast (the only anonymous
 *    model), and every provider call is deadline-wrapped.
 *  - weather/avatar/emojimix/moon/texttoimage: zkFca's fetch path
 *    has no socket timeout, so command-level deadlines wrap them.
 *  - sticker: send failures (incl. unverified sticker IDs) reply
 *    with a Banglish error box instead of failing silently;
 *    thumbnail fetch is time-boxed.
 *  - update/cmd/event/setavt: fetch paths carry the same deadline
 *    their axios fallbacks always had.
 *  - emojimean: Canvas.loadImage loads are time-boxed.
 *
 * All network calls are faked; no real Facebook connection.
 *
 * Run: node --test tests/zk-api-reverify.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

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
  randomString: (n) => "x".repeat(n)
};

const translateCmd = require(path.join(FORK, "scripts/cmds/translate.js"));
const gpt = require(path.join(FORK, "scripts/cmds/gpt.js"));
const weather = require(path.join(FORK, "scripts/cmds/weather.js"));
const avatar = require(path.join(FORK, "scripts/cmds/avatar.js"));
const emojimix = require(path.join(FORK, "scripts/cmds/emojimix.js"));
const moon = require(path.join(FORK, "scripts/cmds/moon.js"));
const texttoimage = require(path.join(FORK, "scripts/cmds/texttoimage.js"));
const sticker = require(path.join(FORK, "scripts/cmds/sticker.js"));
const update = require(path.join(FORK, "scripts/cmds/update.js"));
const emojimean = require(path.join(FORK, "scripts/cmds/emojimean.js"));

function jsonRes(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}
function textRes(status, text) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => { throw new Error("not json"); },
    text: async () => text
  };
}
const noSleep = async () => {};
const never = () => new Promise(() => {});

// ---------------- translate ----------------

test("translate: Google 429 + MyMemory quota fall through to Pollinations POST", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push(url);
    if (url.includes("translate.googleapis.com")) return textRes(429, "Too Many Requests");
    if (url.includes("api.mymemory.translated.net")) {
      return jsonRes(429, { responseStatus: 429, responseData: { translatedText: "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" } });
    }
    if (url === "https://text.pollinations.ai/openai") {
      assert.equal(options.method, "POST");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "openai-fast");
      return jsonRes(200, { choices: [{ message: { content: "হ্যালো বন্ধু" } }] });
    }
    throw new Error(`unexpected url ${url}`);
  };
  const result = await translateCmd._test.translate("hello friend", "bn", { fetchImpl, sleep: noSleep });
  assert.equal(result.text, "হ্যালো বন্ধু");
  assert.ok(calls.some((u) => u.includes("text.pollinations.ai/openai")));
});

test("translate: Pollinations POST alias-400 retries once and succeeds", async () => {
  let postCount = 0;
  const fetchImpl = async (url) => {
    if (url.includes("translate.googleapis.com")) return textRes(429, "Too Many Requests");
    if (url.includes("api.mymemory.translated.net")) return textRes(429, "quota");
    if (url === "https://text.pollinations.ai/openai") {
      postCount += 1;
      if (postCount === 1) {
        return textRes(400, JSON.stringify({ success: false, error: { message: "Invalid model or alias" } }));
      }
      return jsonRes(200, { choices: [{ message: { content: "হ্যালো" } }] });
    }
    throw new Error(`unexpected url ${url}`);
  };
  const result = await translateCmd._test.translate("hello", "bn", { fetchImpl, sleep: noSleep });
  assert.equal(result.text, "হ্যালো");
  assert.equal(postCount, 2);
});

test("translate: Pollinations POST failure falls to GET with model=openai-fast", async () => {
  const fetchImpl = async (url) => {
    if (url.includes("translate.googleapis.com")) return textRes(429, "Too Many Requests");
    if (url.includes("api.mymemory.translated.net")) return textRes(429, "quota");
    if (url === "https://text.pollinations.ai/openai") return textRes(500, "boom");
    if (url.startsWith("https://text.pollinations.ai/")) {
      assert.ok(url.includes("model=openai-fast"), `GET fallback must ask openai-fast: ${url}`);
      return textRes(200, "হ্যালো বন্ধু");
    }
    throw new Error(`unexpected url ${url}`);
  };
  const result = await translateCmd._test.translate("hello friend", "bn", { fetchImpl, sleep: noSleep });
  assert.equal(result.text, "হ্যালো বন্ধু");
});

test("translate: long-prompt GET failure falls to a short-prompt GET", async () => {
  const fetchImpl = async (url) => {
    if (url.includes("translate.googleapis.com")) return textRes(429, "Too Many Requests");
    if (url.includes("api.mymemory.translated.net")) return textRes(429, "quota");
    if (url === "https://text.pollinations.ai/openai") return textRes(400, "Invalid model or alias");
    if (url.startsWith("https://text.pollinations.ai/")) {
      if (url.includes(encodeURIComponent("Translate to bn:"))) return textRes(200, "হ্যালো বন্ধু");
      return textRes(400, "Invalid model or alias");
    }
    throw new Error(`unexpected url ${url}`);
  };
  const result = await translateCmd._test.translate("hello friend", "bn", { fetchImpl, sleep: noSleep });
  assert.equal(result.text, "হ্যালো বন্ধু");
});

test("translate: every source failing still replies a Banglish error box", async () => {
  const replies = [];
  const message = { reply: async (payload) => { replies.push(payload); return { messageID: "r1" }; } };
  const fetchImpl = async () => textRes(503, "down");
  await translateCmd._test.translateAndSendMessage(
    "hello", "bn", message, (key, a, b) => `${key}:${a}->${b}`,
    { fetchImpl, sleep: noSleep }
  );
  assert.equal(replies.length, 1);
  assert.match(String(replies[0]), /Translate korte parlam na/);
});

// ---------------- gpt ----------------

test("gpt: Pollinations POST alias-400 retries the same model and succeeds", async () => {
  let postCount = 0;
  const result = await gpt._test.chatCompletion(
    [{ role: "user", content: "hi" }],
    {
      geminiKey: "", openaiKey: "", sleep: noSleep,
      httpPostJson: async () => {
        postCount += 1;
        if (postCount === 1) throw new Error("HTTP 400");
        return { choices: [{ message: { content: "hello!" } }] };
      },
      httpGetText: async () => { throw new Error("GET should not run"); }
    }
  );
  assert.equal(result, "hello!");
  assert.equal(postCount, 2);
});

test("gpt: POST models exhausted -> plain POST (user words only) succeeds", async () => {
  const postBodies = [];
  const result = await gpt._test.chatCompletion(
    [{ role: "system", content: "sys" }, { role: "user", content: "question" }],
    {
      geminiKey: "", openaiKey: "", sleep: noSleep,
      httpPostJson: async (url, body) => {
        postBodies.push(body);
        const plain = body.messages.length === 1 && body.messages[0].content === "question";
        if (!plain) throw new Error("HTTP 400");
        return { choices: [{ message: { content: "plain answer" } }] };
      },
      httpGetText: async () => { throw new Error("GET should not run"); }
    }
  );
  assert.equal(result, "plain answer");
  assert.ok(postBodies.some((b) => b.messages.length === 1 && b.messages[0].content === "question"));
});

test("gpt: all POST stages exhausted -> GET fallback uses openai-fast", async () => {
  let getUrl = "";
  const result = await gpt._test.chatCompletion(
    [{ role: "system", content: "sys" }, { role: "user", content: "question" }],
    {
      geminiKey: "", openaiKey: "", sleep: noSleep,
      httpPostJson: async () => { throw new Error("HTTP 402"); },
      httpGetText: async (url) => { getUrl = url; return "answer"; }
    }
  );
  assert.equal(result, "answer");
  assert.ok(getUrl.includes("model=openai-fast"), getUrl);
  assert.ok(getUrl.includes(encodeURIComponent("question")), getUrl);
});

test("gpt: a hung provider call hits the deadline instead of hanging", async () => {
  await assert.rejects(
    gpt._test.chatCompletion(
      [{ role: "user", content: "hi" }],
      {
        geminiKey: "", openaiKey: "", sleep: noSleep,
        postTimeoutMs: 30, getTimeoutMs: 30,
        httpPostJson: never,
        httpGetText: never
      }
    ),
    /timeout|deri koreche/i
  );
});

test("gpt: transient error classification", () => {
  assert.equal(gpt._test.isTransientAiError(new Error("HTTP 400")), true);
  assert.equal(gpt._test.isTransientAiError(new Error("HTTP 402")), true);
  assert.equal(gpt._test.isTransientAiError(new Error("Invalid model or alias")), true);
  assert.equal(gpt._test.isTransientAiError(new Error("HTTP 401")), false);
});

test("gpt: generateImage falls through OpenAI failure to Pollinations buffer", async () => {
  const buf = await gpt._test.generateImage("a cat", {
    openaiKey: "test-key",
    httpPostJson: async () => { throw new Error("HTTP 401"); },
    httpGetBuffer: async (url) => {
      assert.ok(url.includes("image.pollinations.ai"), url);
      return Buffer.alloc(2048, 1);
    }
  });
  assert.equal(buf.length, 2048);
});

// ---------------- weather ----------------

test("weather: fetchWeather returns place + forecast with live shape", async () => {
  const { place, forecast } = await weather._test.fetchWeather("Dhaka", {
    httpGetJson: async (url) => {
      if (url.includes("geocoding-api")) return { results: [{ name: "Dhaka", latitude: 23.71, longitude: 90.41, timezone: "Asia/Dhaka" }] };
      return { current: { temperature_2m: 21.3 }, daily: { time: ["2026-12-18"] } };
    }
  });
  assert.equal(place.name, "Dhaka");
  assert.equal(forecast.current.temperature_2m, 21.3);
});

test("weather: hung geocoding call rejects with ZK_TIMEOUT", async () => {
  await assert.rejects(
    weather._test.fetchWeather("Dhaka", { httpGetJson: never, timeoutMs: 30 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

// ---------------- image commands: deadlines ----------------

test("avatar: fetchAvatar builds DiceBear 9.x URL and times out when hung", async () => {
  let seenUrl = "";
  const buf = await avatar._test.fetchAvatar("adventurer", "ZK", "#00bfff", {
    httpGetBuffer: async (url) => { seenUrl = url; return Buffer.from([0x89, 0x50]); }
  });
  assert.ok(seenUrl.startsWith("https://api.dicebear.com/9.x/adventurer/png?"), seenUrl);
  assert.ok(seenUrl.includes("backgroundColor=00bfff"), seenUrl);
  assert.equal(buf.length, 2);

  await assert.rejects(
    avatar._test.fetchAvatar("adventurer", "ZK", "", { httpGetBuffer: never, timeoutMs: 30 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

test("emojimix: fetchMix returns null for tiny buffers and times out when hung", async () => {
  const tiny = await emojimix._test.fetchMix("😀", "🥰", { httpGetBuffer: async () => Buffer.alloc(10) });
  assert.equal(tiny, null);
  await assert.rejects(
    emojimix._test.fetchMix("😀", "🥰", { httpGetBuffer: never, timeoutMs: 30 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

test("moon: fetchPhaseImage falls to the next phase URL, then null", async () => {
  const seen = [];
  const buf = await moon._test.fetchPhaseImage(15, {
    httpGetBuffer: async (url) => {
      seen.push(url);
      if (url.includes("h-phase-15")) throw new Error("HTTP 404");
      return Buffer.alloc(2048, 7);
    }
  });
  assert.equal(buf.length, 2048);
  assert.equal(seen.length, 2);

  const none = await moon._test.fetchPhaseImage(15, { httpGetBuffer: never, timeoutMs: 20 });
  assert.equal(none, null);
});

test("texttoimage: hung Pollinations image rejects with ZK_TIMEOUT", async () => {
  await assert.rejects(
    texttoimage._test.generateImage("a cat", { openaiKey: "", httpGetBuffer: never, bufferTimeoutMs: 30 }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

// ---------------- sticker ----------------

test("sticker: sendStickerSafe passes the pack id + emoji fallback through", async () => {
  const replies = [];
  let sent = null;
  await sticker._test.sendStickerSafe(
    {
      api: {}, event: { threadID: "1" },
      message: { reply: async (p) => { replies.push(p); } },
      pack: sticker._test.STICKER_PACKS.heart
    },
    { sendSticker: async (args) => { sent = args; return "ok"; } }
  );
  assert.equal(sent.stickerId, "369239343222814");
  assert.equal(sent.fallbackEmoji, "❤️");
  assert.equal(replies.length, 0);
});

test("sticker: a rethrown send error replies a Banglish error box (no silence)", async () => {
  const replies = [];
  await sticker._test.sendStickerSafe(
    {
      api: {}, event: { threadID: "1" },
      message: { reply: async (p) => { replies.push(p); return { messageID: "r1" }; } },
      pack: sticker._test.STICKER_PACKS.heart
    },
    { sendSticker: async () => { throw new Error("checkpoint"); } }
  );
  assert.equal(replies.length, 1);
  assert.match(String(replies[0]), /Sticker pathate parlam na/);
});

test("sticker: fetchThumbBuffer returns bytes on 200, null on 404, passes a signal", async () => {
  let seenSignal;
  const buf = await sticker._test.fetchThumbBuffer("dQw4w9WgXcQ", {
    fetchImpl: async (url, options) => {
      seenSignal = options.signal;
      assert.ok(url.includes("i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"), url);
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    }
  });
  assert.equal(buf.length, 3);
  assert.ok(seenSignal, "fetch must carry an abort signal");

  const missing = await sticker._test.fetchThumbBuffer("dQw4w9WgXcQ", {
    fetchImpl: async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })
  });
  assert.equal(missing, null);
});

// ---------------- update / cmd / event / setavt ----------------

test("update: fetchJson carries an abort signal and parses JSON", async () => {
  let seenSignal;
  const data = await update._test.fetchJson("https://example.invalid/package.json", {
    fetchImpl: async (url, options) => {
      seenSignal = options.signal;
      return jsonRes(200, { version: "1.5.35" });
    }
  });
  assert.equal(data.version, "1.5.35");
  assert.ok(seenSignal, "fetch must carry an abort signal");
  await assert.rejects(
    update._test.fetchJson("https://example.invalid/x", { fetchImpl: async () => textRes(503, "down") }),
    /HTTP 503/
  );
});

test("cmd/event/setavt fetch paths carry AbortSignal.timeout deadlines", () => {
  for (const file of ["cmd.js", "event.js", "setavt.js"]) {
    const source = fs.readFileSync(path.join(FORK, "scripts/cmds", file), "utf8");
    assert.ok(source.includes("AbortSignal.timeout"), `${file} fetch path must be time-boxed`);
  }
});

// ---------------- emojimean ----------------

test("emojimean: loadImageWithTimeout rejects a hung image load", async () => {
  const fakeCanvas = { loadImage: never };
  await assert.rejects(
    emojimean._test.loadImageWithTimeout(fakeCanvas, "https://example.invalid/x.png", 30),
    (err) => err.code === "ZK_TIMEOUT"
  );
  const okCanvas = { loadImage: async () => "img" };
  assert.equal(await emojimean._test.loadImageWithTimeout(okCanvas, "https://example.invalid/x.png", 1000), "img");
});
