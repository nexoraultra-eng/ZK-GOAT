"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp3") {
  return path.join(os.tmpdir(), `zk-media-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

function httpErr(status) {
  const err = new Error(`Download failed (HTTP ${status})`);
  err.status = status;
  return err;
}

// ---------- pickYtdlFormats ----------

test("pickYtdlFormats: audio prefers 251 then 140 then 139", () => {
  const formats = [
    { itag: 139, url: "u139", hasAudio: true, hasVideo: false, audioBitrate: 48 },
    { itag: 251, url: "u251", hasAudio: true, hasVideo: false, audioBitrate: 160 },
    { itag: 140, url: "u140", hasAudio: true, hasVideo: false, audioBitrate: 128 },
    { itag: 18, url: "u18", hasAudio: true, hasVideo: true, height: 360 }
  ];
  const picked = zkMedia.pickYtdlFormats(formats, "audio");
  assert.deepEqual(picked.map((f) => f.itag), [251, 140, 139]);
});

test("pickYtdlFormats: video prefers 22 then 18, capped at 3", () => {
  const formats = [
    { itag: 18, url: "u18", hasAudio: true, hasVideo: true, height: 360 },
    { itag: 22, url: "u22", hasAudio: true, hasVideo: true, height: 720 },
    { itag: 137, url: "u137", hasAudio: false, hasVideo: true, height: 1080 },
    { itag: 43, url: "u43", hasAudio: true, hasVideo: true, height: 360 }
  ];
  const picked = zkMedia.pickYtdlFormats(formats, "video");
  assert.equal(picked[0].itag, 22);
  assert.equal(picked[1].itag, 18);
  assert.ok(picked.length <= 3);
  assert.ok(!picked.some((f) => f.itag === 137));
});

// ---------- tryApiSource: fresh-URL retry ----------

test("tryApiSource: 403 on download re-resolves a fresh URL and succeeds", async () => {
  const resolved = [];
  const downloaded = [];
  let resolveCount = 0;
  const deps = {
    resolveApi: async () => {
      resolveCount++;
      const url = `https://cdn.example/file-${resolveCount}.mp3`;
      resolved.push(url);
      return { downloadUrl: url, title: "Song" };
    },
    downloadFile: async (url) => {
      downloaded.push(url);
      if (downloaded.length === 1) throw httpErr(403);
    }
  };
  const result = await zkMedia.tryApiSource("https://youtube.com/watch?v=x", "audio", tmpDest(), 1024, deps);
  assert.equal(result.title, "Song");
  assert.equal(resolveCount, 2, "must re-resolve instead of reusing the dead URL");
  assert.notEqual(downloaded[0], downloaded[1]);
});

test("tryApiSource: non-retryable failure does not re-resolve", async () => {
  let resolveCount = 0;
  const deps = {
    resolveApi: async () => {
      resolveCount++;
      return { downloadUrl: "https://cdn.example/big.mp3" };
    },
    downloadFile: async () => {
      throw new Error("File too large (40.0MB)");
    }
  };
  await assert.rejects(
    zkMedia.tryApiSource("https://youtube.com/watch?v=x", "audio", tmpDest(), 1024, deps),
    /too large/
  );
  assert.equal(resolveCount, 1);
});

// ---------- downloadWithSources: fallthrough ----------

test("downloadWithSources: API 403 falls through to ytdl success", async () => {
  const deps = {
    resolveApi: async () => ({ downloadUrl: "https://cdn.example/a.mp3" }),
    downloadFile: async () => {
      throw httpErr(403);
    },
    ytdlDownload: async () => ({ title: "Via YTDL" })
  };
  const result = await zkMedia.downloadWithSources(
    { videoId: "abc12345678", type: "audio", dest: tmpDest() },
    deps
  );
  assert.equal(result.source, "ytdl");
  assert.equal(result.title, "Via YTDL");
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].reason, /403/);
});

test("downloadWithSources: audio falls back to MP4 backup after API + ytdl fail", async () => {
  const deps = {
    resolveApi: async (url, type) => ({ downloadUrl: `https://cdn.example/a.${type === "audio" ? "mp3" : "mp4"}` }),
    downloadFile: async (url) => {
      if (url.endsWith(".mp3")) throw httpErr(403);
    },
    ytdlDownload: async () => {
      throw httpErr(403);
    }
  };
  const dest = tmpDest("mp3");
  const result = await zkMedia.downloadWithSources(
    { videoId: "abc12345678", type: "audio", dest },
    deps
  );
  assert.equal(result.source, "video-backup");
  assert.equal(result.audioAsVideo, true);
  assert.ok(result.sendPath.endsWith(".mp4"));
});

test("downloadWithSources: all sources fail -> aggregate error with per-source Banglish reasons", async () => {
  const deps = {
    resolveApi: async () => ({ downloadUrl: "https://cdn.example/a.mp3" }),
    downloadFile: async () => {
      throw httpErr(403);
    },
    ytdlDownload: async () => {
      throw new Error("fetch failed");
    }
  };
  await assert.rejects(
    zkMedia.downloadWithSources({ videoId: "abc12345678", type: "audio", dest: tmpDest() }, deps),
    (err) => {
      assert.equal(err.failures.length, 3);
      assert.match(err.message, /Gaaner server/);
      assert.match(err.message, /YouTube direct/);
      assert.match(err.message, /Video backup/);
      const box = zkMedia.downloadErrorBox("audio", err);
      assert.match(box, /Sob source try korechi/);
      assert.match(box, /server block koreche \(403\)/);
      assert.match(box, /network somosya/);
      assert.match(box, /abar try koro/);
      return true;
    }
  );
});

test("downloadWithSources: video has no MP4 backup source", async () => {
  const deps = {
    resolveApi: async () => ({ downloadUrl: "https://cdn.example/a.mp4" }),
    downloadFile: async () => {
      throw httpErr(410);
    },
    ytdlDownload: async () => {
      throw httpErr(429);
    }
  };
  await assert.rejects(
    zkMedia.downloadWithSources({ videoId: "abc12345678", type: "video", dest: tmpDest("mp4") }, deps),
    (err) => {
      assert.equal(err.failures.length, 2);
      assert.match(err.failures[0].reason, /expire/);
      assert.match(err.failures[1].reason, /429/);
      return true;
    }
  );
});

// ---------- downloadToFile: headers + status ----------

test("downloadToFile: sends browser headers and writes the file", async () => {
  const originalFetch = globalThis.fetch;
  let seenHeaders;
  globalThis.fetch = async (url, opts) => {
    seenHeaders = opts.headers;
    return new Response("hello-audio", { status: 200, headers: { "content-length": "11" } });
  };
  const dest = tmpDest();
  try {
    await zkMedia.downloadToFile("https://rr1---sn.googlevideo.com/videoplayback?id=x", dest, 1024 * 1024);
    assert.equal(fs.readFileSync(dest, "utf8"), "hello-audio");
    assert.match(seenHeaders["User-Agent"], /Mozilla/);
    assert.equal(seenHeaders.Referer, "https://www.youtube.com/");
    assert.ok(seenHeaders.Accept);
    assert.ok(seenHeaders["Accept-Language"]);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(dest, { force: true });
  }
});

test("downloadToFile: 403 surfaces as err.status and leaves no partial file", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("blocked", { status: 403 });
  const dest = tmpDest();
  try {
    await assert.rejects(zkMedia.downloadToFile("https://cdn.example/a.mp3", dest, 1024), (err) => {
      assert.equal(err.status, 403);
      return true;
    });
    assert.equal(fs.existsSync(dest), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------- shortReason ----------

test("shortReason: maps statuses to plain Banglish", () => {
  assert.match(zkMedia.shortReason(httpErr(403)), /block/);
  assert.match(zkMedia.shortReason(httpErr(410)), /expire/);
  assert.match(zkMedia.shortReason(new Error("HTTP 503")), /server error/);
  assert.match(zkMedia.shortReason(new Error("File too large (30MB)")), /boro/);
});
