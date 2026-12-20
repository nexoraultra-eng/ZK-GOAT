"use strict";

// v2.9.61 sing/video deadline enforcement. Live 2026-12-19
// 15:48 +06: sing round 2 logged resolveMs=31905 against a
// 15000 budget, then fell to the slow legacy route. Round 2
// is now 12s inside a hard outer abort-timeout, every inner
// step (instance refresh, resolvers, Innertube rotation,
// yt-dlp dump, stream-open sniff, ffmpeg mux) draws from the
// same remaining budget, per-resolver outcomes are logged,
// and the legacy race+fallback share one 20s audio cap.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const hang = () => new Promise(() => {});

function captureConsole(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((value) => ({ value, lines }));
}

test("budgets: round 2 is 12s, legacy audio cap is 20s", () => {
  assert.equal(zkMedia.ROUND2_RESOLVE_BUDGET_MS, 12000);
  assert.equal(zkMedia.ROUND2_SING_RESOLVE_DEADLINE_MS, 12000);
  assert.equal(zkMedia.LEGACY_AUDIO_BUDGET_MS, 20000);
});

test("sing: a resolver that never resolves settles at the round deadline", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.resolveSingAudio("abc12345678", {
      disableRound2: true,
      singResolveDeadlineMs: 600,
      singPerResolverTimeoutMs: 5000,
      singResolvers: [
        { id: "piped", label: "Piped server", run: hang },
        { id: "cobalt", label: "Cobalt server", run: async () => { throw new Error("HTTP 500"); } }
      ]
    }),
    /Sing resolve round 1 timeout|All sing resolve sources failed/
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1100, `settled in ${elapsed}ms (deadline 600 + 500 grace)`);
});

test("sing: trickling stream-open priming cannot stretch past the deadline", async () => {
  async function* trickle() {
    for (;;) {
      await new Promise((r) => setTimeout(r, 200));
      yield Buffer.from([0x49]); // 1 byte per 200ms: 16-byte sniff would take 3.2s
    }
  }
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.resolveSingAudio("abc12345678", {
      disableRound2: true,
      singResolveDeadlineMs: 600,
      singPerResolverTimeoutMs: 5000,
      singResolvers: [{
        id: "piped",
        label: "Piped server",
        run: async () => ({
          title: "Saiyaara",
          durationSeconds: 240,
          candidates: [{ url: "https://cdn.example/song.m4a", bitrate: 128000, format: "audio/mp4" }]
        })
      }],
      fetchStreamImpl: async () => {
        const stream = Readable.from(trickle());
        stream.filename = "zk-sing.m4a";
        stream.contentType = "audio/mp4";
        return { stream };
      }
    })
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1100, `settled in ${elapsed}ms (deadline 600 + 500 grace)`);
});

test("sing round 2: hanging yt-dlp dump settles at the round-2 deadline, failures merged", async () => {
  const startedAt = Date.now();
  const err = await zkMedia.resolveSingAudio("abc12345678", {
    singPerResolverTimeoutMs: 200,
    singResolveDeadlineMs: 1000,
    round2SingPerResolverTimeoutMs: 5000,
    round2SingResolveDeadlineMs: 800,
    instanceListFetch: async () => { throw new Error("list down"); },
    fetchJson: async () => { const e = new Error("HTTP 500"); e.status = 500; throw e; },
    innertubeResolve: async () => { throw new Error("Innertube playability LOGIN_REQUIRED"); },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    ytDlpDump: hang
  }).then(() => null, (e) => e);
  const elapsed = Date.now() - startedAt;
  assert.ok(err, "round 2 rejects");
  assert.ok(elapsed < 2500, `settled in ${elapsed}ms (round1 fast + refresh + round2 800 + grace)`);
  const sources = (err.singFailures || []).map((f) => f.source);
  assert.ok(sources.includes("piped"), "round-1 piped failure carried into the merge");
});

test("sing: per-resolver outcome lines are logged with round, ms and reason", async () => {
  const { lines } = await captureConsole(() =>
    zkMedia.resolveSingAudio("abc12345678", {
      disableRound2: true,
      singResolveDeadlineMs: 2000,
      singPerResolverTimeoutMs: 500,
      singResolvers: [
        { id: "piped", label: "Piped server", run: async () => { const e = new Error("HTTP 500"); e.status = 500; throw e; } },
        { id: "cobalt", label: "Cobalt server", run: async () => { throw new Error("network timeout"); } }
      ]
    }).catch(() => null)
  );
  assert.ok(lines.some((l) => /\[ZK Sing\] resolver round=1 piped FAIL ms=\d+ reason=server error \(500\)/.test(l)), "piped outcome logged");
  assert.ok(lines.some((l) => /\[ZK Sing\] resolver round=1 cobalt FAIL ms=\d+ reason=network timeout/.test(l)), "cobalt outcome logged");
});

test("video round 2: hanging resolvers settle at the budget, deadline names them", async () => {
  const logs = [];
  const startedAt = Date.now();
  const result = await zkMedia.resolveFastCandidates("abc12345678", {
    log: (l) => logs.push(l),
    resolveRound: 2,
    round2ResolveBudgetMs: 600,
    round2PerResolverTimeoutMs: 5000,
    round2YtDlpResolveTimeoutMs: 5000,
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: hang,
    innertubeResolve: hang,
    resolveApi: hang,
    ytDlpDump: hang,
    ytdlImpl: { getInfo: hang }
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.candidates.length, 0);
  assert.ok(elapsed < 1100, `settled in ${elapsed}ms (budget 600 + 500 grace)`);
  assert.ok(logs.some((l) => /resolve deadline round=2 aborted=/.test(l)), "deadline line names aborted resolvers");
  assert.ok(logs.some((l) => /resolve budget round=2 resolveBudgetMs=600/.test(l)), "budget line logged");
});

test("video: per-resolver outcome lines carry the round", async () => {
  const logs = [];
  await zkMedia.resolveFastCandidates("abc12345678", {
    log: (l) => logs.push(l),
    resolveRound: 1,
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: async () => { const e = new Error("HTTP 500"); e.status = 500; throw e; },
    innertubeResolve: async () => { throw new Error("Innertube playability LOGIN_REQUIRED"); },
    resolveApi: async () => { throw new Error("HTTP 403"); },
    ytDlpDump: async () => { throw new Error("Sign in to confirm you're not a bot"); },
    ytdlImpl: { getInfo: async () => { throw new Error("HTTP 429"); } }
  });
  assert.ok(logs.some((l) => /resolver round=1 piped instance=https:\/\/piped\.example FAIL ms=\d+ reason=/.test(l)), "instance outcome logged");
  assert.ok(logs.some((l) => /resolver round=1 piped FAIL ms=\d+ reason=/.test(l)), "resolver outcome logged");
});

test("video: a hanging attempt settles at the attempt deadline", async () => {
  const dest = path.join(os.tmpdir(), `zk-v2961-${Date.now()}.mp4`);
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.downloadFastVideo("abc12345678", dest, {
      log: () => {},
      // v2.9.82 spec change: an all-timeout round earns
      // one fresh timeout-round2; scale its pause down.
      timeoutRound2PauseMs: 10,
      fastBypassDeadlineMs: 300,
      fastResolveCandidates: async () => ({
        candidates: [{
          id: "c1", source: "piped", label: "Piped server", kind: "single",
          probeUrl: "https://cdn.example/v.mp4", url: "https://cdn.example/v.mp4",
          height: 480, estBytes: 1000, title: "Song", format: "video/mp4",
          download: hang
        }],
        failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
      }),
      probeCandidate: async (candidate) => {
        candidate.probe = { ok: false, mbps: 0, error: new Error("probe down") };
        candidate.etaSec = null;
        return candidate;
      }
    })
  );
  const elapsed = Date.now() - startedAt;
  // v2.9.82 spec change: bound now covers round 1 +
  // timeout-round2 (two 300ms attempts + grace each).
  assert.ok(elapsed < 4000, `settled in ${elapsed}ms (attempt 300 + grace x2 rounds, no 20s hang)`);
  fs.rmSync(dest, { force: true });
});

test("legacy: race + fallback share one 20s-style cap (scaled)", async () => {
  const dest = path.join(os.tmpdir(), `zk-v2961-legacy-${Date.now()}.mp3`);
  const startedAt = Date.now();
  const err = await zkMedia.downloadWithSources(
    { videoId: "abc12345678", type: "audio", dest },
    {
      legacyBudgetMs: 400,
      pipedDownload: hang,
      cobaltDownload: hang,
      invidiousDownload: hang,
      innertubeDownload: hang,
      ytdlpDownload: hang,
      ytdlDownload: hang,
      apiDownload: hang
    }
  ).then(() => null, (e) => e);
  const elapsed = Date.now() - startedAt;
  assert.ok(err, "legacy rejects");
  assert.ok(elapsed < 1500, `settled in ${elapsed}ms (legacy cap 400 + grace, no stacked 21s race + 30s fallback)`);
  assert.ok((err.failures || []).some((f) => f.source === "piped"), "piped failure recorded");
  fs.rmSync(dest, { force: true });
});

test("search: winner, instance and searchMs are logged", async () => {
  const { value, lines } = await captureConsole(() =>
    zkMedia.searchYouTube("saiyara", 6, {
      instanceHealth: new Map(),
      pipedInstances: ["https://pipedapi.cmf.sh"],
      invidiousInstances: ["https://inv.example"],
      scrapeSearch: async () => { throw new Error("HTTP 429"); },
      fetchJson: async (url) => {
        if (String(url).includes("pipedapi.cmf.sh")) {
          return {
            items: [{
              type: "stream", url: "/watch?v=abc12345678", title: "Saiyaara",
              duration: 240, uploaderName: "Channel"
            }]
          };
        }
        const e = new Error("HTTP 403"); e.status = 403; throw e;
      }
    })
  );
  assert.equal(value.length, 1);
  assert.ok(lines.some((l) => /\[ZK Media\] search source=piped instance=https:\/\/pipedapi\.cmf\.sh ok ms=\d+/.test(l)), "winning instance logged");
  assert.ok(lines.some((l) => /\[ZK Media\] search winner=piped searchMs=\d+ results=1/.test(l)), "winner + searchMs logged");
});
