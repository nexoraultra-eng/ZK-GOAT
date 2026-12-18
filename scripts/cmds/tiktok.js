"use strict";

/**
 * TikTok — ZK Bot (by ZK Zihad)
 * Download a TikTok video (no-watermark when the API
 * provides it) or search TikTok videos.
 *
 * Source: TikWM free API (no key)
 *   POST https://www.tikwm.com/api/        (download info)
 *   POST https://www.tikwm.com/api/challenge/search + /challenge/posts (search;
 *        /feed/search is Cloudflare-403 from datacenter IPs, kept as fallback)
 *
 * Usage:
 *   _tiktok <tiktok url>
 *   _tiktok search <word>
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  downloadToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  formatNumber,
  formatBytes,
  safeErrorMessage,
  LIMITS
} = require("./assets/zkWeb.js");

const API_BASE = "https://www.tikwm.com/api";
const TIKTOK_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com"
]);

function extractTikTokUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  return isTikTokUrl(match[0]) ? match[0].replace(/[),.]+$/, "") : null;
}

function isTikTokUrl(url) {
  try {
    const parsed = new URL(url);
    return TIKTOK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function formBody(params) {
  return new URLSearchParams(params).toString();
}

async function fetchVideoInfo(url, deps = {}) {
  const data = await fetchJson(`${API_BASE}/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: formBody({ url, hd: "1" }),
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "TikTok API",
    fetchImpl: deps.fetchImpl
  });
  if (data?.code !== 0 || !data?.data) {
    throw new Error(data?.msg || "TikTok video info pawa jayni");
  }
  return data.data;
}

function sleepMs(ms, deps = {}) {
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitMsg(msg) {
  return /free api limit|1 request\/second|rate limit/i.test(String(msg || ""));
}

async function tikwmPost(pathName, params, deps = {}) {
  const attempt = async () => {
    const data = await fetchJson(`${API_BASE}${pathName}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: formBody(params),
      timeoutMs: deps.timeoutMs ?? 6000,
      label: "TikTok search",
      fetchImpl: deps.fetchImpl
    });
    return data;
  };
  let data = await attempt();
  // TikWM free tier allows ~1 request/second per IP; one patient
  // retry clears most transient limit replies.
  if (data?.code !== 0 && isRateLimitMsg(data?.msg)) {
    await sleepMs(1500, deps);
    data = await attempt();
  }
  if (data?.code !== 0) throw new Error(data?.msg || "TikTok search result pawa jayni");
  return data;
}

function normalizeSearchVideo(video) {
  if (!video || typeof video !== "object") return video;
  return { ...video, id: video.id || video.video_id || "" };
}

// ZK Bot v2.9.3 (audit fix, live-tested 2026-12-18): TikWM
// /feed/search returns Cloudflare 403 from datacenter IPs, but
// /challenge/search + /challenge/posts answer HTTP 200 with real
// videos. Search therefore goes keyword -> best hashtag ->
// hashtag videos first, with the old feed/search as fallback.
async function searchViaChallenge(keyword, deps = {}) {
  const searchData = await tikwmPost("/challenge/search", {
    keywords: keyword,
    count: "10",
    cursor: "0"
  }, deps);
  const challenges = searchData.data?.challenge_list || [];
  if (!challenges.length) return [];
  const wanted = String(keyword || "").toLowerCase().replace(/[#\s]+/g, "");
  const best =
    challenges.find((c) => String(c.cha_name || "").toLowerCase() === wanted) || challenges[0];
  if (!best?.id) return [];
  // Respect the free 1 req/s limit between the two calls.
  await sleepMs(1100, deps);
  const postsData = await tikwmPost("/challenge/posts", {
    challenge_id: String(best.id),
    count: "10",
    cursor: "0"
  }, deps);
  return (postsData.data?.videos || []).map(normalizeSearchVideo);
}

async function searchViaFeed(keyword, deps = {}) {
  const data = await tikwmPost("/feed/search", {
    keywords: keyword,
    count: "10",
    cursor: "0",
    web: "1",
    hd: "1"
  }, deps);
  return (data.data?.videos || []).map(normalizeSearchVideo);
}

// v2.9.9 speed: 10-minute search cache (TikWM free tier is
// rate-limited, so repeat searches should not re-spend it).
const TIKTOK_CACHE_TTL_MS = 10 * 60 * 1000;
const tiktokSearchCache = new Map();

async function searchVideos(keyword, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = tiktokSearchCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.videos;
  }
  let lastErr = null;
  try {
    const videos = await searchViaChallenge(keyword, deps);
    if (videos.length) {
      if (cacheOn) tiktokSearchCache.set(key, { videos, expiresAt: now() + TIKTOK_CACHE_TTL_MS });
      return videos;
    }
  } catch (err) {
    lastErr = err;
  }
  try {
    const videos = await searchViaFeed(keyword, deps);
    if (videos.length) {
      if (cacheOn) tiktokSearchCache.set(key, { videos, expiresAt: now() + TIKTOK_CACHE_TTL_MS });
      return videos;
    }
    if (lastErr) throw lastErr;
    return videos;
  } catch (err) {
    throw lastErr && err?.code === "ZK_CLOUDFLARE" ? lastErr : err;
  }
}

function pickDownload(info) {
  const candidates = [
    { url: info.hdplay, size: Number(info.hd_size) || 0, label: "HD no watermark" },
    { url: info.play, size: Number(info.size) || 0, label: "No watermark" },
    { url: info.wmplay, size: Number(info.wm_size) || 0, label: "Watermark" }
  ].filter((c) => c.url);
  const within = candidates.find((c) => !c.size || c.size <= LIMITS.video);
  return within || candidates[0] || null;
}

function videoUrlFor(info) {
  const author = info.author?.unique_id || info.author?.uniqueId;
  if (author && info.id) return `https://www.tiktok.com/@${author}/video/${info.id}`;
  return info.id ? `https://www.tiktok.com/video/${info.id}` : "";
}

function formatVideoCaption(info, chosen, noteLines = []) {
  const author = info.author?.nickname || info.author?.unique_id || "Unknown";
  const lines = [
    { label: "Author", value: author },
    { label: "Duration", value: `${Number(info.duration) || 0}s` },
    { label: "Quality", value: chosen?.label || "Video" }
  ];
  if (info.play_count != null) lines.push({ label: "Views", value: formatNumber(info.play_count) });
  if (info.digg_count != null) lines.push({ label: "Likes", value: formatNumber(info.digg_count) });
  const link = videoUrlFor(info);
  if (link) lines.push(`🔗 ${link}`);
  const sections = [{ lines }];
  if (noteLines.length) sections.push({ lines: noteLines });
  return zkBox({
    title: truncate(info.title || "TikTok Video", 90),
    icon: "🎵",
    sections
  });
}

function formatSearchResults(keyword, videos) {
  const lines = videos.slice(0, 5).map((video, index) => {
    const author = video.author?.nickname || video.author?.unique_id || "Unknown";
    const views = video.play_count != null ? ` • ${formatNumber(video.play_count)} views` : "";
    return `${index + 1}. ${truncate(video.title || "TikTok video", 80)} — ${author}${views}\n${videoUrlFor(video)}`;
  });
  return zkBox({
    title: `TikTok Search: ${truncate(keyword, 40)}`,
    icon: "🔎",
    sections: [
      { lines },
      { lines: ["Download korte: _tiktok <video link>"] }
    ]
  });
}

async function runDownload(url, ctx, deps) {
  const { message } = ctx;
  const info = await fetchVideoInfo(url, deps);
  const chosen = pickDownload(info);
  if (!chosen) throw new Error("Download link pawa jayni");

  const caption = formatVideoCaption(info, chosen);
  if (chosen.size && chosen.size > LIMITS.video) {
    return message.reply(formatVideoCaption(info, chosen, [
      `⚠️ Video ta Messenger limit er cheye boro (${formatBytes(chosen.size)}).`,
      `Direct link: ${chosen.url}`
    ]));
  }

  let file = null;
  try {
    file = await downloadToTemp(chosen.url, {
      maxBytes: LIMITS.video,
      timeoutMs: deps.downloadTimeoutMs ?? 90000,
      prefix: "tiktok",
      ext: ".mp4",
      label: "TikTok video download",
      fetchImpl: deps.fetchImpl,
      headers: { Referer: "https://www.tiktok.com/" }
    });
    return await sendWithAttachments(message, caption, file.path, {
      cleanupDelayMs: deps.cleanupDelayMs ?? 2000
    });
  } catch (err) {
    if (file?.path) await cleanupFiles(file.path, 0);
    return message.reply(formatVideoCaption(info, chosen, [
      `⚠️ Attachment pathate parlam na (${safeErrorMessage(err)}).`,
      `Direct link: ${chosen.url}`
    ]));
  }
}

async function run(ctx, deps = {}) {
  const { args = [], message, event } = ctx;
  const input = args.join(" ").trim();

  try {
    if (!input) {
      return message.reply(simpleBox("TikTok", [
        "Usage:",
        "_tiktok <tiktok video link>",
        "_tiktok search <word>"
      ], "🎵"));
    }

    if (/^search\b/i.test(input)) {
      const keyword = input.replace(/^search\b/i, "").trim();
      if (!keyword) return message.reply(simpleBox("TikTok Search", ["Search word dao: _tiktok search cat"], "🔎"));
      try {
        const videos = await searchVideos(keyword, deps);
        if (!videos.length) {
          return message.reply(simpleBox("TikTok Search", [`"${keyword}" diye kono video pawa jayni.`], "🔎"));
        }
        return message.reply(formatSearchResults(keyword, videos));
      } catch (err) {
        const blocked =
          err?.code === "ZK_CLOUDFLARE" ||
          err?.status === 403 ||
          /403|cloudflare|block/i.test(String(err?.message || ""));
        const headline = blocked
          ? "TikTok search server ekhon bot request block koreche, tai search result ante parlam na."
          : "TikTok search ekhon korte parlam na (server busy hote pare).";
        return message.reply(errorBox(
          "TikTok Search",
          `${headline}\nDirect video link diye try koro: _tiktok <tiktok link>\nNije search korte: https://www.tiktok.com/search?q=${encodeURIComponent(keyword)}`
        ));
      }
    }

    const url = extractTikTokUrl(input) || extractTikTokUrl(event?.messageReply?.body || "");
    if (!url) {
      return message.reply(simpleBox("TikTok", [
        "Sothik TikTok link dao.",
        "Example: _tiktok https://www.tiktok.com/@user/video/123"
      ], "🎵"));
    }
    return await runDownload(url, ctx, deps);
  } catch (err) {
    return message.reply(errorBox("TikTok", safeErrorMessage(err, "TikTok video ante parlam na")));
  }
}

module.exports = {
  config: {
    name: "tiktok",
    aliases: ["tt", "ttdl", "tiktokdl"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Download TikTok videos (no watermark when available) or search TikTok"
    },
    shortDescription: "TikTok video download/search",
    longDescription:
      "Download a TikTok video from its link using the free TikWM API (HD/no-watermark preferred, direct-link fallback for oversized files), or search TikTok videos by keyword.",
    category: "download",
    guide: {
      en: "{pn} <tiktok link> — video download\n{pn} search <word> — video search"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: {
    extractTikTokUrl,
    isTikTokUrl,
    fetchVideoInfo,
    searchVideos,
    searchViaChallenge,
    searchViaFeed,
    normalizeSearchVideo,
    isRateLimitMsg,
    pickDownload,
    videoUrlFor,
    formatVideoCaption,
    formatSearchResults,
    run
  }
};
