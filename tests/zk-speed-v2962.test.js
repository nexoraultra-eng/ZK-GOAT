"use strict";

// v2.9.62 sing/video SG-egress fix. Live 2026-12-19
// 18:15–18:19 +06: sing round 2 cobalt resolved one
// candidate whose stream-open hung ~45s (resolveMs=47504
// against a 12s budget) → fail at ~2min; video round 2
// found candidates but direct googlevideo downloads timed
// out from Singapore → fail at ~3min. Fixes: 4s rejecting
// hard cap per candidate open with next-candidate fallback
// (max 3, cobalt open retry), proxied URLs first, 360p
// before 480p, cobalt round-2 collects 3 tunnels, 6s
// chunks with one retry, and user-facing totals (sing 30s,
// video 45s) with totalMs logged on failure.

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const hang = () => new Promise(() => {});

function mp3Stream() {
  const stream = Readable.from([Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)])]);
  stream.filename = "zk-sing.mp3";
  stream.contentType = "audio/mpeg";
  return { stream };
}

test("constants: 4s open cap, 30s sing total, 45s video total, 6s chunks x2", () => {
  assert.equal(zkMedia.SING_OPEN_CAP_MS, 4000);
  assert.equal(zkMedia.SING_TOTAL_BUDGET_MS, 30000);
  assert.equal(zkMedia.VIDEO_TOTAL_BUDGET_MS, 45000);
  assert.equal(zkMedia.CHUNK_TIMEOUT_MS, 6000);
  assert.equal(zkMedia.CHUNK_ATTEMPTS, 2);
});

test("withHardCap rejects a hanging promise at the cap", async () => {
  const startedAt = Date.now();
  await assert.rejects(zkMedia.withHardCap(hang(), 300, "Open"), /Open timeout/);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 800, `settled in ${elapsed}ms (cap 300 + grace)`);
});

test("urlKindOf: proxy surfaces vs direct googlevideo", () => {
  assert.equal(zkMedia.urlKindOf("https://pipedproxy-cmf.sh/videoplayback?x=1", "piped"), "proxy");
  assert.equal(zkMedia.urlKindOf("https://inv.example/latest_version?id=a&itag=140&local=true", "invidious"), "proxy");
  assert.equal(zkMedia.urlKindOf("https://cobalt.example/tunnel/abc", "cobalt"), "proxy");
  assert.equal(zkMedia.urlKindOf("https://rr1.googlevideo.com/videoplayback?x=1", "innertube"), "direct");
});

test("sing ranking: proxied candidate beats a better-bitrate direct one", () => {
  const ranked = zkMedia.rankSingCandidates([
    { url: "https://rr1.googlevideo.com/videoplayback?x=1", bitrate: 128000, format: "audio/mp4" },
    { url: "https://pipedproxy.example/videoplayback?x=1", bitrate: 96000, format: "audio/mp4" }
  ], 240, "piped");
  assert.equal(ranked[0].urlKind, "proxy");
  assert.equal(ranked[1].urlKind, "direct");
});

test("sing: hanging first candidate open is capped, second candidate wins", async () => {
  const startedAt = Date.now();
  const result = await zkMedia.resolveSingAudio("abc12345678", {
    disableRound2: true,
    singResolveDeadlineMs: 5000,
    singPerResolverTimeoutMs: 4000,
    singOpenCapMs: 400,
    singResolvers: [{
      id: "piped",
      label: "Piped server",
      run: async () => ({
        title: "Saiyaara",
        durationSeconds: 240,
        candidates: [
          { url: "https://pipedproxy.example/hang", bitrate: 128000, format: "audio/mp4" },
          { url: "https://pipedproxy.example/ok", bitrate: 128000, format: "audio/mp4" }
        ]
      })
    }],
    fetchStreamImpl: async (url) => {
      if (String(url).includes("hang")) return hang();
      return mp3Stream();
    }
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.source, "piped");
  assert.ok(String(result.candidate.url).includes("/ok"), "second candidate won");
  assert.ok(elapsed < 2500, `settled in ${elapsed}ms (400ms cap + second open)`);
  result.stream.destroy();
});

test("sing: round settles at its deadline even mid-open", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.resolveSingAudio("abc12345678", {
      disableRound2: true,
      singResolveDeadlineMs: 700,
      singPerResolverTimeoutMs: 5000,
      singOpenCapMs: 60000,
      singResolvers: [{
        id: "cobalt",
        label: "Cobalt server",
        run: async () => ({
          title: "Saiyaara",
          durationSeconds: 240,
          candidates: [{ url: "https://cobalt.example/tunnel/hang", bitrateKbps: 128, format: "audio/mpeg" }]
        })
      }],
      fetchStreamImpl: async () => hang()
    })
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1600, `settled in ${elapsed}ms (deadline 700 + grace)`);
});

test("video order: proxy first, then 360p before 480p", () => {
  const ordered = zkMedia.orderFastCandidates([
    { source: "innertube", kind: "pair", height: 480, urlKind: "direct", estBytes: 100 },
    { source: "piped", kind: "pair", height: 480, urlKind: "proxy", estBytes: 200 },
    { source: "piped", kind: "pair", height: 360, urlKind: "proxy", estBytes: 300 },
    { source: "invidious", kind: "single", height: 360, urlKind: "direct", estBytes: 50 }
  ]);
  // v2.9.71 spec change: attempt bands order
  // proxy≤480 -> direct≤480 -> proxy720 -> direct720
  // with 360p before 480p inside a band, and Invidious
  // now ranks below Innertube (Ohio: chocolatemoo
  // ECONNREFUSED, darkness timeouts).
  assert.deepEqual(
    ordered.map((c) => `${c.source}:${c.height}:${c.urlKind}`),
    ["piped:360:proxy", "piped:480:proxy", "innertube:480:direct", "invidious:360:direct"]
  );
});

test("cobalt sing round 2 collects tunnels from 3 instances", async () => {
  const result = await zkMedia.resolveSingViaCobalt("abc12345678", {
    singRound: 2,
    singCobaltTimeoutMs: 5000,
    cobaltInstances: ["https://c1.example", "https://c2.example", "https://c3.example", "https://c4.example"],
    fetchJson: async (url) => ({ url: `${url}tunnel/x`, filename: "Song.mp3" })
  });
  assert.equal(result.candidates.length, 3);
  assert.ok(result.candidates.every((c) => c.urlKind === "proxy"));
});

test("sing total deadline: fetchAndSend fails fast inside the budget", async () => {
  const startedAt = Date.now();
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await assert.rejects(
      zkMedia.fetchAndSend(
        {
          type: "audio",
          videoId: "abc12345678",
          title: "Saiyaara",
          message: { reply: async () => ({ messageID: "m1" }) },
          event: { threadID: "t1", senderID: "u1" },
          api: null,
          searchMs: 0,
          durationSeconds: 240
        },
        {
          disableMediaRetry: true,
          singTotalBudgetMs: 1200,
          singResolveDeadlineMs: 500,
          singPerResolverTimeoutMs: 400,
          round2SingResolveDeadlineMs: 400,
          round2SingPerResolverTimeoutMs: 300,
          instanceListFetch: async () => { throw new Error("list down"); },
          fetchJson: async () => { const e = new Error("network timeout"); throw e; },
          innertubeResolve: async () => { throw new Error("network timeout"); },
          resolveApi: async () => { throw new Error("network timeout"); },
          ytDlpDump: async () => { throw new Error("network timeout"); },
          downloadWithSources: async () => { await new Promise((r) => setTimeout(r, 60000)); }
        }
      )
    );
  } finally {
    console.log = original;
  }
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 4000, `failed fast in ${elapsed}ms (1200ms total budget + grace)`);
  assert.ok(lines.some((l) => /totalMs=\d+ winner=none via=failed/.test(l)), "failure totalMs logged");
});
