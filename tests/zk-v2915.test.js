"use strict";

/**
 * ZK Bot v2.9.15 — English-only sweep companions:
 * angry-react unsend wire fixes are covered in
 * zk-wl-v2913.test.js; this file covers the Pinterest
 * speed/quality rework, the memory guard (heavy-job
 * queue + watchdog cache trim), and the zkWeb body-stall
 * deadline fix.
 * Run: node --test tests/zk-v2915.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const path = require("path");

const zkHeavy = require("../bot/handler/zkHeavy.js");
const watchdog = require("../bot/watchdog.js");
const pinterest = require("../scripts/cmds/pinterest.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");

// ---------- heavy-job queue ----------

test("heavy queue: jobs serialize (never two at once), errors do not poison the queue", async () => {
  zkHeavy._test.reset();
  const order = [];
  let running = 0;
  let maxRunning = 0;
  const job = (name, ms, fail) => async () => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    order.push(`start:${name}`);
    await new Promise((r) => setTimeout(r, ms));
    running--;
    order.push(`end:${name}`);
    if (fail) throw new Error(`${name} failed`);
    return name;
  };
  const p1 = zkHeavy.runHeavy("a", job("a", 30));
  const p2 = zkHeavy.runHeavy("b", job("b", 5, true)).catch((e) => e.message);
  const p3 = zkHeavy.runHeavy("c", job("c", 5));
  assert.deepEqual(await Promise.all([p1, p2, p3]), ["a", "b failed", "c"]);
  assert.equal(maxRunning, 1, "heavy jobs never overlap");
  assert.deepEqual(order, ["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]);
});

test("heavy queue: cache trimmers run once each; watchdog trims only past 420MB RSS", () => {
  zkHeavy._test.reset();
  let trimmed = 0;
  zkHeavy.registerCacheTrimmer("test-cache", () => { trimmed++; });
  zkHeavy.registerCacheTrimmer("test-cache", () => { trimmed += 100; }); // duplicate name ignored
  const lines = [];
  const log = { warn: (cat, line) => lines.push(`${cat} ${line}`) };

  assert.equal(watchdog.maybeTrimMemory(300 * 1024 * 1024, log), 0, "under threshold: no trim");
  assert.equal(trimmed, 0);

  const ran = watchdog.maybeTrimMemory(450 * 1024 * 1024, log);
  assert.equal(ran, 1, "one trimmer ran");
  assert.equal(trimmed, 1);
  assert.match(lines.join("\n"), /\[ZK Memory\] trimmed rss=450MB/);
});

// ---------- zkWeb body-stall deadline ----------

test("zkWeb: a stalled response body hits the timeout instead of hanging", async () => {
  const hangingBody = {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          read: () => new Promise((resolve) => {
            // Deliver one chunk, then stall forever. The
            // abort signal is the only way out.
            resolve({ done: false, value: new Uint8Array([1, 2, 3]) });
          })
        };
      }
    },
    arrayBuffer: async () => new ArrayBuffer(0)
  };
  // fetchImpl that honors the abort signal like undici:
  // after headers, body reads reject on abort.
  const fetchImpl = async (url, opts) => {
    const signal = opts && opts.signal;
    let reads = 0;
    return {
      ...hangingBody,
      body: {
        getReader() {
          return {
            read: () => new Promise((resolve, reject) => {
              reads++;
              if (reads === 1) return resolve({ done: false, value: new Uint8Array([1]) });
              if (signal && signal.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              if (signal) signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
            })
          };
        }
      }
    };
  };
  await assert.rejects(
    zkWeb.downloadToTemp("https://cdn.test/slow.mp4", { timeoutMs: 120, fetchImpl, label: "Test download" }),
    (err) => err.code === "ZK_TIMEOUT"
  );
});

// ---------- pinterest: byterange HLS ----------

const BYTERANGE_PLAYLIST = [
  "#EXTM3U",
  "#EXT-X-TARGETDURATION:2",
  "#EXT-X-VERSION:6",
  "#EXT-X-PLAYLIST-TYPE:VOD",
  '#EXT-X-MAP:URI="vid.cmfv",BYTERANGE="958@0"',
  "#EXTINF:2",
  "#EXT-X-BYTERANGE:591603@1118",
  "vid.cmfv",
  "#EXTINF:2",
  "#EXT-X-BYTERANGE:600732",
  "vid.cmfv",
  "#EXT-X-ENDLIST"
].join("\n");

test("pinterest: HLS parser reads BYTERANGE segments and MAP range", () => {
  const parsed = pinterest._test.parseHlsPlaylist(BYTERANGE_PLAYLIST, "https://v1.pinimg.com/x/list.m3u8");
  assert.equal(parsed.mapUrl, "https://v1.pinimg.com/x/vid.cmfv");
  assert.deepEqual(parsed.mapRange, { length: 958, start: 0 });
  assert.equal(parsed.segments.length, 2);
  assert.deepEqual(
    parsed.segments.map((s) => [s.start, s.length]),
    [[1118, 591603], [592721, 600732]],
    "second range start defaults to previous end"
  );
});

test("pinterest: single-file byterange playlist downloads the file once (no per-segment refetch)", async () => {
  let fetches = 0;
  const fileBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 7)]);
  const fetchImpl = async (url) => {
    fetches++;
    const u = String(url);
    if (u.endsWith(".m3u8")) {
      return { ok: true, status: 200, text: async () => BYTERANGE_PLAYLIST };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (h) => (h === "content-type" ? "video/mp4" : h === "content-length" ? String(fileBytes.length) : null) },
      body: {
        getReader() {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: fileBytes };
            }
          };
        }
      },
      arrayBuffer: async () => fileBytes
    };
  };
  const dest = path.join(__dirname, "..", "scripts", "cmds", "tmp", `pin-test-${Date.now()}.mp4`);
  const ffmpegCalls = [];
  await pinterest._test.downloadHlsSegments("https://v1.pinimg.com/x/list.m3u8", dest, {
    fetchImpl,
    ffmpegImpl: async (args) => {
      ffmpegCalls.push(args);
      await fs.copy(args[2], dest);
    }
  });
  assert.equal(fetches, 2, "playlist + one file download");
  assert.equal(ffmpegCalls.length, 1);
  const out = await fs.readFile(dest);
  assert.equal(out.length, fileBytes.length);
  await fs.remove(dest).catch(() => {});
});

test("pinterest: video deadline aborts a hanging MP4 download with an English timeout", async () => {
  const pin = {
    type: "pin",
    title: "Slow",
    images: {},
    videos: { video_list: { V_720P: { url: "https://v1.pinimg.com/slow.mp4", width: 720, height: 1280, duration: 5000 } } }
  };
  const fetchImpl = async (url, opts) => new Promise((_, reject) => {
    const signal = opts && opts.signal;
    if (signal) signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
  });
  const started = Date.now();
  await assert.rejects(
    pinterest._test.downloadPinVideo(pin, { fetchImpl, videoDeadlineMs: 300 }),
    (err) => err.code === "ZK_TIMEOUT" || /timed out/i.test(err.message)
  );
  assert.ok(Date.now() - started < 5000, "deadline fires fast, no hang");
});

test("pinterest: MP4 ladder skips an oversized top rendition for the next one", async () => {
  const pin = {
    type: "pin",
    title: "Big",
    images: {},
    videos: {
      video_list: {
        V_1080P: { url: "https://v1.pinimg.com/big1080.mp4", width: 1080, height: 1920, duration: 120000 },
        V_720P: { url: "https://v1.pinimg.com/ok720.mp4", width: 720, height: 1280, duration: 120000 }
      }
    }
  };
  const info = pinterest._test.pinVideoInfo(pin);
  assert.ok(pinterest._test.estimateMp4MB(info.mp4Renditions[0]) > 60, "1080p/120s estimate exceeds cap");
  const fetched = [];
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(32, 1)]);
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: { get: (h) => (h === "content-type" ? "video/mp4" : h === "content-length" ? String(mp4.length) : null) },
      body: {
        getReader() {
          let sent = false;
          return { read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: mp4 })) };
        }
      },
      arrayBuffer: async () => mp4
    };
  };
  const file = await pinterest._test.downloadPinVideo(pin, { fetchImpl });
  assert.deepEqual(fetched, ["https://v1.pinimg.com/ok720.mp4"], "720p fetched, 1080p skipped by estimate");
  await fs.remove(file).catch(() => {});
});

test("pinterest: image candidates put the original first", () => {
  const pin = {
    images: {
      "236x": { url: "https://i.pinimg.com/236x/a/b/c.jpg" },
      "736x": { url: "https://i.pinimg.com/736x/a/b/c.jpg" },
      orig: { url: "https://i.pinimg.com/originals/a/b/c.jpg" }
    }
  };
  const candidates = pinterest._test.pinImageCandidates(pin);
  assert.equal(candidates[0], "https://i.pinimg.com/originals/a/b/c.jpg");
  assert.equal(pinterest._test.pinImageUrl(pin), candidates[0]);

  const noOrig = { images: { "736x": { url: "https://i.pinimg.com/736x/a/b/c.jpg" } } };
  assert.equal(
    pinterest._test.pinImageCandidates(noOrig)[0],
    "https://i.pinimg.com/originals/a/b/c.jpg",
    "derived originals URL tried before 736x"
  );
});

test("pinterest: search page cache serves repeat searches without refetch", async () => {
  pinterest._test.pageCache.clear();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        resource_response: {
          bookmark: null,
          data: { results: [{ type: "pin", id: "1", title: "Cat", images: { "474x": { url: "https://i.pinimg.com/474x/c.jpg" } } }] }
        }
      })
    };
  };
  const first = await pinterest._test.searchPage("cachecat", { mode: "image" }, { fetchImpl, useCache: true });
  const second = await pinterest._test.searchPage("cachecat", { mode: "image" }, { fetchImpl, useCache: true });
  assert.equal(first.pins.length, 1);
  assert.equal(second.pins.length, 1);
  assert.equal(calls, 1, "second search came from cache");
  pinterest._test.pageCache.clear();
});

test("pinterest v2.9.17: candidates sorted by declared pixel area, largest first", () => {
  const pin = {
    images: {
      "474x": { url: "https://i.pinimg.com/474x/a.jpg", width: 474, height: 849 },
      orig: { url: "https://i.pinimg.com/originals/a.jpg", width: 1440, height: 2580 },
      "736x": { url: "https://i.pinimg.com/736x/a.jpg", width: 736, height: 1318 }
    }
  };
  const c = pinterest._test.pinImageCandidates(pin);
  assert.equal(c[0], "https://i.pinimg.com/originals/a.jpg");
  assert.equal(c[1], "https://i.pinimg.com/1200x/a.jpg", "derived 1200x rewrite ranks above 736x");
  assert.equal(c[2], "https://i.pinimg.com/736x/a.jpg");
  assert.equal(pinterest._test.pinImageMaxWidth(pin), 1440);
  // A variant declaring more pixels than orig wins.
  const odd = {
    images: {
      orig: { url: "https://i.pinimg.com/originals/b.jpg", width: 576, height: 604 },
      "1200x": { url: "https://i.pinimg.com/1200x/b.jpg", width: 1200, height: 1258 }
    }
  };
  assert.equal(pinterest._test.pinImageCandidates(odd)[0], "https://i.pinimg.com/1200x/b.jpg");
});

test("pinterest v2.9.17: sendPinImage keeps the largest ACTUAL download", async () => {
  const { createCanvas } = require("canvas");
  const mk = (w, h, color) => {
    const cv = createCanvas(w, h);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
    return cv.toBuffer("image/jpeg", { quality: 0.9 });
  };
  const small = mk(200, 200, "#aa0000");
  const big = mk(800, 800, "#00aa00");
  // orig declares 800 but CDN serves the small rendition;
  // the 736x candidate actually carries the big image.
  const pin = {
    title: "T",
    images: {
      orig: { url: "https://i.pinimg.com/originals/t.jpg", width: 800, height: 800 },
      "736x": { url: "https://i.pinimg.com/736x/t.jpg", width: 736, height: 736 }
    }
  };
  const fetchImpl = async (url) => {
    const buf = String(url).includes("originals") ? small : big;
    return {
      ok: true, status: 200, url: String(url),
      headers: { get: (n) => (String(n).toLowerCase() === "content-type" ? "image/jpeg" : null) },
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    };
  };
  let sentAttachment = null;
  const message = { reply: async (arg) => { sentAttachment = arg?.attachment; return { messageID: "m1" }; } };
  await pinterest._test.sendPinImage(message, pin, { fetchImpl, cleanupDelayMs: 0 });
  assert.ok(sentAttachment, "attachment sent");
  const chunks = [];
  for await (const ch of sentAttachment) chunks.push(ch);
  const sentBuf = Buffer.concat(chunks);
  const dims = await pinterest._test.imageDimensions(sentBuf);
  assert.equal(dims.width, 800, "largest actual rendition sent, not the downscaled orig");
});
