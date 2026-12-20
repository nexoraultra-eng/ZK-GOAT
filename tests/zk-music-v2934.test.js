"use strict";

// v2.9.34: _music flow rebuilt to the classic music-
// sticker shape (direct send; -c numbered list; number
// reply sends; "Invalid choice" on a bad reply; exact
// rate-limit wording). v2.9.41: the list is text-only
// and sends are audio-only (native sticker only with
// native ids). Original ZK code — catalog-first search
// and the verified send chain stay ours.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicCmd = require("../scripts/cmds/music.js");
const { _test } = musicCmd;

function mockMessage(captured, reactions) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async (emoji) => { reactions.push(emoji); },
    SyntaxError: async () => { captured.push("__syntax__"); return { messageID: "syntax" }; }
  };
}

const baseEvent = () => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  timestamp: Date.now()
});

const bodyOf = (form) => String(typeof form === "string" ? form : (form && form.body) || "");

test("config: aliases musicsticker/ms, countDown 10, author ZK Zihad", () => {
  assert.deepEqual(musicCmd.config.aliases, ["musicsticker", "ms"]);
  assert.equal(musicCmd.config.countDown, 10);
  assert.equal(musicCmd.config.author, "ZK Zihad");
  assert.equal(musicCmd.config.version, "2.1");
  assert.equal(musicCmd.langs.en.busy, "Facebook is rate limiting music search right now, please try again in a few minutes.");
  assert.equal(musicCmd.langs.en.invalidReply, "Invalid choice");
});

test("parseArgs: -c / --count / count forms, clamp, default 5", () => {
  assert.deepEqual(_test.parseArgs(["saiyara"]), { count: 0, query: "saiyara" });
  assert.deepEqual(_test.parseArgs(["-c", "3", "saiyara", "song"]), { count: 3, query: "saiyara song" });
  assert.deepEqual(_test.parseArgs(["--count", "4", "x"]), { count: 4, query: "x" });
  assert.deepEqual(_test.parseArgs(["count", "2", "x"]), { count: 2, query: "x" });
  assert.deepEqual(_test.parseArgs(["x", "-c", "99"]), { count: 10, query: "x" });
  assert.deepEqual(_test.parseArgs(["-c", "0", "x"]), { count: 1, query: "x" });
  assert.deepEqual(_test.parseArgs(["-c", "abc", "x"]), { count: 5, query: "abc x" });
  assert.deepEqual(_test.parseArgs(["-c"]), { count: 5, query: "" });
});

test("trackLine: 'Title - Artist (m:ss)' with duration aliases", () => {
  assert.equal(
    _test.trackLine({ title: "Saiyaara", artist: "Arijit Singh", durationMs: 371000 }, 0),
    "1. Saiyaara - Arijit Singh (6:11)"
  );
  assert.equal(
    _test.trackLine({ title: "Tum Hi Ho", artist: "Mithoon", duration: 262000 }, 1),
    "2. Tum Hi Ho - Mithoon (4:22)"
  );
  assert.equal(_test.trackLine({ title: "No Artist" }, 2), "3. No Artist");
  assert.equal(_test.listText([{ title: "A", artist: "B", durationMs: 60000 }]),
    "Reply with the number to send the song:\n1. A - B (1:00)");
});

test("direct: _music <song> streams best match audio with ⏳→✅", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const captured = [];
    const reactions = [];
    let stickerCalls = 0;
    const api = {
      searchMusic: async () => ({
        tracks: [
          { id: "1", title: "Best", artist: "A", coverUrl: "", previewUrl: "https://audio.example/best.m4a" },
          { id: "2", title: "Second", artist: "B", coverUrl: "", previewUrl: "https://audio.example/second.m4a" }
        ],
        source: "itunes"
      }),
      sendMusicSticker: async () => { stickerCalls += 1; return { messageID: "ms1", via: "music-sticker", verified: true }; }
    };
    await musicCmd.onStart({ args: ["best"], message: mockMessage(captured, reactions), event: baseEvent(), api });
    assert.equal(stickerCalls, 0, "no native ids -> no sticker attempt");
    assert.equal(captured.length, 1);
    assert.equal(String(captured[0].body), "🎵 Best - A");
    assert.ok(captured[0].attachment && typeof captured[0].attachment.pipe === "function", "audio stream attached");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("direct: send failure marks ❌ and sends no error text", async () => {
  // v2.9.78 spec change: ❌ reaction only.
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const baseReply = message.reply;
  // Sticker send fails AND the caption-floor send fails:
  // only the error box may land.
  message.reply = async (form) => {
    if (bodyOf(form).includes("Best") && !bodyOf(form).includes("Could not")) throw new Error("send down");
    return baseReply(form);
  };
  const api = {
    searchMusic: async () => ({
      tracks: [{ id: "1", title: "Best", artist: "A", coverUrl: "", previewUrl: "" }],
      source: "itunes"
    }),
    sendMusicSticker: async () => { throw new Error("boom"); }
  };
  await musicCmd.onStart({ args: ["best"], message, event: baseEvent(), api });
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
  assert.equal(captured.length, 0, "no error text sent");
});

test("no query: SyntaxError path", async () => {
  const captured = [];
  await musicCmd.onStart({ args: [], message: mockMessage(captured, []), event: baseEvent(), api: {} });
  assert.deepEqual(captured, ["__syntax__"]);
});

test("no results: ❌ reaction only", async () => {
  // v2.9.78 spec change: no-result is a ❌ reaction.
  const captured = [];
  const reactions = [];
  const api = { searchMusic: async () => ({ tracks: [], source: "itunes" }) };
  await musicCmd.onStart({ args: ["zzzz"], message: mockMessage(captured, reactions), event: baseEvent(), api });
  assert.equal(captured.length, 0, "no error text");
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("rate limit: thrown RATE_LIMITED and rateLimited flag both mark ❌", async () => {
  // v2.9.78 spec change: rate-limit finals are ❌
  // reactions; errorHint still maps the class for logs.
  const captured1 = [];
  const reactions1 = [];
  const apiThrow = {
    searchMusic: async () => {
      const err = new Error("slow down");
      err.code = "RATE_LIMITED";
      err.zkErrorClass = "rate-limit";
      throw err;
    }
  };
  await musicCmd.onStart({ args: ["x"], message: mockMessage(captured1, reactions1), event: baseEvent(), api: apiThrow });
  assert.equal(captured1.length, 0, "no busy text on throw");
  assert.equal(reactions1.at(-1), "❌"); assert.ok(!reactions1.includes("✅"));

  const captured2 = [];
  const reactions2 = [];
  const apiFlag = { searchMusic: async () => ({ tracks: [], source: "itunes", rateLimited: true }) };
  await musicCmd.onStart({ args: ["x"], message: mockMessage(captured2, reactions2), event: baseEvent(), api: apiFlag });
  assert.equal(captured2.length, 0, "no busy text on flag");
  assert.equal(reactions2.at(-1), "❌"); assert.ok(!reactions2.includes("✅"));

  assert.equal(_test.errorHint(Object.assign(new Error("rl"), { code: "RATE_LIMITED" })), _test.RATE_LIMIT_TEXT);
  assert.equal(_test.isRateLimited(null, { rateLimited: true, tracks: [] }), true);
  assert.equal(_test.isRateLimited(null, { rateLimited: true, tracks: [{}] }), false);
});

test("list: sendList is text-only and registers the reply session", async () => {
  const captured = [];
  const message = mockMessage(captured, []);
  const tracks = [
    { title: "One", artist: "A", durationMs: 61000, coverUrl: "https://img/1.jpg" },
    { title: "Two", artist: "B", durationMs: 122000, coverUrl: "https://img/2.jpg" }
  ];
  global.GoatBot = global.GoatBot || {};
  global.GoatBot.onReply = new Map();
  const sent = await _test.sendList({ message, event: baseEvent(), tracks });
  assert.ok(sent.messageID);
  assert.equal(captured.length, 1, "one text message, no collage");
  assert.equal(typeof captured[0], "string", "list body is plain text");
  assert.match(bodyOf(captured[0]), /Reply with the number to send the song:/);
  assert.match(bodyOf(captured[0]), /1\. One - A \(1:01\)/);
  assert.match(bodyOf(captured[0]), /2\. Two - B \(2:02\)/);
  const reg = global.GoatBot.onReply.get(sent.messageID);
  assert.ok(reg, "reply session registered");
  assert.equal(reg.commandName, "music");
  assert.equal(reg.tracks.length, 2);
  assert.equal(reg.results.length, 2);
});

test("list: -c flow end-to-end, number reply unsends list and sends chosen track audio", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const unsent = [];
    const tracks = [
      { id: "1", title: "One", artist: "A", coverUrl: "", previewUrl: "https://audio.example/one.m4a" },
      { id: "2", title: "Two", artist: "B", coverUrl: "", previewUrl: "https://audio.example/two.m4a" }
    ];
    const api = {
      searchMusic: async () => ({ tracks, source: "itunes" }),
      unsendMessage: async (id) => { unsent.push(id); }
    };
    global.GoatBot = global.GoatBot || {};
    global.GoatBot.onReply = new Map();

    await musicCmd.onStart({ args: ["-c", "2", "song"], message, event: baseEvent(), api });
    const reg = [...global.GoatBot.onReply.values()][0];
    assert.ok(reg, "list registered");
    assert.deepEqual(reactions, ["⏳", "✅"]);

    await musicCmd.onReply({ event: { ...baseEvent(), body: "2" }, message, Reply: reg, api });
    assert.deepEqual(unsent, [reg.messageID], "list message unsent on choice");
    const audioSend = captured.find((f) => f && typeof f === "object" && f.attachment);
    assert.ok(audioSend, "chosen track audio sent");
    assert.equal(String(audioSend.body), "🎵 Two - B");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reply: out-of-range and non-numeric replies get 'Invalid choice'", async () => {
  const captured = [];
  const message = mockMessage(captured, []);
  const Reply = {
    messageID: "list1",
    tracks: [{ title: "One" }, { title: "Two" }],
    at: Date.now()
  };
  const api = { sendMusicSticker: async () => ({ messageID: "x", via: "music-sticker", verified: true }) };

  await musicCmd.onReply({ event: { ...baseEvent(), body: "9" }, message, Reply, api });
  assert.match(bodyOf(captured[0]), /Invalid choice/);

  captured.length = 0;
  await musicCmd.onReply({ event: { ...baseEvent(), body: "hello" }, message, Reply, api });
  assert.match(bodyOf(captured[0]), /Invalid choice/);

  captured.length = 0;
  await musicCmd.onReply({ event: { ...baseEvent(), body: "0" }, message, Reply, api });
  assert.match(bodyOf(captured[0]), /Invalid choice/);
});
