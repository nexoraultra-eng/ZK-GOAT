"use strict";

// v2.9.49 video sources round.
// Live 2026-12-19 Singapore failure: every hardcoded
// instance down at once (Piped 500, Invidious 403, Cobalt /
// YouTube / yt-dlp timeouts) and a long source-list error
// box. Fix: runtime instance discovery (6h cache), success-
// EWMA ranking, two-round resolve (round 2 only on zero
// candidates: wider slices, Innertube + yt-dlp client
// rotations), simple one-line error box. All network faked.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-video49-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

// ---------- instance list parsers ----------

test("parsePipedInstanceList: markdown table -> API origins, badges deduped, non-piped hosts dropped", () => {
  const md = [
    "| Instance Name | Instance API URL | Location | CDN | Registered Users |",
    "| kavin.rocks (Official) | https://pipedapi.kavin.rocks | US | Yes | ![](https://pipedapi.kavin.rocks/registered/badge) |",
    "| leptons.xyz | https://pipedapi.leptons.xyz | AT | Yes | ![](https://pipedapi.leptons.xyz/registered/badge) |",
    "| docs | https://docs.piped.video/docs | | | |",
    "| other | https://example.com | | | |"
  ].join("\n");
  assert.deepEqual(zkMedia.parsePipedInstanceList(md), [
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.leptons.xyz"
  ]);
  // JSON array shapes (piped-instances style) parse too.
  assert.deepEqual(
    zkMedia.parsePipedInstanceList([{ api_url: "https://pipedapi.example/" }, { url: "https://piped.example" }]),
    ["https://pipedapi.example", "https://piped.example"]
  );
});

test("parseInvidiousInstanceList: https only, down dropped, API-enabled first by uptime", () => {
  const data = [
    ["down.example", { type: "https", uri: "https://down.example", api: true, monitor: { down: true, uptime: 10 } }],
    ["noapi.example", { type: "https", uri: "https://noapi.example", api: false, monitor: { down: false, uptime: 100 } }],
    ["slow.example", { type: "https", uri: "https://slow.example", api: true, monitor: { down: false, uptime: 90 } }],
    ["fast.example", { type: "https", uri: "https://fast.example/", api: true, monitor: { down: false, uptime: 99.5 } }],
    ["onion.example", { type: "onion", uri: "http://onion.example", api: true, monitor: null }]
  ];
  assert.deepEqual(zkMedia.parseInvidiousInstanceList(data), [
    "https://fast.example",
    "https://slow.example",
    "https://noapi.example"
  ]);
});

test("parseCobaltInstanceList: api,frontend,protocol lines; comments skipped; imput.net sinks last", () => {
  const text = [
    "# How to format:",
    "# api,frontend,protocol",
    "",
    "nachos.imput.net,cobalt.tools,https",
    "cobaltapi.kittycat.boo,cobalt.kittycat.boo,https",
    "api.cobalt.liubquanti.click,cobalt.liubquanti.click,https",
    "old.example,old.example,http"
  ].join("\n");
  assert.deepEqual(zkMedia.parseCobaltInstanceList(text), [
    "https://cobaltapi.kittycat.boo",
    "https://api.cobalt.liubquanti.click",
    "https://nachos.imput.net"
  ]);
});

// ---------- discovery cache + pool ----------

test("refreshInstanceLists + instancePool: discovered instances merge in, 6h cache, failure keeps seed", async () => {
  zkMedia.clearInstanceListCache();
  let fetches = 0;
  const instanceListFetch = async (url) => {
    fetches++;
    if (url.includes("invidious")) return JSON.stringify([
      ["new.example", { type: "https", uri: "https://new-inv.example", api: true, monitor: { down: false, uptime: 99 } }]
    ]);
    if (url.includes("cobalt")) return "cobaltapi.new.example,cobalt.new.example,https\n";
    return "| x | https://pipedapi.new.example | | | |";
  };
  const deps = { instanceListFetch, now: () => 1_000_000 };
  await zkMedia.refreshInstanceLists(deps);
  assert.equal(fetches, 3, "all three lists fetched");
  const piped = zkMedia.instancePool("piped", deps);
  assert.ok(piped.includes("https://pipedapi.cmf.sh"), "static seed kept");
  assert.ok(piped.includes("https://pipedapi.new.example"), "discovered instance merged");
  assert.ok(zkMedia.instancePool("invidious", deps).includes("https://new-inv.example"));
  assert.ok(zkMedia.instancePool("cobalt", deps).includes("https://cobaltapi.new.example"));

  // Within the TTL the pool does not refetch.
  zkMedia.instancePool("piped", deps);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetches, 3, "cache served inside the 6h TTL");

  // A failing refresh keeps the previous list.
  await zkMedia.refreshInstanceLists({
    instanceListFetch: async () => { throw new Error("network down"); },
    now: () => 2_000_000
  });
  assert.ok(zkMedia.instancePool("piped", deps).includes("https://pipedapi.new.example"), "previous list survives a failed refresh");
  zkMedia.clearInstanceListCache();
});

test("instancePool: caller override wins, discovery can be disabled", () => {
  assert.deepEqual(
    zkMedia.instancePool("piped", { pipedInstances: ["https://only.example"] }),
    ["https://only.example"]
  );
  assert.deepEqual(
    zkMedia.instancePool("cobalt", { disableInstanceDiscovery: true }),
    zkMedia.COBALT_INSTANCES
  );
});

test("orderInstances: success EWMA sinks a failing instance below a slower reliable one", () => {
  const health = new Map();
  const deps = { instanceHealth: health, now: () => 100000 };
  // Fast but flaky: two failures drag its success EWMA down.
  zkMedia.recordInstanceResult("piped", "https://flaky.example", true, 100, deps);
  zkMedia.recordInstanceResult("piped", "https://flaky.example", false, 3000, { ...deps, now: () => 100000 });
  zkMedia.recordInstanceResult("piped", "https://flaky.example", false, 3000, { ...deps, now: () => 100000 });
  // Slow but reliable.
  zkMedia.recordInstanceResult("piped", "https://steady.example", true, 4000, deps);
  // Move past the 5-minute fail cooldown so ranking (not
  // parking) decides.
  const later = { instanceHealth: health, now: () => 100000 + 6 * 60 * 1000 };
  const ordered = zkMedia.orderInstances("piped", ["https://flaky.example", "https://steady.example"], later);
  assert.equal(ordered[0], "https://steady.example", "reliable instance ranks first");
  assert.ok(health.get("piped:https://flaky.example").okEwma < health.get("piped:https://steady.example").okEwma);
});

// ---------- two-round resolve (video) ----------

test("downloadFastVideo: round-1 zero candidates triggers round 2 (list refresh + wider resolve) and wins", async () => {
  const dest = tmpDest();
  const logs = [];
  const rounds = [];
  let listFetches = 0;
  const candidate = {
    id: "r2pip", source: "piped", label: "Piped server", kind: "single", height: 480,
    title: "Song", probeUrl: "https://cdn.example/r2", estBytes: 5 * 1048576,
    download: async (d) => {
      fs.writeFileSync(d, FTYP);
      return { title: "Song", format: "video/mp4" };
    }
  };
  try {
    const result = await zkMedia.downloadFastVideo("abc12345678", dest, {
      log: (line) => logs.push(line),
      ffprobeImpl: async () => null,
      instanceListFetch: async () => { listFetches++; return "| x | https://pipedapi.new.example | | | |"; },
      fastResolveCandidates: async (videoId, deps) => {
        rounds.push(deps.resolveRound);
        return deps.resolveRound === 2
          ? { candidates: [candidate], failures: [], round: 2 }
          : { candidates: [], failures: [{ source: "piped", label: "Piped server", reason: "server error (500)" }], round: 1 };
      },
      probeCandidate: async (c) => {
        c.probe = { ok: true, mbps: 3 };
        c.etaSec = 2;
        return c;
      }
    });
    assert.equal(result.source, "piped", "round-2 candidate wins");
    assert.deepEqual(rounds, [1, 2], "round 2 ran only after round-1 zero");
    assert.ok(listFetches >= 1, "instance lists refreshed before round 2");
    assert.ok(logs.some((l) => /round 1 zero candidates/.test(l)), "round-2 trigger logged");
    assert.ok(logs.some((l) => /round=2 resolved=1/.test(l)), "round-2 resolve logged");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("resolveFastCandidates round 2: wider instance slices + 8s/15s budgets", async () => {
  const pipedSeen = [];
  const pipedInstances = Array.from({ length: 8 }, (_, i) => `https://piped${i}.example`);
  const fetchJson = async (url) => {
    const match = url.match(/piped(\d)\.example/);
    if (match) {
      pipedSeen.push(Number(match[1]));
      if (Number(match[1]) === 5) {
        return {
          title: "Song", duration: 200,
          videoStreams: [{ url: "https://cdn.example/v480", videoOnly: true, mimeType: 'video/mp4; codecs="avc1.4d401f"', quality: "480p", bitrate: 800000 }],
          audioStreams: [{ url: "https://cdn.example/a", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 }]
        };
      }
      const err = new Error("Request failed (HTTP 500)");
      err.status = 500;
      throw err;
    }
    const err = new Error("Request failed (HTTP 502)");
    err.status = 502;
    throw err;
  };
  const deps = {
    log: () => {},
    instanceHealth: new Map(),
    pipedInstances,
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: async () => { throw new Error("Sign in to confirm you're not a bot"); },
    innertubeResolve: async () => { throw new Error("Innertube playability LOGIN_REQUIRED"); },
    ytdlImpl: { getInfo: async () => { throw new Error("HTTP 429"); } },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    fetchJson
  };
  const round1 = await zkMedia.resolveFastCandidates("abc12345678", { ...deps, resolveRound: 1 });
  assert.equal(round1.candidates.length, 0, "round 1 slices only 3 piped instances, all dead");
  assert.equal(round1.resolveBudgetMs, 6000);
  pipedSeen.length = 0;
  const round2 = await zkMedia.resolveFastCandidates("abc12345678", { ...deps, resolveRound: 2 });
  assert.ok(round2.candidates.length >= 1, "round 2 reaches the 6th piped instance");
  assert.ok(pipedSeen.includes(5), "round 2 tried instances beyond the round-1 slice");
  assert.equal(round2.resolveBudgetMs, 15000);
  assert.equal(round2.round, 2);
});

test("resolveFastCandidates round 2: Innertube client rotation raced (ANDROID_VR/TVHTML5/WEB)", async () => {
  const clientsSeen = [];
  const deps = {
    log: () => {},
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    ytDlpDump: async () => { throw new Error("Sign in to confirm you're not a bot"); },
    ytdlImpl: { getInfo: async () => { throw new Error("HTTP 429"); } },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    fetchJson: async () => { const e = new Error("HTTP 500"); e.status = 500; throw e; }
  };
  // deps.innertubeClient seam: the round-2 race runs the
  // three clients in parallel through innertubeResolveClient;
  // the fake client answers OK for every attempt.
  let basicInfoCalls = 0;
  const result = await zkMedia.resolveFastCandidates("abc12345678", {
    ...deps,
    resolveRound: 2,
    innertubeClient: {
      getBasicInfo: async () => {
        basicInfoCalls++;
        return {
          playability_status: { status: "OK" },
          basic_info: { title: "Song", duration: 200 },
          streaming_data: {
            formats: [{ itag: 18, has_audio: true, has_video: true, height: 360, bitrate: 500000, mime_type: "video/mp4", quality_label: "360p", url: "https://cdn.example/it18" }],
            adaptive_formats: []
          }
        };
      }
    }
  });
  assert.ok(basicInfoCalls >= 1, "round-2 innertube race attempted clients");
  assert.ok(result.candidates.some((c) => c.source === "innertube"), "round 2 innertube candidate lands");
  assert.deepEqual(zkMedia.ROUND2_INNERTUBE_CLIENTS, ["ANDROID_VR", "TVHTML5", "WEB"]);
  assert.equal(zkMedia.ROUND2_INNERTUBE_CLIENT_MS, 4000);
  assert.equal(clientsSeen.length, 0);
});

// ---------- yt-dlp round-2 rotation ----------

test("ytDlpDumpWithClients: tv -> mweb -> android_vr -> ios rotation, first parse wins, ENOENT breaks", async () => {
  const tried = [];
  const dump = await zkMedia.ytDlpDumpWithClients("abc12345678", {
    ytDlpSpawn: (bin, args) => {
      const clientArg = args.find((a) => a.startsWith("youtube:player_client="));
      const client = clientArg ? clientArg.split("=")[1] : "default";
      tried.push(client);
      const { EventEmitter } = require("events");
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      process.nextTick(() => {
        if (client === "android_vr") {
          child.stdout.emit("data", JSON.stringify({ title: "Song", duration: 200, formats: [] }));
          child.emit("close", 0);
        } else {
          child.stderr.emit("data", "Sign in to confirm you're not a bot");
          child.emit("close", 1);
        }
      });
      return child;
    }
  });
  assert.equal(dump.title, "Song");
  assert.deepEqual(tried, ["tv", "mweb", "android_vr"], "rotation stops at first success");

  // Missing binary: rotation breaks immediately.
  let spawns = 0;
  await assert.rejects(
    zkMedia.ytDlpDumpWithClients("abc12345678", {
      ytDlpSpawn: () => {
        spawns++;
        const { EventEmitter } = require("events");
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        process.nextTick(() => {
          const err = new Error("spawn yt-dlp ENOENT");
          err.code = "ENOENT";
          child.emit("error", err);
        });
        return child;
      }
    }),
    /yt-dlp not available/
  );
  assert.equal(spawns, 1, "ENOENT breaks the rotation");
});

test("buildYtDlpArgs: --no-warnings, socket-timeout 5, 480p avc selector", () => {
  const args = zkMedia.buildYtDlpArgs({ videoId: "abc12345678", type: "video", outTemplate: "/tmp/x.%(ext)s", client: "tv" });
  assert.ok(args.includes("--no-warnings"));
  assert.equal(args[args.indexOf("--socket-timeout") + 1], "5");
  const format = args[args.indexOf("-f") + 1];
  assert.match(format, /bv\*\[height<=480\]/);
  assert.match(format, /b\[height<=480\]/);
  assert.ok(args.includes("youtube:player_client=tv"));
});

// ---------- sing round 2 ----------

test("resolveSingAudio: round-1 failure falls to round 2 with the yt-dlp dump resolver", async () => {
  const mp3Head = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);
  const resolved = await zkMedia.resolveSingAudio("abc12345678", {
    singPerResolverTimeoutMs: 200,
    singResolveDeadlineMs: 2000,
    round2SingPerResolverTimeoutMs: 2000,
    round2SingResolveDeadlineMs: 5000,
    instanceListFetch: async () => { throw new Error("list down"); },
    fetchStreamImpl: async () => {
      const stream = Readable.from([mp3Head]);
      stream.filename = "zk-sing.mp3";
      stream.contentType = "audio/mp4";
      return { stream };
    },
    singResolvers: undefined,
    // Round 1 sources all fail; round 2's yt-dlp dump wins.
    fetchJson: async () => { const e = new Error("HTTP 500"); e.status = 500; throw e; },
    innertubeResolve: async () => { throw new Error("Innertube playability LOGIN_REQUIRED"); },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    ytDlpDump: async () => ({
      title: "Saiyaara",
      duration: 248,
      formats: [
        { url: "https://cdn.example/song.m4a", acodec: "mp4a.40.2", vcodec: "none", abr: 128, ext: "m4a", filesize: 4000000 },
        { url: "https://cdn.example/v.mp4", acodec: "mp4a.40.2", vcodec: "avc1", abr: 128, ext: "mp4" }
      ]
    })
  });
  assert.equal(resolved.source, "ytdlp", "round-2 yt-dlp resolver wins");
  assert.equal(resolved.round, 2);
  assert.ok(resolved.failures.length >= 1, "round-1 failures carried into the result");
  resolved.stream.destroy();
});

test("resolveSingViaYtDlp: audio-only formats become candidates", async () => {
  const out = await zkMedia.resolveSingViaYtDlp("abc12345678", {
    ytDlpDump: async () => ({
      title: "Song",
      duration: 300,
      formats: [
        { url: "https://cdn.example/a128", acodec: "mp4a.40.2", vcodec: "none", abr: 128, ext: "m4a", filesize: 4800000 },
        { url: "https://cdn.example/a64", acodec: "mp4a.40.2", vcodec: "none", abr: 64, ext: "m4a" },
        { url: "https://cdn.example/mux", acodec: "mp4a.40.2", vcodec: "avc1.4d401f", abr: 128, ext: "mp4" }
      ]
    })
  });
  assert.equal(out.candidates.length, 2, "muxed formats excluded");
  assert.equal(out.candidates[0].bitrate, 128000);
  assert.equal(out.durationSeconds, 300);
});

// ---------- simple error box ----------

test("downloadErrorBox: one simple line, no source list; reasons stay on err.failures", () => {
  const err = new Error("All download sources failed");
  err.failures = [
    { source: "piped", label: "Piped server", reason: "server error (500)" },
    { source: "cobalt", label: "Cobalt server", reason: "network timeout" }
  ];
  const videoBox = zkMedia.downloadErrorBox("video", err);
  assert.match(videoBox, /Video download failed\. Try again in a bit\./);
  assert.doesNotMatch(videoBox, /Piped server/);
  assert.doesNotMatch(videoBox, /Tried all sources/);
  const audioBox = zkMedia.downloadErrorBox("audio", err);
  assert.match(audioBox, /Song download failed\. Try again in a bit\./);
  assert.doesNotMatch(audioBox, /Cobalt server/);
});

// ---------- round constants ----------

test("v2.9.49 round-2 constants", () => {
  assert.equal(zkMedia.ROUND2_RESOLVE_BUDGET_MS, 15000);
  assert.equal(zkMedia.ROUND2_PER_RESOLVER_TIMEOUT_MS, 8000);
  assert.equal(zkMedia.ROUND2_YTDLP_RESOLVE_TIMEOUT_MS, 10000);
  assert.deepEqual(zkMedia.ROUND2_YTDLP_CLIENTS, ["tv", "mweb", "android_vr", "ios"]);
  assert.equal(zkMedia.INSTANCE_LIST_TTL_MS, 6 * 60 * 60 * 1000);
  assert.ok(zkMedia.SING_RESOLVERS_ROUND2.some((r) => r.id === "ytdlp"));
  assert.ok(!zkMedia.SING_RESOLVERS.some((r) => r.id === "ytdlp"), "round 1 keeps the fast resolver set");
});
