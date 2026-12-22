const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");
const { execFile } = require("child_process");

// v3.1.8: সব ডাউনলোড zkWeb-এর keep-alive IPv4/DoH
// agent দিয়ে যায় (Ohio egress-এ প্রতি রিকোয়েস্টে নতুন
// TCP+TLS handshake আর system-DNS stall সময় খেত)।
// zkWeb না থাকলে default agent-ই চলবে।
let zkWeb = null;
try { zkWeb = require("./assets/zkWeb.js"); } catch (_) {}
function netAgents() {
  if (!zkWeb) return {};
  return { httpsAgent: zkWeb.ipv4HttpsAgent, httpAgent: zkWeb.ipv4HttpAgent };
}

// ================= সেটিংস =================
// লিংকের কোনো লিমিট নেই — যত লিংক দেবে সব ডাউনলোড হবে
const CONCURRENCY = 4;        // একসাথে কয়টা ডাউনলোড চলবে
const SEND_LIMIT_MB = 24;     // মেসেঞ্জারে সরাসরি পাঠানোর সাইজ; এর বড় হলে অটো ছোট (কমপ্রেস) করবে
const HARD_LIMIT_MB = 500;    // এর চেয়ে বড় ফাইল নামাবে না (সার্ভার বাঁচাতে)
// v3.1.2: ডাউনলোড ফেইল হলে চ্যাটে কোনো এরর লেখা যাবে না — শুধু ❌ রিঅ্যাক্ট (ZK Zihad, 2026-12-21 19:05 +06)
const COMPRESS = true;        // বড় ভিডিও অটো ছোট করে পাঠাবে (ffmpeg লাগে)
const TIMEOUT_MS = 90000;     // সংযোগ আটকে গেলে থামানোর সীমা
const LONG_TIMEOUT_MS = 600000; // বড় ডাউনলোড/কমপ্রেসের সর্বোচ্চ সময় (১০ মিনিট)
// v3.1.8 গতি: প্রতিটা পদ্ধতির নিজের hard deadline —
// আগে ytdl stream আটকে গেলে race অনির্দিষ্টকাল ঝুলে
// থাকত, তারপর yt-dlp আরও ১০ মিনিট নিত। এখন ধীর
// পদ্ধতি সময়মতো বাদ পড়ে, ❌-ও তাড়াতাড়ি আসে।
const STEP_DEADLINE_MS = { youtube: 100000, tiktok: 45000, facebook: 60000, api: 45000 };
const RACE_SETTLE_MS = 110000;   // race-এর সর্বোচ্চ সময়
const YTDLP_TIMEOUT_MS = 180000; // yt-dlp fallback-এর সীমা (আগে ৬০০s)
const STALL_MS = 12000;          // stream-এ এতক্ষণ কোনো byte না এলে বাদ
const PARALLEL_MIN_BYTES = 8 * 1024 * 1024; // এর বড় হলে Range chunk parallel
const PARALLEL_CHUNKS = 4;
// v3.1.8 cache: একই লিংক আবার এলে ডাউনলোড ছাড়াই
// পাঠাবে (YouTube-এর cache zkMedia ladder-এর ভেতরে)।
const DL_CACHE_MAX_FILES = 30;
const DL_CACHE_MAX_BYTES = 300 * 1024 * 1024;
const DL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Test seam: parallel test files each get their own
// cache dir via env (production leaves it unset).
const CACHE_DIR = process.env.ZK_AUTOLINK_CACHE_DIR
  ? path.resolve(process.env.ZK_AUTOLINK_CACHE_DIR)
  : path.join(__dirname, "cache", "autolink");
const DL_CACHE_DIR = path.join(CACHE_DIR, "dlcache");
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";

// ডাউনলোডার API লিস্ট ({url} এর জায়গায় লিংক বসবে)। কোনো API মরে গেলে পরেরটা চেষ্টা করবে।
// অন্য কাজ করা API জানা থাকলে এখানে নতুন লাইন যোগ করো।
const APIS = [
  "https://nayan-video-downloader.vercel.app/alldown?url={url}",
  "https://noobs-api.top/dipto/alldl?url={url}"
];

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
// ==========================================

// v3.1.2 (ZK Zihad, 2026-12-21 19:05 +06): শুধু ভিডিও
// লিংক ধরবে — "ektu link paile dorbe kno"। আগে সাইটের
// যেকোনো লিংক (প্রোফাইল, পেজ, খবর, ছবির পোস্ট) ধরত।
// এখন hostname + path দুটোই ভিডিও প্যাটার্নে মিলতে
// হবে। ভিডিও নয় এমন লিংক পুরোপুরি উপেক্ষা: কোনো
// রিঅ্যাক্ট নেই, কোনো মেসেজ নেই। সরাসরি মিডিয়া ফাইল
// (.mp4/.jpg ইত্যাদি) লিংকও ধরবে না।
const DIRECT_MEDIA_EXT = /\.(mp4|mov|mkv|webm|avi|mp3|m4a|wav|ogg|jpe?g|png|gif|webp)$/i;

function hostIs(host, base) {
  return host === base || host.endsWith("." + base);
}

function isVideoLink(u) {
  let url;
  try { url = new URL(u); } catch (_) { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  const p = url.pathname;
  if (DIRECT_MEDIA_EXT.test(p)) return false;

  if (host === "fb.watch" || host === "fb.com") return p.length > 1;
  if (hostIs(host, "facebook.com")) {
    // v3.4.5: modern share links are /share/1AbC... (no
    // v/r segment) and shared videos also arrive as
    // story.php?story_fbid=... — both were silently
    // skipped, so the link did nothing at all.
    return /^\/(reel|reels)\//.test(p) ||
      /^\/watch(\/|$)/.test(p) ||
      /\/videos\//.test(p) ||
      /^\/share\/[\w-]+\//.test(p) ||
      /^\/share\/[\w-]+$/.test(p) ||
      (p === "/story.php" && Boolean(url.searchParams.get("story_fbid")));
  }
  if (hostIs(host, "instagram.com") || host === "instagr.am") {
    return /^\/(reel|reels|p|tv)\//.test(p) || /^\/share\/(reel|p)\//.test(p);
  }
  if (host === "youtu.be") return p.length > 1;
  if (hostIs(host, "youtube.com")) {
    return /^\/watch(\/|$)/.test(p) || /^\/(shorts|live|embed|v|clip)\//.test(p);
  }
  if (host === "vm.tiktok.com" || host === "vt.tiktok.com") return p.length > 1;
  if (hostIs(host, "tiktok.com")) {
    return /\/video\//.test(p) || /^\/t\//.test(p) || /^\/v\//.test(p);
  }
  if (hostIs(host, "x.com") || hostIs(host, "twitter.com")) {
    return /\/status\//.test(p);
  }
  if (hostIs(host, "dailymotion.com")) return /^\/video\//.test(p);
  if (host === "dai.ly") return p.length > 1;
  if (hostIs(host, "vimeo.com")) return /^\/\d+/.test(p);
  if (hostIs(host, "streamable.com")) return p.length > 1;
  if (host === "v.redd.it") return p.length > 1;
  if (hostIs(host, "reddit.com")) return /\/comments\//.test(p);
  return false;
}

function extractLinks(text) {
  const all = String(text || "").match(/https?:\/\/[^\s]+/gi) || [];
  const clean = all.map(u => u.replace(/[)\]}>,.!?]+$/, ""));
  // v3.4.5: Messenger wraps pasted links as
  // l.facebook.com/l.php?u=<encoded real link> — unwrap
  // so the real video link inside is what gets checked.
  const unwrapped = clean.map(u => {
    try {
      const parsed = new URL(u);
      if (/^(l|lm)\.facebook\.com$/i.test(parsed.hostname) && parsed.searchParams.get("u"))
        return parsed.searchParams.get("u");
    } catch (_) {}
    return u;
  });
  return [...new Set(unwrapped)].filter(isVideoLink);
}

// v2.9.82: শেয়ার অ্যাটাচমেন্ট থেকে লিংক বের করা —
// Messenger-এ শেয়ার করা ভিডিওর মেসেজে বডিতে লিংক থাকে না,
// লিংক থাকে অ্যাটাচমেন্টের facebookUrl/url-এ। আগে বডি খালি
// হলেই onChat চুপচাপ ফিরে যেত, তাই শেয়ার করা ভিডিওতে
// কিছুই হতো না।
//
// v2.9.84: শুধু শেয়ার-টাইপ অ্যাটাচমেন্টের লিংক ধরা হয়।
// সরাসরি পাঠানো ছবি/ভিডিও/অডিও/স্টিকার/ফাইলের (media
// attachment) CDN লিংক আর ডাউনলোড হবে না — ZK Zihad-এর
// নিয়ম: http লিংক থাকলেই ডাউনলোড হবে।
const MEDIA_ATTACHMENT_TYPES = new Set([
  "photo", "video", "audio", "sticker", "file",
  "animated_image", "gif", "image"
]);

function isShareAttachment(a) {
  if (!a || typeof a !== "object") return false;
  const type = String(a.type || "").toLowerCase();
  if (MEDIA_ATTACHMENT_TYPES.has(type)) return false;
  if (type === "share") return true;
  return Boolean(a.facebookUrl || (a.share && a.share.uri));
}

function extractAttachmentLinks(event) {
  const out = [];
  const atts = Array.isArray(event && event.attachments) ? event.attachments : [];
  for (const a of atts) {
    if (!isShareAttachment(a)) continue;
    const cands = [a.facebookUrl, a.share && a.share.uri, a.url, a.link];
    for (const c of cands) {
      if (typeof c === "string" && isVideoLink(c)) { out.push(c); break; }
    }
  }
  return [...new Set(out)];
}

// MP4 ফাইলে অডিও ট্র্যাক আছে কিনা দেখে (ffmpeg ছাড়াই)
function hasAudioTrack(filepath) {
  try {
    const size = fs.statSync(filepath).size;
    const CH = 4 * 1024 * 1024;
    const fd = fs.openSync(filepath, "r");
    const read = (pos, len) => {
      const b = Buffer.alloc(len);
      const n = fs.readSync(fd, b, 0, len, pos);
      return b.slice(0, n).toString("latin1");
    };
    const text = size <= CH * 2 ? read(0, size) : read(0, CH) + read(size - CH, CH);
    fs.closeSync(fd);
    return /hdlr[\s\S]{8}soun/.test(text);
  } catch (_) { return true; }
}

// hard deadline: সময় পেরিয়ে গেলে promise reject —
// পেছনে চলা কাজের ফল raceSteps নিজেই ফেলে দেয়।
function withDeadline(promise, ms, label) {
  let timer;
  const cap = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`${label} timeout (${ms}ms)`);
      e.code = "ZK_TIMEOUT";
      reject(e);
    }, ms);
  });
  return Promise.race([Promise.resolve(promise), cap]).finally(() => clearTimeout(timer));
}

// stream থেকে ফাইলে লেখে: byte না এলে STALL_MS-এ বাদ,
// মোট TIMEOUT_MS পেরোলেও বাদ, HARD_LIMIT পেরোলেও বাদ।
function writeStreamToFile(stream, filepath, maxBytes) {
  return new Promise((ok, fail) => {
    let got = 0;
    let settled = false;
    const w = fs.createWriteStream(filepath);
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(stallTimer);
      clearTimeout(totalTimer);
      if (err) {
        try { stream.destroy(); } catch (_) {}
        try { w.destroy(); } catch (_) {}
        fail(err);
      } else ok(got);
    };
    let stallTimer = setTimeout(() => done(new Error("stream stall")), STALL_MS);
    const totalTimer = setTimeout(() => done(new Error("stream timeout")), TIMEOUT_MS);
    stream.on("data", c => {
      got += c.length;
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => done(new Error("stream stall")), STALL_MS);
      if (maxBytes && got > maxBytes) return done(new Error("ভিডিও খুবই বড়"));
      if (got / 1024 / 1024 > HARD_LIMIT_MB) return done(new Error("ভিডিও খুবই বড়"));
    });
    stream.pipe(w);
    w.on("finish", () => done(null));
    w.on("error", done);
    stream.on("error", done);
  });
}

// বড় ফাইল Range chunk-এ parallel নামায় (সার্ভার Range
// মানলে)। কোনো chunk ব্যর্থ হলে sequential-এ ফিরে যায়।
async function downloadParallel(videoUrl, filepath, totalBytes) {
  const chunkSize = Math.ceil(totalBytes / PARALLEL_CHUNKS);
  const parts = [];
  try {
    await Promise.all(Array.from({ length: PARALLEL_CHUNKS }, async (_, i) => {
      const start = i * chunkSize;
      const end = Math.min(totalBytes - 1, start + chunkSize - 1);
      if (start > end) return;
      const part = `${filepath}.part${i}`;
      parts.push(part);
      const res = await axios.get(videoUrl, {
        responseType: "stream",
        timeout: TIMEOUT_MS,
        headers: { "User-Agent": BROWSER_UA, Range: `bytes=${start}-${end}` },
        ...netAgents()
      });
      if (res.status && res.status !== 206) {
        res.data.destroy();
        throw new Error(`range rejected (HTTP ${res.status})`);
      }
      await writeStreamToFile(res.data, part, end - start + 1 + 1024);
    }));
    const w = fs.createWriteStream(filepath);
    for (let i = 0; i < PARALLEL_CHUNKS; i++) {
      const part = `${filepath}.part${i}`;
      if (!fs.existsSync(part)) continue;
      await new Promise((ok, fail) => {
        const r = fs.createReadStream(part);
        r.on("error", fail);
        r.on("end", ok);
        r.pipe(w, { end: false });
      });
    }
    await new Promise((ok, fail) => { w.end(ok); w.on("error", fail); });
  } finally {
    for (const p of parts) fs.remove(p).catch(() => {});
  }
}

// ভিডিও লিংক থেকে ফাইল নামায়
async function saveStream(videoUrl, id, title) {
  const filepath = path.join(CACHE_DIR, `${id}.mp4`);
  // প্রথম GET-টাই probe: Range bytes=0-0 চাইলে সার্ভার
  // 206 দিলে মোট সাইজ জানা যায় (parallel হবে), 200
  // দিলে ওই stream-টাই sequential নামে — বাড়তি
  // রিকোয়েস্ট নষ্ট হয় না।
  // v3.4.5: some CDNs refuse the Range probe itself
  // (403/416) — that used to fail the whole download.
  // Fall back to a plain GET stream instead.
  let res;
  try {
    res = await axios.get(videoUrl, {
      responseType: "stream",
      timeout: TIMEOUT_MS,
      headers: { "User-Agent": BROWSER_UA, Range: "bytes=0-0" },
      ...netAgents()
    });
  } catch (probeErr) {
    res = await axios.get(videoUrl, {
      responseType: "stream",
      timeout: TIMEOUT_MS,
      headers: { "User-Agent": BROWSER_UA },
      ...netAgents()
    });
  }
  const rangeTotal = Number(String(res.headers["content-range"] || "").split("/")[1] || 0);
  const len = rangeTotal || Number(res.headers["content-length"] || 0);
  if (len && len / 1024 / 1024 > HARD_LIMIT_MB) {
    res.data.destroy();
    throw new Error(`ভিডিও খুবই বড় (${(len / 1024 / 1024).toFixed(0)}MB)`);
  }
  try {
    if (res.status === 206 && len >= PARALLEL_MIN_BYTES) {
      res.data.destroy();
      try {
        await downloadParallel(videoUrl, filepath, len);
      } catch (_) {
        const retry = await axios.get(videoUrl, {
          responseType: "stream",
          timeout: TIMEOUT_MS,
          headers: { "User-Agent": BROWSER_UA },
          ...netAgents()
        });
        await writeStreamToFile(retry.data, filepath);
      }
    } else {
      await writeStreamToFile(res.data, filepath);
    }
  } catch (e) {
    fs.remove(filepath).catch(() => {});
    throw e;
  }
  const stat = await fs.stat(filepath).catch(() => null);
  if (!stat || stat.size === 0) {
    fs.remove(filepath).catch(() => {});
    throw new Error("ফাইল খালি এসেছে");
  }
  return { title: title || "", filepath, directUrl: videoUrl, noAudio: !hasAudioTrack(filepath) };
}

// শেয়ার লিংক খুলে আসল লিংক বের করা + ট্র্যাকিং বাদ
async function resolveUrl(url) {
  try {
    if (/facebook\.com\/share\/|fb\.watch|fb\.com\/|pin\.it|vm\.tiktok\.com|vt\.tiktok\.com/i.test(url)) {
      const res = await axios.get(url, {
        maxRedirects: 10, timeout: 15000,
        headers: { "User-Agent": BROWSER_UA },
        validateStatus: () => true,
        ...netAgents()
      });
      const finalUrl = res.request && res.request.res && res.request.res.responseUrl;
      if (finalUrl && !/login|checkpoint/i.test(finalUrl)) url = finalUrl;
    }
    if (/facebook\.com|fb\.watch/i.test(url)) {
      const u = new URL(url);
      ["mibextid", "fbclid", "rdid", "share_url", "sfnsn"].forEach(k => u.searchParams.delete(k));
      url = u.toString();
    }
  } catch (_) {}
  return url;
}

// ---------- পদ্ধতি ১: TikTok ----------
async function tiktokDownload(url, id) {
  const { data } = await axios.get("https://www.tikwm.com/api/", { params: { url, hd: 1 }, timeout: 30000, ...netAgents() });
  const d = data && data.data;
  const videoUrl = d && (d.hdplay || d.play);
  if (!videoUrl) throw new Error("TikTok ভিডিও পাওয়া যায়নি");
  return await saveStream(videoUrl, id, d.title);
}

// ---------- পদ্ধতি ২: Facebook (পেজ থেকে সরাসরি, একাধিক লিংক ও ব্রাউজার ভেদে) ----------
const FB_UAS = [
  BROWSER_UA,
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
];

function fbCandidates(url) {
  const out = [url];
  const m = url.match(/\/(?:reel|videos?)\/(\d+)/) || url.match(/[?&]v=(\d+)/);
  if (m) {
    out.push(`https://www.facebook.com/reel/${m[1]}`);
    out.push(`https://m.facebook.com/watch/?v=${m[1]}`);
  }
  return [...new Set(out)];
}

// পেজ থেকে সব ভিডিও লিংক বের করে। rank: 0 = HD (শব্দসহ), 1 = SD (শব্দসহ), 2 = og:video (অনেক সময় শব্দ ছাড়া)
function fbExtract(html) {
  const unesc = s => s
    .replace(/\\\//g, "/").replace(/\\u0025/gi, "%").replace(/\\u0026/gi, "&")
    .replace(/\\u002F/gi, "/").replace(/\\u003D/gi, "=").replace(/&amp;/g, "&");
  const list = [];
  const add = (re, rank) => {
    const g = new RegExp(re.source, "g");
    let m;
    while ((m = g.exec(html))) list.push({ url: unesc(m[1]), rank });
  };
  add(/"browser_native_hd_url":"([^"]+)"/, 0);
  add(/"playable_url_quality_hd":"([^"]+)"/, 0);
  add(/hd_src(?:_no_ratelimit)?["']?\s*:\s*"([^"]+)"/, 0);
  add(/"browser_native_sd_url":"([^"]+)"/, 1);
  add(/"playable_url":"([^"]+)"/, 1);
  add(/sd_src(?:_no_ratelimit)?["']?\s*:\s*"([^"]+)"/, 1);
  add(/<meta property="og:video(?::secure_url|:url)?" content="([^"]+)"/, 2);
  const tm = html.match(/<meta property="og:title" content="([^"]*)"/);
  return { list, title: tm ? unesc(tm[1]) : "" };
}

// লিংকগুলো একে একে নামিয়ে শব্দ (অডিও) আছে এমনটা বেছে নেয়; কোনোটায় শব্দ না থাকলে প্রথমটাই ফেরত দেয়
async function pickWithAudio(urls, id, title) {
  let silent = null, lastErr;
  for (let i = 0; i < Math.min(urls.length, 4); i++) {
    try {
      const f = await saveStream(urls[i], `${id}_c${i}`, title);
      if (!f.noAudio) {
        if (silent) fs.remove(silent.filepath).catch(() => {});
        return f;
      }
      if (!silent) silent = f; else fs.remove(f.filepath).catch(() => {});
    } catch (e) { lastErr = e; }
  }
  if (silent) return silent;
  throw lastErr || new Error("ভিডিও নামানো যায়নি");
}

async function facebookDownload(url, id) {
  const combos = [];
  for (const u of fbCandidates(url)) for (const ua of FB_UAS) combos.push([u, ua]);
  let lastErr;
  const attempt = async ([u, ua]) => {
    const { data: html } = await axios.get(u, {
      timeout: 12000,
      maxRedirects: 5,
      headers: {
        "User-Agent": ua,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Mode": "navigate"
      },
      ...netAgents()
    });
    return fbExtract(String(html));
  };
  // সব পেজ একসাথে আনা হয়; HD লিংক পেলেই আর অপেক্ষা না করে এগিয়ে যায়
  const pages = await new Promise(resolve => {
    const got = [];
    let done = 0, finished = false;
    const finish = () => { if (!finished) { finished = true; resolve(got); } };
    combos.forEach(c =>
      attempt(c)
        .then(p => { got.push(p); if (p.list.some(x => x.rank === 0)) finish(); })
        .catch(e => { lastErr = e; })
        .finally(() => { if (++done === combos.length) finish(); })
    );
  });
  const seen = new Set();
  const cands = [];
  let title = "";
  for (const p of pages) {
    if (!title && p.title) title = p.title;
    for (const c of p.list) if (!seen.has(c.url)) { seen.add(c.url); cands.push(c); }
  }
  cands.sort((a, b) => a.rank - b.rank);
  if (!cands.length) throw new Error(lastErr ? lastErr.message : "পেজে ভিডিও লিংক নেই (প্রাইভেট বা লগইন লাগে)");
  return await pickWithAudio(cands.map(c => c.url), id, title);
}

// ---------- পদ্ধতি ৩: ডাউনলোডার API (সব সাইটের জন্য, ইনস্টল লাগে না) ----------
function findMedia(obj, inputUrl) {
  const BAD = /thumb|cover|image|avatar|poster|preview|icon/i;
  const PRIORITY = ["hdplay", "hd", "high", "play", "video", "url", "download", "link", "result", "low", "sd"];
  const found = [];
  let title = "";
  (function walk(v, key) {
    if (typeof v === "string") {
      if (/^https?:\/\//i.test(v)) {
        if (!BAD.test(key) && v !== inputUrl && !/\.(jpe?g|png|webp|gif)(\?|$)/i.test(v))
          found.push({ key: key.toLowerCase(), url: v });
      } else if (/^(title|caption|desc|description)$/i.test(key) && !title) title = v;
    } else if (Array.isArray(v)) v.forEach(x => walk(x, key));
    else if (v && typeof v === "object") for (const k of Object.keys(v)) walk(v[k], k);
  })(obj, "");
  const rank = f => { const i = PRIORITY.indexOf(f.key); return i === -1 ? 99 : i; };
  found.sort((a, b) => rank(a) - rank(b));
  return { list: found.map(f => f.url), title };
}

async function apiDownload(url, id) {
  let lastErr = "কোনো API থেকে ভিডিও লিংক পাওয়া যায়নি";
  const fetchApi = async tpl => {
    const { data } = await axios.get(tpl.replace("{url}", encodeURIComponent(url)), {
      timeout: 12000, headers: { "User-Agent": BROWSER_UA }, ...netAgents()
    });
    const m = findMedia(data, url);
    if (!m.list.length) throw new Error("API খালি উত্তর দিয়েছে");
    return m;
  };
  // v3.4.5: আগে Promise.any প্রথম API-র উত্তর নিত; ওই
  // API-র media লিংক মরা হলে পুরো step ফেইল করত, দ্বিতীয়
  // API আর চেষ্টাই হতো না। এখন সব API-র উত্তর একসাথে
  // এনে একে একে media নামানো হয় যতক্ষণ একটা কাজ করে।
  const settled = await Promise.allSettled(APIS.map(fetchApi));
  let tried = 0;
  for (const s of settled) {
    if (s.status !== "fulfilled") {
      lastErr = (s.reason && s.reason.message) || lastErr;
      continue;
    }
    try {
      return await pickWithAudio(s.value.list.slice(0, 3), `${id}_a${tried++}`, s.value.title);
    } catch (e) {
      lastErr = (e && e.message) || lastErr;
    }
  }
  throw new Error(lastErr);
}

// ---------- পদ্ধতি ৪: yt-dlp (থাকলে ব্যবহার হবে, না থাকলে বাদ) ----------
const CANDIDATES = [[YTDLP], ["python3", "-m", "yt_dlp"], ["python", "-m", "yt_dlp"]];
function execYtdlp(args, opts, cb, idx = 0) {
  const [cmd, ...pre] = CANDIDATES[idx];
  execFile(cmd, [...pre, ...args], opts, (err, stdout, stderr) => {
    const missing = err && (err.code === "ENOENT" || /No module named/i.test(String(stderr)));
    if (missing && idx + 1 < CANDIDATES.length) return execYtdlp(args, opts, cb, idx + 1);
    cb(err, stdout, stderr);
  });
}

function ytdlpDownload(url, id) {
  return new Promise((resolve, reject) => {
    const args = [
      "--no-playlist", "--no-warnings", "--no-mtime", "--no-cache-dir",
      "--concurrent-fragments", "8", "--socket-timeout", "10",
      "--retries", "2", "--extractor-retries", "1",
      "-f", `best[ext=mp4][filesize<${SEND_LIMIT_MB}M]/best[ext=mp4]/best`,
      "--merge-output-format", "mp4",
      "-o", path.join(CACHE_DIR, `${id}.%(ext)s`),
      "--print", "after_move:%(title)s|||%(filepath)s",
      url
    ];
    const cookieFile = path.join(__dirname, "autolink_cookies.txt");
    if (fs.existsSync(cookieFile)) args.unshift("--cookies", cookieFile);
    execYtdlp(args, { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error("yt-dlp");
        e.missing = err.code === "ENOENT" || /No module named/i.test(String(stderr));
        e.tool = "yt-dlp";
        const text = (stderr || err.message || "").toString();
        e.message = (text.split("\n").reverse().find(l => /ERROR/i.test(l)) || text).trim().slice(0, 200);
        return reject(e);
      }
      const line = stdout.trim().split("\n").pop() || "";
      const [title, filepath] = line.split("|||");
      if (!filepath || !fs.existsSync(filepath.trim())) return reject(new Error("ফাইল পাওয়া যায়নি"));
      resolve({ title: (title || "").trim(), filepath: filepath.trim() });
    });
  });
}

// ---------- YouTube ----------
// v3.1.8 (ZK Zihad, 2026-12-21 21:50 +06: "YouTube
// short video link dile download Kore nah cross
// ache"): Shorts/watch সরাসরি ytdl-core দিয়ে নামত —
// Ohio datacenter IP থেকে YouTube bot-wall
// (LOGIN_REQUIRED / PO-token) আর googlevideo 403
// দেয়, তাই Shorts-এ ❌ আসত; তার ওপর getInfo/stream-এ
// কোনো deadline ছিল না বলে ব্যর্থতাও দেরিতে আসত।
// এখন _video/_ytb-এর প্রমাণিত zkMedia ladder দিয়ে
// নামে: video cache → FastVideo (piped cmf proxy-first,
// ≤720p size discipline, parallel Range, all-403/
// timeout round-2 fresh re-resolve) → legacy race →
// sequential fallback (piped→cobalt→invidious→
// innertube→api→ytdl/yt-dlp)। ytdl-core direct শুধু
// শেষ fallback হিসেবে থাকে (ladder-এর ভেতরেও আছে)।
function normalizeYouTubeId(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch (_) { return null; }
  const host = u.hostname.toLowerCase();
  const valid = (s) => (/^[\w-]{11}$/.test(s || "") ? s : null);
  if (host === "youtu.be") return valid(u.pathname.split("/")[1]);
  if (!hostIs(host, "youtube.com")) return null;
  const v = valid(u.searchParams.get("v"));
  if (v) return v;
  const m = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/);
  return m ? m[1] : null;
}

let _zkMedia;
function getZkMedia() {
  if (_zkMedia !== undefined) return _zkMedia;
  try { return (_zkMedia = require("./assets/zkMedia.js")); } catch (_) { return (_zkMedia = null); }
}

let _ytdl;
function getYtdl() {
  if (_ytdl !== undefined) return _ytdl;
  for (const name of ["@distube/ytdl-core", "ytdl-core"]) {
    try { return (_ytdl = require(name)); } catch (_) {}
  }
  return (_ytdl = null);
}

// শেষ fallback: ytdl-core direct (deadline + stall সহ)
async function youtubeYtdlDirect(url, id) {
  const ytdl = getYtdl();
  if (!ytdl) {
    const e = new Error("ytdl-core নেই");
    e.missing = true; e.tool = "@distube/ytdl-core";
    throw e;
  }
  const info = await withDeadline(ytdl.getInfo(url), 20000, "ytdl getInfo");
  // ছবি+শব্দ একসাথে থাকা ফরম্যাট (মার্জ লাগে না)
  let format;
  try {
    format = ytdl.chooseFormat(info.formats, { quality: "highest", filter: f => f.hasVideo && f.hasAudio && f.container === "mp4" });
  } catch (_) {
    format = ytdl.chooseFormat(info.formats, { quality: "highest", filter: "audioandvideo" });
  }
  const filepath = path.join(CACHE_DIR, `${id}.mp4`);
  try {
    const stream = ytdl.downloadFromInfo(info, { format, highWaterMark: 1 << 25 });
    await writeStreamToFile(stream, filepath);
  } catch (e) {
    fs.remove(filepath).catch(() => {});
    throw e;
  }
  return { title: (info.videoDetails && info.videoDetails.title) || "", filepath, winner: "youtube-ytdl-direct" };
}

async function youtubeDownload(url, id) {
  const videoId = normalizeYouTubeId(url);
  const media = getZkMedia();
  if (!videoId || !media || typeof media.downloadWithSources !== "function") {
    return youtubeYtdlDirect(url, id);
  }
  const dest = path.join(CACHE_DIR, `${id}.mp4`);
  const r = await media.downloadWithSources(
    { videoId, type: "video", dest },
    { videoTotalBudgetMs: 60000 }
  );
  const filepath = (r && r.sendPath) || dest;
  const stat = await fs.stat(filepath).catch(() => null);
  if (!stat || stat.size === 0) throw new Error("YouTube ফাইল খালি এসেছে");
  return {
    title: (r && r.title) || "",
    filepath,
    winner: `youtube-${(r && r.source) || "ladder"}`,
    noAudio: !hasAudioTrack(filepath)
  };
}

// ---------- মূল ডাউনলোড: পদ্ধতিগুলো একসাথে (race) ----------
// v2.9.82 গতি: সাইটের পদ্ধতি আর ডাউনলোডার API একসাথে
// চলে — শব্দসহ যেটা আগে সফল, সেটাই জেতে। আগে একটার পর
// একটা চলত, তাই ধীর পদ্ধতিটা পুরো সময় খেয়ে ফেলত।
// API দুটো apiDownload-এর ভেতরে আগেই Promise.any দিয়ে
// একসাথে চলত; yt-dlp শেষ fallback হিসেবেই থাকে।
function stepLabel(step) {
  return step.name.replace("Download", "").toLowerCase();
}

function raceSteps(steps, url, id) {
  return new Promise((resolve, reject) => {
    const errors = [];
    const missing = [];
    let silent = null; // শব্দ ছাড়া ভিডিও পেলে রেখে দেয়, অন্য পদ্ধতিতে শব্দসহ পেলে সেটা পাঠায়
    let settled = 0;
    let finished = false;
    const finishOk = (r) => { if (!finished) { finished = true; resolve(r); } };
    const settleAll = () => {
      if (finished) return;
      finished = true;
      const err = new Error("সব পদ্ধতি ব্যর্থ");
      err.autolinkErrors = errors;
      err.autolinkMissing = missing;
      err.autolinkSilent = silent;
      reject(err);
    };
    const settleOne = () => {
      if (++settled < steps.length || finished) return;
      settleAll();
    };
    // v3.1.8: race-এর hard settle — কোনো পদ্ধতি
    // deadline পেরিয়েও ঝুলে থাকলে race এখানেই শেষ।
    const settleTimer = setTimeout(settleAll, RACE_SETTLE_MS);
    if (settleTimer.unref) settleTimer.unref();
    const clearSettle = () => clearTimeout(settleTimer);
    steps.forEach((step, i) => {
      const label = stepLabel(step);
      const deadlineMs = STEP_DEADLINE_MS[label] || 45000;
      withDeadline(Promise.resolve().then(() => step(url, `${id}_s${i}`)), deadlineMs, label)
        .then(r => {
          if (finished) { if (r && r.filepath) fs.remove(r.filepath).catch(() => {}); return; }
          if (r && !r.winner) r.winner = label;
          if (r && r.noAudio) {
            if (!silent) silent = r; else fs.remove(r.filepath).catch(() => {});
          } else {
            if (silent) fs.remove(silent.filepath).catch(() => {});
            clearSettle();
            return finishOk(r);
          }
          settleOne();
        })
        .catch(e => {
          if (e && e.missing) missing.push(e.tool || step.name);
          else errors.push(`${label}: ${e && e.message}`);
          console.error(`[autolink] ${step.name} ব্যর্থ:`, e && e.message);
          settleOne();
        });
    });
    if (!steps.length) settleAll();
  });
}

// ---------- v3.1.8 download cache (YouTube ছাড়া) ----------
// canonical key: প্ল্যাটফর্মের video id, না পেলে
// tracking-বাদ দেওয়া URL-এর hash। একই ভিডিওর লিংক
// আবার এলে cache থেকে সাথে সাথে পাঠায়।
function canonicalCacheKey(url) {
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  const host = u.hostname.toLowerCase();
  const p = u.pathname;
  if (hostIs(host, "youtube.com") || host === "youtu.be") return null; // zkMedia ladder-এর নিজের cache আছে
  if (hostIs(host, "facebook.com") || host === "fb.watch") {
    const m = p.match(/\/(?:reel|reels|videos?)\/(\d+)/) || p.match(/\/share\/(?:v|r)\/([\w-]+)/) || [null, u.searchParams.get("v")];
    if (m && m[1]) return `fb:${m[1]}`;
    if (host === "fb.watch") return `fb:${p.split("/")[1]}`;
  }
  if (hostIs(host, "instagram.com")) {
    const m = p.match(/^\/(?:reel|reels|p|tv)\/([\w-]+)/);
    if (m) return `ig:${m[1]}`;
  }
  if (hostIs(host, "tiktok.com")) {
    const m = p.match(/\/video\/(\d+)/);
    if (m) return `tt:${m[1]}`;
  }
  if (hostIs(host, "x.com") || hostIs(host, "twitter.com")) {
    const m = p.match(/\/status\/(\d+)/);
    if (m) return `x:${m[1]}`;
  }
  const clean = new URL(url);
  [...clean.searchParams.keys()].forEach(k => {
    if (/^(utm_|fbclid|igshid|si$|feature$|ref)/i.test(k)) clean.searchParams.delete(k);
  });
  clean.hash = "";
  return `url:${crypto.createHash("sha256").update(clean.toString()).digest("hex").slice(0, 32)}`;
}

function cacheFileFor(key) {
  const name = crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
  return { file: path.join(DL_CACHE_DIR, `${name}.mp4`), meta: path.join(DL_CACHE_DIR, `${name}.json`) };
}

async function cacheGet(key, id) {
  if (!key) return null;
  const { file, meta } = cacheFileFor(key);
  try {
    const m = JSON.parse(await fs.readFile(meta, "utf8"));
    if (!m || Date.now() - (m.at || 0) > DL_CACHE_TTL_MS) return null;
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size === 0) return null;
    const filepath = path.join(CACHE_DIR, `${id}.mp4`);
    await fs.copy(file, filepath, { overwrite: true });
    m.at = Date.now(); // LRU touch
    fs.writeFile(meta, JSON.stringify(m)).catch(() => {});
    return { title: m.title || "", filepath, winner: "cache", noAudio: Boolean(m.noAudio) };
  } catch (_) { return null; }
}

async function cachePut(key, result) {
  if (!key || !result || !result.filepath || result.noAudio) return;
  const { file, meta } = cacheFileFor(key);
  try {
    await fs.ensureDir(DL_CACHE_DIR);
    await fs.copy(result.filepath, file, { overwrite: true });
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size === 0) return;
    await fs.writeFile(meta, JSON.stringify({ key, title: result.title || "", at: Date.now(), bytes: stat.size, noAudio: false }));
    // LRU prune: পুরনোগুলো আগে যাবে
    const names = (await fs.readdir(DL_CACHE_DIR)).filter(n => n.endsWith(".json"));
    const entries = [];
    for (const n of names) {
      try {
        const m = JSON.parse(await fs.readFile(path.join(DL_CACHE_DIR, n), "utf8"));
        entries.push({ name: n.replace(/\.json$/, ""), at: m.at || 0, bytes: m.bytes || 0 });
      } catch (_) {}
    }
    entries.sort((a, b) => a.at - b.at);
    let total = entries.reduce((s, e) => s + e.bytes, 0);
    while (entries.length > DL_CACHE_MAX_FILES || total > DL_CACHE_MAX_BYTES) {
      const old = entries.shift();
      if (!old) break;
      total -= old.bytes;
      fs.remove(path.join(DL_CACHE_DIR, `${old.name}.mp4`)).catch(() => {});
      fs.remove(path.join(DL_CACHE_DIR, `${old.name}.json`)).catch(() => {});
    }
  } catch (_) {}
}

async function download(rawUrl, id) {
  const t0 = Date.now();
  const url = await resolveUrl(rawUrl);
  let host = url;
  try { host = new URL(url).hostname; } catch (_) {}
  const logTiming = (winner) => {
    try { console.log(`[autolink] timing host=${host} totalMs=${Date.now() - t0} winner=${winner}`); } catch (_) {}
  };

  const cacheKey = canonicalCacheKey(url);
  const cached = await cacheGet(cacheKey, id);
  if (cached) {
    logTiming("cache");
    return cached;
  }

  const steps = [];
  if (/tiktok\.com/i.test(url)) steps.push(tiktokDownload);
  if (/facebook\.com|fb\.watch|fb\.com/i.test(url)) steps.push(facebookDownload);
  if (/youtube\.com|youtu\.be/i.test(url)) steps.push(youtubeDownload);
  steps.push(apiDownload);

  const errors = [];
  const missing = [];
  let silent = null;
  try {
    const r = await raceSteps(steps, url, id);
    logTiming(r.winner || "race");
    await cachePut(cacheKey, r).catch(() => {});
    return r;
  } catch (raceErr) {
    errors.push(...(raceErr.autolinkErrors || []));
    missing.push(...(raceErr.autolinkMissing || []));
    silent = raceErr.autolinkSilent || null;
  }
  try {
    const r = await ytdlpDownload(url, `${id}_s${steps.length}`);
    if (silent) fs.remove(silent.filepath).catch(() => {});
    r.winner = "ytdlp";
    logTiming("ytdlp");
    await cachePut(cacheKey, r).catch(() => {});
    return r;
  } catch (e) {
    if (e.missing) missing.push(e.tool || "yt-dlp");
    else errors.push(`ytdlp: ${e.message}`);
    console.error(`[autolink] ytdlpDownload ব্যর্থ:`, e.message);
  }
  if (silent) {
    logTiming(silent.winner || "silent");
    return silent;
  }
  logTiming("none");
  let msg = errors.slice(-2).join(" | ");
  if (missing.length) msg += (msg ? " | " : "") + "ইনস্টল নেই: " + [...new Set(missing)].join(", ");
  throw new Error(msg || "সব পদ্ধতি ব্যর্থ");
}

// একসাথে CONCURRENCY টা করে চালায়
async function runPool(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

// টাইটেল থেকে #হ্যাশট্যাগ, "| পেজের নাম" আর HTML কোড বাদ দেয়
function cleanTitle(t) {
  if (!t) return "";
  t = String(t)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  t = t.replace(/^[^|]*\b(views?|reactions?|likes?|shares?|comments?|plays?)\b[^|]*\|\s*/i, ""); // "120K views · 2.4K reactions |"
  t = t.replace(/\s*\|[^|]*$/, "");            // শেষের "| পেজের নাম"
  t = t.replace(/#[^\s#|]+/g, "");             // সব হ্যাশট্যাগ
  t = t.replace(/\s+/g, " ").replace(/^[\s|\-–—:,.]+|[\s|\-–—:,.]+$/g, "").trim();
  return t.length > 90 ? t.slice(0, 90).trim() + "…" : t;
}

function platformName(url) {
  const map = [
    [/youtube\.com|youtu\.be/i, "YouTube"], [/facebook\.com|fb\.watch/i, "Facebook"],
    [/tiktok\.com/i, "TikTok"], [/instagram\.com/i, "Instagram"], [/twitter\.com|x\.com/i, "Twitter / X"],
    [/reddit\.com|v\.redd\.it/i, "Reddit"], [/vimeo\.com/i, "Vimeo"],
    [/dailymotion\.com|dai\.ly/i, "Dailymotion"], [/streamable\.com/i, "Streamable"]
  ];
  const hit = map.find(([re]) => re.test(url));
  return hit ? hit[1] : "Web";
}

// ক্যাপশন ডিজাইন
function buildCaption({ title, platform, sizeMB, origMB, secs }) {
  const lines = ["┌─ 📥 VIDEO DOWNLOAD ♨", "│"];
  if (title) lines.push(`├ 🎬 ${title}`);
  lines.push(`├ 🌐 ${platform}`);
  lines.push(`├ 📦 ${sizeMB.toFixed(2)} MB` + (origMB ? ` (মূল ${origMB.toFixed(1)} MB, কমপ্রেসড)` : ""));
  lines.push(`└ ⚡ ${secs.toFixed(1)} সেকেন্ডে`);
  return lines.join("\n");
}

// ---------- বড় ভিডিও ছোট করা (ffmpeg) ----------
let _ffmpegPath;
async function getFfmpeg() {
  if (_ffmpegPath !== undefined) return _ffmpegPath;
  const candidates = [];
  try { candidates.push(require("ffmpeg-static")); } catch (_) {}
  try { candidates.push(require("@ffmpeg-installer/ffmpeg").path); } catch (_) {}
  candidates.push("ffmpeg");
  for (const c of candidates) {
    if (!c) continue;
    const ok = await new Promise(r => execFile(c, ["-version"], { timeout: 10000 }, err => r(!err)));
    if (ok) return (_ffmpegPath = c);
  }
  return (_ffmpegPath = null);
}

function getDuration(bin, file) {
  return new Promise(resolve => {
    execFile(bin, ["-i", file], { timeout: 30000 }, (err, so, stderr) => {
      const m = String(stderr).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      resolve(m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0);
    });
  });
}

function runFfmpeg(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: LONG_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 20 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim().split("\n").slice(-2).join(" ").slice(0, 150)));
      resolve();
    });
  });
}

async function doCompress(input, id) {
  const bin = await getFfmpeg();
  if (!bin) throw new Error("ffmpeg নেই");
  const duration = await getDuration(bin, input);
  const output = path.join(CACHE_DIR, `${id}_small.mp4`);
  let target = SEND_LIMIT_MB * 0.92; // MB
  for (let attempt = 0; attempt < 3; attempt++) {
    const args = ["-y", "-i", input];
    if (duration > 0) {
      const total = (target * 8192) / duration;          // কিলোবিট/সেকেন্ড
      const v = Math.max(60, Math.floor(total - 64));
      const h = v >= 1200 ? 720 : v >= 500 ? 480 : 360;
      args.push("-vf", `scale=-2:'min(${h},ih)'`, "-c:v", "libx264", "-preset", "veryfast",
        "-b:v", `${v}k`, "-maxrate", `${Math.floor(v * 1.25)}k`, "-bufsize", `${v * 2}k`);
    } else {
      args.push("-vf", "scale=-2:'min(480,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", String(30 + attempt * 4));
    }
    args.push("-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", output);
    await runFfmpeg(bin, args);
    const mb = fs.statSync(output).size / 1024 / 1024;
    if (mb <= SEND_LIMIT_MB) return output;
    target *= 0.8;
  }
  throw new Error("কমপ্রেস করেও ছোট হয়নি");
}

// একসাথে একটাই কমপ্রেস চলবে (সার্ভার যেন আটকে না যায়)
let ffQueue = Promise.resolve();
function compressVideo(input, id) {
  const job = ffQueue.then(() => doCompress(input, id));
  ffQueue = job.catch(() => {});
  return job;
}

module.exports = {
  config: {
    name: "autolink",
    version: "2.2",
    author: "Zihad",
    countDown: 3,
    role: 0,
    description: "ভিডিও লিংক দিলেই অটো ডাউনলোড (Facebook, Instagram, YouTube, TikTok ও আরও)",
    category: "media",
    guide: { en: "{pn} on | off — অটো ডাউনলোড চালু/বন্ধ\n{pn} check — API চেক" }
  },

  onStart: async function ({ message, args, event, threadsData }) {
    const opt = (args[0] || "").toLowerCase();
    if (opt === "check") {
      const lines = [];
      for (const tpl of APIS) {
        const host = new URL(tpl.replace("{url}", "x")).origin;
        const ok = await axios.get(host, { timeout: 8000, validateStatus: () => true }).then(() => true).catch(() => false);
        lines.push(`${ok ? "✅" : "❌"} ${host}`);
      }
      lines.push(getZkMedia() ? "✅ YouTube (piped ladder + cache)" : "⚠️ YouTube ladder নেই");
      lines.push(getYtdl() ? "✅ ytdl-core (YouTube fallback)" : "⚠️ ytdl-core নেই (YouTube এর জন্য: npm i @distube/ytdl-core)");
      const ytd = await new Promise(r => execYtdlp(["--version"], { timeout: 15000 }, err => r(!err)));
      lines.push(ytd ? "✅ yt-dlp" : "⚠️ yt-dlp নেই (ঐচ্ছিক)");
      const ff = await getFfmpeg();
      lines.push(ff ? "✅ ffmpeg (বড় ভিডিও কমপ্রেস হবে)" : "⚠️ ffmpeg নেই (বড় ভিডিও কমপ্রেস হবে না, লিংক পাঠাবে)");
      return message.reply(`🔧 সিস্টেম চেক\n${lines.join("\n")}`);
    }
    if (opt !== "on" && opt !== "off") {
      const cur = await threadsData.get(event.threadID, "data.autolink");
      return message.reply(`AutoLink এখন: ${cur === false ? "বন্ধ ❌" : "চালু ✅"}\nব্যবহার: autolink on | off | check`);
    }
    await threadsData.set(event.threadID, opt === "on", "data.autolink");
    return message.reply(opt === "on" ? "✅ AutoLink চালু হয়েছে" : "❌ AutoLink বন্ধ হয়েছে");
  },

  onChat: async function ({ api, event, message, threadsData }) {
    try {
      if (String(event.senderID) === String(api.getCurrentUserID())) return;

      // v2.9.82: বডিতে লিংক না থাকলে শেয়ার/ভিডিও
      // অ্যাটাচমেন্টের লিংক নেওয়া হয় (শেয়ার করা
      // ভিডিওর বডি খালি থাকে)। লগে দেখা যায় কী হলো।
      const bodyLinks = extractLinks(event.body);
      const links = bodyLinks.length ? bodyLinks : extractAttachmentLinks(event);
      if (!links.length) {
        const hasHttp = /https?:\/\//i.test(event.body || "");
        const atts = Array.isArray(event.attachments) ? event.attachments : [];
        // v2.9.84: শুধু media attachment (ছবি/ভিডিও
        // সরাসরি পাঠানো) হলে আলাদা লগ — লিংক ছাড়া
        // ডাউনলোড হবে না।
        const onlyMediaAtt = atts.length > 0 && atts.every(a => !isShareAttachment(a));
        if (onlyMediaAtt && !hasHttp) console.log("[autolink] skip media-attachment");
        else if (hasHttp || atts.length) console.log("[autolink] skip non-video-link");
        return;
      }
      for (const link of links) {
        let host = link;
        try { host = new URL(link).hostname; } catch (_) {}
        console.log(`[autolink] link found ${host}`);
      }

      const enabled = await threadsData.get(event.threadID, "data.autolink");
      if (enabled === false) { console.log("[autolink] skip disabled"); return; }

      fs.ensureDirSync(CACHE_DIR);
      try { api.setMessageReaction("⏳", event.messageID, () => {}, true); } catch (_) {}

      let okCount = 0;
      await runPool(links, CONCURRENCY, async (link, i) => {
        const id = `${event.messageID}_${i}`.replace(/[^\w-]/g, "");
        let file, smallPath;
        try {
          const t0 = Date.now();
          file = await download(link, id);
          const origMB = fs.statSync(file.filepath).size / 1024 / 1024;
          let sendPath = file.filepath;
          if (origMB > SEND_LIMIT_MB && COMPRESS) {
            try { smallPath = await compressVideo(file.filepath, id); sendPath = smallPath; }
            catch (ce) { console.error("[autolink] কমপ্রেস ব্যর্থ:", ce.message); }
          }
          const sendMB = fs.statSync(sendPath).size / 1024 / 1024;
          const caption = buildCaption({
            title: cleanTitle(file.title),
            platform: platformName(link),
            sizeMB: sendMB,
            origMB: sendPath !== file.filepath ? origMB : 0,
            secs: (Date.now() - t0) / 1000
          });
          await message.reply({ body: caption, attachment: fs.createReadStream(sendPath) });
          okCount++;
        } catch (e) {
          // v3.1.2: ফেইল হলে চ্যাটে কোনো লেখা নয় —
          // কারণ শুধু কনসোলে, ইউজার দেখবে ❌ রিঅ্যাক্ট।
          console.error("[autolink] ব্যর্থ:", link, "|", e && e.message);
        } finally {
          if (file && file.filepath) fs.remove(file.filepath).catch(() => {});
          if (smallPath) fs.remove(smallPath).catch(() => {});
        }
      });

      try { api.setMessageReaction(okCount ? "✅" : "❌", event.messageID, () => {}, true); } catch (_) {}
    } catch (err) {
      console.error("[autolink]", err);
    }
  }
};
