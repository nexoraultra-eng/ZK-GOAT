"use strict";

// v2.9.47 sing speed round: _sing sends the FULL song in ~5s.
// Resolve race (first downloadable URL wins), ~128kbps pick
// with a ~15MB soft cap, streamed download->upload overlap,
// send-first-verify-later, [ZK Sing] timing logs, and the
// _music-style flow: bare query = direct send, -c = list.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);
const SONG = Buffer.concat([FTYP, Buffer.alloc(120000, 7)]); // ~120KB "full song" body

function fakeStream(buffer, chunkSize = 16384) {
  const { Readable } = require("stream");
  async function* gen() {
    for (let i = 0; i < buffer.length; i += chunkSize) {
      yield buffer.subarray(i, i + chunkSize);
    }
  }
  const stream = Readable.from(gen());
  stream.filename = "zk-sing.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

function makeMessage(replies) {
  let n = 0;
  return {
    reply: async (form) => {
      n++;
      const messageID = `m${n}`;
      if (form && typeof form === "object" && form.attachment) {
        let bytes = 0;
        for await (const chunk of form.attachment) bytes += chunk.length;
        replies.push({ messageID, body: form.body, bytes, attachment: true });
      } else {
        replies.push({ messageID, body: typeof form === "string" ? form : form?.body, attachment: false });
      }
      return { messageID };
    }
  };
}

function fastDeps(overrides = {}) {
  return {
    withReactionFeedback: async (_ctx, fn) => fn(),
    singResolvers: [
      {
        id: "piped",
        label: "Piped server",
        run: async () => ({
          title: "Saiyaara",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/song.m4a", bitrate: 128000, format: "audio/mp4" }]
        })
      }
    ],
    fetchStreamImpl: async () => ({ stream: fakeStream(SONG) }),
    ...overrides
  };
}

const EVENT = { threadID: "t1", senderID: "u1", messageID: "e1" };
const API_OK = { zkVerifySent: async () => true, unsendMessage: async () => {} };

// ---------- -c parsing: any position ----------

test("parseSingArgs: -c before and after the query, clamped, default 5", () => {
  assert.deepEqual(zkMedia.parseSingArgs(["-c", "10", "saiyara"]), { count: 10, query: "saiyara" });
  assert.deepEqual(zkMedia.parseSingArgs(["saiyara", "-c", "10"]), { count: 10, query: "saiyara" });
  assert.deepEqual(zkMedia.parseSingArgs(["saiyara", "--count", "3"]), { count: 3, query: "saiyara" });
  assert.deepEqual(zkMedia.parseSingArgs(["tum", "hi", "ho", "count", "7"]), { count: 7, query: "tum hi ho" });
  assert.deepEqual(zkMedia.parseSingArgs(["saiyara"]), { count: 0, query: "saiyara" });
  assert.equal(zkMedia.parseSingArgs(["-c", "99", "x"]).count, 10, "clamped to 10");
  assert.equal(zkMedia.parseSingArgs(["-c", "0", "x"]).count, 1, "clamped to 1");
  assert.equal(zkMedia.parseSingArgs(["-c", "x"]).count, 5, "missing number defaults to 5");
  assert.equal(zkMedia.parseSingArgs(["x", "-c"]).count, 5, "trailing flag defaults to 5");
});

test("sing config: sg alias kept, -c in guide", () => {
  const sing = require("../scripts/cmds/sing.js");
  assert.equal(sing.config.name, "sing");
  assert.deepEqual(sing.config.aliases, ["sg"]);
  assert.equal(sing.config.author, "ZK Zihad");
  assert.match(sing.config.guide.en, /-c <count>/);
  assert.match(sing.config.guide.en, /directly/);
});

// ---------- bitrate pick: ~128kbps, soft cap, full song ----------

test("pickSingCandidate: prefers <=64kbps for a normal song (v2.9.74 upload dominates)", () => {
  // v2.9.74 spec change: Ohio uploadMs up to 27089 for
  // 2.1MB — smaller audio wins over richer bitrate.
  const picked = zkMedia.pickSingCandidate([
    { url: "u160", bitrate: 160000, format: "audio/webm" },
    { url: "u128", bitrate: 128000, format: "audio/mp4" },
    { url: "u48", bitrate: 48000, format: "audio/mp4" }
  ], 240);
  assert.equal(picked.url, "u48");
  assert.equal(picked.bitrateKbps, 48);
  assert.equal(picked.estBytes, 48 * 125 * 240);
});

test("pickSingCandidate: long full song drops to a lower bitrate under the soft cap", () => {
  // 15-minute song: 160kbps = 18MB, 70kbps = 7.9MB.
  // v2.9.74 spec change: soft cap is 4MB now; both are
  // over it, so the smaller estimate still wins.
  const picked = zkMedia.pickSingCandidate([
    { url: "u160", bitrate: 160000, format: "audio/webm" },
    { url: "u70", bitrate: 70000, format: "audio/webm" }
  ], 900);
  assert.equal(picked.url, "u70");
  assert.ok(picked.estBytes < 160 * 125 * 900);
});

test("pickSingCandidate: full songs over 60s are accepted, >26MB dropped", () => {
  const picked = zkMedia.pickSingCandidate([
    { url: "long", bitrate: 128000, format: "audio/mp4" }
  ], 600);
  assert.equal(picked.url, "long");
  assert.equal(picked.estBytes, 9600000);
  const dropped = zkMedia.pickSingCandidate([
    { url: "huge", bitrate: 128000, format: "audio/mp4", contentLength: 40 * 1024 * 1024 }
  ], 600);
  assert.equal(dropped, null);
});

// ---------- resolve race: early winner ----------

test("resolveSingAudio: first finished resolver wins, loser aborted", async () => {
  let slowSignal = null;
  const deps = fastDeps({
    singResolvers: [
      {
        id: "slow",
        label: "Slow server",
        run: async (_id, d) => {
          slowSignal = d.signal;
          await new Promise((r) => setTimeout(r, 400));
          return { title: "Slow", durationSeconds: 240, candidates: [{ url: "https://cdn.example/slow.m4a", bitrate: 128000, format: "audio/mp4" }] };
        }
      },
      {
        id: "fast",
        label: "Fast server",
        run: async () => {
          await new Promise((r) => setTimeout(r, 20));
          return { title: "Fast", durationSeconds: 240, candidates: [{ url: "https://cdn.example/fast.m4a", bitrate: 128000, format: "audio/mp4" }] };
        }
      }
    ]
  });
  const startedAt = Date.now();
  const resolved = await zkMedia.resolveSingAudio("abc12345678", deps, {});
  const elapsed = Date.now() - startedAt;
  assert.equal(resolved.source, "fast");
  assert.ok(elapsed < 300, `early winner should not wait for the slow resolver, took ${elapsed}ms`);
  assert.equal(slowSignal.aborted, true, "loser resolver is aborted");
  for await (const _chunk of resolved.stream) { /* consume */ }
  await resolved.tee.done;
  assert.equal(resolved.tee.complete, true);
  fs.rmSync(resolved.tee.path, { force: true });
});

test("resolveSingAudio: dead winner stream falls to the next finished resolver", async () => {
  const deps = fastDeps({
    singResolvers: [
      {
        id: "dead",
        label: "Dead server",
        run: async () => ({
          title: "Dead",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/dead.m4a", bitrate: 128000, format: "audio/mp4" }]
        })
      },
      {
        id: "good",
        label: "Good server",
        run: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { title: "Good", durationSeconds: 240, candidates: [{ url: "https://cdn.example/good.m4a", bitrate: 128000, format: "audio/mp4" }] };
        }
      }
    ],
    fetchStreamImpl: async (url) => {
      if (url.includes("dead")) {
        const err = new Error("Download failed (HTTP 403)");
        err.status = 403;
        throw err;
      }
      return { stream: fakeStream(SONG) };
    }
  });
  const resolved = await zkMedia.resolveSingAudio("abc12345678", deps, {});
  assert.equal(resolved.source, "good");
  assert.equal(resolved.failures.length, 1);
  assert.equal(resolved.failures[0].source, "dead");
  for await (const _chunk of resolved.stream) { /* consume */ }
  await resolved.tee.done;
  assert.equal(resolved.tee.complete, true);
  fs.rmSync(resolved.tee.path, { force: true });
});

test("resolveSingAudio: HTML bot page is rejected by the media sniff", async () => {
  const deps = fastDeps({
    fetchStreamImpl: async () => ({ stream: fakeStream(Buffer.from("<html>bot check</html>")) })
  });
  await assert.rejects(zkMedia.resolveSingAudio("abc12345678", deps, {}), /invalid media|All sing resolve/);
});

// ---------- search: 1.5s cap + 30min cache ----------

test("searchYouTube: sing cache TTL holds for 30 minutes", async () => {
  zkMedia.clearSearchCache();
  let calls = 0;
  let nowMs = 1000000;
  const deps = {
    useSearchCache: true,
    now: () => nowMs,
    searchCacheTtlMs: zkMedia.SING_SEARCH_CACHE_TTL_MS,
    pipedSearch: async () => {
      calls++;
      return [{ id: "abc12345678", title: "T", time: "3:00", channel: "C", thumbnail: "" }];
    },
    invidiousSearch: async () => { throw new Error("down"); },
    scrapeSearch: async () => { throw new Error("down"); }
  };
  await zkMedia.searchYouTube("cache gaan", 6, deps);
  nowMs += 29 * 60 * 1000;
  await zkMedia.searchYouTube("cache gaan", 6, deps);
  assert.equal(calls, 1, "29 minutes in: still cached");
  nowMs += 2 * 60 * 1000;
  await zkMedia.searchYouTube("cache gaan", 6, deps);
  assert.equal(calls, 2, "31 minutes in: cache expired");
  zkMedia.clearSearchCache();
});

test("handleRequest sing: search runs with the 1.5s cap and 30min cache", async () => {
  let seenDeps = null;
  const replies = [];
  const deps = fastDeps({
    searchYouTube: async (_q, _limit, d) => {
      seenDeps = d;
      return [{ id: "abc12345678", title: "Saiyaara", time: "4:00", channel: "Ch", thumbnail: "" }];
    }
  });
  await zkMedia.handleRequest(
    { type: "audio", args: ["saiyara"], message: makeMessage(replies), event: EVENT, commandName: "sing", api: API_OK },
    deps
  );
  assert.equal(seenDeps.searchTimeoutMs, 1500);
  assert.equal(seenDeps.searchCacheTtlMs, 30 * 60 * 1000);
});

// ---------- direct send vs -c list ----------

test("handleRequest sing: bare query sends the best match directly, no list", async () => {
  const replies = [];
  const deps = fastDeps({
    searchYouTube: async () => ([
      { id: "abc12345678", title: "Saiyaara", time: "4:00", channel: "Ch", thumbnail: "" },
      { id: "def12345678", title: "Other", time: "3:00", channel: "Ch", thumbnail: "" }
    ])
  });
  const result = await zkMedia.handleRequest(
    { type: "audio", args: ["saiyara"], message: makeMessage(replies), event: EVENT, commandName: "sing", api: API_OK },
    deps
  );
  assert.equal(replies.length, 1, "exactly one reply — the song itself");
  assert.equal(replies[0].attachment, true);
  assert.equal(replies[0].bytes, SONG.length, "the full song body is sent");
  assert.match(replies[0].body, /Saiyaara/);
  assert.equal(result.via, "audio-stream");
  assert.equal(result.timing.winner, "piped");
  await result.pendingVerify;
});

test("handleRequest sing: -c after the query shows a names-only list; reply 2 sends that song", async () => {
  global.GoatBot = { onReply: new Map() };
  const replies = [];
  const message = makeMessage(replies);
  const deps = fastDeps({
    searchYouTube: async () => ([
      { id: "abc12345678", title: "First Song", time: "4:00", channel: "Ch", thumbnail: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg" },
      { id: "def12345678", title: "Second Song", time: "3:30", channel: "Ch", thumbnail: "https://i.ytimg.com/vi/def12345678/hqdefault.jpg" }
    ]),
    singResolvers: [
      {
        id: "piped",
        label: "Piped server",
        run: async (videoId) => ({
          title: videoId === "def12345678" ? "Second Song" : "First Song",
          durationSeconds: 210,
          candidates: [{ url: `https://cdn.example/${videoId}.m4a`, bitrate: 128000, format: "audio/mp4" }]
        })
      }
    ]
  });
  await zkMedia.handleRequest(
    { type: "audio", args: ["saiyara", "-c", "10"], message, event: EVENT, commandName: "sing", api: API_OK },
    deps
  );
  assert.equal(replies.length, 1);
  assert.equal(replies[0].attachment, false, "sing list is names-only text");
  assert.match(replies[0].body, /1\. First Song/);
  assert.match(replies[0].body, /2\. Second Song/);
  assert.doesNotMatch(replies[0].body, /https?:\/\//, "no links in the list");

  const registered = global.GoatBot.onReply.get(replies[0].messageID);
  assert.ok(registered, "reply session registered");
  await zkMedia.handleReply(
    { type: "audio", event: { ...EVENT, body: "2" }, message, Reply: registered, api: API_OK },
    deps
  );
  const sent = replies.at(-1);
  assert.equal(sent.attachment, true);
  assert.match(sent.body, /Second Song/);
  assert.equal(sent.bytes, SONG.length);
});

test("handleRequest sing: -c before the query also lists", async () => {
  global.GoatBot = { onReply: new Map() };
  const replies = [];
  const deps = fastDeps({
    searchYouTube: async () => ([{ id: "abc12345678", title: "Only Song", time: "4:00", channel: "Ch", thumbnail: "" }])
  });
  await zkMedia.handleRequest(
    { type: "audio", args: ["-c", "10", "saiyara"], message: makeMessage(replies), event: EVENT, commandName: "sing", api: API_OK },
    deps
  );
  assert.equal(replies.length, 1);
  assert.equal(replies[0].attachment, false);
  assert.match(replies[0].body, /1\. Only Song/);
});

// ---------- streaming overlap + send-first-verify-later ----------

test("sendSingFast: upload starts while the download is still streaming", async () => {
  let producedAll = false;
  let producedAllAtFirstChunk = null;
  let releaseGate;
  const gate = new Promise((r) => { releaseGate = r; });
  const { Readable } = require("stream");
  async function* slowGen() {
    yield SONG.subarray(0, 16384);
    await gate;
    yield SONG.subarray(16384);
    producedAll = true;
  }
  const replies = [];
  const message = {
    reply: async (form) => {
      let bytes = 0;
      let first = true;
      for await (const chunk of form.attachment) {
        if (first) {
          producedAllAtFirstChunk = producedAll;
          first = false;
          releaseGate();
        }
        bytes += chunk.length;
      }
      replies.push({ body: form.body, bytes });
      return { messageID: "m1" };
    }
  };
  const deps = fastDeps({
    fetchStreamImpl: async () => {
      const stream = Readable.from(slowGen());
      stream.filename = "zk-sing.m4a";
      stream.contentType = "audio/mp4";
      return { stream };
    }
  });
  const result = await zkMedia.sendSingFast(
    { videoId: "abc12345678", title: "Saiyaara", channel: "Ch", message, event: EVENT, api: API_OK, searchMs: 100, durationSeconds: 240 },
    deps
  );
  assert.equal(producedAllAtFirstChunk, false, "upload consumed the first chunk before the download finished");
  assert.equal(replies[0].bytes, SONG.length);
  assert.equal(result.via, "audio-stream");
  await result.pendingVerify;
});

test("sendSingFast: ack returns before verify; invisible verdict resends the teed file", async () => {
  let verifyCalls = 0;
  let releaseVerify;
  const verifyGate = new Promise((r) => { releaseVerify = r; });
  const api = {
    zkVerifySent: async () => {
      verifyCalls++;
      if (verifyCalls === 1) {
        await verifyGate;
        return false; // confirmed invisible
      }
      return true;
    },
    unsendMessage: async () => {}
  };
  const replies = [];
  const deps = fastDeps({ singVerifyTimeoutMs: 5000 });
  const sendPromise = zkMedia.sendSingFast(
    { videoId: "abc12345678", title: "Saiyaara", channel: "Ch", message: makeMessage(replies), event: EVENT, api, searchMs: 50, durationSeconds: 240 },
    deps
  );
  const result = await Promise.race([
    sendPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("send blocked on verify")), 2000))
  ]);
  assert.equal(result.via, "audio-stream", "ack returned while verify still pending");
  assert.equal(replies.length, 1);
  releaseVerify();
  await result.pendingVerify;
  assert.equal(replies.length, 2, "invisible verdict resent via the file route");
  assert.equal(replies[1].attachment, true);
  assert.equal(replies[1].bytes, SONG.length, "resend carries the full song");
  assert.equal(verifyCalls, 2);
});

test("sendSingFast: timing log carries search/resolve/stream/download/upload/total + winner", async () => {
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    const replies = [];
    const result = await zkMedia.sendSingFast(
      { videoId: "abc12345678", title: "Saiyaara", channel: "Ch", message: makeMessage(replies), event: EVENT, api: API_OK, searchMs: 321, durationSeconds: 240 },
      fastDeps()
    );
    await result.pendingVerify;
  } finally {
    console.log = originalLog;
  }
  const timing = lines.find((l) => l.includes("[ZK Sing] timing"));
  assert.ok(timing, "timing line logged");
  assert.match(timing, /searchMs=321/);
  assert.match(timing, /resolveMs=\d+/);
  assert.match(timing, /streamMs=\d+/);
  assert.match(timing, /downloadMs=\d+/);
  assert.match(timing, /uploadMs=\d+/);
  assert.match(timing, /totalMs=\d+/);
  assert.match(timing, /winner=piped/);
});

// ---------- fallback: fast path failure -> legacy chain ----------

test("fetchAndSend sing: resolve failure falls through to the legacy file route", async () => {
  zkMedia.clearSingCache(); // v2.9.78 spec change: song cache is per-videoId; isolate from earlier tests
  const replies = [];
  const deps = fastDeps({
    singResolvers: [
      { id: "piped", label: "Piped server", run: async () => { throw new Error("Download failed (HTTP 403)"); } }
    ],
    pipedDownload: async (_id, _type, dest) => {
      fs.writeFileSync(dest, SONG);
      return { title: "Legacy Song", format: "audio/mp4" };
    },
    invidiousDownload: async () => { throw new Error("Download failed (HTTP 403)"); },
    cobaltDownload: async () => { throw new Error("Download failed (HTTP 403)"); },
    innertubeDownload: async () => { throw new Error("Download failed (HTTP 403)"); },
    ytdlpDownload: async () => { throw new Error("Download failed (HTTP 403)"); }
  });
  const result = await zkMedia.fetchAndSend(
    { type: "audio", videoId: "abc12345678", title: "Legacy Song", channel: "Ch", message: makeMessage(replies), event: EVENT, api: API_OK },
    deps
  );
  assert.equal(result.via, "legacy-file");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].bytes, SONG.length);
});
