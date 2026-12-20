"use strict";

// v2.9.79. Ohio live 2026-12-20 16:06 +06 (ytb -v
// brodyaga funk Gangstar -> 3): FastVideo round 1
// grace-settled at resolveMs=2198 and aborted piped
// at 1889ms; invidious/api direct probes + attempts
// all 403'd; legacy Piped/Invidious 403, Cobalt and
// yt-dlp timeout -> fail react. Sing in the same
// minutes won via piped proxy repeatedly: the piped
// proxy is the only proven Ohio video route, direct
// googlevideo 403s from Ohio.
// Fixes: piped-first resolve (6000ms cap, others
// stagger +1000ms, round never settles before piped
// settles/caps), direct candidates dropped when
// piped yields proxy candidates, all-403 round 2
// (fresh piped re-resolve + cobalt cjs.nz 10000ms,
// proxy-only attempts), browser UA/Referer/Origin
// on direct googlevideo, video cache by
// videoId+height, result-#2 ladder for direct-link
// flows (number-pick keeps the chosen video).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MB = 1048576;
const tmpDest = (ext = "mp4") =>
  path.join(os.tmpdir(), `zk-v2979-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const failFast = (msg) => async () => { throw new Error(msg); };
const http403 = () => {
  const err = new Error("HTTP 403");
  err.status = 403;
  return err;
};

test("constants: v2.9.79", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.PIPED_RESOLVE_TIMEOUT_MS, 6000);
  assert.equal(zkMedia.RESOLVER_STAGGER_MS, 1000);
  assert.equal(zkMedia.COBALT_403_ROUND2_TIMEOUT_MS, 10000);
  assert.equal(zkMedia.VIDEO_CACHE_MAX_FILES, 20);
  assert.equal(zkMedia.VIDEO_CACHE_MAX_BYTES, 300 * 1024 * 1024);
  assert.equal(zkMedia.VIDEO_LADDER_PAUSE_MS, 5000);
});

// ---------- piped-first settle ----------

function pipedPayload() {
  return {
    title: "Brodyaga Funk",
    duration: 136,
    videoStreams: [
      { url: "https://cdn.example/piped-480", videoOnly: true, mimeType: 'video/mp4; codecs="avc1.4d401f"', quality: "480p", bitrate: 800000 }
    ],
    audioStreams: [
      { url: "https://cdn.example/piped-audio", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 }
    ]
  };
}

function invidiousPayload() {
  return {
    title: "Brodyaga Funk",
    lengthSeconds: 136,
    formatStreams: [
      { url: "https://cdn.example/inv-18", qualityLabel: "360p", resolution: "640x360", type: "video/mp4", bitrate: 500000 }
    ],
    adaptiveFormats: []
  };
}

function fakeFetchJson(routes) {
  return async (url, opts = {}) => {
    for (const [match, handler] of routes) {
      if (url.includes(match)) return handler(url, opts);
    }
    const err = new Error("Request failed (HTTP 404)");
    err.status = 404;
    throw err;
  };
}

test("resolve round 1: grace settle waits for piped (piped-first)", async () => {
  const logs = [];
  const result = await zkMedia.resolveFastCandidates("dQw4w9WgXcQ", {
    log: (line) => logs.push(line),
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    perResolverTimeoutMs: 600,
    fastResolveDeadlineMs: 2500,
    pipedResolveTimeoutMs: 1500,
    resolverStaggerMs: 100,
    firstCandidateGraceMs: 50,
    lowPriorityGraceMs: 100,
    ytDlpDump: failFast("bot check"),
    innertubeResolve: failFast("LOGIN_REQUIRED"),
    ytdlImpl: { getInfo: failFast("HTTP 429") },
    resolveApi: failFast("HTTP 403"),
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", async () => { await delay(700); return pipedPayload(); }],
      ["inv.example/api/v1/videos/", async () => { await delay(50); return invidiousPayload(); }],
      ["cobalt.example", failFast("HTTP 502")]
    ])
  });
  // Invidious settled ~150ms and its 100ms grace would
  // have closed the round at ~250ms; piped settles at
  // 700ms and must be in the result.
  assert.ok(result.candidates.some((c) => c.source === "piped"), "piped candidates joined the round");
  assert.ok(result.candidates.some((c) => c.source === "invidious"), "invidious candidates kept");
  assert.ok(result.resolveMs >= 600, `round waited for piped, resolveMs=${result.resolveMs}`);
  assert.equal(result.candidates[0].source, "piped", "piped leads the order");
});

test("resolve round 2 all-403: cobalt settles at its 10000ms cap (scaled)", async () => {
  const logs = [];
  const hang = () => new Promise(() => {});
  const result = await zkMedia.resolveFastCandidates("dQw4w9WgXcQ", {
    log: (line) => logs.push(line),
    instanceHealth: new Map(),
    resolveRound: 2,
    all403Round2: true,
    cobalt403TimeoutMs: 300,
    round2ResolveBudgetMs: 2500,
    round2PerResolverTimeoutMs: 1500,
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: failFast("bot check"),
    innertubeResolve: failFast("LOGIN_REQUIRED"),
    ytdlImpl: { getInfo: failFast("HTTP 429") },
    resolveApi: failFast("HTTP 403"),
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", failFast("HTTP 500")],
      ["inv.example/api/v1/videos/", failFast("HTTP 403")],
      ["cobalt.example", hang]
    ])
  });
  assert.equal(result.candidates.length, 0);
  const cobaltFail = logs.find((l) => /resolver round=2 cobalt FAIL/.test(l));
  assert.ok(cobaltFail, logs.join("\n"));
  const ms = Number(cobaltFail.match(/ms=(\d+)/)[1]);
  assert.ok(ms <= 300 + 250 + 700, `cobalt settled at its 403-round cap, ms=${ms}`);
});

// ---------- direct-drop + all-403 round 2 ----------

function fastDeps(over = {}) {
  return {
    log: () => {},
    validateFile: async () => {},
    ffprobeImpl: async () => null,
    probeCandidate: async (candidate) => {
      candidate.probe = { ok: true, mbps: 5, totalBytes: candidate.estBytes, firstChunk: Buffer.alloc(8), rangeSupported: true };
      candidate.etaSec = candidate.estBytes / (5 * MB);
      return candidate;
    },
    downloadRangeParallel: async (url, d) => { fs.writeFileSync(d, FTYP); },
    ...over
  };
}

const mkCand = (id, over = {}) => ({
  id, source: "piped", label: "Piped server", kind: "single", height: 480,
  url: `https://pipedproxy.example/${id}`, probeUrl: `https://pipedproxy.example/${id}`,
  urlKind: "proxy", estBytes: 5 * MB, format: "video/mp4", title: "V", ...over
});

test("direct-drop: piped proxy candidates drop direct attempts", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const candidates = [
    mkCand("proxy480"),
    mkCand("inv480", {
      source: "invidious", label: "Invidious server",
      url: "https://cdn.example/inv480", probeUrl: "https://cdn.example/inv480", urlKind: "direct"
    }),
    mkCand("api0", {
      source: "api", label: "Video server (MP4 API)", height: 0,
      url: "https://cdn.example/api0", probeUrl: "https://cdn.example/api0", urlKind: "direct"
    })
  ];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: async () => ({
        candidates, failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
      }),
      downloadRangeParallel: async (url, d) => { tried.push(url); fs.writeFileSync(d, FTYP); }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(tried, ["https://pipedproxy.example/proxy480"], "only the proxy candidate was attempted");
    assert.ok(logs.some((l) => /proxy-only round=1 droppedDirect=2/.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});

test("all-403 round 1 -> round 2 fresh piped, proxy-only attempts", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const roundDeps = [];
  const round1 = [
    mkCand("stale480"),
    mkCand("inv480", {
      source: "invidious", label: "Invidious server",
      url: "https://cdn.example/inv480", probeUrl: "https://cdn.example/inv480", urlKind: "direct"
    })
  ];
  const round2 = [
    mkCand("fresh360", { height: 360 }),
    mkCand("inv360", {
      source: "invidious", label: "Invidious server", height: 360,
      url: "https://cdn.example/inv360", probeUrl: "https://cdn.example/inv360", urlKind: "direct"
    })
  ];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: async (videoId, deps) => {
        roundDeps.push({ round: deps.resolveRound, all403Round2: deps.all403Round2 === true });
        return {
          candidates: deps.resolveRound === 2 ? round2 : round1,
          failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0,
          round: deps.resolveRound
        };
      },
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/stale480/.test(url)) throw http403();
        fs.writeFileSync(d, FTYP);
      }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/stale480",
      "https://pipedproxy.example/fresh360"
    ], "direct candidates never attempted in either round");
    assert.deepEqual(roundDeps, [
      { round: 1, all403Round2: false },
      { round: 2, all403Round2: true }
    ]);
    assert.ok(logs.some((l) => /round 1 all-403/.test(l)), logs.join("\n"));
    assert.ok(logs.some((l) => /proxy-only round=2 droppedDirect=1 .*reason=all-403/.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});

// ---------- video cache ----------

test("video cache: repeat request sends from cache (via=cache-file)", async () => {
  zkMedia.clearVideoCache();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v2979-cache-"));
  const dest1 = tmpDest();
  const dest2 = tmpDest();
  const lines = [];
  const originalLog = console.log;
  console.log = (line) => { lines.push(String(line)); };
  let resolveCalls = 0;
  const deps = fastDeps({
    fastVideo: true,
    videoCacheDir: cacheDir,
    fastResolveCandidates: async () => {
      resolveCalls++;
      if (resolveCalls > 1) throw new Error("resolver must not run on a cache hit");
      return {
        candidates: [mkCand("proxy480")],
        failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
      };
    }
  });
  try {
    const first = await zkMedia.downloadWithSources(
      { videoId: "cachevid123", type: "video", dest: dest1 }, deps
    );
    assert.equal(first.source, "piped");
    assert.equal(first.height, 480);
    const second = await zkMedia.downloadWithSources(
      { videoId: "cachevid123", type: "video", dest: dest2 }, deps
    );
    assert.equal(second.source, "cache");
    assert.equal(second.timing.via, "cache-file");
    assert.equal(second.height, 480);
    assert.ok(fs.existsSync(dest2), "cached file copied to dest");
    assert.ok(lines.some((l) => /cache hit videoId=cachevid123 .*via=cache-file/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /cache store videoId=cachevid123 height=480/.test(l)), lines.join("\n"));
  } finally {
    console.log = originalLog;
    zkMedia.clearVideoCache();
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(dest1, { force: true });
    fs.rmSync(dest2, { force: true });
  }
});

// ---------- direct headers ----------

test("headers on direct: googlevideo carries UA + Referer + Origin", () => {
  const h = zkMedia.browserHeaders("https://rr1---sn-x.googlevideo.com/videoplayback?id=abc");
  assert.ok(h["User-Agent"], "browser UA present");
  assert.equal(h.Referer, "https://www.youtube.com/");
  assert.equal(h.Origin, "https://www.youtube.com");
  const other = zkMedia.browserHeaders("https://cdn.example/file.mp4");
  assert.equal(other.Origin, undefined, "non-YouTube hosts keep their own surface");
});

// ---------- video ladder ----------

test("video ladder: direct-link failure tries result #2 once", async () => {
  const calls = [];
  const result = await zkMedia.videoDirectLinkLadder(
    { type: "video", videoId: "linkvid1234", title: null, message: {}, event: {}, api: {} },
    {
      videoLadderPauseMs: 1,
      fetchAndSend: async (args) => {
        calls.push(args.videoId);
        if (args.videoId === "linkvid1234") throw new Error("all routes failed");
        return { ok: true, videoId: args.videoId };
      },
      getVideoInfo: async () => ({ title: "Brodyaga Funk" }),
      searchYouTube: async () => [
        { id: "linkvid1234", title: "Brodyaga Funk", channel: "A", time: "2:16" },
        { id: "altvid12345", title: "Brodyaga Funk (alt upload)", channel: "B", time: "2:16" }
      ]
    }
  );
  assert.deepEqual(calls, ["linkvid1234", "altvid12345"]);
  assert.equal(result.videoId, "altvid12345");
});

test("video ladder: no alt result keeps the original failure", async () => {
  await assert.rejects(
    zkMedia.videoDirectLinkLadder(
      { type: "video", videoId: "linkvid1234", title: "Brodyaga Funk", message: {}, event: {}, api: {} },
      {
        videoLadderPauseMs: 1,
        fetchAndSend: async () => { throw new Error("all routes failed"); },
        searchYouTube: async () => [{ id: "linkvid1234", title: "Brodyaga Funk", channel: "A", time: "2:16" }]
      }
    ),
    /all routes failed/
  );
});
