"use strict";

// v2.9.67 sing/video round 4. VM API evidence 2026-12-19
// (video Vaox-s0SR1Y, curl -4): Piped cmf proxy is the
// clear winner (128k audio full 3.27MB in 2.42s; 360p
// video 1MB/2.04s 206); Invidious darkness direct
// googlevideo works (1MB/3.69s) but its local=true proxy
// redirect is broken (host stripped -> code 000, itag22
// -> 400); Cobalt liubquanti tunnel returns
// Content-Length 0; DavidCyril broken. Fixes: IPv4
// everywhere in media paths (undici dispatcher family 4,
// axios agents with family-4 lookup, yt-dlp
// --force-ipv4), shortReason appends the network error
// code, evidence order (piped proxy -> invidious direct
// -> cobalt last, darkness local proxy disabled),
// background instance refresh under a hard 2s race,
// search per-source hard cap 2.5s, 256KB chunks for the
// first 2MB, proxy-stall fresh-connection retry, cobalt
// empty-tunnel fast reject.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const dns = require("dns");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");

const hang = () => new Promise(() => {});
const MB = 1024 * 1024;

function mp3Stream() {
  const stream = Readable.from([Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)])]);
  stream.filename = "zk-sing.mp3";
  stream.contentType = "audio/mpeg";
  return { stream };
}

function tmpDest(ext = "bin") {
  return path.join(os.tmpdir(), `zk-v2967-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

test("constants: search cap 3s/4s rounds, 256KB first chunks to 2MB, cobalt last", () => {
  // v2.9.70: round-aware search caps (3000 round 1,
  // 4000 round 2) replace the single 2.5s cap.
  assert.equal(zkMedia.SEARCH_SOURCE_CAP_MS, 5000); // v2.9.72 spec change: 5000+2000+5000=12000 total
  assert.equal(zkMedia.SEARCH_ROUND2_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND2_DELAY_MS, 2000);
  assert.equal(zkMedia.FIRST_CHUNK_BYTES, 256 * 1024);
  assert.equal(zkMedia.FIRST_CHUNK_REGION_BYTES, 2 * MB);
  assert.equal(zkMedia.RESOLVER_PRIORITY.piped, 0);
  // v2.9.71 (Ohio live): Invidious unreachable from Ohio
  // (ECONNREFUSED/timeouts) while cmf/cobalt/api answer —
  // invidious ranks below cmf/cobalt/api now.
  assert.ok(zkMedia.RESOLVER_PRIORITY.cobalt < zkMedia.RESOLVER_PRIORITY.invidious, "cobalt above invidious");
  assert.ok(zkMedia.RESOLVER_PRIORITY.api < zkMedia.RESOLVER_PRIORITY.invidious, "api above invidious");
  assert.equal(zkMedia.RESOLVER_PRIORITY.invidious, 6, "invidious last from Ohio evidence");
  assert.equal(zkMedia.SING_RESOLVERS[zkMedia.SING_RESOLVERS.length - 1].id, "cobalt");
  assert.equal(zkMedia.SING_RESOLVERS_ROUND2[zkMedia.SING_RESOLVERS_ROUND2.length - 1].id, "cobalt");
});

// ---------- IPv4 wiring ----------

test("ipv4Lookup forces family 4 and falls back for IPv6-only hosts", async () => {
  const realLookup = dns.lookup;
  const seen = [];
  dns.lookup = (hostname, options, callback) => {
    if (typeof options === "function") { callback = options; options = {}; }
    seen.push(options.family);
    if (options.family === 4) return callback(Object.assign(new Error("no A record"), { code: "ENOTFOUND" }));
    return callback(null, "2001:db8::1", 6);
  };
  try {
    const result = await new Promise((resolve, reject) => {
      zkWeb.ipv4Lookup("example.com", {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
    });
    assert.deepEqual(seen, [4, undefined], "family-4 first, default fallback second");
    assert.equal(result.family, 6);
  } finally {
    dns.lookup = realLookup;
  }
});

test("mediaFetch adds the IPv4 dispatcher to the real fetch only", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    seen.push(opts);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => "{}" };
  };
  try {
    await zkMedia.mediaFetch("https://pipedapi.cmf.sh/streams/x", { headers: {} });
    assert.ok(seen[0].dispatcher, "dispatcher present on global fetch");
    assert.equal(typeof seen[0].dispatcher.dispatch, "function", "undici Agent dispatcher");
    assert.equal(seen[0].dispatcher, zkWeb.getIpv4Dispatcher(), "shared IPv4 dispatcher");

    // Injected fetchImpl owns its transport: no dispatcher.
    const implSeen = [];
    await zkMedia.mediaFetch("https://x.example", {}, { fetchImpl: async (u, o) => { implSeen.push(o); return {}; } });
    assert.equal(implSeen[0].dispatcher, undefined);

    // Explicit dispatcher (fresh-connection retry) passes through.
    const fresh = zkWeb.freshIpv4Dispatcher();
    const implSeen2 = [];
    await zkMedia.mediaFetch("https://x.example", { dispatcher: fresh }, { fetchImpl: async (u, o) => { implSeen2.push(o); return {}; } });
    assert.equal(implSeen2[0].dispatcher, fresh);
    assert.notEqual(fresh, zkWeb.getIpv4Dispatcher(), "fresh dispatcher is a new connection pool");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("zkWeb fetchWithTimeout carries the IPv4 dispatcher; axios agents are IPv4", async () => {
  const seen = [];
  await zkWeb.fetchWithTimeout("https://x.example", {}, 1000, async (url, opts) => {
    seen.push(opts);
    return { ok: true, status: 200 };
  });
  assert.equal(seen[0].dispatcher, undefined, "injected fetchImpl: no dispatcher forced");

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { seen.push(opts); return { ok: true, status: 200 }; };
  try {
    await zkWeb.fetchWithTimeout("https://x.example", {}, 1000);
    assert.equal(seen[1].dispatcher, zkWeb.getIpv4Dispatcher());
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(zkWeb.ipv4HttpsAgent.options.family, 4);
  assert.equal(typeof zkWeb.ipv4HttpsAgent.options.lookup, "function");
  assert.equal(zkWeb.ipv4HttpAgent.options.family, 4);
});

test("yt-dlp args force IPv4 (download + dump)", () => {
  const dl = zkMedia.buildYtDlpArgs({ videoId: "abc12345678", type: "video", outTemplate: "/tmp/x.%(ext)s" });
  assert.ok(dl.includes("--force-ipv4"));
  const dump = zkMedia.buildYtDlpDumpArgs({ videoId: "abc12345678" });
  assert.ok(dump.includes("--force-ipv4"));
});

// ---------- error codes ----------

test("shortReason appends the network error code, hides internal ZK codes", () => {
  const dnsErr = new Error("fetch failed");
  dnsErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND pipedapi.cmf.sh"), { code: "ENOTFOUND" });
  assert.equal(zkMedia.shortReason(dnsErr), "network problem (ENOTFOUND)");

  const resetErr = new Error("fetch failed");
  resetErr.cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  assert.equal(zkMedia.shortReason(resetErr), "network problem (ECONNRESET)");

  const timeoutErr = new Error("Connect Timeout Error");
  timeoutErr.cause = Object.assign(new Error("connect ETIMEDOUT"), { code: "UND_ERR_CONNECT_TIMEOUT" });
  assert.equal(zkMedia.shortReason(timeoutErr), "network timeout (UND_ERR_CONNECT_TIMEOUT)");

  // Internal timeout codes stay hidden (plain reason kept).
  const internal = new Error("piped resolve timeout");
  internal.code = "ZK_TIMEOUT";
  assert.equal(zkMedia.shortReason(internal), "network timeout");

  // No code anywhere: reason unchanged.
  assert.equal(zkMedia.shortReason(new Error("fetch failed")), "network problem");
  assert.equal(zkMedia.networkErrorCode(new Error("fetch failed")), null);
});

// ---------- evidence order ----------

test("orderFastCandidates: piped proxy -> invidious direct -> cobalt proxy last", () => {
  const ordered = zkMedia.orderFastCandidates([
    { source: "cobalt", kind: "single", height: 360, urlKind: "proxy", estBytes: 10 },
    { source: "invidious", kind: "single", height: 360, urlKind: "proxy", estBytes: 10 },
    { source: "invidious", kind: "single", height: 360, urlKind: "direct", estBytes: 10 },
    { source: "piped", kind: "single", height: 360, urlKind: "direct", estBytes: 10 },
    { source: "piped", kind: "single", height: 360, urlKind: "proxy", estBytes: 10 },
    { source: "innertube", kind: "single", height: 360, urlKind: "direct", estBytes: 10 }
  ]);
  // v2.9.71: Ohio priority (piped -> cobalt -> api ->
  // innertube -> … -> invidious last) + attempt band
  // (proxy ≤480 before direct ≤480).
  assert.deepEqual(
    ordered.map((c) => `${c.source}:${c.urlKind}`),
    ["piped:proxy", "piped:direct", "cobalt:proxy", "innertube:direct", "invidious:proxy", "invidious:direct"]
  );
});

test("rankSingCandidates: proxy beats direct for every source (v2.9.72); piped proxy first", () => {
  const inv = zkMedia.rankSingCandidates([
    { url: "https://inv.example/latest_version?id=x&itag=140&local=true", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" },
    { url: "https://rr.googlevideo.com/videoplayback?itag=140", bitrate: 96000, format: "audio/mp4" }
  ], 240, "invidious");
  assert.equal(inv[0].urlKind, "proxy", "v2.9.72 spec change: invidious direct googlevideo last (Ohio timeout/403)");

  const pip = zkMedia.rankSingCandidates([
    { url: "https://rr.googlevideo.com/videoplayback?x=1", bitrate: 128000, format: "audio/mp4" },
    { url: "https://pipedproxy.cmf.sh/videoplayback?x=1", bitrate: 96000, format: "audio/mp4" }
  ], 240, "piped");
  assert.equal(pip[0].urlKind, "proxy", "piped proxy first (evidence winner)");
});

test("sing opens prefer evidence rank: cobalt parallel-open wins while piped open hangs (v2.9.71)", async () => {
  const opened = [];
  const resolvers = [
    {
      id: "piped", label: "Piped server",
      run: async () => ({
        candidates: [{ url: "https://pipedproxy.example/hang", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }],
        durationSeconds: 240
      })
    },
    {
      id: "cobalt", label: "Cobalt server",
      run: async () => {
        await new Promise((r) => setTimeout(r, 50));
        return {
          candidates: [{ url: "https://cobalt.example/tunnel/ok", bitrateKbps: 128, format: "audio/mpeg", urlKind: "proxy" }],
          durationSeconds: 240
        };
      }
    },
    {
      id: "invidious", label: "Invidious server",
      run: async () => {
        await new Promise((r) => setTimeout(r, 80));
        return {
          candidates: [{ url: "https://rr.googlevideo.com/videoplayback?itag=140", bitrate: 128000, format: "audio/mp4" }],
          durationSeconds: 240
        };
      }
    }
  ];
  const result = await zkMedia.resolveSingAudio("x", {
    singResolvers: resolvers,
    fetchStreamImpl: async (url) => {
      opened.push(url);
      if (/hang/.test(url)) return hang();
      return mp3Stream();
    },
    singResolveDeadlineMs: 3000,
    singPerResolverTimeoutMs: 2000,
    singOpenCapMs: 250,
    disableRound2: true,
    disableInstanceDiscovery: true
  });
  // v2.9.71: opens run in parallel and cobalt ranks
  // above invidious (Ohio evidence) — cobalt's open
  // starts the moment it settles and wins while the
  // piped open still hangs; invidious never needs to
  // open.
  assert.equal(result.source, "cobalt", "cobalt parallel-open wins while piped hangs");
  assert.ok(opened.some((u) => /cobalt/.test(u)), `cobalt opened: ${opened}`);
  result.stream.destroy();
});

// ---------- darkness local proxy disabled ----------

test("darkness: no local=true proxy candidates; direct candidates carry the resolve", () => {
  assert.equal(zkMedia.invidiousLocalProxyEnabled("https://invidious.darkness.services"), false);
  assert.equal(zkMedia.invidiousLocalProxyEnabled("https://yt.chocolatemoo53.com"), true);
  const data = {
    title: "Song",
    lengthSeconds: 200,
    formatStreams: [
      { url: "https://rr.googlevideo.com/videoplayback?itag=18", itag: 18, qualityLabel: "360p", type: "video/mp4", bitrate: 500000 }
    ],
    adaptiveFormats: [
      { url: "https://rr.googlevideo.com/videoplayback?itag=136", itag: 136, type: 'video/mp4; codecs="avc1.4d401f"', qualityLabel: "720p", bitrate: 2000000 },
      { url: "https://rr.googlevideo.com/videoplayback?itag=140", itag: 140, type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 }
    ]
  };
  const candidates = zkMedia.buildInvidiousFastCandidates(data, "https://invidious.darkness.services", "Vaox-s0SR1Y");
  assert.ok(candidates.length >= 2, "direct single + direct pair present");
  assert.ok(!candidates.some((c) => c.urlKind === "proxy"), "no proxy candidates from darkness");
  assert.ok(!candidates.some((c) => /local=true/.test(c.url || c.videoUrl || c.audioUrl || "")), "no local=true URLs");
  assert.ok(candidates.some((c) => c.kind === "single" && /itag=18/.test(c.url)), "direct itag-18 single kept");
  assert.ok(candidates.some((c) => c.kind === "pair"), "direct pair kept");
});

test("darkness zero-candidate guarantee falls back to direct latest_version (no local=true)", () => {
  const data = {
    title: "Song",
    lengthSeconds: 200,
    formatStreams: [],
    adaptiveFormats: [
      { url: "https://rr.googlevideo.com/videoplayback?itag=140", itag: 140, type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 }
    ]
  };
  const candidates = zkMedia.buildInvidiousFastCandidates(data, "https://invidious.darkness.services", "Vaox-s0SR1Y");
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].url, /latest_version\?id=Vaox-s0SR1Y&itag=18$/);
  assert.equal(candidates[0].urlKind, "direct");
});

test("sing via darkness: direct candidates only, no proxy candidates", async () => {
  const result = await zkMedia.resolveSingViaInvidious("x", {
    invidiousInstances: ["https://invidious.darkness.services"],
    disableInstanceDiscovery: true,
    fetchJson: async () => ({
      title: "Song", lengthSeconds: 200,
      adaptiveFormats: [
        { url: "https://rr.googlevideo.com/videoplayback?itag=140", itag: 140, type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 }
      ],
      formatStreams: []
    })
  });
  assert.ok(result.candidates.length >= 1);
  assert.ok(!result.candidates.some((c) => c.urlKind === "proxy" || /local=true/.test(c.url)));
});

// ---------- cobalt empty tunnel ----------

test("empty tunnel fast reject: fetchStream and downloadToFile refuse Content-Length 0 at headers", async () => {
  await assert.rejects(
    zkWeb.fetchStream("https://cobalt.example/tunnel/x", {
      fetchImpl: async () => ({
        ok: true, status: 200,
        headers: { get: (n) => (n === "content-length" ? "0" : null) },
        body: null
      })
    }),
    /empty/i
  );

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    headers: { get: (n) => (n === "content-length" ? "0" : null) },
    body: Readable.from([])
  });
  try {
    const dest = tmpDest("mp3");
    const startedAt = Date.now();
    await assert.rejects(zkMedia.downloadToFile("https://cobalt.example/tunnel/x", dest, MB, {}), /empty/i);
    assert.ok(Date.now() - startedAt < 1000, "rejected at headers, no streaming wait");
    assert.equal(fs.existsSync(dest), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("sing cobalt empty tunnel: rejected once, no pointless reopen", async () => {
  let opens = 0;
  const resolvers = [{
    id: "cobalt", label: "Cobalt server",
    run: async () => ({
      candidates: [{ url: "https://cobalt.example/tunnel/empty", bitrateKbps: 128, format: "audio/mpeg", urlKind: "proxy" }],
      durationSeconds: 240
    })
  }];
  await assert.rejects(
    zkMedia.resolveSingAudio("x", {
      singResolvers: resolvers,
      fetchStreamImpl: async () => {
        opens++;
        const err = new Error("Sing audio returned an empty file");
        err.code = "ZK_EMPTY";
        throw err;
      },
      disableRound2: true,
      disableInstanceDiscovery: true
    }),
    /failed/i
  );
  assert.equal(opens, 1, "empty tunnel opened exactly once");
});

test("sing proxy stall: one fresh-connection retry wins", async () => {
  const seen = [];
  const resolvers = [{
    id: "piped", label: "Piped server",
    run: async () => ({
      candidates: [{ url: "https://pipedproxy.cmf.sh/videoplayback?itag=140", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }],
      durationSeconds: 240
    })
  }];
  const result = await zkMedia.resolveSingAudio("x", {
    singResolvers: resolvers,
    fetchStreamImpl: async (url, opts) => {
      seen.push(opts);
      if (seen.length === 1) throw new Error("fetch failed");
      return mp3Stream();
    },
    disableRound2: true,
    disableInstanceDiscovery: true
  });
  assert.equal(result.source, "piped");
  assert.equal(seen.length, 2, "one retry");
  assert.equal(seen[0].dispatcher, undefined, "first open: pooled dispatcher");
  assert.ok(seen[1].dispatcher, "retry: fresh dispatcher");
  assert.equal(typeof seen[1].dispatcher.dispatch, "function");
  result.stream.destroy();
});

// ---------- background refresh + hard cap ----------

test("instance refresh: hanging list fetch settles at the hard cap", async () => {
  zkMedia.clearInstanceListCache();
  const startedAt = Date.now();
  await zkMedia.refreshInstanceLists({
    instanceListFetch: () => hang(),
    instanceListTimeoutMs: 200
  });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 900, `refresh settled in ${elapsed}ms (cap 200)`);
  zkMedia.clearInstanceListCache();
});

test("sing round 2 starts on cached lists: hanging refresh never blocks it", async () => {
  zkMedia.clearInstanceListCache();
  const resolvers = [{
    id: "piped", label: "Piped server",
    run: async (videoId, deps) => {
      if (deps.singRound !== 2) throw new Error("round 1 down");
      return {
        candidates: [{ url: "https://pipedproxy.cmf.sh/videoplayback?itag=140", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }],
        durationSeconds: 240
      };
    }
  }];
  const startedAt = Date.now();
  const result = await zkMedia.resolveSingAudio("x", {
    singResolvers: resolvers,
    fetchStreamImpl: async () => mp3Stream(),
    instanceListFetch: () => hang(),
    instanceListTimeoutMs: 5000,
    singResolveDeadlineMs: 1000,
    round2SingResolveDeadlineMs: 1000
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.source, "piped");
  assert.equal(result.round, 2);
  assert.ok(elapsed < 1500, `round 2 won in ${elapsed}ms without waiting for the hanging refresh`);
  result.stream.destroy();
  zkMedia.clearInstanceListCache();
});

// ---------- search hard cap ----------

test("search: hanging sources settle at the per-source hard cap", async () => {
  const startedAt = Date.now();
  let pipedCalls = 0;
  await assert.rejects(
    zkMedia.searchYouTube("gaan", 6, {
      searchCapMs: 300,
      // v2.9.70: all-timeout round 1 now retries as
      // round 2 after a pause — keep the pause tiny so
      // the cap arithmetic stays readable.
      searchRound2DelayMs: 50,
      // v2.9.73 spec change: round 3 ride-out after an
      // 8s pause — keep that pause tiny here too.
      searchRound3DelayMs: 50,
      pipedSearch: () => { pipedCalls++; return hang(); },
      invidiousSearch: () => hang(),
      scrapeSearch: () => hang()
    }),
    /All search sources failed/
  );
  const elapsed = Date.now() - startedAt;
  assert.equal(pipedCalls, 3, "rounds 2+3 re-asked after all-timeout rounds");
  assert.ok(elapsed < 1600, `search settled in ${elapsed}ms (cap 300 x3 rounds + 50+50 pauses)`);
});

test("search: fast source wins while hanging sources are capped in background", async () => {
  const startedAt = Date.now();
  const results = await zkMedia.searchYouTube("gaan", 6, {
    searchCapMs: 300,
    pipedSearch: () => hang(),
    invidiousSearch: async () => {
      await new Promise((r) => setTimeout(r, 50));
      return [{ id: "abc12345678", title: "Gaan", time: "3:00", channel: "C", thumbnail: "" }];
    },
    scrapeSearch: () => hang()
  });
  assert.equal(results.length, 1);
  assert.ok(Date.now() - startedAt < 1000, "winner returned without waiting for hangs");
});

// ---------- chunking + fresh-connection chunk retry ----------

function rangeResponse(slice, status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => headers[String(n).toLowerCase()] ?? null },
    arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.length),
    body: null
  };
}

test("downloadRangeParallel: 256KB chunks for the first 2MB, then 1MB chunks", async () => {
  const payload = Buffer.alloc(3 * MB);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  const ranges = [];
  const dest = tmpDest("mp4");
  try {
    await zkMedia.downloadRangeParallel("https://pipedproxy.cmf.sh/videoplayback", dest, 26 * MB, {
      fetchImpl: async (url, opts) => {
        ranges.push(opts.headers.Range);
        const [, start, end] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
        const slice = payload.subarray(Number(start), Number(end) + 1);
        return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
      }
    }, { concurrency: 1, deadlineMs: 20000 });
    assert.ok(fs.readFileSync(dest).equals(payload), "file assembled byte-exact");
    const sizes = ranges.map((r) => {
      const [, s, e] = r.match(/bytes=(\d+)-(\d+)/);
      return { start: Number(s), size: Number(e) - Number(s) + 1 };
    });
    const early = sizes.filter((c) => c.start < 2 * MB);
    assert.ok(early.length >= 8, `first 2MB split small: ${JSON.stringify(sizes.slice(0, 4))}`);
    assert.ok(early.every((c) => c.size <= 256 * 1024), "early chunks <= 256KB");
    const late = sizes.filter((c) => c.start >= 2 * MB);
    assert.ok(late.some((c) => c.size === MB), "1MB chunks after 2MB");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadRangeParallel: stalled chunk retries once on a fresh connection", async () => {
  const payload = Buffer.alloc(600 * 1024, 7);
  const seen = [];
  let chunkAttempts = 0;
  const dest = tmpDest("mp4");
  try {
    await zkMedia.downloadRangeParallel("https://pipedproxy.cmf.sh/videoplayback", dest, 26 * MB, {
      fetchImpl: async (url, opts) => {
        seen.push(opts);
        const [, start, end] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
        const slice = payload.subarray(Number(start), Number(end) + 1);
        // Probe (first call) succeeds; the first real chunk
        // attempt stalls (never resolves until aborted).
        if (seen.length === 2) {
          chunkAttempts++;
          return new Promise((_, reject) => {
            opts.signal.addEventListener("abort", () => reject(new Error("Download timeout")), { once: true });
          });
        }
        return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
      }
    }, { concurrency: 1, deadlineMs: 20000, chunkTimeoutMs: 300, stallCheckMs: 0, collapseMinMbps: 0 });
    assert.ok(fs.readFileSync(dest).equals(payload));
    assert.equal(seen[1].dispatcher, undefined, "first chunk attempt: pooled");
    assert.ok(seen[2].dispatcher, "retry: fresh dispatcher");
    assert.equal(typeof seen[2].dispatcher.dispatch, "function");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});
