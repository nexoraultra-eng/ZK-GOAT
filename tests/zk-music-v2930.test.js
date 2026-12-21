"use strict";

// v2.9.30 _music silent-failure fix tests: fetch-back
// verification after every send stage (an acked send
// that renders nothing must not end in a bare ✅) and
// [ZK Music] stage logging. v3.1.1: the native sticker
// chain is gone — the command's audio routes carry the
// same verify discipline (stream/buffer route first,
// temp-file alternate route on confirmed-invisible).

const test = require("node:test");
const assert = require("node:assert/strict");

const musicCmd = require("../scripts/cmds/music.js");

function mockMessage(captured, reactions) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async (emoji) => {
      reactions.push(emoji);
    },
    SyntaxError: async () => ({ messageID: "syntax" })
  };
}

const baseEvent = () => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  timestamp: Date.now()
});

function drainStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

function mockFetchMedia() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const isAudio = String(url).includes("preview");
    return {
      ok: true,
      status: 200,
      headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? (isAudio ? "audio/mp4" : "image/jpeg") : null) },
      arrayBuffer: async () => Buffer.from(isAudio ? "preview-audio" : "cover-jpeg")
    };
  };
  return () => { globalThis.fetch = originalFetch; };
}

const TRACK = {
  id: "1",
  trackId: "1",
  title: "Mehbooba",
  artist: "Singer",
  durationMs: 200000,
  previewUrl: "https://audio.example/preview.m4a"
};

// ---------- command: verify + alternate route ----------

test("command: streamed audio invisible runs the file alternate route", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    let verifyCalls = 0;
    const api = {
      searchMusic: async () => ({ tracks: [TRACK], source: "itunes" }),
      // First send (stream) invisible; file route visible.
      zkVerifySent: async () => {
        verifyCalls += 1;
        return verifyCalls > 1;
      }
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    assert.equal(captured.length, 2, "stream audio, then file audio");
    assert.equal((await drainStream(captured[0].attachment)).toString(), "preview-audio");
    assert.equal(String(captured[0].body), "🎵 Mehbooba - Singer");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

test("command: verified audio send ends with ✅ and one send", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({ tracks: [TRACK], source: "itunes" }),
      zkVerifySent: async () => true
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1, "single audio send");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

test("command: verify unavailable trusts the ack (no duplicate send)", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({ tracks: [TRACK], source: "itunes" }),
      zkVerifySent: async () => null
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1);
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

// v2.9.92 spec: confirmed-invisible audio ends in a ❌
// reaction, not caption text (media rule: failures
// react ❌ only; ✅ is only for verified sends).
test("command: audio routes confirmed invisible end in ❌ reaction, no caption text", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({ tracks: [TRACK], source: "itunes" }),
      zkVerifySent: async () => false
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    // v2.9.93: the verify verdict is awaited inline
    // (stream invisible -> file invisible -> ❌), so no
    // ✅ is ever fired for an undelivered send.
    assert.equal(captured.length, 2, "stream audio, then file audio — no caption text floor");
    assert.equal(reactions[0], "⏳");
    assert.equal(reactions[reactions.length - 1], "❌", `reactions: ${reactions.join(",")}`);
    assert.ok(!reactions.includes("✅"), "no ✅ on an undelivered send");
  } finally {
    restore();
  }
});

test("command: verifyVisible helper maps verdicts", async () => {
  const { verifyVisible } = musicCmd._test;
  assert.equal(await verifyVisible(null, "t1", "m1", "x"), null);
  assert.equal(await verifyVisible({ zkVerifySent: async () => true }, "t1", "m1", "x"), true);
  assert.equal(await verifyVisible({ zkVerifySent: async () => null }, "t1", "m1", "x"), null);
  assert.equal(await verifyVisible({ zkVerifySent: async () => false }, "t1", "m1", "x"), false);
  assert.equal(
    await verifyVisible({ zkVerifySent: async () => { throw new Error("history dead"); } }, "t1", "m1", "x"),
    null
  );
});
