"use strict";

/**
 * Pinterest — ZK Bot (by ZK Zihad)
 * Pinterest search: prothome 10 ta result er numbered list
 * ashe — list er sathe number-badge deya preview collage
 * image o ashe, jate chobi dekhei number choose kora jay.
 * Number diye reply dile shei image/video ta pathay.
 * "next" reply dile porer 10 ta ashe (page 2, 3, ...) —
 * shei page er o nijer collage thake.
 * _pinterest -v <word> dile video search hoy (video gulor
 * poster thumbnail collage e dekhay, 🎬/play badge shoho).
 *
 * Source: Pinterest public BaseSearchResource JSON
 *   GET https://www.pinterest.com/resource/BaseSearchResource/get/
 *
 * Usage:
 *   _pinterest <word>        → image list (10)
 *   _pinterest -v <word>     → video list (10)
 *   reply <number>           → oi image/video
 *   reply next               → porer page
 */

const { execFile } = require("child_process");
const fs = require("fs-extra");
const path = require("path");
const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchImageToTemp,
  downloadToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  cleanText,
  safeErrorMessage,
  BROWSER_UA,
  LIMITS,
  TMP_DIR
} = require("./assets/zkWeb.js");
const { buildPreviewFiles, sendBodyWithPreview } = require("./assets/zkCollage.js");

const PAGE_SIZE = 10;
const SEARCH_PAGE_SIZE = 25; // Pinterest theke ekbare beshi ene page kata hoy
const PIN_CACHE_TTL_MS = 10 * 60 * 1000;
const pinCache = new Map();

function parseArgs(args = []) {
  const parts = [...args];
  let mode = "image";
  let count = 4; // legacy fallback count (list fail hole)
  const flagIndex = parts.findIndex((p) => ["-v", "--video", "video"].includes(String(p).toLowerCase()));
  if (flagIndex >= 0) {
    mode = "video";
    parts.splice(flagIndex, 1);
  }
  const last = parts[parts.length - 1];
  if (last && /^\d+$/.test(last) && parts.length > 1) {
    count = Math.min(4, Math.max(1, Number(last)));
    parts.pop();
  }
  return { query: parts.join(" ").trim(), count, mode };
}

function buildSearchUrl(query, { pageSize = SEARCH_PAGE_SIZE, scope = "pins", bookmark = null } = {}) {
  const sourceUrl = `/search/${scope === "videos" ? "videos" : "pins"}/?q=${encodeURIComponent(query)}&rs=typed`;
  const options = { query, scope, rs: "typed", page_size: pageSize, redux_normalize_feed: true };
  if (bookmark) options.bookmarks = [bookmark];
  const data = JSON.stringify({ options, context: {} });
  return {
    sourceUrl,
    url: `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(data)}`
  };
}

function searchHeaders(sourceUrl) {
  return {
    "User-Agent": BROWSER_UA,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `https://www.pinterest.com${sourceUrl}`,
    "X-Requested-With": "XMLHttpRequest",
    "X-Pinterest-AppState": "active",
    "X-Pinterest-Source-Url": sourceUrl,
    "X-Pinterest-PWS-Handler": "www/search/[scope].js"
  };
}

function pinVideoInfo(pin) {
  const list = pin?.videos?.video_list || pin?.video_list || null;
  if (!list || typeof list !== "object") return null;
  const renditions = Object.entries(list)
    .map(([key, v]) => ({ key, url: v?.url || "", width: Number(v?.width) || 0, height: Number(v?.height) || 0, duration: Number(v?.duration) || 0 }))
    .filter((r) => r.url);
  if (!renditions.length) return null;
  const mp4 = renditions
    .filter((r) => /\.mp4(\?|$)/i.test(r.url))
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  const hls = renditions.find((r) => /\.m3u8(\?|$)/i.test(r.url));
  return {
    mp4Url: mp4[0]?.url || "",
    hlsUrl: hls?.url || "",
    height: (mp4[0] || hls || renditions[0]).height || 0,
    duration: (mp4[0] || hls || renditions[0]).duration || 0
  };
}

function isVideoPin(pin) {
  return Boolean(pinVideoInfo(pin));
}

function normalizePins(results, mode) {
  const pins = (Array.isArray(results) ? results : []).filter((pin) => pin && pin.type === "pin");
  if (mode === "video") return pins.filter(isVideoPin);
  return pins.filter((pin) => pin.images);
}

async function searchPage(query, { mode = "image", bookmark = null } = {}, deps = {}) {
  const scope = mode === "video" ? "videos" : "pins";
  const { sourceUrl, url } = buildSearchUrl(query, { scope, bookmark });
  const data = await fetchJson(url, {
    headers: searchHeaders(sourceUrl),
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "Pinterest search",
    fetchImpl: deps.fetchImpl
  });
  const response = data?.resource_response || {};
  let pins = normalizePins(response.data?.results, mode);
  // Video scope khali hole pins scope theke video pin khuje nao.
  if (mode === "video" && !pins.length && !bookmark) {
    const alt = buildSearchUrl(query, { scope: "pins" });
    const altData = await fetchJson(alt.url, {
      headers: searchHeaders(alt.sourceUrl),
      timeoutMs: deps.timeoutMs ?? 8000,
      label: "Pinterest search",
      fetchImpl: deps.fetchImpl
    });
    pins = normalizePins(altData?.resource_response?.data?.results, "video");
    return { pins, bookmark: altData?.resource_response?.bookmark || null };
  }
  return { pins, bookmark: response.bookmark || null };
}

async function searchPins(query, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = `image:${String(query || "").trim().toLowerCase().replace(/\s+/g, " ")}`;
  if (cacheOn) {
    const hit = pinCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.pins;
  }
  const { pins } = await searchPage(query, { mode: "image" }, deps);
  if (cacheOn && pins.length) pinCache.set(key, { pins, expiresAt: now() + PIN_CACHE_TTL_MS });
  return pins;
}

function pinImageUrl(pin) {
  const images = pin?.images || {};
  return images["736x"]?.url || images["474x"]?.url || images.orig?.url || images["236x"]?.url || "";
}

/** Pinterest CDN size segment swap: orig/736x → 474x (fast preview). */
function downscalePinCdnUrl(url) {
  if (!url) return "";
  return String(url).replace(/\/(orig|originals|736x|474x|236x|564x|1200x)\//i, "/474x/");
}

/** Small preview thumbnail for the numbered collage. */
function pinThumbUrl(pin) {
  const images = pin?.images || {};
  const direct = images["474x"]?.url || images["236x"]?.url || "";
  if (direct) return direct;
  const big = images["736x"]?.url || images.orig?.url || images["564x"]?.url || "";
  return downscalePinCdnUrl(big);
}

/** Video poster for the collage: pin image first, then cover fields. */
function pinPosterUrl(pin) {
  const thumb = pinThumbUrl(pin);
  if (thumb) return thumb;
  const candidates = [
    pin?.cover_image_url,
    pin?.thumbnail_url,
    pin?.video_cover_url,
    pin?.image_cover_url
  ];
  const list = pin?.videos?.video_list || pin?.video_list || {};
  for (const rendition of Object.values(list)) {
    candidates.push(rendition?.thumbnail, rendition?.poster, rendition?.cover, rendition?.thumbnail_url);
  }
  const found = candidates.find((u) => typeof u === "string" && /^https?:\/\//i.test(u));
  return found ? downscalePinCdnUrl(found) : "";
}

function pinTitle(pin) {
  return cleanText(pin?.title || pin?.grid_title || pin?.description || "Pinterest pin");
}

function formatCaption(query, pins, noteLines = []) {
  const lines = pins.map((pin, index) => {
    const pinner = pin.pinner?.username ? ` — @${pin.pinner.username}` : "";
    return `${index + 1}. ${truncate(pinTitle(pin), 80)}${pinner}`;
  });
  const sections = [
    { lines },
    { lines: [`Search page: https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`] }
  ];
  if (noteLines.length) sections.push({ lines: noteLines });
  return zkBox({
    title: `Pinterest: ${truncate(query, 40)}`,
    icon: "📌",
    sections
  });
}

function formatList(query, pins, { mode = "image", page = 1, hasNext = false } = {}) {
  const lines = pins.map((pin, index) => {
    const marker = mode === "video" || isVideoPin(pin) ? "🎬 " : "";
    return `${index + 1}. ${marker}${truncate(pinTitle(pin), 90)}`;
  });
  const footer = [
    "👉 Number diye reply dao (1-10), cancel korte onno kichu likho.",
    ...(hasNext ? ["⏭️ Porer 10 ta dekhte \"next\" reply dao."] : [])
  ];
  return zkBox({
    title: `Pinterest ${mode === "video" ? "Video" : "Image"}: ${truncate(query, 40)} (page ${page})`,
    icon: "📌",
    sections: [{ lines }, { lines: footer }]
  });
}

async function sendPinImage(message, pin, deps = {}) {
  const imageUrl = pinImageUrl(pin);
  if (!imageUrl) throw new Error("pin er image url nai");
  const file = await fetchImageToTemp(imageUrl, {
    prefix: "pinterest",
    label: "Pinterest image download",
    timeoutMs: deps.imageTimeoutMs ?? 10000,
    fetchImpl: deps.fetchImpl,
    headers: { Referer: "https://www.pinterest.com/" }
  });
  const caption = zkBox({
    title: "Pinterest",
    icon: "📌",
    sections: [{ lines: [truncate(pinTitle(pin), 120)] }]
  });
  return sendWithAttachments(message, caption, [file.path], {
    cleanupDelayMs: deps.cleanupDelayMs ?? 2000
  });
}

function runFfmpeg(args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) reject(new Error(`ffmpeg failed: ${String(stderr || err.message).slice(0, 200)}`));
      else resolve({ stdout, stderr });
    });
  });
}


function parseHlsPlaylist(text, baseUrl) {
  const lines = String(text || "").split(/\r?\n/);
  const variants = [];
  let audioUri = "";
  let mapUrl = "";
  const segments = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#EXT-X-MEDIA:") && /TYPE=AUDIO/.test(line)) {
      const m = line.match(/URI="([^"]+)"/);
      if (m) audioUri = new URL(m[1], baseUrl).href;
    } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const bw = Number((line.match(/BANDWIDTH=(\d+)/) || [])[1] || 0);
      const res = line.match(/RESOLUTION=(\d+)x(\d+)/);
      const uri = (lines[i + 1] || "").trim();
      if (uri && !uri.startsWith("#")) {
        variants.push({ bandwidth: bw, height: res ? Number(res[2]) : 0, url: new URL(uri, baseUrl).href });
      }
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const m = line.match(/URI="([^"]+)"/);
      if (m) mapUrl = new URL(m[1], baseUrl).href;
    } else if (line && !line.startsWith("#")) {
      segments.push(new URL(line, baseUrl).href);
    }
  }
  return { variants, audioUri, mapUrl, segments };
}

async function downloadHlsSegments(playlistUrl, dest, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const headers = { Referer: "https://www.pinterest.com/", "User-Agent": BROWSER_UA };
  const getText = async (url) => {
    const res = await fetchImpl(url, { headers });
    if (!res.ok) throw new Error(`HLS playlist HTTP ${res.status}`);
    return res.text();
  };
  let text = await getText(playlistUrl);
  let parsed = parseHlsPlaylist(text, playlistUrl);
  let audioPlaylistUrl = parsed.audioUri;
  if (parsed.variants.length) {
    const sorted = [...parsed.variants].sort((a, b) => b.bandwidth - a.bandwidth);
    const chosen = sorted.find((v) => v.height && v.height <= 1280) || sorted[0];
    text = await getText(chosen.url);
    parsed = parseHlsPlaylist(text, chosen.url);
  }
  const fetchSegmentSet = async (plUrl, pl) => {
    const urls = [...(pl.mapUrl ? [pl.mapUrl] : []), ...pl.segments];
    if (!urls.length) throw new Error("HLS playlist e kono segment nai");
    const buffers = new Array(urls.length);
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const idx = next++;
        const res = await fetchImpl(urls[idx], { headers });
        if (!res.ok) throw new Error(`HLS segment HTTP ${res.status}`);
        buffers[idx] = Buffer.from(await res.arrayBuffer());
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, urls.length) }, worker));
    return Buffer.concat(buffers);
  };
  const videoBuf = await fetchSegmentSet(playlistUrl, parsed);
  const videoPart = `${dest}.vpart`;
  await fs.writeFile(videoPart, videoBuf);
  const parts = [videoPart];
  try {
    if (audioPlaylistUrl) {
      const audioText = await getText(audioPlaylistUrl);
      const audioParsed = parseHlsPlaylist(audioText, audioPlaylistUrl);
      const audioBuf = await fetchSegmentSet(audioPlaylistUrl, audioParsed);
      const audioPart = `${dest}.apart`;
      await fs.writeFile(audioPart, audioBuf);
      parts.push(audioPart);
    }
    const ffmpeg = deps.ffmpegImpl || runFfmpeg;
    const args = ["-y"];
    parts.forEach((part) => args.push("-i", part));
    args.push("-c", "copy", "-movflags", "+faststart", dest);
    await ffmpeg(args, deps.videoTimeoutMs ?? 120000);
  } finally {
    await Promise.all(parts.map((part) => fs.remove(part).catch(() => {})));
  }
  return dest;
}

async function downloadPinVideo(pin, deps = {}) {
  const info = pinVideoInfo(pin);
  if (!info) throw new Error("pin er video url nai");
  const headers = { Referer: "https://www.pinterest.com/", "User-Agent": BROWSER_UA };
  if (info.mp4Url) {
    const file = await downloadToTemp(info.mp4Url, {
      maxBytes: LIMITS.video,
      timeoutMs: deps.videoTimeoutMs ?? 120000,
      fetchImpl: deps.fetchImpl,
      label: "Pinterest video download",
      prefix: "pinvideo",
      ext: ".mp4",
      headers
    });
    return file.path;
  }
  if (info.hlsUrl) {
    await fs.ensureDir(TMP_DIR);
    const dest = path.join(TMP_DIR, `pinvideo-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mp4`);
    // Parallel segment download + local mux: ffmpeg reading
    // the remote HLS directly was ~80s for a 0.45MB clip
    // (live-verified); segments in parallel are seconds.
    try {
      await downloadHlsSegments(info.hlsUrl, dest, deps);
    } catch (_) {
      const ffmpeg = deps.ffmpegImpl || runFfmpeg;
      await ffmpeg(["-y", "-i", info.hlsUrl, "-c", "copy", "-movflags", "+faststart", dest], deps.videoTimeoutMs ?? 120000);
    }
    const stat = await fs.stat(dest).catch(() => null);
    if (!stat || stat.size <= 0) throw new Error("HLS theke video banano jayni");
    if (stat.size > LIMITS.video) {
      await fs.remove(dest).catch(() => {});
      throw new Error(`Video ta onek boro (${(stat.size / 1048576).toFixed(1)}MB, limit 83MB)`);
    }
    return dest;
  }
  throw new Error("pin er video url nai");
}

async function sendPinVideo(message, pin, deps = {}) {
  const videoPath = await downloadPinVideo(pin, deps);
  const caption = zkBox({
    title: "Pinterest Video",
    icon: "🎬",
    sections: [{ lines: [truncate(pinTitle(pin), 120)] }]
  });
  return sendWithAttachments(message, caption, [videoPath], {
    cleanupDelayMs: deps.cleanupDelayMs ?? 2000
  });
}

/** Legacy behavior: list fail hole ager moto image gula pathay. */
async function legacySend(ctx, query, count, deps = {}) {
  const { message } = ctx;
  const files = [];
  const pins = (await searchPins(query, deps)).slice(0, count);
  if (!pins.length) {
    return message.reply(simpleBox("Pinterest", [`"${query}" diye kono pin pawa jayni.`], "❌"));
  }
  const downloads = await Promise.all(pins.map(async (pin) => {
    const imageUrl = pinImageUrl(pin);
    if (!imageUrl) return null;
    try {
      const file = await fetchImageToTemp(imageUrl, {
        prefix: "pinterest",
        label: "Pinterest image download",
        timeoutMs: deps.imageTimeoutMs ?? 10000,
        fetchImpl: deps.fetchImpl,
        headers: { Referer: "https://www.pinterest.com/" }
      });
      return { pin, path: file.path };
    } catch (_) {
      return null;
    }
  }));
  const sentPins = [];
  downloads.forEach((d) => {
    if (!d) return;
    files.push(d.path);
    sentPins.push(d.pin);
  });
  if (!files.length) {
    const links = pins.flatMap((pin, i) => [`${i + 1}. ${pinTitle(pin)}`, pinImageUrl(pin)]);
    return message.reply(formatCaption(query, pins, [
      "⚠️ Image attachment pathate parlam na. Links:",
      ...links
    ]));
  }
  return sendWithAttachments(message, formatCaption(query, sentPins), files, {
    cleanupDelayMs: deps.cleanupDelayMs ?? 2000
  });
}

async function sendList(ctx, session, deps = {}) {
  const { message, event, commandName } = ctx;
  const pagePins = session.pins.slice(0, PAGE_SIZE);
  const hasNext = session.pins.length > PAGE_SIZE || Boolean(session.bookmark);
  const body = formatList(session.query, pagePins, { mode: session.mode, page: session.page, hasNext });

  // Preview collage: list er sathe number-badge deya chobi
  // grid, jate user chobi dekhei number choose korte pare.
  // Video pin gulor poster thumbnail ashe play badge shoho.
  // Collage fail hole alada thumbnail attachment, shetao
  // fail hole shudhu text list (ager behavior).
  let preview = { files: [] };
  try {
    preview = await buildPreviewFiles(
      pagePins.map((pin, index) => {
        const video = session.mode === "video" || isVideoPin(pin);
        return {
          url: video ? pinPosterUrl(pin) : pinThumbUrl(pin),
          number: index + 1,
          video
        };
      }),
      { ...deps, thumbHeaders: { Referer: "https://www.pinterest.com/" }, prefix: "pincollage" }
    );
  } catch (_) {
    preview = { files: [] };
  }

  const { sent, messageIDs } = await sendBodyWithPreview(message, body, preview.files, deps);
  const registry = deps.onReplyRegistry || global.GoatBot?.onReply;
  if (!sent?.messageID || !registry || typeof registry.set !== "function") {
    throw new Error("reply registry unavailable");
  }
  // Combined send e ekta message; split send e collage +
  // list duto message — dutotei reply session register hoy,
  // jate jekono tate reply dilei number/next kaj kore.
  const ids = messageIDs.length ? messageIDs : [sent.messageID];
  for (const id of ids) {
    registry.set(id, {
      commandName: commandName || "pinterest",
      messageID: id,
      siblingIDs: ids,
      author: event.senderID,
      query: session.query,
      mode: session.mode,
      pins: pagePins,
      restPins: session.pins.slice(PAGE_SIZE),
      page: session.page,
      bookmark: session.bookmark || null
    });
  }
  return sent;
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const { query, count, mode } = parseArgs(args);
  if (!query) {
    return message.reply(simpleBox("Pinterest", [
      "Usage:",
      "_pinterest <word> — 10 ta image er list",
      "_pinterest -v <word> — 10 ta video er list",
      "List ashle number diye reply dao; \"next\" dile porer page"
    ], "📌"));
  }

  try {
    const { pins, bookmark } = await searchPage(query, { mode }, deps);
    if (!pins.length) {
      return message.reply(simpleBox("Pinterest", [`"${query}" diye kono ${mode === "video" ? "video" : "pin"} pawa jayni.`], "❌"));
    }
    try {
      return await sendList(ctx, { query, mode, pins, page: 1, bookmark }, deps);
    } catch (_) {
      // List flow fail — ager single/multi image behavior.
      if (mode === "video") return sendPinVideo(message, pins[0], deps);
      return legacySend(ctx, query, count, deps);
    }
  } catch (err) {
    return message.reply(errorBox(
      "Pinterest",
      `${safeErrorMessage(err, "Pinterest search korte parlam na")}\nSearch page: https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`
    ));
  }
}

async function handleReply(ctx, deps = {}) {
  const { event, message, Reply, api } = ctx;
  if (!Reply || String(event.senderID) !== String(Reply.author)) return;

  const text = String(event.body || "").trim().toLowerCase();
  const pins = Array.isArray(Reply.pins) ? Reply.pins : [];

  if (api && typeof api.unsendMessage === "function") {
    const ids = new Set([Reply.messageID, ...(Array.isArray(Reply.siblingIDs) ? Reply.siblingIDs : [])]);
    for (const id of ids) {
      if (!id) continue;
      const pending = api.unsendMessage(id);
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    }
  }

  if (text === "next") {
    try {
      let nextPins = Array.isArray(Reply.restPins) ? Reply.restPins : [];
      let bookmark = Reply.bookmark || null;
      if (!nextPins.length && bookmark) {
        const page = await searchPage(Reply.query, { mode: Reply.mode, bookmark }, deps);
        nextPins = page.pins;
        bookmark = page.bookmark;
      }
      if (!nextPins.length) {
        return message.reply(simpleBox("Pinterest", ["Ar kono result nai — eitai shesh page chilo."], "📌"));
      }
      return await sendList(ctx, {
        query: Reply.query,
        mode: Reply.mode,
        pins: nextPins,
        page: (Reply.page || 1) + 1,
        bookmark
      }, deps);
    } catch (err) {
      return message.reply(errorBox("Pinterest", safeErrorMessage(err, "Porer page ante parlam na")));
    }
  }

  const choice = Number.parseInt(text, 10);
  if (!Number.isInteger(choice) || choice < 1 || choice > pins.length) return; // cancel

  const pin = pins[choice - 1];
  try {
    if (Reply.mode === "video" || isVideoPin(pin)) return await sendPinVideo(message, pin, deps);
    return await sendPinImage(message, pin, deps);
  } catch (err) {
    const fallbackUrl = pinVideoInfo(pin)?.mp4Url || pinImageUrl(pin);
    return message.reply(errorBox(
      "Pinterest",
      `${safeErrorMessage(err, "Pin ta pathate parlam na")}${fallbackUrl ? `\nLink: ${fallbackUrl}` : ""}`
    ));
  }
}

module.exports = {
  config: {
    name: "pinterest",
    aliases: ["pin", "pins"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 8,
    role: 0,
    description: {
      en: "Pinterest search — numbered list of 10 with a preview collage, reply to pick, \"next\" for the next page; -v for videos"
    },
    shortDescription: "Pinterest image/video search",
    longDescription:
      "Search Pinterest by keyword. Shows a numbered list of 10 results with a preview collage image (number badges match the list; video posters carry a play badge); reply with a number to get that image, or reply \"next\" for the next 10. Use -v to search videos and receive the chosen video file (max 83MB).",
    category: "image",
    guide: {
      en: "{pn} <word> — 10 ta image er list\n{pn} -v <word> — 10 ta video er list\nReply: number = oi ta nao, next = porer page"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return handleReply(ctx);
  },

  _test: {
    parseArgs, buildSearchUrl, searchPins, searchPage, pinImageUrl, pinThumbUrl, pinPosterUrl,
    downscalePinCdnUrl, pinTitle,
    pinVideoInfo, isVideoPin, formatCaption, formatList, downloadPinVideo,
    sendPinImage, sendPinVideo, sendList, run, handleReply, parseHlsPlaylist, downloadHlsSegments, PAGE_SIZE
  }
};
