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

// Third-party sources stubbed to fail, for chain tests that focus on
// the older API/ytdl behaviour.
function failingThirdParty(status = 403) {
  return {
    pipedDownload: async () => { throw httpErr(status); },
    invidiousDownload: async () => { throw httpErr(status); },
    cobaltDownload: async () => { throw httpErr(status); },
    innertubeDownload: async () => { throw httpErr(status); },
    ytdlpDownload: async () => { throw httpErr(status); }
  };
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);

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
    ...failingThirdParty(403),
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
  // Piped, Invidious, Cobalt, Innertube, yt-dlp, then the MP3 API all failed first.
  assert.equal(result.failures.length, 6);
  assert.match(result.failures[3].reason, /403/);
});

test("downloadWithSources: Invidious wins the race, losers never reach the fallback", async () => {
  const calls = { piped: 0, cobalt: 0, api: 0, ytdl: 0 };
  const deps = {
    pipedDownload: async () => { calls.piped++; throw httpErr(403); },
    invidiousDownload: async (videoId, type, dest) => {
      fs.writeFileSync(dest, FTYP);
      return { title: "Via Invidious", format: "audio/mp4" };
    },
    cobaltDownload: async () => { calls.cobalt++; throw httpErr(403); },
    innertubeDownload: async () => { throw httpErr(403); },
    ytdlpDownload: async () => { throw httpErr(403); },
    resolveApi: async () => { calls.api++; return { downloadUrl: "https://cdn.example/a.mp3" }; },
    downloadFile: async () => { throw httpErr(403); },
    ytdlDownload: async () => { calls.ytdl++; throw httpErr(429); }
  };
  const dest = tmpDest();
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "abc12345678", type: "audio", dest },
      deps
    );
    assert.equal(result.source, "invidious");
    assert.equal(result.title, "Via Invidious");
    assert.ok(fs.readFileSync(dest).subarray(4, 8).toString() === "ftyp");
    // Race win: the sequential fallback (API/ytdl) never runs.
    assert.equal(calls.api, 0);
    assert.equal(calls.ytdl, 0);
    assert.equal(result.timing.winner, "invidious");
    assert.ok(result.timing.raceMs >= 0);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadWithSources: audio falls back to MP4 backup after API + ytdl fail", async () => {
  const deps = {
    ...failingThirdParty(403),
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

test("downloadWithSources: all sources fail -> aggregate error with per-source English reasons", async () => {
  const deps = {
    ...failingThirdParty(403),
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
      assert.equal(err.failures.length, 8);
      assert.deepEqual(
        err.failures.map((f) => f.source),
        ["piped", "invidious", "cobalt", "innertube", "ytdlp", "api", "ytdl", "video-backup"]
      );
      assert.match(err.message, /Piped server/);
      assert.match(err.message, /Invidious server/);
      assert.match(err.message, /Cobalt server/);
      assert.match(err.message, /Song server/);
      assert.match(err.message, /YouTube direct/);
      assert.match(err.message, /Video backup/);
      const box = zkMedia.downloadErrorBox("audio", err);
      // v2.9.49: simple one-line box; per-source reasons stay
      // on err.failures / err.message for the server log.
      assert.match(box, /Song download failed\. Try again in a bit\./);
      assert.doesNotMatch(box, /Tried all sources/);
      assert.doesNotMatch(box, /Piped server/);
      assert.doesNotMatch(box, /An error occurred/);
      return true;
    }
  );
});

test("downloadWithSources: video has no MP4 backup source", async () => {
  const deps = {
    pipedDownload: async () => { throw httpErr(410); },
    invidiousDownload: async () => { throw httpErr(410); },
    cobaltDownload: async () => { throw httpErr(410); },
    innertubeDownload: async () => { throw httpErr(410); },
    ytdlpDownload: async () => { throw httpErr(410); },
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
      assert.equal(err.failures.length, 7);
      assert.ok(!err.failures.some((f) => f.source === "video-backup"));
      assert.match(err.failures[5].reason, /expire/);
      assert.match(err.failures[6].reason, /429/);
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

test("shortReason: maps statuses to plain English", () => {
  assert.match(zkMedia.shortReason(httpErr(403)), /block/);
  assert.match(zkMedia.shortReason(httpErr(410)), /expire/);
  assert.match(zkMedia.shortReason(new Error("HTTP 503")), /server error/);
  assert.match(zkMedia.shortReason(new Error("File too large (30MB)")), /too large/);
});

// ---------- Piped / Invidious / Cobalt parsing + download ----------

test("pickPipedStreams: audio prefers m4a, then opus by bitrate; video is muxed-only, no HLS", () => {
  const data = {
    audioStreams: [
      { itag: 251, url: "opus160", mimeType: "audio/webm", codec: "opus", bitrate: 160000 },
      { itag: 140, url: "m4a128", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 },
      { itag: 139, url: "m4a48", mimeType: "audio/mp4", codec: "mp4a.40.5", bitrate: 48000 }
    ],
    videoStreams: [
      { itag: 137, url: "v137", mimeType: "video/mp4", quality: "1080p", videoOnly: true },
      { itag: -1, url: "hls", mimeType: "application/x-mpegurl", quality: "HLS", videoOnly: false },
      { itag: 18, url: "v18", mimeType: "video/mp4", quality: "360p", videoOnly: false },
      { itag: 22, url: "v22", mimeType: "video/mp4", quality: "720p", videoOnly: false }
    ]
  };
  assert.deepEqual(zkMedia.pickPipedStreams(data, "audio").map((c) => c.url), ["m4a128", "m4a48", "opus160"]);
  assert.deepEqual(zkMedia.pickPipedStreams(data, "video").map((c) => c.url), ["v22", "v18"]);
});

test("pickInvidiousFormats: audio prefers audio/mp4 by bitrate, appends latest_version", () => {
  const data = {
    adaptiveFormats: [
      { itag: "251", url: "opus", type: 'audio/webm; codecs="opus"', bitrate: "160000" },
      { itag: "139", url: "m4a48", type: 'audio/mp4; codecs="mp4a.40.5"', bitrate: "50000" },
      { itag: "140", url: "m4a128", type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: "130000" },
      { itag: "137", url: "vid", type: 'video/mp4; codecs="avc1"', bitrate: "4000000" }
    ],
    formatStreams: [{ itag: "18", url: "muxed18", type: "video/mp4", resolution: "360p" }]
  };
  const audio = zkMedia.pickInvidiousFormats(data, "audio", "vid12345678", "https://inv.example");
  assert.deepEqual(audio.map((c) => c.url), [
    "m4a128",
    "m4a48",
    "opus",
    // v2.9.70: proxy-enabled instances get the local=true
    // proxied latest_version; proxy-broken ones (darkness)
    // keep the bare redirect (covered in v2970 tests).
    "https://inv.example/latest_version?id=vid12345678&itag=140&local=true"
  ]);
  const video = zkMedia.pickInvidiousFormats(data, "video", "vid12345678", "https://inv.example");
  assert.equal(video[0].url, "muxed18");
  assert.match(video[1].url, /latest_version.*itag=18/);
});

test("downloadViaPiped: first instance 403 falls to second instance and downloads", async () => {
  const dest = tmpDest();
  const deps = {
    pipedInstances: ["https://piped-a.example", "https://piped-b.example"],
    fetchJson: async (url) => {
      if (url.startsWith("https://piped-a.example")) throw httpErr(403);
      return {
        title: "Piped Song",
        audioStreams: [{ itag: 140, url: "https://cdn.example/piped.m4a", mimeType: "audio/mp4", codec: "mp4a.40.2", bitrate: 128000 }],
        videoStreams: []
      };
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, FTYP)
  };
  try {
    const result = await zkMedia.downloadViaPiped("abc12345678", "audio", dest, deps);
    assert.equal(result.title, "Piped Song");
    assert.equal(result.instance, "https://piped-b.example");
    assert.ok(fs.readFileSync(dest).subarray(4, 8).toString() === "ftyp");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadViaInvidious: HTML bot-check page is rejected, next candidate wins", async () => {
  const dest = tmpDest();
  const deps = {
    invidiousInstances: ["https://inv.example"],
    fetchJson: async () => ({
      title: "Inv Song",
      adaptiveFormats: [
        { itag: "140", url: "https://cdn.example/html-page", type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: "130000" },
        { itag: "139", url: "https://cdn.example/real.m4a", type: 'audio/mp4; codecs="mp4a.40.5"', bitrate: "50000" }
      ],
      formatStreams: []
    }),
    downloadFile: async (url, d) => fs.writeFileSync(d, url.includes("html") ? "<html>bot check</html>" : FTYP)
  };
  try {
    const result = await zkMedia.downloadViaInvidious("abc12345678", "audio", dest, deps);
    assert.equal(result.title, "Inv Song");
    assert.ok(fs.readFileSync(dest).subarray(4, 8).toString() === "ftyp");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadViaCobalt: tunnel URL downloads as MP3; login error maps to English", async () => {
  const dest = tmpDest();
  const deps = {
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: async (url, opts) => {
      assert.equal(opts.method, "POST");
      assert.equal(opts.body.downloadMode, "audio");
      assert.equal(opts.body.audioFormat, "mp3");
      return { status: "tunnel", url: "https://cobalt.example/tunnel?id=x", filename: "My Song - Artist.mp3" };
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, MP3)
  };
  try {
    const result = await zkMedia.downloadViaCobalt("abc12345678", "audio", dest, deps);
    assert.equal(result.title, "My Song - Artist");
    assert.equal(fs.readFileSync(dest, "latin1").slice(0, 3), "ID3");
  } finally {
    fs.rmSync(dest, { force: true });
  }
  assert.match(zkMedia.shortReason(new Error("error.api.youtube.login")), /requires login/);
  assert.match(
    zkMedia.shortReason(new Error("SignInConfirmNotBotException: Sign in to confirm that you're not a bot")),
    /blocked it as a bot/
  );
});

test("validateMediaFile: accepts ftyp/ID3, rejects HTML and empty", async () => {
  const dest = tmpDest();
  try {
    fs.writeFileSync(dest, FTYP);
    await zkMedia.validateMediaFile(dest);
    fs.writeFileSync(dest, MP3);
    await zkMedia.validateMediaFile(dest);
    fs.writeFileSync(dest, "<!doctype html><html>check</html>");
    await assert.rejects(zkMedia.validateMediaFile(dest), /invalid media/);
    fs.writeFileSync(dest, "");
    await assert.rejects(zkMedia.validateMediaFile(dest), /empty/);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- ytdl player-client fallback ----------

test("fetchYtdlInfo: PO-token-free clients first, 429 falls to single-client sets", async () => {
  const tried = [];
  const ytdl = {
    getInfo: async (id, opts) => {
      tried.push(opts.playerClients.join("+"));
      if (opts.playerClients.length > 1) throw httpErr(429);
      if (opts.playerClients[0] === "ANDROID") throw httpErr(429);
      return { formats: [], videoDetails: { title: "OK" } };
    }
  };
  const info = await zkMedia.fetchYtdlInfo(ytdl, "abc12345678", { sleep: async () => {} });
  assert.equal(info.videoDetails.title, "OK");
  // v2.9.9: ANDROID_VR+TV leads (PO-token-free), then TV alone.
  assert.deepEqual(tried, ["ANDROID_VR+TV", "TV"]);
  assert.deepEqual(zkMedia.YTDL_CLIENT_SETS[0], ["ANDROID_VR", "TV"]);
  assert.deepEqual(zkMedia.YTDL_CLIENT_SETS[zkMedia.YTDL_CLIENT_SETS.length - 1], ["WEB"]);
});

// ---------- resilient search + info ----------

test("searchYouTube: YouTube scrape 429 never surfaces when Piped search works", async () => {
  const deps = {
    pipedInstances: ["https://piped.example"],
    fetchJson: async () => ({
      items: [
        { url: "/watch?v=abc12345678", type: "stream", title: "Gaan", thumbnail: "https://i.ytimg.com/vi/abc12345678/hq.jpg", uploaderName: "Channel", duration: 213 }
      ]
    }),
    scrapeSearch: async () => { throw httpErr(429); }
  };
  const results = await zkMedia.searchYouTube("gaan", 6, deps);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "abc12345678");
  assert.equal(results[0].time, "3:33");
});

test("searchYouTube: Piped fail falls to Invidious; all fail -> English search box", async () => {
  const deps = {
    pipedSearch: async () => { throw httpErr(500); },
    invidiousInstances: ["https://inv.example"],
    fetchJson: async () => [
      { type: "video", title: "Inv Gaan", videoId: "xyz12345678", author: "Ch", lengthSeconds: 65, videoThumbnails: [{ quality: "medium", url: "/vi/xyz12345678/mq.jpg" }] }
    ],
    scrapeSearch: async () => { throw httpErr(429); }
  };
  const results = await zkMedia.searchYouTube("gaan", 6, deps);
  assert.equal(results[0].id, "xyz12345678");
  assert.equal(results[0].thumbnail, "https://inv.example/vi/xyz12345678/mq.jpg");

  await assert.rejects(
    zkMedia.searchYouTube("gaan", 6, {
      pipedSearch: async () => { throw httpErr(502); },
      invidiousSearch: async () => { throw httpErr(403); },
      scrapeSearch: async () => { throw httpErr(429); }
    }),
    (err) => {
      assert.equal(err.failures.length, 3);
      const box = zkMedia.searchErrorBox("audio", err);
      assert.match(box, /Search failed/);
      assert.match(box, /Piped server/);
      assert.match(box, /Invidious server/);
      assert.match(box, /rate limited/);
      assert.doesNotMatch(box, /An error occurred/);
      return true;
    }
  );
});

test("getVideoInfo: Piped 500 falls to Invidious metadata", async () => {
  const deps = {
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    fetchJson: async (url) => {
      if (url.includes("piped.example")) throw httpErr(500);
      return {
        title: "Inv Title",
        lengthSeconds: 213,
        viewCount: 1000,
        likeCount: 42,
        publishedText: "1 year ago",
        author: "Artist",
        authorId: "UC123",
        subCountText: "1.2M",
        videoThumbnails: [{ url: "/vi/abc12345678/hq.jpg" }],
        authorThumbnails: []
      };
    },
    scrapeInfo: async () => { throw httpErr(429); }
  };
  const info = await zkMedia.getVideoInfo("abc12345678", deps);
  assert.equal(info.title, "Inv Title");
  assert.equal(info.lengthSeconds, 213);
  assert.equal(info.channel.name, "Artist");
  assert.equal(info.channel.subscriberCount, 1200000);
  assert.equal(info.thumbnails[0].url, "https://inv.example/vi/abc12345678/hq.jpg");
});

// ---------- ytb: same chain, same Banglish boxes ----------

test("ytb: search 429 path and download all-fail both fail with ❌ reactions only", async () => {
  global.utils = {
    getStreamFromURL: async () => null,
    downloadFile: async () => {},
    formatNumber: (n) => String(n)
  };
  global.GoatBot = { onReply: new Map() };
  delete require.cache[require.resolve("../scripts/cmds/ytb.js")];
  const ytb = require("../scripts/cmds/ytb.js");

  const originalSearch = zkMedia.searchYouTube;
  const originalInfo = zkMedia.getVideoInfo;
  const originalDownload = zkMedia.downloadWithSources;
  const replies = [];
  const message = {
    reply: async (body, cb) => {
      replies.push(typeof body === "string" ? body : body.body);
      if (cb) cb(null, { messageID: "m1" });
      return { messageID: "m1" };
    },
    unsend: async () => {},
    SyntaxError: async () => {}
  };
  const getLang = (key, ...a) => `${key}:${a.join(",")}`;
  try {
    // Search: every source fails (scrape-style 429 included).
    zkMedia.searchYouTube = async () => {
      const err = new Error("All search sources failed");
      err.failures = [
        { label: "Piped server", reason: "server error (502)" },
        { label: "Invidious server", reason: "server blocked the request (403)" },
        { label: "YouTube direct", reason: "rate limited by the server (429)" }
      ];
      throw err;
    };
    // v2.9.78 spec change: final failures are ❌ reactions only, no error text.
    const reactions = [];
    const api = { setMessageReaction: async (e) => { reactions.push(e); }, unsendMessage: () => {} };
    await ytb.onStart({ args: ["-a", "gaan"], message, event: { senderID: "u1", messageID: "e1" }, commandName: "ytb", getLang, api });
    assert.equal(replies.length, 0, "no error box on search failure");
    assert.ok(reactions.includes("❌") && !reactions.includes("✅"), `reactions: ${reactions.join(",")}`);

    // Download: user picks result 1, info resolves, every download
    // source fails -> English box, never the raw upstream string.
    zkMedia.getVideoInfo = async () => ({
      videoId: "abc12345678",
      title: "Gaan",
      lengthSeconds: 213,
      viewCount: 1,
      likes: 0,
      uploadDate: "",
      chapters: [],
      thumbnails: [{ url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg" }],
      channel: { id: "", name: "Ch", thumbnails: [], subscriberCount: 0 }
    });
    zkMedia.downloadWithSources = async () => {
      const err = new Error("All download sources failed");
      err.failures = [
        { label: "Piped server", reason: "server blocked the request (403)" },
        { label: "Invidious server", reason: "network problem" },
        { label: "Cobalt server", reason: "YouTube requires login" },
        { label: "Song server (MP3 API)", reason: "no download link returned" },
        { label: "YouTube direct", reason: "rate limited by the server (429)" }
      ];
      throw err;
    };
    await ytb.onReply({
      event: { senderID: "u1", body: "1", messageID: "e2" },
      api,
      Reply: { messageID: "m0", result: [{ id: "abc12345678", title: "Gaan" }], type: "audio" },
      message,
      getLang
    });
    // v2.9.78 spec change: download failure = ❌ reaction only.
    assert.equal(replies.length, 0, "no error box on download failure");
    assert.ok(reactions.includes("❌"), `reactions: ${reactions.join(",")}`);
  } finally {
    zkMedia.searchYouTube = originalSearch;
    zkMedia.getVideoInfo = originalInfo;
    zkMedia.downloadWithSources = originalDownload;
  }
});

// ---------- v2.9.4: racing, instance health ----------

test("race: winner aborts losers and losers' files are cleaned up", async () => {
  const aborted = { cobalt: false, piped: false };
  const slowLoser = (key) => (videoId, type, dest, deps) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fs.writeFileSync(dest, MP3);
        resolve({ title: "Slow", format: "audio/mpeg" });
      }, 5000);
      deps.signal.addEventListener("abort", () => {
        aborted[key] = true;
        clearTimeout(timer);
        reject(new Error("aborted"));
      }, { once: true });
    });
  const deps = {
    invidiousDownload: async (videoId, type, dest) => {
      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(dest, FTYP);
      return { title: "Fast", format: "audio/mp4" };
    },
    cobaltDownload: slowLoser("cobalt"),
    innertubeDownload: slowLoser("innertube"),
    ytdlpDownload: slowLoser("ytdlp"),
    pipedDownload: slowLoser("piped")
  };
  const dest = tmpDest();
  try {
    const startedAt = Date.now();
    const result = await zkMedia.downloadWithSources(
      { videoId: "abc12345678", type: "audio", dest },
      deps
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(result.source, "invidious");
    assert.ok(elapsed < 1000, `race should finish fast, took ${elapsed}ms`);
    assert.equal(aborted.cobalt, true);
    assert.equal(aborted.piped, true);
    assert.ok(fs.readFileSync(dest).subarray(4, 8).toString() === "ftyp");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fs.existsSync(`${dest}.race-cobalt`), false);
    assert.equal(fs.existsSync(`${dest}.race-piped`), false);
    assert.equal(fs.existsSync(`${dest}.race-invidious`), false);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("race: all racers fail -> sequential fallback retries with full walks", async () => {
  let invidiousCalls = 0;
  const deps = {
    invidiousDownload: async (videoId, type, dest, d) => {
      invidiousCalls++;
      if (d.race) throw httpErr(403); // racer: single-shot fails
      fs.writeFileSync(dest, FTYP); // sequential walk succeeds
      return { title: "Fallback Win", format: "audio/mp4" };
    },
    cobaltDownload: async () => { throw httpErr(500); },
    innertubeDownload: async () => { throw httpErr(500); },
    ytdlpDownload: async () => { throw httpErr(500); },
    pipedDownload: async () => { throw httpErr(403); },
    resolveApi: async () => { throw new Error("API should not be reached"); },
    ytdlDownload: async () => { throw new Error("ytdl should not be reached"); }
  };
  const dest = tmpDest();
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "abc12345678", type: "audio", dest },
      deps
    );
    assert.equal(result.source, "invidious");
    assert.equal(result.title, "Fallback Win");
    assert.equal(invidiousCalls, 2, "race attempt + sequential attempt");
    assert.ok(result.timing.fallbackMs >= 0);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("race: racers receive tight clocks (3s resolve / 3s first byte / 15s audio total)", async () => {
  const seen = {};
  const deps = {
    invidiousDownload: async (videoId, type, dest, d) => {
      seen.resolveTimeoutMs = d.resolveTimeoutMs;
      seen.firstByteTimeoutMs = d.firstByteTimeoutMs;
      seen.totalTimeoutMs = d.totalTimeoutMs;
      seen.race = d.race;
      fs.writeFileSync(dest, FTYP);
      return { title: "Timed", format: "audio/mp4" };
    },
    cobaltDownload: async () => { throw httpErr(500); },
    innertubeDownload: async () => { throw httpErr(500); },
    ytdlpDownload: async () => { throw httpErr(500); },
    pipedDownload: async () => { throw httpErr(500); }
  };
  const dest = tmpDest();
  try {
    await zkMedia.downloadWithSources({ videoId: "abc12345678", type: "audio", dest }, deps);
    assert.equal(seen.race, true);
    assert.equal(seen.resolveTimeoutMs, 3000);
    assert.equal(seen.firstByteTimeoutMs, 3000);
    assert.equal(seen.totalTimeoutMs, 15000);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("orderInstances: fastest first, just-failed instance parked for 5 minutes", () => {
  const health = new Map();
  const now = 1000000;
  health.set("invidious:https://slow.example", { ewmaMs: 9000, failUntil: 0 });
  health.set("invidious:https://fast.example", { ewmaMs: 800, failUntil: 0 });
  health.set("invidious:https://down.example", { ewmaMs: 100, failUntil: now + 60000 });
  const ordered = zkMedia.orderInstances(
    "invidious",
    ["https://slow.example", "https://down.example", "https://fast.example", "https://new.example"],
    { instanceHealth: health, now: () => now }
  );
  assert.deepEqual(ordered, ["https://fast.example", "https://new.example", "https://slow.example"]);

  // After the cooldown expires the parked instance returns.
  const later = zkMedia.orderInstances(
    "invidious",
    ["https://down.example", "https://fast.example"],
    { instanceHealth: health, now: () => now + 61000 }
  );
  assert.equal(later[0], "https://down.example");
});

test("raceInvidious: skips a cooling-down instance and uses the next one", async () => {
  const health = new Map();
  health.set("invidious:https://yt.chocolatemoo53.com", { failUntil: Date.now() + 60000 });
  const fetched = [];
  const dest = tmpDest();
  const deps = {
    instanceHealth: health,
    invidiousInstances: ["https://yt.chocolatemoo53.com", "https://invidious.darkness.services"],
    fetchJson: async (url) => {
      fetched.push(url);
      return {
        title: "Darkness Song",
        adaptiveFormats: [
          { itag: "140", url: "https://cdn.example/a.m4a", type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: "130000" }
        ],
        formatStreams: []
      };
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, FTYP)
  };
  try {
    const result = await zkMedia.raceInvidious("abc12345678", "audio", dest, deps);
    assert.equal(result.instance, "https://invidious.darkness.services");
    assert.ok(fetched[0].startsWith("https://invidious.darkness.services/"));
    // Success is recorded for future ordering.
    assert.ok(health.get("invidious:https://invidious.darkness.services").ewmaMs >= 0);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadToFile: first-byte timeout aborts a hanging source fast", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) =>
    new Promise((resolve, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason), { once: true });
    });
  const dest = tmpDest();
  try {
    const startedAt = Date.now();
    await assert.rejects(
      zkMedia.downloadToFile("https://cdn.example/hang.mp3", dest, 1024, {
        firstByteTimeoutMs: 40,
        totalTimeoutMs: 5000
      }),
      /timeout/
    );
    assert.ok(Date.now() - startedAt < 1000);
    assert.equal(fs.existsSync(dest), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------- simplified sends: media only, one-line caption ----------
// User request (2026-12-18): _sing/_video send ONLY the finished
// media with a short one-line caption — no cover-card image, no
// progress box. The ⏳ -> ✅/❌ reaction is the progress signal.

function mediaMessage(events, reactions) {
  return {
    reply: async (form) => {
      events.push(form);
      return { messageID: `m${events.length}` };
    },
    reaction: async (emoji) => {
      reactions.push(emoji);
    },
    unsend: async () => {}
  };
}

test("mediaCaption: one line, artist appended only when it adds information", () => {
  assert.equal(zkMedia.mediaCaption("audio", "Gaan", "ZK Music"), "🎵 Gaan — ZK Music");
  assert.equal(zkMedia.mediaCaption("audio", "Gaan", ""), "🎵 Gaan");
  assert.equal(zkMedia.mediaCaption("audio", "Gaan", null), "🎵 Gaan");
  assert.equal(zkMedia.mediaCaption("audio", "Gaan | ZK Music", "ZK Music"), "🎵 Gaan | ZK Music");
  assert.equal(zkMedia.mediaCaption("audio", "Line one\nLine   two", "A"), "🎵 Line one Line two — A");
  assert.equal(zkMedia.mediaCaption("audio", "", ""), "🎵 Unknown title");
  assert.equal(zkMedia.mediaCaption("video", "Highlights", "Sports BD"), "🎬 Highlights — Sports BD");
});

test("fetchAndSend audio: exactly one audio message, one-line caption, no cover/progress", async () => {
  const events = [];
  const reactions = [];
  let coverCalls = 0;
  let thumbCalls = 0;
  const deps = {
    fetchThumb: async () => {
      thumbCalls++;
      return Buffer.alloc(8);
    },
    buildMusicCoverCard: async () => {
      coverCalls++;
      return Buffer.from("fake-jpeg");
    },
    downloadWithSources: async ({ dest }) => {
      await new Promise((r) => setTimeout(r, 30));
      fs.writeFileSync(dest, MP3);
      return { title: "Gaan", sendPath: dest, audioAsVideo: false, source: "invidious", timing: { totalMs: 30, raceMs: 30 } };
    }
  };
  await zkMedia.fetchAndSend(
    { type: "audio", videoId: "abc12345678", title: "Gaan", channel: "ZK Music", message: mediaMessage(events, reactions), event: { messageID: "u1" } },
    deps
  );
  assert.equal(events.length, 1, "exactly one message: the audio itself");
  assert.ok(events[0].attachment && !Array.isArray(events[0].attachment), "single attachment, no cover image");
  assert.equal(events[0].body, "🎵 Gaan — ZK Music");
  assert.ok(!events[0].body.includes("\n"), "caption is one line");
  assert.doesNotMatch(events[0].body, /Gaan ashtese|Download hocche/);
  assert.equal(events[0].effect, "magic");
  assert.equal(coverCalls, 0, "cover card is never rendered");
  assert.equal(thumbCalls, 0, "thumbnail is never fetched");
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("fetchAndSend audio (direct link): caption uses the downloaded title", async () => {
  zkMedia.clearSingCache(); // v2.9.78 spec change: song cache is per-videoId; isolate from earlier tests
  const events = [];
  const reactions = [];
  const deps = {
    downloadWithSources: async ({ dest }) => {
      fs.writeFileSync(dest, MP3);
      return { title: "Direct Gaan", sendPath: dest, audioAsVideo: false, source: "cobalt", timing: { totalMs: 5, raceMs: 5 } };
    }
  };
  await zkMedia.fetchAndSend(
    { type: "audio", videoId: "abc12345678", title: null, message: mediaMessage(events, reactions), event: { messageID: "u1" } },
    deps
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].body, "🎵 Direct Gaan");
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("fetchAndSend video: exactly one video message with a one-line caption", async () => {
  const events = [];
  const reactions = [];
  const deps = {
    downloadWithSources: async ({ dest }) => {
      fs.writeFileSync(dest, FTYP);
      return { title: "Match Highlights", sendPath: dest, audioAsVideo: false, source: "piped", timing: { totalMs: 5, raceMs: 5 } };
    }
  };
  await zkMedia.fetchAndSend(
    { type: "video", videoId: "abc12345678", title: "Match Highlights", channel: "Sports BD", message: mediaMessage(events, reactions), event: { messageID: "u1" } },
    deps
  );
  assert.equal(events.length, 1, "exactly one message: the video itself");
  assert.ok(events[0].attachment && !Array.isArray(events[0].attachment));
  assert.equal(events[0].body, "🎬 Match Highlights — Sports BD");
  assert.ok(!events[0].body.includes("\n"), "caption is one line");
  assert.doesNotMatch(events[0].body, /Download hocche|Gaan ashtese/);
  assert.equal(events[0].effect, "confetti");
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("fetchAndSend audioAsVideo fallback: still one message, one-line caption", async () => {
  zkMedia.clearSingCache(); // v2.9.78 spec change: song cache is per-videoId; isolate from earlier tests
  const events = [];
  const reactions = [];
  const deps = {
    downloadWithSources: async ({ dest }) => {
      const mp4Dest = dest.replace(/\.[^.]+$/, ".mp4");
      fs.writeFileSync(mp4Dest, FTYP);
      return { title: "Gaan", sendPath: mp4Dest, audioAsVideo: true, source: "video-backup", timing: { totalMs: 5, raceMs: null } };
    }
  };
  await zkMedia.fetchAndSend(
    { type: "audio", videoId: "abc12345678", title: "Gaan", message: mediaMessage(events, reactions), event: { messageID: "u1" } },
    deps
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].body, "🎵 Gaan (sent as video)");
  assert.ok(!events[0].body.includes("\n"), "caption is one line");
});

test("fetchAndSend: download failure sends nothing, reacts ❌, rethrows for the English box", async () => {
  zkMedia.clearSingCache(); // v2.9.78 spec change: song cache is per-videoId; isolate from earlier tests
  const events = [];
  const reactions = [];
  const deps = {
    downloadWithSources: async () => {
      const err = new Error("All download sources failed");
      err.failures = [
        { label: "Piped server", reason: "server blocked the request (403)" },
        { label: "Invidious server", reason: "network problem" }
      ];
      throw err;
    }
  };
  let caught = null;
  try {
    await zkMedia.fetchAndSend(
      { type: "audio", videoId: "abc12345678", title: "Gaan", message: mediaMessage(events, reactions), event: { messageID: "u1" } },
      deps
    );
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "failure must rethrow so the caller sends the error box");
  assert.equal(events.length, 0, "no progress/cover/media message on failure");
  assert.deepEqual(reactions, ["⏳", "❌"]);
  const box = zkMedia.downloadErrorBox("audio", caught);
  assert.match(box, /Song download failed\. Try again in a bit\./);
  assert.doesNotMatch(box, /Piped server/);
});

test("raceCobalt: empty tunnel gets one fresh-tunnel retry inside the race", async () => {
  const dest = tmpDest();
  let posts = 0;
  const deps = {
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: async () => {
      posts++;
      return { status: "tunnel", url: `https://cobalt.example/tunnel?id=${posts}`, filename: "Song.mp3" };
    },
    downloadFile: async (url, d) => fs.writeFileSync(d, url.endsWith("id=1") ? "" : MP3)
  };
  try {
    const result = await zkMedia.raceCobalt("abc12345678", "audio", dest, deps);
    assert.equal(result.title, "Song");
    assert.equal(posts, 2, "exactly one fresh-tunnel retry");
    assert.equal(fs.readFileSync(dest, "latin1").slice(0, 3), "ID3");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("raceCobalt: non-flake failure does not retry", async () => {
  let posts = 0;
  const deps = {
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: async () => {
      posts++;
      throw httpErr(500);
    },
    downloadFile: async () => {}
  };
  await assert.rejects(zkMedia.raceCobalt("abc12345678", "audio", tmpDest(), deps), /500/);
  assert.equal(posts, 1);
});

test("downloadToFile: trickling source aborts at the stall mark", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024)); // one drip, then silence
        opts.signal.addEventListener("abort", () => {
          try { controller.error(opts.signal.reason); } catch (_) {}
        }, { once: true });
      }
    });
    return new Response(stream, { status: 200, headers: { "content-length": "1048576" } });
  };
  const dest = tmpDest();
  try {
    const startedAt = Date.now();
    await assert.rejects(
      zkMedia.downloadToFile("https://cdn.example/trickle.mp3", dest, 2 * 1024 * 1024, {
        firstByteTimeoutMs: 5000,
        totalTimeoutMs: 60000,
        stallTimeoutMs: 60,
        stallMinBytes: 256 * 1024
      }),
      /stalled/
    );
    assert.ok(Date.now() - startedAt < 2000, "stall abort must beat the 60s total cap");
    assert.equal(fs.existsSync(dest), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
