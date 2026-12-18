// ============================================
//  zkMedia.js — shared YouTube song/video helper
//  Used by: sing.js, video.js, ytb.js
//  Author : ZK Zihad
//
//  Download flow (YouTube blocks datacenter IPs, so the resilient
//  third-party sources run BEFORE anything that talks to YouTube
//  directly from this host):
//    1) Piped API instances
//    2) Invidious instances
//    3) Cobalt public instance (keyless)
//    4) David Cyril API (ytmp3 / ytmp4)
//    5) @distube/ytdl-core (multi player-client)
//    6) MP4 backup (audio only)
//  Search and video-info use the same resilient sources first and
//  only scrape youtube.com as the last resort.
// ============================================

const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { zkBox, simpleBox } = require("./zkBox.js");

const API_BASE = "https://apis.davidcyril.name.ng";

// Resilient source instances, live-verified from a datacenter VM on
// 2026-12-18 (real video ID, Range download of the audio/video bytes):
// - Piped: /search 200 with results and /streams 200 with a working
//   muxed itag-18 proxy download (206 video/mp4). audioStreams were
//   empty and some videos returned 500 SignInConfirmNotBot, so Piped
//   audio falls through to Invidious when it has no audio stream.
// - Invidious: /api/v1/videos + /api/v1/search 200, adaptive audio
//   downloads 206 audio/mp4 (ftypdash bytes verified).
// - Cobalt: keyless POST / returned tunnel URLs whose bytes verified
//   as real MP3 (ID3 header) and MP4 (ftypisom).
// Instances that failed live checks (403/410/502/auth-required) are
// intentionally not listed. Each list can be overridden with a
// comma-separated env var when instances rotate.
function envInstances(name, fallback) {
  const raw = String(process.env[name] || "").trim();
  if (!raw) return fallback;
  const list = raw.split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return list.length ? list : fallback;
}

const PIPED_INSTANCES = envInstances("ZK_PIPED_INSTANCES", [
  "https://api.piped.private.coffee",
  "https://pipedapi.ducks.party"
]);
const INVIDIOUS_INSTANCES = envInstances("ZK_INVIDIOUS_INSTANCES", [
  "https://yt.chocolatemoo53.com",
  "https://invidious.darkness.services",
  "https://invidious.f5.si"
]);
const COBALT_INSTANCES = envInstances("ZK_COBALT_INSTANCES", [
  "https://api.cobalt.liubquanti.click"
]);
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
  if (/fetch failed|network|ECONN|ENOTFOUND|socket|other side closed/i.test(msg)) return "network somosya";
  if (/no suitable format|no format/i.test(msg)) return "upojukto format pawa jayni";
  if (/did not return a download link/i.test(msg)) return "download link dey ni";
  if (/sign in to confirm|not a bot|LOGIN_REQUIRED|SignInConfirmNotBot/i.test(msg)) return "YouTube bot bole block koreche";
  if (/youtube\.login/i.test(msg)) return "YouTube login chaiche";
  if (/auth\.jwt|auth\.turnstile|api key|api-key/i.test(msg)) return "server key chaiche";
  if (/invalid media|not audio\/video/i.test(msg)) return "server thikmoto file dey ni";
  if (/empty/i.test(msg)) return "file khali esheche";
  if (/cannot get video info|cannot search/i.test(msg)) return "YouTube theke info ana jayni";
  return msg.length > 80 ? msg.slice(0, 77) + "..." : msg;
}

// Every media failure reaches the user through one of these Banglish
// boxes: which sources were tried and, in plain words, why each one
// failed. Raw upstream strings ("An error occurred: HTTP 429") must
// never be replied directly.
function sourceErrorBox(title, err, headline) {
  if (Array.isArray(err?.failures) && err.failures.length) {
    return simpleBox(title, [
      headline,
      ...err.failures.map((f) => `• ${f.label}: ${f.reason}`),
      "Ektu pore abar try koro, ba onno gaan/video try koro."
    ], "❌");
  }
  return simpleBox(title, [`${headline.replace(/:$/, "")}: ${shortReason(err)}`], "❌");
}

function downloadErrorBox(type, err) {
  const title = type === "audio" ? "Sing" : "Video";
  return sourceErrorBox(title, err, "Download fail hoise. Sob source try korechi:");
}

function searchErrorBox(type, err) {
  const title = type === "audio" ? "Sing" : "Video";
  return sourceErrorBox(title, err, "Search fail hoise. Sob source try korechi:");
}

function infoErrorBox(err) {
  return sourceErrorBox("Video info", err, "Video info ana jayni. Sob source try korechi:");
}

function aggregateSourceError(failures, prefix) {
  const err = new Error(
    `${prefix}: ` + failures.map((f) => `${f.label} — ${f.reason}`).join("; ")
  );
  err.failures = failures;
  return err;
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

// JSON fetch with a hard timeout and status-preserving errors, for the
// Piped/Invidious/Cobalt sources. A dead instance must fail fast so the
// chain can move to the next instance instead of hanging the reply.
async function fetchJson(url, { method = "GET", body, headers = {}, timeoutMs = 15000 } = {}) {
  if (typeof fetch !== "function") {
    const res = await axios({
      url,
      method,
      data: body,
      timeout: timeoutMs,
      headers: { "User-Agent": UA, Accept: "application/json", ...headers },
      validateStatus: () => true
    });
    if (res.status < 200 || res.status >= 300) {
      const err = httpError(res.status, res.data?.error?.code || res.data?.error || res.data?.message || "Request failed");
      throw err;
    }
    return res.data;
  }
  const res = await fetch(url, {
    method,
    headers: { "User-Agent": UA, Accept: "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (_) {}
  if (!res.ok) {
    const detail =
      data?.error?.code ||
      (typeof data?.error === "string" ? data.error : null) ||
      data?.message ||
      `HTTP ${res.status}`;
    throw httpError(res.status, detail);
  }
  if (data === null) throw new Error(`Invalid API response (HTTP ${res.status})`);
  return data;
}

// ---------- search ----------
// Search order: Piped -> Invidious -> youtube.com scrape. The scrape
// is last because YouTube rate-limits datacenter IPs (HTTP 429),
// which is exactly what broke _ytb search/download before.

function parsePipedSearchItems(data, limit = 6) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const results = [];
  for (const item of items) {
    if (results.length >= limit) break;
    if (item?.type && item.type !== "stream") continue;
    const id = extractVideoId(item?.url || "") || String(item?.url || "").match(/[?&]v=([\w-]{11})/)?.[1];
    if (!id) continue;
    results.push({
      id,
      title: item.title || "Unknown title",
      time: formatDuration(item.duration || 0),
      channel: item.uploaderName || "Unknown channel",
      thumbnail: item.thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    });
  }
  return results;
}

function absoluteUrl(url, base) {
  if (!url) return "";
  try {
    return new URL(url, base).toString();
  } catch (_) {
    return url;
  }
}

function parseInvidiousSearchItems(data, limit = 6, base = "") {
  const items = Array.isArray(data) ? data : [];
  const results = [];
  for (const item of items) {
    if (results.length >= limit) break;
    if (item?.type && item.type !== "video") continue;
    if (!item?.videoId) continue;
    const thumbs = Array.isArray(item.videoThumbnails) ? item.videoThumbnails : [];
    const thumb = thumbs.find((t) => t.quality === "medium") || thumbs[thumbs.length - 1];
    results.push({
      id: item.videoId,
      title: item.title || "Unknown title",
      time: formatDuration(item.lengthSeconds || 0),
      channel: item.author || "Unknown channel",
      thumbnail: absoluteUrl(thumb?.url, base) || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`
    });
  }
  return results;
}

async function searchViaPiped(keyword, limit, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = deps.pipedInstances || PIPED_INSTANCES;
  let lastErr;
  for (const base of instances) {
    try {
      const data = await getJson(`${base}/search?q=${encodeURIComponent(keyword)}&filter=videos`);
      const results = parsePipedSearchItems(data, limit);
      if (!results.length) throw new Error("No suitable format found");
      return results;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Piped search failed");
}

async function searchViaInvidious(keyword, limit, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = deps.invidiousInstances || INVIDIOUS_INSTANCES;
  let lastErr;
  for (const base of instances) {
    try {
      const data = await getJson(
        `${base}/api/v1/search?q=${encodeURIComponent(keyword)}&type=video&fields=type,title,videoId,lengthSeconds,author,videoThumbnails`
      );
      const results = parseInvidiousSearchItems(data, limit, base);
      if (!results.length) throw new Error("No suitable format found");
      return results;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Invidious search failed");
}

async function searchYouTubeScrape(keyword, limit = 6) {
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

async function searchYouTube(keyword, limit = 6, deps = {}) {
  const sources = [
    { label: "Piped server", run: () => (deps.pipedSearch || searchViaPiped)(keyword, limit, deps) },
    { label: "Invidious server", run: () => (deps.invidiousSearch || searchViaInvidious)(keyword, limit, deps) },
    { label: "YouTube direct", run: () => (deps.scrapeSearch || searchYouTubeScrape)(keyword, limit) }
  ];
  const failures = [];
  for (const source of sources) {
    try {
      const results = await source.run();
      if (results?.length) return results;
      failures.push({ label: source.label, reason: shortReason(new Error("No suitable format found")) });
    } catch (err) {
      failures.push({ label: source.label, reason: shortReason(err) });
    }
  }
  throw aggregateSourceError(failures, "Sob search source fail hoise");
}

// ---------- download: resilient third-party sources ----------
// Some instances answer HTTP 200 with an HTML bot-check page instead
// of media. Sniff the first bytes after every third-party download so
// an HTML/JSON error page can never be saved and sent as a song.
async function validateMediaFile(dest) {
  const stat = await fs.stat(dest).catch(() => null);
  if (!stat || stat.size === 0) throw new Error("Downloaded file is empty");
  const handle = await require("fs").promises.open(dest, "r");
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buf, 0, 16, 0);
    const head = buf.subarray(0, bytesRead);
    const ascii = head.toString("latin1");
    const isFtyp = bytesRead >= 8 && ascii.slice(4, 8) === "ftyp"; // mp4/m4a/dash
    const isMp3 = ascii.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
    const isOgg = ascii.startsWith("OggS");
    const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    const isRiff = ascii.startsWith("RIFF");
    if (!(isFtyp || isMp3 || isOgg || isWebm || isRiff)) {
      throw new Error("Server returned invalid media (not audio/video)");
    }
  } finally {
    await handle.close().catch(() => {});
  }
  return dest;
}

// Download one candidate URL and verify the bytes are really media.
// Format note: the destination keeps its .mp3/.mp4 name even when a
// source serves m4a/opus bytes — the same behaviour the ytdl source
// already had with opus itag 251, and Messenger/FCA sniff the actual
// content. The real format is returned for logging/reporting.
async function downloadCandidate(url, dest, maxSize, deps = {}) {
  const downloadFile = deps.downloadFile || downloadToFile;
  const validate = deps.validateFile || validateMediaFile;
  try {
    await downloadFile(url, dest, maxSize);
    await validate(dest);
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw err;
  }
}

// Ordered Piped candidates. Audio: m4a/mp4a first (Messenger-friendly),
// then opus/webm by bitrate. Video: muxed streams only (a video-only
// stream would arrive silent), itag 22/18 first, HLS excluded because
// a playlist is not a downloadable file.
function pickPipedStreams(data, type) {
  const byBitrate = (a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
  if (type === "audio") {
    const streams = (Array.isArray(data?.audioStreams) ? data.audioStreams : []).filter((s) => s?.url);
    const m4a = streams.filter((s) => /mp4a|audio\/mp4/i.test(`${s.mimeType || ""} ${s.codec || ""}`)).sort(byBitrate);
    const rest = streams.filter((s) => !m4a.includes(s)).sort(byBitrate);
    return [...m4a, ...rest].slice(0, 3).map((s) => ({ url: s.url, format: s.mimeType || s.codec || "audio" }));
  }
  const streams = (Array.isArray(data?.videoStreams) ? data.videoStreams : [])
    .filter((s) => s?.url && !s.videoOnly && !/mpegurl|hls/i.test(s.mimeType || ""));
  const rank = (s) => {
    if (Number(s.itag) === 22) return 0;
    if (Number(s.itag) === 18) return 1;
    if (/mp4/i.test(s.mimeType || "")) return 2;
    return 3;
  };
  return streams.sort((a, b) => rank(a) - rank(b)).slice(0, 3)
    .map((s) => ({ url: s.url, format: s.mimeType || "video" }));
}

async function downloadViaPiped(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = deps.pipedInstances || PIPED_INSTANCES;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  let lastErr;
  for (const base of instances) {
    try {
      const data = await getJson(`${base}/streams/${videoId}`);
      const candidates = pickPipedStreams(data, type);
      if (!candidates.length) throw new Error("No suitable format found");
      for (const candidate of candidates) {
        try {
          await downloadCandidate(candidate.url, dest, maxSize, deps);
          return { title: data.title || null, format: candidate.format, instance: base };
        } catch (err) {
          lastErr = err;
        }
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Piped download failed");
}

// Ordered Invidious candidates. Audio: adaptiveFormats audio/mp4
// (itag 140/139) first, then opus/webm by bitrate. Video: muxed
// formatStreams. /latest_version is appended as a per-instance last
// resort (it redirects to googlevideo; validateMediaFile rejects the
// HTML pages some instances serve there instead).
function pickInvidiousFormats(data, type, videoId, base = "") {
  const candidates = [];
  if (type === "audio") {
    const audio = (Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [])
      .filter((f) => f?.url && String(f.type || "").startsWith("audio"));
    const mp4 = audio.filter((f) => /audio\/mp4/i.test(f.type))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    const rest = audio.filter((f) => !mp4.includes(f))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    [...mp4, ...rest].slice(0, 3).forEach((f) => candidates.push({ url: f.url, format: f.type }));
  } else {
    const muxed = (Array.isArray(data?.formatStreams) ? data.formatStreams : []).filter((f) => f?.url);
    muxed
      .sort((a, b) => (parseInt(b.resolution) || 0) - (parseInt(a.resolution) || 0))
      .slice(0, 2)
      .forEach((f) => candidates.push({ url: f.url, format: f.type || "video/mp4" }));
  }
  if (base && videoId) {
    const itag = type === "audio" ? 140 : 18;
    candidates.push({ url: `${base}/latest_version?id=${videoId}&itag=${itag}`, format: type === "audio" ? "audio/mp4" : "video/mp4" });
  }
  return candidates;
}

async function downloadViaInvidious(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = deps.invidiousInstances || INVIDIOUS_INSTANCES;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  let lastErr;
  for (const base of instances) {
    try {
      const data = await getJson(
        `${base}/api/v1/videos/${videoId}?fields=title,adaptiveFormats,formatStreams`
      );
      const candidates = pickInvidiousFormats(data, type, videoId, base);
      if (!candidates.length) throw new Error("No suitable format found");
      for (const candidate of candidates) {
        try {
          await downloadCandidate(candidate.url, dest, maxSize, deps);
          return { title: data.title || null, format: candidate.format, instance: base };
        } catch (err) {
          lastErr = err;
        }
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Invidious download failed");
}

// Cobalt: keyless instances only. POST / returns a short-lived tunnel
// URL; if the tunnel download fails, re-POST once for a fresh tunnel
// (same fresh-URL retry idea as tryApiSource).
async function downloadViaCobalt(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = deps.cobaltInstances || COBALT_INSTANCES;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const payload = type === "audio"
    ? { url: `https://www.youtube.com/watch?v=${videoId}`, downloadMode: "audio", audioFormat: "mp3" }
    : { url: `https://www.youtube.com/watch?v=${videoId}`, downloadMode: "auto", videoQuality: "720" };
  let lastErr;
  for (const base of instances) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const data = await getJson(`${base}/`, {
          method: "POST",
          body: payload,
          headers: { "Content-Type": "application/json" },
          timeoutMs: 30000
        });
        let url = data?.url || null;
        if (!url && Array.isArray(data?.picker)) {
          url = data.picker.find((p) => p?.url)?.url || null;
        }
        if (!url) throw new Error(data?.error?.code || "API did not return a download link");
        await downloadCandidate(url, dest, maxSize, deps);
        const title = data.filename ? String(data.filename).replace(/\.[^.]+$/, "") : null;
        return { title, format: type === "audio" ? "audio/mpeg" : "video/mp4", instance: base };
      } catch (err) {
        lastErr = err;
        if (attempt < 2 && isRetryableDownloadError(err)) continue;
        break;
      }
    }
  }
  throw lastErr || new Error("Cobalt download failed");
}

// ---------- video info (used by ytb -i and ytb downloads) ----------

function parseAbbreviatedNumber(string) {
  const match = String(string || "")
    .replace(",", ".")
    .replace(" ", "")
    .match(/([\d,.]+)([MK]?)/);
  if (!match) return null;
  const num = parseFloat(match[1]);
  return Math.round(match[2] === "M" ? num * 1000000 : match[2] === "K" ? num * 1000 : num);
}

function normalizePipedInfo(data, videoId) {
  const channelId = String(data.uploaderUrl || "").match(/\/channel\/([\w-]+)/)?.[1] || "";
  const chapters = (Array.isArray(data.chapters) ? data.chapters : []).map((c, i, arr) => {
    const start = Number(c.start) || 0;
    const end = Number(arr[i + 1]?.start) || Number(data.duration) || start;
    return { title: c.title || "", start_time_ms: start * 1000, start_time: start, end_time_ms: end * 1000, end_time: end };
  });
  return {
    videoId,
    title: data.title || "Unknown title",
    video_url: `https://youtu.be/${videoId}`,
    lengthSeconds: Number(data.duration) || 0,
    viewCount: Number(data.views) || 0,
    uploadDate: data.uploadDate || "",
    likes: Number(data.likes) || 0,
    chapters,
    thumbnails: [{ url: data.thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }],
    author: data.uploader || "Unknown channel",
    channel: {
      id: channelId,
      username: "",
      name: data.uploader || "Unknown channel",
      thumbnails: data.uploaderAvatar ? [{ url: data.uploaderAvatar }] : [],
      subscriberCount: Number(data.uploaderSubscriberCount) || 0
    }
  };
}

function normalizeInvidiousInfo(data, videoId, base = "") {
  const thumbs = (Array.isArray(data.videoThumbnails) ? data.videoThumbnails : [])
    .map((t) => ({ url: absoluteUrl(t.url, base) }));
  return {
    videoId,
    title: data.title || "Unknown title",
    video_url: `https://youtu.be/${videoId}`,
    lengthSeconds: Number(data.lengthSeconds) || 0,
    viewCount: Number(data.viewCount) || 0,
    uploadDate: data.publishedText || (data.published ? new Date(data.published * 1000).toISOString().slice(0, 10) : ""),
    likes: Number(data.likeCount) || 0,
    chapters: [],
    thumbnails: thumbs.length ? thumbs : [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }],
    author: data.author || "Unknown channel",
    channel: {
      id: data.authorId || "",
      username: "",
      name: data.author || "Unknown channel",
      thumbnails: (Array.isArray(data.authorThumbnails) ? data.authorThumbnails : []).map((t) => ({ url: absoluteUrl(t.url, base) })),
      subscriberCount: parseAbbreviatedNumber(data.subCountText || "") || 0
    }
  };
}

async function scrapeVideoInfo(videoId) {
  const html = await httpGetText(`https://www.youtube.com/watch?v=${videoId}&hl=en`);
  const playerMatch = html.match(/var ytInitialPlayerResponse = (.*?});/);
  const dataMatch = html.match(/var ytInitialData = (.*?});/);
  if (!playerMatch) throw new Error("Cannot get video info");
  const json = JSON.parse(playerMatch[1]);
  const json2 = dataMatch ? JSON.parse(dataMatch[1]) : {};
  const details = json.videoDetails || {};
  const { title, lengthSeconds, viewCount, thumbnail, author } = details;
  if (!details.videoId) throw new Error("Cannot get video info");

  let chapters = [];
  try {
    chapters = json2.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer.playerBar.multiMarkersPlayerBarRenderer.markersMap.find((x) => x.key == "DESCRIPTION_CHAPTERS" && x.value.chapters).value.chapters;
  } catch (_) {}

  let owner = null;
  try {
    owner = json2.contents.twoColumnWatchNextResults.results.results.contents.find((x) => x.videoSecondaryInfoRenderer).videoSecondaryInfoRenderer.owner.videoOwnerRenderer;
  } catch (_) {}

  let likes = 0;
  try {
    likes = json2.contents.twoColumnWatchNextResults.results.results.contents.find((x) => x.videoPrimaryInfoRenderer).videoPrimaryInfoRenderer.videoActions.menuRenderer.topLevelButtons.find((x) => x.segmentedLikeDislikeButtonViewModel).segmentedLikeDislikeButtonViewModel.likeButtonViewModel.likeButtonViewModel.toggleButtonViewModel.toggleButtonViewModel.defaultButtonViewModel.buttonViewModel.accessibilityText.replace(/\.|,/g, "").match(/\d+/)?.[0] || 0;
  } catch (_) {}

  const lengthNum = Number(String(lengthSeconds || "0").match(/\d+/)?.[0] || 0);
  return {
    videoId: details.videoId,
    title: title || "Unknown title",
    video_url: `https://youtu.be/${details.videoId}`,
    lengthSeconds: lengthNum,
    viewCount: Number(String(viewCount || "0").match(/\d+/)?.[0] || 0),
    uploadDate: json.microformat?.playerMicroformatRenderer?.uploadDate || "",
    likes,
    chapters: chapters.map((x, i) => {
      const start_time = x.chapterRenderer.timeRangeStartMillis;
      const end_time = chapters[i + 1]?.chapterRenderer?.timeRangeStartMillis || lengthNum * 1000;
      return {
        title: x.chapterRenderer.title.simpleText,
        start_time_ms: start_time,
        start_time: start_time / 1000,
        end_time_ms: end_time,
        end_time: end_time / 1000
      };
    }),
    thumbnails: thumbnail?.thumbnails?.length ? thumbnail.thumbnails : [{ url: `https://i.ytimg.com/vi/${details.videoId}/hqdefault.jpg` }],
    author: author || owner?.title?.runs?.[0]?.text || "Unknown channel",
    channel: {
      id: owner?.navigationEndpoint?.browseEndpoint?.browseId || "",
      username: owner?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || "",
      name: owner?.title?.runs?.[0]?.text || author || "Unknown channel",
      thumbnails: owner?.thumbnail?.thumbnails || [],
      subscriberCount: owner?.subscriberCountText?.simpleText ? parseAbbreviatedNumber(owner.subscriberCountText.simpleText) : 0
    }
  };
}

// Video info through the same resilient order as downloads: Piped ->
// Invidious -> youtube.com scrape. This is what used to 429 raw in
// _ytb when a user picked a search result.
async function getVideoInfo(videoId, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const failures = [];

  let pipedErr;
  for (const base of deps.pipedInstances || PIPED_INSTANCES) {
    try {
      const data = await getJson(`${base}/streams/${videoId}`);
      if (data?.title) return normalizePipedInfo(data, videoId);
      throw new Error("Cannot get video info");
    } catch (err) {
      pipedErr = err;
    }
  }
  failures.push({ label: "Piped server", reason: shortReason(pipedErr) });

  let invidiousErr;
  for (const base of deps.invidiousInstances || INVIDIOUS_INSTANCES) {
    try {
      const data = await getJson(`${base}/api/v1/videos/${videoId}`);
      if (data?.title) return normalizeInvidiousInfo(data, videoId, base);
      throw new Error("Cannot get video info");
    } catch (err) {
      invidiousErr = err;
    }
  }
  failures.push({ label: "Invidious server", reason: shortReason(invidiousErr) });
  try {
    return await (deps.scrapeInfo || scrapeVideoInfo)(videoId);
  } catch (err) {
    failures.push({ label: "YouTube direct", reason: shortReason(err) });
  }
  throw aggregateSourceError(failures, "Sob info source fail hoise");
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

// YouTube rate-limits (429) and bot-blocks datacenter IPs per client
// surface, so a failed getInfo walks alternative player clients
// before the ytdl source gives up: the combined set first, then each
// client on its own (a single-client response sometimes carries
// formats when the combined call was throttled).
const YTDL_CLIENT_SETS = [
  ["WEB_EMBEDDED", "IOS", "ANDROID", "TV"],
  ["ANDROID"],
  ["IOS"],
  ["WEB_EMBEDDED"],
  ["TV"],
  ["WEB"]
];

async function fetchYtdlInfo(ytdl, videoId, deps = {}) {
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const clientSets = deps.ytdlClientSets || YTDL_CLIENT_SETS;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let lastErr;
  for (let i = 0; i < clientSets.length; i++) {
    try {
      return await ytdl.getInfo(videoId, {
        playerClients: clientSets[i],
        requestOptions: { headers: browserHeaders(videoUrl) }
      });
    } catch (err) {
      lastErr = err;
      const status = errorStatus(err);
      const retryable =
        isRetryableDownloadError(err) ||
        /playable formats|html5player|sign in to confirm|not a bot/i.test(String(err?.message || err));
      if (!retryable || i === clientSets.length - 1) throw err;
      await sleep(status === 429 ? 2000 : 800);
    }
  }
  throw lastErr;
}

async function downloadViaYtdl(videoId, type, dest, deps = {}) {
  const ytdl = deps.ytdlImpl || require("@distube/ytdl-core");
  const downloadFile = deps.downloadFile || downloadToFile;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;

  const fetchInfo = () => fetchYtdlInfo(ytdl, videoId, deps);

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
// Piped -> Invidious -> Cobalt -> David Cyril API -> YouTube direct
// (ytdl) -> (audio only) MP4 backup. The third-party sources run
// first because YouTube blocks/429s datacenter IPs (Render evidence:
// David Cyril "Unable to retrieve download link", ytdl HTTP 429, MP4
// backup 403). A failure in one source ALWAYS falls through to the
// next; the user only sees an error after every source failed, with
// each source's Banglish reason.

async function downloadWithSources({ videoId, type, dest, allowVideoBackup = true }, deps = {}) {
  const isAudio = type === "audio";
  const maxSize = isAudio ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const failures = [];

  const thirdParty = (id, label, depKey, impl) => ({
    id,
    label,
    run: async () => {
      const r = await (deps[depKey] || impl)(videoId, type, dest, deps);
      return { title: r.title, sendPath: dest, audioAsVideo: false, format: r.format || null };
    }
  });

  const sources = [
    thirdParty("piped", "Piped server", "pipedDownload", downloadViaPiped),
    thirdParty("invidious", "Invidious server", "invidiousDownload", downloadViaInvidious),
    thirdParty("cobalt", "Cobalt server", "cobaltDownload", downloadViaCobalt),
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
        // The old backup was David Cyril ytmp4 alone, which 403'd
        // live. Try the resilient muxed-video sources first.
        const mp4Dest = dest.replace(/\.[^.]+$/, ".mp4");
        const backupRuns = [
          () => (deps.pipedDownload || downloadViaPiped)(videoId, "video", mp4Dest, deps),
          () => (deps.invidiousDownload || downloadViaInvidious)(videoId, "video", mp4Dest, deps),
          () => (deps.cobaltDownload || downloadViaCobalt)(videoId, "video", mp4Dest, deps),
          () => tryApiSource(videoUrl, "video", mp4Dest, MAX_VIDEO_SIZE, deps)
        ];
        const reasons = [];
        for (const runBackup of backupRuns) {
          try {
            const r = await runBackup();
            return { title: r.title, sendPath: mp4Dest, audioAsVideo: true };
          } catch (err) {
            reasons.push(shortReason(err));
          }
        }
        throw new Error(reasons.join(" / "));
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

  throw aggregateSourceError(failures, "Sob download source fail hoise");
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
    // Source chain: Piped -> Invidious -> Cobalt -> API (fresh-URL
    // retry) -> YouTube direct (multi-client ytdl) -> MP4 backup for
    // audio. Ekta source fail hole porer ta automatically try hobe;
    // error shudhu shob fail holei user dekhbe.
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
    return message.reply(searchErrorBox(type, err));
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
  searchYouTubeScrape,
  searchViaPiped,
  searchViaInvidious,
  parsePipedSearchItems,
  parseInvidiousSearchItems,
  getVideoInfo,
  scrapeVideoInfo,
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
  downloadViaPiped,
  downloadViaInvidious,
  downloadViaCobalt,
  fetchYtdlInfo,
  pickPipedStreams,
  pickInvidiousFormats,
  validateMediaFile,
  tryApiSource,
  pickYtdlFormats,
  browserHeaders,
  shortReason,
  downloadErrorBox,
  searchErrorBox,
  infoErrorBox,
  PIPED_INSTANCES,
  INVIDIOUS_INSTANCES,
  COBALT_INSTANCES,
  YTDL_CLIENT_SETS
};
