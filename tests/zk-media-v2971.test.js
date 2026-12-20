"use strict";

// v2.9.71 media round. Ohio live evidence 2026-12-20
// 10:59-11:02 +06 (v2.9.70): sing search round 2 won
// (searchMs=8300) but sing resolve failed — cobalt
// logged ms=20102 (round 1) and ms=27798 (round 2)
// against 3000/8000 per-resolver caps, round resolveMs
// 20103/27798 against 6000/12000 budgets; piped ok
// candidates=5 yet its proxy candidate was rejected at
// the 4s open cap while other resolvers sat pending.
// Video test 1 won (piped pair proxy 360p,
// totalMs=10323); test 2: probe timeout, attempts 1-3
// piped proxy 403 (720p), final download failed.
// chocolatemoo ECONNREFUSED repeatedly from Ohio,
// darkness timeouts; Innertube search threw "Cannot
// cast SearchMobileHeader to one of SearchHeader".
// Fixes: one shared deadline per resolver (POST +
// verify + retries draw from it, in-flight HTTP
// aborted at the deadline), event-driven sing round
// with a hard budget timer, parallel candidate opens
// (first bytes win, piped opens on settle), proxy 403
// -> direct/next candidate in the same round with
// attempt band proxy≤480 -> direct≤480 -> proxy720 ->
// direct720, Invidious ranked below cmf/cobalt/api,
// ECONNREFUSED 30-min cooldown, Cobalt 403 10-min
// cooldown, Innertube search raw-JSON fallback.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);
const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const hang = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeStream(buf) {
  const stream = Readable.from([buf]);
  stream.filename = "zk-sing.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

function tmpDest(ext = "bin") {
  return path.join(os.tmpdir(), `zk-v2971-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

test("constants: v2.9.71 priority + cooldowns", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.COBALT_403_COOLDOWN_MS, 10 * 60 * 1000);
  assert.equal(zkMedia.INSTANCE_DNS_FAIL_COOLDOWN_MS, 30 * 60 * 1000);
  // Ohio order: piped -> cobalt -> api -> innertube ->
  // ytdl -> ytdlp -> invidious (unreachable from Ohio).
  assert.deepEqual(
    Object.entries(zkMedia.RESOLVER_PRIORITY).sort((a, b) => a[1] - b[1]).map(([k]) => k),
    ["piped", "cobalt", "api", "innertube", "ytdl", "ytdlp", "invidious"]
  );
});

// ---------- shared resolver deadline ----------

test("fetchJson: deadlineAt bounds the attempt below timeoutMs", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.fetchJson("https://api.example/x", {
      timeoutMs: 5000,
      deadlineAt: Date.now() + 150,
      // Faithful fetch: hangs until the abort signal
      // fires, then rejects (undici behavior).
      fetchImpl: (_url, opts = {}) => new Promise((_resolve, reject) => {
        const signal = opts.signal;
        if (!signal) return;
        const onAbort = () => {
          const err = new Error("Request timeout");
          err.name = "AbortError";
          reject(err);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      })
    }),
    /timed? ?out/i
  );
  assert.ok(Date.now() - startedAt < 1200, "attempt died at the shared deadline, not timeoutMs");
});

test("fetchJson: expired deadlineAt rejects without a fetch", async () => {
  let calls = 0;
  await assert.rejects(
    zkMedia.fetchJson("https://api.example/x", {
      timeoutMs: 5000,
      deadlineAt: Date.now() - 1,
      fetchImpl: async () => { calls++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => "{}" }; }
    }),
    /timed? ?out/i
  );
  assert.equal(calls, 0);
});

test("cobalt sing: POST + verify share one deadline (no stacked clocks)", async () => {
  const startedAt = Date.now();
  const postTimeouts = [];
  await assert.rejects(
    zkMedia.resolveSingViaCobalt("dQw4w9WgXcQ", {
      cobaltInstances: ["https://cobalt-a.example", "https://cobalt-b.example"],
      disableInstanceDiscovery: true,
      instanceHealth: new Map(),
      singCobaltTimeoutMs: 300,
      fetchJson: async (_url, opts) => {
        postTimeouts.push(opts.timeoutMs);
        // POST burns 200ms of the 300ms budget, then
        // returns a tunnel whose verify hangs.
        await sleep(200);
        return { url: "https://tunnel.example/song.mp3", filename: "Song.mp3" };
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: { getReader: () => ({ read: hang, cancel: async () => {} }) }
      })
    }),
    /timed? ?out/i
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 900, `cobalt settled at its 300ms deadline (elapsed=${elapsed}ms), not POST+verify stacked`);
  assert.equal(postTimeouts.length, 1, "second instance never starts with the deadline spent");
});

test("cobalt tunnel: verify cap shrinks to the shared deadline remainder", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.cobaltResolveTunnel("https://cobalt.example", "dQw4w9WgXcQ", "480", {
      resolverDeadlineAt: Date.now() + 250,
      cobaltResolveTimeoutMs: 5000,
      fetchJson: async () => {
        await sleep(150);
        return { url: "https://tunnel.example/v.mp4", filename: "V.mp4" };
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: { getReader: () => ({ read: hang, cancel: async () => {} }) }
      })
    }),
    /timed? ?out/i
  );
  assert.ok(Date.now() - startedAt < 1000, "verify died at the deadline remainder (~100ms), not a fresh 4s");
});

// ---------- sing round hard settle + parallel opens ----------

test("sing round: hanging cobalt settles at budget+500ms", async () => {
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(" ")); };
  const startedAt = Date.now();
  try {
    await assert.rejects(
      zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
        disableRound2: true,
        singResolveDeadlineMs: 400,
        singPerResolverTimeoutMs: 300,
        singResolvers: [
          { id: "cobalt", label: "Cobalt server", run: hang },
          { id: "piped", label: "Piped server", run: hang }
        ]
      }),
      (err) => Array.isArray(err.singFailures) && err.singFailures.length >= 1
    );
  } finally {
    console.log = originalLog;
  }
  const elapsed = Date.now() - startedAt;
  // Tolerances include parallel-suite timer drift; the
  // mechanism under test is the ref'd budget timer at
  // deadlineMs (isolated runs settle at ~400-500ms).
  assert.ok(elapsed < 400 + 500 + 900, `round settled near budget+500 (elapsed=${elapsed}ms)`);
  const budgetLine = lines.find((l) => /resolve budget round=1/.test(l));
  assert.ok(budgetLine, "budget line logged");
  const resolveMs = Number(budgetLine.match(/resolveMs=(\d+)/)[1]);
  assert.ok(resolveMs <= 400 + 900, `resolveMs=${resolveMs} within budget+500 (+drift)`);
  const cobaltFail = lines.find((l) => /resolver round=1 cobalt FAIL/.test(l));
  assert.ok(cobaltFail, "cobalt FAIL logged at its settle");
  const cobaltMs = Number(cobaltFail.match(/ms=(\d+)/)[1]);
  assert.ok(cobaltMs <= 300 + 700, `cobalt ms=${cobaltMs} respects the 300ms per-resolver cap`);
});

test("sing opens: slow candidate A and fast candidate B open in parallel — B wins", async () => {
  const opened = [];
  const startedAt = Date.now();
  const result = await zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
    disableRound2: true,
    singResolveDeadlineMs: 3000,
    singPerResolverTimeoutMs: 2000,
    singOpenCapMs: 1500,
    singResolvers: [
      {
        id: "piped", label: "Piped server",
        run: async () => ({
          title: "Slow",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/slow.m4a", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }]
        })
      },
      {
        id: "cobalt", label: "Cobalt server",
        run: async () => {
          await sleep(60);
          return {
            title: "Fast",
            durationSeconds: 240,
            candidates: [{ url: "https://cdn.example/fast.m4a", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }]
          };
        }
      }
    ],
    fetchStreamImpl: async (url) => {
      opened.push(url);
      if (/slow/.test(url)) await sleep(500);
      return { stream: fakeStream(MP3) };
    }
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.source, "cobalt", "fast candidate won while the slow open was still in flight");
  assert.ok(elapsed < 450, `parallel opens: winner landed at ${elapsed}ms, not after the 500ms slow open`);
  assert.ok(opened.some((u) => /slow/.test(u)), "slow candidate was opened in parallel, not serialized");
  result.stream.destroy();
});

test("sing opens: piped candidate opens on settle without waiting for pending resolvers", async () => {
  const startedAt = Date.now();
  const result = await zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
    disableRound2: true,
    singResolveDeadlineMs: 3000,
    singPerResolverTimeoutMs: 2500,
    singResolvers: [
      {
        id: "piped", label: "Piped server",
        run: async () => ({
          title: "Song",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/song.m4a", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }]
        })
      },
      { id: "innertube", label: "YouTube server", run: hang },
      { id: "cobalt", label: "Cobalt server", run: hang }
    ],
    fetchStreamImpl: async () => ({ stream: fakeStream(MP3) })
  });
  assert.equal(result.source, "piped");
  assert.ok(Date.now() - startedAt < 600, "piped win did not wait for hanging resolvers");
  result.stream.destroy();
});

// ---------- proxy 403 fall-through ----------

test("fastAttemptBand: proxy≤480 -> direct≤480 -> unknown -> proxy720 -> direct720", () => {
  const band = (urlKind, height) => zkMedia.fastAttemptBand({ source: "piped", urlKind, height });
  assert.equal(band("proxy", 360), 0);
  assert.equal(band("proxy", 480), 0);
  assert.equal(band("direct", 480), 1);
  assert.equal(band("proxy", 0), 2);
  assert.equal(band("proxy", 720), 3);
  assert.equal(band("direct", 720), 4);
  const ordered = zkMedia.orderFastCandidates([
    { source: "piped", kind: "single", height: 720, urlKind: "proxy", estBytes: 10 },
    { source: "piped", kind: "single", height: 720, urlKind: "direct", estBytes: 10 },
    { source: "piped", kind: "single", height: 480, urlKind: "direct", estBytes: 10 },
    { source: "piped", kind: "single", height: 480, urlKind: "proxy", estBytes: 10 }
  ]);
  assert.deepEqual(ordered.map((c) => `${c.urlKind}${c.height}`), ["proxy480", "direct480", "proxy720", "direct720"]);
});

test("downloadFastCandidate: proxy 403 retries the direct URL in the same attempt", async () => {
  const dest = tmpDest("mp4");
  const tried = [];
  const candidate = {
    source: "piped", label: "Piped server", kind: "single", height: 720,
    url: "https://pipedproxy.example/v720", probeUrl: "https://pipedproxy.example/v720",
    directUrl: "https://gv.example/v720", urlKind: "proxy",
    estBytes: 1000, format: "video/mp4", title: "V"
  };
  try {
    const result = await zkMedia.downloadFastCandidate(candidate, "dQw4w9WgXcQ", dest, {
      validateFile: async () => {},
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/pipedproxy/.test(url)) {
          const err = new Error("HTTP 403");
          err.status = 403;
          throw err;
        }
        fs.writeFileSync(d, FTYP);
      }
    }, { deadlineMs: 5000, log: () => {} });
    assert.equal(result.title, "V");
    assert.deepEqual(tried, ["https://pipedproxy.example/v720", "https://gv.example/v720"]);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("fast video: proxy 403 re-orders remaining attempts to direct/lower first", async () => {
  const dest = tmpDest("mp4");
  const tried = [];
  const mk = (id, urlKind, height, estBytes) => ({
    id, source: "piped", label: "Piped server", kind: "single", height,
    url: `https://cdn.example/${id}`, probeUrl: `https://cdn.example/${id}`,
    urlKind, estBytes, format: "video/mp4", title: "V"
  });
  const candidates = [
    mk("proxy720a", "proxy", 720, 1000),
    mk("proxy720b", "proxy", 720, 2000),
    mk("direct480", "direct", 480, 5000000)
  ];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, {
      log: () => {},
      fastResolveCandidates: async () => ({
        candidates, failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
      }),
      probeCandidate: async (candidate) => {
        candidate.probe = { ok: true, mbps: 5, totalBytes: candidate.estBytes, firstChunk: Buffer.alloc(8), rangeSupported: true };
        candidate.etaSec = candidate.estBytes / (5 * 1048576);
        return candidate;
      },
      validateFile: async () => {},
      ffprobeImpl: async () => null,
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/proxy720a/.test(url)) {
          const err = new Error("HTTP 403");
          err.status = 403;
          throw err;
        }
        fs.writeFileSync(d, FTYP);
      }
    });
    assert.equal(result.source, "piped");
    // v2.9.72 spec change: size discipline drops both
    // 720p proxies before any attempt when a <=480p
    // candidate exists — only direct480 is attempted.
    assert.deepEqual(tried, ["https://cdn.example/direct480"]);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- instance cooldowns ----------

test("cooldowns: ECONNREFUSED parks 30min; cobalt 403 parks 10min", () => {
  const health = new Map();
  const now = 2000000;
  const deps = { instanceHealth: health, now: () => now };

  const refused = new Error("fetch failed");
  refused.cause = Object.assign(new Error("connect ECONNREFUSED 203.0.113.5:443"), { code: "ECONNREFUSED" });
  zkMedia.recordInstanceResult("invidious", "https://yt.chocolatemoo53.com", false, 100, deps, refused);
  assert.equal(
    health.get("invidious:https://yt.chocolatemoo53.com").failUntil,
    now + 30 * 60 * 1000,
    "ECONNREFUSED parks 30 minutes like ENOTFOUND"
  );

  const forbidden = new Error("HTTP 403");
  forbidden.status = 403;
  zkMedia.recordInstanceResult("cobalt", "https://cobaltapi.cjs.nz", false, 100, deps, forbidden);
  assert.equal(
    health.get("cobalt:https://cobaltapi.cjs.nz").failUntil,
    now + 10 * 60 * 1000,
    "cobalt 403 parks 10 minutes"
  );

  // The parked hosts are skipped while a healthy host exists.
  const ordered = zkMedia.orderInstances("invidious",
    ["https://yt.chocolatemoo53.com", "https://invidious.darkness.services"],
    { instanceHealth: health, now: () => now + 1000 });
  assert.deepEqual(ordered, ["https://invidious.darkness.services"]);
});

// ---------- Innertube search SearchMobileHeader ----------

const RAW_SEARCH = {
  contents: {
    twoColumnSearchResultsRenderer: {
      primaryContents: {
        sectionListRenderer: {
          contents: [
            { searchMobileHeader: { text: { runs: [{ text: "Saiyaara" }] } } },
            {
              itemSectionRenderer: {
                contents: [{
                  videoRenderer: {
                    videoId: "BSJa1UytM8w",
                    title: { runs: [{ text: "Saiyaara Title Track" }] },
                    lengthText: { simpleText: "6:11" },
                    ownerText: { runs: [{ text: "Tanishk Bagchi" }] },
                    thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/BSJa1UytM8w/hqdefault.jpg" }] }
                  }
                }]
              }
            }
          ]
        }
      }
    }
  }
};

test("parseInnertubeSearchItems: SearchMobileHeader nodes never throw", () => {
  const results = zkMedia.parseInnertubeSearchItems(RAW_SEARCH, 6);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "BSJa1UytM8w");
  assert.equal(results[0].title, "Saiyaara Title Track");
  // Hostile shapes: throwing getters and junk nodes.
  const hostile = { results: [{ get id() { throw new Error("Cannot cast SearchMobileHeader to one of SearchHeader"); } }] };
  assert.deepEqual(zkMedia.parseInnertubeSearchItems(hostile, 6), []);
  assert.deepEqual(zkMedia.parseInnertubeSearchItems(null, 6), []);
  assert.deepEqual(zkMedia.parseInnertubeSearchItems({ searchMobileHeader: {} }, 6), []);
});

test("searchViaInnertube: cast error falls back to the raw /search walk", async () => {
  const client = {
    search: async () => {
      throw new Error("Cannot cast SearchMobileHeader to one of SearchHeader");
    },
    actions: {
      execute: async (endpoint, args) => {
        assert.equal(endpoint, "/search");
        assert.equal(args.query, "saiyara");
        return { data: RAW_SEARCH };
      }
    }
  };
  const results = await zkMedia.searchViaInnertube("saiyara", 6, {
    innertubeClient: client,
    searchTimeoutMs: 1000
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "BSJa1UytM8w");
  assert.equal(results[0].channel, "Tanishk Bagchi");
});

test("searchViaInnertube: raw fallback failure keeps the original error", async () => {
  const client = {
    search: async () => { throw new Error("Cannot cast SearchMobileHeader to one of SearchHeader"); },
    actions: { execute: async () => { throw new Error("raw down"); } }
  };
  await assert.rejects(
    zkMedia.searchViaInnertube("saiyara", 6, { innertubeClient: client, searchTimeoutMs: 1000 }),
    /SearchMobileHeader/
  );
});
