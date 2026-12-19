"use strict";

// v2.9.30 _music silent-failure fix tests: fetch-back
// verification after every send stage (an acked send that
// renders nothing must not end in a bare ✅), split
// single-attachment fallback sends, and [ZK Music] stage
// logging. Live root cause (2026-12-19): cover + preview
// went out as two mixed attachments in one MQTT send —
// upload 2/2 ok, send acked, nothing visible in chat.

const test = require("node:test");
const assert = require("node:assert/strict");

const musicEngine = require("../fb-chat-api/zk-fca/music");
const musicCmd = require("../scripts/cmds/music.js");

function fakeSession() {
  return {
    userID: "111",
    fbDtsg: "dtsg",
    lsd: "lsd",
    spinR: "1",
    getCurrentUserID: () => "111",
    jar: { headerFor: async () => "c_user=111" }
  };
}

const FB_TRACK = {
  fbMusicId: "987654321",
  title: "Tumi Robe Nirobe",
  artist: "Rabindra Sangeet",
  album: "Album",
  durationMs: 214000,
  coverUrl: "https://img.example/c.jpg",
  previewUrl: "https://audio.example/p.m4a"
};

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

// ---------- engine: native verify ----------

test("engine: native ack verified visible ends the chain (no fallback)", async () => {
  const logs = [];
  const lsTask = async () => ({ type: "send_message_mqtt", threadID: "t1", messageID: "mid.1" });
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    lsTask,
    verifySent: async () => true,
    verifyDelayMs: 0,
    log: (line) => logs.push(line)
  });
  const result = await music.sendMusicSticker(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(result.verified, true);
  assert.ok(logs.some((l) => l.includes("[ZK Music] send start")), "stage logging present");
  assert.ok(logs.some((l) => l.includes("verify=visible")), "verify logging present");
});

test("engine: native ack NOT visible falls through to audio-only fallback", async () => {
  const logs = [];
  let lsCalls = 0;
  const lsTask = async () => {
    lsCalls += 1;
    return { type: "send_message_mqtt", threadID: "t1", messageID: `mid.${lsCalls}` };
  };
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      if (form.sticker) return { messageID: "sticker-1", threadID };
      return { messageID: `fb-${sent.length}`, threadID };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    lsTask,
    // Native sticker/media + sender sticker verify false;
    // fallback parts verify true.
    verifySent: async (threadID, messageID) => String(messageID).startsWith("fb-"),
    verifyDelayMs: 0,
    log: (line) => logs.push(line)
  });
  const result = await music.sendMusicSticker(FB_TRACK, "t1", { replyToMessage: "e1" });
  assert.equal(lsCalls, 2, "both native shapes attempted after verify failure");
  assert.equal(result.via, "fallback");
  assert.equal(result.verified, true);
  // v2.9.41: audio-only fallback — a single preview
  // part, no cover send.
  assert.equal(result.parts.length, 1, "audio sent as the only fallback part");
  const fallbackForms = sent.filter((s) => !s.form.sticker);
  assert.equal(fallbackForms.length, 1);
  assert.equal(fallbackForms[0].form.attachment, "https://audio.example/p.m4a");
  assert.equal(fallbackForms[0].form.body, "🎵 Tumi Robe Nirobe - Rabindra Sangeet");
  assert.ok(logs.some((l) => l.includes("verify=not-visible")), "verify-fail logging present");
});

test("engine: verify unavailable trusts the native ack (no duplicate fallback)", async () => {
  const lsTask = async () => ({ type: "send_message_mqtt", threadID: "t1", messageID: "mid.7" });
  const sender = {
    sendMessage: async () => {
      throw new Error("fallback must not run");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    lsTask,
    verifySent: async () => null,
    verifyDelayMs: 0,
    log: () => {}
  });
  const result = await music.sendMusicSticker(FB_TRACK, "t1");
  assert.equal(result.via, "music-sticker-ls");
  assert.equal(result.verified, false);
});

test("engine: fallback parts confirmed invisible still return parts for command floor", async () => {
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: `fb-${sent.length}`, threadID };
    }
  };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {
    verifySent: async () => false,
    fetchImpl,
    log: () => {}
  });
  const result = await music.sendMusicSticker(
    { title: "Song", artist: "Singer", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback");
  assert.equal(result.verified, false);
  // v2.9.41: route A (URL) invisible -> route B
  // (streamed alternate) invisible -> parts reported.
  assert.equal(sent.length, 2);
  assert.equal(result.parts.length, 2);
  assert.equal(sent[0].form.attachment, "https://audio.example/p.m4a");
  assert.ok(sent[1].form.attachment && typeof sent[1].form.attachment.pipe === "function", "alternate route sends a stream");
});

// ---------- command: verify + visible fallback ----------

test("command: native-id engine result invisible runs the command audio routes", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({
        tracks: [{
          id: "1",
          fbMusicId: "987654321",
          title: "Mehbooba",
          artist: "Singer",
          durationMs: 200000,
          coverUrl: "https://img.example/cover.jpg",
          previewUrl: "https://audio.example/preview.m4a"
        }],
        source: "facebook"
      }),
      // Engine claims fallback success but nothing renders.
      sendMusicSticker: async () => ({ messageID: "ghost-1", via: "fallback", verified: false }),
      zkVerifySent: async (threadID, messageID) => String(messageID).startsWith("sent-")
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    // v2.9.41: one streamed audio send after the
    // invisible engine result — no cover.
    assert.equal(captured.length, 1, "single audio send after invisible engine result");
    assert.equal((await drainStream(captured[0].attachment)).toString(), "preview-audio");
    assert.equal(String(captured[0].body), "🎵 Mehbooba - Singer");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    restore();
  }
});

test("command: native verified result sends nothing extra", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: async () => ({
      tracks: [{ id: "9", fbMusicId: "987654321", title: "Song", artist: "Singer" }],
      source: "facebook"
    }),
    sendMusicSticker: async () => ({ messageID: "mid.5", via: "music-sticker-ls", verified: true }),
    zkVerifySent: async () => true
  };
  await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
  assert.equal(captured.length, 0, "no fallback sends after verified native sticker");
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("command: native ack with verify unavailable is accepted (no duplicate)", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: async () => ({
      tracks: [{ id: "9", fbMusicId: "987654321", title: "Song", artist: "Singer" }],
      source: "facebook"
    }),
    sendMusicSticker: async () => ({ messageID: "mid.6", via: "music-media-ls", verified: false }),
    zkVerifySent: async () => null
  };
  await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
  assert.equal(captured.length, 0);
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("command: audio routes confirmed invisible end in caption text, never silence", async () => {
  const restore = mockFetchMedia();
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    let stickerCalls = 0;
    const api = {
      searchMusic: async () => ({
        tracks: [{
          id: "1",
          title: "Mehbooba",
          artist: "Singer",
          durationMs: 200000,
          coverUrl: "https://img.example/cover.jpg",
          previewUrl: "https://audio.example/preview.m4a"
        }],
        source: "itunes"
      }),
      sendMusicSticker: async () => { stickerCalls += 1; return { messageID: "x" }; },
      zkVerifySent: async () => false
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    // v2.9.41: streamed route invisible -> temp-file
    // alternate route invisible -> caption text floor.
    assert.equal(stickerCalls, 0, "no native attempt without native ids");
    assert.equal(captured.length, 3, "stream audio, file audio, then caption text floor");
    assert.equal(String(captured[2]), "🎵 Mehbooba - Singer");
    assert.deepEqual(reactions, ["⏳", "✅"]);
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
