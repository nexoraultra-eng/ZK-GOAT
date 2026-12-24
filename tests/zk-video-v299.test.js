"use strict";

/**
 * ZK Bot v2.9.9 — video download fixes mock tests.
 *
 * Covers: Piped/Invidious video-only pair selection
 * (≤720p + best audio), Innertube candidate selection
 * (muxed first, then pair; audio mp4a first), chunked
 * Range downloads (206 chunks, 200 fallback, chunk
 * retries), pair download + mux via injected muxAudioVideo,
 * Cobalt quality ladder payloads, Innertube download via
 * injected resolver, sing/video list shows names only,
 * sing/uptime aliases. All network faked.
 *
 * Run: node --test tests/zk-video-v299.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-video-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);

// ---------- pair selection ----------

test("pickPipedVideoPair: best ≤720p mp4 videoOnly + best mp4a audio", () => {
  const pair = zkMedia.pickPipedVideoPair({
    videoStreams: [
      { itag: 137, url: "v1080", mimeType: "video/mp4", quality: "1080p", videoOnly: true },
      { itag: 136, url: "v720", mimeType: "video/mp4", quality: "720p", videoOnly: true },
      { itag: 135, url: "v480", mimeType: "video/mp4", quality: "480p", videoOnly: true },
      { itag: 247, url: "vwebm", mimeType: "video/webm", quality: "720p", videoOnly: true }
    ],
    audioStreams: [
      { itag: 139, url: "a48", mimeType: "audio/mp4", bitrate: 48000 },
      { itag: 140, url: "a128", mimeType: "audio/mp4", bitrate: 128000 },
      { itag: 251, url: "aopus", mimeType: "audio/webm", bitrate: 160000 }
    ]
  });
  assert.equal(pair.videoUrl, "v720");
  assert.equal(pair.audioUrl, "a128");
  assert.match(pair.format, /720p/);
});

test("pickPipedVideoPair: null when no mp4 pair exists", () => {
  assert.equal(zkMedia.pickPipedVideoPair({ videoStreams: [], audioStreams: [] }), null);
  assert.equal(
    zkMedia.pickPipedVideoPair({
      videoStreams: [{ itag: 247, url: "v", mimeType: "video/webm", quality: "720p", videoOnly: true }],
      audioStreams: [{ itag: 140, url: "a", mimeType: "audio/mp4", bitrate: 128000 }]
    }),
    null
  );
});

test("pickInvidiousVideoPair: avc ≤720p + best audio/mp4", () => {
  const pair = zkMedia.pickInvidiousVideoPair({
    adaptiveFormats: [
      { itag: "137", url: "v1080", type: "video/mp4; codecs=\"avc1.640028\"", qualityLabel: "1080p" },
      { itag: "136", url: "v720", type: "video/mp4; codecs=\"avc1.4d401f\"", qualityLabel: "720p" },
      { itag: "248", url: "vvp9", type: "video/webm; codecs=\"vp9\"", qualityLabel: "720p" },
      { itag: "140", url: "a128", type: "audio/mp4; codecs=\"mp4a.40.2\"", bitrate: "128000" },
      { itag: "251", url: "aopus", type: "audio/webm; codecs=\"opus\"", bitrate: "160000" }
    ]
  });
  assert.equal(pair.videoUrl, "v720");
  assert.equal(pair.audioUrl, "a128");
});

test("pickInnertubeCandidates: muxed singles first, then ≤720p pair; audio mp4a first", () => {
  const formats = {
    muxed: [
      { itag: 18, url: "mux360", mimeType: "video/mp4", hasAudio: true, hasVideo: true, height: 360 }
    ],
    adaptive: [
      { itag: 137, url: "v1080", mimeType: "video/mp4", hasAudio: false, hasVideo: true, height: 1080 },
      { itag: 136, url: "v720", mimeType: "video/mp4", hasAudio: false, hasVideo: true, height: 720 },
      { itag: 140, url: "a128", mimeType: "audio/mp4", hasAudio: true, hasVideo: false, bitrate: 128000 },
      { itag: 251, url: "aopus", mimeType: "audio/webm", hasAudio: true, hasVideo: false, bitrate: 160000 }
    ]
  };
  const video = zkMedia.pickInnertubeCandidates(formats, "video");
  assert.equal(video[0].url, "mux360");
  assert.equal(video[1].videoUrl, "v720");
  assert.equal(video[1].audioUrl, "a128");
  const audio = zkMedia.pickInnertubeCandidates(formats, "audio");
  assert.equal(audio[0].url, "a128", "mp4a preferred over opus for Messenger");
});

// ---------- chunked Range downloads ----------

function rangeResponse(body, status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body: { cancel: async () => {} }
  };
}

test("downloadRangeChunks: assembles 206 chunks into the full file", async () => {
  const payload = Buffer.alloc(2500, 7);
  const ranges = [];
  const fetchImpl = async (url, opts) => {
    const range = opts.headers.Range;
    ranges.push(range);
    const [, start, end] = range.match(/bytes=(\d+)-(\d+)/);
    const slice = payload.subarray(Number(start), Number(end) + 1);
    return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
  };
  const dest = tmpDest("bin");
  try {
    await zkMedia.downloadRangeChunks("https://cdn.example/f", dest, 1024 * 1024, { fetchImpl, chunkSize: 1000 }, {});
    assert.equal(fs.statSync(dest).size, 2500);
    assert.deepEqual(ranges, ["bytes=0-999", "bytes=1000-1999", "bytes=2000-2499"]);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadRangeChunks: server ignoring Range (200) falls back to plain download", async () => {
  const fetchImpl = async () => rangeResponse(Buffer.from("full"), 200, { "content-length": "4" });
  const dest = tmpDest("bin");
  let fallbackCalled = false;
  try {
    await zkMedia.downloadRangeChunks("https://cdn.example/f", dest, 1024 * 1024, {
      fetchImpl,
      downloadFile: async (url, d) => { fallbackCalled = true; fs.writeFileSync(d, FTYP); }
    }, {});
    assert.equal(fallbackCalled, true);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadRangeChunks: transient 403 chunk is retried and succeeds", async () => {
  const payload = Buffer.alloc(1500, 3);
  let chunk2Attempts = 0;
  const fetchImpl = async (url, opts) => {
    const range = opts.headers.Range;
    const [, start, end] = range.match(/bytes=(\d+)-(\d+)/);
    if (start === "1000" && ++chunk2Attempts === 1) return rangeResponse(Buffer.alloc(0), 403);
    const slice = payload.subarray(Number(start), Number(end) + 1);
    return rangeResponse(slice, 206, { "content-range": `bytes ${start}-${end}/${payload.length}` });
  };
  const dest = tmpDest("bin");
  try {
    await zkMedia.downloadRangeChunks("https://cdn.example/f", dest, 1024 * 1024, { fetchImpl, chunkSize: 1000 }, {});
    assert.equal(fs.statSync(dest).size, 1500);
    assert.equal(chunk2Attempts, 2);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- pair + mux ----------

test("downloadPairAndMux: downloads both parts and muxes via injected muxImpl", async () => {
  const dest = tmpDest("mp4");
  const muxCalls = [];
  try {
    const result = await zkMedia.downloadPairAndMux(
      { videoUrl: "https://cdn.example/v", audioUrl: "https://cdn.example/a", format: "720p pair" },
      dest,
      {
        downloadChunks: async (url, d) => fs.writeFileSync(d, FTYP),
        muxAudioVideo: async (videoPart, audioPart, out) => {
          muxCalls.push([videoPart, audioPart]);
          fs.writeFileSync(out, FTYP);
        }
      },
      {}
    );
    assert.equal(result, dest);
    assert.equal(muxCalls.length, 1);
    assert.ok(fs.existsSync(dest));
    assert.ok(!fs.existsSync(`${dest}.vpart`), "parts cleaned up");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- Cobalt ladder ----------

test("cobaltPayload: h264 + requested quality for video, mp3 for audio", () => {
  const video = zkMedia.cobaltPayload("https://www.youtube.com/watch?v=abc", "video", "480");
  assert.equal(video.videoQuality, "480");
  assert.equal(video.youtubeVideoCodec, "h264");
  assert.equal(video.downloadMode, "auto");
  const audio = zkMedia.cobaltPayload("https://www.youtube.com/watch?v=abc", "audio");
  assert.equal(audio.audioFormat, "mp3");
  assert.equal(audio.downloadMode, "audio");
  assert.deepEqual(zkMedia.COBALT_VIDEO_QUALITIES, ["480", "360"]); // v2.9.48: 480/360 only, speed first
});

// ---------- Innertube download via injected resolver ----------

test("downloadViaInnertube: resolver formats → chunked pair download + mux", async () => {
  const dest = tmpDest("mp4");
  try {
    const result = await zkMedia.downloadViaInnertube("abc12345678", "video", dest, {
      innertubeResolve: async (id, type) => ({
        title: "Test Video",
        candidates: zkMedia.pickInnertubeCandidates({
          muxed: [],
          adaptive: [
            { itag: 136, url: "https://gv.example/v720", mimeType: "video/mp4", hasAudio: false, hasVideo: true, height: 720 },
            { itag: 140, url: "https://gv.example/a128", mimeType: "audio/mp4", hasAudio: true, hasVideo: false, bitrate: 128000 }
          ]
        }, type)
      }),
      downloadChunks: async (url, d) => fs.writeFileSync(d, FTYP),
      muxAudioVideo: async (v, a, out) => fs.writeFileSync(out, FTYP)
    });
    assert.match(result.format, /720p/);
    assert.ok(fs.existsSync(dest));
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- list format + aliases ----------

test("search list shows numbered names + length (no URLs/channel lines)", async () => {
  // v2.9.47: a bare _sing query sends the best match directly;
  // the numbered list is the -c flow (flag after the query here).
  global.GoatBot = global.GoatBot || { onReply: new Map() };
  const captured = [];
  const message = {
    reply: async (form) => { captured.push(form); return { messageID: "m1" }; },
    reaction: async () => {}
  };
  const event = { senderID: "u1", threadID: "t1", messageID: "e1" };
  await zkMedia.handleRequest(
    { type: "audio", args: ["test", "song", "-c", "5"], message, event, commandName: "sing", api: {} },
    {
      searchYouTube: async () => ([
        { id: "a1", title: "First Song", time: "3:22", channel: "Chan A", thumbnail: "" },
        { id: "b2", title: "Second Song", time: "4:00", channel: "Chan B", thumbnail: "" }
      ])
    }
  );
  const body = typeof captured[0] === "string" ? captured[0] : captured[0].body;
  assert.match(body, /1\. First Song/);
  assert.match(body, /2\. Second Song/);
  assert.doesNotMatch(body, /https?:\/\//, "no URLs in list");
  assert.doesNotMatch(body, /Chan A/, "no channel lines in list");
  assert.match(body, /1\. First Song — ⏱ 3:22/, "2026-12-24: song length in list");
});

test("aliases: sing = [sg], uptime = [up], no collisions with other commands", () => {
  const sing = require("../scripts/cmds/sing.js");
  const uptime = require("../scripts/cmds/uptime.js");
  assert.deepEqual(sing.config.aliases, ["sg"]);
  assert.deepEqual(uptime.config.aliases, ["up"]);
  const cmdsDir = path.join(__dirname, "..", "scripts", "cmds");
  const seen = new Map();
  for (const file of fs.readdirSync(cmdsDir).filter((f) => f.endsWith(".js"))) {
    const text = fs.readFileSync(path.join(cmdsDir, file), "utf8");
    const nameMatch = text.match(/name:\s*["']([^"']+)["']/);
    const aliasMatch = text.match(/aliases:\s*\[([^\]]*)\]/);
    const aliases = aliasMatch ? [...aliasMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]) : [];
    for (const alias of aliases) {
      assert.ok(!seen.has(alias), `alias ${alias} collides: ${seen.get(alias)} vs ${file}`);
      seen.set(alias, file);
    }
    if (nameMatch) {
      assert.ok(!seen.has(nameMatch[1]) || seen.get(nameMatch[1]) === file, `name ${nameMatch[1]} collides with an alias`);
    }
  }
});
