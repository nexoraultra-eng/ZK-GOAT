"use strict";

// v2.9.85 (FastVideo round-2 attempt budget). Ohio
// live 2026-12-20 18:08 +06: timeout-round2 ran and
// resolver round=2 piped ok, but NO download attempt
// ran after it — every source then network-timed-out
// with no attempt lines. Root cause: the attempt
// budget was measured from downloadFastVideo's
// startedAt and capped at the 45s video deadline, so
// round 1's attempts (up to 25s) + the 5s pause +
// round-2 resolve (up to 12s) + probes spent the
// whole budget before round 2's loop started, and
// the loop broke before attempt 1. Fix: round 2
// gets a fresh attempt budget measured from its own
// start (video-deadline remainder, floored at
// round2MinAttemptBudgetMs), attempt 1 always runs,
// and each round-2 attempt logs
// "[ZK FastVideo] round2 attempt=<n>".

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MB = 1048576;
const tmpDest = (ext = "mp4") =>
  path.join(os.tmpdir(), `zk-v2985-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const netTimeout = () => new Error("Download timeout");

test("constants: v2.9.85", () => {
  assert.equal(require("../package.json").version, "2.9.89"); // v2.9.89 spec change: version bump (fca-zk workspace ^2.5.0 listing)
});

function fastDeps(over = {}) {
  return {
    log: () => {},
    validateFile: async () => {},
    ffprobeImpl: async () => null,
    timeoutRound2PauseMs: 10,
    // Small-scale live math: the video deadline lands
    // 3100ms after the call; round 1 burns ~1000ms on
    // two timed-out attempts and round-2 resolve
    // takes ~2200ms, so the deadline is already past
    // when round 2's attempt loop starts.
    fastBudgetMs: 3000,
    videoDeadlineAt: Date.now() + 3100,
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

const round1Cands = () => [
  mkCand("stale480a", { estBytes: 5 * MB }),
  mkCand("stale480b", { estBytes: 6 * MB })
];
const round2Cands = () => [
  mkCand("fresh360a", { height: 360, estBytes: 3 * MB }),
  mkCand("fresh360b", { height: 360, estBytes: 4 * MB })
];

function slowResolve(rounds) {
  return async (videoId, deps) => {
    rounds.push(deps.resolveRound);
    if (deps.resolveRound === 2) await sleep(2200);
    return {
      candidates: deps.resolveRound === 2 ? round2Cands() : round1Cands(),
      failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0,
      round: deps.resolveRound
    };
  };
}

test("round1 all-timeout, deadline spent -> round2 attempt 1 still runs and wins", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const rounds = [];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: slowResolve(rounds),
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/stale480/.test(url)) { await sleep(500); throw netTimeout(); }
        fs.writeFileSync(d, FTYP);
      }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(rounds, [1, 2], "exactly one fresh round ran");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/stale480a",
      "https://pipedproxy.example/stale480b",
      "https://pipedproxy.example/fresh360a"
    ], "round 2 attempt 1 ran even though the video deadline was already spent");
    assert.ok(logs.some((l) => /\[ZK FastVideo\] round2 attempt=1 /.test(l)), logs.join("\n"));
    assert.ok(logs.some((l) => /\[ZK FastVideo\] winner /.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});

test("round2 all-timeout -> fails only after its attempts ran", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const rounds = [];
  try {
    const err = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: slowResolve(rounds),
      downloadRangeParallel: async (url) => {
        tried.push(url);
        if (/stale480/.test(url)) { await sleep(500); throw netTimeout(); }
        await sleep(100);
        throw netTimeout();
      }
    })).then(() => null, (e) => e);
    assert.ok(err, "round 2 all-timeout must reject");
    assert.match(err.message, /timeout/i);
    assert.equal(err.fastAllTimeout, true, "failure class comes from real attempts, not an empty loop");
    assert.deepEqual(rounds, [1, 2], "no third round");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/stale480a",
      "https://pipedproxy.example/stale480b",
      "https://pipedproxy.example/fresh360a",
      "https://pipedproxy.example/fresh360b"
    ], "both round-2 candidates were attempted before failing");
    assert.ok(logs.some((l) => /\[ZK FastVideo\] round2 attempt=1 /.test(l)), logs.join("\n"));
    assert.ok(logs.some((l) => /\[ZK FastVideo\] round2 attempt=2 /.test(l)), logs.join("\n"));
    assert.ok(logs.some((l) => /\[ZK FastVideo\] attempt 2 source=piped .* failed: /.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});
