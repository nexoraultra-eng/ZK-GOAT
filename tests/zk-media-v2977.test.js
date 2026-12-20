"use strict";

// v2.9.77 speed round. Ohio evidence 2026-12-20
// 15:00-15:05 +06: TikTok challenge FAIL ms=12409
// before Bing answered in 280ms; TikTok send ok
// ms=21140 (upload-bound); sing blackhole search
// all-timeout at 15:02, healthy run downloadMs=18292
// + uploadMs=19812 on 1.4MB vs 994/2995 next run —
// single-connection throughput collapses
// intermittently. Fixes: 4-chunk parallel downloads,
// TikTok SD-first + top-3 prefetch + 4s challenge cap,
// whole-search blackhole auto-retry, warm keep-alive.
//
// Run: node --test tests/zk-media-v2977.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const FORK = path.join(__dirname, "..");
const zkWeb = require(path.join(FORK, "scripts/cmds/assets/zkWeb.js"));
const zkMedia = require(path.join(FORK, "scripts/cmds/assets/zkMedia.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const T = tiktok._test;

const MB = 1024 * 1024;

test("constants: v2.9.78", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(T.CHALLENGE_CAP_MS, 4000);
  assert.equal(T.SD_TARGET_BYTES, 8 * MB);
  assert.equal(zkMedia.SEARCH_BLACKHOLE_RETRY_DELAY_MS, 6000);
  assert.equal(zkMedia.PARALLEL_MIN_BYTES, MB);
  assert.equal(zkWeb.PARALLEL_CHUNKS, 4);
  assert.equal(zkWeb.WARM_INTERVAL_MS, 45000);
  assert.deepEqual(zkWeb.WARM_TARGETS, ["https://pipedapi.cmf.sh/", "https://tikwm.com/"]);
});

// ---------- parallel chunked download ----------

function rangeResponse(buffer, { status = 206, headers = {} } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    url: "https://cdn.example/file.bin",
    headers: { get: (n) => headerMap.get(String(n).toLowerCase()) || null },
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    body: Readable.from([buffer])
  };
}

function rangeFetch(source, calls, { failRangeOnce = null } = {}) {
  let failed = false;
  return async (url, opts = {}) => {
    const range = opts.headers?.Range || opts.headers?.range || "";
    calls.push(range);
    const m = String(range).match(/bytes=(\d+)-(\d+)/);
    if (!m) {
      return rangeResponse(source, { status: 200, headers: { "content-length": String(source.length), "content-type": "video/mp4" } });
    }
    const start = Number(m[1]);
    const end = Math.min(source.length - 1, Number(m[2]));
    if (failRangeOnce && !failed && start === failRangeOnce) {
      failed = true;
      return rangeResponse(Buffer.from("err"), { status: 500 });
    }
    return rangeResponse(source.subarray(start, end + 1), {
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${source.length}`, "content-type": "video/mp4" }
    });
  };
}

test("zkWeb downloadToTemp: 4 parallel chunks assemble the file", async () => {
  const source = Buffer.alloc(2 * MB + 12345, 0);
  for (let i = 0; i < source.length; i++) source[i] = i % 251;
  const calls = [];
  const file = await zkWeb.downloadToTemp("https://cdn.example/v.mp4", {
    maxBytes: 10 * MB,
    timeoutMs: 10000,
    fetchImpl: rangeFetch(source, calls)
  });
  try {
    assert.equal(file.chunks, 4);
    assert.equal(file.size, source.length);
    assert.ok(fs.readFileSync(file.path).equals(source), "bytes reassembled in order");
    assert.equal(calls[0], "bytes=0-0", "probe first");
    assert.equal(calls.length, 5, "probe + 4 chunks");
  } finally {
    await zkWeb.cleanupFiles(file.path, 0);
  }
});

test("zkWeb downloadToTemp: failed chunk retries once", async () => {
  const source = Buffer.alloc(2 * MB, 9);
  const calls = [];
  const chunkSize = Math.ceil(source.length / 4);
  const file = await zkWeb.downloadToTemp("https://cdn.example/v.mp4", {
    maxBytes: 10 * MB,
    timeoutMs: 10000,
    fetchImpl: rangeFetch(source, calls, { failRangeOnce: chunkSize })
  });
  try {
    assert.equal(file.size, source.length);
    assert.ok(fs.readFileSync(file.path).equals(source));
  } finally {
    await zkWeb.cleanupFiles(file.path, 0);
  }
});

test("zkWeb downloadToTemp: Range ignored (200) falls back to sequential probe body", async () => {
  const source = Buffer.from("hello-sequential");
  let calls = 0;
  const file = await zkWeb.downloadToTemp("https://cdn.example/v.mp4", {
    maxBytes: 10 * MB,
    timeoutMs: 5000,
    fetchImpl: async () => {
      calls++;
      return rangeResponse(source, { status: 200, headers: { "content-length": String(source.length), "content-type": "video/mp4" } });
    }
  });
  try {
    assert.equal(file.chunks, 1);
    assert.equal(file.size, source.length);
    assert.equal(calls, 1, "probe body reused, no second fetch");
  } finally {
    await zkWeb.cleanupFiles(file.path, 0);
  }
});

test("zkMedia downloadToFile: >1MB downloads in 4 parallel chunks", async () => {
  const originalFetch = globalThis.fetch;
  const source = Buffer.alloc(2 * MB + 777, 0);
  for (let i = 0; i < source.length; i++) source[i] = (i * 7) % 253;
  const calls = [];
  globalThis.fetch = rangeFetch(source, calls);
  const dest = path.join(os.tmpdir(), `zk-v2977-${Date.now()}.mp4`);
  const logs = [];
  try {
    await zkMedia.downloadToFile("https://cdn.example/v.mp4", dest, 10 * MB, {
      totalTimeoutMs: 10000,
      log: (l) => logs.push(l)
    });
    assert.ok(fs.readFileSync(dest).equals(source));
    assert.ok(logs.some((l) => l.includes("download chunks=4")), logs.join(" | "));
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(dest, { force: true });
  }
});

// ---------- sing parallel pre-download ----------

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);
const SONG = Buffer.concat([FTYP, Buffer.alloc(120000, 7)]);

function fakeStream(buffer) {
  async function* gen() {
    for (let i = 0; i < buffer.length; i += 16384) yield buffer.subarray(i, i + 16384);
  }
  const stream = Readable.from(gen());
  stream.filename = "zk-sing.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

test("sing: known-size song >1MB sends via parallel download", async () => {
  const replies = [];
  const message = {
    reply: async (form) => {
      let bytes = 0;
      if (form?.attachment) for await (const chunk of form.attachment) bytes += chunk.length;
      replies.push({ bytes, attachment: Boolean(form?.attachment) });
      return { messageID: `m${replies.length}` };
    }
  };
  const logs = [];
  const originalLog = console.log;
  console.log = (l) => logs.push(String(l));
  try {
    const result = await zkMedia.fetchAndSend(
      { type: "audio", videoId: "abc12345678", title: "Saiyaara", message, event: { threadID: "t1", senderID: "u1" }, api: { zkVerifySent: async () => true } },
      {
        singResolvers: [{
          id: "piped",
          label: "Piped server",
          run: async () => ({
            title: "Saiyaara",
            durationSeconds: 240,
            candidates: [{ url: "https://cdn.example/song.m4a", bitrate: 128000, format: "audio/mp4" }]
          })
        }],
        fetchStreamImpl: async () => ({ stream: fakeStream(SONG) }),
        downloadRangeParallel: async (url, dest) => { fs.writeFileSync(dest, SONG); },
        validateFile: async () => {}
      }
    );
    assert.equal(result.via, "parallel");
    assert.equal(replies[0].bytes, SONG.length);
    assert.ok(logs.some((l) => l.includes("parallel download chunks=4")), logs.join(" | "));
    assert.ok(logs.some((l) => l.includes("via=parallel chunks=4")), logs.join(" | "));
    await result.pendingVerify;
  } finally {
    console.log = originalLog;
  }
});

// ---------- search blackhole auto-retry ----------

test("search: all-timeout retries the whole search once after the pause", async () => {
  let attempts = 0;
  let retried = false;
  const blackhole = new Error("All search sources failed");
  blackhole.failures = [
    { label: "Piped server", reason: "network timeout" },
    { label: "Invidious server", reason: "network timeout" },
    { label: "YouTube direct", reason: "network timeout" }
  ];
  const results = await zkMedia.searchYouTubeWithBlackholeRetry("saiyara", 6, {
    searchBlackholeRetryDelayMs: 5,
    searchYouTube: async () => {
      attempts++;
      if (attempts === 1) throw blackhole;
      return [{ id: "abc12345678", title: "Saiyaara" }];
    }
  }, { onRetry: async () => { retried = true; } });
  assert.equal(results.length, 1);
  assert.equal(attempts, 2);
  assert.equal(retried, true, "⏳ hook fired before the retry");
});

test("search: non-blackhole failure does not retry", async () => {
  let attempts = 0;
  const blocked = new Error("All search sources failed");
  blocked.failures = [{ label: "Piped server", reason: "server blocked the request (403)" }];
  await assert.rejects(
    zkMedia.searchYouTubeWithBlackholeRetry("x", 6, {
      searchBlackholeRetryDelayMs: 1,
      searchYouTube: async () => { attempts++; throw blocked; }
    }),
    /All search sources failed/
  );
  assert.equal(attempts, 1);
});

// ---------- TikTok challenge cap / bing cache / prefetch / SD ----------

function ttResponse({ status = 200, json, text, headers = {} } = {}) {
  const bodyText = text ?? (json !== undefined ? JSON.stringify(json) : "");
  const bodyBuffer = Buffer.from(bodyText);
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (!headerMap.has("content-type")) headerMap.set("content-type", json !== undefined ? "application/json" : "text/plain");
  if (!headerMap.has("content-length")) headerMap.set("content-length", String(bodyBuffer.length));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => headerMap.get(String(n).toLowerCase()) || null },
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
    arrayBuffer: async () => bodyBuffer.buffer.slice(bodyBuffer.byteOffset, bodyBuffer.byteOffset + bodyBuffer.byteLength),
    body: Readable.from([bodyBuffer])
  };
}

test("tiktok: challenge path settles inside its 4s budget (scaled cap)", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    T.searchViaChallengeWithRetry("iron man", {
      challengeCapMs: 60,
      log: () => {},
      fetchImpl: async () => ttResponse({ status: 502, text: "Bad Gateway" })
    }),
    (err) => err.code === "ZK_TIMEOUT" || err.code === "ZK_HTTP"
  );
  assert.ok(Date.now() - startedAt < 1500, `challenge path must not burn 12s (took ${Date.now() - startedAt}ms)`);
});

const BING_HTML = [
  '<div class="vrhm" vrhm="{&quot;mid&quot;:&quot;M1&quot;,&quot;murl&quot;:&quot;https://www.tiktok.com/@ironfan/video/7300000000000000001&quot;,&quot;vt&quot;:&quot;Iron Man Edit&quot;}"></div>',
  '<div mmeta="{&quot;mid&quot;:&quot;M1&quot;,&quot;murl&quot;:&quot;https://www.tiktok.com/@ironfan/video/7300000000000000001&quot;,&quot;turl&quot;:&quot;https://ts1.mm.bing.net/th?id=OVP.x&amp;pid=15.1&amp;W=89&amp;H=160&quot;}"></div>'
].join("\n");

test("tiktok: repeat search answers from the pool cache (winner=cache)", async () => {
  let bingCalls = 0;
  const logs = [];
  const deps = {
    useCache: true,
    log: (l) => logs.push(l),
    sleep: async () => {},
    tikwmRetryPauseMs: 1,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("bing.com")) { bingCalls++; return ttResponse({ text: BING_HTML }); }
      return ttResponse({ status: 403, text: "<html><title>Just a moment...</title>Cloudflare</html>" });
    }
  };
  const first = await T.searchSession("cacheprobe77", deps);
  assert.equal(first.videos.length, 1);
  const second = await T.searchSession("cacheprobe77", deps);
  assert.equal(second.videos.length, 1);
  assert.equal(bingCalls, 1, "Bing fetched once; second search is a cache hit");
  assert.ok(logs.some((l) => l.includes("search winner=cache")), logs.join(" | "));
});

test("tiktok: SD no-watermark wins over HD; lovetik SD anchor wins", () => {
  const picked = T.pickDownload({
    play: "https://cdn.example/sd.mp4", size: 3 * MB,
    hdplay: "https://cdn.example/hd.mp4", hd_size: 20 * MB,
    wmplay: "https://cdn.example/wm.mp4", wm_size: 2 * MB
  });
  assert.equal(picked.url, "https://cdn.example/sd.mp4");

  const html = [
    '<h3>Clip title</h3>',
    '<a href="https://v16.tikcdn.com/hd.mp4?mime_type=video_mp4">Download MP4 HD</a>',
    '<a href="https://v16.tikcdn.com/sd.mp4?mime_type=video_mp4">Download MP4</a>'
  ].join("");
  const parsed = T.parseLovetikHtml(html);
  assert.equal(parsed.videoUrl, "https://v16.tikcdn.com/sd.mp4?mime_type=video_mp4");
});

test("tiktok: prefetch hit skips the lovetik resolve on number reply", async () => {
  T.prefetchCache.clear();
  const onReply = new Map();
  const onReaction = new Map();
  const replies = [];
  const logs = [];
  const ctx = {
    message: {
      reply: async (payload) => {
        replies.push(payload);
        return { messageID: `r${replies.length}` };
      }
    },
    event: { senderID: "999", threadID: "123", messageID: "m1", body: "", attachments: [] },
    commandName: "tiktok"
  };
  const videos = [1, 2, 3].map((i) => ({
    id: String(7300000000000000000 + i),
    title: `Clip ${i}`,
    author: { unique_id: `user${i}`, nickname: `User ${i}` },
    cover: ""
  }));
  let lovetikCalls = 0;
  const deps = {
    onReplyRegistry: onReply,
    onReactionRegistry: onReaction,
    log: (l) => logs.push(l),
    sleep: async () => {},
    prefetchDownloads: true,
    prefetchResolve: async (url) => {
      lovetikCalls++;
      return {
        info: { id: "7300000000000000001", title: "Clip 1", author: { unique_id: "user1" } },
        chosen: { url: "https://cdn.example/clip1.mp4", size: 0, label: "No watermark" }
      };
    },
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("lovetik")) throw new Error("lovetik must not be called on a prefetch hit");
      return rangeResponse(Buffer.from("fake-mp4-bytes"), { status: 200, headers: { "content-length": "14", "content-type": "video/mp4" } });
    }
  };
  const sent = await T.sendSearchList(ctx, {
    keyword: "clip", videos, challengeId: null, cursor: null, hasMore: false, feed: false, bing: true, page: 1
  }, deps);
  // Let the background prefetch settle.
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(lovetikCalls, 3, "top 3 resolved in background");
  assert.ok(logs.some((l) => l.includes("prefetch ok rank=1")), logs.join(" | "));

  await T.handleReply({
    ...ctx,
    event: { senderID: "999", threadID: "123", messageID: "m2", body: "1", attachments: [] },
    Reply: onReply.get(sent.messageID),
    api: { unsendMessage: async () => {} }
  }, deps);
  assert.ok(logs.some((l) => l.includes("prefetch=hit")), logs.join(" | "));
  assert.ok(logs.some((l) => l.includes("send ok") && l.includes("sizeMB=")), logs.join(" | "));
});

// ---------- warm keep-alive ----------

test("warm: 45s timer ticks both hosts, failures only logged", async () => {
  const calls = [];
  const logs = [];
  let intervalFn = null;
  let intervalMs = null;
  let cleared = false;
  const handle = zkWeb.startWarmKeepAlive({
    log: (l) => logs.push(l),
    setIntervalImpl: (fn, ms) => { intervalFn = fn; intervalMs = ms; return { unref() {} }; },
    clearIntervalImpl: () => { cleared = true; },
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("tikwm")) throw Object.assign(new Error("boom"), { code: "ZK_TIMEOUT" });
      return rangeResponse(Buffer.from("ok"), { status: 200 });
    }
  });
  try {
    assert.equal(intervalMs, 45000);
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(calls.sort(), ["https://pipedapi.cmf.sh/", "https://tikwm.com/"]);
    assert.ok(logs.some((l) => l.includes("[ZK Warm] fail host=tikwm.com")), logs.join(" | "));
    assert.ok(!logs.some((l) => l.includes("pipedapi")), "healthy host stays silent");
    calls.length = 0;
    intervalFn();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(calls.length, 2, "timer tick re-warms both hosts");
  } finally {
    handle.stop();
  }
  assert.equal(cleared, true);
});
