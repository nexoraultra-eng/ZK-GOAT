"use strict";

// v2.9.65 sing/video round 3. Live 2026-12-19 18:38–18:40
// +06: sing round 2 invidious settled with 9 candidates and
// its opens consumed the round (resolveMs=34099 vs a 12000
// budget, legacy budgetMs=0); video invidious proxy 720
// answered HTTP 400 (companion: itag 22 absent) while piped
// cmf search answered but resolve timed out; mass "network
// problem" fetch failures from SG. Fixes: round-level open
// budget (max 3 opens/round, round-robin, whole round in
// one outer rejecting race), invidious proxy candidates only
// for itags present in the response + HTTP-400→direct
// retry, piped proxy URL rewrite + 4s round-2 per-instance
// cap, retry-once on fetch failure for the top-2 instances.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const hang = () => new Promise(() => {});

function mp3Stream() {
  const stream = Readable.from([Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)])]);
  stream.filename = "zk-sing.mp3";
  stream.contentType = "audio/mpeg";
  return { stream };
}

function http400() {
  const err = new Error("Sing audio HTTP 400: bad request");
  err.status = 400;
  return err;
}

test("constants: 3 opens per round max", () => {
  assert.equal(zkMedia.SING_MAX_OPENS_PER_ROUND, 3);
  assert.equal(zkMedia.SING_OPEN_CAP_MS, 4000);
  assert.equal(zkMedia.ROUND2_SING_RESOLVE_DEADLINE_MS, 12000);
});

test("round settles at budget with 9 hanging candidates; opens capped at 3 per round", async () => {
  let opens = 0;
  const openedUrls = new Set();
  const resolvers = [
    {
      id: "invidious", label: "Invidious server",
      run: async () => ({
        candidates: Array.from({ length: 9 }, (_, i) => ({
          url: `https://inv.example/latest_version?id=x&itag=${140 + i}&local=true`,
          bitrate: 128000, format: "audio/mp4", urlKind: "proxy"
        })),
        durationSeconds: 240
      })
    },
    {
      id: "piped", label: "Piped server",
      run: async () => {
        await new Promise((r) => setTimeout(r, 300));
        return {
          candidates: Array.from({ length: 3 }, (_, i) => ({
            url: `https://rr.googlevideo.com/videoplayback?i=${i}`,
            bitrate: 128000, format: "audio/mp4"
          })),
          durationSeconds: 240
        };
      }
    }
  ];
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.resolveSingAudio("x", {
      singResolvers: resolvers,
      fetchStreamImpl: (url) => { opens++; openedUrls.add(url); return hang(); },
      singResolveDeadlineMs: 1500,
      round2SingResolveDeadlineMs: 1500,
      singOpenCapMs: 400,
      disableInstanceDiscovery: true
    }),
    /failed|timeout/i
  );
  const elapsed = Date.now() - startedAt;
  // Two rounds at 1500ms + refresh cap 2000 (discovery off
  // → instant) + grace: well under the old 34s stretch.
  // v2.9.69: round 1's failures are all network-timeout,
  // so the mandated 2s DNS-flush pause sits between the
  // rounds (1500 + 2000 + 1500 + grace).
  assert.ok(elapsed < 6500, `settled in ${elapsed}ms`);
  // 3 open SLOTS per round × 2 rounds, never 9+3
  // candidates. v2.9.67: a stalled proxy slot may spend
  // one fresh-connection retry inside the slot, so raw
  // attempts can reach 2 per slot — candidates opened
  // stays ≤3 per round.
  assert.ok(openedUrls.size <= 6, `candidates opened=${openedUrls.size} (max 3 per round)`);
  assert.ok(opens <= 12, `attempts=${opens} (max 2 per slot)`);
  assert.ok(opens >= 3, `opens=${opens} (round actually tried)`);
});

test("open budget draws down: later opens get a smaller cap", async () => {
  const caps = [];
  const resolvers = [{
    id: "invidious", label: "Invidious server",
    run: async () => ({
      candidates: Array.from({ length: 3 }, (_, i) => ({
        url: `https://inv.example/latest_version?id=x&itag=${140 + i}&local=true`,
        bitrate: 128000, format: "audio/mp4", urlKind: "proxy"
      })),
      durationSeconds: 240
    })
  }];
  await assert.rejects(
    zkMedia.resolveSingAudio("x", {
      singResolvers: resolvers,
      fetchStreamImpl: (url, opts) => { caps.push(opts.headerTimeoutMs); return hang(); },
      singResolveDeadlineMs: 1000,
      disableRound2: true,
      singOpenCapMs: 400,
      disableInstanceDiscovery: true
    }),
    /failed|timeout/i
  );
  assert.ok(caps.length >= 2, `caps=${caps}`);
  assert.ok(caps[0] <= 400, `first cap ${caps[0]}`);
  assert.ok(caps[caps.length - 1] < caps[0], `caps draw down: ${caps}`);
});

test("sing proxy HTTP 400 retries the direct URL inside the same open slot", async () => {
  const seen = [];
  const resolvers = [{
    id: "invidious", label: "Invidious server",
    run: async () => ({
      candidates: [{
        url: "https://inv.example/latest_version?id=x&itag=140&local=true",
        directUrl: "https://rr1.googlevideo.com/videoplayback?itag=140",
        bitrate: 128000, format: "audio/mp4", urlKind: "proxy"
      }],
      durationSeconds: 240
    })
  }];
  const resolved = await zkMedia.resolveSingAudio("x", {
    singResolvers: resolvers,
    fetchStreamImpl: async (url) => {
      seen.push(url);
      if (/latest_version/.test(url)) throw http400();
      return mp3Stream();
    },
    disableRound2: true,
    disableInstanceDiscovery: true
  });
  assert.equal(resolved.source, "invidious");
  assert.equal(resolved.candidate.urlKind, "direct");
  assert.equal(seen.length, 2);
  assert.match(seen[0], /latest_version/);
  assert.match(seen[1], /googlevideo/);
  resolved.stream.destroy();
});

test("pipedProxyUrl: cmf shape verified, direct googlevideo rewritten with host param", () => {
  // Already-proxied cmf URL stays untouched.
  const cmf = "https://pipedproxy.cmf.sh/videoplayback?itag=140&host=rr1---sn-x.googlevideo.com";
  assert.equal(zkMedia.pipedProxyUrl(cmf, "https://pipedapi.cmf.sh"), cmf);
  // Direct googlevideo from a pipedapi instance → proxy host + host param.
  const direct = "https://rr1---sn-x.googlevideo.com/videoplayback?itag=140&expire=1";
  assert.equal(
    zkMedia.pipedProxyUrl(direct, "https://pipedapi.cmf.sh"),
    "https://pipedproxy.cmf.sh/videoplayback?itag=140&expire=1&host=rr1---sn-x.googlevideo.com"
  );
  // Non-pipedapi base: no rewrite.
  assert.equal(zkMedia.pipedProxyUrl(direct, "https://api.piped.private.coffee"), direct);
});

test("invidious video proxy candidates only for itags present (no unconditional 22)", () => {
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
  // v2.9.67: darkness' local proxy is disabled (broken
  // companion redirect) — proxy-shape assertions run on a
  // proxy-enabled instance; darkness is covered in v2967.
  const candidates = zkMedia.buildInvidiousFastCandidates(data, "https://yt.chocolatemoo53.com", "Vaox-s0SR1Y");
  const proxySingles = candidates.filter((c) => c.kind === "single" && c.urlKind === "proxy");
  assert.equal(proxySingles.length, 1);
  assert.match(proxySingles[0].url, /itag=18&local=true/);
  assert.equal(proxySingles[0].directUrl, "https://rr.googlevideo.com/videoplayback?itag=18");
  assert.ok(!candidates.some((c) => /itag=22/.test(c.url || "")), "no itag-22 proxy candidate");
  const proxyPair = candidates.find((c) => c.kind === "pair" && c.urlKind === "proxy");
  assert.ok(proxyPair, "proxied pair offered");
  assert.match(proxyPair.videoUrl, /itag=136&local=true/);
  assert.match(proxyPair.audioUrl, /itag=140&local=true/);
  assert.match(proxyPair.directVideoUrl, /itag=136/);
  assert.match(proxyPair.directAudioUrl, /itag=140/);
});

test("video proxy HTTP 400 retries direct once and logs the status", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zk-v2965-"));
  const dest = path.join(dir, "v.mp4");
  const logs = [];
  const calls = [];
  const candidate = {
    source: "invidious", label: "Invidious server", kind: "single", title: "Song",
    url: "https://invidious.darkness.services/latest_version?id=x&itag=18&local=true",
    probeUrl: "https://invidious.darkness.services/latest_version?id=x&itag=18&local=true",
    directUrl: "https://rr.googlevideo.com/videoplayback?itag=18",
    urlKind: "proxy", height: 360, format: "video/mp4", estBytes: 1000
  };
  const result = await zkMedia.downloadFastCandidate(candidate, "x", dest, {
    log: (line) => logs.push(line),
    validateFile: async () => {},
    downloadRangeParallel: async (url, out) => {
      calls.push(url);
      if (/latest_version/.test(url)) {
        const err = new Error("Download failed (HTTP 400)");
        err.status = 400;
        throw err;
      }
      await fs.writeFile(out, Buffer.alloc(16, 1));
    }
  }, { deadlineMs: 5000 });
  assert.equal(result.title, "Song");
  assert.equal(calls.length, 2);
  assert.match(calls[0], /latest_version/);
  assert.match(calls[1], /googlevideo/);
  assert.ok(logs.some((l) => /proxy HTTP 400/.test(l)), `logs: ${logs}`);
  await fs.remove(dir);
});

test("instance retry-once: top instance fetch failure retries after delay and wins", async () => {
  let calls = 0;
  const result = await zkMedia.resolveSingViaPiped("x", {
    pipedInstances: ["https://pipedapi.cmf.sh"],
    disableInstanceDiscovery: true,
    instanceRetryDelayMs: 10,
    fetchJson: async () => {
      calls++;
      if (calls === 1) throw new Error("fetch failed");
      return {
        title: "Song", duration: 200,
        audioStreams: [{ url: "https://pipedproxy.cmf.sh/videoplayback?itag=140&host=rr.googlevideo.com", bitrate: 128000, mimeType: "audio/mp4", contentLength: 1000 }]
      };
    }
  });
  assert.equal(calls, 2);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].urlKind, "proxy");
});

test("instance retry-once does not retry HTTP errors or lower-ranked instances", async () => {
  let calls = 0;
  await assert.rejects(
    zkMedia.resolveSingViaPiped("x", {
      pipedInstances: ["https://pipedapi.cmf.sh"],
      disableInstanceDiscovery: true,
      instanceRetryDelayMs: 10,
      fetchJson: async () => {
        calls++;
        const err = new Error("HTTP 500");
        err.status = 500;
        throw err;
      }
    }),
    /HTTP 500/
  );
  assert.equal(calls, 1);
  assert.equal(zkMedia.isNetworkProblemError(new Error("fetch failed")), true);
  assert.equal(zkMedia.isNetworkProblemError(Object.assign(new Error("HTTP 500"), { status: 500 })), false);
});

test("sing invidious proxy candidates carry directUrl fallbacks", async () => {
  const result = await zkMedia.resolveSingViaInvidious("x", {
    // v2.9.67: proxy-enabled instance (darkness proxy is
    // disabled — covered in v2967).
    invidiousInstances: ["https://yt.chocolatemoo53.com"],
    disableInstanceDiscovery: true,
    fetchJson: async () => ({
      title: "Song", lengthSeconds: 200,
      adaptiveFormats: [
        { url: "https://rr.googlevideo.com/videoplayback?itag=140", itag: 140, type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 },
        { url: "https://rr.googlevideo.com/videoplayback?itag=251", itag: 251, type: 'audio/webm; codecs="opus"', bitrate: 160000 }
      ],
      formatStreams: []
    })
  });
  const proxies = result.candidates.filter((c) => c.urlKind === "proxy");
  assert.ok(proxies.length >= 2);
  for (const p of proxies) assert.match(p.directUrl, /googlevideo/);
  assert.ok(proxies.some((p) => /itag=140&local=true/.test(p.url)));
});

test("shortReason names HTTP 400", () => {
  assert.equal(zkMedia.shortReason(Object.assign(new Error("Download failed (HTTP 400)"), { status: 400 })), "server rejected the request (400)");
});
