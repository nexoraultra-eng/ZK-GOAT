"use strict";

// v2.9.69 sing/video resilience round. Ohio evidence
// 2026-12-19 23:19 +06: ALL resolvers (piped, invidious,
// innertube, api, cobalt) failed "network timeout" at
// once in round 1 and round 2 while search worked
// (searchMs=1223); ytdlp round-2 ran 36403ms against an
// 8000ms per-resolver cap; innertube stayed pending past
// the 12000ms round budget (resolveMs=36403,
// totalMs=42985 winner=none) with a 30.3s event-loop
// block. VM checks the next morning: every source alive
// (pipedapi.cmf.sh, private.coffee, ducks.party,
// darkness, cobalt tunnel) — the failure was host-side
// connect/DNS stall plus unenforced budgets. Fixes:
// DoH-vs-system DNS race (1.5s DoH cap, 5-min winner
// cache, dnsMode in FAIL logs), hard round settle at
// budget+500ms, yt-dlp child kill clock starts at call
// time (queue wait counts) and dies at perResolverMs,
// all-network-timeout round 1 → flush DNS cache + 2s
// pause → round 2, Cobalt tunnels must deliver >0
// bytes inside the 4s open cap or fail tunnel-empty.

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");
const zkHeavy = require("../bot/handler/zkHeavy.js");

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);
const hang = () => new Promise(() => {});

function fakeStream(buf) {
  const stream = Readable.from([buf]);
  stream.filename = "zk-sing.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

test("constants: v2.9.69 budgets unchanged, new caps present", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.ALL_TIMEOUT_RETRY_DELAY_MS, 2000);
  assert.equal(zkMedia.COBALT_TUNNEL_VERIFY_MS, 4000);
  assert.equal(zkMedia.RESOLVE_BUDGET_MS, 6000);
  assert.equal(zkMedia.ROUND2_RESOLVE_BUDGET_MS, 12000);
  assert.equal(zkMedia.PER_RESOLVER_TIMEOUT_MS, 3000);
  assert.equal(zkMedia.ROUND2_PER_RESOLVER_TIMEOUT_MS, 8000);
  assert.equal(zkMedia.SING_TOTAL_BUDGET_MS, 30000);
  assert.equal(zkMedia.VIDEO_TOTAL_BUDGET_MS, 45000);
  assert.equal(zkWeb.DOH_TIMEOUT_MS, 1500);
  assert.equal(zkWeb.DOH_CACHE_TTL_MS, 5 * 60 * 1000);
});

// ---------- DNS race ----------

test("DNS race: hanging DoH never blocks a system answer", async () => {
  zkWeb.clearDohCache();
  const startedAt = Date.now();
  const result = await zkWeb.resolveHostAddresses("race-hang.example", {
    dohTimeoutMs: 1500,
    fetchImpl: hang,
    systemLookup: async () => {
      await new Promise((r) => setTimeout(r, 30));
      return [{ address: "203.0.113.7", family: 4 }];
    }
  });
  assert.equal(result.mode, "system");
  assert.equal(result.addresses[0].address, "203.0.113.7");
  assert.ok(Date.now() - startedAt < 1000, "system win must not wait out the DoH cap");
  assert.equal(zkWeb.getDnsMode("race-hang.example"), "system");
});

test("DNS race: empty system answer falls through to a DoH win", async () => {
  zkWeb.clearDohCache();
  const result = await zkWeb.resolveHostAddresses("race-doh.example", {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ Status: 0, Answer: [{ type: 1, data: "203.0.113.9" }] })
    }),
    systemLookup: async () => []
  });
  assert.equal(result.mode, "doh");
  assert.equal(result.addresses[0].address, "203.0.113.9");
  assert.equal(zkWeb.getDnsMode("race-doh.example"), "doh");
});

test("DNS race: winner is cached 5 minutes; clear flushes mode + cache", async () => {
  zkWeb.clearDohCache();
  let systemCalls = 0;
  const opts = {
    fetchImpl: hang,
    systemLookup: async () => {
      systemCalls++;
      return [{ address: "203.0.113.11", family: 4 }];
    }
  };
  const first = await zkWeb.resolveHostAddresses("race-cache.example", opts);
  assert.equal(first.mode, "system");
  const second = await zkWeb.resolveHostAddresses("race-cache.example", opts);
  assert.equal(second.mode, "cache");
  assert.equal(second.addresses[0].address, "203.0.113.11");
  assert.equal(systemCalls, 1, "cached winner must not re-lookup");
  assert.equal(zkWeb.getDnsMode("race-cache.example"), "cache");
  zkWeb.clearDohCache();
  assert.equal(zkWeb.getDnsMode("race-cache.example"), "system");
  const third = await zkWeb.resolveHostAddresses("race-cache.example", opts);
  assert.equal(third.mode, "system");
  assert.equal(systemCalls, 2, "flush must force a fresh lookup");
});

// ---------- hard round settle ----------

test("video resolve: hanging resolvers settle at budget+500ms", async () => {
  const lines = [];
  const startedAt = Date.now();
  const result = await zkMedia.resolveFastCandidates("dQw4w9WgXcQ", {
    log: (line) => lines.push(line),
    disableInstanceDiscovery: true,
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: hang,
    innertubeResolve: hang,
    resolveApi: hang,
    ytDlpDump: hang,
    ytdlImpl: { getInfo: hang },
    fastResolveDeadlineMs: 400,
    perResolverTimeoutMs: 250,
    ytDlpResolveTimeoutMs: 250,
    ytDlpResolveDelayMs: 50
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.candidates.length, 0);
  assert.ok(result.resolveMs <= 400 + 500 + 300, `resolveMs=${result.resolveMs} must settle at budget+500`);
  assert.ok(elapsed < 2500, `elapsed=${elapsed}ms`);
  const failed = new Set(result.failures.map((f) => f.source));
  for (const source of ["piped", "invidious", "innertube"]) {
    assert.ok(failed.has(source), `failures must name ${source}`);
  }
});

test("sing resolve: hanging resolvers settle inside the round deadline", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
      disableRound2: true,
      singResolveDeadlineMs: 300,
      singPerResolverTimeoutMs: 200,
      singResolvers: [
        { id: "piped", label: "Piped server", run: hang },
        { id: "innertube", label: "YouTube server", run: hang }
      ]
    }),
    (err) => Array.isArray(err.singFailures) && err.singFailures.length >= 1
  );
  assert.ok(Date.now() - startedAt < 1800, "round must settle near its 300ms deadline");
});

// ---------- yt-dlp child kill ----------

function fakeYtDlpChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kills = [];
  child.kill = (signal) => { child.kills.push(signal); };
  return child;
}

test("yt-dlp dump: child is SIGKILLed at its budget", async () => {
  let child = null;
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.ytDlpDump("dQw4w9WgXcQ", {
      ytDlpDumpTimeoutMs: 150,
      ytDlpSpawn: () => { child = fakeYtDlpChild(); return child; }
    }),
    /timed? ?out/i
  );
  assert.ok(child, "child must have spawned");
  // The dump wrapper and the child kill clock share the
  // 150ms budget; under full-suite load the kill can land
  // a tick after the wrapper rejects — poll briefly.
  for (let i = 0; i < 50 && !child.kills.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(child.kills, ["SIGKILL"]);
  assert.ok(Date.now() - startedAt < 2500);
});

test("yt-dlp dump: budget spent in the heavy queue means no spawn at all", async () => {
  let spawnCalls = 0;
  const blocker = zkHeavy.runHeavy("test-blocker", () => new Promise((r) => setTimeout(r, 350)));
  await assert.rejects(
    zkMedia.ytDlpDump("dQw4w9WgXcQ", {
      ytDlpDumpTimeoutMs: 100,
      ytDlpSpawn: () => { spawnCalls++; return fakeYtDlpChild(); }
    }),
    /timed? ?out/i
  );
  await blocker;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(spawnCalls, 0, "a dump whose budget expired in the queue must never spawn");
});

// ---------- Cobalt tunnel verify ----------

const cobaltJson = async () => ({ url: "https://tunnel.example/song.mp4", filename: "Song.mp4" });

test("cobalt: empty tunnel is rejected as tunnel-empty", async () => {
  const emptyFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {} }) }
  });
  await assert.rejects(
    zkMedia.cobaltResolveTunnel("https://cobalt.example", "dQw4w9WgXcQ", "480", {
      fetchJson: cobaltJson,
      fetchImpl: emptyFetch
    }),
    (err) => {
      assert.match(String(err.message), /tunnel empty/i);
      assert.equal(zkMedia.shortReason(err), "tunnel-empty");
      return true;
    }
  );
});

test("cobalt: tunnel delivering bytes inside the cap is a candidate", async () => {
  const bytesFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: Buffer.from([0, 0, 0, 24]) }),
        cancel: async () => {}
      })
    }
  });
  const result = await zkMedia.cobaltResolveTunnel("https://cobalt.example", "dQw4w9WgXcQ", "480", {
    fetchJson: cobaltJson,
    fetchImpl: bytesFetch
  });
  assert.equal(result.url, "https://tunnel.example/song.mp4");
});

test("cobalt: tunnel silent past the verify cap fails fast", async () => {
  const silentFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => ({ read: hang, cancel: async () => {} }) }
  });
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.cobaltResolveTunnel("https://cobalt.example", "dQw4w9WgXcQ", "480", {
      fetchJson: cobaltJson,
      fetchImpl: silentFetch,
      cobaltTunnelVerifyMs: 120,
      cobaltResolveTimeoutMs: 5000
    }),
    /timed? ?out/i
  );
  assert.ok(Date.now() - startedAt < 1500);
});

// ---------- all-network-timeout fast retry ----------

test("allNetworkTimeoutFailures: every failure must be network-class", () => {
  assert.equal(zkMedia.allNetworkTimeoutFailures([
    { reason: "network timeout (ETIMEDOUT)" },
    { reason: "network problem (ENOTFOUND)" }
  ]), true);
  assert.equal(zkMedia.allNetworkTimeoutFailures([
    { reason: "network timeout" },
    { reason: "No suitable format found" }
  ]), false);
  assert.equal(zkMedia.allNetworkTimeoutFailures([]), false);
  assert.equal(zkMedia.allNetworkTimeoutFailures(null), false);
});

function singRetryDeps(firstError, spy) {
  let calls = 0;
  return {
    clearDnsCache: () => { spy.calls++; },
    allTimeoutRetryDelayMs: 30,
    singResolvers: [{
      id: "piped",
      label: "Piped server",
      run: async () => {
        calls++;
        if (calls === 1) throw firstError;
        return {
          title: "Saiyaara",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/song.m4a", bitrate: 128000, format: "audio/mp4" }]
        };
      }
    }],
    fetchStreamImpl: async () => ({ stream: fakeStream(MP3) })
  };
}

test("sing: all-network-timeout round 1 flushes DNS and retries round 2", async () => {
  const spy = { calls: 0 };
  const err = new Error("network timeout");
  err.code = "ETIMEDOUT";
  const result = await zkMedia.resolveSingAudio("dQw4w9WgXcQ", singRetryDeps(err, spy));
  assert.equal(spy.calls, 1, "DNS cache must flush exactly once");
  assert.equal(result.source, "piped");
  assert.equal(result.round, 2);
  result.stream.destroy();
});

test("sing: non-network round 1 failure retries without a DNS flush", async () => {
  const spy = { calls: 0 };
  const result = await zkMedia.resolveSingAudio(
    "dQw4w9WgXcQ",
    singRetryDeps(new Error("No suitable format found"), spy)
  );
  assert.equal(spy.calls, 0);
  assert.equal(result.round, 2);
  result.stream.destroy();
});

// ---------- FAIL log dnsMode + code ----------

test("video resolver FAIL lines carry dnsMode and network code", async () => {
  zkWeb.clearDohCache();
  const lines = [];
  const netErr = new Error("fetch failed");
  netErr.cause = { code: "ETIMEDOUT" };
  await zkMedia.resolveFastCandidates("dQw4w9WgXcQ", {
    log: (line) => lines.push(line),
    disableInstanceDiscovery: true,
    disableInstanceRetry: true,
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: async () => { throw netErr; },
    innertubeResolve: async () => { throw netErr; },
    resolveApi: async () => { throw netErr; },
    ytDlpDump: async () => { throw netErr; },
    ytdlImpl: { getInfo: async () => { throw netErr; } },
    fastResolveDeadlineMs: 2000,
    perResolverTimeoutMs: 500,
    ytDlpResolveTimeoutMs: 500,
    ytDlpResolveDelayMs: 10
  });
  const failLines = lines.filter((l) => l.includes("FAIL"));
  assert.ok(failLines.length >= 3, `expected FAIL lines, got: ${lines.join(" | ")}`);
  assert.ok(
    failLines.some((l) => /dnsMode=(doh|system|cache)/.test(l) && l.includes("code=ETIMEDOUT")),
    `FAIL lines must carry dnsMode + code: ${failLines.join(" | ")}`
  );
});
