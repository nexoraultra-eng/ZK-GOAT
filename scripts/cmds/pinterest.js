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
const zkHeavy = require("../../bot/handler/zkHeavy.js");

const PAGE_SIZE = 10;
const SEARCH_PAGE_SIZE = 25; // Pinterest theke ekbare beshi ene page kata hoy
const PIN_CACHE_TTL_MS = 10 * 60 * 1000;
const pinCache = new Map();
// v2.9.15: search-page cache (query+mode+bookmark, 5 min)
// so repeat searches and "next" pages are instant.
const PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const pageCache = new Map();
// v2.9.15: hard deadline for one video download. The old
// HLS path had no per-request timeouts at all — one
// stalled segment hung the reply for 30+ minutes live.
const VIDEO_DEADLINE_MS = 25000;
const HLS_REQUEST_TIMEOUT_MS = 8000;
const HLS_CONCURRENCY = 12;
const MP4_ESTIMATE_CAP_MB = 60;

zkHeavy.registerCacheTrimmer("pinterest", () => { pinCache.clear(); pageCache.clear(); });

function deadlineError() {
  const err = new Error("Video download timed out — try again");
  err.code = "ZK_TIMEOUT";
  return err;
}

function remainingMs(deadlineAt) {
  return Math.max(0, deadlineAt - Date.now());
}

async function withDeadline(promise, deadlineAt) {
  const remain = remainingMs(deadlineAt);
  if (remain <= 0) throw deadlineError();
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => { timer = setTimeout(() => reject(deadlineError()), remain); })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
    mp4Renditions: mp4,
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
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const cacheKey = `${mode}:${String(query || "").trim().toLowerCase().replace(/\s+/g, " ")}:${bookmark || ""}`;
  if (cacheOn) {
    const hit = pageCache.get(cacheKey);
    if (hit && hit.expiresAt > now()) return hit.page;
  }
  const scope = mode === "video" ? "videos" : "pins";
  const { sourceUrl, url } = buildSearchUrl(query, { scope, bookmark });
  const data = await fetchJson(url, {
    headers: searchHeaders(sourceUrl),
    timeoutMs: deps.timeoutMs ?? 6000,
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
      timeoutMs: deps.timeoutMs ?? 6000,
      label: "Pinterest search",
      fetchImpl: deps.fetchImpl
    });
    pins = normalizePins(altData?.resource_response?.data?.results, "video");
    const altPage = { pins, bookmark: altData?.resource_response?.bookmark || null };
    if (cacheOn && pins.length) pageCache.set(cacheKey, { page: altPage, expiresAt: now() + PAGE_CACHE_TTL_MS });
    return altPage;
  }
  const page = { pins, bookmark: response.bookmark || null };
  if (cacheOn && pins.length) pageCache.set(cacheKey, { page, expiresAt: now() + PAGE_CACHE_TTL_MS });
  return page;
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

/**
 * Chosen-pin image candidates, largest first (v2.9.17).
 * Live probe (2026-12-18): `orig` is normally the true
 * original (e.g. 1440x2580 vs 736x at 736x1318), but the
 * declared width/height of every variant is in the pin
 * JSON, so candidates are sorted by declared pixel area
 * instead of a fixed key order — whichever variant truly
 * carries the most pixels goes first. Derived rewrites
 * (/originals/ and /1200x/ from a sized URL) are added
 * for pins whose JSON omits `orig`. The sent picture is
 * the raw downloaded bytes (no re-encode anywhere in
 * the send path), so clarity is decided purely by which
 * variant we fetch.
 */
function pinImageCandidates(pin) {
  const images = pin?.images || {};
  const entries = [];
  const seen = new Set();
  const push = (url, width, height) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    entries.push({ url, area: (Number(width) || 0) * (Number(height) || 0) });
  };
  for (const variant of Object.values(images)) {
    if (variant?.url) push(variant.url, variant.width, variant.height);
  }
  const sized = images["1200x"]?.url || images["736x"]?.url || images["564x"]?.url || images["474x"]?.url || images["236x"]?.url || "";
  if (sized) {
    const origArea = (Number(images.orig?.width) || 0) * (Number(images.orig?.height) || 0);
    // Derived rewrites rank with the original's area when
    // an orig exists (so they never outrank the real
    // original), else at the 1200x tier so the full upload
    // is tried before smaller sized variants.
    const rewriteSide = images.orig?.url ? Math.sqrt(origArea) : 1200;
    push(sized.replace(/\/(1200x|736x|564x|474x|236x|170x)\//i, "/originals/"), rewriteSide, rewriteSide);
    push(sized.replace(/\/(736x|564x|474x|236x|170x)\//i, "/1200x/"), rewriteSide, rewriteSide);
  }
  // Tie-break when declared sizes are missing/equal:
  // originals > 1200x > 736x > 564x > 474x > 236x.
  const rank = (url) => {
    const m = String(url).match(/\/(originals|orig|1200x|736x|564x|474x|236x|170x)\//i);
    return { originals: 7, orig: 7, "1200x": 6, "736x": 5, "564x": 4, "474x": 3, "236x": 2, "170x": 1 }[(m?.[1] || "").toLowerCase()] || 0;
  };
  entries.sort((a, b) => (b.area - a.area) || (rank(b.url) - rank(a.url)));
  return entries.map((e) => e.url);
}

/** Declared max width across a pin's image variants. */
function pinImageMaxWidth(pin) {
  const images = pin?.images || {};
  return Object.values(images).reduce((max, v) => Math.max(max, Number(v?.width) || 0), 0);
}

/** Decode pixel dimensions of an image buffer (null if undecodable). */
async function imageDimensions(buffer, deps = {}) {
  try {
    const Canvas = deps.canvasImpl !== undefined ? deps.canvasImpl : require("canvas");
    if (!Canvas?.loadImage) return null;
    const img = await Canvas.loadImage(buffer);
    return img?.width ? { width: img.width, height: img.height } : null;
  } catch (_) {
    return null;
  }
}

function pinImageUrl(pin) {
  return pinImageCandidates(pin)[0] || "";
}

/** Pinterest CDN size segment swap: orig/1200x → 736x (sharp preview). */
function downscalePinCdnUrl(url) {
  if (!url) return "";
  return String(url).replace(/\/(orig|originals|1200x|736x|564x|474x|236x|170x)\//i, "/736x/");
}

/**
 * Preview thumbnail for the numbered collage (v2.9.17):
 * 736x source for a 320px cell — a 474x portrait thumb
 * center-cropped to a square cell loses sharpness, which
 * read as "blurry" in the preview. 736x stays well under
 * the 800KB thumbnail cap.
 */
function pinThumbUrl(pin) {
  const images = pin?.images || {};
  const direct = images["736x"]?.url || images["474x"]?.url || images["236x"]?.url || "";
  if (direct) return direct;
  const big = images.orig?.url || images["1200x"]?.url || images["564x"]?.url || "";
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
    "👉 Reply with a number (1-10), or type anything else to cancel.",
    ...(hasNext ? ["⏭️ Reply \"next\" for the next 10."] : [])
  ];
  return zkBox({
    title: `Pinterest ${mode === "video" ? "Video" : "Image"}: ${truncate(query, 40)} (page ${page})`,
    icon: "📌",
    sections: [{ lines }, { lines: footer }]
  });
}

async function sendPinImage(message, pin, deps = {}) {
  const candidates = pinImageCandidates(pin);
  if (!candidates.length) throw new Error("pin has no image URL");
  // Fetch the largest declared variant; verify the ACTUAL
  // decoded size — if the CDN quietly served a smaller
  // rendition than declared, try the next candidate and
  // keep whichever download truly has the most pixels
  // (v2.9.17; raw bytes are sent, never re-encoded).
  const declaredMaxWidth = pinImageMaxWidth(pin);
  let file = null;
  let bestArea = -1;
  let lastErr = null;
  for (const imageUrl of candidates) {
    let candidate = null;
    try {
      candidate = await fetchImageToTemp(imageUrl, {
        prefix: "pinterest",
        label: "Pinterest image download",
        timeoutMs: deps.imageTimeoutMs ?? 10000,
        fetchImpl: deps.fetchImpl,
        headers: { Referer: "https://www.pinterest.com/" }
      });
    } catch (err) {
      lastErr = err; // e.g. derived /originals/ 404 -> next size down
      continue;
    }
    const dims = await imageDimensions(candidate.buffer, deps);
    const area = dims ? dims.width * dims.height : candidate.size || 0;
    if (!file || area > bestArea) {
      if (file) await cleanupFiles([file.path], 0).catch(() => {});
      file = candidate;
      bestArea = area;
    } else {
      await cleanupFiles([candidate.path], 0).catch(() => {});
    }
    // Good enough: actual width matches the declared best
    // (within rounding), no need to fetch smaller variants.
    if (!dims || !declaredMaxWidth || dims.width >= declaredMaxWidth * 0.95) break;
  }
  if (!file) throw lastErr || new Error("pin has no image URL");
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


function parseByteRange(value) {
  const m = String(value || "").match(/(\d+)(?:@(\d+))?/);
  if (!m) return null;
  return { length: Number(m[1]), start: m[2] != null ? Number(m[2]) : null };
}

/**
 * Parse an HLS playlist. Segments carry optional byte
 * ranges: Pinterest serves ONE fragmented-MP4 file per
 * rendition with #EXT-X-BYTERANGE segments — ignoring the
 * ranges (the old parser) downloaded the whole file once
 * per segment and concatenated duplicates (the 30-minute
 * hang / corrupt mux root cause, v2.9.15).
 */
function parseHlsPlaylist(text, baseUrl) {
  const lines = String(text || "").split(/\r?\n/);
  const variants = [];
  let audioUri = "";
  let mapUrl = "";
  let mapRange = null;
  const segments = [];
  let pendingRange = null;
  let lastEnd = 0;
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
      const br = line.match(/BYTERANGE="([^"]+)"/);
      if (br) mapRange = parseByteRange(br[1]);
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      pendingRange = parseByteRange(line.slice("#EXT-X-BYTERANGE:".length));
    } else if (line && !line.startsWith("#")) {
      const seg = { url: new URL(line, baseUrl).href, start: null, length: null };
      if (pendingRange) {
        seg.start = pendingRange.start != null ? pendingRange.start : lastEnd;
        seg.length = pendingRange.length;
        lastEnd = seg.start + seg.length;
        pendingRange = null;
      }
      segments.push(seg);
    }
  }
  return { variants, audioUri, mapUrl, mapRange, segments };
}

function hlsSignal(timeoutMs) {
  try {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
      return AbortSignal.timeout(timeoutMs);
  } catch (_) { /* older runtime: deadline race still bounds us */ }
  return undefined;
}

async function downloadHlsSegments(playlistUrl, dest, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const headers = { Referer: "https://www.pinterest.com/", "User-Agent": BROWSER_UA };
  const deadlineAt = deps.deadlineAt || (Date.now() + VIDEO_DEADLINE_MS);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Every HLS request is time-boxed and retried (v2.9.15:
  // the old unbounded fetches let one stalled segment hang
  // the whole reply for 30+ minutes).
  const fetchWithRetry = async (url, asText, extraHeaders = {}) => {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (remainingMs(deadlineAt) <= 0) throw deadlineError();
      try {
        // The deadline race covers headers AND body (large
        // .cmfv segments need more than a fixed 8s on slow
        // links); the abort signal is sized to the budget.
        const attemptFetch = (async () => {
          const res = await fetchImpl(url, {
            headers: { ...headers, ...extraHeaders },
            signal: hlsSignal(Math.max(1000, Math.min(20000, remainingMs(deadlineAt))))
          });
          if (!res.ok) throw new Error(`HLS HTTP ${res.status}`);
          return asText ? await res.text() : Buffer.from(await res.arrayBuffer());
        })();
        return await withDeadline(attemptFetch, deadlineAt);
      } catch (err) {
        if (err && err.code === "ZK_TIMEOUT" && remainingMs(deadlineAt) <= 0) throw err;
        lastErr = err;
        if (attempt < 2 && remainingMs(deadlineAt) > 3000) await sleep(250 * (attempt + 1));
        else if (attempt < 2) break;
      }
    }
    throw lastErr || new Error("HLS fetch failed");
  };
  const getText = (url) => fetchWithRetry(url, true);

  let text = await getText(playlistUrl);
  let parsed = parseHlsPlaylist(text, playlistUrl);
  let audioPlaylistUrl = parsed.audioUri;
  if (parsed.variants.length) {
    // Highest quality variant (Pinterest tops out ~1080p).
    const sorted = [...parsed.variants].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    const chosen = sorted[0];
    text = await getText(chosen.url);
    parsed = parseHlsPlaylist(text, chosen.url);
    if (!audioPlaylistUrl) audioPlaylistUrl = parsed.audioUri;
  }

  // Stream segments to disk in ordered batches (fetched in
  // parallel per batch, written in order; memory stays
  // bounded by one batch instead of the whole file).
  const fetchSegment = async (seg) => {
    const hasRange = seg && seg.start != null && seg.length != null;
    if (!hasRange) return fetchWithRetry(seg.url, false);
    const end = seg.start + seg.length - 1;
    const buf = await fetchWithRetry(seg.url, false, { Range: `bytes=${seg.start}-${end}` });
    // Server ignored the Range header (200 full body):
    // slice the requested window out of the full buffer.
    if (buf.length > seg.length) return buf.subarray(seg.start, seg.start + seg.length);
    return buf;
  };

  const writeSegmentSet = async (pl, partPath) => {
    const entries = [
      ...(pl.mapUrl ? [{ url: pl.mapUrl, start: pl.mapRange?.start ?? null, length: pl.mapRange?.length ?? null }] : []),
      ...pl.segments
    ];
    if (!entries.length) throw new Error("HLS playlist has no segments");

    // Fast path: every entry is a byte range of ONE file
    // (Pinterest .cmfv/.cmfa) — the file itself is a
    // complete fragmented MP4, so stream it once instead
    // of fetching ranges. Bounded by the same deadline.
    const singleUrl = entries.every((e) => e.url === entries[0].url);
    if (singleUrl && entries.length > 1) {
      const file = await downloadToTemp(entries[0].url, {
        maxBytes: LIMITS.video,
        timeoutMs: Math.max(1000, remainingMs(deadlineAt)),
        fetchImpl: deps.fetchImpl,
        label: "Pinterest HLS file download",
        prefix: "pinpart",
        ext: ".mp4",
        headers
      });
      await fs.move(file.path, partPath, { overwrite: true });
      return;
    }

    const stream = fs.createWriteStream(partPath);
    const writeBuf = (buf) => new Promise((resolve, reject) => {
      if (!stream.write(buf)) stream.once("drain", resolve);
      else resolve();
      stream.once("error", reject);
    });
    try {
      const batchSize = Math.min(HLS_CONCURRENCY, 8);
      for (let i = 0; i < entries.length; i += batchSize) {
        const batch = entries.slice(i, i + batchSize);
        const buffers = await Promise.all(batch.map((seg) => fetchSegment(seg)));
        for (const buf of buffers) await writeBuf(buf);
      }
      await new Promise((resolve, reject) => {
        stream.end(resolve);
        stream.once("error", reject);
      });
    } catch (err) {
      stream.destroy();
      throw err;
    }
  };

  const videoPart = `${dest}.vpart`;
  await writeSegmentSet(parsed, videoPart);
  const parts = [videoPart];
  try {
    if (audioPlaylistUrl) {
      const audioText = await getText(audioPlaylistUrl);
      const audioParsed = parseHlsPlaylist(audioText, audioPlaylistUrl);
      const audioPart = `${dest}.apart`;
      await writeSegmentSet(audioParsed, audioPart);
      parts.push(audioPart);
    }
    const ffmpeg = deps.ffmpegImpl || runFfmpeg;
    const args = ["-y"];
    parts.forEach((part) => args.push("-i", part));
    args.push("-c", "copy", "-movflags", "+faststart", dest);
    await withDeadline(ffmpeg(args, Math.min(deps.videoTimeoutMs ?? 20000, Math.max(1000, remainingMs(deadlineAt)))), deadlineAt);
  } finally {
    await Promise.all(parts.map((part) => fs.remove(part).catch(() => {})));
  }
  return dest;
}

function estimateMp4MB(rendition) {
  const height = Number(rendition?.height) || 0;
  const duration = Number(rendition?.duration) || 0;
  if (!height || !duration) return 0;
  const mbps = height >= 1080 ? 9 : height >= 720 ? 5.5 : height >= 480 ? 2.8 : height >= 360 ? 1.4 : 0.8;
  return (mbps * duration) / 8;
}

async function downloadPinVideoInner(pin, deps = {}) {
  const info = pinVideoInfo(pin);
  if (!info) throw new Error("pin has no video URL");
  const headers = { Referer: "https://www.pinterest.com/", "User-Agent": BROWSER_UA };
  const deadlineAt = deps.deadlineAt || (Date.now() + (deps.videoDeadlineMs ?? VIDEO_DEADLINE_MS));

  // Direct MP4 first, best quality down the ladder: skip a
  // rendition only when its estimated size would blow the
  // budget and a smaller one exists. Each attempt gets the
  // remaining deadline, so a slow CDN fails over fast.
  const renditions = (info.mp4Renditions || []).filter((r) => r.url);
  let lastErr = null;
  for (let i = 0; i < renditions.length; i++) {
    const rendition = renditions[i];
    const estMB = estimateMp4MB(rendition);
    if (estMB > MP4_ESTIMATE_CAP_MB && i < renditions.length - 1) continue;
    if (remainingMs(deadlineAt) <= 50) break;
    try {
      const file = await downloadToTemp(rendition.url, {
        maxBytes: LIMITS.video,
        timeoutMs: Math.max(50, remainingMs(deadlineAt)),
        fetchImpl: deps.fetchImpl,
        label: "Pinterest video download",
        prefix: "pinvideo",
        ext: ".mp4",
        headers
      });
      return file.path;
    } catch (err) {
      lastErr = err;
      if (err && err.code === "ZK_TOO_LARGE") continue;
    }
  }
  if (renditions.length && !info.hlsUrl) throw lastErr || new Error("pin has no video URL");

  if (info.hlsUrl) {
    await fs.ensureDir(TMP_DIR);
    const dest = path.join(TMP_DIR, `pinvideo-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mp4`);
    try {
      await downloadHlsSegments(info.hlsUrl, dest, { ...deps, deadlineAt });
    } catch (err) {
      await fs.remove(dest).catch(() => {});
      if (remainingMs(deadlineAt) > 5000) {
        const ffmpeg = deps.ffmpegImpl || runFfmpeg;
        await withDeadline(
          ffmpeg(["-y", "-i", info.hlsUrl, "-c", "copy", "-movflags", "+faststart", dest], Math.max(1000, remainingMs(deadlineAt))),
          deadlineAt
        );
      } else {
        throw err;
      }
    }
    const stat = await fs.stat(dest).catch(() => null);
    if (!stat || stat.size <= 0) throw new Error("Could not build video from HLS");
    if (stat.size > LIMITS.video) {
      await fs.remove(dest).catch(() => {});
      throw new Error(`Video is too large (${(stat.size / 1048576).toFixed(1)}MB, limit 83MB)`);
    }
    return dest;
  }
  throw lastErr || new Error("pin has no video URL");
}

async function downloadPinVideo(pin, deps = {}) {
  // Memory guard: video downloads share the heavy queue
  // with collage renders and ffmpeg muxes.
  return zkHeavy.runHeavy("pinterest-video", () => downloadPinVideoInner(pin, deps));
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
    return message.reply(simpleBox("Pinterest", [`No pins found for "${query}".`], "❌"));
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
      "⚠️ Could not send the image attachment. Links:",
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
      { ...deps, thumbTimeoutMs: deps.thumbTimeoutMs ?? 4000, thumbHeaders: { Referer: "https://www.pinterest.com/" }, prefix: "pincollage" }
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
      "_pinterest <word> — list of 10 images",
      "_pinterest -v <word> — list of 10 videos",
      "Reply with a number from the list; \"next\" shows the next page"
    ], "📌"));
  }

  try {
    const { pins, bookmark } = await searchPage(query, { mode }, deps);
    if (!pins.length) {
      return message.reply(simpleBox("Pinterest", [`No ${mode === "video" ? "video" : "pin"} found for "${query}".`], "❌"));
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
      `${safeErrorMessage(err, "Could not search Pinterest")}\nSearch page: https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`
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
        return message.reply(simpleBox("Pinterest", ["No more results — that was the last page."], "📌"));
      }
      return await sendList(ctx, {
        query: Reply.query,
        mode: Reply.mode,
        pins: nextPins,
        page: (Reply.page || 1) + 1,
        bookmark
      }, deps);
    } catch (err) {
      return message.reply(errorBox("Pinterest", safeErrorMessage(err, "Could not load the next page")));
    }
  }

  const choice = Number.parseInt(text, 10);
  if (!Number.isInteger(choice) || choice < 1 || choice > pins.length) return; // cancel

  const pin = pins[choice - 1];
  // Progress signal while the download runs (⏳ -> ✅).
  const react = async (emoji) => {
    try {
      if (message && typeof message.reaction === "function" && event.messageID)
        await message.reaction(emoji, event.messageID);
    } catch (_) { /* reactions are best-effort */ }
  };
  await react("⏳");
  try {
    const sent = (Reply.mode === "video" || isVideoPin(pin))
      ? await sendPinVideo(message, pin, deps)
      : await sendPinImage(message, pin, deps);
    await react("✅");
    return sent;
  } catch (err) {
    const fallbackUrl = pinVideoInfo(pin)?.mp4Url || pinImageUrl(pin);
    return message.reply(errorBox(
      "Pinterest",
      `${safeErrorMessage(err, "Could not send this pin")}${fallbackUrl ? `\nLink: ${fallbackUrl}` : ""}`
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
      en: "{pn} <word> — list of 10 images\n{pn} -v <word> — list of 10 videos\nReply: number = get that one, next = next page"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return handleReply(ctx);
  },

  _test: {
    parseArgs, buildSearchUrl, searchPins, searchPage, pinImageUrl, pinImageCandidates, pinImageMaxWidth, imageDimensions, pinThumbUrl, pinPosterUrl, estimateMp4MB, pageCache,
    downscalePinCdnUrl, pinTitle,
    pinVideoInfo, isVideoPin, formatCaption, formatList, downloadPinVideo,
    sendPinImage, sendPinVideo, sendList, run, handleReply, parseHlsPlaylist, downloadHlsSegments, PAGE_SIZE
  }
};
