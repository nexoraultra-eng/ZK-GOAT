"use strict";

// v2.9.27 fast-video round 3: SG zero-candidate fix.
// Live failure being regression-tested: on Singapore the fast
// path logged "resolved=0 candidates probed=0 resolveMs=12201"
// (the 12s resolve deadline fired while every resolver was
// still queued behind event-loop blocks), then the 7-way
// legacy race took 6m27s with 19-28s watchdog blocks.
// Covers: per-resolver/per-instance failure logging, the
// zero-candidate deadline extension, SG-simulated resolver
// failures (yt-dlp + Innertube dead, Piped/Invidious alive),
// relaxed pair pickers, the probe-gate bypass, and the
// sequential best-effort chain replacing the race after a
// zero-candidate fast failure. All network faked.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-fast25-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);
const MB = 1048576;

function rangeResponse(body, status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body: { cancel: async () => {} }
  };
}

function rangeServer(payload) {
  return async (url, opts) => {
    const [, start, end] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const slice = payload.subarray(Number(start), Number(end) + 1);
    return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
  };
}

// cmf.sh-shaped Piped payload: no muxed streams, video-only +
// mp4a audio pairs only (the live SG shape).
function pipedPayload() {
  return {
    title: "Saiyaara",
    duration: 248,
    videoStreams: [
      { url: "https://cdn.example/piped-720", videoOnly: true, mimeType: 'video/mp4; codecs="avc1.640028"', quality: "720p", bitrate: 1800000 },
      { url: "https://cdn.example/piped-480", videoOnly: true, mimeType: 'video/mp4; codecs="avc1.4d401f"', quality: "480p", bitrate: 800000 },
      { url: "https://cdn.example/piped-360", videoOnly: true, mimeType: 'video/mp4; codecs="avc1.4d401e"', quality: "360p", bitrate: 450000 }
    ],
    audioStreams: [
      { url: "https://cdn.example/piped-audio", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 }
    ]
  };
}

// darkness-shaped Invidious payload: muxed itag 18 + adaptive.
function invidiousPayload() {
  return {
    title: "Saiyaara",
    lengthSeconds: 248,
    formatStreams: [
      { url: "https://cdn.example/inv-18", qualityLabel: "360p", resolution: "640x360", type: "video/mp4", bitrate: 500000 }
    ],
    adaptiveFormats: [
      { url: "https://cdn.example/inv-480", qualityLabel: "480p", resolution: "854x480", type: 'video/mp4; codecs="avc1.4d401f"', bitrate: 800000 },
      { url: "https://cdn.example/inv-audio", type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 }
    ]
  };
}

function fakeFetchJson(routes) {
  return async (url) => {
    for (const [match, handler] of routes) {
      if (url.includes(match)) return handler(url);
    }
    const err = new Error(`Request failed (HTTP 404)`);
    err.status = 404;
    throw err;
  };
}

// ---------- resolver logging + SG simulation ----------

test("resolveFastCandidates: SG simulation — yt-dlp/Innertube dead, Piped/Invidious still yield candidates, every resolver logged", async () => {
  const logs = [];
  const { candidates, failures } = await zkMedia.resolveFastCandidates("suk3mW0tDPA", {
    log: (line) => logs.push(line),
    instanceHealth: new Map(),
    // v2.9.79 spec change: round 1 staggers non-piped
    // resolvers +1000ms behind piped; this logging
    // test launches everyone at once to keep its
    // every-resolver-logged premise.
    resolverStaggerMs: 0,
    infoTimeoutMs: 800,
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: async () => { throw new Error("Sign in to confirm you're not a bot"); },
    innertubeResolve: async () => { throw new Error("Innertube playability LOGIN_REQUIRED"); },
    ytdlImpl: { getInfo: async () => { throw new Error("HTTP 429"); } },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", async () => pipedPayload()],
      ["inv.example/api/v1/videos/", async () => invidiousPayload()],
      ["cobalt.example", async () => { const e = new Error("server error (502)"); e.status = 502; throw e; }]
    ])
  });

  const sources = new Set(candidates.map((c) => c.source));
  assert.ok(sources.has("piped"), "Piped pair candidates survive");
  assert.ok(sources.has("invidious"), "Invidious candidates survive");
  assert.ok(candidates.some((c) => c.source === "piped" && c.kind === "pair" && c.height === 480), "Piped 480p pair present");
  assert.ok(candidates.some((c) => c.source === "invidious" && c.kind === "single" && c.height === 360), "Invidious muxed 360p present");

  // Per-resolver outcome logging (the live failure was silent).
  // v2.9.48: yt-dlp is a delayed last resort — Piped/Invidious
  // delivered, so yt-dlp never launches and never fails.
  assert.ok(!logs.some((l) => /resolver round=1 ytdlp FAIL/.test(l)), "yt-dlp skipped when piped/invidious deliver");
  assert.ok(logs.some((l) => /resolver round=1 innertube FAIL/.test(l)), "Innertube failure logged");
  assert.ok(logs.some((l) => /resolver round=1 piped instance=https:\/\/piped\.example ok candidates=[1-9]/.test(l)), "Piped instance success logged");
  assert.ok(logs.some((l) => /resolver round=1 invidious instance=https:\/\/inv\.example ok candidates=[1-9]/.test(l)), "Invidious instance success logged");
  assert.ok(logs.some((l) => /resolver round=1 piped ok candidates=/.test(l)), "Piped resolver summary logged");
  assert.ok(logs.some((l) => /resolve done round=1 candidates=[1-9]/.test(l)), "resolve summary logged");
  assert.ok(!failures.some((f) => f.source === "ytdlp"), "skipped yt-dlp is not a failure");
  assert.ok(logs.some((l) => /resolve budget round=1 resolveBudgetMs=6000 perResolverMs=3000 abortedResolvers=\d+/.test(l)), "budget line logged");
});

test("resolveFastCandidates: a resolver answering inside the 6s budget still lands its candidates", async () => {
  const logs = [];
  const { candidates } = await zkMedia.resolveFastCandidates("suk3mW0tDPA", {
    log: (line) => logs.push(line),
    instanceHealth: new Map(),
    fastResolveDeadlineMs: 5000,
    infoTimeoutMs: 800,
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: async () => { throw new Error("bot check"); },
    innertubeResolve: async () => { throw new Error("playability"); },
    ytdlImpl: { getInfo: async () => { throw new Error("HTTP 429"); } },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    fetchJson: fakeFetchJson([
      // Piped answers at 300ms — inside the resolve budget.
      ["piped.example/streams/", async () => {
        await new Promise((r) => setTimeout(r, 300));
        return pipedPayload();
      }],
      ["inv.example/api/v1/videos/", async () => { throw new Error("HTTP 403"); }],
      ["cobalt.example", async () => { throw new Error("HTTP 502"); }]
    ])
  });

  assert.ok(candidates.some((c) => c.source === "piped"), "Piped candidates inside the budget are kept");
  assert.ok(logs.some((l) => /resolve budget round=1 resolveBudgetMs=5000/.test(l)), "budget line logged");
});

// ---------- relaxed pickers / candidate guarantees ----------

test("pickPipedVideoPair: opus-only audio and unparseable quality still produce a pair", () => {
  const opusOnly = {
    videoStreams: [
      { url: "https://cdn.example/v480", videoOnly: true, mimeType: "video/mp4", quality: "480p", bitrate: 800000 }
    ],
    audioStreams: [
      { url: "https://cdn.example/opus", mimeType: "audio/webm", codec: "opus", bitrate: 96000 }
    ]
  };
  const pair = zkMedia.pickPipedVideoPair(opusOnly, { maxHeight: 480 });
  assert.ok(pair, "opus audio fallback pairs instead of returning null");
  assert.equal(pair.audioUrl, "https://cdn.example/opus");

  const oddQuality = {
    videoStreams: [
      { url: "https://cdn.example/vhd", videoOnly: true, mimeType: "video/mp4", quality: "HD", bitrate: 800000 }
    ],
    audioStreams: [
      { url: "https://cdn.example/m4a", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 }
    ]
  };
  const pair2 = zkMedia.pickPipedVideoPair(oddQuality, { maxHeight: 480 });
  assert.ok(pair2, "unparseable quality label does not zero the source");
  assert.equal(pair2.height, 0);
});

test("pickInvidiousVideoPair: non-avc mp4 + opus audio fallback pair", () => {
  const data = {
    adaptiveFormats: [
      { url: "https://cdn.example/mp4v", qualityLabel: "480p", type: 'video/mp4; codecs="mp4v.20.8"', bitrate: 700000 },
      { url: "https://cdn.example/opus", type: 'audio/webm; codecs="opus"', bitrate: 96000 }
    ]
  };
  const pair = zkMedia.pickInvidiousVideoPair(data, { maxHeight: 480 });
  assert.ok(pair, "relaxed pass pairs non-avc mp4 with opus audio");
  assert.equal(pair.videoUrl, "https://cdn.example/mp4v");
});

test("buildInvidiousFastCandidates: latest_version candidate guarantees a candidate whenever formats exist", () => {
  const data = {
    title: "Song",
    lengthSeconds: 200,
    formatStreams: [],
    adaptiveFormats: [
      { url: "https://cdn.example/vonly", qualityLabel: "720p", type: 'video/mp4; codecs="avc1.640028"', bitrate: 1800000 }
      // no audio at all -> pair pick fails
    ]
  };
  const candidates = zkMedia.buildInvidiousFastCandidates(data, "https://inv.example", "abc12345678");
  assert.ok(candidates.length >= 1, "never zero when the instance returned formats");
  assert.ok(candidates.some((c) => c.url.includes("/latest_version?id=abc12345678&itag=18")), "latest_version itag-18 single offered");
});

test("buildInnertubeFastCandidates: falls back to legacy candidates when the fast picker yields nothing", () => {
  const resolved = {
    title: "Song",
    durationSeconds: 200,
    muxed: [],
    adaptive: [],
    candidates: [{ kind: "single", url: "https://cdn.example/it18", format: "video/mp4" }]
  };
  const candidates = zkMedia.buildInnertubeFastCandidates(resolved, "VISIONOS");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].source, "innertube");
  assert.equal(candidates[0].url, "https://cdn.example/it18");
});

// ---------- probe gate bypass ----------

test("downloadFastVideo: all probes failing still attempts downloads by resolver priority (probe is not a hard gate)", async () => {
  const dest = tmpDest();
  const logs = [];
  const attempts = [];
  const mkCandidate = (id, source) => ({
    id, source, label: source, kind: "single", height: 480,
    title: "Song", probeUrl: `https://cdn.example/${id}`, estBytes: 10 * MB,
    download: async (d, ctx) => {
      attempts.push({ id, allowCollapse: ctx.allowCollapse, deadlineMs: ctx.deadlineMs });
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  });
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: (line) => logs.push(line),
      ffprobeImpl: async () => null,
      fastResolveCandidates: async () => ({
        candidates: [mkCandidate("inner", "innertube"), mkCandidate("pip", "piped")],
        failures: []
      }),
      probeCandidate: async (candidate) => {
        candidate.probe = { ok: false, mbps: 0, error: new Error("HTTP 403") };
        candidate.etaSec = null;
        return candidate;
      }
    });
    assert.equal(result.source, "piped", "Piped attempted first by resolver priority");
    assert.deepEqual(attempts.map((a) => a.id), ["pip"], "first bypass attempt wins");
    assert.equal(attempts[0].allowCollapse, true, "stall-switch stays armed while another candidate waits");
    assert.ok(attempts[0].deadlineMs <= 20000 && attempts[0].deadlineMs >= 8000, "bypass attempts are budget-capped at 20s");
    assert.ok(logs.some((l) => /probe gate bypass/.test(l)), "bypass logged");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- best-effort chain after zero candidates ----------

test("downloadWithSources: zero fast candidates -> best-effort Piped download wins, legacy race never runs", async () => {
  const dest = tmpDest();
  const logs = [];
  const payload = Buffer.alloc(5000);
  FTYP.copy(payload, 0);
  const raceCalls = [];
  const raceSeam = (name) => async () => { raceCalls.push(name); throw new Error("legacy race must not run"); };
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "suk3mW0tDPA", type: "video", dest },
      {
        fastVideo: true,
        log: (line) => logs.push(line),
        instanceHealth: new Map(),
        ffprobeImpl: async () => null,
        validateFile: async () => {},
        fastResolveCandidates: async () => ({
          candidates: [],
          failures: [{ source: "piped", label: "Piped server", reason: "network timeout" }]
        }),
        pipedInstances: ["https://piped.example"],
        invidiousInstances: ["https://inv.example"],
        cobaltInstances: ["https://cobalt.example"],
        fetchJson: fakeFetchJson([
          ["piped.example/streams/", async () => ({
            title: "Saiyaara",
            duration: 248,
            videoStreams: [
              { url: "https://cdn.example/muxed18", videoOnly: false, mimeType: "video/mp4", quality: "360p", itag: 18, bitrate: 500000 }
            ],
            audioStreams: []
          })]
        ]),
        probeRangeUrl: async () => ({
          ok: true, mbps: 2, totalBytes: payload.length,
          firstChunk: payload.subarray(0, 1000), rangeSupported: true
        }),
        fetchImpl: rangeServer(payload),
        ytdlpDownload: raceSeam("ytdlp"),
        innertubeDownload: raceSeam("innertube"),
        pipedDownload: raceSeam("piped"),
        cobaltDownload: raceSeam("cobalt"),
        invidiousDownload: raceSeam("invidious"),
        ytdlDownload: raceSeam("ytdl")
      }
    );
    assert.equal(result.source, "piped");
    assert.equal(result.title, "Saiyaara");
    assert.ok(result.timing.bestEffortMs != null, "best-effort timing attached");
    assert.deepEqual(raceCalls, [], "no legacy racer/fallback seam was touched");
    assert.ok(fs.readFileSync(dest).equals(payload), "file downloaded byte-exact via best-effort");
    assert.ok(logs.some((l) => /best-effort winner source=piped/.test(l)), "best-effort winner logged");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadWithSources: zero candidates + best-effort failure skips the race and lands in the sequential fallback", async () => {
  const dest = tmpDest();
  const raceAttempts = [];
  zkMedia.clearVideoCache(); // v2.9.79 spec change: video cache is per-videoId; isolate from earlier tests
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "suk3mW0tDPA", type: "video", dest },
      {
        fastVideo: true,
        log: () => {},
        instanceHealth: new Map(),
        ffprobeImpl: async () => null,
        validateFile: async () => {},
        fastResolveCandidates: async () => ({ candidates: [], failures: [] }),
        pipedInstances: ["https://piped.example"],
        invidiousInstances: ["https://inv.example"],
        cobaltInstances: ["https://cobalt.example"],
        fetchJson: async () => { throw new Error("HTTP 502"); },
        innertubeResolve: async () => { throw new Error("playability"); },
        ytdlpDownload: async () => { throw new Error("bot check"); },
        // Racer invocations carry deps.race=true (runRacer);
        // the sequential fallback does not. Succeed only there.
        pipedDownload: async (videoId, type, d, deps) => {
          if (deps.race) {
            raceAttempts.push("piped");
            throw new Error("race must be skipped");
          }
          fs.writeFileSync(d, FTYP);
          return { title: "Fallback Song", format: "video/mp4", instance: "https://piped.example" };
        },
        innertubeDownload: async () => { throw new Error("no"); },
        cobaltDownload: async () => { throw new Error("no"); },
        invidiousDownload: async () => { throw new Error("no"); },
        ytdlDownload: async () => { throw new Error("no"); }
      }
    );
    assert.equal(result.source, "piped");
    assert.equal(result.title, "Fallback Song");
    assert.deepEqual(raceAttempts, [], "7-way race skipped after zero-candidate fast failure");
    assert.ok(result.timing.bestEffortMs != null, "best-effort ran before the fallback");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});
