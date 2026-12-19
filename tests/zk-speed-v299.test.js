"use strict";

// v2.9.9 speed rework tests: search racing + cache, video
// all-source racing, multi-instance racers, jitter context,
// fire-and-forget reactions, zkFca fetch timeouts, command
// caches. All network is faked through deps.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkAntiSuspend = require("../bot/login/zkAntiSuspend.js");
const zkFca = require("../scripts/cmds/assets/zkFca.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-speed-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

function httpErr(status) {
  const err = new Error(`Download failed (HTTP ${status})`);
  err.status = status;
  return err;
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);

// ---------- search racing ----------

test("search: sources race in parallel, fastest non-empty wins", async () => {
  const started = [];
  const deps = {
    pipedSearch: async () => {
      started.push("piped");
      await new Promise((r) => setTimeout(r, 120));
      return [{ id: "slowpiped01", title: "Slow Piped", time: "1:00", channel: "C", thumbnail: "" }];
    },
    invidiousSearch: async () => {
      started.push("invidious");
      await new Promise((r) => setTimeout(r, 20));
      return [{ id: "fastinv0001", title: "Fast Inv", time: "1:00", channel: "C", thumbnail: "" }];
    },
    scrapeSearch: async () => {
      started.push("scrape");
      throw httpErr(429);
    }
  };
  const t0 = Date.now();
  const results = await zkMedia.searchYouTube("speed test gaan", 6, deps);
  const elapsed = Date.now() - t0;
  assert.equal(results[0].id, "fastinv0001", "fastest source wins, not first in chain");
  assert.deepEqual(started.sort(), ["invidious", "piped", "scrape"], "all sources started in parallel");
  assert.ok(elapsed < 110, `search should finish with the fast source, took ${elapsed}ms`);
});

test("search: empty results from one source do not win the race", async () => {
  const deps = {
    pipedSearch: async () => [],
    invidiousSearch: async () => [{ id: "inv00000001", title: "T", time: "1:00", channel: "C", thumbnail: "" }],
    scrapeSearch: async () => { throw httpErr(429); }
  };
  const results = await zkMedia.searchYouTube("empty first", 6, deps);
  assert.equal(results[0].id, "inv00000001");
});

test("search cache: repeat query answers from cache, TTL expiry re-fetches", async () => {
  zkMedia.clearSearchCache();
  let calls = 0;
  let now = 1000000;
  const deps = {
    useSearchCache: true,
    now: () => now,
    pipedSearch: async () => {
      calls++;
      return [{ id: "cache000001", title: "Cached", time: "1:00", channel: "C", thumbnail: "" }];
    },
    invidiousSearch: async () => { throw httpErr(500); },
    scrapeSearch: async () => { throw httpErr(429); }
  };
  const first = await zkMedia.searchYouTube("Cache Gaan", 6, deps);
  const second = await zkMedia.searchYouTube("cache gaan", 6, deps);
  assert.equal(first[0].id, "cache000001");
  assert.equal(second[0].id, "cache000001");
  assert.equal(calls, 1, "second search served from cache (case-insensitive key)");

  now += zkMedia.SEARCH_CACHE_TTL_MS + 1;
  await zkMedia.searchYouTube("cache gaan", 6, deps);
  assert.equal(calls, 2, "expired cache entry re-fetches");
  zkMedia.clearSearchCache();
});

test("search: instances race within a source (slow instance does not block)", async () => {
  const deps = {
    pipedInstances: ["https://slow.example", "https://fast.example"],
    fetchJson: async (url) => {
      if (url.startsWith("https://slow.example")) {
        await new Promise((r) => setTimeout(r, 150));
        return { items: [{ url: "/watch?v=slow0000001", type: "stream", title: "Slow", uploaderName: "C", duration: 60 }] };
      }
      return { items: [{ url: "/watch?v=fast0000001", type: "stream", title: "Fast", uploaderName: "C", duration: 60 }] };
    }
  };
  const t0 = Date.now();
  const results = await zkMedia.searchViaPiped("gaan", 6, deps);
  assert.equal(results[0].id, "fast0000001");
  assert.ok(Date.now() - t0 < 140, "fast instance wins without waiting for the slow one");
});

// ---------- video racing ----------

test("video race: ytdl and API join the race; ytdl win skips fallback", async () => {
  const calls = { api: 0, ytdl: 0 };
  const deps = {
    pipedDownload: async () => { throw httpErr(500); },
    invidiousDownload: async () => { throw httpErr(500); },
    cobaltDownload: async () => { throw httpErr(500); },
    innertubeDownload: async () => { throw httpErr(500); },
    ytdlpDownload: async () => { throw httpErr(500); },
    resolveApi: async () => { calls.api++; return { downloadUrl: "https://cdn.example/v.mp4" }; },
    downloadFile: async () => { throw httpErr(403); },
    ytdlDownload: async (videoId, type, dest) => {
      calls.ytdl++;
      fs.writeFileSync(dest, FTYP);
      return { title: "Via YTDL Race" };
    }
  };
  const dest = tmpDest("mp4");
  try {
    const result = await zkMedia.downloadWithSources({ videoId: "abc12345678", type: "video", dest }, deps);
    assert.equal(result.source, "ytdl");
    assert.equal(result.title, "Via YTDL Race");
    assert.equal(calls.ytdl, 1, "ytdl ran once, in the race");
    assert.equal(calls.api, 1, "API racer also ran (all sources race for video)");
    assert.equal(result.timing.winner, "ytdl");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("video race: API racer can win; piped leads both races, cobalt last", async () => {
  // v2.9.67 evidence order: piped (cmf.sh proxy) first,
  // invidious direct second, cobalt last (empty tunnel).
  assert.deepEqual(zkMedia.RACE_ORDER, ["piped", "invidious", "innertube", "ytdlp", "cobalt"]);
  assert.deepEqual(zkMedia.RACE_ORDER_VIDEO, ["piped", "invidious", "innertube", "ytdl", "api", "ytdlp", "cobalt"]);

  const dest = tmpDest("mp4");
  const deps = {
    pipedDownload: async () => { throw httpErr(500); },
    invidiousDownload: async () => { throw httpErr(500); },
    cobaltDownload: async () => { throw httpErr(500); },
    innertubeDownload: async () => { throw httpErr(500); },
    ytdlpDownload: async () => { throw httpErr(500); },
    resolveApi: async () => ({ downloadUrl: "https://cdn.example/v.mp4", title: "Via API Race" }),
    downloadFile: async (url, d) => fs.writeFileSync(d, FTYP),
    ytdlDownload: async () => { throw httpErr(429); }
  };
  try {
    const result = await zkMedia.downloadWithSources({ videoId: "abc12345678", type: "video", dest }, deps);
    assert.equal(result.source, "api");
    assert.equal(result.title, "Via API Race");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("video race clocks: video total 20s, audio total 15s", async () => {
  const seen = {};
  const deps = {
    pipedDownload: async (videoId, type, dest, d) => {
      seen[type] = d.totalTimeoutMs;
      fs.writeFileSync(dest, FTYP);
      return { title: "T" };
    },
    invidiousDownload: async () => { throw httpErr(500); },
    cobaltDownload: async () => { throw httpErr(500); },
    innertubeDownload: async () => { throw httpErr(500); },
    ytdlpDownload: async () => { throw httpErr(500); },
    resolveApi: async () => { throw httpErr(500); },
    ytdlDownload: async () => { throw httpErr(500); }
  };
  const vDest = tmpDest("mp4");
  const aDest = tmpDest("mp3");
  try {
    await zkMedia.downloadWithSources({ videoId: "abc12345678", type: "video", dest: vDest }, deps);
    await zkMedia.downloadWithSources({ videoId: "abc12345678", type: "audio", dest: aDest }, deps);
    assert.equal(seen.video, 20000);
    assert.equal(seen.audio, 15000);
  } finally {
    fs.rmSync(vDest, { force: true });
    fs.rmSync(aDest, { force: true });
  }
});

test("racePiped: walks to the next instance when the first 500s", async () => {
  const dest = tmpDest("mp4");
  const tried = [];
  const deps = {
    pipedInstances: ["https://bad.example", "https://good.example"],
    fetchJson: async (url) => {
      tried.push(url);
      if (url.startsWith("https://bad.example")) throw httpErr(500);
      return {
        title: "Good Video",
        audioStreams: [],
        videoStreams: [{ url: "https://cdn.example/v.mp4", itag: 18, mimeType: "video/mp4", videoOnly: false }]
      };
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, FTYP)
  };
  try {
    const result = await zkMedia.racePiped("abc12345678", "video", dest, deps);
    assert.equal(result.instance, "https://good.example");
    assert.equal(result.title, "Good Video");
    assert.equal(tried.length, 2, "both instances attempted inside the race");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("raceYtdl: PO-token-free rotation, best muxed candidate downloads", async () => {
  const dest = tmpDest("mp4");
  const tried = [];
  const deps = {
    ytdlImpl: {
      getInfo: async (id, opts) => {
        tried.push(opts.playerClients.join("+"));
        return {
          videoDetails: { title: "YTDL Video" },
          formats: [
            { itag: 18, url: "https://cdn.example/18.mp4", hasVideo: true, hasAudio: true, height: 360, mimeType: "video/mp4" },
            { itag: 137, url: "https://cdn.example/137.mp4", hasVideo: true, hasAudio: false, height: 1080 }
          ]
        };
      }
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, FTYP),
    sleep: async () => {}
  };
  try {
    const result = await zkMedia.raceYtdl("abc12345678", "video", dest, deps);
    assert.equal(result.title, "YTDL Video");
    assert.deepEqual(tried, ["ANDROID_VR+TV"]);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- jitter context ----------

test("jitter: fast commands skip via ALS context, slow commands keep 0-150", async () => {
  assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999), 150, "no context: default jitter");
  await zkAntiSuspend.runWithCommand("uptime", async () => {
    assert.equal(zkAntiSuspend.currentCommand(), "uptime");
    assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999), 0, "fast command: no jitter");
  });
  await zkAntiSuspend.runWithCommand("sing", async () => {
    assert.equal(zkAntiSuspend.humanJitterMs({}, () => 0.999999), 150, "slow command: jitter kept");
  });
  assert.equal(zkAntiSuspend.currentCommand(), null, "context cleared after run");
  assert.equal(zkAntiSuspend.isSlowCommand("video"), true);
  assert.equal(zkAntiSuspend.isSlowCommand("uptime"), false);
  assert.equal(zkAntiSuspend.isFastCommand("calc"), true);
});

test("jitter: concurrent command contexts do not leak", async () => {
  const seen = {};
  await Promise.all([
    zkAntiSuspend.runWithCommand("ping", async () => {
      await new Promise((r) => setTimeout(r, 20));
      seen.ping = zkAntiSuspend.humanJitterMs({}, () => 0.999999);
    }),
    zkAntiSuspend.runWithCommand("gpt", async () => {
      await new Promise((r) => setTimeout(r, 5));
      seen.gpt = zkAntiSuspend.humanJitterMs({}, () => 0.999999);
    })
  ]);
  assert.equal(seen.ping, 0);
  assert.equal(seen.gpt, 150);
});

// ---------- reactions: fire-and-forget ----------

test("withReactionFeedback: work starts before the hourglass reaction resolves", async () => {
  const order = [];
  const message = {
    reaction: async (emoji) => {
      order.push(`reaction-start:${emoji}`);
      await new Promise((r) => setTimeout(r, 60));
      order.push(`reaction-done:${emoji}`);
    }
  };
  const result = await zkFca.withReactionFeedback({ message, api: {}, event: { messageID: "m1" } }, async () => {
    order.push("work");
    return "done";
  });
  assert.equal(result, "done");
  assert.equal(order[0], "reaction-start:⏳");
  assert.equal(order[1], "work", "work must not wait for the reaction call");
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(order.includes("reaction-done:✅"), "success reaction still delivered");
});

// ---------- zkFca fetch timeouts ----------

test("zkFca httpGetJson: hung socket aborts at the timeout", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) =>
    new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason || new Error("aborted")), { once: true });
    });
  try {
    const t0 = Date.now();
    await assert.rejects(zkFca.httpGetJson("https://hung.example/api", null, { timeoutMs: 60 }));
    assert.ok(Date.now() - t0 < 1000, "timeout must abort the hung fetch");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("zkFca httpGetJson: caller signal still aborts", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) =>
    new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason || new Error("aborted")), { once: true });
    });
  try {
    const controller = new AbortController();
    const pending = zkFca.httpGetJson("https://hung.example/api", null, { timeoutMs: 60000, signal: controller.signal });
    setTimeout(() => controller.abort(new Error("caller abort")), 30);
    await assert.rejects(pending, /caller abort/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------- command caches ----------

test("weather: geocode cached per city, forecast cached 10min", async () => {
  const weather = require("../scripts/cmds/weather.js");
  weather._test.geocodeCache.clear();
  weather._test.forecastCache.clear();
  let geoCalls = 0;
  let fcCalls = 0;
  let now = 5000000;
  const deps = {
    useCache: true,
    now: () => now,
    httpGetJson: async (url) => {
      if (url.includes("geocoding")) {
        geoCalls++;
        return { results: [{ name: "Dhaka", latitude: 23.8, longitude: 90.4, timezone: "Asia/Dhaka" }] };
      }
      fcCalls++;
      return { current: {}, daily: {} };
    }
  };
  await weather._test.fetchWeather("Dhaka", deps);
  await weather._test.fetchWeather("dhaka", deps);
  assert.equal(geoCalls, 1, "geocode served from cache on repeat");
  assert.equal(fcCalls, 1, "forecast served from cache within 10min");
  now += 11 * 60 * 1000;
  await weather._test.fetchWeather("Dhaka", deps);
  assert.equal(geoCalls, 1, "geocode still cached after 11min");
  assert.equal(fcCalls, 2, "forecast re-fetched after TTL");
});

test("define: per-word cache avoids repeat API calls", async () => {
  const define = require("../scripts/cmds/define.js");
  let calls = 0;
  const deps = {
    useCache: true,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify([{ word: "brave", meanings: [] }]), { status: 200, headers: { "content-type": "application/json" } });
    }
  };
  const first = await define._test.lookupWord("brave", deps);
  const second = await define._test.lookupWord("brave", deps);
  assert.equal(first.word, "brave");
  assert.equal(second.word, "brave");
  assert.equal(calls, 1);
});

test("lyrics: track + free-text searches run in parallel, cache hits skip network", async () => {
  const lyrics = require("../scripts/cmds/lyrics.js");
  // searchLyrics is internal; exercise it through the module's
  // onStart path with a fake message and stubbed zkFca? The
  // module binds httpGetJson at require time, so test the
  // parallel behaviour via global fetch stubbing instead.
  const originalFetch = globalThis.fetch;
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 30));
    inFlight--;
    const isTrack = String(url).includes("track_name");
    const body = isTrack
      ? [{ trackName: "Imagine", artistName: "John Lennon", plainLyrics: "Imagine all the people", instrumental: false }]
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const replies = [];
    const message = { reply: async (m) => { replies.push(m); return { messageID: "x" }; } };
    await lyrics.onStart({ args: ["Imagine", "-", "John", "Lennon"], message });
    assert.equal(replies.length, 1);
    assert.ok(maxInFlight >= 2, `both searches overlapped (maxInFlight=${maxInFlight})`);
    const callsAfterFirst = calls;
    await lyrics.onStart({ args: ["Imagine", "-", "John", "Lennon"], message });
    assert.equal(calls, callsAfterFirst, "second identical search served from cache");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
