"use strict";

// v2.9.21: yt-dlp source (args, rotation, ENOENT fast-fail),
// Innertube VISIONOS-first client walk, and the ytb
// no-progress-message rule (⏳ reaction only).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");

function tmpDest(ext = "mp4") {
  return path.join(os.tmpdir(), `zk-ytdlp-test-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
}

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypdash"), Buffer.alloc(64)]);

// Fake yt-dlp spawn: records args, optionally writes the output
// file the -o template points at, then closes with `code`.
function fakeSpawn({ code = 0, stdout = "", stderr = "", writeOutput = true, enoent = false, calls = [] } = {}) {
  return (bin, args) => {
    calls.push({ bin, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      if (enoent) {
        const err = new Error("spawn yt-dlp ENOENT");
        err.code = "ENOENT";
        child.emit("error", err);
        return;
      }
      if (writeOutput && code === 0) {
        const tpl = args[args.indexOf("-o") + 1];
        fs.writeFileSync(tpl.replace("%(ext)s", "mp4"), FTYP);
      }
      if (stdout) child.stdout.emit("data", Buffer.from(stdout));
      if (stderr) child.stderr.emit("data", Buffer.from(stderr));
      child.emit("close", code);
    });
    return child;
  };
}

// ---------- buildYtDlpArgs ----------

test("buildYtDlpArgs: video prefers avc1+mp4a ≤480p (v2.9.22 speed cap), -N 16, merges mp4, carries client + js runtime", () => {
  const args = zkMedia.buildYtDlpArgs({
    videoId: "abc12345678",
    type: "video",
    outTemplate: "/tmp/x.ytdlp.%(ext)s",
    client: "visionos",
    maxSize: 83 * 1024 * 1024
  });
  const fmt = args[args.indexOf("-f") + 1];
  assert.match(fmt, /vcodec\^=avc1/);
  assert.match(fmt, /height<=480/);
  assert.equal(args[args.indexOf("-N") + 1], "16");
  assert.equal(args[args.indexOf("--concurrent-fragments") + 1], "16");
  assert.ok(args.includes("--merge-output-format"));
  assert.ok(args.includes("mp4"));
  assert.ok(args.some((a) => a.startsWith("node:")), "js runtime points at the bot's node");
  assert.ok(args.includes("youtube:player_client=visionos"));
  assert.ok(args.includes("--max-filesize"));
  assert.equal(args.at(-1), "https://www.youtube.com/watch?v=abc12345678");
});

test("buildYtDlpArgs: audio takes mp4a bestaudio, no merge flag, no client by default", () => {
  const args = zkMedia.buildYtDlpArgs({
    videoId: "abc12345678",
    type: "audio",
    outTemplate: "/tmp/x.ytdlp.%(ext)s"
  });
  assert.match(args[args.indexOf("-f") + 1], /ba\[acodec\^=mp4a\]/);
  assert.ok(!args.includes("--merge-output-format"));
  assert.ok(!args.some((a) => a.includes("player_client")));
});

// ---------- downloadViaYtDlp ----------

test("downloadViaYtDlp: success moves output to dest and parses the title", async () => {
  const dest = tmpDest();
  const calls = [];
  try {
    const result = await zkMedia.downloadViaYtDlp("abc12345678", "video", dest, {
      ytDlpSpawn: fakeSpawn({ stdout: "ZK_TITLE:My Song\n", calls })
    });
    assert.equal(result.title, "My Song");
    assert.equal(result.format, "video/mp4");
    assert.ok(fs.readFileSync(dest).subarray(4, 8).toString() === "ftyp");
    assert.equal(calls.length, 1, "default client wins immediately");
    assert.equal(fs.existsSync(`${dest}.ytdlp.mp4`), false, "temp output moved, not copied");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadViaYtDlp: bot-check on default client rotates to visionos", async () => {
  const dest = tmpDest();
  const calls = [];
  let attempt = 0;
  const spawn = (bin, args) => {
    attempt++;
    if (attempt === 1) {
      return fakeSpawn({ code: 1, stderr: "ERROR: [youtube] Sign in to confirm you're not a bot", calls })(bin, args);
    }
    return fakeSpawn({ stdout: "ZK_TITLE:Rotated\n", calls })(bin, args);
  };
  try {
    const result = await zkMedia.downloadViaYtDlp("abc12345678", "video", dest, { ytDlpSpawn: spawn });
    assert.equal(result.title, "Rotated");
    assert.equal(calls.length, 2);
    assert.ok(!calls[0].args.some((a) => a.includes("player_client")), "first attempt: default clients");
    assert.ok(calls[1].args.includes("youtube:player_client=visionos"), "second attempt: visionos");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadViaYtDlp: missing binary fails fast without walking the rotation", async () => {
  const calls = [];
  await assert.rejects(
    zkMedia.downloadViaYtDlp("abc12345678", "video", tmpDest(), {
      ytDlpSpawn: fakeSpawn({ enoent: true, calls })
    }),
    /yt-dlp not available/
  );
  assert.equal(calls.length, 1);
  assert.match(zkMedia.shortReason(new Error("yt-dlp not available")), /downloader not available/);
});

test("raceYtDlp: single default-client attempt bounded by the race clock", async () => {
  const dest = tmpDest();
  const calls = [];
  try {
    const result = await zkMedia.raceYtDlp("abc12345678", "video", dest, {
      ytDlpSpawn: fakeSpawn({ stdout: "ZK_TITLE:Race Win\n", calls }),
      totalTimeoutMs: 60000
    });
    assert.equal(result.title, "Race Win");
    assert.equal(calls.length, 1);
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

test("downloadWithSources: yt-dlp race win skips every other source", async () => {
  const dest = tmpDest();
  const fail = async () => { throw new Error("should not run"); };
  try {
    const result = await zkMedia.downloadWithSources(
      { videoId: "abc12345678", type: "video", dest },
      {
        ytdlpDownload: async (videoId, type, d) => {
          fs.writeFileSync(d, FTYP);
          return { title: "Via yt-dlp", format: "video/mp4" };
        },
        innertubeDownload: fail,
        pipedDownload: fail,
        cobaltDownload: fail,
        invidiousDownload: fail,
        ytdlDownload: fail,
        resolveApi: fail
      }
    );
    assert.equal(result.source, "ytdlp");
    assert.equal(result.title, "Via yt-dlp");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- Innertube client walk ----------

test("Innertube: VISIONOS leads the client list", () => {
  assert.equal(zkMedia.INNERTUBE_CLIENTS[0], "VISIONOS");
  assert.ok(zkMedia.INNERTUBE_CLIENTS.includes("ANDROID_VR"));
});

test("downloadViaInnertube: 403 on first client re-resolves with the next client", async () => {
  const dest = tmpDest();
  let infoCalls = 0;
  const fakeClient = {
    session: { player: null },
    getBasicInfo: async () => {
      infoCalls++;
      if (infoCalls === 1) {
        // ANDROID_VR-style: resolves, but its URLs 403 below.
        return {
          playability_status: { status: "OK" },
          basic_info: { title: "Blocked Client" },
          streaming_data: {
            formats: [{ itag: 18, has_audio: true, has_video: true, height: 360, mime_type: "video/mp4", url: "https://rr.example/blocked" }],
            adaptive_formats: []
          }
        };
      }
      return {
        playability_status: { status: "OK" },
        basic_info: { title: "VisionOS Win" },
        streaming_data: {
          formats: [{ itag: 18, has_audio: true, has_video: true, height: 360, mime_type: "video/mp4", url: "https://rr.example/ok" }],
          adaptive_formats: []
        }
      };
    }
  };
  try {
    const result = await zkMedia.downloadViaInnertube("abc12345678", "video", dest, {
      innertubeClient: fakeClient,
      innertubeClients: ["ANDROID_VR", "VISIONOS"],
      downloadChunks: async (url, d) => {
        if (url.includes("blocked")) {
          const err = new Error("Download failed (HTTP 403)");
          err.status = 403;
          throw err;
        }
        fs.writeFileSync(d, FTYP);
      }
    });
    assert.equal(result.title, "VisionOS Win");
    assert.equal(infoCalls, 2, "second client re-resolved after the 403");
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- racer pair fallthrough ----------

test("raceInvidious: dead muxed URL falls through to the adaptive pair + mux", async () => {
  const dest = tmpDest();
  const pairData = {
    title: "Pair Win",
    formatStreams: [{ url: "https://rr.example/muxed18", itag: 18, resolution: "360p", type: "video/mp4" }],
    adaptiveFormats: [
      { url: "https://rr.example/v720", itag: 136, type: 'video/mp4; codecs="avc1.64001F"', qualityLabel: "720p" },
      { url: "https://rr.example/a140", itag: 140, type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 }
    ]
  };
  try {
    const result = await zkMedia.raceInvidious("abc12345678", "video", dest, {
      invidiousInstances: ["https://inv.example"],
      fetchJson: async () => pairData,
      downloadFile: async (url, d) => {
        if (url.includes("muxed18")) {
          const err = new Error("Download failed (HTTP 400)");
          err.status = 400;
          throw err;
        }
        fs.writeFileSync(d, FTYP);
      },
      downloadChunks: async (url, d) => fs.writeFileSync(d, FTYP),
      muxAudioVideo: async (v, a, d) => fs.writeFileSync(d, FTYP)
    });
    assert.equal(result.title, "Pair Win");
    assert.match(result.format, /muxed/);
    assert.ok(fs.existsSync(dest));
  } finally {
    fs.rmSync(dest, { force: true });
  }
});

// ---------- ytb: no progress message ----------

test("ytb: reply-number downloads silently (⏳ reaction only, no Downloading message)", async () => {
  global.utils = {
    getStreamFromURL: async () => null,
    downloadFile: async () => {},
    formatNumber: (n) => String(n)
  };
  global.GoatBot = { onReply: new Map() };
  delete require.cache[require.resolve("../scripts/cmds/ytb.js")];
  const ytb = require("../scripts/cmds/ytb.js");

  const originalDownload = zkMedia.downloadWithSources;
  const replies = [];
  const reactions = [];
  const message = {
    reply: async (body, cb) => {
      replies.push(body);
      if (cb) cb(null, { messageID: "m1" });
      return { messageID: "m1" };
    },
    reaction: async (emoji) => { reactions.push(emoji); },
    unsend: async () => {},
    SyntaxError: async () => {}
  };
  const getLang = (key, ...a) => `${key}:${a.join(",")}`;
  try {
    zkMedia.downloadWithSources = async ({ dest }) => {
      fs.writeFileSync(dest, FTYP);
      return { title: "Silent Song", sendPath: dest, source: "ytdlp" };
    };
    await ytb.onReply({
      event: { senderID: "u1", body: "1", messageID: "user-msg-1" },
      api: { unsendMessage: () => {} },
      Reply: { messageID: "m0", result: [{ id: "abc12345678", title: "Silent Song" }], type: "video" },
      message,
      getLang
    });
    const texts = replies.map((r) => (typeof r === "string" ? r : r.body || ""));
    assert.ok(!texts.some((t) => /Downloading/i.test(t)), `no progress message, got: ${JSON.stringify(texts)}`);
    assert.equal(replies.length, 1, "only the finished media is sent");
    assert.ok(replies[0].attachment, "the single reply carries the video attachment");
    assert.match(texts[0], /Silent Song/);
    assert.deepEqual(reactions, ["⏳", "✅"], "reaction feedback replaces the progress message");
  } finally {
    zkMedia.downloadWithSources = originalDownload;
  }
});
