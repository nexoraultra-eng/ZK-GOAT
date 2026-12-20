"use strict";

// v2.9.82 (part 1: video timeout fix). Ohio live
// 2026-12-20 16:33-16:34 +06: ytb -v pick 3 -> the
// piped proxy-only round worked (direct dropped),
// but the proxy download hit a network timeout at
// 16:34:15, then every route timed out and the
// fail react landed 16:34:34. Only attempt 1 ran:
// attempt 1's deadline could eat the round budget,
// and an all-timeout round had no fresh round.
// Fixes: a download network timeout (not a 403)
// moves to the next ranked proxy candidate on a
// fresh socket (timeout-retry), each attempt
// reserves a minimum slice for later attempts, and
// an all-timeout round 1 earns ONE fresh round
// after a 5s pause (timeout-round2, proxy-only
// discipline preserved). The 403 re-order and
// all-403 round 2 are unchanged.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MB = 1048576;
const tmpDest = (ext = "mp4") =>
  path.join(os.tmpdir(), `zk-v2982-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
const http403 = () => {
  const err = new Error("HTTP 403");
  err.status = 403;
  return err;
};
const netTimeout = () => new Error("Download timeout");

test("constants: v2.9.82", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
});

test("isDownloadTimeoutError: timeout class only, never HTTP refusals", () => {
  assert.equal(zkMedia.isDownloadTimeoutError(new Error("Download timeout")), true);
  const zkTimeout = new Error("Fast candidate attempt timed out");
  zkTimeout.code = "ZK_TIMEOUT";
  assert.equal(zkMedia.isDownloadTimeoutError(zkTimeout), true);
  const etimedout = new Error("connect ETIMEDOUT 1.2.3.4:443");
  etimedout.code = "ETIMEDOUT";
  assert.equal(zkMedia.isDownloadTimeoutError(etimedout), true);
  assert.equal(zkMedia.isDownloadTimeoutError(http403()), false, "403 keeps its own path");
  assert.equal(zkMedia.isDownloadTimeoutError(new Error("Downloaded file was empty")), false);
  assert.equal(zkMedia.isDownloadTimeoutError(null), false);
});

function fastDeps(over = {}) {
  return {
    log: () => {},
    validateFile: async () => {},
    ffprobeImpl: async () => null,
    timeoutRound2PauseMs: 1,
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

test("timeout on attempt 1 -> attempt 2 tried on a fresh socket", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const dispatchers = [];
  let freshCalls = 0;
  const candidates = [
    mkCand("proxy480a", { estBytes: 5 * MB }),
    mkCand("proxy480b", { estBytes: 6 * MB })
  ];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      freshDispatcher: () => ({ fresh: ++freshCalls }),
      fastResolveCandidates: async () => ({
        candidates, failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
      }),
      downloadRangeParallel: async (url, d, maxSize, deps, opts) => {
        tried.push(url);
        dispatchers.push(opts.dispatcher || null);
        if (/proxy480a/.test(url)) throw netTimeout();
        fs.writeFileSync(d, FTYP);
      }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/proxy480a",
      "https://pipedproxy.example/proxy480b"
    ], "attempt 2 ran after attempt 1 timed out");
    assert.ok(logs.some((l) => /\[ZK FastVideo\] timeout-retry attempt=2 /.test(l)), logs.join("\n"));
    assert.equal(dispatchers[0], null, "attempt 1 uses the pooled dispatcher");
    assert.deepEqual(dispatchers[1], { fresh: 1 }, "attempt 2 rides a fresh dispatcher");
    assert.ok(!logs.some((l) => /timeout-round2/.test(l)), "no round 2 when attempt 2 wins");
  } finally { fs.rmSync(dest, { force: true }); }
});

test("all candidates timeout -> ONE fresh timeout-round2 after the pause", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const rounds = [];
  const round1 = [
    mkCand("stale480a", { estBytes: 5 * MB }),
    mkCand("stale480b", { estBytes: 6 * MB })
  ];
  const round2 = [
    mkCand("fresh360", { height: 360, estBytes: 3 * MB }),
    mkCand("inv360", {
      source: "invidious", label: "Invidious server", height: 360, estBytes: 3 * MB,
      url: "https://cdn.example/inv360", probeUrl: "https://cdn.example/inv360", urlKind: "direct"
    })
  ];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: async (videoId, deps) => {
        rounds.push(deps.resolveRound);
        return {
          candidates: deps.resolveRound === 2 ? round2 : round1,
          failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0,
          round: deps.resolveRound
        };
      },
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/stale480/.test(url)) throw netTimeout();
        fs.writeFileSync(d, FTYP);
      }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(rounds, [1, 2], "exactly one fresh round ran");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/stale480a",
      "https://pipedproxy.example/stale480b",
      "https://pipedproxy.example/fresh360"
    ], "both round-1 candidates tried, then the fresh round-2 proxy (direct dropped: proxy-only preserved)");
    assert.equal(logs.filter((l) => /\[ZK FastVideo\] timeout-round2/.test(l)).length, 1, logs.join("\n"));
    assert.ok(logs.some((l) => /timeout-retry attempt=2 /.test(l)), logs.join("\n"));
    assert.ok(logs.some((l) => /proxy-only round=2 droppedDirect=1/.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});

test("403 path unchanged: no timeout-retry, all-403 round 2 as before", async () => {
  const dest = tmpDest();
  const logs = [];
  const tried = [];
  const roundDeps = [];
  const round1 = [mkCand("stale480")];
  const round2 = [mkCand("fresh360", { height: 360 })];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
      log: (line) => logs.push(line),
      fastResolveCandidates: async (videoId, deps) => {
        roundDeps.push({ round: deps.resolveRound, all403Round2: deps.all403Round2 === true });
        return {
          candidates: deps.resolveRound === 2 ? round2 : round1,
          failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0,
          round: deps.resolveRound
        };
      },
      downloadRangeParallel: async (url, d) => {
        tried.push(url);
        if (/stale480/.test(url)) throw http403();
        fs.writeFileSync(d, FTYP);
      }
    }));
    assert.equal(result.source, "piped");
    assert.deepEqual(tried, [
      "https://pipedproxy.example/stale480",
      "https://pipedproxy.example/fresh360"
    ]);
    assert.deepEqual(roundDeps, [
      { round: 1, all403Round2: false },
      { round: 2, all403Round2: true }
    ], "403 still earns the all-403 round 2");
    assert.ok(!logs.some((l) => /timeout-retry|timeout-round2/.test(l)), logs.join("\n"));
  } finally { fs.rmSync(dest, { force: true }); }
});

test("mixed 403 + timeout: no timeout-round2 (not all-timeout)", async () => {
  const dest = tmpDest();
  const logs = [];
  const rounds = [];
  const candidates = [
    mkCand("proxy480a", { estBytes: 5 * MB }),
    mkCand("proxy480b", { estBytes: 6 * MB })
  ];
  try {
    await assert.rejects(
      zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps({
        log: (line) => logs.push(line),
        fastResolveCandidates: async (videoId, deps) => {
          rounds.push(deps.resolveRound);
          return {
            candidates, failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0,
            round: deps.resolveRound
          };
        },
        downloadRangeParallel: async (url) => {
          if (/proxy480a/.test(url)) throw http403();
          throw netTimeout();
        }
      })),
      /timeout/i
    );
    assert.deepEqual(rounds, [1], "mixed failures do not earn a fresh round");
    assert.ok(!logs.some((l) => /timeout-round2/.test(l)), logs.join("\n"));
    assert.ok(!logs.some((l) => /timeout-retry/.test(l)), "403 on attempt 1 is not a timeout-retry");
  } finally { fs.rmSync(dest, { force: true }); }
});
