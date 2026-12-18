"use strict";

/**
 * TikTok — ZK Bot (by ZK Zihad)
 * Download a TikTok video (no-watermark when the API
 * provides it) or search TikTok videos.
 *
 * Sources (live-probed 2026-12-18):
 *   Download: Lovetik (lovetik.app/api/ajaxSearch) primary —
 *     verified 0.8s resolve + real MP4 bytes; TikWM
 *     (www.tikwm.com/api/) fallback with HD choice. TikWM's
 *     free daily IP limit was exhausted from the dev VM, so
 *     Lovetik leads. tiklydown/agatz/dreaded were down,
 *     ryzendesu 401, siputzx 404, musicaldown POST failed.
 *   Search: TikWM /challenge/search + /challenge/posts
 *     (cursor paging; /feed/search fallback). No other
 *     keyless search API answered (douyin.wtf 404).
 *
 * Usage:
 *   _tiktok <tiktok url>   → direct download
 *   _tiktok <word>         → search list (10), number reply = download
 *   reply "next"           → next 10
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const {
  fetchJson,
  fetchText,
  downloadToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  formatNumber,
  formatBytes,
  safeErrorMessage,
  LIMITS
} = require("./assets/zkWeb.js");
const { buildPreviewFiles, sendBodyWithPreview } = require("./assets/zkCollage.js");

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


const BROWSER_UA_TT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function decodeHtmlEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseLovetikHtml(html) {
  const text = String(html || "");
  const links = [...text.matchAll(/href="([^"]+)"/g)]
    .map((m) => decodeHtmlEntities(m[1]))
    .filter((u) => /tikcdn|muscdn|v16|v19/i.test(u) && /^https?:\/\//i.test(u));
  const video = links.find((u) => /mime_type=video_mp4|\.mp4/i.test(u)) || links[0] || "";
  const title = decodeHtmlEntities((text.match(/<h3[^>]*>([^<]+)</) || [])[1] || "").trim();
  const cover = (text.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
  return { videoUrl: video, title, cover: decodeHtmlEntities(cover) };
}

async function lovetikDownload(url, deps = {}) {
  const data = await fetchJson("https://lovetik.app/api/ajaxSearch", {
    method: "POST",
    headers: {
      "User-Agent": BROWSER_UA_TT,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: "https://lovetik.app/en"
    },
    body: formBody({ q: url, lang: "en" }),
    timeoutMs: deps.timeoutMs ?? 20000,
    label: "TikTok download (Lovetik)",
    fetchImpl: deps.fetchImpl
  });
  if (data?.status !== "ok" || !data?.data) throw new Error("Lovetik video info pawa jayni");
  const parsed = parseLovetikHtml(data.data);
  if (!parsed.videoUrl) throw new Error("Lovetik download link pawa jayni");
  const handle = (String(url).match(/@([A-Za-z0-9_.]+)/) || [])[1] || "";
  const id = (String(url).match(/video\/(\d+)/) || [])[1] || "";
  return {
    info: {
      id,
      title: parsed.title || "TikTok Video",
      author: { nickname: handle ? `@${handle}` : "TikTok", unique_id: handle },
      duration: 0,
      play: parsed.videoUrl,
      cover: parsed.cover
    },
    chosen: { url: parsed.videoUrl, size: 0, label: "No watermark" },
    source: "lovetik"
  };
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
const PAGE_SIZE = 10;
const FETCH_COUNT = 30;
const SESSION_TTL_MS = 5 * 60 * 1000;

async function challengePosts(challengeId, cursor, deps = {}) {
  const data = await tikwmPost("/challenge/posts", {
    challenge_id: String(challengeId),
    count: String(FETCH_COUNT),
    cursor: String(cursor || "0")
  }, deps);
  return {
    videos: (data.data?.videos || []).map(normalizeSearchVideo),
    cursor: data.data?.cursor ?? null,
    hasMore: Boolean(data.data?.hasMore)
  };
}

async function searchViaChallenge(keyword, deps = {}) {
  const searchData = await tikwmPost("/challenge/search", {
    keywords: keyword,
    count: "10",
    cursor: "0"
  }, deps);
  const challenges = searchData.data?.challenge_list || [];
  if (!challenges.length) return { videos: [], challengeId: null, cursor: null, hasMore: false, feed: false };
  const wanted = String(keyword || "").toLowerCase().replace(/[#\s]+/g, "");
  const best =
    challenges.find((c) => String(c.cha_name || "").toLowerCase() === wanted) || challenges[0];
  if (!best?.id) return { videos: [], challengeId: null, cursor: null, hasMore: false, feed: false };
  // Respect the free 1 req/s limit between the two calls.
  await sleepMs(1100, deps);
  const page = await challengePosts(best.id, "0", deps);
  return { ...page, challengeId: String(best.id), feed: false };
}

async function feedSearchPage(keyword, cursor, deps = {}) {
  const data = await tikwmPost("/feed/search", {
    keywords: keyword,
    count: String(FETCH_COUNT),
    cursor: String(cursor || "0"),
    web: "1",
    hd: "1"
  }, deps);
  return {
    videos: (data.data?.videos || []).map(normalizeSearchVideo),
    cursor: data.data?.cursor ?? null,
    hasMore: Boolean(data.data?.hasMore)
  };
}

async function searchViaFeed(keyword, deps = {}) {
  const page = await feedSearchPage(keyword, "0", deps);
  return { ...page, challengeId: null, feed: true };
}

// v2.9.9 speed: 10-minute search cache (TikWM free tier is
// rate-limited, so repeat searches should not re-spend it).
const TIKTOK_CACHE_TTL_MS = 10 * 60 * 1000;
const tiktokSearchCache = new Map();

async function searchSession(keyword, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = tiktokSearchCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.session;
  }
  let lastErr = null;
  try {
    const session = await searchViaChallenge(keyword, deps);
    if (session.videos.length) {
      if (cacheOn) tiktokSearchCache.set(key, { session, expiresAt: now() + TIKTOK_CACHE_TTL_MS });
      return session;
    }
  } catch (err) {
    lastErr = err;
  }
  try {
    const session = await searchViaFeed(keyword, deps);
    if (session.videos.length) {
      if (cacheOn) tiktokSearchCache.set(key, { session, expiresAt: now() + TIKTOK_CACHE_TTL_MS });
      return session;
    }
    if (lastErr) throw lastErr;
    return session;
  } catch (err) {
    throw lastErr && err?.code === "ZK_CLOUDFLARE" ? lastErr : err;
  }
}

async function searchVideos(keyword, deps = {}) {
  const session = await searchSession(keyword, deps);
  return session.videos;
}

async function fetchNextSessionPage(session, keyword, deps = {}) {
  if (session.feed) {
    const page = await feedSearchPage(keyword, session.cursor, deps);
    return { ...page, challengeId: null, feed: true };
  }
  if (!session.challengeId) return { videos: [], challengeId: null, cursor: null, hasMore: false, feed: false };
  await sleepMs(1100, deps);
  const page = await challengePosts(session.challengeId, session.cursor, deps);
  return { ...page, challengeId: session.challengeId, feed: false };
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
    ...(Number(info.duration) ? [{ label: "Duration", value: `${Number(info.duration)}s` }] : []),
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

/** Cover/poster thumbnail for the numbered preview collage. */
function videoCoverUrl(video) {
  const candidates = [
    video?.cover,
    video?.origin_cover,
    video?.dynamic_cover,
    video?.ai_dynamic_cover,
    video?.thumbnail,
    video?.poster
  ];
  return candidates.find((u) => typeof u === "string" && /^https?:\/\//i.test(u)) || "";
}

function formatSearchResults(keyword, videos, { page = 1, hasNext = false } = {}) {
  const lines = videos.slice(0, PAGE_SIZE).map((video, index) => {
    const author = video.author?.nickname || video.author?.unique_id || "Unknown";
    return `${index + 1}. ${truncate(video.title || "TikTok video", 80)} — ${author}`;
  });
  const footer = [
    "👉 Number diye reply dao (1-10) — oi video ta download hobe.",
    ...(hasNext ? ["⏭️ Porer 10 ta dekhte \"next\" reply dao."] : [])
  ];
  return zkBox({
    title: `TikTok Search: ${truncate(keyword, 40)} (page ${page})`,
    icon: "🔎",
    sections: [{ lines }, { lines: footer }]
  });
}

async function sendSearchList(ctx, session, deps = {}) {
  const { message, event, commandName } = ctx;
  const pageVideos = session.videos.slice(0, PAGE_SIZE);
  const restVideos = session.videos.slice(PAGE_SIZE);
  const hasNext = restVideos.length > 0 || (session.hasMore && session.cursor != null);
  const body = formatSearchResults(session.keyword, pageVideos, { page: session.page || 1, hasNext });

  // Preview collage: video cover gula number badge shoho
  // ekta grid image e, list er sathe pathano hoy. Cover na
  // thakle ba collage fail hole shudhu text list jay.
  let preview = { files: [] };
  try {
    preview = await buildPreviewFiles(
      pageVideos.map((video, index) => ({
        url: videoCoverUrl(video),
        number: index + 1,
        video: true
      })),
      { ...deps, thumbHeaders: { Referer: "https://www.tiktok.com/" }, prefix: "ttcollage" }
    );
  } catch (_) {
    preview = { files: [] };
  }

  const { sent, messageIDs } = await sendBodyWithPreview(message, body, preview.files, deps);
  const registry = deps.onReplyRegistry || global.GoatBot?.onReply;
  if (!sent?.messageID || !registry || typeof registry.set !== "function") {
    throw new Error("reply registry unavailable");
  }
  const ids = messageIDs.length ? messageIDs : [sent.messageID];
  for (const id of ids) {
    registry.set(id, {
      commandName: commandName || "tiktok",
      messageID: id,
      siblingIDs: ids,
      author: event.senderID,
      keyword: session.keyword,
      videos: pageVideos,
      restVideos,
      challengeId: session.challengeId || null,
      cursor: session.cursor ?? null,
      hasMore: Boolean(session.hasMore),
      feed: Boolean(session.feed),
      page: session.page || 1,
      expiresAt: Date.now() + SESSION_TTL_MS
    });
  }
  return sent;
}

async function runDownload(url, ctx, deps) {
  const { message } = ctx;
  let info;
  let chosen;
  try {
    ({ info, chosen } = await lovetikDownload(url, deps));
  } catch (_) {
    info = await fetchVideoInfo(url, deps);
    chosen = pickDownload(info);
  }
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

async function runSearch(ctx, keyword, deps) {
  const { message } = ctx;
  try {
    const session = await searchSession(keyword, deps);
    if (!session.videos.length) {
      return message.reply(simpleBox("TikTok Search", [`"${keyword}" diye kono video pawa jayni.`], "🔎"));
    }
    try {
      return await sendSearchList(ctx, { ...session, keyword, page: 1 }, deps);
    } catch (_) {
      // List flow fail hole prothom video ta direct download.
      const url = videoUrlFor(session.videos[0]);
      if (!url) throw new Error("video link pawa jayni");
      return runDownload(url, ctx, deps);
    }
  } catch (err) {
    const blocked =
      err?.code === "ZK_CLOUDFLARE" ||
      err?.status === 403 ||
      /403|cloudflare|block|limit/i.test(String(err?.message || ""));
    const headline = blocked
      ? "TikTok search server ekhon bot request block/limit koreche, tai search result ante parlam na."
      : "TikTok search ekhon korte parlam na (server busy hote pare).";
    return message.reply(errorBox(
      "TikTok Search",
      `${headline}\nDirect video link diye try koro: _tiktok <tiktok link>\nNije search korte: https://www.tiktok.com/search?q=${encodeURIComponent(keyword)}`
    ));
  }
}

async function run(ctx, deps = {}) {
  const { args = [], message, event } = ctx;
  const input = args.join(" ").trim();

  try {
    if (!input) {
      return message.reply(simpleBox("TikTok", [
        "Usage:",
        "_tiktok <tiktok video link> — download",
        "_tiktok <word> — search list (number reply = download)"
      ], "🎵"));
    }

    // TikTok URL (args ba replied message e) → direct download.
    const url = extractTikTokUrl(input) || extractTikTokUrl(event?.messageReply?.body || "");
    if (url) return await runDownload(url, ctx, deps);

    // Plain text = search ("search" keyword thakleo chole).
    const keyword = input.replace(/^search\b/i, "").trim();
    if (!keyword) return message.reply(simpleBox("TikTok Search", ["Search word dao: _tiktok cat"], "🔎"));
    return runSearch(ctx, keyword, deps);
  } catch (err) {
    return message.reply(errorBox("TikTok", safeErrorMessage(err, "TikTok video ante parlam na")));
  }
}

async function handleReply(ctx, deps = {}) {
  const { event, message, Reply, api } = ctx;
  if (!Reply || String(event.senderID) !== String(Reply.author)) return;

  if (Reply.expiresAt && Date.now() > Reply.expiresAt) {
    return message.reply(simpleBox("TikTok Search", ["Search session expire hoye geche — abar _tiktok <word> dao."], "⏳"));
  }

  const text = String(event.body || "").trim().toLowerCase();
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
      let videos = Array.isArray(Reply.restVideos) ? Reply.restVideos : [];
      let session = {
        keyword: Reply.keyword,
        challengeId: Reply.challengeId,
        cursor: Reply.cursor,
        hasMore: Reply.hasMore,
        feed: Reply.feed,
        videos
      };
      if (!videos.length && session.hasMore && session.cursor != null) {
        const next = await fetchNextSessionPage(session, Reply.keyword, deps);
        const seen = new Set((Reply.videos || []).map((v) => String(v.id)));
        videos = next.videos.filter((v) => !seen.has(String(v.id)));
        session = { ...session, ...next, videos };
      }
      if (!videos.length) {
        return message.reply(simpleBox("TikTok Search", ["Ar kono video nai — eitai shesh page chilo."], "🔎"));
      }
      return await sendSearchList(ctx, { ...session, videos, page: (Reply.page || 1) + 1 }, deps);
    } catch (err) {
      return message.reply(errorBox("TikTok Search", safeErrorMessage(err, "Porer page ante parlam na")));
    }
  }

  const videos = Array.isArray(Reply.videos) ? Reply.videos : [];
  const choice = Number.parseInt(text, 10);
  if (!Number.isInteger(choice) || choice < 1 || choice > videos.length) {
    return message.reply(simpleBox("TikTok Search", [`1-${videos.length} er moddhe ekta number dao, ba "next" likho.`], "🔎"));
  }

  const video = videos[choice - 1];
  const url = videoUrlFor(video);
  try {
    if (!url) throw new Error("video link pawa jayni");
    return await runDownload(url, ctx, deps);
  } catch (err) {
    return message.reply(errorBox("TikTok", `${safeErrorMessage(err, "Video ta download korte parlam na")}${url ? `\nLink: ${url}` : ""}`));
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
      en: "{pn} <tiktok link> — video download\n{pn} <word> — search list, number reply = download, \"next\" = porer page"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return handleReply(ctx);
  },

  _test: {
    extractTikTokUrl,
    isTikTokUrl,
    fetchVideoInfo,
    lovetikDownload,
    parseLovetikHtml,
    searchVideos,
    searchSession,
    searchViaChallenge,
    searchViaFeed,
    fetchNextSessionPage,
    normalizeSearchVideo,
    isRateLimitMsg,
    pickDownload,
    videoUrlFor,
    videoCoverUrl,
    formatVideoCaption,
    formatSearchResults,
    sendSearchList,
    run,
    handleReply,
    PAGE_SIZE,
    SESSION_TTL_MS
  }
};
