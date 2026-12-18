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
  let downloaded = 0;
  const counter = new Transform({
    transform(chunk, enc, cb) {
      downloaded += chunk.length;
      if (downloaded > maxSize) return cb(new Error("File too large for Messenger"));
      cb(null, chunk);
    }
  });

  if (typeof fetch === "function") {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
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
    headers: { "User-Agent": UA },
    maxRedirects: 5
  });
  const total = Number(res.headers["content-length"] || 0);
  if (total && total > maxSize) {
    res.data.destroy();
    throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);
  }
  await pipeline(res.data, counter, fs.createWriteStream(dest));
  return dest;
}

// ---------- download: ytdl-core fallback ----------

async function downloadViaYtdl(videoId, type, dest) {
  const ytdl = require("@distube/ytdl-core");
  const info = await ytdl.getInfo(videoId);
  const title = info.videoDetails.title;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;

  let format;
  if (type === "audio") {
    format = ytdl.chooseFormat(info.formats, { quality: "highestaudio", filter: "audioonly" });
  } else {
    const muxed = info.formats
      .filter((f) => f.hasVideo && f.hasAudio)
      .sort((a, b) => (b.height || 0) - (a.height || 0));
    format = muxed.find((f) => (f.height || 0) <= 720) || muxed[0];
  }
  if (!format) throw new Error("No suitable format found");

  // Prothome axios diye format URL ta download koro (proxy-friendly),
  // fail hole ytdl stream diye try koro
  try {
    await downloadToFile(format.url, dest, maxSize);
  } catch (axiosErr) {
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
  }

  return { title };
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
    try {
      const apiResult = await downloadViaApi(videoUrl, type);
      if (apiResult.title) finalTitle = apiResult.title;
      await downloadToFile(apiResult.downloadUrl, dest, maxSize);
    } catch (apiErr) {
      try {
        // API fail hole local ytdl-core diye try koro
        const ytdlResult = await downloadViaYtdl(videoId, type, dest);
        if (ytdlResult.title) finalTitle = ytdlResult.title;
      } catch (ytdlErr) {
        if (!isAudio) throw ytdlErr;
        // Audio shob fail hole last resort: video API diye MP4 pathao,
        // jate user ontoto gaan ta shunte pare
        const videoApi = await downloadViaApi(videoUrl, "video");
        if (videoApi.title) finalTitle = videoApi.title;
        sendPath = path.join(TMP_DIR, `zk_${videoId}_${Date.now()}.mp4`);
        await downloadToFile(videoApi.downloadUrl, sendPath, MAX_VIDEO_SIZE);
        audioAsVideo = true;
      }
    }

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
      return message.reply(simpleBox(isAudio ? "Sing" : "Video", [`Download fail hoise: ${err.message}`], "❌"));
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
    return message.reply(simpleBox(type === "audio" ? "Sing" : "Video", [`Download fail hoise: ${err.message}`], "❌"));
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
  downloadToFile
};
