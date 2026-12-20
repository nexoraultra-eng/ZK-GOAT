"use strict";

// v2.9.70 media round. Ohio evidence 2026-12-20
// 10:27-10:29 +06: sing search all-timeout at 10:27:13
// (piped/invidious/scrape, dnsMode=system), then ytb
// search piped cmf OK 807ms at 10:27:38 — Ohio egress
// blackholes intermittently for tens of seconds. Video
// round 2 refreshed instances ENOTFOUND, download all
// timeout. VM evidence (zk-bot-media-api-evidence-
// 2026-12-20.md): only pipedapi.cmf.sh and
// yt.chocolatemoo53.com pass search+resolve+bytes;
// ducks.party/private.coffee search-only;
// cobaltapi.cjs.nz keyless with real tunnel bytes;
// Innertube VISIONOS search ~1.1s. Fixes: evidence-
// ordered two-round search (cmf -> innertube ->
// chocolatemoo -> piped search-only -> scrape, round 2
// after 3s + DNS flush on all-timeout), cmf-only Piped
// streams with next-itag retry, chocolatemoo
// local-proxy preference (darkness direct-only,
// env-overridable proxy-broken set), cobalt cjs.nz
// first + mandatory byte-verify, DNS DoH-rescue race,
// fresh-socket retry on JSON GETs, 30-min ENOTFOUND
// cooldown with skip logging + discovered-below-proven
// ranking, 5s whole-download pause on all-timeout.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("os");
const path = require("path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);

function tmpDest(ext = "bin") {
  return path.join(os.tmpdir(), `zk-v2970-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

function timeoutErr() {
  const err = new Error("fetch failed");
  err.cause = Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
  return err;
}

function mediaMessage(events) {
  return {
    reply: async (form) => {
      events.push(form);
      return { messageID: `m${events.length}` };
    },
    reaction: async () => {},
    unsend: async () => {}
  };
}

test("constants: v2.9.70 caps, pools and pauses", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.SEARCH_SOURCE_CAP_MS, 5000); // v2.9.72 spec change: 5000+2000+5000=12000 total
  assert.equal(zkMedia.SEARCH_ROUND2_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND2_DELAY_MS, 2000);
  assert.equal(zkMedia.ALL_TIMEOUT_DOWNLOAD_PAUSE_MS, 5000);
  assert.equal(zkMedia.FRESH_SOCKET_RETRY_DELAY_MS, 1500);
  assert.equal(zkMedia.INSTANCE_DNS_FAIL_COOLDOWN_MS, 30 * 60 * 1000);
  assert.deepEqual(zkMedia.PIPED_STREAM_INSTANCES, ["https://pipedapi.cmf.sh"]);
  assert.deepEqual(zkMedia.INVIDIOUS_INSTANCES, [
    "https://yt.chocolatemoo53.com",
    "https://invidious.darkness.services"
  ]);
  assert.deepEqual(zkMedia.COBALT_INSTANCES, [
    "https://cobaltapi.cjs.nz",
    "https://api.cobalt.liubquanti.click"
  ]);
  assert.deepEqual(zkMedia.pipedStreamPool({}), ["https://pipedapi.cmf.sh"]);
  assert.deepEqual(zkMedia.pipedStreamPool({ pipedInstances: ["https://x.example"] }), ["https://x.example"]);
  assert.deepEqual(zkMedia.pipedSearchOnlyPool({}), [
    "https://pipedapi.ducks.party",
    "https://api.piped.private.coffee"
  ]);
});

// ---------- search rounds ----------

test("search: round 1 all-timeout flushes DNS and round 2 wins", async () => {
  zkMedia.clearSearchCache();
  let pipedCalls = 0;
  let flushed = 0;
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(" ")); };
  try {
    const results = await zkMedia.searchYouTube("saiyara", 6, {
      searchCapMs: 200,
      searchRound2DelayMs: 30,
      clearDnsCache: () => { flushed++; },
      pipedSearch: async () => {
        pipedCalls++;
        if (pipedCalls === 1) throw timeoutErr();
        return [{ id: "round2win01", title: "Round2", time: "3:00", channel: "C", thumbnail: "" }];
      },
      innertubeSearch: async () => { throw timeoutErr(); },
      invidiousSearch: async () => { throw timeoutErr(); },
      scrapeSearch: async () => { throw timeoutErr(); }
    });
    assert.equal(results[0].id, "round2win01");
    assert.equal(pipedCalls, 2, "round 2 re-asked piped");
    assert.equal(flushed, 1, "DNS cache flushed between rounds");
    assert.ok(lines.some((l) => /search round=1 all-network-timeout/.test(l)), "round-2 pause logged");
    assert.ok(lines.some((l) => /search winner=piped searchMs=\d+ results=1 round=2/.test(l)), "winner logged with round");
  } finally {
    console.log = originalLog;
  }
});

test("search: mixed failures never trigger round 2", async () => {
  let calls = 0;
  await assert.rejects(
    zkMedia.searchYouTube("gaan", 6, {
      searchCapMs: 200,
      searchRound2DelayMs: 10,
      pipedSearch: async () => { calls++; throw timeoutErr(); },
      innertubeSearch: async () => { const e = new Error("HTTP 403"); e.status = 403; throw e; },
      invidiousSearch: async () => { throw timeoutErr(); },
      scrapeSearch: async () => { throw timeoutErr(); }
    }),
    (err) => {
      // User-facing labels stay the three classic lines:
      // innertube+scrape group as "YouTube direct".
      assert.deepEqual(err.failures.map((f) => f.label), ["Piped server", "Invidious server", "YouTube direct"]);
      return true;
    }
  );
  assert.equal(calls, 1, "no round 2 on mixed failure classes");
});

test("search: innertube source wins when piped times out", async () => {
  const results = await zkMedia.searchYouTube("gaan", 6, {
    searchCapMs: 300,
    pipedSearch: async () => { throw timeoutErr(); },
    innertubeSearch: async () => [{ id: "inner000001", title: "Inner", time: "2:00", channel: "C", thumbnail: "" }],
    invidiousSearch: async () => { throw timeoutErr(); },
    scrapeSearch: async () => { throw timeoutErr(); }
  });
  assert.equal(results[0].id, "inner000001");
});

// ---------- innertube search parse ----------

test("parseInnertubeSearchItems: youtubei.js Video shape", () => {
  const data = {
    results: [
      {
        id: "BSJa1UytM8w",
        title: { text: "Saiyaara Title Track" },
        duration: { text: "6:11", seconds: 371 },
        author: { name: "Tanishk Bagchi" },
        thumbnails: [{ url: "https://i.ytimg.com/vi/BSJa1UytM8w/default.jpg" }, { url: "https://i.ytimg.com/vi/BSJa1UytM8w/hqdefault.jpg" }]
      },
      { id: "BSJa1UytM8w", title: { text: "dupe" }, duration: { text: "6:11", seconds: 371 }, author: { name: "X" } },
      { title: { text: "no id" } }
    ]
  };
  const results = zkMedia.parseInnertubeSearchItems(data, 6);
  assert.equal(results.length, 1, "dupes and id-less items dropped");
  assert.deepEqual(results[0], {
    id: "BSJa1UytM8w",
    title: "Saiyaara Title Track",
    time: "6:11",
    channel: "Tanishk Bagchi",
    thumbnail: "https://i.ytimg.com/vi/BSJa1UytM8w/hqdefault.jpg"
  });
});

test("parseInnertubeSearchItems: raw videoRenderer JSON", () => {
  const data = {
    contents: {
      sectionListRenderer: {
        contents: [{
          itemSectionRenderer: {
            contents: [{
              videoRenderer: {
                videoId: "ge4M2dVBgTw",
                title: { runs: [{ text: "Saiyaara (Lyrics)" }] },
                lengthText: { simpleText: "5:02" },
                ownerText: { runs: [{ text: "Lyrics Channel" }] },
                thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/ge4M2dVBgTw/hqdefault.jpg" }] }
              }
            }]
          }
        }]
      }
    }
  };
  const results = zkMedia.parseInnertubeSearchItems(data, 6);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "ge4M2dVBgTw");
  assert.equal(results[0].title, "Saiyaara (Lyrics)");
  assert.equal(results[0].time, "5:02");
  assert.equal(results[0].channel, "Lyrics Channel");
});

test("searchViaInnertube: VISIONOS client search parsed, empty rejects", async () => {
  const seen = [];
  const client = {
    search: async (q, opts) => {
      seen.push([q, opts]);
      return { results: [{ id: "abc12345678", title: { text: "T" }, duration: { seconds: 65 }, author: { name: "Ch" } }] };
    }
  };
  const results = await zkMedia.searchViaInnertube("saiyara", 6, { innertubeClient: client, searchTimeoutMs: 1000 });
  assert.equal(results[0].time, "1:05", "seconds formatted when no text");
  assert.equal(seen[0][1].type, "video");
  await assert.rejects(
    zkMedia.searchViaInnertube("x", 6, { innertubeClient: { search: async () => ({ results: [] }) }, searchTimeoutMs: 1000 }),
    /No suitable format found/
  );
});

// ---------- piped cmf-only + itag retry ----------

test("downloadViaPiped: stalled first itag retries next-best itag once", async () => {
  const dest = tmpDest("m4a");
  const tried = [];
  const deps = {
    pipedInstances: ["https://pipedapi.cmf.sh"],
    fetchJson: async () => ({
      title: "Song",
      audioStreams: [
        { itag: 140, url: "https://cdn.example/itag140.m4a", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 130000 },
        { itag: 139, url: "https://cdn.example/itag139.m4a", mimeType: "audio/mp4", codec: "mp4a.40.5", bitrate: 50000 }
      ],
      videoStreams: []
    }),
    downloadFile: async (url, d) => {
      tried.push(url);
      if (url.includes("itag140")) throw new Error("Download timeout");
      fs.writeFileSync(d, FTYP);
    }
  };
  try {
    const result = await zkMedia.downloadViaPiped("abc12345678", "audio", dest, deps);
    assert.equal(result.instance, "https://pipedapi.cmf.sh");
    assert.deepEqual(tried, ["https://cdn.example/itag140.m4a", "https://cdn.example/itag139.m4a"]);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("racePiped: stalled first itag retries next-best itag once", async () => {
  const dest = tmpDest("m4a");
  const tried = [];
  const deps = {
    pipedInstances: ["https://pipedapi.cmf.sh"],
    fetchJson: async () => ({
      title: "Song",
      audioStreams: [
        { itag: 140, url: "https://cdn.example/itag140.m4a", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 130000 },
        { itag: 139, url: "https://cdn.example/itag139.m4a", mimeType: "audio/mp4", codec: "mp4a.40.5", bitrate: 50000 }
      ],
      videoStreams: []
    }),
    downloadFile: async (url, d) => {
      tried.push(url);
      if (url.includes("itag140")) throw new Error("Download stalled");
      fs.writeFileSync(d, FTYP);
    }
  };
  try {
    const result = await zkMedia.racePiped("abc12345678", "audio", dest, deps);
    assert.equal(result.instance, "https://pipedapi.cmf.sh");
    assert.equal(tried.length, 2, "second itag attempted after the stall");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("probeCandidate: stalled audio probe rescues via alt itag", async () => {
  const candidate = {
    source: "piped", kind: "pair", height: 480,
    videoUrl: "https://cdn.example/v.mp4", audioUrl: "https://cdn.example/a140.m4a",
    altAudioUrl: "https://cdn.example/a139.m4a", altAudioProbeUrl: "https://cdn.example/a139.m4a",
    probeUrl: "https://cdn.example/v.mp4", audioProbeUrl: "https://cdn.example/a140.m4a",
    videoEstBytes: 1000000, audioEstBytes: 200000, estBytes: 1200000
  };
  const probed = await zkMedia.probeCandidate(candidate, {
    probeRangeUrl: async (url) => {
      if (url.includes("a140")) return { ok: false, mbps: 0, error: new Error("Probe timeout"), totalBytes: 0 };
      return { ok: true, mbps: 2, totalBytes: 5000000, firstChunk: Buffer.alloc(8), rangeSupported: true };
    }
  }, { probeTimeoutMs: 2000 });
  assert.equal(probed.probe.ok, true, "alt itag rescued the pair");
  assert.equal(probed.probe.audioItagRetry, true);
  assert.equal(candidate.audioUrl, "https://cdn.example/a139.m4a", "audio URL swapped to the alt itag");
});

// ---------- invidious proxy preference ----------

const INV_DATA = {
  title: "Video",
  lengthSeconds: 200,
  formatStreams: [{ itag: "18", url: "https://gv.example/muxed18", type: "video/mp4", resolution: "360p", bitrate: 400000 }],
  adaptiveFormats: [
    { itag: "136", url: "https://gv.example/v720", type: 'video/mp4; codecs="avc1.4d401f"', qualityLabel: "720p", bitrate: 2000000 },
    { itag: "135", url: "https://gv.example/v480", type: 'video/mp4; codecs="avc1.4d401e"', qualityLabel: "480p", bitrate: 1000000 },
    { itag: "140", url: "https://gv.example/a140", type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000 },
    { itag: "139", url: "https://gv.example/a139", type: 'audio/mp4; codecs="mp4a.40.5"', bitrate: 50000 }
  ]
};

test("buildInvidiousFastCandidates: chocolatemoo proxy leads, darkness direct-only", () => {
  const choco = zkMedia.buildInvidiousFastCandidates(INV_DATA, "https://yt.chocolatemoo53.com", "vid12345678");
  assert.equal(choco[0].urlKind, "proxy", "chocolatemoo local-proxy candidate first");
  assert.match(choco[0].url, /latest_version\?id=vid12345678&itag=18&local=true/);
  const chocoPair = choco.find((c) => c.kind === "pair");
  assert.equal(chocoPair.urlKind, "proxy", "proxied pair leads the direct pair");
  assert.match(chocoPair.altAudioUrl, /itag=139&local=true/, "alt audio itag proxied too");

  const dark = zkMedia.buildInvidiousFastCandidates(INV_DATA, "https://invidious.darkness.services", "vid12345678");
  assert.ok(dark.every((c) => c.urlKind !== "proxy"), "darkness never offers local-proxy candidates");
  assert.ok(dark.some((c) => c.kind === "pair" && c.altAudioUrl === "https://gv.example/a139"), "darkness pair carries direct alt audio");
});

test("kindRankOf: invidious proxy-first per instance, env override flips darkness", () => {
  const proxyCand = { source: "invidious", urlKind: "proxy", instance: "https://yt.chocolatemoo53.com" };
  const directCand = { source: "invidious", urlKind: "direct", instance: "https://yt.chocolatemoo53.com" };
  assert.ok(zkMedia.kindRankOf(proxyCand) < zkMedia.kindRankOf(directCand), "chocolatemoo proxy ranks first");
  const darkProxy = { source: "invidious", urlKind: "proxy", instance: "https://invidious.darkness.services" };
  const darkDirect = { source: "invidious", urlKind: "direct", instance: "https://invidious.darkness.services" };
  assert.ok(zkMedia.kindRankOf(darkDirect) < zkMedia.kindRankOf(darkProxy), "darkness direct ranks first");

  const prev = process.env.ZK_INVIDIOUS_PROXY_BROKEN_HOSTS;
  process.env.ZK_INVIDIOUS_PROXY_BROKEN_HOSTS = "";
  try {
    assert.equal(zkMedia.invidiousLocalProxyEnabled("https://invidious.darkness.services"), true, "empty env re-enables every proxy");
  } finally {
    if (prev === undefined) delete process.env.ZK_INVIDIOUS_PROXY_BROKEN_HOSTS;
    else process.env.ZK_INVIDIOUS_PROXY_BROKEN_HOSTS = prev;
  }
});

// ---------- DNS DoH rescue ----------

test("DNS race: system ENOTFOUND waits for the DoH rescue (dnsMode=doh)", async () => {
  zkWeb.clearDohCache();
  const startedAt = Date.now();
  const result = await zkWeb.resolveHostAddresses("rescue.example", {
    dohTimeoutMs: 1500,
    fetchImpl: async () => {
      await new Promise((r) => setTimeout(r, 120));
      return { ok: true, status: 200, json: async () => ({ Status: 0, Answer: [{ type: 1, data: "203.0.113.21" }] }) };
    },
    systemLookup: async () => {
      const err = new Error("getaddrinfo ENOTFOUND rescue.example");
      err.code = "ENOTFOUND";
      throw err;
    }
  });
  assert.equal(result.mode, "doh", "DoH rescued the system ENOTFOUND");
  assert.equal(result.addresses[0].address, "203.0.113.21");
  assert.equal(zkWeb.getDnsMode("rescue.example"), "doh");
  assert.ok(Date.now() - startedAt >= 100, "race waited for the pending DoH instead of failing fast");
});

test("DNS race: both paths failing settles empty only after DoH settles", async () => {
  zkWeb.clearDohCache();
  const startedAt = Date.now();
  const result = await zkWeb.resolveHostAddresses("bothfail.example", {
    dohTimeoutMs: 300,
    fetchImpl: async () => {
      await new Promise((r) => setTimeout(r, 150));
      return { ok: true, status: 200, json: async () => ({ Status: 3 }) };
    },
    systemLookup: async () => {
      const err = new Error("getaddrinfo ENOTFOUND bothfail.example");
      err.code = "ENOTFOUND";
      throw err;
    }
  });
  assert.deepEqual(result.addresses, []);
  assert.ok(Date.now() - startedAt >= 140, "failure waited for the DoH settle, not the instant system error");
});

// ---------- fresh-socket retry ----------

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(payload)
  };
}

test("fetchJson: ECONNRESET retries once on a fresh socket", async () => {
  const dispatchers = [];
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls++;
    dispatchers.push(init.dispatcher || null);
    if (calls === 1) {
      const err = new Error("fetch failed");
      err.cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
      throw err;
    }
    return jsonResponse({ ok: 1 });
  };
  const data = await zkMedia.fetchJson("https://api.example/x", {
    timeoutMs: 2000, fetchImpl, freshSocketRetryDelayMs: 10
  });
  assert.deepEqual(data, { ok: 1 });
  assert.equal(calls, 2, "exactly one retry");
  assert.notEqual(dispatchers[1], dispatchers[0], "retry rode a fresh dispatcher");
});

test("fetchJson: HTTP answers and POSTs never fresh-socket retry; retry=1 marks final failure", async () => {
  let calls500 = 0;
  await assert.rejects(
    zkMedia.fetchJson("https://api.example/x", {
      timeoutMs: 2000,
      freshSocketRetryDelayMs: 10,
      fetchImpl: async () => { calls500++; return { ok: false, status: 500, headers: { get: () => null }, text: async () => "{}" }; }
    }),
    /HTTP 500/
  );
  assert.equal(calls500, 1, "HTTP 500 is an answer, not a connect failure");

  let postCalls = 0;
  await assert.rejects(
    zkMedia.fetchJson("https://api.example/x", {
      method: "POST", body: {}, timeoutMs: 2000, freshSocketRetryDelayMs: 10,
      fetchImpl: async () => { postCalls++; throw timeoutErr(); }
    })
  );
  assert.equal(postCalls, 1, "POST never retries");

  const err = await zkMedia.fetchJson("https://api.example/x", {
    timeoutMs: 2000, freshSocketRetryDelayMs: 10,
    fetchImpl: async () => { throw timeoutErr(); }
  }).then(() => null, (e) => e);
  assert.equal(err.freshSocketRetry, 1, "final failure records the spent retry");
  assert.match(zkMedia.networkErrorCode(err), /ETIMEDOUT/);
});

// ---------- instance health ----------

test("orderInstances: ENOTFOUND cooldown skip logged once per round; discovered below proven", () => {
  const health = new Map();
  const now = 1000000;
  const deps = { instanceHealth: health, now: () => now };
  const dnsErr = new Error("fetch failed");
  dnsErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND dead.example"), { code: "ENOTFOUND" });
  zkMedia.recordInstanceResult("invidious", "https://dead.example", false, 100, deps, dnsErr);
  assert.equal(health.get("invidious:https://dead.example").failUntil, now + 30 * 60 * 1000);

  const lines = [];
  const skipSeen = new Set();
  const pool = ["https://dead.example", "https://discovered.example", "https://yt.chocolatemoo53.com"];
  const ordered = zkMedia.orderInstances("invidious", pool, {
    instanceHealth: health, now: () => now + 1000, cooldownSkipSeen: skipSeen, log: (l) => lines.push(l)
  });
  assert.deepEqual(ordered, ["https://yt.chocolatemoo53.com", "https://discovered.example"],
    "cooling host skipped; proven default ahead of unproven discovered");
  assert.equal(lines.filter((l) => /cooldown skip/.test(l)).length, 1, "skip logged once");
  zkMedia.orderInstances("invidious", pool, {
    instanceHealth: health, now: () => now + 2000, cooldownSkipSeen: skipSeen, log: (l) => lines.push(l)
  });
  assert.equal(lines.filter((l) => /cooldown skip/.test(l)).length, 1, "same round never logs the skip twice");

  // A discovered instance that earns a success outranks
  // an unproven one.
  zkMedia.recordInstanceResult("invidious", "https://discovered.example", true, 900, deps);
  const ordered2 = zkMedia.orderInstances("invidious",
    ["https://new.example", "https://discovered.example"],
    { instanceHealth: health, now: () => now + 3000 });
  assert.equal(ordered2[0], "https://discovered.example", "proven-by-success discovered instance leads");
});

// ---------- download pause-retry ----------

test("fetchAndSend: all-timeout failure pauses 5s (logged) inside the raised budget", async () => {
  const events = [];
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(" ")); };
  let calls = 0;
  try {
    const result = await zkMedia.fetchAndSend(
      { type: "audio", videoId: "abc12345678", title: "Gaan", message: mediaMessage(events), event: { messageID: "u1" }, searchMs: 0 },
      {
        singTotalBudgetMs: 30000,
        singRetryTotalBudgetMs: 45000,
        downloadWithSources: async ({ dest }) => {
          calls++;
          if (calls === 1) {
            const err = new Error("All download sources failed");
            err.failures = [
              { source: "piped", label: "Piped server", reason: "network timeout (ETIMEDOUT)" },
              { source: "invidious", label: "Invidious server", reason: "network timeout" }
            ];
            throw err;
          }
          fs.writeFileSync(dest, MP3);
          return { title: "Gaan", sendPath: dest, audioAsVideo: false, source: "piped", timing: { totalMs: 5, raceMs: 5 } };
        }
      }
    );
    assert.equal(result.source, "piped");
    assert.equal(calls, 2, "one whole-download retry after the pause");
    assert.ok(lines.some((l) => /retry=1 afterMs=5000/.test(l)), "5s pause logged");
  } finally {
    console.log = originalLog;
  }
});
