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
 *   Search (v2.9.73, Ohio live 2026-12-20 12:37):
 *     tikwm fast-refuses the Ohio IP (ZK_CLOUDFLARE /
 *     ZK_HTTP in ~300ms) while VM calls succeed, so the
 *     challenge GET path leads with one fresh-socket
 *     retry after a 3s pause — /challenge/search
 *     (keyword + space-stripped variant, best challenge
 *     by view_count among name-similar) ->
 *     /challenge/posts count=10 with cursor paging —
 *     then /feed/search GET, then a Bing videos
 *     fallback (v2.9.74: titles/usernames/thumbnails
 *     parsed from Bing's own mmeta/vrhm blocks — tikwm
 *     video-info fails from Ohio, so list rows were all
 *     "TikTok video" with no preview picture), then the
 *     older POST
 *     challenge flow. 1 req/s pacing between TikWM
 *     calls. Lists and captions show the cleaned title
 *     only (no hashtags/mentions/URLs, no links).
 *
 * Usage:
 *   _tiktok                → menu
 *   _tiktok profile @user  → profile info
 *   _tiktok search <word>  → search list (10), number reply = download
 *   _tiktok users <word>   → user list
 *   _tiktok video <link>   → direct download
 *   _tiktok follow/like    → admin (needs TikTok login, ❌ only)
 *   _tiktok <word>         → search list (backward compat)
 *   reply "next"           → next 10
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const zkWeb = require("./assets/zkWeb.js");
const {
  fetchJson,
  fetchText,
  downloadToTemp,
  cleanupFiles,
  truncate,
  formatBytes,
  safeErrorMessage,
  LIMITS
} = zkWeb;
const { buildPreviewFiles, sendBodyWithPreview } = require("./assets/zkCollage.js");
const { runMediaJob } = require("./assets/zkMediaGate.js");
const fs = require("fs-extra");

// v2.9.76: apex host leads — VM evidence 2026-12-20:
// tikwm.com/api/challenge/search answers success JSON
// while www.tikwm.com fast-refuses the Ohio IP
// (ZK_HTTP/CF). Host order applies to challenge/search,
// challenge/posts, feed/search and video info.
const TIKWM_HOSTS = [
  { id: "apex", base: "https://tikwm.com/api" },
  { id: "www", base: "https://www.tikwm.com/api" }
];
const API_BASE = TIKWM_HOSTS[0].base;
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
  // v2.9.77: anchor-aware pick. Lovetik offers HD and
  // SD MP4 buttons; the SD no-watermark file uploads
  // far faster (Ohio send ok ms=21140 was upload-bound)
  // so a non-HD MP4 anchor wins over an HD one.
  const anchors = [...text.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({
      url: decodeHtmlEntities(m[1]),
      label: decodeHtmlEntities(String(m[2] || "").replace(/<[^>]*>/g, " ")).trim()
    }))
    .filter((a) => /tikcdn|muscdn|v16|v19/i.test(a.url) && /^https?:\/\//i.test(a.url));
  const isMp4 = (a) => /mime_type=video_mp4|\.mp4/i.test(a.url) || /mp4/i.test(a.label);
  const isHd = (a) => /\bhd\b|high/i.test(a.label);
  const mp4s = anchors.filter(isMp4);
  const video = (mp4s.find((a) => !isHd(a)) || mp4s[0] || anchors[0] || {}).url || "";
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
  if (data?.status !== "ok" || !data?.data) throw new Error("Lovetik video info not found");
  const parsed = parseLovetikHtml(data.data);
  if (!parsed.videoUrl) throw new Error("Lovetik download link not found");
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
  const data = await tikwmCall("POST", "/", { url, hd: "1" }, { ...deps, timeoutMs: deps.timeoutMs ?? 8000, label: "TikTok API" });
  if (!data?.data) throw new Error("TikTok video info not found");
  return data.data;
}

function sleepMs(ms, deps = {}) {
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitMsg(msg) {
  return /free api limit|1 request\/second|rate limit/i.test(String(msg || ""));
}

// v2.9.76 host-aware TikWM core: apex first, then www.
// Per host: one fresh-socket retry on a block error
// (ZK_HTTP/ZK_CLOUDFLARE), 1.1s pacing between calls,
// and the existing 1 req/s rate-limit retry. A non-block
// API error (code != 0) throws immediately — switching
// hosts cannot fix a bad request. deps._tikwmHost
// records the winning host for the search log line.
function isTikwmBlockError(err) {
  return err?.code === "ZK_HTTP" || err?.code === "ZK_CLOUDFLARE";
}

async function tikwmCall(method, pathName, params, deps = {}) {
  const hosts = deps.tikwmHosts || TIKWM_HOSTS;
  let lastErr = null;
  let callsMade = 0;
  // v2.9.77: optional shared deadline (challenge path
  // cap). Every attempt's timeout and pacing sleep draw
  // from the remaining budget; an exhausted budget
  // throws ZK_TIMEOUT so the search falls to Bing at
  // once instead of burning 12s across hosts+retries.
  const remainingMs = () => (deps.tikwmDeadlineAt ? deps.tikwmDeadlineAt - Date.now() : Infinity);
  const deadlineError = () => {
    const err = new Error("TikTok search deadline");
    err.code = "ZK_TIMEOUT";
    return err;
  };
  for (const host of hosts) {
    // Sticky: once a block forced a fresh socket, later
    // calls in this search stay off the refused pool.
    let freshSocket = Boolean(deps.freshSocket || deps._tikwmFreshSocket);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (remainingMs() <= 0) throw deadlineError();
      if (callsMade > 0) await sleepMs(Math.min(1100, Math.max(0, remainingMs())), deps);
      if (remainingMs() <= 0) throw deadlineError();
      callsMade++;
      try {
        const base = {
          headers: method === "POST"
            ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }
            : { "User-Agent": BROWSER_UA_TT },
          timeoutMs: Math.min(deps.timeoutMs ?? 6000, Math.max(1, remainingMs())),
          label: deps.label || "TikTok search",
          fetchImpl: deps.fetchImpl,
          ...(freshSocket ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
        };
        let data = await fetchJson(`${host.base}${pathName}`, method === "POST"
          ? { ...base, method: "POST", body: formBody(params) }
          : { ...base, params });
        // TikWM free tier allows ~1 request/second per
        // IP; one patient retry clears transient limits.
        if (data?.code !== 0 && isRateLimitMsg(data?.msg)) {
          await sleepMs(Math.min(1500, Math.max(0, remainingMs())), deps);
          if (remainingMs() <= 0) throw deadlineError();
          callsMade++;
          data = await fetchJson(`${host.base}${pathName}`, method === "POST"
            ? { ...base, method: "POST", body: formBody(params), timeoutMs: Math.min(base.timeoutMs, Math.max(1, remainingMs())) }
            : { ...base, params, timeoutMs: Math.min(base.timeoutMs, Math.max(1, remainingMs())) });
        }
        if (data?.code !== 0) throw new Error(data?.msg || "TikTok search results not found");
        deps._tikwmHost = host.id;
        return data;
      } catch (err) {
        if (!isTikwmBlockError(err)) throw err;
        lastErr = err;
        if (attempt === 0) {
          // Same host once more on a brand-new socket —
          // the pooled Ohio socket may be the refused one.
          freshSocket = true;
          deps._tikwmFreshSocket = true;
          continue;
        }
        break; // host exhausted -> next host
      }
    }
  }
  throw lastErr || new Error("TikTok search results not found");
}

async function tikwmPost(pathName, params, deps = {}) {
  return tikwmCall("POST", pathName, params, deps);
}

// v2.9.71: list/caption titles are the cleaned title
// only — hashtags, @mentions and URLs stripped, extra
// whitespace collapsed; nothing left -> "TikTok video".
function cleanTikTokTitle(title) {
  const cleaned = String(title || "")
    // v2.9.74: Bing titles carry private-use separator
    // glyphs (U+E000-U+F8FF) between words.
    .replace(/[\uE000-\uF8FF]/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/www\.\S+/gi, " ")
    .replace(/#\S+/g, " ")
    .replace(/@\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "TikTok video";
}

// v2.9.74: never show the generic "TikTok video" when
// the username is known — "@username" identifies the
// row; the generic label is the last resort only.
function displayTitle(video) {
  const cleaned = cleanTikTokTitle(video?.title);
  if (cleaned !== "TikTok video") return cleaned;
  const uniqueId = String(
    video?.author?.unique_id || video?.author?.uniqueId || ""
  ).replace(/^@/, "").trim();
  return uniqueId ? `@${uniqueId}` : cleaned;
}

function normalizeSearchVideo(video) {
  if (!video || typeof video !== "object") return video;
  const author = typeof video.author === "string"
    ? { unique_id: video.author.replace(/^@/, ""), nickname: video.author }
    : video.author;
  return {
    ...video,
    id: video.id || video.video_id || "",
    title: String(video.title || ""),
    author,
    play: video.play || video.play_url || video.url || "",
    cover: video.cover || video.origin_cover || ""
  };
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

// v2.9.71: TikWM GET helper. The POST endpoints answer
// a Cloudflare challenge page from datacenter IPs (VM
// evidence 2026-12-20); the GET endpoints answer JSON.
// fetchJson already throws ZK_CLOUDFLARE on CF HTML and
// ZK_BAD_JSON on an empty/non-JSON body, so both count
// as failure here. Same 1 req/s rate-limit retry as
// the POST helper.
async function tikwmGet(pathName, params, deps = {}) {
  return tikwmCall("GET", pathName, params, deps);
}

async function feedSearchPage(keyword, cursor, deps = {}) {
  const data = await tikwmGet("/feed/search", {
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

// v2.9.71 challenge path over GET: challenge/search
// with the keyword as-is and its space-stripped
// variant (hashtags have no spaces), best challenge =
// highest view_count among name-similar challenges,
// then challenge/posts count=10 with cursor paging.
const CHALLENGE_GET_COUNT = 10;

function pickBestChallenge(challenges, keyword) {
  const list = (Array.isArray(challenges) ? challenges : []).filter((c) => c && c.id != null);
  if (!list.length) return null;
  const wanted = String(keyword || "").toLowerCase().replace(/[#\s]+/g, "");
  const nameOf = (c) => String(c.cha_name || "").toLowerCase().replace(/[#\s]+/g, "");
  const similar = list.filter((c) => {
    const name = nameOf(c);
    return name && wanted && (name === wanted || name.includes(wanted) || wanted.includes(name));
  });
  const pool = similar.length ? similar : list;
  return [...pool].sort((a, b) => (Number(b.view_count) || 0) - (Number(a.view_count) || 0))[0];
}

async function challengePostsGet(challengeId, cursor, deps = {}) {
  const data = await tikwmGet("/challenge/posts", {
    challenge_id: String(challengeId),
    count: String(CHALLENGE_GET_COUNT),
    cursor: String(cursor || "0")
  }, deps);
  return {
    videos: (data.data?.videos || []).map(normalizeSearchVideo),
    cursor: data.data?.cursor ?? null,
    hasMore: Boolean(data.data?.hasMore)
  };
}

async function searchViaChallengeGet(keyword, deps = {}) {
  const variants = [...new Set([
    String(keyword || "").trim(),
    String(keyword || "").replace(/\s+/g, "")
  ].filter(Boolean))];
  const byId = new Map();
  for (let i = 0; i < variants.length; i++) {
    if (i > 0) await sleepMs(1100, deps);
    const data = await tikwmGet("/challenge/search", {
      keywords: variants[i],
      count: "10",
      cursor: "0"
    }, deps);
    for (const c of data.data?.challenge_list || []) {
      if (c && c.id != null && !byId.has(String(c.id))) byId.set(String(c.id), c);
    }
  }
  const best = pickBestChallenge([...byId.values()], keyword);
  if (!best) return { videos: [], challengeId: null, cursor: null, hasMore: false, feed: false, challengeGet: true };
  await sleepMs(1100, deps);
  const postsStartedAt = Date.now();
  const page = await challengePostsGet(best.id, "0", deps);
  ttLog(deps, `search path=challenge-posts ms=${Date.now() - postsStartedAt} results=${page.videos.length}`);
  return { ...page, challengeId: String(best.id), feed: false, challengeGet: true };
}

// v2.9.73: Ohio 12:37 — tikwm answered ZK_CLOUDFLARE /
// ZK_HTTP within ~300ms on every path while the same
// calls succeed from the VM: the Ohio egress IP (or its
// pooled socket) is being refused fast. The challenge
// path retries ONCE after a 3s pause on a fresh socket
// before the search falls through to feed/Bing.
const TIKWM_RETRY_PAUSE_MS = 3000;
// v2.9.77: the whole challenge path (both hosts, both
// keyword variants, fresh-socket retries AND the outer
// 3s-pause retry) shares ONE 4s budget. Ohio 15:00:
// challenge FAIL ms=12409 before Bing answered in
// 280ms — the user waited 12s for a path that was
// never going to answer.
const CHALLENGE_CAP_MS = 4000;

async function searchViaChallengeWithRetry(keyword, deps = {}) {
  const deadlineAt = deps.tikwmDeadlineAt ?? (Date.now() + (deps.challengeCapMs ?? CHALLENGE_CAP_MS));
  const capped = { ...deps, tikwmDeadlineAt: deadlineAt };
  const propagate = (session) => {
    // The capped copy carries tikwmCall's host/fresh
    // markers; the caller's log line reads them.
    if (capped._tikwmHost) deps._tikwmHost = capped._tikwmHost;
    if (capped._tikwmFreshSocket) deps._tikwmFreshSocket = true;
    return session;
  };
  try {
    return propagate(await searchViaChallengeGet(keyword, capped));
  } catch (err) {
    if (!isTikwmBlockError(err) || deps.disableTikwmRetry) throw err;
    const pauseMs = deps.tikwmRetryPauseMs ?? TIKWM_RETRY_PAUSE_MS;
    if (deadlineAt - Date.now() <= pauseMs) throw err;
    ttLog(deps, `search path=challenge retry=1 afterMs=${pauseMs} reason=${ttReason(err)}`);
    await sleepMs(pauseMs, deps);
    return propagate(await searchViaChallengeGet(keyword, { ...capped, freshSocket: true }));
  }
}

// v2.9.73 Bing videos fallback: when tikwm refuses the
// Ohio IP on every path, Bing's videos search still
// returns TikTok video ids in its HTML (VM evidence
// 2026-12-20). Ids come out in document order; titles
// (and play URLs) come from the tikwm video-info GET,
// which answers from Ohio even when search does not.
// Number replies download through the existing flow.
const BING_MAX_IDS = 10;
// v2.9.76: one Bing fetch builds a local pool
// (count=35 -> ~30 blocks); pages of 10 are served
// from the pool without another Bing call.
const BING_POOL_MAX = 35;

function parseBingTikTokIds(html, max = BING_MAX_IDS) {
  const ids = [];
  const seen = new Set();
  const re = /video\/(\d{15,20})/g;
  let m;
  const text = String(html || "");
  while ((m = re.exec(text)) !== null && ids.length < max) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    ids.push(m[1]);
  }
  return ids;
}

// v2.9.74: parse Bing's own result blocks. Each result
// carries mmeta="{...murl,turl...}" (HTML-entity JSON)
// and a vrhm block with "vt" (the real title). Joining
// them gives title + @username + thumbnail with NO
// tikwm call — tikwm video-info fails from Ohio, which
// is why every Bing list row read "TikTok video" and
// the preview collage had no covers to draw.
function decodeBingJsonAttr(raw) {
  try {
    return JSON.parse(decodeHtmlEntities(raw));
  } catch (_) {
    return null;
  }
}

function bingThumbUrl(turl) {
  const url = decodeHtmlEntities(String(turl || ""));
  if (!/^https?:\/\//i.test(url)) return "";
  // Ask Bing's thumb CDN for a portrait preview size.
  return url
    .replace(/([?&])W=\d+/i, "$1W=360")
    .replace(/([?&])H=\d+/i, "$1H=640");
}

function parseBingTikTokResults(html, max = BING_MAX_IDS) {
  const text = String(html || "");
  // vrhm blocks: title ("vt") keyed by murl and mid.
  const titleByMurl = new Map();
  const titleByMid = new Map();
  for (const m of text.matchAll(/vrhm="([^"]+)"/g)) {
    const data = decodeBingJsonAttr(m[1]);
    if (!data) continue;
    const title = String(data.vt || "").trim();
    if (!title) continue;
    if (data.murl) titleByMurl.set(String(data.murl), title);
    if (data.mid) titleByMid.set(String(data.mid), title);
  }
  const results = [];
  const seen = new Set();
  for (const m of text.matchAll(/mmeta="([^"]+)"/g)) {
    if (results.length >= max) break;
    const data = decodeBingJsonAttr(m[1]);
    const murl = String(data?.murl || "");
    const idMatch = murl.match(/tiktok\.com\/@([A-Za-z0-9_.]+)\/video\/(\d{15,20})/i);
    if (!idMatch) continue;
    const [, username, id] = idMatch;
    if (seen.has(id)) continue;
    seen.add(id);
    let title = titleByMurl.get(murl) || titleByMid.get(String(data.mid || "")) || "";
    if (!title) {
      // Fallback: the aria-label right after this block
      // ("<title> · Duration: ... · uploaded by ...").
      const tail = text.slice(m.index, m.index + 4000);
      const aria = tail.match(/aria-label="([^"]+)"/);
      if (aria) {
        title = decodeHtmlEntities(aria[1]).split(" · ")[0].trim();
      }
    }
    results.push({
      id,
      title,
      author: { unique_id: username, nickname: `@${username}` },
      cover: bingThumbUrl(data.turl),
      play: ""
    });
  }
  return results;
}

async function fetchVideoInfoGet(url, deps = {}) {
  const data = await tikwmCall("GET", "/", { url, hd: "1" }, { ...deps, timeoutMs: deps.timeoutMs ?? 8000, label: "TikTok API" });
  if (!data?.data) throw new Error("TikTok video info not found");
  return data.data;
}

async function searchViaBing(keyword, deps = {}) {
  // v2.9.76: site: query puts real TikTok results
  // first; count=35 fetches the whole local pool in
  // one call. parseBingTikTokResults only accepts
  // tiktok.com murls, so YouTube/X blocks Bing mixes
  // in are filtered out entirely.
  const html = await fetchText(
    `https://www.bing.com/videos/search?q=${encodeURIComponent(`site:tiktok.com/video ${keyword}`)}&count=35`,
    {
      headers: { "User-Agent": BROWSER_UA_TT },
      timeoutMs: deps.bingTimeoutMs ?? 8000,
      label: "TikTok search (Bing)",
      fetchImpl: deps.fetchImpl
    }
  );
  // v2.9.74: titles/usernames/thumbs come from the Bing
  // blocks themselves — no per-video tikwm info calls
  // (they fail from Ohio and cost 1.1s pacing each).
  const poolMax = deps.bingMaxIds ?? BING_POOL_MAX;
  let videos = parseBingTikTokResults(html, poolMax)
    .map(normalizeSearchVideo);
  if (!videos.length) {
    // Bare-link fallback if Bing changes its markup:
    // @username/id pairs from hrefs, so rows still show
    // "@username" and download via lovetik on reply.
    const seen = new Set();
    for (const m of String(html || "").matchAll(/tiktok\.com\/@([A-Za-z0-9_.]+)\/video\/(\d{15,20})/gi)) {
      if (seen.has(m[2]) || videos.length >= poolMax) continue;
      seen.add(m[2]);
      videos.push(normalizeSearchVideo({
        id: m[2],
        title: "",
        author: { unique_id: m[1], nickname: `@${m[1]}` }
      }));
    }
  }
  // Local paging: the pool pages 10 at a time from
  // restVideos; hasMore stays false (no remote cursor).
  return { videos, challengeId: null, cursor: null, hasMore: false, feed: false, bing: true };
}

// v2.9.9 speed: 10-minute search cache (TikWM free tier is
// rate-limited, so repeat searches should not re-spend it).
const TIKTOK_CACHE_TTL_MS = 10 * 60 * 1000;
const tiktokSearchCache = new Map();

// v2.9.72: per-path search + download logging so a
// live failure shows which path died and why.
function ttLog(deps, line) {
  try { (deps.log || ((l) => console.log(l)))(`[ZK TikTok] ${line}`); } catch (_) {}
}
function ttReason(err) {
  return String((err && (err.code || err.message)) || err || "error").slice(0, 80);
}

// v2.9.78 (ZK Zihad): a final TikTok failure (search /
// download / send) is a ❌ reaction on the user's
// command message only — no error text. Reasons stay
// in the log. Usage/session notices keep their text.
async function ttFailReact(ctx, err, deps = {}) {
  ttLog(deps, `fail react=❌ reason=${ttReason(err)}`);
  const { message, event, api } = ctx || {};
  try {
    if (typeof deps.setReaction === "function") {
      await deps.setReaction("❌");
    } else if (message && typeof message.reaction === "function" && event?.messageID) {
      await message.reaction("❌", event.messageID);
    } else if (api && typeof api.setMessageReaction === "function" && event?.messageID) {
      await api.setMessageReaction("❌", event.messageID);
    }
  } catch (_) { /* reactions are cosmetic */ }
  return undefined;
}

async function searchSession(keyword, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cacheOn) {
    const hit = tiktokSearchCache.get(key);
    if (hit && hit.expiresAt > now()) {
      // v2.9.77: repeat searches answer from the 10-min
      // pool cache (Bing pool included) — say so.
      ttLog(deps, `search winner=cache path=${hit.session.bing ? "bing" : "cache"} results=${hit.session.videos.length}`);
      return hit.session;
    }
  }
  // v2.9.73 order (Ohio 12:37: tikwm fast-refuses the
  // Ohio IP with ZK_CLOUDFLARE/ZK_HTTP while VM calls
  // succeed): (a) challenge GET path with one
  // fresh-socket retry on a block error, (b) feed/search
  // GET, (c) Bing videos fallback (ids from Bing HTML,
  // titles from tikwm video-info GET), (d) the older
  // POST challenge flow. First path with videos wins;
  // a path answering empty or erroring falls through.
  let lastErr = null;
  let emptySession = null;
  const paths = [
    { id: "challenge", run: () => searchViaChallengeWithRetry(keyword, deps) },
    // v2.9.77: feed gets a short leash too — when
    // tikwm refuses Ohio, Bing (280ms) must not wait
    // behind another multi-second tikwm path.
    { id: "feed", run: () => searchViaFeed(keyword, { ...deps, tikwmDeadlineAt: Date.now() + (deps.feedCapMs ?? 1500) }) },
    { id: "bing", run: () => searchViaBing(keyword, deps) },
    { id: "posts", run: () => searchViaChallenge(keyword, deps) }
  ];
  for (const path of paths) {
    const pathStartedAt = Date.now();
    try {
      const session = await path.run();
      ttLog(deps, `search path=${path.id} ms=${Date.now() - pathStartedAt} results=${session.videos.length}`);
      if (path.id === "challenge") {
        // v2.9.76: which tikwm host answered + whether
        // cursor paging is available for next-page.
        ttLog(deps, `search path=challenge host=${deps._tikwmHost || "?"} results=${session.videos.length} cursor=${session.cursor != null && session.hasMore ? "yes" : "no"}`);
      }
      if (session.videos.length) {
        if (cacheOn) tiktokSearchCache.set(key, { session, expiresAt: now() + TIKTOK_CACHE_TTL_MS });
        return session;
      }
      if (!emptySession) emptySession = session;
    } catch (err) {
      ttLog(deps, `search path=${path.id} ms=${Date.now() - pathStartedAt} FAIL reason=${ttReason(err)}`);
      lastErr = err;
    }
  }
  if (emptySession) return emptySession;
  throw lastErr || new Error("TikTok search results not found");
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
  // v2.9.71: GET-path sessions page over GET count=10.
  const page = session.challengeGet
    ? await challengePostsGet(session.challengeId, session.cursor, deps)
    : await challengePosts(session.challengeId, session.cursor, deps);
  return { ...page, challengeId: session.challengeId, feed: false, challengeGet: Boolean(session.challengeGet) };
}

// v2.9.77: SD-first pick. The Facebook upload is the
// slow leg (send ok ms=21140 live), so the smaller
// no-watermark SD file wins whenever it fits the 8MB
// speed target; HD only when SD is missing or larger
// than HD while HD fits.
const SD_TARGET_BYTES = 8 * 1024 * 1024;

function pickDownload(info) {
  const sd = info.play ? { url: info.play, size: Number(info.size) || 0, label: "No watermark" } : null;
  const hd = info.hdplay ? { url: info.hdplay, size: Number(info.hd_size) || 0, label: "HD no watermark" } : null;
  // v3.4.2: NO watermark anywhere (user order) — the
  // wmplay file is never a candidate; if only a
  // watermarked file exists the download fails ❌.
  const candidates = [sd, hd].filter(Boolean);
  if (!candidates.length) return null;
  if (sd && (!sd.size || sd.size <= SD_TARGET_BYTES)) return sd;
  if (hd && (!hd.size || hd.size <= SD_TARGET_BYTES)) return hd;
  if (sd && hd && sd.size && hd.size) return sd.size <= hd.size ? sd : hd;
  const within = candidates.find((c) => !c.size || c.size <= LIMITS.video);
  return within || candidates[0];
}

function videoUrlFor(info) {
  const author = info.author?.unique_id || info.author?.uniqueId;
  if (author && info.id) return `https://www.tiktok.com/@${author}/video/${info.id}`;
  return info.id ? `https://www.tiktok.com/video/${info.id}` : "";
}

// v2.9.71: caption is the cleaned title only — no
// author/stats lines and no links anywhere.
function formatVideoCaption(info, chosen, noteLines = []) {
  return zkBox({
    title: truncate(displayTitle(info), 90),
    icon: "🎵",
    sections: noteLines.length ? [{ lines: noteLines }] : []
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
  // v2.9.71: title only per row — no author, no stats,
  // no links.
  const lines = videos.slice(0, PAGE_SIZE).map((video, index) =>
    `${index + 1}. ${truncate(displayTitle(video), 80)}`
  );
  const footer = [
    "👉 Reply with a number (1-10) — that video will download.",
    ...(hasNext ? ["⏭️ Reply \"next\" or react for the next page."] : [])
  ];
  return zkBox({
    title: `TikTok Search: ${truncate(keyword, 40)} (page ${page})`,
    icon: "🔎",
    sections: [{ lines }, { lines: footer }]
  });
}

// v2.9.76 next-page system: one paging state drives
// BOTH reply "next" and react-to-edit. Challenge/feed
// sessions page remotely by cursor (count=10); Bing
// sessions page locally from the fetched pool. seenIds
// keeps pages duplicate-free across cursor fetches.
function listStateFromSession(session, pageVideos, restVideos) {
  return {
    keyword: session.keyword,
    videos: pageVideos,
    restVideos,
    challengeId: session.challengeId || null,
    cursor: session.cursor ?? null,
    hasMore: Boolean(session.hasMore),
    feed: Boolean(session.feed),
    challengeGet: Boolean(session.challengeGet),
    bing: Boolean(session.bing),
    page: session.page || 1,
    seenIds: (session.seenIds || pageVideos.map((v) => String(v.id))).slice()
  };
}

function stateHasNext(state) {
  return (state.restVideos || []).length > 0 || (state.hasMore && state.cursor != null);
}

async function advanceListState(state, deps = {}) {
  let pool = Array.isArray(state.restVideos) ? state.restVideos.slice() : [];
  let { cursor, hasMore } = state;
  if (!pool.length && hasMore && cursor != null && !state.bing) {
    const next = await fetchNextSessionPage(
      { feed: state.feed, challengeId: state.challengeId, cursor, hasMore, challengeGet: state.challengeGet },
      state.keyword,
      deps
    );
    const seen = new Set((state.seenIds || []).map(String));
    pool = (next.videos || []).filter((v) => !seen.has(String(v.id)));
    cursor = next.cursor ?? null;
    hasMore = Boolean(next.hasMore);
  }
  if (!pool.length) return null;
  const pageVideos = pool.slice(0, PAGE_SIZE);
  return {
    ...state,
    videos: pageVideos,
    restVideos: pool.slice(PAGE_SIZE),
    cursor,
    hasMore,
    page: (state.page || 1) + 1,
    seenIds: [...(state.seenIds || []), ...pageVideos.map((v) => String(v.id))]
  };
}

// Register reply + reaction paging on the list
// message(s). Reaction stays armed only while a next
// page exists (last page disarms).
// Registrations are keyed by String(messageID) (send acks
// can be numeric, reply/reaction targets are strings).
// Deleting also drops a stale non-string duplicate key.
function deleteRegistration(registry, messageID) {
  if (!registry || messageID == null || typeof registry.delete !== "function") return;
  registry.delete(String(messageID));
  if (typeof messageID !== "string") registry.delete(messageID);
  else if (/^\d+$/.test(messageID) && Number.isSafeInteger(Number(messageID)))
    registry.delete(Number(messageID));
}
function deleteListRegistrations(ids, deps = {}, keepIDs = []) {
  const keep = new Set(keepIDs.filter((id) => id != null).map(String));
  const onReply = deps.onReplyRegistry || global.GoatBot?.onReply;
  const onReaction = deps.onReactionRegistry || global.GoatBot?.onReaction;
  for (const id of ids || []) {
    if (id == null || keep.has(String(id))) continue;
    deleteRegistration(onReply, id);
    deleteRegistration(onReaction, id);
  }
}

function registerListSession(ids, state, ctx, deps = {}) {
  const registry = deps.onReplyRegistry || global.GoatBot?.onReply;
  if (!registry || typeof registry.set !== "function") return false;
  const reactionRegistry = deps.onReactionRegistry || global.GoatBot?.onReaction;
  // One string key per message: numeric/string forms of
  // the same id collapse, and any stale non-string
  // duplicate from an earlier registration is removed
  // before re-registering (react-edit path included).
  const siblingIDs = [...new Set((ids || []).filter((id) => id != null && id !== "").map(String))];
  for (const rawID of ids || []) {
    deleteRegistration(registry, rawID);
    deleteRegistration(reactionRegistry, rawID);
  }
  for (const id of siblingIDs) {
    const entry = {
      commandName: ctx.commandName || "tiktok",
      messageID: String(id),
      siblingIDs,
      author: ctx.event?.senderID,
      threadID: ctx.event?.threadID,
      type: "tiktok-search",
      ...state,
      at: Date.now(),
      expiresAt: Date.now() + SESSION_TTL_MS
    };
    registry.set(String(id), entry);
    if (reactionRegistry && typeof reactionRegistry.set === "function" && stateHasNext(state)) {
      reactionRegistry.set(String(id), entry);
    }
  }
  return true;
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

  // v2.9.75: titles + collage arrive together (one
  // combined message; split fallback sends titles
  // first). Log how many rows carry a real title /
  // @username vs the generic label, plus the send mode.
  const titledRows = pageVideos.filter((v) => displayTitle(v) !== "TikTok video").length;
  const { sent, messageIDs, mode } = await sendBodyWithPreview(message, body, preview.files, deps);
  ttLog(deps, `list titles=${titledRows}/${pageVideos.length} preview=${preview.kind || (preview.files.length ? "thumbs" : "none")} mode=${mode || "?"}`);
  if (!sent?.messageID) throw new Error("reply registry unavailable");
  const ids = messageIDs.length ? messageIDs : [sent.messageID];
  const state = listStateFromSession(session, pageVideos, restVideos);
  if (!registerListSession(ids, state, ctx, deps)) {
    throw new Error("reply registry unavailable");
  }
  // v2.9.77: resolve the top 3 download URLs in the
  // background so a number reply downloads instantly.
  if (deps.prefetchDownloads) prefetchTopDownloads(pageVideos, deps);
  return sent;
}

// v2.9.76: react on the list -> EDIT that same message
// to the next page (goatstore pattern). Registrations
// update in place on the same messageID so the next
// react pages again; last page disarms. Only when
// editMessage is unavailable/fails: send the new page
// fresh, unsend the old list, log the fallback.
// Repeat reacts within 2s (or while a page fetch is in
// flight) are ignored.
const REACT_DEBOUNCE_MS = 2000;
const reactPagingState = new Map();

async function onReactionRun(ctx, deps = {}) {
  const { event, Reaction } = ctx;
  if (!event || !Reaction || Reaction.type !== "tiktok-search") return;
  const reactionText = String(event.reaction || "").trim();
  if (!reactionText && !(Number(event.reactionID) > 0)) return;
  const reactorID = event.userID != null ? event.userID : event.senderID;
  // Fail closed: only the recorded list owner may page it;
  // an entry with no author (or no reactor id) never pages.
  if (Reaction.author == null || reactorID == null ||
      String(reactorID) !== String(Reaction.author)) return;
  const now = deps.now ? deps.now() : Date.now();
  if (Reaction.expiresAt && now > Reaction.expiresAt) {
    deleteListRegistrations(
      [Reaction.messageID, ...(Array.isArray(Reaction.siblingIDs) ? Reaction.siblingIDs : [])],
      deps
    );
    return;
  }
  if (!stateHasNext(Reaction)) return;

  const messageID = String(Reaction.messageID || event.messageID || "");
  const guard = reactPagingState.get(messageID) || { lastAt: 0, inFlight: false };
  if (guard.inFlight || now - guard.lastAt < REACT_DEBOUNCE_MS) return;
  guard.inFlight = true;
  guard.lastAt = now;
  reactPagingState.set(messageID, guard);
  try {
    const nextState = await advanceListState(Reaction, deps);
    if (!nextState) {
      const reactionRegistry = deps.onReactionRegistry || global.GoatBot?.onReaction;
      deleteRegistration(reactionRegistry, Reaction.messageID != null ? Reaction.messageID : messageID);
      return;
    }
    const body = formatSearchResults(nextState.keyword, nextState.videos, {
      page: nextState.page,
      hasNext: stateHasNext(nextState)
    });
    const api = ctx.api || deps.api;
    const editMessage = deps.editMessage || (api && typeof api.editMessage === "function"
      ? (text, id) => api.editMessage(text, id)
      : null);
    if (messageID && editMessage) {
      try {
        await editMessage(body, messageID);
        ttLog(deps, `page=${nextState.page} edit=ok`);
        const ids = [
          Reaction.messageID != null ? Reaction.messageID : messageID,
          ...(Array.isArray(Reaction.siblingIDs) ? Reaction.siblingIDs : [])
        ];
        registerListSession(ids, nextState, {
          commandName: Reaction.commandName || "tiktok",
          event: { senderID: Reaction.author || reactorID, threadID: Reaction.threadID || event.threadID }
        }, deps);
        Object.assign(Reaction, nextState, { at: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
        return { messageID, edited: true, page: nextState.page };
      } catch (err) {
        ttLog(deps, `page=${nextState.page} edit=fail reason=${ttReason(err)} fallback=send-unsend`);
      }
    } else {
      ttLog(deps, `page=${nextState.page} edit=fail reason=editMessage-unavailable fallback=send-unsend`);
    }
    // Last resort: fresh page message + unsend old list.
    const reactCtx = {
      ...ctx,
      event: { ...event, senderID: reactorID != null ? reactorID : Reaction.author || event.senderID }
    };
    const sent = await sendSearchList(reactCtx, {
      ...nextState,
      videos: [...nextState.videos, ...nextState.restVideos]
    }, deps);
    // Old list (and every sibling key) is stale now; the
    // fresh page's registration is the only live one.
    deleteListRegistrations(
      [Reaction.messageID, messageID, ...(Array.isArray(Reaction.siblingIDs) ? Reaction.siblingIDs : [])],
      deps,
      [sent && sent.messageID]
    );
    if (messageID && api && typeof api.unsendMessage === "function") {
      try { await api.unsendMessage(messageID, Reaction.threadID || event.threadID); } catch (_) {}
    }
    return sent;
  } finally {
    const current = reactPagingState.get(messageID);
    if (current) current.inFlight = false;
  }
}

// v2.9.74: send with verification. Ohio live: download
// winner logged but the video never arrived — the temp
// file was cleaned up 2s after the send call while the
// Facebook upload was still reading it. The file now
// lives until the send settles (+30s grace), the result
// is logged, and a failed send retries ONCE after 2s
// with a fresh stream.
async function sendTikTokVideo(message, caption, filePath, deps = {}) {
  const sendOnce = deps.sendVideo
    || (() => message.reply({ body: caption, attachment: fs.createReadStream(filePath) }));
  const startedAt = Date.now();
  // v2.9.77: the send line carries sizeMB — upload time
  // tracks file size, so the log must show both.
  let sizeMB = "?";
  try {
    const stat = await fs.stat(filePath);
    if (stat?.size) sizeMB = (stat.size / 1048576).toFixed(1);
  } catch (_) {}
  try {
    const sent = await sendOnce();
    ttLog(deps, `send ok ms=${Date.now() - startedAt} sizeMB=${sizeMB}`);
    return sent;
  } catch (err) {
    ttLog(deps, `send fail reason=${ttReason(err)} retry=1 afterMs=${deps.sendRetryDelayMs ?? 2000}`);
    await sleepMs(deps.sendRetryDelayMs ?? 2000, deps);
    try {
      const sent = await sendOnce();
      ttLog(deps, `send ok retry=1 ms=${Date.now() - startedAt} sizeMB=${sizeMB}`);
      return sent;
    } catch (err2) {
      ttLog(deps, `send fail retry=1 reason=${ttReason(err2)}`);
      throw err2;
    }
  }
}

// v2.9.77: top-3 download prefetch. After the list is
// sent, the lovetik resolve (URL only, no bytes) for
// the first 3 rows runs in the background, so a number
// reply starts downloading instantly instead of paying
// the ~2s resolve first. Fire-and-forget: failures
// only log. Enabled at the production entry points via
// deps.prefetchDownloads so direct list tests stay
// network-free.
const PREFETCH_TTL_MS = 5 * 60 * 1000;
const prefetchCache = new Map();

function prefetchTopDownloads(pageVideos, deps = {}) {
  const resolve = deps.prefetchResolve || lovetikDownload;
  const now = deps.now || Date.now;
  pageVideos.slice(0, 3).forEach((video, index) => {
    const url = videoUrlFor(video);
    if (!url) return;
    const hit = prefetchCache.get(url);
    if (hit && now() - hit.at < PREFETCH_TTL_MS) return;
    ttLog(deps, `prefetch start rank=${index + 1} id=${video.id}`);
    Promise.resolve()
      .then(() => resolve(url, deps))
      .then(({ info, chosen }) => {
        prefetchCache.set(url, { info, chosen, source: "lovetik", at: now() });
        ttLog(deps, `prefetch ok rank=${index + 1} id=${video.id}`);
      })
      .catch((err) => {
        ttLog(deps, `prefetch fail rank=${index + 1} id=${video.id} reason=${ttReason(err)}`);
      });
  });
}

function takePrefetch(url, deps = {}) {
  const now = deps.now || Date.now;
  const hit = prefetchCache.get(url);
  if (!hit) return null;
  if (now() - hit.at >= PREFETCH_TTL_MS) {
    prefetchCache.delete(url);
    return null;
  }
  return hit;
}

async function runDownloadInner(url, ctx, deps) {
  const { message } = ctx;
  const downloadStartedAt = Date.now();
  let info;
  let chosen;
  let source = "lovetik";
  // v2.9.77: a prefetched resolve (top-3 list rows)
  // skips the lovetik round-trip entirely.
  const prefetched = takePrefetch(url, deps);
  if (prefetched) {
    ({ info, chosen } = prefetched);
    ttLog(deps, `download winner source=lovetik ms=${Date.now() - downloadStartedAt} prefetch=hit`);
  } else {
    try {
      ({ info, chosen } = await lovetikDownload(url, deps));
    } catch (err) {
      ttLog(deps, `download source=lovetik ms=${Date.now() - downloadStartedAt} FAIL reason=${ttReason(err)}`);
      source = "tikwm";
      info = await fetchVideoInfo(url, deps);
      chosen = pickDownload(info);
    }
    ttLog(deps, `download winner source=${source} ms=${Date.now() - downloadStartedAt}`);
  }
  if (!chosen) throw new Error("Download link not found");

  // v2.9.74: caption = cleaned title only, no links.
  // The search row's title wins when the download
  // source only knows a generic one.
  if (cleanTikTokTitle(info.title) === "TikTok video" && ctx.preferredTitle) {
    info = { ...info, title: ctx.preferredTitle };
  }
  if (!info.author?.unique_id && ctx.preferredAuthor?.unique_id) {
    info = { ...info, author: ctx.preferredAuthor };
  }
  const caption = formatVideoCaption(info, chosen);
  if (chosen.size && chosen.size > LIMITS.video) {
    return message.reply(formatVideoCaption(info, chosen, [
      `⚠️ Video is larger than Messenger's limit (${formatBytes(chosen.size)}).`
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
      // v2.9.77: known size lets downloadToTemp pick
      // the 4-chunk parallel path for >1MB videos.
      knownSize: chosen.size || 0,
      headers: { Referer: "https://www.tiktok.com/" }
    });
    ttLog(deps, `download bytes=${file.size} chunks=${file.chunks || 1} downloadMs=${file.downloadMs ?? "?"}`);
    return await sendTikTokVideo(message, caption, file.path, deps);
  } catch (err) {
    // v2.9.78: send/download finals are ❌ reactions
    // at the caller — no failure text.
    throw err;
  } finally {
    // Grace period AFTER the send settles — never delete
    // a file the upload may still be reading.
    if (file?.path) await cleanupFiles(file.path, deps.cleanupDelayMs ?? 30000);
  }
}

// v2.9.74 media gate: tiktok downloads dedupe +
// serialize with sing/ytb/music (one heavy job at a
// time, busy reply for a second distinct request).
async function runDownload(url, ctx, deps = {}) {
  const { result } = await runMediaJob(
    {
      threadID: ctx.event?.threadID,
      senderID: ctx.event?.senderID,
      command: "tiktok",
      query: url,
      message: ctx.message,
      event: ctx.event,
      api: ctx.api
    },
    () => runDownloadInner(url, ctx, deps),
    deps
  );
  return result;
}

async function runSearch(ctx, keyword, deps) {
  const { message } = ctx;
  try {
    const session = await searchSession(keyword, deps);
    if (!session.videos.length) {
      return ttFailReact(ctx, new Error(`no videos found for "${keyword}"`), deps);
    }
    try {
      return await sendSearchList(ctx, { ...session, keyword, page: 1 }, { ...deps, prefetchDownloads: deps.prefetchDownloads !== false });
    } catch (_) {
      // List flow fail hole prothom video ta direct download.
      const url = videoUrlFor(session.videos[0]);
      if (!url) throw new Error("video link not found");
      return runDownload(url, ctx, deps);
    }
  } catch (err) {
    // v2.9.78: final failure = ❌ reaction only.
    return ttFailReact(ctx, err, deps);
  }
}

// v3.4.1 subcommand system (user screenshot 2026-12-22
// 09:45 +06): bare _tiktok shows the menu; profile /
// search / users / video / follow / like dispatch.
// Search list, design, speed and download flow above
// are untouched. Old bare keyword search still works.
function resolvePrefix(ctx) {
  if (typeof ctx?.prefix === "string" && ctx.prefix) return ctx.prefix;
  try {
    const p = ctx?.utils?.getPrefix?.(ctx?.event?.threadID);
    if (typeof p === "string" && p) return p;
  } catch (_) {}
  return global.GoatBot?.config?.prefix || "_";
}

function tiktokMenu(prefix) {
  const p = prefix || "_";
  return [
    "🎵 TikTok command:",
    `${p}tiktok profile @username`,
    `${p}tiktok search <keyword> (number reply = download)`,
    `${p}tiktok users <keyword>`,
    `${p}tiktok video <link>`,
    `${p}tiktok follow @username (admin)`,
    `${p}tiktok like <link> (admin)`
  ].join("\n");
}

function formatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "—";
  if (num >= 1e9) return `${(num / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (num >= 1e6) return `${(num / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(num);
}

function cleanUsername(raw) {
  const m = String(raw || "").trim().match(/@?([A-Za-z0-9_.]+)/);
  return m ? m[1] : "";
}

async function fetchUserProfile(username, deps = {}) {
  const data = await tikwmCall("GET", "/user/info", { unique_id: username }, {
    ...deps, timeoutMs: deps.timeoutMs ?? 8000, label: "TikTok profile"
  });
  const user = data?.data?.user || data?.data?.userInfo?.user || data?.data;
  const stats = data?.data?.stats || data?.data?.userInfo?.stats || user?.stats || {};
  if (!user || !(user.uniqueId || user.unique_id || user.nickname)) {
    throw new Error("TikTok profile not found");
  }
  return {
    nickname: user.nickname || "",
    uniqueId: user.uniqueId || user.unique_id || username,
    signature: user.signature || "",
    followers: stats.followerCount ?? stats.follower_count,
    following: stats.followingCount ?? stats.following_count,
    likes: stats.heartCount ?? stats.heart ?? stats.diggCount,
    videos: stats.videoCount ?? stats.video_count
  };
}

function formatProfile(profile) {
  const lines = [
    `👤 ${profile.nickname || `@${profile.uniqueId}`}`,
    `@${profile.uniqueId}`,
    `👥 Followers: ${formatCount(profile.followers)}`,
    `➡️ Following: ${formatCount(profile.following)}`,
    `❤️ Likes: ${formatCount(profile.likes)}`,
    `🎬 Videos: ${formatCount(profile.videos)}`
  ];
  if (profile.signature) lines.push(`📝 ${truncate(profile.signature, 120)}`);
  return simpleBox("TikTok Profile", lines, "🎵");
}

async function runProfile(ctx, rawUsername, deps) {
  const username = cleanUsername(rawUsername);
  if (!username) return ttFailReact(ctx, new Error("profile username missing"), deps);
  try {
    const profile = await fetchUserProfile(username, deps);
    return ctx.message.reply(formatProfile(profile));
  } catch (err) {
    return ttFailReact(ctx, err, deps);
  }
}

function normalizeUserRow(row) {
  const user = row?.user || row?.user_info || row || {};
  const stats = row?.stats || user?.stats || {};
  return {
    nickname: user.nickname || "",
    uniqueId: user.uniqueId || user.unique_id || "",
    followers: stats.followerCount ?? stats.follower_count ?? row?.follower_count
  };
}

async function searchUsers(keyword, deps = {}) {
  const data = await tikwmCall("GET", "/user/search", { keywords: keyword, count: "10", cursor: "0" }, {
    ...deps, timeoutMs: deps.timeoutMs ?? 8000, label: "TikTok users"
  });
  const list = data?.data?.user_list || data?.data?.users || data?.data?.list
    || (Array.isArray(data?.data) ? data.data : []);
  return list.map(normalizeUserRow).filter((u) => u.uniqueId).slice(0, PAGE_SIZE);
}

function formatUserResults(keyword, users, prefix) {
  const lines = users.map((u, i) =>
    `${i + 1}. ${truncate(u.nickname || `@${u.uniqueId}`, 40)} (@${u.uniqueId}) — ${formatCount(u.followers)} followers`
  );
  return zkBox({
    title: `TikTok Users: ${truncate(keyword, 40)}`,
    icon: "👥",
    sections: [{ lines }, { lines: [`👉 ${prefix || "_"}tiktok profile @username — profile info`] }]
  });
}

async function runUsers(ctx, keyword, deps) {
  if (!keyword) return ttFailReact(ctx, new Error("users keyword missing"), deps);
  try {
    const users = await searchUsers(keyword, deps);
    if (!users.length) return ttFailReact(ctx, new Error(`no users found for "${keyword}"`), deps);
    return ctx.message.reply(formatUserResults(keyword, users, resolvePrefix(ctx)));
  } catch (err) {
    return ttFailReact(ctx, err, deps);
  }
}

// follow/like need a logged-in TikTok account session;
// no free route exists without one. Admin-only, and
// honestly ❌ only — never fake success.
async function runFollowLike(ctx, action, deps) {
  if (!(Number(ctx.role) >= 2)) {
    return ttFailReact(ctx, new Error(`${action} admin only`), deps);
  }
  return ttFailReact(ctx, new Error(`${action} needs a TikTok account login — no free route`), deps);
}

async function run(ctx, deps = {}) {
  const { args = [], message, event } = ctx;
  const input = args.join(" ").trim();

  try {
    if (!input) {
      return message.reply(tiktokMenu(resolvePrefix(ctx)));
    }

    const sub = String(args[0] || "").toLowerCase();
    const rest = args.slice(1).join(" ").trim();

    if (sub === "profile") return runProfile(ctx, rest, deps);
    if (sub === "users") return runUsers(ctx, rest, deps);
    if (sub === "follow") return runFollowLike(ctx, "follow", deps);
    if (sub === "like") return runFollowLike(ctx, "like", deps);
    if (sub === "video") {
      const videoUrl = extractTikTokUrl(rest);
      if (!videoUrl) return ttFailReact(ctx, new Error("video link missing"), deps);
      return await runDownload(videoUrl, ctx, deps);
    }
    if (sub === "search") {
      if (!rest) return ttFailReact(ctx, new Error("search keyword missing"), deps);
      return runSearch(ctx, rest, deps);
    }

    // TikTok URL (args ba replied message e) → direct download.
    const url = extractTikTokUrl(input) || extractTikTokUrl(event?.messageReply?.body || "");
    if (url) return await runDownload(url, ctx, deps);

    // Plain text = search (backward compat).
    return runSearch(ctx, input, deps);
  } catch (err) {
    return ttFailReact(ctx, err, deps);
  }
}

// In-flight reply consumption guard: a valid number/next
// reply consumes the list registration synchronously and
// debounces a concurrent duplicate reply to the same list
// while the download/page advance is still running.
const replyInFlight = new Set();

async function handleReply(ctx, deps = {}) {
  const { event, message, Reply, api } = ctx;
  if (!Reply || Reply.author == null || event.senderID == null ||
      String(event.senderID) !== String(Reply.author)) return;

  const listIDs = [Reply.messageID,
    ...(Array.isArray(Reply.siblingIDs) ? Reply.siblingIDs : [])]
    .filter((id) => id != null && id !== "");

  if (Reply.expiresAt && Date.now() > Reply.expiresAt) {
    deleteListRegistrations(listIDs, deps);
    return message.reply(simpleBox("TikTok Search", ["Search session expired — run _tiktok <word> again."], "⏳"));
  }

  const text = String(event.body || "").trim().toLowerCase();
  const videos = Array.isArray(Reply.videos) ? Reply.videos : [];

  // Validate BEFORE unsending or consuming the list: an
  // invalid reply (partial number, out of range, "next"
  // on the last page, a row with no link) leaves the list
  // armed so the user can reply again correctly.
  let video = null;
  let url = null;
  if (text === "next") {
    if (!stateHasNext(Reply)) {
      return message.reply(simpleBox("TikTok Search", ["No more videos — that was the last page."], "🔎"));
    }
  } else if (/^\d+$/.test(text)) {
    const choice = Number(text);
    if (choice < 1 || choice > videos.length) {
      return message.reply(simpleBox("TikTok Search", [`Reply with a number from 1-${videos.length}, or type "next".`], "🔎"));
    }
    video = videos[choice - 1];
    url = videoUrlFor(video);
    if (!url) return ttFailReact(ctx, new Error("video link not found"), deps);
  } else {
    return message.reply(simpleBox("TikTok Search", [`Reply with a number from 1-${videos.length}, or type "next".`], "🔎"));
  }

  // Consumption/debounce, synchronously before any await:
  // the registration is deleted and a concurrent duplicate
  // reply to this list is ignored while this one runs.
  const flightKey = listIDs.length
    ? String(listIDs[0])
    : `${event.threadID}:${event.senderID}`;
  if (replyInFlight.has(flightKey)) return undefined;
  replyInFlight.add(flightKey);
  deleteListRegistrations(listIDs, deps);

  const unsendList = (keepID) => {
    if (!api || typeof api.unsendMessage !== "function") return;
    for (const id of new Set(listIDs.map(String))) {
      if (keepID != null && id === String(keepID)) continue;
      try {
        const pending = api.unsendMessage(id);
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      } catch (_) { /* unsend is best-effort */ }
    }
  };

  try {
    if (text === "next") {
      // v2.9.76: reply "next" and react share one
      // advance path (cursor fetch or local Bing pool).
      const state = {
        keyword: Reply.keyword,
        videos: Reply.videos || [],
        restVideos: Reply.restVideos || [],
        challengeId: Reply.challengeId,
        cursor: Reply.cursor,
        hasMore: Reply.hasMore,
        feed: Reply.feed,
        challengeGet: Reply.challengeGet,
        bing: Reply.bing,
        page: Reply.page || 1,
        seenIds: Reply.seenIds || (Reply.videos || []).map((v) => String(v.id))
      };
      try {
        const nextState = await advanceListState(state, deps);
        if (!nextState) {
          // Pool exhausted: the old list was never unsent,
          // so re-arm it — its rows are still pickable.
          registerListSession(listIDs, state,
            { commandName: ctx.commandName || Reply.commandName, event }, deps);
          return message.reply(simpleBox("TikTok Search", ["No more videos — that was the last page."], "🔎"));
        }
        const sent = await sendSearchList(ctx, {
          ...nextState,
          videos: [...nextState.videos, ...nextState.restVideos]
        }, { ...deps, prefetchDownloads: deps.prefetchDownloads !== false });
        unsendList(sent && sent.messageID);
        return sent;
      } catch (err) {
        // Advance/send failed before a new list landed:
        // restore the old registration (list still visible)
        // and fail with ❌ only.
        registerListSession(listIDs, state,
          { commandName: ctx.commandName || Reply.commandName, event }, deps);
        return ttFailReact(ctx, err, deps);
      }
    }

    unsendList(null);
    try {
      return await runDownload(url, {
        ...ctx,
        preferredTitle: video.title,
        preferredAuthor: video.author
      }, deps);
    } catch (err) {
      return ttFailReact(ctx, err, deps);
    }
  } finally {
    replyInFlight.delete(flightKey);
  }
}

module.exports = {
  config: {
    name: "tiktok",
    aliases: ["tt", "ttdl", "tiktokdl"],
    version: "1.1",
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
      en: "{pn} — menu\n{pn} profile @username\n{pn} search <keyword> — number reply = download, \"next\"/react = next page\n{pn} users <keyword>\n{pn} video <link>\n{pn} follow @username (admin)\n{pn} like <link> (admin)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return handleReply(ctx);
  },

  onReaction: async function (ctx) {
    return onReactionRun(ctx);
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
    searchViaChallengeGet,
    searchViaChallengeWithRetry,
    searchViaFeed,
    searchViaBing,
    parseBingTikTokIds,
    parseBingTikTokResults,
    bingThumbUrl,
    displayTitle,
    sendTikTokVideo,
    fetchVideoInfoGet,
    isTikwmBlockError,
    TIKWM_RETRY_PAUSE_MS,
    tikwmGet,
    pickBestChallenge,
    challengePostsGet,
    cleanTikTokTitle,
    fetchNextSessionPage,
    normalizeSearchVideo,
    isRateLimitMsg,
    pickDownload,
    videoUrlFor,
    videoCoverUrl,
    formatVideoCaption,
    formatSearchResults,
    sendSearchList,
    prefetchTopDownloads,
    takePrefetch,
    prefetchCache,
    PREFETCH_TTL_MS,
    SD_TARGET_BYTES,
    CHALLENGE_CAP_MS,
    onReactionRun,
    reactPagingState,
    replyInFlight,
    advanceListState,
    stateHasNext,
    listStateFromSession,
    registerListSession,
    tikwmCall,
    TIKWM_HOSTS,
    BING_POOL_MAX,
    run,
    tiktokMenu,
    resolvePrefix,
    fetchUserProfile,
    formatProfile,
    searchUsers,
    formatUserResults,
    formatCount,
    cleanUsername,
    runDownload,
    runSearch,
    ttFailReact,
    handleReply,
    PAGE_SIZE,
    SESSION_TTL_MS
  }
};
