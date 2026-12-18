// ============================================
//  zkMedia.js — shared YouTube song/video helper
//  Used by: sing.js, video.js
//  Author : ZK Zihad
//
//  Download flow:
//    1) David Cyril API (ytmp3 / ytmp4)
//    2) Fallback: @distube/ytdl-core (local)
// ============================================

const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { zkBox, simpleBox } = require("./zkBox.js");

const API_BASE = "https://apis.davidcyril.name.ng";
const MAX_AUDIO_SIZE = 26 * 1024 * 1024; // 26MB — Messenger audio limit
const MAX_VIDEO_SIZE = 83 * 1024 * 1024; // 83MB — Messenger video limit
const TMP_DIR = path.join(__dirname, "..", "tmp");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// ---------- download error helpers ----------
// v2.9.2: a 403 from one source must never be the end of the road.
// Download CDNs (googlevideo, API mirrors) often reject bare requests
// from datacenter IPs or serve short-lived signed URLs, so every
// download carries browser-like headers and every source retries with
// a freshly resolved URL before the next source is tried.

function browserHeaders(url) {
  let referer = "https://www.youtube.com/";
  try {
    const host = new URL(url).hostname;
    if (/davidcyril/i.test(host)) referer = `${API_BASE}/`;
    else if (!/googlevideo|youtube|ytimg/i.test(host)) referer = new URL(url).origin + "/";
  } catch (_) {}
  return {
    "User-Agent": UA,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: referer
  };
}

function httpError(status, context = "Download failed") {
  const err = new Error(`${context} (HTTP ${status})`);
  err.status = status;
  return err;
}

function errorStatus(err) {
  if (!err) return null;
  if (Number.isFinite(err.status)) return err.status;
  const m = String(err.message || err).match(/HTTP\s+(\d{3})/i);
  return m ? Number(m[1]) : null;
}

function isRetryableDownloadError(err) {
  const status = errorStatus(err);
  if (status) return [403, 404, 408, 410, 429].includes(status) || status >= 500;
  const msg = String(err?.message || err || "");
  if (/too large|empty/i.test(msg)) return false;
  return true; // network/timeout style failures deserve a fresh-URL retry
}

function shortReason(err) {
  const status = errorStatus(err);
  if (status === 403) return "server block koreche (403)";
  if (status === 404) return "link pawa jayni (404)";
  if (status === 410) return "link expire hoye geche (410)";
  if (status === 429) return "beshi request, server thamiye diyeche (429)";
  if (status && status >= 500) return `server error (${status})`;
  const msg = String(err?.message || err || "unknown error");
  if (/too large/i.test(msg)) return "file Messenger er jonno beshi boro";
  if (/timed?\s*out|timeout|abort/i.test(msg)) return "network timeout";
  if (/fetch failed|network|ECONN|ENOTFOUND|socket/i.test(msg)) return "network somosya";
  if (/no suitable format|no format/i.test(msg)) return "upojukto format pawa jayni";
  if (/did not return a download link/i.test(msg)) return "download link dey ni";
  return msg.length > 80 ? msg.slice(0, 77) + "..." : msg;
}

function downloadErrorBox(type, err) {
  const title = type === "audio" ? "Sing" : "Video";
  if (Array.isArray(err?.failures) && err.failures.length) {
    return simpleBox(title, [
      "Download fail hoise. Sob source try korechi:",
      ...err.failures.map((f) => `• ${f.label}: ${f.reason}`),
      "Ektu pore abar try koro, ba onno gaan/video try koro."
    ], "❌");
  }
  return simpleBox(title, [`Download fail hoise: ${shortReason(err)}`], "❌");
}

// ---------- utils ----------

function extractVideoId(input = "") {
  const match = String(input).match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|v\/)|youtu\.be\/)([\w-]{11})/
  );
  if (match) return match[1];
  if (/^[\w-]{11}$/.test(String(input).trim())) return String(input).trim();
  return null;
}

function isYouTubeUrl(input = "") {
  return /youtube\.com|youtu\.be/.test(String(input));
}

function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

function findDownloadUrl(data, type) {
  // Walk the API response and find the most likely download URL.
  const ext = type === "audio" ? /\.(mp3|m4a|opus|ogg)(\?|$)/i : /\.(mp4|webm|mkv)(\?|$)/i;
  const preferredKeys = ["download", "downloadUrl", "download_url", "url", "link", "audio", "video", "result", "file"];
  const candidates = [];

  function walk(node, keyHint = "") {
    if (!node) return;
    if (typeof node === "string") {
      if (/^https?:\/\//.test(node)) candidates.push({ url: node, keyHint });
      return;
    }
    if (Array.isArray(node)) return node.forEach((n) => walk(n, keyHint));
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, k.toLowerCase());
    }
  }
  walk(data);

  const withExt = candidates.find((c) => ext.test(c.url));
  if (withExt) return withExt.url;
  const byKey = candidates.find((c) => preferredKeys.includes(c.keyHint));
  if (byKey) return byKey.url;
  const notThumb = candidates.find((c) => !/thumb|image|jpg|png|webp/i.test(c.url));
  return notThumb?.url || candidates[0]?.url || null;
}

function findTitle(data) {
  if (!data || typeof data !== "object") return null;
  return (
    data.title ||
    data.result?.title ||
    data.data?.title ||
    data.info?.title ||
    null
  );
}

// ---------- http helpers (fetch first, axios fallback) ----------
// Node 18+ e global fetch ache — proxy/hosting environment e axios er cheye
// beshi reliable. Node 16 hole axios fallback kaj korbe.

async function httpGetText(url) {
  if (typeof fetch === "function") {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  }
  const res = await axios.get(url, { headers: { "User-Agent": UA }, timeout: 30000 });
  return String(res.data);
}

async function httpGetJson(url) {
  if (typeof fetch === "function") {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error(`Invalid API response (HTTP ${res.status})`);
    }
    if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
    return data;
  }
  const res = await axios.get(url, { headers: { "User-Agent": UA }, timeout: 60000 });
  return res.data;
}

// ---------- search ----------

async function searchYouTube(keyword, limit = 6) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}`;
  const html = await httpGetText(url);
  const marker = "ytInitialData = ";
  const start = html.indexOf(marker);
  if (start === -1) throw new Error("YouTube search failed");
  const jsonText = html.slice(start + marker.length).split(";</script>")[0];
  const data = JSON.parse(jsonText);

  const results = [];
  const seen = new Set();

  function walk(node) {
    if (!node || results.length >= limit) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== "object") return;

    const v = node.videoRenderer;
    if (v?.videoId && v?.lengthText?.simpleText && !seen.has(v.videoId)) {
      seen.add(v.videoId);
      results.push({
        id: v.videoId,
        title: v.title?.runs?.[0]?.text || "Unknown title",
        time: v.lengthText.simpleText,
        channel: v.ownerText?.runs?.[0]?.text || "Unknown channel",
        thumbnail: v.thumbnail?.thumbnails?.slice(-1)[0]?.url || ""
      });
      return;
    }
    Object.values(node).forEach(walk);
  }

  walk(data);
  return results;
}

// ---------- download: API first ----------

async function downloadViaApi(videoUrl, type) {
  const endpoint = type === "audio" ? "ytmp3" : "ytmp4";
  let lastErr;
  // API majhe majhe 404 dey "try again" bole — retry koro.
  // v2.2 audit: ytmp4 live-verified working; ytmp3 returned 404 on every
  // attempt during testing, so audio relies on the ytdl-core fallback and
  // then the ytmp4-as-video last resort in fetchAndSend.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const data = await httpGetJson(
        `${API_BASE}/download/${endpoint}?url=${encodeURIComponent(videoUrl)}`
      );
      const downloadUrl = findDownloadUrl(data, type);
      if (!downloadUrl) throw new Error("API did not return a download link");
      return { downloadUrl, title: findTitle(data) };
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  throw lastErr;
}

async function downloadToFile(url, dest, maxSize) {
  await fs.ensureDir(path.dirname(dest));
  const { pipeline } = require("stream/promises");
  const { Transform, Readable } = require("stream");
  const headers = browserHeaders(url);
  let downloaded = 0;
  const counter = new Transform({
    transform(chunk, enc, cb) {
      downloaded += chunk.length;
      if (downloaded > maxSize) return cb(new Error("File too large for Messenger"));
      cb(null, chunk);
    }
  });

  try {
    if (typeof fetch === "function") {
      const res = await fetch(url, { headers, redirect: "follow" });
      if (!res.ok || !res.body) throw httpError(res.status);
      const total = Number(res.headers.get("content-length") || 0);
      if (total && total > maxSize) {
        throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);
      }
      await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(dest));
      return dest;
    }

    const res = await axios.get(url, {
      responseType: "stream",
      timeout: 120000,
      headers,
      maxRedirects: 5
    });
    const total = Number(res.headers["content-length"] || 0);
    if (total && total > maxSize) {
      res.data.destroy();
      throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);
    }
    await pipeline(res.data, counter, fs.createWriteStream(dest));
    return dest;
  } catch (err) {
    // Partial file rekhe next source ke confuse koro na.
    await fs.remove(dest).catch(() => {});
    if (err?.response?.status && !err.status) err.status = err.response.status;
    throw err;
  }
}

// One API source = resolve a FRESH download URL, then download it.
// A 403/410 usually means the signed URL expired or the CDN rejected
// that URL, so retry once with a newly resolved URL instead of
// reusing the dead one.
async function tryApiSource(videoUrl, type, dest, maxSize, deps = {}) {
  const resolveApi = deps.resolveApi || downloadViaApi;
  const downloadFile = deps.downloadFile || downloadToFile;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const apiResult = await resolveApi(videoUrl, type);
      if (!apiResult?.downloadUrl) throw new Error("API did not return a download link");
      await downloadFile(apiResult.downloadUrl, dest, maxSize);
      return { title: apiResult.title || null };
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isRetryableDownloadError(err)) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// ---------- download: ytdl-core fallback ----------

// Ordered format candidates. Audio: opus 251, then m4a 140/139, then
// the lower opus itags. Video: muxed 22 (720p), then 18 (360p), then
// other muxed formats. A 403 on one itag often clears on another.
function pickYtdlFormats(formats, type) {
  const list = Array.isArray(formats) ? formats.filter((f) => f && f.url) : [];
  const byItag = (itag) => list.find((f) => Number(f.itag) === itag);
  const picked = [];
  const add = (f) => {
    if (f && !picked.some((p) => p.itag === f.itag && p.url === f.url)) picked.push(f);
  };

  if (type === "audio") {
    [251, 140, 139, 250, 249].forEach((itag) => add(byItag(itag)));
    const audioOnly = list
      .filter((f) => f.hasAudio && !f.hasVideo)
      .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0));
    audioOnly.forEach(add);
  } else {
    [22, 18].forEach((itag) => add(byItag(itag)));
    const muxed = list
      .filter((f) => f.hasVideo && f.hasAudio)
      .sort((a, b) => (b.height || 0) - (a.height || 0));
    muxed.filter((f) => (f.height || 0) <= 720).forEach(add);
    muxed.forEach(add);
  }
  return picked.slice(0, 3);
}

async function downloadViaYtdl(videoId, type, dest, deps = {}) {
  const ytdl = deps.ytdlImpl || require("@distube/ytdl-core");
  const downloadFile = deps.downloadFile || downloadToFile;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const fetchInfo = () =>
    ytdl.getInfo(videoId, { requestOptions: { headers: browserHeaders(videoUrl) } });

  async function tryCandidates(info) {
    const candidates = pickYtdlFormats(info.formats, type);
    if (!candidates.length) throw new Error("No suitable format found");
    let lastErr;
    for (const format of candidates) {
      const size = Number(format.contentLength || 0);
      if (size && size > maxSize) {
        lastErr = new Error(`File too large (${(size / 1048576).toFixed(1)}MB)`);
        continue;
      }
      try {
        await downloadFile(format.url, dest, maxSize);
        return;
      } catch (fileErr) {
        lastErr = fileErr;
      }
      // Direct URL fail hole ytdl stream diye try koro
      try {
        await fs.ensureDir(path.dirname(dest));
        const { pipeline } = require("stream/promises");
        const { Transform } = require("stream");
        let downloaded = 0;
        const counter = new Transform({
          transform(chunk, enc, cb) {
            downloaded += chunk.length;
            if (downloaded > maxSize) return cb(new Error("File too large for Messenger"));
            cb(null, chunk);
          }
        });
        // pipeline use korle stream error thikmoto catch hoy, bot crash kore na
        await pipeline(ytdl(videoId, { format }), counter, fs.createWriteStream(dest));
        return;
      } catch (streamErr) {
        lastErr = streamErr;
        await fs.remove(dest).catch(() => {});
      }
    }
    throw lastErr || new Error("No suitable format found");
  }

  let info = await fetchInfo();
  const title = info.videoDetails?.title;
  try {
    await tryCandidates(info);
  } catch (err) {
    if (!isRetryableDownloadError(err)) throw err;
    // Signed URLs expire / get rejected: fresh info, fresh signatures.
    info = await fetchInfo();
    await tryCandidates(info);
  }
  return { title };
}

// ---------- source chain ----------
// API -> YouTube direct (ytdl) -> (audio only) MP4 backup. A failure
// in one source ALWAYS falls through to the next; the user only sees
// an error after every source failed, with each source's reason.

async function downloadWithSources({ videoId, type, dest, allowVideoBackup = true }, deps = {}) {
  const isAudio = type === "audio";
  const maxSize = isAudio ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const failures = [];

  const sources = [
    {
      id: "api",
      label: isAudio ? "Gaaner server (MP3 API)" : "Video server (MP4 API)",
      run: async () => {
        const r = await tryApiSource(videoUrl, type, dest, maxSize, deps);
        return { title: r.title, sendPath: dest, audioAsVideo: false };
      }
    },
    {
      id: "ytdl",
      label: "YouTube direct",
      run: async () => {
        const ytdlDownload = deps.ytdlDownload || downloadViaYtdl;
        const r = await ytdlDownload(videoId, type, dest, deps);
        return { title: r.title, sendPath: dest, audioAsVideo: false };
      }
    }
  ];

  if (isAudio && allowVideoBackup) {
    sources.push({
      id: "video-backup",
      label: "Video backup (MP4)",
      run: async () => {
        const mp4Dest = dest.replace(/\.[^.]+$/, ".mp4");
        const r = await tryApiSource(videoUrl, "video", mp4Dest, MAX_VIDEO_SIZE, deps);
        return { title: r.title, sendPath: mp4Dest, audioAsVideo: true };
      }
    });
  }

  for (const source of sources) {
    try {
      const result = await source.run();
      return { ...result, source: source.id, failures };
    } catch (err) {
      failures.push({ source: source.id, label: source.label, reason: shortReason(err) });
    }
  }

  const err = new Error(
    "Sob download source fail hoise: " +
      failures.map((f) => `${f.label} — ${f.reason}`).join("; ")
  );
  err.failures = failures;
  throw err;
}

// ---------- main flow ----------

async function fetchAndSend({ type, videoId, title, message }) {
  const isAudio = type === "audio";
  const maxSize = isAudio ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const ext = isAudio ? "mp3" : "mp4";
  const dest = path.join(TMP_DIR, `zk_${videoId}_${Date.now()}.${ext}`);
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const waitMsg = await message.reply(simpleBox(
    `Downloading ${isAudio ? "song" : "video"}`,
    [...(title ? [`"${title}"`] : []), "⏳ Ektu wait koro."],
    isAudio ? "🎵" : "🎬"
  ));

  let finalTitle = title || "Unknown title";
  let sendPath = dest;
  let audioAsVideo = false;
  try {
    // Source chain: API (fresh-URL retry) -> YouTube direct (multi-format
    // ytdl) -> MP4 backup for audio. Ekta source fail hole porer ta
    // automatically try hobe; error shudhu shob fail holei user dekhbe.
    const result = await downloadWithSources({ videoId, type, dest });
    if (result.title) finalTitle = result.title;
    sendPath = result.sendPath;
    audioAsVideo = result.audioAsVideo;

    const stat = await fs.stat(sendPath).catch(() => null);
    if (!stat || stat.size === 0) throw new Error("Downloaded file is empty");

    // Music cover sticker card (audio request hole cover card + file ekshathe,
    // audio-as-video fallback holeo cover card jabe)
    let coverPath = null;
    const attachments = [];
    if (isAudio) {
      try {
        const { buildMusicCoverCard } = require("./zkFca.js");
        let thumbBuffer = null;
        try {
          const thumbRes = await fetch(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, {
            headers: { "User-Agent": UA }
          });
          if (thumbRes.ok) thumbBuffer = Buffer.from(await thumbRes.arrayBuffer());
        } catch (_) {}
        const card = await buildMusicCoverCard({
          title: finalTitle,
          channel: "",
          duration: "",
          thumbnailBuffer: thumbBuffer
        });
        if (card) {
          coverPath = path.join(TMP_DIR, `zk_cover_${videoId}_${Date.now()}.jpg`);
          await fs.writeFile(coverPath, card);
          attachments.push(fs.createReadStream(coverPath));
        }
      } catch (_) {
        coverPath = null;
      }
    }
    attachments.push(fs.createReadStream(sendPath));

    const form = {
      body: simpleBox(finalTitle, [
        `🔗 ${videoUrl}`,
        ...(audioAsVideo ? ["⚠️ Audio download fail hoise, tai video hishebe pathalam."] : [])
      ], isAudio ? "🎵" : "🎬"),
      attachment: attachments.length === 1 ? attachments[0] : attachments
    };
    // Messenger send effect: music = magic sparkles, video = confetti
    form.effect = isAudio ? "magic" : "confetti";
    form.text_effect_id = isAudio ? "5" : "4";
    form.text_effect_ids = [form.text_effect_id];

    try {
      await message.reply(form);
    } catch (sendErr) {
      // Effect/attachment combo fail hole plain file pathao
      await message.reply({
        body: form.body,
        attachment: fs.createReadStream(sendPath)
      });
    }
    if (coverPath) await fs.remove(coverPath).catch(() => {});
  } finally {
    await fs.remove(dest).catch(() => {});
    if (sendPath !== dest) await fs.remove(sendPath).catch(() => {});
    if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
  }
}

async function handleRequest({ type, args, message, event, commandName }) {
  const query = args.join(" ").trim();
  const isAudio = type === "audio";
  const cmdName = isAudio ? "sing" : "video";

  if (!query) {
    return message.reply(simpleBox("Usage", [
      `/${cmdName} <${isAudio ? "song name" : "video name"}>`,
      `/${cmdName} <YouTube link>`
    ], "💡"));
  }

  // Direct YouTube link
  if (isYouTubeUrl(query)) {
    const videoId = extractVideoId(query);
    if (!videoId) return message.reply(simpleBox(isAudio ? "Sing" : "Video", ["Vul YouTube link. Sothik link dao."], "❌"));
    try {
      return await fetchAndSend({ type, videoId, title: null, message });
    } catch (err) {
      return message.reply(downloadErrorBox(type, err));
    }
  }

  // Search by name
  let results;
  try {
    results = await searchYouTube(query, 6);
  } catch (err) {
    return message.reply(simpleBox(isAudio ? "Sing" : "Video", [`Search fail hoise: ${err.message}`], "❌"));
  }
  if (!results.length) {
    return message.reply(simpleBox(isAudio ? "Sing" : "Video", [`"${query}" diye kichu pawa gelo na. Onno naam diye try koro.`], "⭕"));
  }

  const body = zkBox({
    title: `"${query}" er jonno ${results.length} ta result`,
    icon: "🔍",
    sections: [
      {
        lines: results.flatMap((r, i) => [
          `${i + 1}. ${r.title}`,
          `⏱️ ${r.time} | 📺 ${r.channel}`,
          ""
        ]).slice(0, -1)
      },
      { lines: ["👉 Number diye reply dao (1-6), cancel korte onno kichu likho."] }
    ]
  });

  const attachments = [];
  if (typeof global.utils?.getStreamFromURL === "function") {
    for (const r of results) {
      if (r.thumbnail) {
        try {
          attachments.push(await global.utils.getStreamFromURL(r.thumbnail));
        } catch (_) {}
      }
    }
  }

  const sent = await message.reply(
    attachments.length ? { body, attachment: attachments } : body
  );

  if (sent?.messageID && global.GoatBot?.onReply) {
    global.GoatBot.onReply.set(sent.messageID, {
      commandName,
      messageID: sent.messageID,
      author: event.senderID,
      type,
      results
    });
  }
}

async function handleReply({ type, event, message, Reply, api }) {
  if (event.senderID !== Reply.author) return;

  const choice = parseInt((event.body || "").trim(), 10);
  const results = Reply.results || [];

  if (api && Reply.messageID) api.unsendMessage(Reply.messageID).catch(() => {});

  if (isNaN(choice) || choice < 1 || choice > results.length) {
    return; // cancel
  }

  const picked = results[choice - 1];
  try {
    await fetchAndSend({ type, videoId: picked.id, title: picked.title, message });
  } catch (err) {
    return message.reply(downloadErrorBox(type, err));
  }
}

module.exports = {
  searchYouTube,
  extractVideoId,
  isYouTubeUrl,
  formatDuration,
  handleRequest,
  handleReply,
  fetchAndSend,
  downloadViaApi,
  downloadToFile,
  downloadWithSources,
  downloadViaYtdl,
  tryApiSource,
  pickYtdlFormats,
  browserHeaders,
  shortReason,
  downloadErrorBox
};
