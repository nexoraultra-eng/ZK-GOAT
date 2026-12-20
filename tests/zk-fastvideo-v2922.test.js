"use strict";

// v2.9.22 fast video: probe-first, single-winner downloads.
// Covers probe measurement, candidate ranking (720p gate,
// 12MB preference, ETA>60 -> 360p muxed), parallel Range
// downloads with collapse switching, yt-dlp 480p/-N16/pinned
// formats, Innertube decipher shortlist, and the
// downloadWithSources fast-path wiring. All network faked.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-fast-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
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

function probedCandidate(overrides = {}) {
  const mbps = overrides.mbps ?? 2;
  const estBytes = overrides.estBytes ?? 10 * MB;
  return {
    id: overrides.id || `${overrides.source || "piped"}:${overrides.height || 480}:${Math.random()}`,
    source: "piped",
    label: "Piped server",
    kind: "single",
    height: 480,
    title: "Song",
    estBytes,
    probe: { ok: true, mbps, totalBytes: estBytes, rangeSupported: true },
    etaSec: estBytes / (mbps * MB),
    ...overrides
  };
}

// ---------- ranking ----------

test("rankFastCandidates: 720p is gated out below 3MB/s, allowed at/above it", () => {
  const slow720 = probedCandidate({ id: "a", height: 720, mbps: 2.9, estBytes: 27 * MB });
  const fast480 = probedCandidate({ id: "b", height: 480, mbps: 2.9, estBytes: 17 * MB });
  const ranked = zkMedia.rankFastCandidates([slow720, fast480]);
  assert.deepEqual(ranked.map((c) => c.id), ["b"], "720p below 3MB/s never wins");

  const fast720 = probedCandidate({ id: "c", height: 720, mbps: 6, estBytes: 27 * MB });
  const slow480 = probedCandidate({ id: "d", height: 480, mbps: 1, estBytes: 17 * MB });
  const ranked2 = zkMedia.rankFastCandidates([slow480, fast720]);
  // v2.9.72 spec change: never 720p when a <=480p
  // candidate exists (send time dominates).
  assert.equal(ranked2[0].id, "d", "480p wins over 720p at any probe speed");
});

test("rankFastCandidates: ≤12MB pool wins when it lands within 30s (speed over resolution)", () => {
  const big480 = probedCandidate({ id: "big", height: 480, mbps: 4, estBytes: 17 * MB }); // eta 4.25s
  const small360 = probedCandidate({ id: "small", height: 360, mbps: 1, estBytes: 11 * MB }); // eta 11s
  const ranked = zkMedia.rankFastCandidates([big480, small360]);
  assert.deepEqual(ranked.map((c) => c.id), ["small"], "12MB target restricts the pool");
});

test("rankFastCandidates: best ETA over 60s drops to 360p muxed singles", () => {
  const pair480 = probedCandidate({ id: "pair", kind: "pair", height: 480, mbps: 0.2, estBytes: 17 * MB }); // eta 85s
  const mux360 = probedCandidate({ id: "mux", kind: "single", height: 360, mbps: 0.2, estBytes: 11 * MB }); // eta 55s... still >60? 11/0.2=55
  const ranked = zkMedia.rankFastCandidates([pair480, mux360]);
  assert.equal(ranked[0].id, "mux");

  const slowPair = probedCandidate({ id: "pair2", kind: "pair", height: 480, mbps: 0.15, estBytes: 17 * MB }); // eta 113s
  const slowMux = probedCandidate({ id: "mux2", kind: "single", height: 360, mbps: 0.15, estBytes: 11 * MB }); // eta 73s
  const ranked2 = zkMedia.rankFastCandidates([slowPair, slowMux]);
  assert.deepEqual(ranked2.map((c) => c.id), ["mux2"], "pool restricted to 360p muxed when best ETA > 60s");
});

test("rankFastCandidates: failed probes are excluded; empty pool returns []", () => {
  const dead = probedCandidate({ id: "dead" });
  dead.probe = { ok: false, mbps: 0, error: new Error("HTTP 403") };
  assert.deepEqual(zkMedia.rankFastCandidates([dead]), []);
  assert.deepEqual(zkMedia.rankFastCandidates([]), []);
});

// ---------- probing ----------

test("probeRangeUrl: 206 measures throughput, returns total + reusable first chunk", async () => {
  const payload = Buffer.alloc(3000, 9);
  const fetchImpl = async (url, opts) => {
    assert.match(opts.headers.Range, /bytes=0-/);
    return rangeResponse(payload, 206, { "content-range": `bytes 0-2999/${payload.length}` });
  };
  const probe = await zkMedia.probeRangeUrl("https://cdn.example/v.mp4", { fetchImpl }, { probeBytes: 3000 });
  assert.equal(probe.ok, true);
  assert.equal(probe.totalBytes, 3000);
  assert.equal(probe.firstChunk.length, 3000);
  assert.equal(probe.rangeSupported, true);
  assert.ok(probe.mbps > 0);
});

test("probeRangeUrl: 403 fails soft; 200 reports rangeSupported=false", async () => {
  const p403 = await zkMedia.probeRangeUrl("https://cdn.example/v.mp4", {
    fetchImpl: async () => rangeResponse(Buffer.alloc(0), 403)
  });
  assert.equal(p403.ok, false);
  assert.equal(p403.status, 403);

  const payload = Buffer.alloc(5000, 3);
  const p200 = await zkMedia.probeRangeUrl("https://cdn.example/v.mp4", {
    fetchImpl: async () => rangeResponse(payload, 200, { "content-length": "5000" })
  }, { probeBytes: 2000 });
  assert.equal(p200.ok, true);
  assert.equal(p200.rangeSupported, false);
  assert.equal(p200.totalBytes, 5000);
  assert.equal(p200.firstChunk, null);
});

test("probeCandidate: pair size sums video+audio probe totals; dead audio kills the pair", async () => {
  const candidate = {
    id: "p1", source: "piped", kind: "pair", height: 480,
    probeUrl: "https://cdn.example/v", audioProbeUrl: "https://cdn.example/a",
    videoEstBytes: 0, audioEstBytes: 0, estBytes: 0
  };
  const ok = await zkMedia.probeCandidate({ ...candidate }, {
    probeRangeUrl: async (url) => url.endsWith("/v")
      ? { ok: true, mbps: 2, totalBytes: 15 * MB, firstChunk: Buffer.alloc(10), rangeSupported: true }
      : { ok: true, mbps: 2, totalBytes: 3 * MB, firstChunk: Buffer.alloc(10), rangeSupported: true }
  });
  assert.equal(ok.probe.ok, true);
  assert.equal(ok.estBytes, 18 * MB);
  assert.equal(ok.etaSec, 9);

  const dead = await zkMedia.probeCandidate({ ...candidate }, {
    probeRangeUrl: async (url) => url.endsWith("/v")
      ? { ok: true, mbps: 2, totalBytes: 15 * MB, firstChunk: Buffer.alloc(10), rangeSupported: true }
      : { ok: false, mbps: 0, totalBytes: 0, error: new Error("HTTP 403") }
  });
  assert.equal(dead.probe.ok, false);
});

// ---------- parallel Range download ----------

function rangeServer(payload, { delayMs = 0, tracker = null } = {}) {
  return async (url, opts) => {
    if (tracker) {
      tracker.active++;
      tracker.max = Math.max(tracker.max, tracker.active);
      tracker.ranges.push(opts.headers.Range);
    }
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const [, start, end] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
      const slice = payload.subarray(Number(start), Number(end) + 1);
      return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
    } finally {
      if (tracker) tracker.active--;
    }
  };
}

test("downloadRangeParallel: assembles chunks concurrently and reuses the probe chunk", async () => {
  const payload = Buffer.alloc(10000);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  const tracker = { active: 0, max: 0, ranges: [] };
  const dest = tmpDest("bin");
  try {
    await zkMedia.downloadRangeParallel("https://cdn.example/v.mp4", dest, MB, {
      fetchImpl: rangeServer(payload, { delayMs: 15, tracker })
    }, {
      chunkSize: 1000,
      concurrency: 4,
      totalBytes: payload.length,
      firstChunk: payload.subarray(0, 1000),
      rangeSupported: true,
      deadlineMs: 10000
    });
    assert.ok(fs.readFileSync(dest).equals(payload), "file assembled byte-exact");
    assert.ok(tracker.max > 1, `chunks fetched concurrently (max=${tracker.max})`);
    assert.ok(!tracker.ranges.some((r) => r.startsWith("bytes=0-")), "probe chunk reused, bytes 0-999 not refetched");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadRangeParallel: throughput collapse aborts with ZK_COLLAPSE; disabled collapse completes", async () => {
  const payload = Buffer.alloc(20000, 5);
  const dest = tmpDest("bin");
  try {
    await assert.rejects(
      zkMedia.downloadRangeParallel("https://cdn.example/v.mp4", dest, MB, {
        fetchImpl: rangeServer(payload, { delayMs: 400 })
      }, {
        chunkSize: 1000,
        concurrency: 2,
        totalBytes: payload.length,
        firstChunk: payload.subarray(0, 1000),
        rangeSupported: true,
        deadlineMs: 30000,
        collapseWindowMs: 600,
        collapseGraceMs: 300,
        collapseMinMbps: 5, // impossible rate -> collapse must fire
        monitorIntervalMs: 100
      }),
      (err) => err.code === "ZK_COLLAPSE"
    );
    assert.equal(fs.existsSync(dest), false, "collapsed download cleans up");

    await zkMedia.downloadRangeParallel("https://cdn.example/v.mp4", dest, MB, {
      fetchImpl: rangeServer(payload, { delayMs: 5 })
    }, {
      chunkSize: 1000,
      concurrency: 2,
      totalBytes: payload.length,
      firstChunk: payload.subarray(0, 1000),
      rangeSupported: true,
      deadlineMs: 30000,
      collapseWindowMs: 600,
      collapseGraceMs: 300,
      collapseMinMbps: 0, // last attempt: collapse disabled
      monitorIntervalMs: 100
    });
    assert.ok(fs.readFileSync(dest).equals(payload));
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- fast-video orchestration ----------

test("downloadFastVideo: collapsed winner switches to the next candidate; last attempt cannot collapse", async () => {
  const dest = tmpDest();
  const logs = [];
  const attempts = [];
  const mkCandidate = (id, shouldCollapse) => ({
    id, source: "piped", label: "Piped server", kind: "single", height: 480,
    title: "Song", probeUrl: `https://cdn.example/${id}`, estBytes: 10 * MB,
    download: async (d, ctx) => {
      attempts.push({ id, allowCollapse: ctx.allowCollapse });
      if (shouldCollapse) {
        const err = new Error("Download speed collapsed (0.10MB/s)");
        err.code = "ZK_COLLAPSE";
        throw err;
      }
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  });
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: (line) => logs.push(line),
      ffprobeImpl: async () => ({ codec: "h264", width: 854, height: 480, durationSeconds: 248, sizeBytes: FTYP.length }),
      fastResolveCandidates: async () => ({
        candidates: [mkCandidate("first", true), mkCandidate("second", false)],
        failures: []
      }),
      probeCandidate: async (candidate) => {
        candidate.probe = { ok: true, mbps: candidate.id === "first" ? 3 : 2, totalBytes: 10 * MB, rangeSupported: true };
        candidate.etaSec = 10 / candidate.probe.mbps;
        return candidate;
      }
    });
    assert.equal(result.source, "piped");
    assert.equal(result.height, 480);
    assert.deepEqual(attempts.map((a) => a.id), ["first", "second"], "collapse switched candidates");
    assert.equal(attempts[0].allowCollapse, true);
    assert.equal(attempts[1].allowCollapse, false, "last attempt runs without collapse-abort");
    assert.ok(logs.some((l) => /probe source=piped/.test(l)), "per-candidate probe log line");
    assert.ok(logs.some((l) => /winner source=piped/.test(l) && /sizeMB=/.test(l) && /totalMs=/.test(l)), "winner/size/total log line");
    assert.equal(result.probes.length, 2);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadWithSources: video fast path wins without touching the legacy race", async () => {
  const dest = tmpDest();
  const legacy = async () => { throw new Error("legacy must not run"); };
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "abc12345678", type: "video", dest },
      {
        fastVideo: true,
        log: () => {},
        ffprobeImpl: async () => null,
        ytdlpDownload: legacy, innertubeDownload: legacy, pipedDownload: legacy,
        cobaltDownload: legacy, invidiousDownload: legacy, ytdlDownload: legacy,
        fastResolveCandidates: async () => ({
          candidates: [{
            id: "c1", source: "innertube", label: "YouTube server", kind: "single", height: 480,
            title: "Fast Song", probeUrl: "https://cdn.example/v", estBytes: 9 * MB,
            download: async (d) => { fs.writeFileSync(d, FTYP); return { title: "Fast Song", format: "video/mp4" }; }
          }],
          failures: []
        }),
        probeCandidate: async (candidate) => {
          candidate.probe = { ok: true, mbps: 4, totalBytes: 9 * MB, rangeSupported: true };
          candidate.etaSec = 2.25;
          return candidate;
        }
      }
    );
    assert.equal(result.source, "innertube");
    assert.equal(result.title, "Fast Song");
    assert.equal(result.timing.winner, "innertube");
    assert.ok(result.timing.fast, "fast timing attached");
    assert.equal(result.timing.fast.probes[0].mbps, 4);
    assert.equal(result.timing.fast.winnerHeight, 480);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("fastVideoEnabled: production on, legacy test seams off, env kill-switch works", () => {
  assert.equal(zkMedia.fastVideoEnabled({}), true);
  assert.equal(zkMedia.fastVideoEnabled({ pipedDownload: async () => {} }), false);
  assert.equal(zkMedia.fastVideoEnabled({ fastVideo: true, pipedDownload: async () => {} }), true);
  assert.equal(zkMedia.fastVideoEnabled({ fastVideo: false }), false);
  process.env.ZK_FAST_VIDEO = "0";
  try {
    assert.equal(zkMedia.fastVideoEnabled({ fastVideo: true }), false);
  } finally {
    delete process.env.ZK_FAST_VIDEO;
  }
});

// ---------- quality caps & yt-dlp ----------

test("pickPipedVideoPair: maxHeight 480 caps the pair at 480p", () => {
  const data = {
    videoStreams: [
      { itag: 136, url: "v720", mimeType: "video/mp4", quality: "720p", videoOnly: true, bitrate: 2500000 },
      { itag: 135, url: "v480", mimeType: "video/mp4", quality: "480p", videoOnly: true, bitrate: 1000000 },
      { itag: 134, url: "v360", mimeType: "video/mp4", quality: "360p", videoOnly: true, bitrate: 500000 }
    ],
    audioStreams: [{ itag: 140, url: "a128", mimeType: "audio/mp4", bitrate: 128000 }]
  };
  assert.equal(zkMedia.pickPipedVideoPair(data, { maxHeight: 480 }).videoUrl, "v480");
  assert.equal(zkMedia.pickPipedVideoPair(data, { maxHeight: 360 }).videoUrl, "v360");
  assert.equal(zkMedia.pickPipedVideoPair(data).videoUrl, "v720", "legacy default stays ≤720p");
});

test("ytDlpFormat: 480p default cap, explicit heights respected", () => {
  assert.match(zkMedia.ytDlpFormat("video"), /height<=480/);
  assert.match(zkMedia.ytDlpFormat("video", 720), /height<=720/);
  assert.match(zkMedia.ytDlpFormat("video", 360), /height<=360/);
  assert.match(zkMedia.ytDlpFormat("audio"), /ba\[acodec\^=mp4a\]/);
});

test("buildYtDlpArgs: pinned format selector wins over the height format", () => {
  const args = zkMedia.buildYtDlpArgs({
    videoId: "abc12345678", type: "video", outTemplate: "/tmp/x.%(ext)s",
    formatSelector: "135+140", height: 480
  });
  assert.equal(args[args.indexOf("-f") + 1], "135+140");
});

test("buildYtDlpFastCandidates: pinned avc pairs per height + muxed, sizes from approx", () => {
  const { candidates } = zkMedia.buildYtDlpFastCandidates({
    title: "Song",
    duration: 248,
    formats: [
      { format_id: "18", url: "https://gv/18", height: 360, vcodec: "avc1.42001E", acodec: "mp4a.40.2", filesize_approx: 11 * MB },
      { format_id: "136", url: "https://gv/136", height: 720, vcodec: "avc1.64001F", acodec: "none", filesize_approx: 24 * MB },
      { format_id: "135", url: "https://gv/135", height: 480, vcodec: "avc1.4d401f", acodec: "none", filesize_approx: 14 * MB },
      { format_id: "247", url: "https://gv/247", height: 720, vcodec: "vp9", acodec: "none", filesize_approx: 20 * MB },
      { format_id: "140", url: "https://gv/140", vcodec: "none", acodec: "mp4a.40.2", abr: 128, filesize_approx: 3 * MB }
    ]
  });
  const selectors = candidates.map((c) => c.formatSelector);
  assert.ok(selectors.includes("135+140"), "480p avc pair pinned");
  assert.ok(selectors.includes("136+140"), "720p avc pair pinned (avc beats vp9)");
  assert.ok(selectors.includes("18"), "muxed 360p candidate");
  const pair480 = candidates.find((c) => c.formatSelector === "135+140");
  assert.equal(pair480.estBytes, 17 * MB);
  assert.equal(pair480.probeUrl, "https://gv/135");
});

// ---------- Innertube decipher shortlist ----------

test("Innertube resolve deciphers only the shortlist, not every format", async () => {
  let decipherCalls = 0;
  const mkFormat = (over) => ({
    has_audio: false, has_video: true, height: 480, bitrate: 1000000,
    mime_type: "video/mp4", quality_label: "480p",
    decipher: async () => { decipherCalls++; return `https://gv/${over.itag}`; },
    ...over
  });
  const adaptive = [];
  for (let i = 0; i < 8; i++) adaptive.push(mkFormat({ itag: 200 + i, height: 144 + i * 100 }));
  adaptive.push(mkFormat({ itag: 140, has_audio: true, has_video: false, mime_type: "audio/mp4", height: 0 }));
  adaptive.push(mkFormat({ itag: 251, has_audio: true, has_video: false, mime_type: "audio/webm", height: 0 }));
  const fakeClient = {
    session: { player: null },
    getBasicInfo: async () => ({
      playability_status: { status: "OK" },
      basic_info: { title: "Shortlist Song", duration: 200 },
      streaming_data: {
        formats: [mkFormat({ itag: 18, has_audio: true, height: 360 })],
        adaptive_formats: adaptive
      }
    })
  };
  const dest = tmpDest();
  try {
    const result = await zkMedia.downloadViaInnertube("abc12345678", "video", dest, {
      innertubeClient: fakeClient,
      innertubeClients: ["VISIONOS"],
      downloadChunks: async (url, d) => fs.writeFileSync(d, FTYP),
      muxAudioVideo: async (v, a, d) => fs.writeFileSync(d, FTYP)
    });
    assert.equal(result.title, "Shortlist Song");
    assert.ok(decipherCalls <= 7, `shortlist deciphered ${decipherCalls} formats (was 11 total)`);
    assert.ok(decipherCalls >= 3, "shortlist still covers muxed + pair formats");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- ffprobe validation ----------

test("ffprobeVideo: missing binary resolves null instead of throwing", async () => {
  const dest = tmpDest();
  fs.writeFileSync(dest, FTYP);
  try {
    const info = await zkMedia.ffprobeVideo(dest, { ffprobeBin: "/nonexistent/ffprobe-xyz" });
    assert.equal(info, null);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});
