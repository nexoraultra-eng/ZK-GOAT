"use strict";

// v2.9.78. Ohio evidence 2026-12-20 15:29-15:35 +06:
// sing mehabooba — blackhole search (searchMs=33556),
// legacy resolver leaks (api FAIL ms=21495, invidious
// ms=35189 ECONNREFUSED, ytdlp ms=29891), parallel
// download won (chunks=4 downloadMs=1706, audio
// sent+verified) BUT the legacy route also emitted
// "[ZK Media] download failed" — the user got the song
// AND a failure box. ZK Zihad: failures = ❌ reaction
// only (no error text), sing must not fail or delay.
// Fixes: fail-react finals, single-outcome gate,
// legacy resolver hard-settle + ECONNREFUSED parking,
// song cache (LRU 40 files / 200MB), sing attempt
// ladder (result #1 -> pause 5s -> result #2).
//
// Run: node --test tests/zk-media-v2978.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const zkMedia = require(path.join(FORK, "scripts/cmds/assets/zkMedia.js"));
const gate = require(path.join(FORK, "scripts/cmds/assets/zkMediaGate.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const music = require(path.join(FORK, "scripts/cmds/music.js"));

const MB = 1024 * 1024;

function fakeCtx(over = {}) {
  const replies = [];
  const reactions = [];
  const ctx = {
    message: {
      reply: async (form) => {
        replies.push(form);
        // Drain attachment streams so lazy file reads
        // settle inside the test, not after cleanup.
        const att = form && typeof form === "object" ? form.attachment : null;
        if (att && typeof att.pipe === "function") {
          await new Promise((resolve) => {
            att.on("data", () => {});
            att.on("end", resolve);
            att.on("error", resolve);
          });
        }
        return { messageID: "sent1" };
      },
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    event: { threadID: "t1", senderID: "u1", messageID: "e1" },
    api: { setMessageReaction: async (emoji) => { reactions.push(emoji); } },
    ...over
  };
  return { ctx, replies, reactions };
}

function captureLogs(fn) {
  const logs = [];
  const original = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((v) => ({ value: v, logs }));
}

test("constants: v2.9.78", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.LEGACY_PER_RESOLVER_MS, 8000);
  assert.equal(zkMedia.SING_LADDER_PAUSE_MS, 5000);
  assert.equal(zkMedia.SING_CACHE_MAX_FILES, 40);
  assert.equal(zkMedia.SING_CACHE_MAX_BYTES, 200 * MB);
});

// ---------- fail-react UX ----------

test("failReact: ❌ reaction only, no reply text, reason logged", async () => {
  const { ctx, replies, reactions } = fakeCtx();
  const err = new Error("All download sources failed");
  err.failures = [{ label: "Piped server", reason: "network timeout" }];
  const { value, logs } = await captureLogs(() => zkMedia.failReact(ctx, err, "audio"));
  assert.equal(value, undefined);
  assert.equal(replies.length, 0, "no error text sent");
  assert.deepEqual(reactions, ["❌"]);
  assert.ok(logs.some((l) => l.includes("[ZK Media] fail react=❌")), logs.join("\n"));
  assert.ok(logs.some((l) => l.includes("Piped server: network timeout")), "reasons stay in the log");
});

test("handleRequest: search failure -> ❌ react, zero replies", async () => {
  const { ctx, replies, reactions } = fakeCtx();
  const err = new Error("All search sources failed");
  err.failures = [{ label: "Piped server", reason: "server blocked the request (403)" }];
  await zkMedia.handleRequest(
    { type: "video", args: ["gaan"], ...ctx },
    { searchYouTube: async () => { throw err; } }
  );
  assert.equal(replies.length, 0, "no error box");
  assert.deepEqual(reactions, ["❌"]);
});

test("handleRequest: usage error keeps its text", async () => {
  const { ctx, replies, reactions } = fakeCtx();
  await zkMedia.handleRequest({ type: "audio", args: [], ...ctx }, {});
  assert.equal(replies.length, 1);
  assert.match(String(replies[0]), /Usage/);
  assert.deepEqual(reactions, []);
});

test("tiktok: search failure -> ❌ react, zero replies", async () => {
  const { ctx, replies, reactions } = fakeCtx();
  await tiktok._test.run(
    { args: ["sasuke"], ...ctx },
    {
      fetchImpl: async () => { throw new Error("network down"); },
      log: () => {}
    }
  );
  assert.equal(replies.length, 0, "no error box");
  assert.deepEqual(reactions, ["❌"]);
});

test("music: musicFailReact -> ❌ react only", async () => {
  const { ctx, replies, reactions } = fakeCtx();
  await music._test.musicFailReact(ctx, new Error("boom"));
  assert.equal(replies.length, 0);
  assert.deepEqual(reactions, ["❌"]);
});

// ---------- single-outcome gate ----------

test("outcome: sent outcome suppresses a later failure (blackhole retry)", async () => {
  let calls = 0;
  const deps = {
    fetchAndSend: async (_args, d) => {
      calls++;
      d.mediaOutcome.markSent({ via: "parallel" });
      const err = new Error("All sing resolve sources failed");
      err.failures = [{ label: "Piped server", reason: "network timeout" }];
      throw err;
    }
  };
  const result = await zkMedia.singFetchWithBlackholeRetry({ videoId: "aaaaaaaaaaa" }, deps);
  assert.equal(result.via, "parallel");
  assert.equal(calls, 1, "no retry after a landed send");
});

test("outcome: pending background resend is awaited before declaring failure", async () => {
  const deps = {
    fetchAndSend: async (_args, d) => {
      d.mediaOutcome.trackPending(new Promise((resolve) => {
        setTimeout(() => { d.mediaOutcome.markSent({ via: "verify-resend" }); resolve(true); }, 20);
      }));
      throw new Error("legacy download failed");
    }
  };
  const result = await zkMedia.singFetchWithBlackholeRetry({ videoId: "aaaaaaaaaaa" }, deps);
  assert.equal(result.via, "verify-resend");
});

test("outcome: fetchAndSend returns the sent result instead of running legacy", async () => {
  const { ctx, replies } = fakeCtx();
  const outcome = zkMedia.createMediaOutcome();
  outcome.markSent({ via: "parallel" });
  let downloadCalled = false;
  const result = await zkMedia.fetchAndSend(
    { type: "audio", videoId: "aaaaaaaaaaa", title: "T", ...ctx },
    {
      mediaOutcome: outcome,
      withReactionFeedback: async (_c, fn) => fn(),
      downloadWithSources: async () => { downloadCalled = true; throw new Error("must not run"); }
    }
  );
  assert.equal(result.via, "parallel");
  assert.equal(downloadCalled, false);
  assert.equal(replies.length, 0);
});

// ---------- legacy resolver caps ----------

test("legacy invidious walk: hanging resolve hard-settles at perResolver+250", async () => {
  const dest = path.join(os.tmpdir(), `zk-v2978-${Date.now()}.mp3`);
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.downloadViaInvidious("aaaaaaaaaaa", "audio", dest, {
      fetchJson: () => new Promise(() => {}),
      invidiousInstances: ["https://inv.example"],
      legacyPerResolverMs: 60,
      instanceHealth: new Map()
    }),
    /timeout/i
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 900, `settled in ${elapsed}ms (cap 60+250, no 35s leak)`);
});

test("legacy invidious walk: ECONNREFUSED parks the instance 30 minutes", async () => {
  const health = new Map();
  const now = 1000000;
  const dest = path.join(os.tmpdir(), `zk-v2978-${Date.now()}.mp3`);
  await assert.rejects(
    zkMedia.downloadViaInvidious("aaaaaaaaaaa", "audio", dest, {
      fetchJson: async () => { throw new Error("connect ECONNREFUSED 203.0.113.7:443"); },
      invidiousInstances: ["https://inv.example"],
      instanceHealth: health,
      now: () => now
    }),
    /ECONNREFUSED/
  );
  const entry = [...health.values()][0];
  assert.ok(entry, "health recorded");
  assert.equal(entry.failUntil, now + 30 * 60 * 1000);
  assert.equal(entry.lastErrorCode, "ECONNREFUSED");
});

test("legacy api resolve: hanging API hard-settles inside the walk cap", async () => {
  const dest = path.join(os.tmpdir(), `zk-v2978-${Date.now()}.mp3`);
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.tryApiSource("https://www.youtube.com/watch?v=aaaaaaaaaaa", "audio", dest, 26 * MB, {
      resolveApi: () => new Promise(() => {}),
      legacyPerResolverMs: 60
    }),
    /timeout/i
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 900, `settled in ${elapsed}ms`);
});

// ---------- song cache ----------

test("song cache: put/get round-trip + LRU eviction", async () => {
  zkMedia.clearSingCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-sing-cache-"));
  const src = path.join(dir, "src.mp3");
  fs.writeFileSync(src, Buffer.alloc(1024, 7));
  const deps = { singCacheDir: dir, singCacheMaxFiles: 2 };
  await zkMedia.singCachePut("aaaaaaaaaaa", src, { title: "One" }, deps);
  await zkMedia.singCachePut("bbbbbbbbbbb", src, { title: "Two" }, deps);
  const hit = await zkMedia.singCacheGet("aaaaaaaaaaa", deps);
  assert.ok(hit && hit.bytes === 1024 && hit.title === "One");
  await zkMedia.singCachePut("ccccccccccc", src, { title: "Three" }, deps);
  assert.equal(await zkMedia.singCacheGet("bbbbbbbbbbb", deps), null, "LRU oldest evicted");
  assert.ok(await zkMedia.singCacheGet("ccccccccccc", deps));
  zkMedia.clearSingCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("fetchAndSend: cache hit sends with downloadMs=0, no download", async () => {
  zkMedia.clearSingCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-sing-cache-"));
  const src = path.join(dir, "src.mp3");
  fs.writeFileSync(src, Buffer.alloc(2048, 3));
  await zkMedia.singCachePut("ddddddddddd", src, { title: "Cached Song" }, { singCacheDir: dir });
  const { ctx, replies } = fakeCtx();
  let downloadCalled = false;
  const { value: result, logs } = await captureLogs(() => zkMedia.fetchAndSend(
    { type: "audio", videoId: "ddddddddddd", title: null, ...ctx },
    {
      singCacheDir: dir,
      withReactionFeedback: async (_c, fn) => fn(),
      downloadWithSources: async () => { downloadCalled = true; throw new Error("must not run"); }
    }
  ));
  assert.equal(result.via, "cache-file");
  assert.equal(result.timing.downloadMs, 0);
  assert.equal(downloadCalled, false);
  assert.equal(replies.length, 1);
  assert.ok(replies[0].attachment, "audio attachment sent");
  assert.match(replies[0].body, /Cached Song/);
  assert.ok(logs.some((l) => l.includes("via=cache-file")), logs.join("\n"));
  zkMedia.clearSingCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- sing attempt ladder ----------

test("ladder: result #1 fails -> pause -> result #2 wins, no error text", async () => {
  gate.resetMediaGate();
  const { ctx, replies } = fakeCtx();
  const calls = [];
  const deps = {
    searchYouTube: async () => [
      { id: "aaaaaaaaaaa", title: "One", time: "3:00", channel: "C" },
      { id: "bbbbbbbbbbb", title: "Two", time: "3:00", channel: "C" }
    ],
    fetchAndSend: async (args) => {
      calls.push(args.videoId);
      if (args.videoId === "aaaaaaaaaaa") {
        const err = new Error("All sing resolve sources failed");
        err.failures = [{ label: "Piped server", reason: "network timeout" }];
        throw err;
      }
      return { via: "legacy-file", messageID: "m2" };
    },
    singLadderPauseMs: 1,
    singBlackholeRetryDelayMs: 1
  };
  const { value: result, logs } = await captureLogs(() => zkMedia.handleRequest(
    { type: "audio", args: ["gaan"], ...ctx },
    deps
  ));
  assert.equal(result.via, "legacy-file");
  assert.ok(calls.includes("bbbbbbbbbbb"), `ladder reached result #2: ${calls.join(",")}`);
  assert.equal(replies.length, 0, "no error text on the way");
  assert.ok(logs.some((l) => l.includes("ladder attempt=2")), logs.join("\n"));
});

test("ladder: both results fail -> ❌ react only", async () => {
  gate.resetMediaGate();
  const { ctx, replies, reactions } = fakeCtx();
  const deps = {
    searchYouTube: async () => [
      { id: "aaaaaaaaaaa", title: "One", time: "3:00", channel: "C" },
      { id: "bbbbbbbbbbb", title: "Two", time: "3:00", channel: "C" }
    ],
    fetchAndSend: async () => {
      const err = new Error("All sing resolve sources failed");
      err.failures = [{ label: "Piped server", reason: "network timeout" }];
      throw err;
    },
    singLadderPauseMs: 1,
    singBlackholeRetryDelayMs: 1
  };
  await zkMedia.handleRequest({ type: "audio", args: ["gaan"], ...ctx }, deps);
  assert.equal(replies.length, 0, "no error text");
  assert.ok(reactions.includes("❌"), `reactions: ${reactions.join(",")}`);
});
