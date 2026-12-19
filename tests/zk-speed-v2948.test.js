"use strict";

// v2.9.48 speed emergency round.
// Live Singapore evidence being regression-tested: resolvers
// hung to ~42s network timeouts (innertube/invidious/ytdl/
// api/cobalt/ytdlp), video totalMs=72155, sing fast path
// failed over to a 31s legacy cobalt download — while piped
// cmf.sh answered in 4.7s. The fix: per-resolver 3s abort,
// total resolve budget 6s, first usable candidate starts the
// download (rest aborted), 2s probe cap that never blocks a
// download, stall switch at <10% progress after 3s, yt-dlp
// as a delayed last resort, piped-first ordering. All
// network faked; budgets scaled down where a test needs a
// fast clock.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-speed48-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);
const MB = 1048576;

function pipedPayload() {
  return {
    title: "Saiyaara",
    duration: 248,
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
    title: "Saiyaara",
    lengthSeconds: 248,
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

const failFast = (msg) => async () => { throw new Error(msg); };
const hang = (record) => (url, opts = {}) => new Promise((_, reject) => {
  if (record) record.signal = opts.signal;
  if (opts.signal) {
    if (opts.signal.aborted) return reject(new Error("aborted"));
    opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }
});

function baseDeps(extra = {}) {
  return {
    log: () => {},
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: failFast("Sign in to confirm you're not a bot"),
    innertubeResolve: failFast("Innertube playability LOGIN_REQUIRED"),
    ytdlImpl: { getInfo: failFast("HTTP 429") },
    resolveApi: failFast("HTTP 403"),
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", async () => pipedPayload()],
      ["inv.example/api/v1/videos/", async () => invidiousPayload()],
      ["cobalt.example", failFast("HTTP 502")]
    ]),
    ...extra
  };
}

// ---------- budgets & ordering constants ----------

test("v2.9.48 budgets: 3s per resolver, 6s resolve, 2s probe, piped-first race order", () => {
  assert.equal(zkMedia.RESOLVE_BUDGET_MS, 6000);
  assert.equal(zkMedia.PER_RESOLVER_TIMEOUT_MS, 3000);
  assert.equal(zkMedia.YTDLP_RESOLVE_TIMEOUT_MS, 5000);
  assert.equal(zkMedia.FAST_PROBE_TIMEOUT_MS, 2000);
  assert.equal(zkMedia.STALL_CHECK_MS, 3000);
  assert.equal(zkMedia.STALL_MIN_RATIO, 0.10);
  assert.equal(zkMedia.SING_RESOLVE_DEADLINE_MS, 6000);
  assert.equal(zkMedia.SING_HEADER_TIMEOUT_MS, 3000);
  // v2.9.67 evidence order: piped cmf proxy → invidious
  // direct → … → cobalt last (empty tunnel evidence).
  assert.deepEqual(zkMedia.RACE_ORDER, ["piped", "invidious", "innertube", "ytdlp", "cobalt"]);
  assert.equal(zkMedia.RACE_ORDER_VIDEO[0], "piped");
  assert.equal(zkMedia.RACE_ORDER_VIDEO[zkMedia.RACE_ORDER_VIDEO.length - 1], "cobalt");
  assert.equal(zkMedia.SING_RESOLVERS[0].id, "piped");
  assert.equal(zkMedia.SING_RESOLVERS[1].id, "invidious");
});

test("orderInstances: cmf.sh leads piped even when EWMA favors a 500-ing instance", () => {
  const health = new Map();
  health.set("piped:https://api.piped.private.coffee", { ewmaMs: 100, failUntil: 0 });
  health.set("piped:https://pipedapi.cmf.sh", { ewmaMs: 4700, failUntil: 0 });
  const ordered = zkMedia.orderInstances("piped", [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
    "https://pipedapi.cmf.sh"
  ], { instanceHealth: health });
  assert.equal(ordered[0], "https://pipedapi.cmf.sh", "live-proven instance first");
  assert.ok(ordered.includes("https://api.piped.private.coffee"), "500-ing instances stay listed");
});

// ---------- resolver timeouts & budget ----------

test("resolveFastCandidates: hanging resolver is aborted at its 3s cap (scaled), signal fires", async () => {
  const record = {};
  const logs = [];
  const startedAt = Date.now();
  const { candidates, failures } = await zkMedia.resolveFastCandidates("abc12345678", baseDeps({
    log: (line) => logs.push(line),
    perResolverTimeoutMs: 200,
    fastResolveDeadlineMs: 5000,
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", hang(record)],
      ["inv.example/api/v1/videos/", failFast("HTTP 403")],
      ["cobalt.example", failFast("HTTP 502")]
    ])
  }));
  const elapsed = Date.now() - startedAt;
  assert.equal(candidates.length, 0);
  assert.ok(elapsed < 1500, `resolve settled at the per-resolver cap, took ${elapsed}ms`);
  assert.equal(record.signal?.aborted, true, "hanging instance fetch was aborted");
  assert.ok(failures.some((f) => f.source === "piped" && f.reason === "network timeout"), "piped failure is a timeout, not a 42s hang");
  assert.ok(logs.some((l) => /resolve budget round=1 resolveBudgetMs=5000 perResolverMs=200/.test(l)), "budget line logged");
});

test("resolveFastCandidates: total budget aborts every hanging resolver", async () => {
  const logs = [];
  const startedAt = Date.now();
  const { candidates, abortedResolvers } = await zkMedia.resolveFastCandidates("abc12345678", baseDeps({
    log: (line) => logs.push(line),
    perResolverTimeoutMs: 3000,
    fastResolveDeadlineMs: 600,
    ytDlpDump: () => new Promise(() => {}),
    innertubeResolve: () => new Promise(() => {}),
    ytdlImpl: { getInfo: () => new Promise(() => {}) },
    resolveApi: () => new Promise(() => {}),
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", () => new Promise(() => {})],
      ["inv.example/api/v1/videos/", () => new Promise(() => {})],
      ["cobalt.example", () => new Promise(() => {})]
    ])
  }));
  const elapsed = Date.now() - startedAt;
  assert.equal(candidates.length, 0);
  assert.ok(elapsed < 2000, `budget held: resolve returned in ${elapsed}ms, not 42s`);
  assert.ok(abortedResolvers >= 6, `pending resolvers counted as aborted (got ${abortedResolvers})`);
  assert.ok(logs.some((l) => /resolve budget round=1 resolveBudgetMs=600/.test(l)), "budget line logged");
});

test("resolveFastCandidates: first candidate finishes resolve — slow resolvers aborted, yt-dlp never launches", async () => {
  const logs = [];
  let dumpCalls = 0;
  const startedAt = Date.now();
  const { candidates, abortedResolvers } = await zkMedia.resolveFastCandidates("abc12345678", baseDeps({
    log: (line) => logs.push(line),
    ytDlpDump: async () => { dumpCalls++; throw new Error("bot check"); },
    innertubeResolve: async () => {
      await new Promise((r) => setTimeout(r, 5000));
      throw new Error("too late");
    },
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", async () => {
        await new Promise((r) => setTimeout(r, 100));
        return pipedPayload();
      }],
      ["inv.example/api/v1/videos/", failFast("HTTP 403")],
      ["cobalt.example", failFast("HTTP 502")]
    ])
  }));
  const elapsed = Date.now() - startedAt;
  assert.ok(candidates.some((c) => c.source === "piped"), "piped candidates returned");
  assert.equal(candidates[0].source, "piped", "piped candidates lead the order");
  assert.ok(elapsed < 1500, `resolve finished on first candidate + grace, took ${elapsed}ms`);
  assert.ok(abortedResolvers >= 1, "the hanging innertube resolver was aborted, not awaited");
  assert.equal(dumpCalls, 0, "yt-dlp never launches when a primary delivers");
});

test("resolveFastCandidates: yt-dlp launches as last resort when every primary fails", async () => {
  let dumpCalls = 0;
  const { candidates } = await zkMedia.resolveFastCandidates("abc12345678", baseDeps({
    ytDlpDump: async () => {
      dumpCalls++;
      return {
        title: "Saiyaara",
        duration: 248,
        formats: [
          { format_id: "18", url: "https://cdn.example/yt18", height: 360, vcodec: "avc1.42001E", acodec: "mp4a.40.2", filesize_approx: 8 * MB }
        ]
      };
    },
    fetchJson: fakeFetchJson([
      ["piped.example/streams/", failFast("HTTP 500")],
      ["inv.example/api/v1/videos/", failFast("HTTP 403")],
      ["cobalt.example", failFast("HTTP 502")]
    ])
  }));
  assert.equal(dumpCalls, 1, "yt-dlp dump ran once as the last resort");
  assert.ok(candidates.some((c) => c.source === "ytdlp"), "yt-dlp candidates returned");
});

// ---------- download start, probe, stall switch ----------

test("downloadFastVideo: download starts on the first candidate without a long probe phase", async () => {
  const dest = tmpDest();
  const startedAt = Date.now();
  let downloadStartedAt = null;
  const candidate = {
    id: "c1", source: "piped", label: "Piped server", kind: "single", height: 480,
    title: "Song", probeUrl: "https://cdn.example/v", estBytes: 10 * MB,
    download: async (d) => {
      downloadStartedAt = Date.now();
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  };
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: () => {},
      ffprobeImpl: async () => null,
      fastResolveCandidates: async () => ({ candidates: [candidate], failures: [], abortedResolvers: 2, resolveBudgetMs: 6000 }),
      probeCandidate: async (c) => {
        c.probe = { ok: true, mbps: 4, totalBytes: 10 * MB, rangeSupported: true };
        c.etaSec = 2.5;
        return c;
      }
    });
    assert.equal(result.source, "piped");
    assert.ok(downloadStartedAt !== null && downloadStartedAt - startedAt < 1000,
      `download started ${downloadStartedAt - startedAt}ms in (no probe-phase wait)`);
    assert.equal(result.abortedResolvers, 2);
    assert.equal(result.resolveBudgetMs, 6000);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadFastVideo: a throwing probe never blocks the download attempt", async () => {
  const dest = tmpDest();
  const logs = [];
  const candidate = {
    id: "c1", source: "cobalt", label: "Cobalt server", kind: "single", height: 480,
    title: "Song", probeUrl: "https://cdn.example/v", estBytes: 10 * MB,
    download: async (d) => {
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  };
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: (line) => logs.push(line),
      ffprobeImpl: async () => null,
      fastResolveCandidates: async () => ({ candidates: [candidate], failures: [] }),
      probeCandidate: async () => { throw new Error("probe exploded"); }
    });
    assert.equal(result.source, "cobalt", "download attempted despite the probe throwing");
    assert.ok(logs.some((l) => /probe source=cobalt .*FAIL/.test(l)), "probe failure logged");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadFastVideo: stalled first candidate switches to the next candidate", async () => {
  const dest = tmpDest();
  const logs = [];
  const attempts = [];
  const mkCandidate = (id, stall) => ({
    id, source: "piped", label: "Piped server", kind: "single", height: 480,
    title: "Song", probeUrl: `https://cdn.example/${id}`, estBytes: 10 * MB,
    download: async (d, ctx) => {
      attempts.push({ id, allowCollapse: ctx.allowCollapse, stallCheckMs: ctx.stallCheckMs });
      if (stall) {
        const err = new Error("Download stalled (<10% progress)");
        err.code = "ZK_STALL";
        throw err;
      }
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  });
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: (line) => logs.push(line),
      ffprobeImpl: async () => null,
      fastResolveCandidates: async () => ({
        candidates: [mkCandidate("slow", true), mkCandidate("fast", false)],
        failures: []
      }),
      probeCandidate: async (c) => {
        c.probe = { ok: true, mbps: c.id === "slow" ? 3 : 2, totalBytes: 10 * MB, rangeSupported: true };
        c.etaSec = 10 / c.probe.mbps;
        return c;
      }
    });
    assert.equal(result.source, "piped");
    assert.deepEqual(attempts.map((a) => a.id), ["slow", "fast"], "stall switched candidates");
    assert.equal(attempts[0].allowCollapse, true, "stall-switch armed while another candidate waits");
    assert.equal(attempts[0].stallCheckMs, 3000);
    assert.equal(attempts[1].allowCollapse, false, "last attempt runs without stall-abort");
    assert.ok(logs.some((l) => /attempt 1 .*download stalled.*\(switching candidate\)/.test(l)), "switch logged");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadRangeParallel: <10% progress at the stall mark aborts with ZK_STALL", async () => {
  const dest = tmpDest();
  const total = 10 * MB;
  const fetchImpl = (url, opts) => new Promise((_, reject) => {
    if (opts.signal) {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason || new Error("aborted")), { once: true });
    }
  });
  const startedAt = Date.now();
  try {
    await assert.rejects(
      zkMedia.downloadRangeParallel("https://cdn.example/slow", dest, 26 * MB, { fetchImpl }, {
        totalBytes: total,
        rangeSupported: true,
        stallCheckMs: 200,
        stallMinRatio: 0.10,
        monitorIntervalMs: 50,
        deadlineMs: 20000,
        chunkTimeoutMs: 20000
      }),
      (err) => err.code === "ZK_STALL"
    );
    assert.ok(Date.now() - startedAt < 3000, "stall abort beat the 20s deadline");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- race delay ----------

test("raceSources: delayed racer never starts when a fast racer wins", async () => {
  let delayedStarted = false;
  const { winner } = await zkMedia.raceSources([
    { id: "piped", label: "Piped server", run: async () => { await new Promise((r) => setTimeout(r, 10)); return { ok: true }; } },
    { id: "ytdlp", label: "YouTube (yt-dlp)", delayMs: 5000, run: async () => { delayedStarted = true; return { ok: true }; } }
  ]);
  assert.equal(winner.id, "piped");
  assert.equal(delayedStarted, false, "yt-dlp never paid its CPU cost");
});

test("raceSources: delayed racer joins and wins when fast racers fail", async () => {
  const { winner } = await zkMedia.raceSources([
    { id: "piped", label: "Piped server", run: async () => { throw new Error("HTTP 500"); } },
    { id: "ytdlp", label: "YouTube (yt-dlp)", delayMs: 100, run: async () => ({ ok: true }) }
  ]);
  assert.equal(winner.id, "ytdlp");
});

// ---------- sing budgets ----------

test("resolveSingAudio: hanging resolver aborted at 3s cap (scaled), cobalt wins, budget logged", async () => {
  const lines = [];
  const originalLog = console.log;
  console.log = (line) => lines.push(String(line));
  const record = {};
  const mp3Head = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);
  try {
    const resolved = await zkMedia.resolveSingAudio("abc12345678", {
      singPerResolverTimeoutMs: 200,
      singResolveDeadlineMs: 2000,
      fetchStreamImpl: async () => {
        const stream = Readable.from([mp3Head]);
        stream.filename = "zk-sing.mp3";
        stream.contentType = "audio/mpeg";
        return { stream };
      },
      singResolvers: [
        {
          id: "piped", label: "Piped server",
          run: (videoId, deps) => new Promise((_, reject) => {
            record.signal = deps.signal;
            deps.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          })
        },
        {
          id: "cobalt", label: "Cobalt server",
          run: async () => ({
            title: "Saiyaara",
            durationSeconds: 248,
            candidates: [{ url: "https://cdn.example/song.mp3", bitrateKbps: 128, format: "audio/mpeg" }],
            instance: "https://cobalt.example"
          })
        }
      ]
    });
    assert.equal(resolved.source, "cobalt", "fast path succeeded via cobalt inside the budget");
    assert.equal(record.signal?.aborted, true, "hanging piped resolver was aborted");
    assert.ok(lines.some((l) => /\[ZK Sing\] resolve budget round=1 resolveBudgetMs=2000 perResolverMs=200/.test(l)), "budget line logged");
    assert.ok(lines.some((l) => /resolve round=1 winner=cobalt .*resolveBudgetMs=2000 abortedResolvers=/.test(l)), "winner line carries budget fields");
    resolved.stream.destroy();
  } finally {
    console.log = originalLog;
  }
});
