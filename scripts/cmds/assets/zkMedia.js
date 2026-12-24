// ============================================
//  zkMedia.js — shared YouTube song/video helper
//  Used by: sing.js, video.js, ytb.js
//  Author : ZK Zihad
//
//  Download flow (YouTube blocks datacenter IPs, so the resilient
//  third-party sources run BEFORE anything that talks to YouTube
//  directly from this host):
//    VIDEO (v2.9.22 speed rework): probe-first, single-winner.
//    All sources resolve candidates in parallel (Piped/Invidious/
//    Innertube/Cobalt/yt-dlp/ytdl/API at 480p/360p/720p), each
//    candidate is Range-probed (~1.5MB) for real MB/s, the best
//    ETA wins (480p preferred, ≤12MB target, 720p only at
//    ≥3MB/s), and ONLY the winner downloads — parallel Range
//    chunks at full bandwidth. A winner whose throughput
//    collapses (<0.3MB/s for 5s) is abandoned for the next
//    candidate. The old all-source race + sequential fallback
//    below remain as the last resort when every probe fails.
//    AUDIO keeps the v2.9.4 race:
//    1) RACE: Invidious + Cobalt + Piped concurrently (tight
//       clocks, first finished download wins, losers aborted);
//       video also races ytdl (PO-token-free client rotation)
//       and the MP4 API. Each racer walks its healthy instances
//       in speed order, so one instance's 500 costs ~1s, not a
//       full sequential-chain timeout. Search races the same
//       sources in parallel with a 10-minute cache.
//    2) Sequential fallback: Invidious -> Piped -> Cobalt (full
//       multi-instance walks, fresh-URL retries)
//    3) David Cyril API (ytmp3 / ytmp4)
//    4) @distube/ytdl-core (multi player-client)
//    5) MP4 backup (audio only, itself raced)
//  Instances are ordered by measured speed; an instance that just
//  failed is parked for 5 minutes. fetchAndSend sends only the
//  finished media with a one-line caption — no cover card and no
//  progress box (the ⏳ → ✅/❌ reaction is the progress signal).
//  Search and video-info use the same resilient sources first and
//  only scrape youtube.com as the last resort.
// ============================================

const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { zkBox, simpleBox } = require("./zkBox.js");
const zkWeb = require("./zkWeb.js");
const zkHeavy = require("../../../bot/handler/zkHeavy.js");
const { runMediaJob } = require("./zkMediaGate.js");

// v2.9.67: every media fetch rides IPv4 (undici Agent
// connect family 4 via zkWeb). An injected deps.fetchImpl
// owns its transport, so the dispatcher is added only for
// the real global fetch — or when opts.dispatcher is set
// explicitly (fresh-connection stall retry).
function mediaFetch(url, opts = {}, deps = {}) {
  const impl = deps.fetchImpl || fetch;
  const dispatcher = opts.dispatcher || (deps.fetchImpl ? undefined : zkWeb.getIpv4Dispatcher());
  return impl(url, dispatcher ? { ...opts, dispatcher } : opts);
}

const API_BASE = "https://apis.davidcyril.name.ng";

// Resilient source instances, live-verified from a datacenter VM on
// 2026-12-18 (real video ID, Range download of the audio/video bytes).
// v2.9.9 speed rework re-probed 18 Piped + 16 Invidious + 27 Cobalt
// candidates (search + streams + real byte downloads):
// - Piped: pipedapi.cmf.sh was fastest (search 1.3s) and the only
//   one with audioStreams (5) plus 17 videoStreams; its muxed
//   itag-18 and audio downloads verified 206 ftyp. private.coffee
//   and ducks.party verified for muxed video (audioStreams empty,
//   so their audio falls through to Invidious/Cobalt). The other
//   15 candidates were dead (410/403/502/DNS) or shut down.
// - Invidious: yt.chocolatemoo53.com search+audio verified (206
//   ftypdash; no muxed formatStreams for the probe video, so its
//   video path is weak — Piped/Cobalt carry video). darkness
//   search intermittently 400s (DB pool). invidious.f5.si demoted
//   last: search works but /videos returned zero formats after
//   22s in re-verification — tight resolve timeouts + health
//   parking bound its cost. nadeko (403), nerdvpn (401),
//   tiekoetter (403) and the rest were unusable.
// - Cobalt: only api.cobalt.liubquanti.click is keyless and alive
//   (26 others dead/timeout/auth-required, incl. api.cobalt.tools
//   which now demands a JWT). Its tunnel verified end-to-end:
//   full 29.9MB MP4 in 14.4s and 3.4MB MP3 in 4.9s.
// Instances that failed live checks (403/410/502/auth-required) are
// intentionally not listed. Each list can be overridden with a
// comma-separated env var when instances rotate. Health ordering
// (EWMA + 5-min cooldown) re-ranks these at runtime, which also
// covers Singapore-datacenter differences from the VM probes.
function envInstances(name, fallback) {
  const raw = String(process.env[name] || "").trim();
  if (!raw) return fallback;
  const list = raw.split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return list.length ? list : fallback;
}

const PIPED_INSTANCES = envInstances("ZK_PIPED_INSTANCES", [
  "https://pipedapi.cmf.sh",
  "https://api.piped.private.coffee",
  "https://pipedapi.ducks.party"
]);
// v2.9.70 (VM evidence 2026-12-20): only pipedapi.cmf.sh
// passes search+streams+bytes; ducks.party and
// private.coffee answer search but their /streams carry
// no audio (LBRY-only / 500 SignInConfirmNotBot), so they
// are search-only fallbacks and must never burn resolve
// budget. Stream resolution is cmf-only unless the
// operator pins ZK_PIPED_INSTANCES (then that list is
// the stream pool) or a caller overrides pipedInstances.
const PIPED_STREAM_INSTANCES = ["https://pipedapi.cmf.sh"];
const PIPED_SEARCH_ONLY_INSTANCES = [
  "https://pipedapi.ducks.party",
  "https://api.piped.private.coffee"
];
const INVIDIOUS_INSTANCES = envInstances("ZK_INVIDIOUS_INSTANCES", [
  "https://yt.chocolatemoo53.com",
  "https://invidious.darkness.services"
  // v2.9.70 (VM evidence 2026-12-20): chocolatemoo is the
  // only official-list api:true instance and passes
  // search+resolve+bytes incl. its local=true proxy, so
  // it leads; darkness resolves + serves direct bytes but
  // its search timed out and its local proxy disconnects
  // (proxy-broken below), so it is the direct fallback.
  // invidious.f5.si removed 2026-12-18: /videos returned 200 with zero
  // formats after 22s in live probes — useless for downloads.
]);
const COBALT_INSTANCES = envInstances("ZK_COBALT_INSTANCES", [
  "https://cobaltapi.cjs.nz",
  "https://api.cobalt.liubquanti.click"
  // v2.9.70: cobaltapi.cjs.nz verified keyless with real
  // tunnel bytes (2026-12-20); liubquanti stays second —
  // its tunnel is sometimes empty per-video, which the
  // mandatory byte-verify rejects.
]);
// ---------- runtime instance discovery (v2.9.49) ----------
// Live 2026-12-19 Singapore failure: every hardcoded instance
// was down at once (Piped 500, Invidious 403, Cobalt/YouTube
// timeouts) and the bot had nowhere else to go. Instances now
// rotate in from the public lists, refreshed every 6h:
//   Piped     TeamPiped documentation public-instances table
//             (docs.piped.video says to parse it dynamically;
//             piped.video/api/v1/instances is a frontend 404)
//   Invidious https://api.invidious.io/instances.json
//   Cobalt    squairdev/cobalt.directory backend list
//             (api,frontend,protocol lines)
// Static/env lists stay as the seed and the fallback; a failed
// list fetch never breaks a download. EWMA health (below)
// ranks the merged pool by recent success, so dead instances
// sink on their own.
const INSTANCE_LIST_TTL_MS = 6 * 60 * 60 * 1000;
const INSTANCE_LIST_URLS = {
  piped: process.env.ZK_PIPED_LIST_URL ||
    "https://raw.githubusercontent.com/TeamPiped/documentation/main/content/docs/public-instances/index.md",
  invidious: process.env.ZK_INVIDIOUS_LIST_URL ||
    "https://api.invidious.io/instances.json?sort_by=type,health",
  cobalt: process.env.ZK_COBALT_LIST_URL ||
    "https://raw.githubusercontent.com/squairdev/cobalt.directory/master/backend/instances"
};
const INSTANCE_ENV_NAMES = {
  piped: "ZK_PIPED_INSTANCES",
  invidious: "ZK_INVIDIOUS_INSTANCES",
  cobalt: "ZK_COBALT_INSTANCES"
};
const instanceListCache = new Map(); // source -> { at, list }
let instanceListInflight = null;

function normalizeInstanceUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return null;
    return u.origin;
  } catch (_) {
    return null;
  }
}

function parsePipedInstanceList(input) {
  const urls = [];
  const seen = new Set();
  const push = (raw) => {
    const origin = normalizeInstanceUrl(raw);
    if (!origin || seen.has(origin)) return;
    let host = "";
    try { host = new URL(origin).hostname; } catch (_) { return; }
    if (!/piped/i.test(host)) return;
    // The docs site and the frontend itself are not APIs.
    if (/(^|\.)docs\.piped\.video$/i.test(host)) return;
    if (/^(www\.)?piped\.video$/i.test(host)) return;
    seen.add(origin);
    urls.push(origin);
  };
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      push(item.api_url || item.apiUrl || item.api || item.url);
    }
  } else {
    const text = String(input || "");
    for (const match of text.matchAll(/https:\/\/[^\s|)\]<"]+/g)) push(match[0]);
  }
  return urls.slice(0, 24);
}

function parseInvidiousInstanceList(input) {
  const rows = Array.isArray(input) ? input : [];
  const scored = [];
  for (const row of rows) {
    const meta = Array.isArray(row) ? row[1] : row;
    if (!meta || meta.type !== "https") continue;
    const uri = normalizeInstanceUrl(meta.uri);
    if (!uri) continue;
    if (meta.monitor && meta.monitor.down) continue;
    scored.push({
      uri,
      api: meta.api === true,
      uptime: Number(meta.monitor?.uptime ?? 0)
    });
  }
  // API-enabled instances first (api:false ones 403 the API),
  // then by monitored uptime.
  scored.sort((a, b) => (b.api - a.api) || (b.uptime - a.uptime));
  return [...new Set(scored.map((s) => s.uri))].slice(0, 16);
}

function parseCobaltInstanceList(input) {
  const urls = [];
  const seen = new Set();
  const push = (api, protocol) => {
    const host = String(api || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (!host || /[\s,]/.test(host)) return;
    if (protocol && String(protocol).trim().toLowerCase() !== "https") return;
    const origin = normalizeInstanceUrl(`https://${host}`);
    if (!origin || seen.has(origin)) return;
    seen.add(origin);
    urls.push(origin);
  };
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      push(item.api || item.url, item.protocol || "https");
    }
  } else {
    for (const line of String(input || "").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const parts = trimmed.split(",");
      push(parts[0], parts[2] || "https");
    }
  }
  // Official imput.net instances demand Turnstile/JWT — keep
  // them as last-resort tail entries, community ones first.
  return urls
    .sort((a, b) => Number(/imput\.net$/i.test(a)) - Number(/imput\.net$/i.test(b)))
    .slice(0, 24);
}

const INSTANCE_LIST_PARSERS = {
  piped: parsePipedInstanceList,
  invidious: parseInvidiousInstanceList,
  cobalt: parseCobaltInstanceList
};

async function refreshInstanceLists(deps = {}) {
  if (deps.disableInstanceDiscovery) return instanceListCache;
  // Test seams that fake fetchJson own the network; without an
  // explicit instanceListFetch seam a refresh would hit the
  // real network from inside a test — skip it there.
  if (!deps.instanceListFetch && deps.fetchJson) return instanceListCache;
  if (instanceListInflight && !deps.instanceListFetch) return instanceListInflight;
  const now = (deps.now || Date.now)();
  const fetchText = deps.instanceListFetch ||
    ((url) => httpGetText(url, deps.instanceListTimeoutMs ?? 2000));
  const run = (async () => {
    await Promise.all(Object.keys(INSTANCE_LIST_PARSERS).map(async (source) => {
      try {
        // v2.9.67: hard 2s rejecting race per list — a hung
        // list fetch must never hold the refresh (live
        // refreshMs=21204 against a 2s cap).
        const raw = await withHardCap(
          Promise.resolve().then(() => fetchText(INSTANCE_LIST_URLS[source])),
          deps.instanceListTimeoutMs ?? 2000,
          "Instance list fetch"
        );
        const data = source === "invidious" && typeof raw === "string" ? JSON.parse(raw) : raw;
        const list = INSTANCE_LIST_PARSERS[source](data);
        if (list.length) instanceListCache.set(source, { at: now, list });
      } catch (_) {
        // List fetch failed: keep the previous list / static seed.
      }
    }));
    return instanceListCache;
  })();
  if (!deps.instanceListFetch) {
    instanceListInflight = run.finally(() => { instanceListInflight = null; });
    return instanceListInflight;
  }
  return run;
}

function clearInstanceListCache() {
  instanceListCache.clear();
}

// The instance pool every resolver walks: caller override >
// operator env pin > static seed merged with the discovered
// list. Stale lists refresh in the background; no refresh
// ever blocks a resolve round (v2.9.67).
function instancePool(source, deps = {}) {
  const override = deps[`${source}Instances`];
  if (Array.isArray(override) && override.length) return override;
  const statics = { piped: PIPED_INSTANCES, invidious: INVIDIOUS_INSTANCES, cobalt: COBALT_INSTANCES }[source] || [];
  if (deps.disableInstanceDiscovery) return statics;
  if (process.env[INSTANCE_ENV_NAMES[source]]) return statics;
  const now = (deps.now || Date.now)();
  const cached = instanceListCache.get(source);
  if (!cached || now - cached.at > INSTANCE_LIST_TTL_MS) {
    refreshInstanceLists(deps).catch(() => {});
  }
  if (!cached?.list?.length) return statics;
  return [...new Set([...statics, ...cached.list])];
}

// v2.9.70: the Piped pool stream resolution may use.
// Discovered Piped hosts are search-grade at best (only
// cmf streams), so streams ignore discovery: caller
// override > operator env pin (ZK_PIPED_INSTANCES, read
// into PIPED_INSTANCES) > cmf only.
function pipedStreamPool(deps = {}) {
  if (Array.isArray(deps.pipedStreamInstances) && deps.pipedStreamInstances.length) {
    return deps.pipedStreamInstances;
  }
  if (Array.isArray(deps.pipedInstances) && deps.pipedInstances.length) {
    return deps.pipedInstances;
  }
  if (process.env.ZK_PIPED_INSTANCES) return PIPED_INSTANCES;
  return PIPED_STREAM_INSTANCES;
}

// v2.9.70: Piped hosts that answer search but cannot
// stream — search fallback only. A caller pinning
// pipedInstances owns the whole Piped surface, so the
// search-only source stands down then.
function pipedSearchOnlyPool(deps = {}) {
  if (Array.isArray(deps.pipedSearchInstances)) return deps.pipedSearchInstances;
  if (Array.isArray(deps.pipedInstances) && deps.pipedInstances.length) return [];
  if (process.env.ZK_PIPED_SEARCH_INSTANCES) {
    return envInstances("ZK_PIPED_SEARCH_INSTANCES", PIPED_SEARCH_ONLY_INSTANCES);
  }
  return PIPED_SEARCH_ONLY_INSTANCES;
}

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
  let origin = null;
  try {
    const host = new URL(url).hostname;
    if (/davidcyril/i.test(host)) referer = `${API_BASE}/`;
    else if (!/googlevideo|youtube|ytimg/i.test(host)) referer = new URL(url).origin + "/";
    // v2.9.79: direct googlevideo requests carry the
    // YouTube Origin alongside UA + Referer — a bare
    // datacenter request is what googlevideo 403s.
    if (/googlevideo|youtube|ytimg/i.test(host)) origin = "https://www.youtube.com";
  } catch (_) {}
  return {
    "User-Agent": UA,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: referer,
    ...(origin ? { Origin: origin } : {})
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

// v2.9.65: fetch-failure class ("network problem") — the
// mass SG-egress failure mode where the request never got
// an HTTP answer at all. Shared by shortReason and the
// instance retry-once below.
function isNetworkProblemError(err) {
  if (errorStatus(err)) return false;
  const msg = String(err?.message || err || "");
  return /fetch failed|network|ECONN|ENOTFOUND|socket|other side closed/i.test(msg);
}

// v2.9.67: surface the real network error code
// (ENOTFOUND/ETIMEDOUT/ECONNRESET/UND_ERR_…) behind the
// plain reason — "network problem" alone could not
// distinguish DNS stalls from resets in the SG logs.
// Internal ZK_* codes stay hidden.
function networkErrorCode(err) {
  const seen = new Set();
  let cur = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const code = cur.code;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,}$/.test(code) && !code.startsWith("ZK_")) return code;
    cur = cur.cause;
  }
  const m = String(err?.message || err || "").match(/\b(ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+|ERR_[A-Z_]+)\b/);
  return m ? m[1] : null;
}

function shortReason(err) {
  const status = errorStatus(err);
  if (status === 400) return "server rejected the request (400)";
  if (status === 403) return "server blocked the request (403)";
  if (status === 404) return "link not found (404)";
  if (status === 410) return "link has expired (410)";
  if (status === 429) return "rate limited by the server (429)";
  if (status && status >= 500) return `server error (${status})`;
  const msg = String(err?.message || err || "unknown error");
  const netCode = networkErrorCode(err);
  const withCode = (reason) => (netCode ? `${reason} (${netCode})` : reason);
  if (/too large/i.test(msg)) return "file is too large for Messenger";
  if (/speed collapsed/i.test(msg)) return "download speed collapsed";
  if (/stalled|stall\b/i.test(msg)) return "download stalled";
  if (/timed?\s*out|timeout|abort/i.test(msg)) return withCode("network timeout");
  if (/fetch failed|network|ECONN|ENOTFOUND|socket|other side closed/i.test(msg)) return withCode("network problem");
  if (/no suitable format|no format|requested format is not available/i.test(msg)) return "No suitable format found";
  if (/yt-dlp not available|downloader not available/i.test(msg)) return "downloader not available on this host";
  if (/tunnel empty/i.test(msg)) return "tunnel-empty";
  if (/did not return a download link/i.test(msg)) return "no download link returned";
  if (/sign in to confirm|not a bot|LOGIN_REQUIRED|SignInConfirmNotBot/i.test(msg)) return "YouTube blocked it as a bot";
  if (/youtube\.login/i.test(msg)) return "YouTube requires login";
  if (/auth\.jwt|auth\.turnstile|api key|api-key/i.test(msg)) return "server requires an API key";
  if (/invalid media|not audio\/video/i.test(msg)) return "server did not return a valid file";
  if (/empty/i.test(msg)) return "Downloaded file was empty";
  if (/cannot get video info|cannot search/i.test(msg)) return "Could not get info from YouTube";
  if (/playability|unplayable|video unavailable/i.test(msg)) return "YouTube will not play this video right now";
  return msg.length > 80 ? msg.slice(0, 77) + "..." : msg;
}

// v2.9.68: network-class failure detection for the
// one-time whole-download retry. A failure counts as
// network-class when it never got a usable HTTP answer
// (DNS/connect/socket/timeout/stall) or the server side
// was transiently unavailable (5xx/429). Format, bot-block,
// API-key, empty and too-large failures are NOT network
// class — retrying those would only repeat the answer.
const NETWORK_CLASS_RE = /network timeout|network problem|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_[A-Z_]+|timed?\s*out|timeout|socket|fetch failed|other side closed|download stalled|download speed collapsed|server error \(5\d\d\)|rate limited/i;

function isNetworkClassError(err) {
  if (!err) return false;
  if (networkErrorCode(err)) return true;
  if (isNetworkProblemError(err)) return true;
  const status = errorStatus(err);
  if (status) return status === 429 || status >= 500;
  return NETWORK_CLASS_RE.test(String(err?.message || err || ""));
}

// v2.9.82: download network-timeout class for the
// FastVideo timeout-retry — the attempt never got its
// bytes (ZK_TIMEOUT / chunk "Download timeout" /
// ETIMEDOUT), as opposed to an HTTP refusal. 403s keep
// their own re-order + all-403 round-2 path and are
// never timeout-class.
function isDownloadTimeoutError(err) {
  if (!err) return false;
  if (errorStatus(err)) return false;
  if (err.code === "ZK_TIMEOUT" || err.code === "ZK_STALL") return true;
  const code = networkErrorCode(err);
  if (code && /TIMEOUT|ETIMEDOUT/.test(code)) return true;
  return /timed?\s*out|timeout/i.test(String(err?.message || err || ""));
}

function isAllNetworkClassFailure(err) {
  if (!err) return false;
  if (Array.isArray(err.failures) && err.failures.length) {
    return err.failures.every((f) => NETWORK_CLASS_RE.test(String(f?.reason || "")));
  }
  return isNetworkClassError(err);
}

// v2.9.69: round-1 all-network-timeout detection for the
// fast retry (flush DNS cache + refresh instances, then
// round 2). Ohio 2026-12-19 23:19: every resolver failed
// "network timeout" at once while the sources were alive
// — a host-side DNS/connect stall that a cache flush and
// a short pause can clear.
const ALL_TIMEOUT_RETRY_DELAY_MS = 2000;
// v2.9.70: whole-download pause after an
// all-network-timeout failure. Ohio's egress blackholes
// for tens of seconds then answers; the pause rides
// INSIDE the raised retry budget (sing 45s / video 60s).
const ALL_TIMEOUT_DOWNLOAD_PAUSE_MS = 5000;

function allNetworkTimeoutFailures(failures) {
  return Array.isArray(failures) && failures.length > 0 &&
    failures.every((f) => NETWORK_CLASS_RE.test(String(f?.reason || "")));
}

// v2.9.69: resolver FAIL lines name the DNS path that
// served the host (doh|system|cache) plus the network
// error code, so a mass-timeout round is diagnosable
// from one log line.
function dnsModeForHost(host) {
  try { return zkWeb.getDnsMode?.(host) || "system"; } catch (_) { return "system"; }
}

function dnsModeForUrl(url) {
  try { return dnsModeForHost(new URL(String(url || "")).hostname); } catch (_) { return "system"; }
}

function hostOfUrl(url) {
  try { return new URL(String(url || "")).hostname; } catch (_) { return ""; }
}

function failSuffix(err, host) {
  const code = networkErrorCode(err);
  // v2.9.70: a failure that already spent its one
  // fresh-socket retry says so — retry=1 separates "the
  // retry also died" from "never retried" in one line.
  const retry = err?.freshSocketRetry ? " retry=1" : "";
  return `dnsMode=${dnsModeForHost(host)}${code ? ` code=${code}` : ""}${retry}`;
}

function resolverDnsHost(resolverId, deps = {}) {
  if (resolverId === "piped" || resolverId === "invidious" || resolverId === "cobalt") {
    const pool = instancePool(resolverId, deps);
    return hostOfUrl(pool[0] || "");
  }
  if (resolverId === "api") return hostOfUrl(API_BASE);
  return "www.youtube.com";
}

function sleepMs(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Every media failure reaches the user through one of these English
// boxes: which sources were tried and, in plain words, why each one
// failed. Raw upstream strings ("An error occurred: HTTP 429") must
// never be replied directly.
function sourceErrorBox(title, err, headline) {
  if (Array.isArray(err?.failures) && err.failures.length) {
    return simpleBox(title, [
      headline,
      ...err.failures.map((f) => `• ${f.label}: ${f.reason}`),
      "Try again in a bit, or try another song/video."
    ], "❌");
  }
  return simpleBox(title, [`${headline.replace(/:$/, "")}: ${shortReason(err)}`], "❌");
}

// v2.9.49: ZK Zihad asked for a simple error — one line,
// no source list. The per-source reasons still land in the
// server log for debugging.
function downloadErrorBox(type, err) {
  const title = type === "audio" ? "Sing" : "Video";
  const detail = Array.isArray(err?.failures) && err.failures.length
    ? err.failures.map((f) => `${f.label}: ${f.reason}`).join("; ")
    : shortReason(err);
  try { console.log(`[ZK Media] download failed type=${type} reasons=${detail}`); } catch (_) {}
  return simpleBox(title, [
    type === "audio"
      ? "Song download failed. Try again in a bit."
      : "Video download failed. Try again in a bit."
  ], "❌");
}

function searchErrorBox(type, err) {
  const title = type === "audio" ? "Sing" : "Video";
  return sourceErrorBox(title, err, "Search failed. Tried all sources:");
}

function infoErrorBox(err) {
  return sourceErrorBox("Video info", err, "Could not get video info. Tried all sources:");
}

// v2.9.78 (ZK Zihad: "Kono failed hoile lekha gula na
// ache failed hoile react cross dibe"): a final media
// failure (search / download / send) is a ❌ reaction
// on the user's command message ONLY — no error text.
// The per-source reasons still land in the server log.
// Usage/help errors keep their text boxes.
async function failReact({ message, event, api } = {}, err, type = "audio", deps = {}) {
  const detail = Array.isArray(err?.failures) && err.failures.length
    ? err.failures.map((f) => `${f.label}: ${f.reason}`).join("; ")
    : shortReason(err);
  try {
    console.log(`[ZK Media] download failed type=${type} reasons=${detail}`);
    console.log(`[ZK Media] fail react=❌ reason=${shortReason(err)}`);
  } catch (_) {}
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

// v2.9.78 single-outcome gate. Ohio 2026-12-20
// 15:31: the parallel download won and the audio was
// sent+verified, yet the legacy route still emitted
// "[ZK Media] download failed" — the user got the song
// AND a failure box. One outcome object now spans the
// fast path, the legacy route, the background
// verify/resend, the blackhole retry and the sing
// ladder: the first send ack (or a verified-visible
// resend) marks it sent, and every later failure is
// suppressed instead of emitted. A pending background
// resend is awaited (bounded) before any failure is
// declared, so a song that is about to land never
// races its own error.
function createMediaOutcome() {
  return {
    sent: false,
    result: null,
    pending: null,
    markSent(result) {
      if (this.sent) return this.result;
      this.sent = true;
      this.result = result || { via: "sent" };
      try { console.log(`[ZK Media] outcome sent via=${this.result.via || "?"}`); } catch (_) {}
      return this.result;
    },
    trackPending(promise) {
      this.pending = Promise.resolve(promise).catch(() => null);
      return this.pending;
    }
  };
}

async function outcomeSettled(outcome, deps = {}) {
  if (!outcome) return false;
  if (outcome.sent) return true;
  if (outcome.pending) {
    await withHardCap(outcome.pending, deps.outcomeWaitMs ?? 20000, "Media outcome").catch(() => null);
  }
  return outcome.sent;
}

// v2.9.78 song cache: a downloaded sing audio is kept
// by videoId in the tmp dir (LRU, max 40 files /
// 200MB). A repeat sing of the same video sends from
// cache — downloadMs=0, no resolver round, no Ohio
// blackhole exposure. Instance-life only (tmp dies
// with the instance), which is exactly the repeat
// pattern live tests produce.
const SING_CACHE_MAX_FILES = 40;
const SING_CACHE_MAX_BYTES = 200 * 1024 * 1024;
const singCache = new Map();

function singCacheDirOf(deps = {}) {
  return deps.singCacheDir || path.join(TMP_DIR, "zk-sing-cache");
}

function singCacheFileOf(videoId, deps = {}) {
  const safeId = String(videoId || "").replace(/[^\w-]/g, "");
  if (!safeId) return null;
  return path.join(singCacheDirOf(deps), `${safeId}.mp3`);
}

async function singCacheGet(videoId, deps = {}) {
  if (deps.disableSingCache) return null;
  const entry = singCache.get(videoId);
  if (!entry) return null;
  const stat = await fs.stat(entry.path).catch(() => null);
  if (!stat || stat.size === 0) {
    singCache.delete(videoId);
    return null;
  }
  // LRU touch: re-insert as most-recently-used.
  singCache.delete(videoId);
  entry.bytes = stat.size;
  singCache.set(videoId, entry);
  return entry;
}

async function singCachePut(videoId, srcPath, meta = {}, deps = {}) {
  if (deps.disableSingCache || !videoId || !srcPath) return null;
  const dest = singCacheFileOf(videoId, deps);
  if (!dest) return null;
  try {
    await fs.ensureDir(singCacheDirOf(deps));
    if (path.resolve(srcPath) !== path.resolve(dest)) {
      await fs.copy(srcPath, dest, { overwrite: true });
    }
    const stat = await fs.stat(dest).catch(() => null);
    if (!stat || stat.size === 0) return null;
    singCache.delete(videoId);
    singCache.set(videoId, {
      path: dest,
      bytes: stat.size,
      title: meta.title || null,
      channel: meta.channel || null,
      durationSeconds: Math.floor(Number(meta.durationSeconds) || 0) || null,
      at: Date.now()
    });
    const maxFiles = deps.singCacheMaxFiles ?? SING_CACHE_MAX_FILES;
    const maxBytes = deps.singCacheMaxBytes ?? SING_CACHE_MAX_BYTES;
    let totalBytes = [...singCache.values()].reduce((sum, e) => sum + (e.bytes || 0), 0);
    while (singCache.size > maxFiles || totalBytes > maxBytes) {
      const oldestId = singCache.keys().next().value;
      if (oldestId === undefined || oldestId === videoId) break;
      const oldest = singCache.get(oldestId);
      singCache.delete(oldestId);
      totalBytes -= oldest?.bytes || 0;
      if (oldest?.path) await fs.remove(oldest.path).catch(() => {});
    }
    slog(`cache store videoId=${videoId} files=${singCache.size} bytes=${totalBytes}`);
    return singCache.get(videoId) || null;
  } catch (_) {
    return null;
  }
}

function clearSingCache() {
  singCache.clear();
}

// v2.9.79 video cache: a downloaded video is kept by
// videoId+height in the tmp dir (LRU, max 20 files /
// 300MB). A repeat request for the same video sends
// from cache — no resolver round, no Ohio 403
// exposure. Instance-life only, like the song cache.
const VIDEO_CACHE_MAX_FILES = 20;
const VIDEO_CACHE_MAX_BYTES = 300 * 1024 * 1024;
const videoCache = new Map();

function videoCacheDirOf(deps = {}) {
  return deps.videoCacheDir || path.join(TMP_DIR, "zk-video-cache");
}

function videoCacheKeyOf(videoId, height) {
  return `${videoId}:${Number(height) || 0}`;
}

function videoCacheFileOf(videoId, height, deps = {}) {
  const safeId = String(videoId || "").replace(/[^\w-]/g, "");
  if (!safeId) return null;
  return path.join(videoCacheDirOf(deps), `${safeId}_${Number(height) || 0}.mp4`);
}

async function videoCacheGet(videoId, deps = {}) {
  if (deps.disableVideoCache) return null;
  const matches = [];
  for (const [key, entry] of videoCache) {
    if (entry.videoId !== videoId) continue;
    const stat = await fs.stat(entry.path).catch(() => null);
    if (!stat || stat.size === 0) {
      videoCache.delete(key);
      continue;
    }
    entry.bytes = stat.size;
    matches.push([key, entry]);
  }
  if (!matches.length) return null;
  // Prefer a <=480p copy (fast Messenger send), then an
  // unknown-height copy, then anything else; smallest
  // height first inside each band.
  const band = (e) => (e.height > 0 && e.height <= 480 ? 0 : e.height === 0 ? 1 : 2);
  matches.sort((a, b) => band(a[1]) - band(b[1]) || (a[1].height || 9999) - (b[1].height || 9999));
  const [key, entry] = matches[0];
  // LRU touch: re-insert as most-recently-used.
  videoCache.delete(key);
  videoCache.set(key, entry);
  return entry;
}

async function videoCachePut(videoId, height, srcPath, meta = {}, deps = {}) {
  if (deps.disableVideoCache || !videoId || !srcPath) return null;
  const dest = videoCacheFileOf(videoId, height, deps);
  if (!dest) return null;
  try {
    await fs.ensureDir(videoCacheDirOf(deps));
    if (path.resolve(srcPath) !== path.resolve(dest)) {
      await fs.copy(srcPath, dest, { overwrite: true });
    }
    const stat = await fs.stat(dest).catch(() => null);
    if (!stat || stat.size === 0) return null;
    const key = videoCacheKeyOf(videoId, height);
    videoCache.delete(key);
    videoCache.set(key, {
      videoId,
      height: Number(height) || 0,
      path: dest,
      bytes: stat.size,
      title: meta.title || null,
      format: meta.format || null,
      at: Date.now()
    });
    const maxFiles = deps.videoCacheMaxFiles ?? VIDEO_CACHE_MAX_FILES;
    const maxBytes = deps.videoCacheMaxBytes ?? VIDEO_CACHE_MAX_BYTES;
    let totalBytes = [...videoCache.values()].reduce((sum, e) => sum + (e.bytes || 0), 0);
    while (videoCache.size > maxFiles || totalBytes > maxBytes) {
      const oldestKey = videoCache.keys().next().value;
      if (oldestKey === undefined || oldestKey === key) break;
      const oldest = videoCache.get(oldestKey);
      videoCache.delete(oldestKey);
      totalBytes -= oldest?.bytes || 0;
      if (oldest?.path) await fs.remove(oldest.path).catch(() => {});
    }
    try {
      console.log(`[ZK FastVideo] cache store videoId=${videoId} height=${Number(height) || 0} files=${videoCache.size} bytes=${totalBytes}`);
    } catch (_) {}
    return videoCache.get(key) || null;
  } catch (_) {
    return null;
  }
}

function clearVideoCache() {
  videoCache.clear();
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
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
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

// ---------- instance health / speed ordering ----------
// v2.9.4: remember how fast each third-party instance answered and
// park instances that just failed for 5 minutes, so the race (and
// the sequential fallback) always starts from the instance most
// likely to deliver first. In-memory only — a restart re-learns.
const INSTANCE_FAIL_COOLDOWN_MS = 5 * 60 * 1000;
// v2.9.68: an ENOTFOUND means the host did not resolve at
// all from SG — park it longer so retries spend their
// budget on hosts that answered recently. v2.9.70:
// 30 minutes — Ohio round 2 burned budget on refreshed
// instances that ENOTFOUND'd while proven defaults sat
// behind them. v2.9.71: ECONNREFUSED parks the same
// 30 minutes — Ohio live 2026-12-20, chocolatemoo
// refused every Ohio connect (dnsMode=cache) while the
// VM reached it fine; a host refusing this datacenter
// IP will not start answering inside one command.
const INSTANCE_DNS_FAIL_COOLDOWN_MS = 30 * 60 * 1000;
// v2.9.71: a Cobalt 403 means the instance is refusing
// this host (JWT/bot wall) — park it 10 minutes so the
// race spends its slots on the instance that answers.
const COBALT_403_COOLDOWN_MS = 10 * 60 * 1000;
const instanceHealth = new Map();

function healthKey(source, base) {
  return `${source}:${base}`;
}

// v2.9.48: live Singapore evidence — pipedapi.cmf.sh is the piped instance
// that actually streams; the 500-ing instances (private.coffee,
// ducks.party) stay listed but behind them. Priority rank beats
// the EWMA score within the healthy pool. v2.9.70: chocolatemoo
// leads Invidious and cobaltapi.cjs.nz leads Cobalt (2026-12-20
// VM evidence).
const INSTANCE_PRIORITY = {
  piped: ["https://pipedapi.cmf.sh"],
  invidious: ["https://yt.chocolatemoo53.com"],
  cobalt: ["https://cobaltapi.cjs.nz"]
};

// v2.9.70: the proven static seed per source. A
// refreshed-list (discovered) instance with no recorded
// success ranks below every proven default until it
// earns one — Ohio round 2 let unproven refreshed hosts
// eat the budget ahead of cmf/chocolatemoo.
function staticSeedFor(source) {
  return { piped: PIPED_INSTANCES, invidious: INVIDIOUS_INSTANCES, cobalt: COBALT_INSTANCES }[source] || [];
}

function orderInstances(source, instances, deps = {}) {
  const health = deps.instanceHealth || instanceHealth;
  const now = (deps.now || Date.now)();
  const priority = INSTANCE_PRIORITY[source] || [];
  const statics = staticSeedFor(source);
  const scored = (instances || []).map((base, i) => {
    const h = health.get(healthKey(source, base));
    const rank = priority.indexOf(base);
    const proven = statics.includes(base) || Boolean(h && h.lastOkAt);
    return {
      base,
      i,
      rank: rank === -1 ? priority.length : rank,
      coolingDown: Boolean(h && h.failUntil > now),
      lastErrorCode: h?.lastErrorCode || null,
      // v2.9.49: recent-success EWMA (0..1) ranks the pool —
      // an instance that keeps failing sinks below a slower
      // one that actually delivers. Unknown proven defaults
      // sit in the middle (0.5); unproven discovered
      // instances start below them (0.4) until a success
      // records a real EWMA (v2.9.70).
      okScore: h && Number.isFinite(h.okEwma) ? h.okEwma : (proven ? 0.5 : 0.4),
      score: h && Number.isFinite(h.ewmaMs) ? h.ewmaMs : 5000
    };
  });
  const healthy = scored.filter((s) => !s.coolingDown);
  const pool = healthy.length ? healthy : scored;
  // v2.9.70: name each cooldown skip once per round (the
  // caller threads one Set through the round's deps) so a
  // round that ignored a host says why in the log.
  if (healthy.length && deps.cooldownSkipSeen instanceof Set) {
    for (const s of scored) {
      if (!s.coolingDown) continue;
      const key = healthKey(source, s.base);
      if (deps.cooldownSkipSeen.has(key)) continue;
      deps.cooldownSkipSeen.add(key);
      try {
        (deps.log || console.log)(`[ZK Media] instance cooldown skip source=${source} instance=${s.base} reason=${s.lastErrorCode || "cooldown"}`);
      } catch (_) { /* logging must never break ordering */ }
    }
  }
  return pool.sort((a, b) => a.rank - b.rank || b.okScore - a.okScore || a.score - b.score || a.i - b.i).map((s) => s.base);
}

function recordInstanceResult(source, base, ok, ms, deps = {}, err = null) {
  const health = deps.instanceHealth || instanceHealth;
  const now = (deps.now || Date.now)();
  const key = healthKey(source, base);
  const prev = health.get(key) || {};
  if (ok) {
    const ewmaMs = Number.isFinite(prev.ewmaMs)
      ? Math.round(prev.ewmaMs * 0.6 + ms * 0.4)
      : Math.round(ms);
    const okEwma = Number.isFinite(prev.okEwma) ? prev.okEwma * 0.7 + 0.3 : 1;
    health.set(key, { ewmaMs, okEwma, failUntil: 0, lastOkAt: now });
  } else {
    const okEwma = Number.isFinite(prev.okEwma) ? prev.okEwma * 0.7 : 0;
    const errorCode = networkErrorCode(err || deps.err);
    // v2.9.71: ENOTFOUND and ECONNREFUSED both park 30
    // minutes (host unreachable/refusing from this
    // egress); a Cobalt HTTP 403 parks 10 minutes.
    const cooldownMs = errorCode === "ENOTFOUND" || errorCode === "ECONNREFUSED"
      ? INSTANCE_DNS_FAIL_COOLDOWN_MS
      : (source === "cobalt" && errorStatus(err || deps.err) === 403
        ? COBALT_403_COOLDOWN_MS
        : INSTANCE_FAIL_COOLDOWN_MS);
    health.set(key, {
      ...prev,
      okEwma,
      failUntil: now + cooldownMs,
      lastFailAt: now,
      lastErrorCode: errorCode
    });
  }
}

// ---------- http helpers (fetch first, axios fallback) ----------
// Node 18+ e global fetch ache — proxy/hosting environment e axios er cheye
// beshi reliable. Node 16 hole axios fallback kaj korbe.

// v2.9.70: fresh-socket retry for search/resolve JSON
// GETs. Ohio's egress blackholes intermittently for tens
// of seconds (10:27 all-timeout, 10:27:38 cmf OK 807ms):
// a connect-class failure (connect timeout, ETIMEDOUT,
// ECONNRESET, socket) earns ONE retry after 1500ms on a
// brand-new connection — never the pooled socket that
// just stalled. HTTP answers, caller aborts and parse
// failures never retry. The final error carries
// freshSocketRetry=1 so FAIL logs can print retry=1.
const FRESH_SOCKET_RETRY_DELAY_MS = 1500;
const CONNECT_RETRY_CODES = new Set([
  "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT"
]);

function isConnectRetryableError(err) {
  if (!err || errorStatus(err)) return false;
  const code = networkErrorCode(err);
  if (code && CONNECT_RETRY_CODES.has(code)) return true;
  const msg = String(err?.message || err || "");
  return /timed?\s*out|timeout|fetch failed|socket|other side closed|ECONN/i.test(msg);
}

async function withFreshSocketRetry(attempt, opts = {}) {
  try {
    return await attempt(false);
  } catch (err) {
    const aborted = opts.signal?.aborted || /abort/i.test(String(err?.name || ""));
    if (opts.disableFreshSocketRetry || aborted || !isConnectRetryableError(err)) throw err;
    // v2.9.71: a shared resolver deadline (opts.deadlineAt)
    // bounds the retry too — the pause shrinks to the
    // remaining budget and no retry starts with <250ms
    // left, so a retry can never push a resolver past
    // its per-resolver cap.
    const delayMs = opts.freshSocketRetryDelayMs ?? FRESH_SOCKET_RETRY_DELAY_MS;
    if (opts.deadlineAt) {
      const remainingMs = opts.deadlineAt - Date.now();
      if (remainingMs < 250) throw err;
      await sleepMs(Math.min(delayMs, Math.max(0, remainingMs - 250)), opts.signal);
      if (opts.deadlineAt - Date.now() < 250) throw err;
    } else {
      await sleepMs(delayMs, opts.signal);
    }
    if (opts.signal?.aborted) throw err;
    try {
      return await attempt(true);
    } catch (retryErr) {
      retryErr.freshSocketRetry = 1;
      throw retryErr;
    }
  }
}

function freshAgents() {
  const http = require("http");
  const https = require("https");
  return {
    httpsAgent: new https.Agent({ keepAlive: false, family: 4, lookup: zkWeb.dohLookup }),
    httpAgent: new http.Agent({ keepAlive: false, family: 4, lookup: zkWeb.dohLookup })
  };
}

// v2.9.73: combine a caller's abort signal (the search
// round deadline) with the per-attempt timeout — a
// scrape fetch that ignores the round signal keeps its
// socket (and its FAIL ms) alive past the round cap.
function combinedTimeoutSignal(timeoutMs, callerSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try { controller.abort(timeoutError("Request")); } catch (_) {}
  }, Math.max(1, timeoutMs));
  const onAbort = () => {
    try { controller.abort(callerSignal?.reason); } catch (_) {}
  };
  if (callerSignal) {
    if (callerSignal.aborted) onAbort();
    else callerSignal.addEventListener("abort", onAbort, { once: true });
  }
  controller.signal.addEventListener("abort", () => {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener("abort", onAbort);
  }, { once: true });
  return controller.signal;
}

async function httpGetText(url, timeoutMs = 3000, opts = {}) {
  return withFreshSocketRetry(async (fresh) => {
    if (opts.deadlineAt) timeoutMs = Math.max(1, Math.min(timeoutMs, opts.deadlineAt - Date.now()));
    if (typeof fetch === "function") {
      const res = await mediaFetch(url, {
        headers: { "User-Agent": UA },
        signal: combinedTimeoutSignal(timeoutMs, opts.signal),
        ...(fresh ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
      }, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    }
    const res = await axios.get(url, {
      headers: { "User-Agent": UA }, timeout: timeoutMs, signal: opts.signal,
      ...(fresh ? freshAgents() : { httpsAgent: zkWeb.ipv4HttpsAgent, httpAgent: zkWeb.ipv4HttpAgent })
    });
    return String(res.data);
  }, opts);
}

async function httpGetJson(url, timeoutMs = 3000, opts = {}) {
  return withFreshSocketRetry(async (fresh) => {
    if (opts.deadlineAt) timeoutMs = Math.max(1, Math.min(timeoutMs, opts.deadlineAt - Date.now()));
    if (typeof fetch === "function") {
      const res = await mediaFetch(url, {
        headers: { "User-Agent": UA },
        signal: combinedTimeoutSignal(timeoutMs, opts.signal),
        ...(fresh ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
      }, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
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
    const res = await axios.get(url, {
      headers: { "User-Agent": UA }, timeout: timeoutMs, signal: opts.signal,
      ...(fresh ? freshAgents() : { httpsAgent: zkWeb.ipv4HttpsAgent, httpAgent: zkWeb.ipv4HttpAgent })
    });
    return res.data;
  }, opts);
}

// JSON fetch with a hard timeout and status-preserving errors, for the
// Piped/Invidious/Cobalt sources. A dead instance must fail fast so the
// chain can move to the next instance instead of hanging the reply.
// v2.9.70: GETs get the one fresh-socket retry (connect-class
// failures only); POSTs (Cobalt resolve) never retry here.
async function fetchJson(url, opts = {}) {
  const { method = "GET" } = opts;
  // v2.9.71: one shared deadline per resolver — when
  // opts.deadlineAt is set, every attempt (POST, tunnel
  // verify, fresh-socket retry) draws from the SAME
  // remaining budget instead of re-arming a fresh
  // timeoutMs (Ohio cobalt POST+verify+retry stacked
  // to 20s against a 3s per-resolver cap).
  const attempt = (fresh) => {
    if (opts.deadlineAt) {
      const remainingMs = opts.deadlineAt - Date.now();
      if (remainingMs <= 0) return Promise.reject(timeoutError("Request"));
      return fetchJsonOnce(url, { ...opts, freshSocket: fresh, timeoutMs: Math.min(opts.timeoutMs ?? 3000, remainingMs) });
    }
    return fetchJsonOnce(url, { ...opts, freshSocket: fresh });
  };
  if (String(method).toUpperCase() !== "GET") return attempt(false);
  return withFreshSocketRetry(attempt, opts);
}

async function fetchJsonOnce(url, { method = "GET", body, headers = {}, timeoutMs = 3000, signal, fetchImpl, freshSocket = false } = {}) {
  if (typeof fetch !== "function" && !fetchImpl) {
    const res = await axios({
      url,
      method,
      data: body,
      timeout: timeoutMs,
      signal,
      headers: { "User-Agent": UA, Accept: "application/json", ...headers },
      ...(freshSocket ? freshAgents() : { httpsAgent: zkWeb.ipv4HttpsAgent, httpAgent: zkWeb.ipv4HttpAgent }),
      validateStatus: () => true
    });
    if (res.status < 200 || res.status >= 300) {
      const err = httpError(res.status, res.data?.error?.code || res.data?.error || res.data?.message || "Request failed");
      throw err;
    }
    return res.data;
  }
  // Combine the caller's abort signal (race loser cancellation) with
  // our own timeout so either one stops the request.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Request timeout")), timeoutMs);
  const onAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const res = await mediaFetch(url, {
      method,
      headers: { "User-Agent": UA, Accept: "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      ...(freshSocket ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
    }, fetchImpl ? { fetchImpl } : {});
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
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

// ---------- search ----------
// Search order (v2.9.70): Piped cmf -> Innertube VISIONOS ->
// Invidious chocolatemoo -> Piped search-only hosts -> youtube.com
// scrape. The scrape is last because YouTube rate-limits
// datacenter IPs (HTTP 429), which is exactly what broke _ytb
// search/download before.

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

// v2.9.9: search races instances in parallel instead of walking
// them one by one. First instance with usable results wins; every
// instance's outcome still feeds the health table. SEARCH_TIMEOUT_MS
// caps each attempt so a hung instance cannot stall the list.
const SEARCH_TIMEOUT_MS = 3000;
// v2.9.67: per-source HARD cap — a rejecting race settles
// each search source even when its inner abort clocks
// are starved/ignored (live: a 27.9s search line).
// v2.9.70: caps are round-aware (3000 round 1, 4000
// round 2) and round 2 runs only when round 1 failed
// all-network-timeout — Ohio's egress blackholes for
// tens of seconds, then answers (10:27 all-timeout,
// 10:27:38 cmf OK 807ms), so the retry waits 3s on a
// flushed DNS cache before re-asking.
// v2.9.72 (Ohio live: searchMs=24758): total search
// cap 12000ms = round1 5000 + 2000 pause + round2
// 5000, fresh-socket/instance retries inside the cap
// via one shared searchDeadlineAt per round.
const SEARCH_SOURCE_CAP_MS = 5000;
const SEARCH_ROUND2_SOURCE_CAP_MS = 5000;
const SEARCH_ROUND2_DELAY_MS = 2000;
// v2.9.73: blackhole ride-out round 3. Ohio 12:37: both
// rounds died all-network-timeout inside a longer egress
// blackhole — after an 8s pause on a flushed DNS cache
// one more capped round runs before the error reply.
// Worst-case total = 5000+2000+5000+8000+5000.
const SEARCH_ROUND3_SOURCE_CAP_MS = 5000;
const SEARCH_ROUND3_DELAY_MS = 8000;
// v2.9.75 (Ohio live 13:45: searchMs=39482 round=3
// against the 25000 arithmetic): the total is now a
// WALL cap, not arithmetic — delays and round caps
// shrink to the remaining total budget and every round
// hard-settles at cap+500 even if a source walk never
// settles. 26000 = 25000 of rounds/pauses + settle
// grace.
const SEARCH_TOTAL_CAP_MS = 26000;
const SEARCH_SETTLE_GRACE_MS = 500;

// Race one source's instances: tryOne(base) resolves with results
// or throws. Resolves with the first success; rejects with the
// last error when every instance failed.
function raceInstances(source, instances, tryOne, deps = {}) {
  return new Promise((resolve, reject) => {
    if (!instances.length) return reject(new Error(`${source} search failed`));
    // v2.9.48: losers are aborted the moment one instance wins —
    // a hung instance must not hold sockets/CPU after the race
    // is decided, and a win-aborted loser is not a failure, so
    // it never parks the instance in the health table.
    const controller = new AbortController();
    const link = linkAbort(controller, deps.signal);
    let failures = 0;
    let lastErr;
    let done = false;
    instances.forEach((base, instanceIndex) => {
      const startedAt = Date.now();
      // v2.9.65: mass "network problem" fetch failures from
      // SG hit most instances at once; the top-2 ranked
      // instances (the ones that usually answer) get ONE
      // retry after 400ms on a fetch-failure error — a
      // transient egress hiccup should not park cmf/darkness
      // for 5 minutes. Only the final outcome feeds health.
      const attempt = async () => {
        try {
          return await tryOne(base, controller.signal);
        } catch (err) {
          const retryable = instanceIndex < 2 && !deps.disableInstanceRetry &&
            !done && !controller.signal.aborted && isNetworkProblemError(err) &&
            (!deps.deadlineAt || deps.deadlineAt - Date.now() > 250);
          if (!retryable) throw err;
          await new Promise((resolve) => {
            const retryDelayMs = deps.deadlineAt
              ? Math.min(deps.instanceRetryDelayMs ?? 400, Math.max(0, deps.deadlineAt - Date.now() - 250))
              : (deps.instanceRetryDelayMs ?? 400);
            const timer = setTimeout(resolve, retryDelayMs);
            if (typeof timer.unref === "function") timer.unref();
          });
          if (done || controller.signal.aborted) throw err;
          return tryOne(base, controller.signal);
        }
      };
      Promise.resolve()
        .then(attempt)
        .then((results) => {
          if (done) return;
          recordInstanceResult(source, base, true, Date.now() - startedAt, deps);
          // v2.9.61: per-instance outcome hook (search logs
          // which instance won and how fast).
          try { deps.raceLog?.({ source, base, ok: true, ms: Date.now() - startedAt }); } catch (_) {}
          done = true;
          controller.abort(new Error("Race won by another instance"));
          link.unlink();
          resolve(results);
        })
        .catch((err) => {
          if (done) return; // win-aborted loser: not a failure
          recordInstanceResult(source, base, false, Date.now() - startedAt, deps, err);
          try { deps.raceLog?.({ source, base, ok: false, ms: Date.now() - startedAt, err }); } catch (_) {}
          lastErr = err;
          failures++;
          if (failures === instances.length) {
            done = true;
            link.unlink();
            reject(lastErr || new Error(`${source} search failed`));
          }
        });
    });
  });
}

// v2.9.61: search outcome logging — which instance answered
// (or failed, and why) so a slow sing/video search is
// diagnosable from the server log alone.
function searchRaceLog({ source, base, ok, ms, err }) {
  try {
    console.log(ok
      ? `[ZK Media] search source=${source} instance=${base} ok ms=${ms}`
      : `[ZK Media] search source=${source} instance=${base} FAIL ms=${ms} reason=${shortReason(err)} ${failSuffix(err, hostOfUrl(base))}`);
  } catch (_) { /* logging must never break a search */ }
}

async function searchViaPipedHosts(hosts, keyword, limit, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("piped", hosts, deps);
  return raceInstances("piped", instances, async (base, signal) => {
    const data = await getJson(`${base}/search?q=${encodeURIComponent(keyword)}&filter=videos`, {
      timeoutMs: deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS,
      deadlineAt: deps.searchDeadlineAt || deps.deadlineAt,
      signal: signal || deps.signal
    });
    const results = parsePipedSearchItems(data, limit);
    if (!results.length) throw new Error("No suitable format found");
    return results;
  }, { ...deps, raceLog: deps.raceLog || searchRaceLog });
}

// v2.9.70: cmf is the only Piped host that also streams,
// so its search leads (same host serves the resolve —
// fewest distinct hosts per command on a flaky egress).
async function searchViaPiped(keyword, limit, deps = {}) {
  return searchViaPipedHosts(pipedStreamPool(deps), keyword, limit, deps);
}

// v2.9.70: ducks.party / private.coffee answer search
// but cannot stream — a late search fallback only.
async function searchViaPipedSearchOnly(keyword, limit, deps = {}) {
  const hosts = pipedSearchOnlyPool(deps);
  if (!hosts.length) throw new Error("No suitable format found");
  return searchViaPipedHosts(hosts, keyword, limit, deps);
}

// v2.9.70: Innertube VISIONOS search — direct youtubei,
// ~1.1s from the VM and independent of every third-party
// instance. Parses both the youtubei.js Search shape
// ({results:[Video]}) and raw youtubei JSON
// (videoRenderer nodes) into the shared result shape.
function parseInnertubeSearchItems(data, limit = 6) {
  const results = [];
  const seen = new Set();
  const push = (id, title, time, channel, thumbnail) => {
    if (!id || seen.has(id) || results.length >= limit) return;
    seen.add(id);
    results.push({
      id,
      title: title || "Unknown title",
      time: time || "0:00",
      channel: channel || "Unknown channel",
      thumbnail: thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    });
  };
  const fromVideo = (v) => {
    if (!v || typeof v !== "object") return;
    const id = v.id || v.videoId;
    const title = typeof v.title === "string" ? v.title : (v.title?.text || v.title?.runs?.[0]?.text);
    const seconds = Number(v.duration?.seconds || v.lengthSeconds || 0);
    const time = v.duration?.text || v.lengthText?.simpleText || (seconds ? formatDuration(seconds) : null);
    const channel = typeof v.author === "string" ? v.author : (v.author?.name || v.ownerText?.runs?.[0]?.text || v.channel);
    const thumbs = v.thumbnails || v.thumbnail?.thumbnails || [];
    const thumb = Array.isArray(thumbs) && thumbs.length ? thumbs[thumbs.length - 1]?.url : null;
    push(id, title, time, channel, thumb);
  };
  // v2.9.71: the parser never throws — youtubei.js
  // parsed objects can carry throwing getters/casts
  // (Ohio live: "Cannot cast SearchMobileHeader to one
  // of SearchHeader"), so every item read is guarded
  // and a bad node is skipped, never fatal.
  const safeFromVideo = (v) => {
    try { fromVideo(v); } catch (_) { /* skip unreadable node */ }
  };
  let list = null;
  try {
    list = Array.isArray(data) ? data : (Array.isArray(data?.results) ? data.results : null);
  } catch (_) {
    list = null;
  }
  if (list) {
    for (const item of list) {
      try {
        if (item?.videoRenderer) safeFromVideo(item.videoRenderer);
        else safeFromVideo(item);
      } catch (_) { /* skip unreadable item */ }
      if (results.length >= limit) break;
    }
    if (results.length) return results;
    // An empty parsed list can mean the cast dropped
    // the real nodes — fall through to the raw walk.
  }
  // Raw youtubei JSON: walk for videoRenderer nodes (the
  // scrape parser's shape). v2.9.75: node budget — the
  // walk is synchronous, and an unbounded walk over a
  // huge payload blocks the event loop past every
  // deadline timer on the small host.
  let walkBudget = 20000;
  const walk = (node) => {
    if (!node || results.length >= limit || walkBudget-- <= 0) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== "object") return;
    try {
      if (node.videoRenderer?.videoId) {
        safeFromVideo(node.videoRenderer);
        return;
      }
    } catch (_) { /* unreadable node: keep walking */ }
    let values = [];
    try { values = Object.values(node); } catch (_) { return; }
    values.forEach(walk);
  };
  try { walk(data); } catch (_) { /* parser must never throw */ }
  return results;
}

// v2.9.71: raw youtubei search fallback. youtubei.js's
// parsed Search can throw a cast error on node shapes
// it does not know (SearchMobileHeader); the raw
// /search response still carries plain videoRenderer
// JSON, which the tolerant parser above walks.
async function rawInnertubeSearch(client, keyword, deps = {}) {
  const searchDeadlineAt = deps.searchDeadlineAt || deps.deadlineAt;
  const timeoutMs = searchDeadlineAt
    ? Math.max(1, Math.min(deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS, searchDeadlineAt - Date.now()))
    : (deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS);
  if (client?.actions?.execute) {
    const response = await withTimeout(
      client.actions.execute("/search", {
        query: keyword,
        client: deps.innertubeSearchClientType || "VISIONOS"
      }),
      timeoutMs,
      "Innertube raw search",
      deps.signal
    );
    return response?.data ?? response;
  }
  const getJson = deps.fetchJson || fetchJson;
  const apiKey = client?.session?.api_key || client?.session?.key || deps.innertubeApiKey || "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
  return getJson(`https://www.youtube.com/youtubei/v1/search?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    body: {
      context: {
        client: {
          clientName: deps.innertubeSearchClientType || "VISIONOS",
          clientVersion: "0.1",
          hl: "en",
          gl: "US"
        }
      },
      query: keyword
    },
    timeoutMs,
    deadlineAt: searchDeadlineAt || deps.resolverDeadlineAt,
    signal: deps.signal
  });
}

async function searchViaInnertube(keyword, limit, deps = {}) {
  const searchDeadlineAt = deps.searchDeadlineAt || deps.deadlineAt;
  const timeoutMs = searchDeadlineAt
    ? Math.max(1, Math.min(deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS, searchDeadlineAt - Date.now()))
    : (deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS);
  // v2.9.73: client creation rides the same deadline —
  // an unbounded getInnertubeClient await could outlive
  // the round cap before the timed search even starts.
  const client = await withTimeout(
    getInnertubeClient(deps.innertubeSearchClientType || "VISIONOS", deps),
    searchDeadlineAt ? Math.max(1, searchDeadlineAt - Date.now()) : timeoutMs,
    "Innertube client",
    deps.signal
  );
  let searchErr = null;
  try {
    const search = await withTimeout(
      client.search(keyword, { type: "video" }),
      timeoutMs,
      "Innertube search",
      deps.signal
    );
    const results = parseInnertubeSearchItems(search, limit);
    if (results.length) return results;
    searchErr = new Error("No suitable format found");
  } catch (err) {
    searchErr = err;
  }
  // v2.9.71: cast/parse failures (SearchMobileHeader)
  // fall back to the raw response walk instead of
  // failing the source.
  try {
    if (searchDeadlineAt && searchDeadlineAt - Date.now() < 250) throw searchErr || timeoutError("Innertube search");
    const raw = await rawInnertubeSearch(client, keyword, deps);
    const results = parseInnertubeSearchItems(raw, limit);
    if (results.length) return results;
  } catch (_) { /* keep the original search error */ }
  throw searchErr || new Error("No suitable format found");
}

async function searchViaInvidious(keyword, limit, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("invidious", instancePool("invidious", deps), deps);
  return raceInstances("invidious", instances, async (base, signal) => {
    const data = await getJson(
      `${base}/api/v1/search?q=${encodeURIComponent(keyword)}&type=video&fields=type,title,videoId,lengthSeconds,author,videoThumbnails`,
      { timeoutMs: deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS, deadlineAt: deps.searchDeadlineAt || deps.deadlineAt, signal: signal || deps.signal }
    );
    const results = parseInvidiousSearchItems(data, limit, base);
    if (!results.length) throw new Error("No suitable format found");
    return results;
  }, { ...deps, raceLog: deps.raceLog || searchRaceLog });
}

async function searchYouTubeScrape(keyword, limit = 6, deps = {}) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}`;
  const html = await httpGetText(url, deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS, {
    deadlineAt: deps.searchDeadlineAt || deps.deadlineAt,
    fetchImpl: deps.fetchImpl,
    signal: deps.signal
  });
  const marker = "ytInitialData = ";
  const start = html.indexOf(marker);
  if (start === -1) throw new Error("YouTube search failed");
  const jsonText = html.slice(start + marker.length).split(";</script>")[0];
  const data = JSON.parse(jsonText);

  const results = [];
  const seen = new Set();

  let walkBudget = 20000; // v2.9.75: sync-walk bound (see innertube parser)
  function walk(node) {
    if (!node || results.length >= limit || walkBudget-- <= 0) return;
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

// v2.9.9: 10-minute in-memory search cache. Repeat searches
// (same song asked twice in a group, reply-choose retries) answer
// instantly instead of re-racing the sources. Keyed by normalized
// query + limit. Only successful non-empty results are cached,
// and the cache is bypassed when test deps inject fake sources
// (unless deps.useSearchCache is set) so unit tests stay isolated.
// v2.9.47: the TTL is per-call overridable (deps.searchCacheTtlMs)
// — _sing keeps results for 30 minutes like _music (v2.9.46).
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const SING_SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;
const SING_SEARCH_TIMEOUT_MS = 1500;
const SEARCH_CACHE_MAX = 200;
const searchCache = new Map();

function searchCacheKey(keyword, limit) {
  return `${String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ")}|${limit}`;
}

function clearSearchCache() {
  searchCache.clear();
}

// v2.9.15 memory guard: watchdog drops this cache past
// 420MB RSS (see bot/watchdog.js maybeTrimMemory).
zkHeavy.registerCacheTrimmer("zkMedia-search", () => searchCache.clear());

function searchCacheEnabled(deps) {
  if (deps.useSearchCache === true) return true;
  if (deps.useSearchCache === false) return false;
  return !(deps.pipedSearch || deps.invidiousSearch || deps.scrapeSearch || deps.innertubeSearch || deps.pipedSearchOnlySearch || deps.innertubeClient || deps.fetchJson || deps.pipedInstances || deps.invidiousInstances);
}

// v2.9.70 search source order (2026-12-20 VM evidence +
// Ohio 10:27 logs): Piped cmf (only host that also
// streams) → Innertube VISIONOS (direct youtubei, no
// third party) → Invidious chocolatemoo → Piped
// search-only hosts (ducks/private.coffee) → YouTube
// scrape (heaviest, last). Sources race in parallel and
// the first non-empty result wins; the order governs
// launch, failure reporting and host choice. User-facing
// failure labels stay the three classic lines: both
// Piped sources report as "Piped server", Innertube and
// the scrape as "YouTube direct".
function searchSources(keyword, limit, deps = {}) {
  // Test seams own the network: a seam-driven search
  // must never escape to a real Innertube/search-only
  // call the test did not provide.
  const seamActive = Boolean(
    deps.pipedSearch || deps.invidiousSearch || deps.scrapeSearch ||
    deps.fetchJson || deps.pipedInstances || deps.invidiousInstances
  );
  const sources = [
    { id: "piped", group: "piped", label: "Piped server", run: (rdeps) => (deps.pipedSearch || searchViaPiped)(keyword, limit, rdeps) },
    { id: "innertube", group: "youtube", label: "YouTube direct", run: (rdeps) => (deps.innertubeSearch || searchViaInnertube)(keyword, limit, rdeps) },
    { id: "invidious", group: "invidious", label: "Invidious server", run: (rdeps) => (deps.invidiousSearch || searchViaInvidious)(keyword, limit, rdeps) },
    { id: "piped-search", group: "piped", label: "Piped server", run: (rdeps) => (deps.pipedSearchOnlySearch || searchViaPipedSearchOnly)(keyword, limit, rdeps) },
    { id: "scrape", group: "youtube", label: "YouTube direct", run: (rdeps) => (deps.scrapeSearch || searchYouTubeScrape)(keyword, limit, rdeps) }
  ];
  return sources.filter((source) => {
    if (source.id === "innertube") {
      return Boolean(deps.innertubeSearch || deps.innertubeClient || !seamActive);
    }
    if (source.id === "piped-search") {
      return Boolean(deps.pipedSearchOnlySearch || (!seamActive && pipedSearchOnlyPool(deps).length));
    }
    return true;
  });
}

// v2.9.9: search sources race in parallel — first
// non-empty result wins, so the list appears in the time
// of the fastest source instead of the slowest chain.
// Failures are collected in canonical order for the
// English box. v2.9.70: two rounds — round 2 runs only
// when round 1 failed all-network-timeout (the Ohio
// egress-blackhole signature), after a 3s pause on a
// flushed DNS cache, with a wider per-source cap.
async function searchYouTube(keyword, limit = 6, deps = {}) {
  const now = deps.now || Date.now;
  const searchStartedAt = Date.now();
  const cacheOn = searchCacheEnabled(deps);
  const key = searchCacheKey(keyword, limit);
  if (cacheOn) {
    const hit = searchCache.get(key);
    if (hit && hit.expiresAt > now()) {
      try { console.log(`[ZK Media] search winner=cache searchMs=0 results=${hit.results.length}`); } catch (_) {}
      return hit.results;
    }
    if (hit) searchCache.delete(key);
  }

  const sources = searchSources(keyword, limit, deps);
  const groupOrder = ["piped", "invidious", "youtube"];
  const groupLabel = { piped: "Piped server", invidious: "Invidious server", youtube: "YouTube direct" };

  // v2.9.75: one total wall deadline for the whole
  // search (all rounds + pauses). Test seams that shrink
  // the round caps keep their arithmetic: the total is
  // the smaller of the 26s cap and caps+delays+grace
  // when caps are overridden, unless explicitly set.
  const roundCapOf = (round) => round === 3
    ? (deps.searchRound3CapMs ?? deps.searchCapMs ?? SEARCH_ROUND3_SOURCE_CAP_MS)
    : round === 2
      ? (deps.searchRound2CapMs ?? deps.searchCapMs ?? SEARCH_ROUND2_SOURCE_CAP_MS)
      : (deps.searchCapMs ?? SEARCH_SOURCE_CAP_MS);
  const searchTotalCapMs = deps.searchTotalCapMs ?? Math.min(
    SEARCH_TOTAL_CAP_MS,
    roundCapOf(1) + (deps.searchRound2DelayMs ?? SEARCH_ROUND2_DELAY_MS) +
    roundCapOf(2) + (deps.searchRound3DelayMs ?? SEARCH_ROUND3_DELAY_MS) +
    roundCapOf(3) + SEARCH_SETTLE_GRACE_MS
  );
  const searchDeadlineAt = searchStartedAt + searchTotalCapMs;
  const searchRemainingMs = () => searchDeadlineAt - Date.now();

  const runRound = (round) => new Promise((resolve, reject) => {
    // Round cap shrinks to the total budget left — a
    // late round never re-arms a fresh 5s past 26s.
    const capMs = Math.max(1, Math.min(roundCapOf(round), searchRemainingMs()));
    const roundDeadlineAt = Date.now() + capMs;
    // v2.9.73: ONE deadline per round, enforced by abort
    // — not just by inner clocks. Ohio 12:37: round-2
    // sources logged ms=24012 against a 5000 cap because
    // per-instance walks and DNS lookups kept running
    // after the outer hard cap settled the source. The
    // round controller aborts at the deadline and every
    // nested walk (instance race, fresh-socket retry,
    // scrape fetch) rides this signal, so attempts die
    // at the cap and their FAIL ms stays ≤ cap+slack.
    const roundController = new AbortController();
    const roundAbortTimer = setTimeout(() => {
      try { roundController.abort(timeoutError("Search round")); } catch (_) {}
    }, capMs);
    const onParentAbort = () => {
      try { roundController.abort(deps.signal?.reason); } catch (_) {}
    };
    if (deps.signal) {
      if (deps.signal.aborted) onParentAbort();
      else deps.signal.addEventListener("abort", onParentAbort, { once: true });
    }
    let settleRound = () => {
      clearTimeout(roundAbortTimer);
      if (deps.signal) deps.signal.removeEventListener("abort", onParentAbort);
    };
    const roundResolve = (value) => { settleRound(); resolve(value); };
    const roundReject = (err) => { settleRound(); reject(err); };
    const roundDeps = {
      ...deps,
      searchRound: round,
      searchDeadlineAt: roundDeadlineAt,
      deadlineAt: roundDeadlineAt,
      signal: roundController.signal,
      // Inner per-attempt clocks ride the round cap so a
      // 2s answer is never cut by a stale 1.5s inner clock
      // while the outer cap allows 3s (v2.9.70).
      searchTimeoutMs: capMs,
      cooldownSkipSeen: deps.cooldownSkipSeen || new Set()
    };
    const groupFailures = new Map(); // group -> { label, reason } (first in source order)
    let settled = 0;
    let done = false;
    // v2.9.75: round hard settle — the round rejects at
    // cap+500 wall clock no matter what source walks are
    // still pending (non-abortable DNS/instance walks
    // leaked searchMs to 39482 live). Late source settles
    // hit the `done` guard and are ignored. The failure
    // shape stays all-network-timeout so the ride-out
    // rounds still trigger.
    const roundSettleTimer = setTimeout(() => {
      if (done) return;
      done = true;
      try { roundController.abort(timeoutError("Search round")); } catch (_) {}
      for (const group of groupOrder) {
        if (!groupFailures.has(group)) {
          groupFailures.set(group, { label: groupLabel[group], reason: "network timeout" });
        }
      }
      try { console.log(`[ZK Media] search round=${round} hard-settle capMs=${capMs} searchMs=${Date.now() - searchStartedAt}`); } catch (_) {}
      roundReject(aggregateSourceError(groupOrder.filter((g) => groupFailures.has(g)).map((g) => groupFailures.get(g)), "All search sources failed"));
    }, capMs + SEARCH_SETTLE_GRACE_MS);
    const clearSettle = settleRound;
    settleRound = () => { clearTimeout(roundSettleTimer); clearSettle(); };
    const noteFailure = (source, err) => {
      if (!groupFailures.has(source.group)) {
        groupFailures.set(source.group, { label: groupLabel[source.group], reason: shortReason(err) });
      }
    };
    sources.forEach((source) => {
      const sourceStartedAt = Date.now();
      withHardCap(
        Promise.resolve().then(() => source.run(roundDeps)),
        capMs,
        "Search source"
      )
        .then((found) => {
          if (done) return;
          if (found?.length) {
            done = true;
            try { console.log(`[ZK Media] search winner=${source.id} searchMs=${Date.now() - searchStartedAt} results=${found.length} round=${round}`); } catch (_) {}
            roundResolve(found);
            return;
          }
          const err = new Error("No suitable format found");
          try { console.log(`[ZK Media] search source=${source.id} FAIL round=${round} ms=${Date.now() - sourceStartedAt} reason=${shortReason(err)}`); } catch (_) {}
          noteFailure(source, err);
          settled++;
          if (settled === sources.length) {
            done = true;
            roundReject(aggregateSourceError(groupOrder.filter((g) => groupFailures.has(g)).map((g) => groupFailures.get(g)), "All search sources failed"));
          }
        })
        .catch((err) => {
          if (done) return;
          try { console.log(`[ZK Media] search source=${source.id} FAIL round=${round} ms=${Date.now() - sourceStartedAt} reason=${shortReason(err)} ${failSuffix(err, resolverDnsHost(source.id === "piped-search" ? "piped" : source.id, roundDeps))}`); } catch (_) {}
          noteFailure(source, err);
          settled++;
          if (settled === sources.length) {
            done = true;
            roundReject(aggregateSourceError(groupOrder.filter((g) => groupFailures.has(g)).map((g) => groupFailures.get(g)), "All search sources failed"));
          }
        });
    });
  });

  let results;
  try {
    results = await runRound(1);
  } catch (round1Err) {
    const failures = round1Err.failures || [];
    if (deps.disableSearchRound2 || deps.signal?.aborted || !allNetworkTimeoutFailures(failures)) {
      throw round1Err;
    }
    // v2.9.75: the pause draws from the total wall cap.
    const retryDelayMs = Math.max(0, Math.min(
      deps.searchRound2DelayMs ?? SEARCH_ROUND2_DELAY_MS,
      searchRemainingMs() - 250
    ));
    try { console.log(`[ZK Media] search round=1 all-network-timeout — flushing DNS cache, round 2 after ${retryDelayMs}ms`); } catch (_) {}
    try { (deps.clearDnsCache || zkWeb.clearDohCache)(); } catch (_) {}
    await sleepMs(retryDelayMs, deps.signal);
    if (deps.signal?.aborted) throw round1Err;
    try {
      results = await runRound(2);
    } catch (round2Err) {
      // v2.9.73 blackhole ride-out: Ohio's egress can
      // blackhole longer than rounds 1+2 combined
      // (12:37 both rounds all-timeout). One more round
      // after an 8s pause on a flushed DNS cache before
      // the error reply.
      const failures2 = round2Err.failures || [];
      if (deps.disableSearchRound3 || deps.signal?.aborted || !allNetworkTimeoutFailures(failures2)) {
        throw round2Err;
      }
      const rideOutDelayMs = Math.max(0, Math.min(
        deps.searchRound3DelayMs ?? SEARCH_ROUND3_DELAY_MS,
        searchRemainingMs() - 250
      ));
      try { console.log(`[ZK Media] search round=2 all-network-timeout — flushing DNS cache, round 3 after ${rideOutDelayMs}ms`); } catch (_) {}
      try { (deps.clearDnsCache || zkWeb.clearDohCache)(); } catch (_) {}
      await sleepMs(rideOutDelayMs, deps.signal);
      if (deps.signal?.aborted) throw round2Err;
      results = await runRound(3);
    }
  }

  if (cacheOn && results.length) {
    if (searchCache.size >= SEARCH_CACHE_MAX) {
      const oldest = searchCache.keys().next().value;
      searchCache.delete(oldest);
    }
    searchCache.set(key, { results, expiresAt: now() + (deps.searchCacheTtlMs ?? SEARCH_CACHE_TTL_MS) });
  }
  return results;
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
async function downloadCandidate(url, dest, maxSize, deps = {}, opts = {}) {
  const downloadFile = deps.downloadFile || downloadToFile;
  const validate = deps.validateFile || validateMediaFile;
  try {
    await downloadFile(url, dest, maxSize, opts);
    await validate(dest);
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw err;
  }
}


// ---------- ffmpeg muxing (video-only + audio pairs) ----------
// v2.9.9: Piped/Invidious/YouTube no longer serve muxed
// (audio+video) formats for most videos — live probe 2026-12-18:
// pipedapi.cmf.sh returned 16 videoStreams, ALL videoOnly, so the
// old muxed-only picker found "no suitable format" and every
// video failed. The fix: download the best ≤720p video-only
// stream and the best audio stream in parallel and mux them
// with ffmpeg (-c copy for mp4+mp4a pairs, AAC re-encode as the
// fallback). ffmpeg ships in the Docker image (Dockerfile).
async function muxAudioVideo(videoPath, audioPath, dest, deps = {}) {
  if (deps.muxImpl) return deps.muxImpl(videoPath, audioPath, dest);
  // v2.9.15 memory guard: ffmpeg muxes share the bot-wide
  // heavy-job queue with collage renders (never concurrent).
  return zkHeavy.runHeavy("ffmpeg-mux", () => muxAudioVideoInner(videoPath, audioPath, dest, deps));
}

async function muxAudioVideoInner(videoPath, audioPath, dest, deps = {}) {
  const { execFile } = require("child_process");
  const run = (args) =>
    new Promise((resolve, reject) => {
      execFile("ffmpeg", args, { timeout: deps.muxTimeoutMs ?? 20000 }, (err, stdout, stderr) => {
        if (err) reject(new Error(`ffmpeg mux failed: ${String(stderr || err.message).slice(-200)}`));
        else resolve();
      });
    });
  try {
    await run(["-y", "-v", "error", "-i", videoPath, "-i", audioPath, "-c", "copy", "-movflags", "+faststart", dest]);
  } catch (_) {
    await fs.remove(dest).catch(() => {});
    await run(["-y", "-v", "error", "-i", videoPath, "-i", audioPath, "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", dest]);
  }
  return dest;
}

// Download a video-only + audio pair in parallel and mux into
// dest. Parts live beside dest and are always cleaned up.
async function downloadPairAndMux(pair, dest, deps = {}, opts = {}) {
  const videoDest = `${dest}.vpart`;
  const audioDest = `${dest}.apart`;
  const validate = deps.validateFile || validateMediaFile;
  const downloadPart = async (url, partDest, maxSize) => {
    // Chunked Range first: pipedproxy/googlevideo full GETs
    // stall or 403 from datacenter IPs, Range chunks fly
    // (live-verified 2026-12-18). Plain download as fallback
    // when the server ignores Range (handled inside).
    if (deps.downloadFile) return downloadCandidate(url, partDest, maxSize, deps, opts);
    const downloadChunks = deps.downloadChunks || downloadRangeChunks;
    try {
      await downloadChunks(url, partDest, maxSize, deps, opts);
      await validate(partDest);
    } catch (err) {
      await fs.remove(partDest).catch(() => {});
      throw err;
    }
  };
  try {
    // v2.9.70: audio part retries the next-best itag
    // once on a stall/timeout (per-itag cmf stalls).
    const downloadAudioPart = async () => {
      try {
        await downloadPart(pair.audioUrl, audioDest, MAX_AUDIO_SIZE);
      } catch (audioErr) {
        if (!pair.altAudioUrl || pair.altAudioUrl === pair.audioUrl) throw audioErr;
        if (!/timeout|abort|stall/i.test(String(audioErr?.message || audioErr))) throw audioErr;
        await fs.remove(audioDest).catch(() => {});
        await downloadPart(pair.altAudioUrl, audioDest, MAX_AUDIO_SIZE);
      }
    };
    await Promise.all([
      downloadPart(pair.videoUrl, videoDest, MAX_VIDEO_SIZE),
      downloadAudioPart()
    ]);
    const mux = deps.muxAudioVideo || muxAudioVideo;
    await mux(videoDest, audioDest, dest, deps);
    await (deps.validateFile || validateMediaFile)(dest);
    return dest;
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw err;
  } finally {
    await fs.remove(videoDest).catch(() => {});
    await fs.remove(audioDest).catch(() => {});
  }
}

// ---------- chunked Range download (googlevideo) ----------
// googlevideo answers a plain full GET with 403 for many
// Innertube formats but serves Range requests (206) happily —
// yt-dlp downloads in chunks for exactly this reason. Probe the
// total with bytes=0-0, then fetch 4MB ranges sequentially with
// per-chunk retries. Falls back to downloadToFile when the
// server ignores Range (200 instead of 206).
async function downloadRangeChunks(url, dest, maxSize, deps = {}, opts = {}) {
  // 1MB chunks: googlevideo intermittently 403s larger/parallel
  // Range requests from datacenter IPs (live-verified 2026-12-18);
  // small sequential chunks with retries ride through it.
  // pipedproxy is the exception: it serves big ranges happily, so
  // 4MB chunks cut its round-trips (v2.9.21 speed).
  const chunkSize = deps.chunkSize ?? (/pipedproxy/i.test(url) ? 4 * 1024 * 1024 : 1024 * 1024);
  // v2.9.67: the first 2MB ride 256KB chunks — a stalled
  // pipe is detected in one small chunk instead of one
  // 4MB chunk, and first bytes land fast.
  const firstChunkBytes = deps.firstChunkBytes ?? FIRST_CHUNK_BYTES;
  const sizeFor = (start) => (start < FIRST_CHUNK_REGION_BYTES ? Math.min(firstChunkBytes, chunkSize) : chunkSize);
  const totalTimeoutMs = opts.totalTimeoutMs ?? 40000;
  const startedAt = Date.now();
  const headers = browserHeaders(url);
  const signalWithTimeout = (ms) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Download timeout")), ms);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort(opts.signal.reason);
      else opts.signal.addEventListener("abort", () => controller.abort(opts.signal.reason), { once: true });
    }
    return { signal: controller.signal, done: () => clearTimeout(timer) };
  };

  // Probe with a real first chunk (bytes=0-<chunkSize-1>):
  // pipedproxy answers bytes=0-0 with a plain 200 full body
  // (live-verified), which would wrongly trigger the slow
  // full-GET fallback. The probe chunk is kept and written.
  let probe;
  let firstChunk = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const probeCtl = signalWithTimeout(opts.firstByteTimeoutMs ?? 3000);
    try {
      probe = await mediaFetch(url, {
        headers: { ...headers, Range: `bytes=0-${sizeFor(0) - 1}` },
        redirect: "follow",
        signal: probeCtl.signal,
        // v2.9.67: probe retries ride a fresh connection.
        ...(attempt > 1 ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
      }, deps);
      if (probe.status === 206) firstChunk = Buffer.from(await probe.arrayBuffer());
    } finally {
      probeCtl.done();
    }
    if (probe.status !== 403 || attempt === 4) break;
    if (probe.body && typeof probe.body.cancel === "function") probe.body.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 250 * attempt));
  }
  if (probe.status === 200) {
    // Server ignored Range — plain download path handles it.
    const downloadFile = deps.downloadFile || downloadToFile;
    return downloadFile(url, dest, maxSize, opts);
  }
  if (!probe.ok && probe.status !== 206) throw httpError(probe.status);
  const range = probe.headers.get ? probe.headers.get("content-range") : probe.headers["content-range"];
  const total = Number(String(range || "").split("/")[1] || 0);
  if (!total || !firstChunk) {
    const downloadFile = deps.downloadFile || downloadToFile;
    return downloadFile(url, dest, maxSize, opts);
  }
  if (total > maxSize) throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);

  await fs.ensureDir(path.dirname(dest));
  const out = fs.createWriteStream(dest);
  let streamError = null;
  out.once("error", (err) => { streamError = err; });
  const writeBuf = (buf) =>
    new Promise((resolve, reject) => {
      if (streamError) return reject(streamError);
      if (!out.write(buf)) out.once("drain", () => (streamError ? reject(streamError) : resolve()));
      else resolve();
    });
  try {
    await writeBuf(firstChunk);
    for (let start = firstChunk.length; start < total;) {
      if (opts.signal?.aborted) throw new Error("Download aborted");
      if (Date.now() - startedAt > totalTimeoutMs) throw new Error("Download timeout");
      const end = Math.min(total - 1, start + sizeFor(start) - 1);
      let chunk = null;
      let lastErr;
      for (let attempt = 1; attempt <= 3 && !chunk; attempt++) {
        const ctl = signalWithTimeout(Math.min(5000, Math.max(1000, totalTimeoutMs - (Date.now() - startedAt))));
        try {
          const res = await mediaFetch(url, {
            headers: { ...headers, Range: `bytes=${start}-${end}` },
            redirect: "follow",
            signal: ctl.signal,
            // v2.9.67: a stalled chunk retries on a fresh
            // connection, never the pooled socket that hung.
            ...(attempt > 1 ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {})
          }, deps);
          if (res.status !== 206 && !res.ok) throw httpError(res.status);
          chunk = Buffer.from(await res.arrayBuffer());
          if (!chunk.length) throw new Error("Downloaded file is empty");
        } catch (err) {
          lastErr = err;
          if (attempt < 3) await new Promise((r) => setTimeout(r, 250 * attempt));
        } finally {
          ctl.done();
        }
      }
      if (!chunk) throw lastErr || new Error("Download failed");
      await writeBuf(chunk);
      start = end + 1;
    }
    await new Promise((resolve, reject) => {
      out.end(resolve);
      out.once("error", reject);
    });
    return dest;
  } catch (err) {
    out.destroy();
    await fs.remove(dest).catch(() => {});
    throw err;
  }
}

// Download one Innertube candidate (single muxed/audio URL or a
// video+audio pair) with chunked Range downloads, then validate.
async function downloadInnertubeCandidate(candidate, dest, deps = {}, opts = {}) {
  const downloadChunks = deps.downloadChunks || downloadRangeChunks;
  const validate = deps.validateFile || validateMediaFile;
  if (candidate.kind === "pair") {
    const videoDest = `${dest}.vpart`;
    const audioDest = `${dest}.apart`;
    try {
      // Sequential on purpose: parallel googlevideo Range
      // streams from one IP trigger intermittent 403s.
      await downloadChunks(candidate.videoUrl, videoDest, MAX_VIDEO_SIZE, deps, opts);
      await validate(videoDest);
      await downloadChunks(candidate.audioUrl, audioDest, MAX_AUDIO_SIZE, deps, opts);
      await validate(audioDest);
      const mux = deps.muxAudioVideo || muxAudioVideo;
      await mux(videoDest, audioDest, dest, deps);
      await validate(dest);
      return dest;
    } catch (err) {
      await fs.remove(dest).catch(() => {});
      throw err;
    } finally {
      await fs.remove(videoDest).catch(() => {});
      await fs.remove(audioDest).catch(() => {});
    }
  }
  const maxSize = candidate.kind === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  try {
    await downloadChunks(candidate.url, dest, maxSize, deps, opts);
    await validate(dest);
    return dest;
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw err;
  }
}

// Height from a quality label like "720p" / "720p60".
function qualityHeight(label) {
  const m = String(label || "").match(/(\d{3,4})p/);
  return m ? Number(m[1]) : 0;
}

// Best video-only + audio pair from Piped streams: mp4 video
// ≤maxHeight (avc, stream-copies cleanly) + best mp4a audio.
// v2.9.22: maxHeight is parameterised so the fast-video path can
// build distinct 480p/360p/720p candidates; the legacy callers
// keep the ≤720p default. Returns height + bitrates so callers
// can estimate the download size before probing.
function pickPipedVideoPair(data, opts = {}) {
  const maxHeight = opts.maxHeight ?? 720;
  const allVideos = (Array.isArray(data?.videoStreams) ? data.videoStreams : [])
    .filter((s) => s?.url && s.videoOnly && /video\/mp4/i.test(s.mimeType || ""))
    .map((s) => ({ ...s, height: qualityHeight(s.quality) }));
  const allAudios = (Array.isArray(data?.audioStreams) ? data.audioStreams : [])
    .filter((s) => s?.url)
    .sort((a, b) => {
      const mp4a = (s) => (/audio\/mp4|mp4a/i.test(`${s.mimeType || ""} ${s.codec || ""}`) ? 0 : 1);
      return mp4a(a) - mp4a(b) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
    });
  // Strict pass (unchanged legacy behaviour): known height ≤ cap
  // + mp4a audio. Relaxed pass (v2.9.27): an unparseable quality
  // label or an opus-only audio list must not zero out the whole
  // source — the mux re-encodes non-AAC audio, and an unknown
  // height is still a downloadable video.
  const strictVideos = allVideos.filter((s) => s.height && s.height <= maxHeight)
    .sort((a, b) => b.height - a.height);
  const strictAudios = allAudios.filter((s) => /audio\/mp4|mp4a/i.test(`${s.mimeType || ""} ${s.codec || ""}`));
  let videos = strictVideos;
  let audios = strictAudios;
  if (!videos.length || !audios.length) {
    videos = allVideos
      .filter((s) => !s.height || s.height <= maxHeight)
      .sort((a, b) => (b.height || 0) - (a.height || 0));
    audios = allAudios;
  }
  if (!videos.length || !audios.length) return null;
  return {
    videoUrl: videos[0].url,
    audioUrl: audios[0].url,
    // v2.9.70: next-best audio itag rides along — a
    // stalled audio open retries it once (cmf stalls are
    // per-itag: one itag timed out 15s while its sibling
    // answered in 1.4s).
    altAudioUrl: audios[1]?.url || null,
    altAudioItag: audios[1]?.itag || null,
    // v2.9.65: itags ride along so the fast builder can
    // offer latest_version proxy URLs for formats that
    // actually exist in this response (companion 400s on
    // absent itags).
    videoItag: videos[0].itag || null,
    audioItag: audios[0].itag || null,
    height: videos[0].height || 0,
    videoBitrate: Number(videos[0].bitrate) || 0,
    audioBitrate: Number(audios[0].bitrate) || 0,
    format: `video/mp4 ${videos[0].quality || (videos[0].height ? videos[0].height + "p" : "?")} + audio/mp4 (muxed)`
  };
}

// Best video-only + audio pair from Invidious adaptiveFormats:
// avc mp4 ≤maxHeight + best audio/mp4 (v2.9.22: parameterised
// height + bitrates for the fast-video candidates).
function pickInvidiousVideoPair(data, opts = {}) {
  const maxHeight = opts.maxHeight ?? 720;
  const adapt = Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [];
  const allVideos = adapt
    .filter((f) => f?.url && /^video\/mp4/i.test(f.type || ""))
    .map((f) => ({ ...f, height: qualityHeight(f.qualityLabel || f.resolution) }));
  const allAudios = adapt
    .filter((f) => f?.url && /^audio\//i.test(f.type || ""))
    .sort((a, b) => {
      const mp4 = (f) => (/^audio\/mp4/i.test(f.type || "") ? 0 : 1);
      return mp4(a) - mp4(b) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
    });
  // Strict pass (unchanged legacy behaviour): avc1 + known height
  // ≤ cap + audio/mp4. Relaxed pass (v2.9.27): any mp4 video
  // (avc preferred by sort) and any audio — a non-avc or
  // height-less format still beats zero candidates.
  const strictVideos = allVideos
    .filter((f) => /avc1/i.test(f.type || "") && f.height && f.height <= maxHeight)
    .sort((a, b) => b.height - a.height);
  const strictAudios = allAudios.filter((f) => /^audio\/mp4/i.test(f.type || ""));
  let videos = strictVideos;
  let audios = strictAudios;
  if (!videos.length || !audios.length) {
    videos = allVideos
      .filter((f) => !f.height || f.height <= maxHeight)
      .sort((a, b) => {
        const avc = (f) => (/avc1/i.test(f.type || "") ? 0 : 1);
        return avc(a) - avc(b) || (b.height || 0) - (a.height || 0);
      });
    audios = allAudios;
  }
  if (!videos.length || !audios.length) return null;
  return {
    videoUrl: videos[0].url,
    audioUrl: audios[0].url,
    // v2.9.70: next-best audio itag for the one-shot
    // stall retry (see pickPipedVideoPair).
    altAudioUrl: audios[1]?.url || null,
    altAudioItag: audios[1]?.itag || null,
    // v2.9.65: itags ride along so the fast builder can
    // offer latest_version proxy URLs for formats that
    // actually exist in this response (companion 400s on
    // absent itags).
    videoItag: videos[0].itag || null,
    audioItag: audios[0].itag || null,
    height: videos[0].height || 0,
    videoBitrate: Number(videos[0].bitrate) || 0,
    audioBitrate: Number(audios[0].bitrate) || 0,
    format: `video/mp4 ${videos[0].qualityLabel || (videos[0].height ? videos[0].height + "p" : "?")} + audio/mp4 (muxed)`
  };
}

// Pick Innertube candidates from deciphered format lists.
// formats: muxed; adaptive: separate audio/video. Returns
// ordered candidates: muxed singles first for video (itag
// 22/18), then the ≤720p mp4+mp4a pair; audio: best mp4a,
// then best audio overall.
function pickInnertubeCandidates({ muxed = [], adaptive = [] } = {}, type) {
  const candidates = [];
  const audioOnly = adaptive.filter((f) => f.hasAudio && !f.hasVideo && f.url);
  const mp4a = audioOnly.filter((f) => /audio\/mp4/i.test(f.mimeType || ""))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const bestAudio = mp4a[0] || [...audioOnly].sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  if (type === "audio") {
    if (mp4a[0]) candidates.push({ kind: "audio", url: mp4a[0].url, format: mp4a[0].mimeType || "audio/mp4" });
    if (bestAudio && bestAudio !== mp4a[0]) candidates.push({ kind: "audio", url: bestAudio.url, format: bestAudio.mimeType || "audio" });
    return candidates;
  }
  const mux = muxed.filter((f) => f.hasAudio && f.hasVideo && f.url)
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  mux.slice(0, 2).forEach((f) => candidates.push({ kind: "single", url: f.url, format: f.mimeType || "video/mp4" }));
  const videoOnly = adaptive
    .filter((f) => f.hasVideo && !f.hasAudio && f.url && /video\/mp4/i.test(f.mimeType || "") && (f.height || 9999) <= 720)
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  if (videoOnly[0] && bestAudio) {
    candidates.push({
      kind: "pair",
      videoUrl: videoOnly[0].url,
      audioUrl: bestAudio.url,
      format: `video/mp4 ${videoOnly[0].qualityLabel || videoOnly[0].height + "p"} + audio (muxed)`
    });
  }
  return candidates;
}

// v2.9.22 fast-video candidates from Innertube formats: every
// muxed single plus a distinct pair per height band (480/360/
// 720), each carrying height + bitrates + contentLength so the
// probe ranker can estimate size/ETA before downloading.
function pickInnertubeFastCandidates({ muxed = [], adaptive = [] } = {}) {
  const candidates = [];
  const audioOnly = adaptive.filter((f) => f.hasAudio && !f.hasVideo && f.url);
  const mp4a = audioOnly.filter((f) => /audio\/mp4/i.test(f.mimeType || ""))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const bestAudio = mp4a[0] || [...audioOnly].sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  muxed
    .filter((f) => f.hasAudio && f.hasVideo && f.url)
    .sort((a, b) => (b.height || 0) - (a.height || 0))
    .slice(0, 3)
    .forEach((f) => candidates.push({
      kind: "single",
      url: f.url,
      height: f.height || 0,
      bitrate: f.bitrate || 0,
      contentLength: f.contentLength || 0,
      format: f.mimeType || "video/mp4"
    }));
  const videoOnly = adaptive
    .filter((f) => f.hasVideo && !f.hasAudio && f.url && /video\/mp4/i.test(f.mimeType || ""))
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  if (bestAudio) {
    const seenHeights = new Set();
    for (const cap of [480, 360, 720]) {
      const v = videoOnly.find((f) => (f.height || 9999) <= cap);
      if (!v || seenHeights.has(v.height)) continue;
      seenHeights.add(v.height);
      candidates.push({
        kind: "pair",
        videoUrl: v.url,
        audioUrl: bestAudio.url,
        height: v.height || 0,
        videoBitrate: v.bitrate || 0,
        audioBitrate: bestAudio.bitrate || 0,
        videoContentLength: v.contentLength || 0,
        audioContentLength: bestAudio.contentLength || 0,
        format: `video/mp4 ${v.qualityLabel || v.height + "p"} + audio (muxed)`
      });
    }
  }
  return candidates;
}

// Race caps (v2.9.4, tightened v2.9.9): a racer gets tight clocks
// so a slow source can never hold the media hostage. Resolve
// dropped 10s -> 6s (live probes: healthy instances answer
// streams in 1-3s; 6s is generous). The total cap is type-aware:
// a 720p video legitimately needs longer than a song, so video
// racers get 60s while audio keeps 30s. The sequential fallback
// keeps the generous caps.
const RACE_RESOLVE_TIMEOUT_MS = 3000;
const RACE_FIRST_BYTE_MS = 3000;
const RACE_TOTAL_MS = { audio: 15000, video: 20000 };
const RACE_STALL_MS = 3000;
const RACE_STALL_MIN_BYTES = 256 * 1024;
const FALLBACK_FIRST_BYTE_MS = 3000;
const FALLBACK_TOTAL_MS = { audio: 25000, video: 40000 };
const FALLBACK_STALL_MS = 3000;
const FALLBACK_STALL_MIN_BYTES = 128 * 1024;

function raceOpts(type, deps = {}) {
  // Back-compat: raceOpts(deps) with a single object argument.
  if (type && typeof type === "object") {
    deps = type;
    type = "audio";
  }
  return {
    signal: deps.signal,
    firstByteTimeoutMs: deps.firstByteTimeoutMs ?? RACE_FIRST_BYTE_MS,
    totalTimeoutMs: legacyCapMs(deps.totalTimeoutMs ?? RACE_TOTAL_MS[type] ?? RACE_TOTAL_MS.audio, deps),
    stallTimeoutMs: deps.stallTimeoutMs ?? RACE_STALL_MS,
    stallMinBytes: deps.stallMinBytes ?? RACE_STALL_MIN_BYTES
  };
}

function fallbackOpts(type, deps = {}) {
  return {
    signal: deps.signal,
    firstByteTimeoutMs: deps.firstByteTimeoutMs ?? FALLBACK_FIRST_BYTE_MS,
    totalTimeoutMs: legacyCapMs(deps.totalTimeoutMs ?? FALLBACK_TOTAL_MS[type] ?? FALLBACK_TOTAL_MS.audio, deps),
    stallTimeoutMs: deps.stallTimeoutMs ?? FALLBACK_STALL_MS,
    stallMinBytes: deps.stallMinBytes ?? FALLBACK_STALL_MIN_BYTES
  };
}

// v2.9.72 legacy shared deadline: every legacy
// resolver/source draws from ONE legacyDeadlineAt
// (Ohio live: resolvers logged ms~30004 against a
// 12000 budget — inner walks re-armed fresh 15-30s
// clocks per instance/candidate). Caps shrink to
// min(perResolverMs, round remaining); rounds settle
// at budget+500 via hard caps in downloadWithSources.
function legacyRemainingMs(deps = {}) {
  const deadlineAt = deps.legacyDeadlineAt || deps.resolverDeadlineAt;
  return deadlineAt ? deadlineAt - Date.now() : Infinity;
}
function legacyCapMs(ms, deps = {}) {
  return Math.max(1, Math.min(ms, legacyRemainingMs(deps)));
}
function legacyDeadlineAtOf(deps = {}) {
  return deps.legacyDeadlineAt || deps.resolverDeadlineAt || undefined;
}

// v2.9.78: legacy-route resolvers hard-settle like the
// fast path. Ohio 2026-12-20 15:29-15:35: legacy api
// FAIL ms=21495, invidious ms=35189 ECONNREFUSED,
// ytdlp ms=29891 against 3-8s per-resolver caps — each
// instance in a walk re-armed its own 3s clock (plus a
// fresh-socket retry), so a 3-instance walk stacked to
// 9s+ before candidate downloads even started, and
// non-abortable inner awaits (heavy-queue yt-dlp,
// injected seams) settled whenever they pleased. Now
// every legacy resolve walk shares ONE deadline =
// start + LEGACY_PER_RESOLVER_MS (the round-2 8s
// value), bounded by the legacy deadline, and each
// resolve step settles inside a hard-cap race at
// remaining+250 — invidious 35189 becomes ≤8250.
const LEGACY_PER_RESOLVER_MS = 8000;
function legacyPerResolverMs(deps = {}) {
  return deps.legacyPerResolverMs ?? LEGACY_PER_RESOLVER_MS;
}
function legacyResolveDeadlineAt(deps = {}, startedAt = Date.now()) {
  const capAt = startedAt + legacyPerResolverMs(deps);
  const dl = legacyDeadlineAtOf(deps);
  return dl ? Math.min(capAt, dl) : capAt;
}
// One legacy resolve step (a getJson across an instance
// walk, an API resolve): draws from the shared walk
// deadline and hard-settles at remaining+250 even when
// the inner await ignores every abort signal.
async function legacyResolveStep(fn, resolveDeadlineAt, label) {
  const remainingMs = resolveDeadlineAt - Date.now();
  if (remainingMs <= 0) throw timeoutError(label || "Legacy resolve");
  return withHardCap(fn(), remainingMs + 250, label || "Legacy resolve");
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
  const instances = orderInstances("piped", pipedStreamPool(deps), deps);
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  // v2.9.78: one resolve deadline for the whole walk.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (const base of instances) {
    const startedAt = Date.now();
    try {
      if (legacyRemainingMs(deps) <= 0) break;
      if (resolveDeadlineAt - Date.now() <= 0) { lastErr = lastErr || timeoutError("Piped resolve"); break; }
      const data = await legacyResolveStep(
        () => getJson(`${base}/streams/${videoId}`, { signal: deps.signal, timeoutMs: Math.max(1, Math.min(deps.resolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, resolveDeadlineAt - Date.now())), deadlineAt: resolveDeadlineAt }),
        resolveDeadlineAt,
        "Piped resolve"
      );
      const candidates = pickPipedStreams(data, type);
      let timeoutRetries = 0;
      for (const candidate of candidates) {
        try {
          await downloadCandidate(candidate.url, dest, maxSize, deps, fallbackOpts(type, deps));
          recordInstanceResult("piped", base, true, Date.now() - startedAt, deps);
          return { title: data.title || null, format: candidate.format, instance: base };
        } catch (err) {
          lastErr = err;
          // v2.9.70: one audio itag can stall while the
          // next answers (cmf evidence: one itag's Range
          // timed out 15s, its sibling answered in 1.4s) —
          // retry the next-best itag ONCE before condemning
          // the instance; a second timeout still breaks.
          if (/timeout|abort/i.test(String(err?.message || err))) {
            if (timeoutRetries < 1) { timeoutRetries++; continue; }
            break;
          }
        }
      }
      // v2.9.9: no muxed format (the live failure) — mux the
      // best video-only + audio pair with ffmpeg instead.
      if (type === "video") {
        const pair = pickPipedVideoPair(data);
        if (pair) {
          try {
            await downloadPairAndMux(pair, dest, deps, fallbackOpts(type, deps));
            recordInstanceResult("piped", base, true, Date.now() - startedAt, deps);
            return { title: data.title || null, format: pair.format, instance: base };
          } catch (err) {
            lastErr = err;
          }
        }
      }
      if (!candidates.length && !lastErr) throw new Error("No suitable format found");
      recordInstanceResult("piped", base, false, Date.now() - startedAt, deps, lastErr);
    } catch (err) {
      if (!deps.signal?.aborted) recordInstanceResult("piped", base, false, Date.now() - startedAt, deps, err);
      lastErr = err;
    }
  }
  throw lastErr || new Error("Piped download failed");
}

// Piped racer (v2.9.9): walk the healthy instances in speed
// order with tight clocks — a 500/SignInConfirmNotBot from one
// instance is answered in ~1s, so the next instance starts
// almost immediately instead of waiting for the sequential
// fallback. Best candidate only per instance; the sequential
// downloadViaPiped remains the fallback with every candidate.
async function racePiped(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("piped", pipedStreamPool(deps), deps).slice(0, 3);
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  // v2.9.78: one resolve deadline for the whole walk.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (const base of instances) {
    if (deps.signal?.aborted) break;
    const startedAt = Date.now();
    try {
      if (resolveDeadlineAt - Date.now() <= 0) { lastErr = lastErr || timeoutError("Piped resolve"); break; }
      const data = await legacyResolveStep(
        () => getJson(`${base}/streams/${videoId}`, {
          timeoutMs: Math.max(1, Math.min(deps.resolveTimeoutMs ?? RACE_RESOLVE_TIMEOUT_MS, resolveDeadlineAt - Date.now())),
          deadlineAt: resolveDeadlineAt,
          signal: deps.signal
        }),
        resolveDeadlineAt,
        "Piped resolve"
      );
      const candidates = pickPipedStreams(data, type);
      if (candidates.length) {
        try {
          await downloadCandidate(candidates[0].url, dest, maxSize, deps, raceOpts(type, deps));
          recordInstanceResult("piped", base, true, Date.now() - startedAt, deps);
          return { title: data.title || null, format: candidates[0].format, instance: base };
        } catch (err) {
          lastErr = err;
          if (deps.signal?.aborted) throw err;
          // v2.9.70: a stalled first itag earns the
          // next-best itag once before the pair path —
          // cmf stalls are per-itag, not per-instance.
          if (candidates[1] && /timeout|abort|stall/i.test(String(err?.message || err))) {
            try {
              await downloadCandidate(candidates[1].url, dest, maxSize, deps, raceOpts(type, deps));
              recordInstanceResult("piped", base, true, Date.now() - startedAt, deps);
              return { title: data.title || null, format: candidates[1].format, instance: base };
            } catch (retryErr) {
              lastErr = retryErr;
              if (deps.signal?.aborted) throw retryErr;
            }
          }
          // v2.9.21: a dead muxed URL falls through to the
          // pair+mux path instead of condemning the instance.
        }
      }
      // v2.9.9: muxed gone — race the video+audio pair + ffmpeg.
      const pair = type === "video" ? pickPipedVideoPair(data) : null;
      if (!pair) throw lastErr || new Error("No suitable format found");
      await downloadPairAndMux(pair, dest, deps, raceOpts(type, deps));
      recordInstanceResult("piped", base, true, Date.now() - startedAt, deps);
      return { title: data.title || null, format: pair.format, instance: base };
    } catch (err) {
      lastErr = err;
      if (!deps.signal?.aborted) recordInstanceResult("piped", base, false, Date.now() - startedAt, deps, err);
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
  // v2.9.9: only offer /latest_version when the instance
  // actually returned formats. A zero-format response (the
  // f5.si failure mode) means latest_version serves an HTML
  // bot page — trying it wastes a download attempt per racer.
  const hasAnyFormat =
    (Array.isArray(data?.adaptiveFormats) && data.adaptiveFormats.length > 0) ||
    (Array.isArray(data?.formatStreams) && data.formatStreams.length > 0);
  if (base && videoId && hasAnyFormat) {
    const itag = type === "audio" ? 140 : 18;
    // v2.9.70: prefer the instance-proxied stream where
    // the local proxy works (chocolatemoo); proxy-broken
    // instances (darkness) keep the bare latest_version,
    // which redirects to direct googlevideo.
    const local = invidiousLocalProxyEnabled(base) ? "&local=true" : "";
    candidates.push({ url: `${base}/latest_version?id=${videoId}&itag=${itag}${local}`, format: type === "audio" ? "audio/mp4" : "video/mp4" });
  }
  return candidates;
}

async function downloadViaInvidious(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("invidious", instancePool("invidious", deps), deps);
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  // v2.9.78: one resolve deadline for the whole walk —
  // Ohio invidious ms=35189 ECONNREFUSED becomes ≤8250;
  // the ECONNREFUSED record below parks the instance
  // for 30 minutes immediately.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (const base of instances) {
    const startedAt = Date.now();
    try {
      if (resolveDeadlineAt - Date.now() <= 0) { lastErr = lastErr || timeoutError("Invidious resolve"); break; }
      const data = await legacyResolveStep(
        () => getJson(
          `${base}/api/v1/videos/${videoId}?fields=title,adaptiveFormats,formatStreams`,
          { signal: deps.signal, timeoutMs: Math.max(1, Math.min(deps.resolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, resolveDeadlineAt - Date.now())), deadlineAt: resolveDeadlineAt }
        ),
        resolveDeadlineAt,
        "Invidious resolve"
      );
      const candidates = pickInvidiousFormats(data, type, videoId, base);
      for (const candidate of candidates) {
        try {
          await downloadCandidate(candidate.url, dest, maxSize, deps, fallbackOpts(type, deps));
          recordInstanceResult("invidious", base, true, Date.now() - startedAt, deps);
          return { title: data.title || null, format: candidate.format, instance: base };
        } catch (err) {
          lastErr = err;
          // Same stall shortcut as Piped: every candidate here is a
          // googlevideo URL, so one timeout condemns the instance.
          if (/timeout|abort/i.test(String(err?.message || err))) break;
        }
      }
      // v2.9.9: muxed formatStreams are often empty — mux the
      // adaptive avc + mp4a pair with ffmpeg instead.
      if (type === "video") {
        const pair = pickInvidiousVideoPair(data);
        if (pair) {
          try {
            await downloadPairAndMux(pair, dest, deps, fallbackOpts(type, deps));
            recordInstanceResult("invidious", base, true, Date.now() - startedAt, deps);
            return { title: data.title || null, format: pair.format, instance: base };
          } catch (err) {
            lastErr = err;
          }
        }
      }
      if (!candidates.length && !lastErr) throw new Error("No suitable format found");
      recordInstanceResult("invidious", base, false, Date.now() - startedAt, deps, lastErr);
    } catch (err) {
      if (!deps.signal?.aborted) recordInstanceResult("invidious", base, false, Date.now() - startedAt, deps, err);
      lastErr = err;
    }
  }
  throw lastErr || new Error("Invidious download failed");
}

// Invidious racer (v2.9.9): same multi-instance tight-clock walk
// as racePiped. An instance answering 200 with zero formats (the
// f5.si failure mode) fails its candidate check immediately and
// the next instance starts; health parking keeps it last.
async function raceInvidious(videoId, type, dest, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("invidious", instancePool("invidious", deps), deps).slice(0, 3);
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  // v2.9.78: one resolve deadline for the whole walk.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (const base of instances) {
    if (deps.signal?.aborted) break;
    const startedAt = Date.now();
    try {
      if (resolveDeadlineAt - Date.now() <= 0) { lastErr = lastErr || timeoutError("Invidious resolve"); break; }
      const data = await legacyResolveStep(
        () => getJson(
          `${base}/api/v1/videos/${videoId}?fields=title,adaptiveFormats,formatStreams`,
          { timeoutMs: Math.max(1, Math.min(deps.resolveTimeoutMs ?? RACE_RESOLVE_TIMEOUT_MS, resolveDeadlineAt - Date.now())), deadlineAt: resolveDeadlineAt, signal: deps.signal }
        ),
        resolveDeadlineAt,
        "Invidious resolve"
      );
      const candidates = pickInvidiousFormats(data, type, videoId, base);
      if (candidates.length) {
        try {
          await downloadCandidate(candidates[0].url, dest, maxSize, deps, raceOpts(type, deps));
          recordInstanceResult("invidious", base, true, Date.now() - startedAt, deps);
          return { title: data.title || null, format: candidates[0].format, instance: base };
        } catch (err) {
          lastErr = err;
          if (deps.signal?.aborted) throw err;
          // v2.9.21: muxed itag-18 URLs 400/403 often enough
          // (live race) that the pair path must get its turn.
        }
      }
      const pair = type === "video" ? pickInvidiousVideoPair(data) : null;
      if (!pair) throw lastErr || new Error("No suitable format found");
      await downloadPairAndMux(pair, dest, deps, raceOpts(type, deps));
      recordInstanceResult("invidious", base, true, Date.now() - startedAt, deps);
      return { title: data.title || null, format: pair.format, instance: base };
    } catch (err) {
      lastErr = err;
      if (!deps.signal?.aborted) recordInstanceResult("invidious", base, false, Date.now() - startedAt, deps, err);
    }
  }
  throw lastErr || new Error("Invidious download failed");
}

// Cobalt: keyless instances only. POST / returns a short-lived tunnel
// URL; if the tunnel download fails, re-POST once for a fresh tunnel
// (same fresh-URL retry idea as tryApiSource).
function cobaltPayload(videoId, type, quality = "720") {
  return type === "audio"
    ? { url: `https://www.youtube.com/watch?v=${videoId}`, downloadMode: "audio", audioFormat: "mp3" }
    : { url: `https://www.youtube.com/watch?v=${videoId}`, downloadMode: "auto", videoQuality: quality, youtubeVideoCodec: "h264" };
}

// v2.9.9: Cobalt sometimes returns an empty tunnel for 720p
// (live "Downloaded file was empty"). Walk a quality ladder on
// empty/invalid/too-large failures before the source gives up.
// v2.9.22: speed first — 480p leads (user priority is a fast
// video over resolution), then 360p, 720p only as the last rung.
// Cobalt also needs real processing time for video, so its
// resolve clock is far longer than the 6s race resolve used for
// plain JSON sources.
const COBALT_VIDEO_QUALITIES = ["480", "360"];
const COBALT_RESOLVE_MS = { audio: 3000, video: 3000 };

function isCobaltLadderError(err) {
  return /empty|invalid media|too large/i.test(String(err?.message || err));
}

async function cobaltOnce(base, videoId, type, dest, deps, { resolveTimeoutMs, downloadOpts, quality = "720", resolveDeadlineAt }) {
  const getJson = deps.fetchJson || fetchJson;
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  // v2.9.78: the resolve POST draws from the caller's
  // shared legacy walk deadline (hard-settle +250);
  // the tunnel download keeps its own clocks.
  const walkDeadlineAt = resolveDeadlineAt || legacyResolveDeadlineAt(deps);
  const data = await legacyResolveStep(
    () => getJson(`${base}/`, {
      method: "POST",
      body: cobaltPayload(videoId, type, quality),
      headers: { "Content-Type": "application/json" },
      timeoutMs: Math.max(1, Math.min(resolveTimeoutMs, walkDeadlineAt - Date.now())),
      deadlineAt: walkDeadlineAt,
      signal: deps.signal
    }),
    walkDeadlineAt,
    "Cobalt resolve"
  );
  let url = data?.url || null;
  if (!url && Array.isArray(data?.picker)) {
    url = data.picker.find((p) => p?.url)?.url || null;
  }
  if (!url) throw new Error(data?.error?.code || "API did not return a download link");
  // v2.9.70: tunnel byte-verify is mandatory on every
  // Cobalt path (liubquanti's per-video empty tunnels
  // must fail tunnel-empty here too, not after a full
  // download attempt).
  if (cobaltVerifyEnabled(deps)) {
    await verifyCobaltTunnel(url, {
      ...deps,
      cobaltTunnelVerifyMs: legacyCapMs(deps.cobaltTunnelVerifyMs ?? COBALT_TUNNEL_VERIFY_MS, deps)
    });
  }
  await downloadCandidate(url, dest, maxSize, deps, downloadOpts);
  const title = data.filename ? String(data.filename).replace(/\.[^.]+$/, "") : null;
  return { title, format: type === "audio" ? "audio/mpeg" : "video/mp4", instance: base };
}

async function downloadViaCobalt(videoId, type, dest, deps = {}) {
  const instances = orderInstances("cobalt", instancePool("cobalt", deps), deps);
  // v2.9.78: one resolve deadline for the whole walk.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (const base of instances) {
    const startedAt = Date.now();
    let instanceOk = false;
    const qualities = type === "video" ? COBALT_VIDEO_QUALITIES : ["720"];
    for (const quality of qualities) {
      let ladder = false;
      for (let attempt = 1; attempt <= 1; attempt++) {
        try {
          const result = await cobaltOnce(base, videoId, type, dest, deps, {
            resolveTimeoutMs: deps.resolveTimeoutMs ?? COBALT_RESOLVE_MS[type],
            downloadOpts: fallbackOpts(type, deps),
            quality,
            resolveDeadlineAt
          });
          recordInstanceResult("cobalt", base, true, Date.now() - startedAt, deps);
          instanceOk = true;
          return result;
        } catch (err) {
          lastErr = err;
          if (isCobaltLadderError(err)) { ladder = true; break; }
          if (attempt < 1 && isRetryableDownloadError(err)) continue;
          break;
        }
      }
      if (!ladder) break;
    }
    if (!instanceOk && !deps.signal?.aborted) {
      recordInstanceResult("cobalt", base, false, Date.now() - startedAt, deps, lastErr);
    }
  }
  throw lastErr || new Error("Cobalt download failed");
}

// Cobalt racer: one POST + one tunnel download per instance
// (v2.9.9: walks instances in health order like the other
// racers), plus exactly one fresh-tunnel retry on the first
// instance when the tunnel itself flakes (empty body or
// non-media bytes — observed live). The retry is bounded by the
// same race clocks and never reuses the dead tunnel URL; all
// other failures go straight to the sequential fallback.
async function raceCobalt(videoId, type, dest, deps = {}) {
  const instances = orderInstances("cobalt", instancePool("cobalt", deps), deps).slice(0, 3);
  // v2.9.78: one resolve deadline for the whole walk.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (let i = 0; i < instances.length; i++) {
    const base = instances[i];
    if (deps.signal?.aborted) break;
    const startedAt = Date.now();
    // v2.9.22: quality ladder in the race too (480 -> 360 on
    // empty/invalid tunnels), with a video-sized resolve clock.
    // Audio: same quality twice = one fresh-tunnel retry on
    // an empty tunnel (the pre-ladder behavior).
    const qualities = type === "video" ? ["480", "360"] : ["720", "720"];
    for (const quality of qualities) {
      if (deps.signal?.aborted) break;
      try {
        const result = await cobaltOnce(base, videoId, type, dest, deps, {
          resolveTimeoutMs: deps.cobaltResolveTimeoutMs ?? COBALT_RESOLVE_MS[type],
          downloadOpts: raceOpts(type, deps),
          quality,
          resolveDeadlineAt
        });
        recordInstanceResult("cobalt", base, true, Date.now() - startedAt, deps);
        return result;
      } catch (err) {
        lastErr = err;
        if (isCobaltLadderError(err) && !deps.signal?.aborted) continue;
        break;
      }
    }
    if (!deps.signal?.aborted) recordInstanceResult("cobalt", base, false, Date.now() - startedAt, deps, lastErr);
  }
  throw lastErr || new Error("Cobalt download failed");
}


// ---------- Innertube (youtubei.js) source ----------
// v2.9.9: direct YouTube access through youtubei.js with the
// ANDROID_VR client (PO-token-free; live-verified 2026-12-18:
// playability OK, muxed itag 18 + 720p avc/mp4a pair). Format
// URLs are deciphered with the session player and downloaded
// in Range chunks (googlevideo 403s plain GETs). The client is
// a lazy singleton so the player fetch (~4s) is paid once.
// v2.9.21 re-probe (2026-12-18, "Saiyaara" BSJa1UytM8w):
// ANDROID_VR now 403s at first byte while VISIONOS serves 206
// (pair download OK in 20.8s); TVHTML5_SIMPLY_EMBEDDED_PLAYER
// 403, ANDROID_TESTSUITE/IOS 404, TV/WEB_EMBEDDED 400 on the
// player call. Client order is therefore VISIONOS first, and
// a failed download re-resolves with the NEXT client (fresh
// signed URLs) instead of giving up on the source.
const INNERTUBE_CLIENTS = ["VISIONOS", "ANDROID_VR", "MWEB", "ANDROID"];
// v2.9.27: cache the Innertube.create promise per client type.
// The old code cached only VISIONOS; every ANDROID_VR/MWEB/
// ANDROID resolve re-ran Innertube.create, whose player fetch +
// JS evaluation is seconds of synchronous CPU on the 0.5-CPU
// host — repeated across the fast path, the race and the
// fallback in one download, it stacked into the 19-28s
// event-loop blocks seen live.
const innertubeClientPromises = new Map();

async function getInnertubeClient(clientType = "VISIONOS", deps = {}) {
  if (deps.innertubeClient) return deps.innertubeClient;
  if (!innertubeClientPromises.has(clientType)) {
    const promise = (async () => {
      const { Innertube } = require("youtubei.js");
      return Innertube.create({ client_type: clientType, retrieve_player: true });
    })().catch((err) => {
      innertubeClientPromises.delete(clientType);
      throw err;
    });
    innertubeClientPromises.set(clientType, promise);
  }
  // v2.9.48: a hung player fetch must fail inside the caller's
  // budget instead of eating ~42s of network timeout. The
  // cached create keeps running in the background for the next
  // caller; only this caller's wait is bounded.
  return withTimeout(
    innertubeClientPromises.get(clientType),
    deps.innertubeClientTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS,
    "Innertube client",
    deps.signal
  );
}

// Bound one async step so a hung player fetch / getBasicInfo
// fails with a named timeout instead of silently eating the
// whole resolve budget (v2.9.27).
function timeoutError(label) {
  const err = new Error(`${label || "Operation"} timeout`);
  err.code = "ZK_TIMEOUT";
  return err;
}

function withTimeout(promise, ms, label, signal) {
  if ((!ms || ms <= 0) && !signal) return promise;
  let timer = null;
  let onAbort = null;
  const timeout = new Promise((_, reject) => {
    if (ms && ms > 0) timer = setTimeout(() => reject(timeoutError(label)), ms);
    if (signal) {
      if (signal.aborted) reject(timeoutError(label));
      else {
        onAbort = () => reject(timeoutError(label));
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

// Run fn(signal) with a linked AbortController: the promise settles at the
// deadline even when fn ignores its signal (innertube/ytdl calls can hang
// past their own timers), and well-behaved fetches abort their sockets.
async function withAbortTimeout(fn, ms, label, parentSignal) {
  const controller = new AbortController();
  const link = linkAbort(controller, parentSignal);
  // v2.9.71: the deadline timer stays ref'd — an unref'd
  // timer can lose to a quiet event loop and let a
  // resolver outlive its per-resolver cap (Ohio cobalt
  // logged ms=20102 against a 3000ms cap).
  const timer = ms && ms > 0 ? setTimeout(() => controller.abort(), ms) : null;
  try {
    return await withTimeout(Promise.resolve().then(() => fn(controller.signal)), ms, label, controller.signal);
  } finally {
    clearTimeout(timer);
    link.unlink();
  }
}

// v2.9.62: hard cap race — settles at ms even when the
// wrapped work ignores every abort signal (live SG: a cobalt
// candidate stream-open hung ~45s inside a 12s round). The
// timer is ref'd so it fires even when nothing else is
// pending, and rejection — not abort — is what settles it.
function withHardCap(promise, ms, label) {
  if (!ms || ms <= 0) return Promise.reject(timeoutError(label));
  let timer = null;
  const cap = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(label)), ms);
  });
  return Promise.race([Promise.resolve(promise), cap]).finally(() => clearTimeout(timer));
}

// v2.9.62: proxied stream URLs (Piped proxy, Invidious local
// proxy, Cobalt tunnels) are reachable from Singapore while
// direct googlevideo often is not — candidates carry their
// URL kind so ordering can prefer the reachable surface.
// v2.9.67: only local=true latest_version counts as proxy —
// a bare latest_version is a redirect to direct googlevideo.
function urlKindOf(url, source) {
  const u = String(url || "");
  if (source === "cobalt") return "proxy";
  if (/pipedproxy|local=true|tunnel/i.test(u)) return "proxy";
  return "direct";
}

// v2.9.67 per-source kind preference from the VM evidence:
// piped's proxy is the winner (proxy first). v2.9.70:
// Invidious kind preference is per-instance — proxy
// first where the local proxy works (chocolatemoo,
// bytes verified), direct first where it is broken
// (darkness).
function kindRankOf(candidate) {
  const kind = candidate?.urlKind || urlKindOf(candidate?.url || candidate?.videoUrl || "", candidate?.source);
  if (candidate?.source === "invidious") {
    return invidiousLocalProxyEnabled(candidate?.instance)
      ? (kind === "proxy" ? 0 : 1)
      : (kind === "direct" ? 0 : 1);
  }
  return kind === "proxy" ? 0 : 1;
}

// v2.9.65: Piped proxy URL shape, verified live against
// pipedapi.cmf.sh /streams (2026-12-19): stream URLs come
// back on the pipedproxy host with the original googlevideo
// host moved into a `host=` query param, e.g.
// https://pipedproxy.cmf.sh/videoplayback?...&host=rr1---sn-*.googlevideo.com
// Instances that return raw googlevideo URLs get the same
// rewrite here (api host pipedapi.* -> pipedproxy.*); the
// original URL is kept as the candidate's direct fallback.
function pipedProxyUrl(url, base) {
  const raw = String(url || "");
  if (!raw) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch (_) { return raw; }
  if (/pipedproxy/i.test(parsed.hostname)) return raw;
  if (!/googlevideo\.com$/i.test(parsed.hostname)) return raw;
  let baseHost = "";
  try { baseHost = new URL(String(base || "")).hostname; } catch (_) { return raw; }
  if (!/pipedapi/i.test(baseHost)) return raw;
  const proxyHost = baseHost.replace(/pipedapi/i, "pipedproxy");
  const sep = parsed.search ? "&" : "?";
  return `https://${proxyHost}${parsed.pathname}${parsed.search}${sep}host=${parsed.hostname}`;
}

// Rewrite a piped stream URL to its proxied form when the
// instance returned a direct googlevideo URL; returns
// { url, directUrl, urlKind } for candidate building.
function pipedStreamUrls(url, base) {
  const proxied = pipedProxyUrl(url, base);
  if (proxied !== url) return { url: proxied, directUrl: url, urlKind: "proxy" };
  return { url, directUrl: null, urlKind: urlKindOf(url, "piped") };
}

function linkAbort(controller, parentSignal) {
  if (!parentSignal) return { unlink() {} };
  if (parentSignal.aborted) {
    controller.abort();
    return { unlink() {} };
  }
  const onAbort = () => controller.abort();
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return { unlink: () => parentSignal.removeEventListener("abort", onAbort) };
}

function remainingBudget(startedAt, budgetMs) {
  return Math.max(0, budgetMs - (Date.now() - startedAt));
}

// Yield to the event loop between synchronous decipher calls
// so timers and network callbacks keep firing on slow hosts.
const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));

async function decipherFormat(format, player) {
  if (format.url && !format.signature_cipher && !format.cipher) return format.url;
  const url = await format.decipher(player);
  return typeof url === "string" ? url : null;
}

async function innertubeResolveWithClient(client, videoId, type, deps = {}) {
  if (deps.signal?.aborted) throw timeoutError("Innertube resolve");
  const info = await withTimeout(client.getBasicInfo(videoId), deps.innertubeInfoTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, "Innertube info", deps.signal);
  const status = info?.playability_status?.status;
  if (status && status !== "OK") {
    throw new Error(`Innertube playability ${status}: ${info.playability_status?.reason || "unplayable"}`);
  }
  const sd = info?.streaming_data;
  if (!sd) throw new Error("Innertube returned no streaming data");
  const player = client.session?.player;
  const normalize = async (f) => ({
    itag: f.itag,
    hasAudio: Boolean(f.has_audio),
    hasVideo: Boolean(f.has_video),
    height: f.height || qualityHeight(f.quality_label),
    bitrate: f.bitrate || f.average_bitrate || 0,
    contentLength: Number(f.content_length || f.contentLength || 0),
    mimeType: f.mime_type || "",
    qualityLabel: f.quality_label || "",
    url: await decipherFormat(f, player).catch(() => null)
  });
  // v2.9.22: decipher ONLY the shortlist. youtubei.js decipher
  // runs player JS synchronously in-process; deciphering every
  // adaptive format (~30) on a 0.5-CPU host blocks the event
  // loop for seconds (live watchdog: 12-20s blocks during
  // video downloads). The shortlist keeps every format the
  // pickers can actually choose: muxed singles, best mp4a +
  // best other audio, best avc video-only per height ≤720p.
  const rawMuxed = sd.formats || [];
  const rawAdaptive = sd.adaptive_formats || [];
  const audioRaw = rawAdaptive.filter((f) => f.has_audio && !f.has_video);
  const mp4aRaw = audioRaw.filter((f) => /audio\/mp4/i.test(f.mime_type || ""))
    .sort((a, b) => (b.bitrate || b.average_bitrate || 0) - (a.bitrate || a.average_bitrate || 0));
  const otherAudioRaw = audioRaw.filter((f) => !mp4aRaw.includes(f))
    .sort((a, b) => (b.bitrate || b.average_bitrate || 0) - (a.bitrate || a.average_bitrate || 0));
  const audioShortlist = [...mp4aRaw.slice(0, 2), ...otherAudioRaw.slice(0, 1)];
  const videoRaw = rawAdaptive
    .filter((f) => f.has_video && !f.has_audio && /video\/mp4/i.test(f.mime_type || ""))
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  const videoShortlist = [];
  const seenHeights = new Set();
  for (const f of videoRaw) {
    const h = f.height || qualityHeight(f.quality_label);
    if (!h || h > 720 || seenHeights.has(h)) continue;
    seenHeights.add(h);
    videoShortlist.push(f);
    if (videoShortlist.length >= 4) break;
  }
  // v2.9.27: decipher sequentially with event-loop yields.
  // decipher() runs player JS synchronously; Promise.all over
  // the shortlist still ran every decipher back-to-back in one
  // microtask chain, starving timers/network for seconds on
  // the 0.5-CPU host (live watchdog blocks of 19-28s during
  // the legacy race, which shares this resolve).
  const normalizeAll = async (formats) => {
    const out = [];
    for (const f of formats) {
      if (deps.signal?.aborted) throw timeoutError("Innertube resolve");
      out.push(await normalize(f));
      await yieldLoop();
    }
    return out;
  };
  const muxed = await normalizeAll(rawMuxed);
  const adaptive = await normalizeAll([...videoShortlist, ...audioShortlist]);
  const candidates = pickInnertubeCandidates({ muxed, adaptive }, type);
  if (!candidates.length) throw new Error("No suitable format found");
  return {
    title: info.basic_info?.title || null,
    durationSeconds: Number(info.basic_info?.duration || 0),
    muxed,
    adaptive,
    candidates
  };
}

async function innertubeResolveClient(clientType, videoId, type, deps = {}) {
  const client = await getInnertubeClient(clientType, deps);
  return innertubeResolveWithClient(client, videoId, type, deps);
}

async function defaultInnertubeResolve(videoId, type, deps = {}) {
  const clients = deps.innertubeClients || INNERTUBE_CLIENTS;
  const budgetMs = deps.innertubeResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS;
  const startedAt = Date.now();
  let lastErr;
  for (const clientType of clients) {
    const remaining = remainingBudget(startedAt, budgetMs);
    if (remaining <= 0 || deps.signal?.aborted) break;
    try {
      return await withAbortTimeout(
        (signal) => innertubeResolveClient(clientType, videoId, type, { ...deps, signal, innertubeClientTimeoutMs: remaining, innertubeInfoTimeoutMs: remaining }),
        remaining,
        "Innertube resolve",
        deps.signal
      );
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Innertube resolve failed");
}

// Try one resolved candidate list; returns true on success.
async function tryInnertubeCandidates(candidates, dest, deps, opts, maxCandidates = Infinity) {
  let lastErr;
  for (const candidate of candidates.slice(0, maxCandidates)) {
    if (deps.signal?.aborted) break;
    try {
      await downloadInnertubeCandidate(candidate, dest, deps, opts);
      return { candidate };
    } catch (err) {
      lastErr = err;
      if (/timeout|abort/i.test(String(err?.message || err))) break;
    }
  }
  throw lastErr || new Error("No suitable format found");
}

async function downloadViaInnertube(videoId, type, dest, deps = {}) {
  // Test seam: an injected resolver replaces the client walk.
  if (deps.innertubeResolve) {
    const { title, candidates } = await deps.innertubeResolve(videoId, type);
    const { candidate } = await tryInnertubeCandidates(candidates, dest, deps, fallbackOpts(type, deps));
    return { title, format: candidate.format || null, instance: null };
  }
  // v2.9.21: walk clients — a 403 from one client's signed URLs
  // re-resolves with the next client instead of failing the
  // whole source (live: ANDROID_VR 403s, VISIONOS serves 206).
  const clients = deps.innertubeClients || INNERTUBE_CLIENTS;
  const resolveBudgetMs = deps.innertubeResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS;
  const resolveStartedAt = Date.now();
  let lastErr;
  for (const clientType of clients) {
    if (deps.signal?.aborted) break;
    const remaining = remainingBudget(resolveStartedAt, resolveBudgetMs);
    if (remaining <= 0) break;
    try {
      const { title, candidates } = await withAbortTimeout(
        (signal) => innertubeResolveClient(clientType, videoId, type, { ...deps, signal, innertubeClientTimeoutMs: remaining, innertubeInfoTimeoutMs: remaining }),
        remaining,
        "Innertube resolve",
        deps.signal
      );
      const { candidate } = await tryInnertubeCandidates(candidates, dest, deps, fallbackOpts(type, deps));
      return { title, format: candidate.format || null, instance: null };
    } catch (err) {
      lastErr = err;
      if (/timeout|abort/i.test(String(err?.message || err)) && deps.signal?.aborted) break;
    }
  }
  throw lastErr || new Error("No suitable format found");
}

// Innertube racer: resolve is bounded (player fetch + info),
// downloads run under race clocks with chunked Ranges. One
// client switch is allowed inside the race (fresh URLs after
// a 403) — the race clock still bounds the whole attempt.
async function raceInnertube(videoId, type, dest, deps = {}) {
  const resolveTimeoutMs = deps.innertubeResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS;
  const resolveStartedAt = Date.now();
  const bounded = (fn) => {
    const remaining = remainingBudget(resolveStartedAt, resolveTimeoutMs);
    if (remaining <= 0) return Promise.reject(timeoutError("Innertube resolve"));
    return withAbortTimeout(fn, remaining, "Innertube resolve", deps.signal);
  };
  if (deps.innertubeResolve) {
    const { title, candidates } = await bounded(() => deps.innertubeResolve(videoId, type));
    const { candidate } = await tryInnertubeCandidates(candidates, dest, deps, raceOpts(type, deps), 2);
    return { title, format: candidate.format || null, instance: null };
  }
  const clients = (deps.innertubeClients || INNERTUBE_CLIENTS).slice(0, 2);
  let lastErr;
  for (const clientType of clients) {
    if (deps.signal?.aborted) break;
    try {
      const { title, candidates } = await bounded((signal) => innertubeResolveClient(clientType, videoId, type, { ...deps, signal }));
      const { candidate } = await tryInnertubeCandidates(candidates, dest, deps, raceOpts(type, deps), 2);
      return { title, format: candidate.format || null, instance: null };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("No suitable format found");
}

// ---------- yt-dlp source ----------
// v2.9.21: yt-dlp (standalone binary in the Docker image) is
// the strongest direct source — it tracks YouTube's player
// changes (decipher, PO-token flows, client surfaces) far
// faster than any hand-rolled client. Live probe 2026-12-18
// ("Saiyaara" BSJa1UytM8w, datacenter VM): default clients
// 21.8s end-to-end (visionos surface), avc-preferred format
// 136+140 in 33s / 28.6MB h264+aac; android_vr resolved but
// 403'd on data, tv/ios/web_embedded hit the bot check from
// that IP — hence the rotation below (default first, then
// the surfaces that still answer without cookies). The
// binary is resolved from ZK_YTDLP_BIN or PATH ("yt-dlp");
// hosts without it fail this source instantly (ENOENT) and
// the other sources carry on.
const YTDLP_CLIENT_ROTATION = [null, "visionos", "android_vr", "mweb", "tv", "ios", "web_embedded"];
const YTDLP_TIMEOUT_MS = { audio: 20000, video: 30000 };

function ytDlpFormat(type, height = 480) {
  // avc1+mp4a first: Messenger plays h264/aac everywhere,
  // while AV1-in-MP4 renders black on some clients.
  // v2.9.22: 480p is the default cap (speed over resolution —
  // a 480p song video is ~1/3 the bytes of 720p, so both the
  // download and the Messenger send finish far sooner). The
  // fast-video path passes an explicit height (360/480/720)
  // or a pinned format selector from its probe ranking.
  if (type === "audio") return "ba[acodec^=mp4a]/ba/b";
  const h = [360, 480, 720].includes(height) ? height : 480;
  return `bv*[height<=${h}][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=${h}]+ba/b[height<=${h}]/b[height<=360]`;
}

function buildYtDlpArgs({ videoId, type, outTemplate, client = null, maxSize, height = 480, formatSelector = null }) {
  const args = [
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--no-simulate",
    "--print", "ZK_TITLE:%(title)s",
    "--js-runtimes", `node:${process.execPath}`,
    // v2.9.22: 16 parallel fragments — googlevideo serves
    // parallel Range fragments far faster than the old -N 4,
    // and this downloader now runs ALONE (single winner), so
    // it may use the whole pipe.
    "-N", "16",
    "--concurrent-fragments", "16",
    // v2.9.67: IPv4 everywhere in media paths.
    "--force-ipv4",
    "--socket-timeout", "5",
    "--retries", "1",
    "--fragment-retries", "1",
    "-f", formatSelector || ytDlpFormat(type, height),
    "-o", outTemplate
  ];
  if (type === "video") args.push("--merge-output-format", "mp4");
  if (maxSize) args.push("--max-filesize", String(maxSize));
  if (client) args.push("--extractor-args", `youtube:player_client=${client}`);
  args.push(`https://www.youtube.com/watch?v=${videoId}`);
  return args;
}

function ytDlpError(stderr, code) {
  const text = String(stderr || "");
  if (/sign in to confirm/i.test(text)) return new Error("Sign in to confirm you're not a bot");
  if (/HTTP Error 403/i.test(text)) return httpError(403, "Download failed");
  if (/HTTP Error 429/i.test(text)) return httpError(429, "Download failed");
  if (/requested format is not available/i.test(text)) return new Error("No suitable format found");
  if (/video unavailable|private video/i.test(text)) return new Error("YouTube will not play this video right now");
  const line = text.split("\n").map((s) => s.trim()).filter(Boolean).pop();
  return new Error(line ? line.slice(0, 160) : `yt-dlp exited with code ${code}`);
}

function runYtDlpOnce(args, { timeoutMs, signal, deps = {} }) {
  const spawnImpl = deps.ytDlpSpawn || require("child_process").spawn;
  const bin = deps.ytDlpBin || process.env.ZK_YTDLP_BIN || "yt-dlp";
  return new Promise((resolve, reject) => {
    let child;
    try {
      // v2.9.75: own process group (POSIX) so the kill
      // clock SIGKILLs yt-dlp AND its EJS node subprocess
      // — a lingering solver saturates the small host and
      // starves every other deadline timer (Ohio resolve
      // rounds logged 22-33s against 6-12s budgets).
      child = spawnImpl(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32"
      });
    } catch (err) {
      return reject(err?.code === "ENOENT" ? new Error("yt-dlp not available") : err);
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      fn(value);
    };
    const kill = () => {
      // Settle immediately (finish() below); SIGKILL the
      // whole group so no solver subprocess outlives the
      // cap. Fake spawns in tests may lack pid — guard.
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch (_) {
        try { child.kill("SIGKILL"); } catch (_) {}
      }
    };
    const onAbort = () => {
      kill();
      finish(reject, new Error("Download aborted"));
    };
    const timer = setTimeout(() => {
      kill();
      finish(reject, new Error("Download timeout"));
    }, timeoutMs);
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout?.on("data", (d) => { stdout += d; });
    child.stderr?.on("data", (d) => { stderr += d; });
    child.on("error", (err) => {
      finish(reject, err?.code === "ENOENT" ? new Error("yt-dlp not available") : err);
    });
    child.on("close", (code) => {
      if (code === 0) finish(resolve, { stdout, stderr });
      else finish(reject, ytDlpError(stderr, code));
    });
  });
}

async function ytDlpAttempt(videoId, type, dest, deps, { client, timeoutMs, height = 480, formatSelector = null }) {
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const outTemplate = `${dest}.ytdlp.%(ext)s`;
  const args = buildYtDlpArgs({ videoId, type, outTemplate, client, maxSize, height, formatSelector });
  // v2.9.22 collapse watch: poll the .part outputs; if growth
  // stays under the collapse floor for a full window (after a
  // grace period for yt-dlp's resolve phase), kill the attempt
  // so the fast-video path can switch candidates instead of
  // trickling for minutes.
  const watch = deps.ytDlpCollapseWatch;
  let attemptSignal = deps.signal;
  let watchTimer = null;
  let collapseController = null;
  if (watch) {
    collapseController = new AbortController();
    const dir = path.dirname(dest);
    const prefix = `${path.basename(dest)}.ytdlp.`;
    const samples = [];
    const startedAt = Date.now();
    const onExternalAbort = () => collapseController.abort(deps.signal?.reason);
    if (deps.signal) {
      if (deps.signal.aborted) collapseController.abort(deps.signal.reason);
      else deps.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    attemptSignal = collapseController.signal;
    watchTimer = setInterval(async () => {
      try {
        const names = await fs.readdir(dir).catch(() => []);
        let bytes = 0;
        for (const name of names) {
          if (!name.startsWith(prefix)) continue;
          const stat = await fs.stat(path.join(dir, name)).catch(() => null);
          if (stat) bytes += stat.size;
        }
        const now = Date.now();
        samples.push({ t: now, bytes });
        while (samples.length > 2 && now - samples[0].t > (watch.windowMs ?? 5000)) samples.shift();
        // v2.9.48 stall rule: <10% of the expected size after
        // the stall mark means this attempt will not deliver in
        // time — kill it so the next candidate gets the pipe.
        const stallMs = watch.stallCheckMs ?? STALL_CHECK_MS;
        if (stallMs > 0 && watch.totalBytes > 0 && now - startedAt >= stallMs && bytes < watch.totalBytes * (watch.stallMinRatio ?? STALL_MIN_RATIO)) {
          const err = new Error("Download stalled (<10% progress)");
          err.code = "ZK_STALL";
          collapseController.abort(err);
          return;
        }
        if (now - startedAt < (watch.graceMs ?? 3000)) return;
        const first = samples[0];
        const spanMs = now - first.t;
        if (spanMs < (watch.windowMs ?? 5000) * 0.8) return;
        const mbps = (bytes - first.bytes) / 1048576 / (spanMs / 1000);
        if (bytes > 0 && mbps < (watch.minMbps ?? 0.3)) {
          const err = new Error(`Download speed collapsed (${mbps.toFixed(2)}MB/s)`);
          err.code = "ZK_COLLAPSE";
          collapseController.abort(err);
        }
      } catch (_) {}
    }, watch.intervalMs ?? 1000);
    if (typeof watchTimer.unref === "function") watchTimer.unref();
  }
  let stdout;
  try {
    ({ stdout } = await runYtDlpOnce(args, { timeoutMs, signal: attemptSignal, deps }));
  } catch (err) {
    if (attemptSignal?.aborted && (attemptSignal.reason?.code === "ZK_COLLAPSE" || attemptSignal.reason?.code === "ZK_STALL")) throw attemptSignal.reason;
    throw err;
  } finally {
    if (watchTimer) clearInterval(watchTimer);
  }
  // yt-dlp writes <dest>.ytdlp.<ext> (plus .part files while
  // downloading); pick the largest finished output.
  const dir = path.dirname(dest);
  const prefix = `${path.basename(dest)}.ytdlp.`;
  const names = await fs.readdir(dir).catch(() => []);
  const outputs = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || name.endsWith(".part")) continue;
    const full = path.join(dir, name);
    const stat = await fs.stat(full).catch(() => null);
    if (stat && stat.size > 0) outputs.push({ full, size: stat.size });
  }
  outputs.sort((a, b) => b.size - a.size);
  const cleanup = async () => {
    for (const name of names) {
      if (name.startsWith(prefix)) await fs.remove(path.join(dir, name)).catch(() => {});
    }
  };
  if (!outputs.length) {
    await cleanup();
    throw new Error("Downloaded file is empty");
  }
  const picked = outputs[0];
  if (picked.size > maxSize) {
    await cleanup();
    throw new Error(`File too large (${(picked.size / 1048576).toFixed(1)}MB)`);
  }
  try {
    await (deps.validateFile || validateMediaFile)(picked.full);
  } catch (err) {
    await cleanup();
    throw err;
  }
  await fs.move(picked.full, dest, { overwrite: true });
  await cleanup();
  const titleMatch = String(stdout || "").match(/^ZK_TITLE:(.*)$/m);
  return { title: titleMatch ? titleMatch[1].trim() : null, format: type === "audio" ? "audio/mp4" : "video/mp4", instance: null };
}

async function downloadViaYtDlp(videoId, type, dest, deps = {}) {
  // v2.9.27: yt-dlp's EJS challenge solving runs a node
  // subprocess that saturates the 0.5-CPU host; serialize it
  // through the heavy queue (as the fast path already did) so
  // it never stacks with an ffmpeg mux or collage render —
  // the stacking is what produced the 19-28s watchdog blocks
  // during the legacy race/fallback.
  // v2.9.78: the legacy yt-dlp budget draws from the
  // shared legacy deadline and hard-settles at
  // budget+250 — a heavy-queue wait or a child that
  // ignores its kill clock can no longer log
  // ms=29891 against the cap (Ohio 15:29).
  const budgetMs = legacyCapMs(deps.ytDlpBudgetMs ?? deps.ytDlpTimeoutMs ?? YTDLP_TIMEOUT_MS[type] ?? YTDLP_TIMEOUT_MS.video, deps);
  const startedAt = Date.now();
  return withHardCap(withTimeout(zkHeavy.runHeavy("yt-dlp", async () => {
    const rotation = deps.ytDlpClients || YTDLP_CLIENT_ROTATION;
    let lastErr;
    for (const client of rotation) {
      if (deps.signal?.aborted) break;
      const remaining = remainingBudget(startedAt, budgetMs);
      if (remaining <= 0) break;
      try {
        return await ytDlpAttempt(videoId, type, dest, deps, { client, timeoutMs: Math.min(15000, remaining) });
      } catch (err) {
        lastErr = err;
        // Missing binary never recovers inside the rotation.
        if (/yt-dlp not available/i.test(String(err?.message || err))) break;
      }
    }
    throw lastErr || new Error("yt-dlp download failed");
  }), budgetMs, "yt-dlp download", deps.signal), budgetMs + 250, "yt-dlp download");
}

// yt-dlp racer: default clients only, bounded by the race
// clock. The sequential fallback walks the full rotation.
async function raceYtDlp(videoId, type, dest, deps = {}) {
  // v2.9.78: legacy race clock bounded by the shared
  // legacy deadline, hard-settled at timeout+250.
  const timeoutMs = legacyCapMs(deps.ytDlpTimeoutMs ?? deps.totalTimeoutMs ?? RACE_TOTAL_MS[type] ?? RACE_TOTAL_MS.audio, deps);
  // v2.9.69: same deadline-at-spawn rule as the dump —
  // queue wait counts against the child kill clock.
  const deadlineAt = Date.now() + timeoutMs;
  return withHardCap(withTimeout(
    zkHeavy.runHeavy("yt-dlp", () => {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0 || deps.signal?.aborted) throw timeoutError("yt-dlp download");
      return ytDlpAttempt(videoId, type, dest, deps, { client: null, timeoutMs: remainingMs });
    }),
    timeoutMs,
    "yt-dlp download",
    deps.signal
  ), timeoutMs + 250, "yt-dlp download");
}

// v2.9.22: yt-dlp format dump for the fast-video probe. -J
// resolves every format (URL, height, codec, approx size)
// without downloading, so yt-dlp's googlevideo URLs can be
// Range-probed like every other candidate; the winning
// candidate then downloads through yt-dlp itself with the
// probed format ids pinned (-f 135+140), -N 16.
function buildYtDlpDumpArgs({ videoId, client = null }) {
  const args = [
    "--no-playlist",
    "--no-warnings",
    "-J",
    "--js-runtimes", `node:${process.execPath}`,
    "--force-ipv4",
    "--socket-timeout", "5"
  ];
  if (client) args.push("--extractor-args", `youtube:player_client=${client}`);
  args.push(`https://www.youtube.com/watch?v=${videoId}`);
  return args;
}

async function ytDlpDump(videoId, deps = {}) {
  // v2.9.61: even an injected dump seam runs inside the dump
  // clock — no resolve step may sit outside its deadline.
  if (deps.ytDlpDump) {
    return withTimeout(deps.ytDlpDump(videoId), deps.ytDlpDumpTimeoutMs ?? YTDLP_RESOLVE_TIMEOUT_MS, "yt-dlp dump", deps.signal);
  }
  const args = buildYtDlpDumpArgs({ videoId, client: deps.ytDlpClient ?? null });
  // v2.9.27: the dump spawns the same EJS-solving subprocess
  // as a download; heavy-queue it so resolve-time CPU work
  // cannot stack with a mux/collage and starve the other
  // resolvers' timers.
  const dumpTimeoutMs = deps.ytDlpDumpTimeoutMs ?? YTDLP_RESOLVE_TIMEOUT_MS;
  // v2.9.69: the kill clock starts at the CALL, not at
  // spawn — a dump queued behind another heavy job used
  // to spawn late with a fresh full timeout, so the child
  // outlived its resolver budget (Ohio round-2 ytdlp ran
  // 36.4s against an 8s per-resolver cap). The child now
  // gets only the time left when it actually spawns, and
  // a dump whose budget expired in the queue never spawns.
  const deadlineAt = Date.now() + dumpTimeoutMs;
  const { stdout } = await withTimeout(zkHeavy.runHeavy("yt-dlp-dump", () => {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0 || deps.signal?.aborted) throw timeoutError("yt-dlp dump");
    return runYtDlpOnce(args, { timeoutMs: remainingMs, signal: deps.signal, deps });
  }), dumpTimeoutMs, "yt-dlp dump", deps.signal);
  const start = String(stdout || "").indexOf("{");
  if (start === -1) throw new Error("yt-dlp returned no format data");
  return JSON.parse(String(stdout).slice(start));
}

// v2.9.49 round-2 yt-dlp dump: walk the player-client
// rotation (tv -> mweb -> android_vr -> ios) under one total
// cap; the first client whose dump parses wins. A missing
// binary never recovers inside the rotation.
async function ytDlpDumpWithClients(videoId, deps = {}, clients = ROUND2_YTDLP_CLIENTS, totalMs = ROUND2_YTDLP_RESOLVE_TIMEOUT_MS) {
  const startedAt = Date.now();
  let lastErr;
  for (const client of clients) {
    if (deps.signal?.aborted) break;
    const remaining = remainingBudget(startedAt, totalMs);
    if (remaining <= 0) break;
    try {
      return await ytDlpDump(videoId, {
        ...deps,
        ytDlpClient: client,
        ytDlpDumpTimeoutMs: Math.min(deps.ytDlpClientTimeoutMs ?? 4000, remaining)
      });
    } catch (err) {
      lastErr = err;
      if (/yt-dlp not available/i.test(String(err?.message || err))) break;
    }
  }
  throw lastErr || new Error("yt-dlp dump failed");
}

// Fast-video candidates from a yt-dlp dump: one pinned pair
// per height band (480/360/720, avc + mp4a preferred) plus
// muxed singles (itag 18/22). Probe URL = the video format's
// googlevideo URL; size from filesize/filesize_approx.
function buildYtDlpFastCandidates(dump) {
  const formats = (Array.isArray(dump?.formats) ? dump.formats : []).filter((f) => f?.url);
  const durationSeconds = Number(dump?.duration || 0);
  const title = dump?.title || null;
  const sizeOf = (f) => Number(f.filesize || f.filesize_approx || 0);
  const audios = formats
    .filter((f) => f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
    .sort((a, b) => {
      const mp4a = (f) => (/mp4a/i.test(f.acodec || "") ? 0 : 1);
      return mp4a(a) - mp4a(b) || (Number(b.abr) || 0) - (Number(a.abr) || 0);
    });
  const bestAudio = audios[0] || null;
  const candidates = [];
  formats
    .filter((f) => f.vcodec && f.vcodec !== "none" && f.acodec && f.acodec !== "none")
    .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))
    .slice(0, 2)
    .forEach((f) => candidates.push({
      kind: "ytdlp",
      formatSelector: String(f.format_id),
      probeUrl: f.url,
      height: Number(f.height) || 0,
      estBytes: sizeOf(f),
      format: `video/mp4 ${f.height || "?"}p (yt-dlp ${f.format_id})`
    }));
  if (bestAudio) {
    const videos = formats
      .filter((f) => f.vcodec && f.vcodec !== "none" && (!f.acodec || f.acodec === "none"))
      .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
    const seenHeights = new Set();
    for (const cap of [480, 360, 720]) {
      const v = videos
        .filter((f) => (Number(f.height) || 9999) <= cap)
        .sort((a, b) => {
          const avc = (f) => (/avc1/i.test(f.vcodec || "") ? 0 : 1);
          return avc(a) - avc(b) || (Number(b.height) || 0) - (Number(a.height) || 0);
        })[0];
      if (!v || seenHeights.has(Number(v.height))) continue;
      seenHeights.add(Number(v.height));
      candidates.push({
        kind: "ytdlp",
        formatSelector: `${v.format_id}+${bestAudio.format_id}`,
        probeUrl: v.url,
        audioProbeUrl: bestAudio.url,
        height: Number(v.height) || 0,
        estBytes: sizeOf(v) + sizeOf(bestAudio),
        format: `video/mp4 ${v.height || "?"}p + audio (yt-dlp ${v.format_id}+${bestAudio.format_id})`
      });
    }
  }
  return { title, durationSeconds, candidates };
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

// Video info through the same resilient sources as downloads.
// v2.9.9: Piped, Invidious and the scrape race in parallel
// (instances race within each source too) with 6s clocks —
// _ytb reply-choose used to wait for a sequential Piped walk
// before the download could even start. First success wins;
// failures keep canonical order for the English box.
async function getVideoInfo(videoId, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const timeoutMs = deps.infoTimeoutMs ?? SEARCH_TIMEOUT_MS;

  const pipedInfo = () =>
    // v2.9.70: streams endpoints go to the cmf-only
    // stream pool (search-only hosts cannot serve them).
    raceInstances("piped", orderInstances("piped", pipedStreamPool(deps), deps), async (base, signal) => {
      const data = await getJson(`${base}/streams/${videoId}`, { timeoutMs, signal: signal || deps.signal });
      if (!data?.title) throw new Error("Cannot get video info");
      return normalizePipedInfo(data, videoId);
    }, deps);

  const invidiousInfo = () =>
    raceInstances("invidious", orderInstances("invidious", instancePool("invidious", deps), deps), async (base, signal) => {
      const data = await getJson(`${base}/api/v1/videos/${videoId}`, { timeoutMs, signal: signal || deps.signal });
      if (!data?.title) throw new Error("Cannot get video info");
      return normalizeInvidiousInfo(data, videoId, base);
    }, deps);

  const sources = [
    { id: "piped", label: "Piped server", run: deps.pipedInfo || pipedInfo },
    { id: "invidious", label: "Invidious server", run: deps.invidiousInfo || invidiousInfo },
    { id: "scrape", label: "YouTube direct", run: () => (deps.scrapeInfo || scrapeVideoInfo)(videoId) }
  ];

  return new Promise((resolve, reject) => {
    const failureMap = new Map();
    let settled = 0;
    let done = false;
    sources.forEach((source) => {
      Promise.resolve()
        .then(source.run)
        .then((info) => {
          if (done) return;
          done = true;
          resolve(info);
        })
        .catch((err) => {
          if (done) return;
          failureMap.set(source.id, { label: source.label, reason: shortReason(err) });
          settled++;
          if (settled === sources.length) {
            done = true;
            reject(aggregateSourceError(sources.map((s) => failureMap.get(s.id)), "All info sources failed"));
          }
        });
    });
  });
}

// ---------- download: API first ----------

async function downloadViaApi(videoUrl, type, opts = {}) {
  const endpoint = type === "audio" ? "ytmp3" : "ytmp4";
  const maxAttempts = opts.attempts ?? 2;
  let lastErr;
  // API majhe majhe 404 dey "try again" bole — retry koro.
  // v2.2 audit: ytmp4 live-verified working; ytmp3 returned 404 on every
  // attempt during testing, so audio relies on the ytdl-core fallback and
  // then the ytmp4-as-video last resort in fetchAndSend.
  // v2.9.9: the API racer passes attempts:1 (single resolve, race
  // clocks); the sequential fallback keeps the 3-attempt walk.
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (opts.signal?.aborted) throw timeoutError("API resolve");
      const data = await httpGetJson(
        `${API_BASE}/download/${endpoint}?url=${encodeURIComponent(videoUrl)}`,
        opts.timeoutMs ?? 3000,
        { deadlineAt: opts.deadlineAt || opts.legacyDeadlineAt, signal: opts.signal }
      );
      const downloadUrl = findDownloadUrl(data, type);
      if (!downloadUrl) throw new Error("API did not return a download link");
      return { downloadUrl, title: findTitle(data) };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        const dl = opts.deadlineAt || opts.legacyDeadlineAt;
        if (dl && dl - Date.now() < 250) break;
        await new Promise((r) => setTimeout(r, dl ? Math.min(500 * attempt, Math.max(0, dl - Date.now() - 250)) : 500 * attempt));
      }
    }
  }
  throw lastErr;
}

async function downloadToFile(url, dest, maxSize, opts = {}) {
  await fs.ensureDir(path.dirname(dest));
  const { pipeline } = require("stream/promises");
  const { Transform, Readable } = require("stream");
  const headers = browserHeaders(url);
  let downloaded = 0;
  const counter = new Transform({
    transform(chunk, enc, cb) {
      downloaded += chunk.length;
      if (downloaded > maxSize) return cb(new Error("File too large for Messenger"));
      // v2.9.22: progress hook for the fast-video collapse
      // monitor on the plain-stream fallback path.
      if (typeof opts.onProgress === "function") {
        try { opts.onProgress(downloaded); } catch (_) {}
      }
      cb(null, chunk);
    }
  });

  // v2.9.4 clocks: firstByteTimeoutMs bounds connect+headers (a
  // source that cannot start streaming quickly loses the race),
  // totalTimeoutMs bounds the whole transfer, and opts.signal lets
  // the race abort losers the moment a winner lands.
  const firstByteTimeoutMs = opts.firstByteTimeoutMs ?? 3000;
  const totalTimeoutMs = opts.totalTimeoutMs ?? 40000;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(opts.signal.reason);
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort(opts.signal.reason);
    else opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  let firstByteTimer = setTimeout(
    () => controller.abort(new Error("Download first byte timeout")),
    firstByteTimeoutMs
  );
  let totalTimer = null;
  let stallTimer = null;
  const armTotalTimer = (totalBytes = 0) => {
    clearTimeout(firstByteTimer);
    firstByteTimer = null;
    totalTimer = setTimeout(
      () => controller.abort(new Error("Download timeout")),
      totalTimeoutMs
    );
    // Trickle guard (v2.9.48 ratio rule): if less than 10% of
    // the file arrived by the stall mark (3s on race/fallback
    // clocks), this source is not going to deliver in time —
    // abort and move on. Unknown totals fall back to the
    // minimum-bytes floor. The check repeats until progress
    // passes the mark, so a source that stalls mid-download
    // after a fast start is still caught by the total cap.
    if (opts.stallTimeoutMs) {
      const armedAt = Date.now();
      const checkStall = () => {
        if (Date.now() - armedAt < opts.stallTimeoutMs) return;
        const need = totalBytes > 0
          ? totalBytes * (opts.stallMinRatio ?? STALL_MIN_RATIO)
          : (opts.stallMinBytes ?? 0);
        if (downloaded < need) {
          controller.abort(new Error("Download stalled (timeout)"));
        } else {
          clearInterval(stallTimer);
          stallTimer = null;
        }
      };
      stallTimer = setInterval(checkStall, Math.max(10, Math.min(250, opts.stallTimeoutMs)));
      if (typeof stallTimer.unref === "function") stallTimer.unref();
    }
  };

  try {
    if (typeof fetch === "function") {
      // v2.9.77: parallel chunked download. Ohio
      // 2026-12-20 15:00: single-connection throughput
      // collapses intermittently (1.4MB in 18292ms vs
      // 994ms on the next run). A 1-byte Range probe
      // decides: 206 + total >1MB -> 4 parallel Range
      // chunks (downloadRangeParallel, byte-verified,
      // per-chunk retry); 200 -> the probe response
      // streams sequentially below; Range-only refusals
      // (400/403/416) fall back to one plain GET.
      let res = null;
      if (opts.parallelChunks !== false) {
        let probe = null;
        try {
          probe = await mediaFetch(url, {
            headers: { ...headers, Range: "bytes=0-0" },
            redirect: "follow", signal: controller.signal,
            ...(opts.dispatcher ? { dispatcher: opts.dispatcher } : {})
          });
        } catch (probeErr) {
          if (controller.signal.aborted) throw probeErr;
          probe = null; // plain GET below produces the real error
        }
        if (probe && probe.status === 206) {
          const rangeTotal = Number(String((probe.headers.get ? probe.headers.get("content-range") : probe.headers["content-range"]) || "").split("/")[1] || 0);
          if (probe.body && typeof probe.body.cancel === "function") probe.body.cancel().catch(() => {});
          if (rangeTotal && rangeTotal > maxSize) {
            throw new Error(`File too large (${(rangeTotal / 1048576).toFixed(1)}MB)`);
          }
          if (rangeTotal > PARALLEL_MIN_BYTES) {
            clearTimeout(firstByteTimer);
            firstByteTimer = null;
            const chunkBytes = Math.ceil(rangeTotal / 4);
            const parallelStartedAt = Date.now();
            await downloadRangeParallel(url, dest, maxSize, {}, {
              totalBytes: rangeTotal,
              concurrency: 4,
              chunkSize: chunkBytes,
              firstChunkBytes: chunkBytes,
              collapseMinMbps: 0,
              stallCheckMs: 0,
              deadlineMs: totalTimeoutMs,
              chunkTimeoutMs: totalTimeoutMs,
              firstByteTimeoutMs,
              signal: opts.signal,
              onProgress: typeof opts.onProgress === "function" ? (bytes) => opts.onProgress(bytes) : undefined
            });
            const downloadMs = Date.now() - parallelStartedAt;
            try { (opts.log || ((l) => console.log(l)))(`[ZK Media] download chunks=4 downloadMs=${downloadMs} bytes=${rangeTotal}`); } catch (_) {}
            return dest;
          }
        } else if (probe && probe.status === 200) {
          res = probe;
        } else if (probe && ![400, 403, 416].includes(probe.status)) {
          if (!probe.ok || !probe.body) throw httpError(probe.status);
          res = probe;
        } else if (probe) {
          if (probe.body && typeof probe.body.cancel === "function") probe.body.cancel().catch(() => {});
        }
      }
      if (!res) {
        res = await mediaFetch(url, {
          headers, redirect: "follow", signal: controller.signal,
          ...(opts.dispatcher ? { dispatcher: opts.dispatcher } : {})
        });
      }
      if (!res.ok || !res.body) throw httpError(res.status);
      // v2.9.67: Content-Length: 0 = dead tunnel (Cobalt
      // evidence) — reject at headers, never stream air.
      if (String(res.headers.get("content-length") || "").trim() === "0") {
        throw new Error("Downloaded file is empty");
      }
      const total = Number(res.headers.get("content-length") || 0);
      if (total && total > maxSize) {
        throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);
      }
      armTotalTimer(total);
      await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(dest), {
        signal: controller.signal
      });
      return dest;
    }

    const res = await axios.get(url, {
      responseType: "stream",
      timeout: firstByteTimeoutMs,
      signal: controller.signal,
      headers,
      httpsAgent: zkWeb.ipv4HttpsAgent,
      httpAgent: zkWeb.ipv4HttpAgent,
      maxRedirects: 5
    });
    if (String(res.headers["content-length"] || "").trim() === "0") {
      res.data.destroy();
      throw new Error("Downloaded file is empty");
    }
    const total = Number(res.headers["content-length"] || 0);
    if (total && total > maxSize) {
      res.data.destroy();
      throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);
    }
    armTotalTimer(total);
    await pipeline(res.data, counter, fs.createWriteStream(dest), { signal: controller.signal });
    return dest;
  } catch (err) {
    // Partial file rekhe next source ke confuse koro na.
    await fs.remove(dest).catch(() => {});
    if (err?.response?.status && !err.status) err.status = err.response.status;
    // v2.9.67: a proxied download that stalls (or never
    // starts) gets ONE fresh-connection retry of the same
    // URL — the pooled socket that hung is never reused.
    const stallish = /stalled|first byte timeout/i.test(String(err?.message || err || ""));
    if (stallish && !opts._freshRetried && opts.freshRetry !== false &&
        urlKindOf(url) === "proxy" && !opts.signal?.aborted) {
      return downloadToFile(url, dest, maxSize, {
        ...opts,
        dispatcher: zkWeb.freshIpv4Dispatcher(),
        _freshRetried: true
      });
    }
    throw err;
  } finally {
    if (firstByteTimer) clearTimeout(firstByteTimer);
    if (totalTimer) clearTimeout(totalTimer);
    if (stallTimer) clearInterval(stallTimer);
    if (opts.signal) opts.signal.removeEventListener("abort", onExternalAbort);
  }
}

// One API source = resolve a FRESH download URL, then download it.
// A 403/410 usually means the signed URL expired or the CDN rejected
// that URL, so retry once with a newly resolved URL instead of
// reusing the dead one.
async function tryApiSource(videoUrl, type, dest, maxSize, deps = {}) {
  const resolveApi = deps.resolveApi || downloadViaApi;
  const downloadFile = deps.downloadFile || downloadToFile;
  // v2.9.78: both attempts share one legacy resolve
  // deadline, hard-settled at remaining+250.
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (legacyRemainingMs(deps) <= 0) throw timeoutError("Legacy deadline");
      const apiResult = await legacyResolveStep(
        () => resolveApi(videoUrl, type, { attempts: 2, timeoutMs: Math.max(1, Math.min(3000, resolveDeadlineAt - Date.now())), deadlineAt: resolveDeadlineAt, signal: deps.signal }),
        resolveDeadlineAt,
        "API resolve"
      );
      if (!apiResult?.downloadUrl) throw new Error("API did not return a download link");
      await downloadFile(apiResult.downloadUrl, dest, maxSize, fallbackOpts(type, deps));
      return { title: apiResult.title || null };
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isRetryableDownloadError(err)) {
        await new Promise((r) => setTimeout(r, 500));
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
// before the ytdl source gives up. v2.9.9 order: PO-token-free
// clients first (ANDROID_VR / TV / IOS / ANDROID / WEB_EMBEDDED —
// these surfaces still return playable formats without a PO token
// from datacenter IPs), single-client sets before the combined
// set (a single-client response sometimes carries formats when
// the combined call was throttled), plain WEB last (most likely
// to demand a PO token / bot check). Note: the installed
// @distube/ytdl-core build only implements WEB_EMBEDDED, TV,
// IOS, ANDROID and WEB — ANDROID_VR is listed first so a library
// update activates it without a code change; until then it is
// ignored and TV carries that set.
const YTDL_CLIENT_SETS = [
  ["ANDROID_VR", "TV"],
  ["TV"],
  ["IOS"],
  ["ANDROID"],
  ["WEB_EMBEDDED"],
  ["ANDROID_VR", "TV", "IOS", "ANDROID", "WEB_EMBEDDED"],
  ["WEB"]
];

async function fetchYtdlInfo(ytdl, videoId, deps = {}) {
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const clientSets = deps.ytdlClientSets || YTDL_CLIENT_SETS;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  // v2.9.48: the whole client-set walk shares one 3s budget —
  // seven sets at 20s each was a 42s+ hang on its own.
  const budgetMs = deps.ytdlInfoBudgetMs ?? deps.infoTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS;
  const startedAt = Date.now();
  let lastErr;
  for (let i = 0; i < clientSets.length; i++) {
    const remaining = remainingBudget(startedAt, budgetMs);
    if (remaining <= 0 || deps.signal?.aborted) break;
    try {
      // ytdl-core has no request timeout of its own; bound each
      // client attempt so the fallback can never hang on it.
      return await withTimeout(
        ytdl.getInfo(videoId, {
          playerClients: clientSets[i],
          requestOptions: { headers: browserHeaders(videoUrl) }
        }),
        Math.min(deps.infoTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, remaining),
        "ytdl getInfo",
        deps.signal
      );
    } catch (err) {
      lastErr = err;
      const status = errorStatus(err);
      const retryable =
        isRetryableDownloadError(err) ||
        /playable formats|html5player|sign in to confirm|not a bot/i.test(String(err?.message || err));
      if (!retryable || i === clientSets.length - 1) throw err;
      const pause = Math.min(status === 429 ? 1000 : 400, remainingBudget(startedAt, budgetMs));
      if (pause <= 0) break;
      await sleep(pause);
    }
  }
  throw lastErr || timeoutError("ytdl getInfo");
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
        await downloadFile(format.url, dest, maxSize, fallbackOpts(type, deps));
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

// ---------- fast video: probe-first, single-winner (v2.9.22) ----------
// Live failure that motivated this: a video took 6 MINUTES.
// The old race starts up to 7 full downloads at once; on a
// small host they split one pipe seven ways, the "winner" is
// whichever trickle finishes first, and a failed race falls
// into a sequential chain of 60-120s timeouts. This path
// inverts it: resolve candidates from every source in
// parallel, Range-probe each (~1.5MB) for real throughput,
// pick the best ETA (480p preferred, ≤12MB target, 720p only
// at ≥3MB/s), then download ONLY the winner with parallel
// Range chunks at full bandwidth. A winner that collapses
// (<0.3MB/s over a 5s window) is abandoned for the next
// candidate. The race + sequential fallback remain as the
// last resort when every probe fails.
const FAST_PROBE_BYTES = 768 * 1024; // 768KB throughput probe
const FAST_AUDIO_PROBE_BYTES = 256 * 1024;
const FAST_PROBE_TIMEOUT_MS = 2000;
// v2.9.72 (Ohio live: probeMs=53405, ~17s wall before
// download): the whole probe phase hard-caps at 4000ms
// wall, probes run parallel, piped-proxy candidates
// skip probing entirely (proven route), probeMs logs
// honest wall time. Size discipline: prefer estMB
// <=15, never 720p when a <=480p candidate exists
// (send time is the user's 1-minute complaint).
const FAST_PROBE_PHASE_CAP_MS = 4000;
const FAST_SIZE_PREFER_BYTES = 15 * 1024 * 1024;
const FAST_PROBE_CONCURRENCY = 3;
// v2.9.48 speed budgets: a resolver gets 3s, the whole resolve phase 6s,
// and the first usable candidate starts downloading immediately (the rest
// are aborted) — live Singapore logs showed resolvers hanging to ~42s
// network timeouts while piped answered in under 5s. The old soft/hard
// deadline names stay as aliases of the single resolve budget.
const RESOLVE_BUDGET_MS = 6000;
const PER_RESOLVER_TIMEOUT_MS = 3000;
// v2.9.79 (Ohio live 2026-12-20 16:06: piped aborted
// at 1889ms by an invidious-first grace settle, then
// every direct googlevideo attempt 403'd while the
// piped proxy is the only proven Ohio video route):
// piped starts first with a 6000ms round-1 cap, the
// other resolvers stagger +1000ms, and the round
// never settles before piped settles or hits its cap.
const PIPED_RESOLVE_TIMEOUT_MS = 6000;
const RESOLVER_STAGGER_MS = 1000;
// All-403 round 2: cobalt (cjs.nz first) gets 10000ms.
const COBALT_403_ROUND2_TIMEOUT_MS = 10000;
const YTDLP_RESOLVE_TIMEOUT_MS = 5000;
const YTDLP_RESOLVE_DELAY_MS = 1000;
// v2.9.49 two-round resolve: round 1 keeps the v2.9.48 fast
// budgets; when it resolves ZERO candidates (live SG failure:
// every hardcoded instance down at once), round 2 refreshes
// the discovered instance lists and retries wider — 8s per
// resolver inside a 12s budget, more instances per source,
// Innertube client rotation raced at 4s each, and yt-dlp
// launched immediately with its client rotation under a 10s
// cap. Only a round-2 zero falls to the best-effort chain.
// v2.9.61: live 2026-12-19 15:48 +06 round 2 logged
// resolveMs=31905 against a 15000 budget — the deadline was
// only as strong as the weakest inner await (stream-open
// priming re-armed its first-byte clock per chunk, the tee
// write could wait on drain forever, and no outer race
// bounded the round as a whole). Round 2 now runs inside a
// hard outer abort-timeout at 12s and every inner step
// draws from the same remaining budget.
const ROUND2_RESOLVE_BUDGET_MS = 12000;
const ROUND2_PER_RESOLVER_TIMEOUT_MS = 8000;
const ROUND2_YTDLP_RESOLVE_TIMEOUT_MS = 10000;
const ROUND2_INNERTUBE_CLIENT_MS = 4000;
const ROUND2_INNERTUBE_CLIENTS = ["ANDROID_VR", "TVHTML5", "WEB"];
const ROUND2_YTDLP_CLIENTS = ["tv", "mweb", "android_vr", "ios"];
const ROUND2_FAST_BUDGET_MS = 60000;
const ROUND2_SING_RESOLVE_DEADLINE_MS = 12000;
const ROUND2_SING_PER_RESOLVER_TIMEOUT_MS = 8000;
// v2.9.61 legacy cap: after the fast path fails, the legacy
// race + sequential fallback share ONE total budget (audio
// 20s) instead of stacking a ~21s race on a 30s fallback.
const LEGACY_AUDIO_BUDGET_MS = 20000;
const LEGACY_VIDEO_BUDGET_MS = 45000;
const FIRST_CANDIDATE_GRACE_MS = 150;
const LOW_PRIORITY_GRACE_MS = 1200;
const STALL_CHECK_MS = 3000;
const STALL_MIN_RATIO = 0.10;
// v2.9.67 evidence order (VM API evidence 2026-12-19):
// Piped cmf proxy downloaded fast and full; Invidious
// direct googlevideo works slower; Cobalt's tunnel
// returned 0 bytes — cobalt is last resort now.
// v2.9.71 (Ohio live 2026-12-20 10:59-11:02): Invidious
// is unreachable from Ohio (chocolatemoo ECONNREFUSED,
// darkness timeouts) while cmf, Cobalt tunnels and the
// MP4 API all answered — Invidious ranks below
// cmf/cobalt/api now; it stays in the race for hosts
// where it answers.
const RESOLVER_PRIORITY = { piped: 0, cobalt: 1, api: 2, innertube: 3, ytdl: 4, ytdlp: 5, invidious: 6 };
const FAST_RESOLVE_DEADLINE_MS = RESOLVE_BUDGET_MS;
const FAST_RESOLVE_HARD_DEADLINE_MS = RESOLVE_BUDGET_MS;
const FAST_SIZE_TARGET_BYTES = 12 * 1024 * 1024;
const FAST_HD_MIN_MBPS = 3; // 720p only when the pipe is this fast
const FAST_COLLAPSE_MIN_MBPS = 0.3;
const FAST_COLLAPSE_WINDOW_MS = 5000;
const FAST_COLLAPSE_GRACE_MS = 5000;
const FAST_PARALLEL_CONCURRENCY = 8;
const FAST_CHUNK_BYTES = 1024 * 1024;
// v2.9.77: plain downloads over 1MB switch to 4
// parallel Range chunks (single-connection throughput
// collapses intermittently from Ohio).
const PARALLEL_MIN_BYTES = 1024 * 1024;
// v2.9.67: first-2MB chunking — 256KB chunks until 2MB
// downloaded, then the normal chunk size.
const FIRST_CHUNK_BYTES = 256 * 1024;
const FIRST_CHUNK_REGION_BYTES = 2 * 1024 * 1024;
const FAST_MAX_CANDIDATES = 14;
const FAST_MAX_ATTEMPTS = 3;
const FAST_BUDGET_MS = 25000; // fast path gives up to the old chain after this
const FAST_UPLOAD_MBPS = 2.5; // bot->Messenger send estimate for scoring

function collapseError(mbps) {
  const err = new Error(`Download speed collapsed (${Number(mbps || 0).toFixed(2)}MB/s)`);
  err.code = "ZK_COLLAPSE";
  return err;
}

function mbpsOf(bytes, ms) {
  if (!bytes || !ms) return 0;
  return bytes / 1048576 / (ms / 1000);
}

// Range-probe one URL: fetch the first ~1.5MB and measure real
// throughput. Returns (never throws) { ok, mbps, totalBytes,
// firstChunk, rangeSupported, status, ms, error }. The first
// chunk is kept so the winner's download reuses those bytes.
// v2.9.22 adaptive read: on a slow pipe 1.5MB can take >5s,
// so the probe stops early once it has ≥256KB and ≥2.5s of
// sustained reading — the rate is then measured from first
// byte (excluding connect/TTFB), which ranks candidates
// correctly without burning the whole budget on probes.
async function probeRangeUrl(url, deps = {}, opts = {}) {
  const probeBytes = opts.probeBytes ?? FAST_PROBE_BYTES;
  const timeoutMs = opts.timeoutMs ?? FAST_PROBE_TIMEOUT_MS;
  const softMs = opts.softTimeoutMs ?? 800;
  const minBytes = opts.minProbeBytes ?? 128 * 1024;
  const now = deps.now || Date.now;
  const startedAt = now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Probe timeout")), timeoutMs);
  const onAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort(opts.signal.reason);
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  const readProbe = async (res) => {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      let firstByteAt = null;
      let firstChunkBytes = 0;
      try {
        while (total < probeBytes) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) {
            if (firstByteAt === null) {
              firstByteAt = now();
              firstChunkBytes = value.length;
            }
            chunks.push(Buffer.from(value));
            total += value.length;
            if (total >= minBytes && now() - startedAt >= softMs) break;
          }
        }
      } finally {
        try { await reader.cancel(); } catch (_) {}
      }
      const buf = Buffer.concat(chunks).subarray(0, probeBytes);
      const endAt = now();
      // Sustained rate from first byte when the read window is
      // long enough to measure; otherwise overall rate.
      const sustainedMs = firstByteAt !== null ? endAt - firstByteAt : 0;
      const mbps = sustainedMs >= 300
        ? mbpsOf(Math.max(0, buf.length - firstChunkBytes), sustainedMs)
        : mbpsOf(buf.length, Math.max(1, endAt - startedAt));
      return { buf, mbps };
    }
    const buf = Buffer.from(await res.arrayBuffer()).subarray(0, probeBytes);
    return { buf, mbps: mbpsOf(buf.length, Math.max(1, now() - startedAt)) };
  };
  try {
    const res = await mediaFetch(url, {
      headers: { ...browserHeaders(url), Range: `bytes=0-${probeBytes - 1}` },
      redirect: "follow",
      signal: controller.signal,
      ...(opts.dispatcher ? { dispatcher: opts.dispatcher } : {})
    }, deps);
    if (res.status === 206) {
      const { buf, mbps } = await readProbe(res);
      const ms = Math.max(1, now() - startedAt);
      const range = res.headers.get ? res.headers.get("content-range") : res.headers["content-range"];
      const totalBytes = Number(String(range || "").split("/")[1] || 0);
      if (!buf.length) return { ok: false, mbps: 0, totalBytes: 0, firstChunk: null, rangeSupported: true, status: 206, ms, error: new Error("Downloaded file is empty") };
      return { ok: true, mbps, totalBytes, firstChunk: buf, rangeSupported: true, status: 206, ms };
    }
    if (res.status === 200) {
      // Server ignored Range: measure a capped stream read,
      // report rangeSupported=false so the downloader uses
      // the plain-stream path (with its own collapse watch).
      const { buf, mbps } = await readProbe(res);
      const ms = Math.max(1, now() - startedAt);
      const totalBytes = Number((res.headers.get ? res.headers.get("content-length") : res.headers["content-length"]) || 0);
      if (!buf.length) return { ok: false, mbps: 0, totalBytes: 0, firstChunk: null, rangeSupported: false, status: 200, ms, error: new Error("Downloaded file is empty") };
      return { ok: true, mbps, totalBytes, firstChunk: null, rangeSupported: false, status: 200, ms };
    }
    if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {});
    const ms = Math.max(1, now() - startedAt);
    return { ok: false, mbps: 0, totalBytes: 0, firstChunk: null, rangeSupported: false, status: res.status, ms, error: httpError(res.status) };
  } catch (err) {
    const ms = Math.max(1, now() - startedAt);
    return { ok: false, mbps: 0, totalBytes: 0, firstChunk: null, rangeSupported: false, status: errorStatus(err) || 0, ms, error: err };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
  }
}

function estBytesFromBitrate(bitrateBps, durationSeconds) {
  const b = Number(bitrateBps) || 0;
  const d = Number(durationSeconds) || 0;
  return b > 0 && d > 0 ? Math.round((b * d) / 8) : 0;
}

// Probe one candidate (video URL + audio URL for pairs) and
// attach { probe, estBytes, etaSec }. Never throws.
async function probeCandidate(candidate, deps = {}, opts = {}) {
  const probeOne = deps.probeRangeUrl || probeRangeUrl;
  const probeStartedAt = Date.now();
  const probeBudgetMs = opts.probeTimeoutMs ?? FAST_PROBE_TIMEOUT_MS;
  const main = await probeOne(candidate.probeUrl, deps, {
    probeBytes: opts.probeBytes ?? FAST_PROBE_BYTES,
    timeoutMs: probeBudgetMs,
    signal: opts.signal || deps.signal
  });
  const probe = { ...main, videoTotalBytes: main.totalBytes || 0, audioTotalBytes: 0, audioFirstChunk: null };
  let ok = main.ok;
  let error = main.error || null;
  if (ok && candidate.audioProbeUrl) {
    const audio = await probeOne(candidate.audioProbeUrl, deps, {
      probeBytes: FAST_AUDIO_PROBE_BYTES,
      timeoutMs: Math.max(300, Math.min(800, remainingBudget(probeStartedAt, probeBudgetMs))),
      softTimeoutMs: 600,
      minProbeBytes: 64 * 1024,
      signal: opts.signal || deps.signal
    });
    probe.audioTotalBytes = audio.totalBytes || 0;
    probe.audioFirstChunk = audio.firstChunk || null;
    probe.audioRangeSupported = audio.rangeSupported;
    if (!audio.ok) {
      // v2.9.70: a stalled audio itag probes the
      // next-best itag once — cmf stalls are per-itag,
      // so the pair survives on its sibling audio.
      let rescued = false;
      if (candidate.altAudioUrl && candidate.altAudioUrl !== candidate.audioUrl) {
        const alt = await probeOne(candidate.altAudioProbeUrl || candidate.altAudioUrl, deps, {
          probeBytes: FAST_AUDIO_PROBE_BYTES,
          timeoutMs: Math.max(300, Math.min(800, remainingBudget(probeStartedAt, probeBudgetMs))),
          softTimeoutMs: 600,
          minProbeBytes: 64 * 1024,
          signal: opts.signal || deps.signal
        });
        if (alt.ok) {
          candidate.audioUrl = candidate.altAudioUrl;
          candidate.audioProbeUrl = candidate.altAudioProbeUrl || candidate.altAudioUrl;
          probe.audioTotalBytes = alt.totalBytes || 0;
          probe.audioFirstChunk = alt.firstChunk || null;
          probe.audioRangeSupported = alt.rangeSupported;
          probe.audioItagRetry = true;
          rescued = true;
        }
      }
      if (!rescued) {
        ok = false;
        error = audio.error || new Error("Audio stream unavailable");
      }
    }
  }
  probe.ok = ok;
  probe.error = error;
  // Size: probe totals are ground truth; fall back to the
  // resolver's estimate (bitrate x duration / filesize_approx).
  let estBytes = 0;
  if (candidate.kind === "pair" || candidate.audioProbeUrl) {
    estBytes =
      (probe.videoTotalBytes || candidate.videoEstBytes || 0) +
      (probe.audioTotalBytes || candidate.audioEstBytes || 0);
    if (!estBytes) estBytes = candidate.estBytes || 0;
  } else {
    estBytes = probe.totalBytes || candidate.estBytes || 0;
  }
  candidate.probe = probe;
  candidate.estBytes = estBytes;
  candidate.etaSec = ok && probe.mbps > 0 && estBytes > 0 ? estBytes / (probe.mbps * 1048576) : null;
  return candidate;
}

// Rolling-throughput collapse monitor shared by the parallel
// and stream downloaders. feed(bytes) records progress;
// check() returns a collapse/timeout error or null.
// v2.9.22: the collapse floor is candidate-relative — a
// candidate that probed at 0.35MB/s and sustains 0.25MB/s is
// slow, not collapsed; only a drop below 40% of its probed
// rate (capped at 0.3MB/s, floored at 0.08MB/s) counts. The
// last remaining attempt disables collapse entirely
// (minMbps 0): finishing slowly beats restarting.
function stallError() {
  const err = new Error("Download stalled (<10% progress)");
  err.code = "ZK_STALL";
  return err;
}

function makeCollapseMonitor(opts = {}) {
  const windowMs = opts.collapseWindowMs ?? FAST_COLLAPSE_WINDOW_MS;
  const graceMs = opts.collapseGraceMs ?? FAST_COLLAPSE_GRACE_MS;
  const minMbps = opts.collapseMinMbps ?? Math.max(
    0.08,
    Math.min(FAST_COLLAPSE_MIN_MBPS, (opts.probeMbps || FAST_COLLAPSE_MIN_MBPS) * 0.4)
  );
  const deadlineMs = opts.deadlineMs ?? 20000;
  // v2.9.48 stall rule: at the stall mark (3s), under 10% of
  // the known total (or under the byte floor when the total
  // is unknown) means switch candidates now instead of
  // trickling to the deadline. stallCheckMs 0 disables it
  // (last attempt: finishing slowly beats restarting).
  const stallCheckMs = opts.stallCheckMs ?? STALL_CHECK_MS;
  const stallMinRatio = opts.stallMinRatio ?? STALL_MIN_RATIO;
  const stallMinBytes = opts.stallMinBytes ?? 256 * 1024;
  const startedAt = Date.now();
  const samples = [{ t: startedAt, bytes: opts.initialBytes || 0 }];
  let bytes = opts.initialBytes || 0;
  return {
    feed(nextBytes) {
      bytes = nextBytes;
    },
    check(totalBytes) {
      const now = Date.now();
      samples.push({ t: now, bytes });
      while (samples.length > 2 && now - samples[0].t > windowMs) samples.shift();
      if (now - startedAt > deadlineMs) return new Error("Download timeout");
      if (totalBytes && bytes >= totalBytes) return null;
      if (stallCheckMs > 0 && now - startedAt >= stallCheckMs) {
        const stalled = totalBytes > 0 ? bytes < totalBytes * stallMinRatio : bytes < stallMinBytes;
        if (stalled) return stallError();
      }
      if (minMbps <= 0) return null; // collapse disabled (last attempt)
      if (now - startedAt < graceMs) return null;
      const first = samples[0];
      const spanMs = now - first.t;
      if (spanMs < windowMs * 0.8) return null;
      const mbps = mbpsOf(bytes - first.bytes, spanMs);
      if (bytes > 0 && mbps < minMbps) return collapseError(mbps);
      return null;
    }
  };
}

// Parallel Range downloader: N workers pull 1MB ranges and
// write at offsets. Reuses the probe's first chunk, retries
// per chunk (403s back off), aborts on throughput collapse or
// deadline. Falls back to the plain stream (collapse-watched)
// when the server ignores Range.
async function downloadRangeParallel(url, dest, maxSize, deps = {}, opts = {}) {
  const chunkSize = opts.chunkSize ?? deps.chunkSize ?? FAST_CHUNK_BYTES;
  // v2.9.67: first 2MB in 256KB chunks (fast stall
  // detection + quick first bytes), then full chunks.
  const firstChunkBytes = opts.firstChunkBytes ?? deps.firstChunkBytes ?? FIRST_CHUNK_BYTES;
  const sizeFor = (start) => (start < FIRST_CHUNK_REGION_BYTES ? Math.min(firstChunkBytes, chunkSize) : chunkSize);
  const concurrency = Math.max(1, Math.min(16, opts.concurrency ?? deps.parallelConcurrency ?? FAST_PARALLEL_CONCURRENCY));
  const headers = browserHeaders(url);
  let total = opts.totalBytes || 0;
  let firstChunk = opts.firstChunk || null;
  let rangeSupported = opts.rangeSupported !== false;

  if (!total) {
    const probe = await (deps.probeRangeUrl || probeRangeUrl)(url, deps, {
      probeBytes: sizeFor(0),
      timeoutMs: opts.firstByteTimeoutMs ?? 3000,
      signal: opts.signal,
      ...(opts.dispatcher ? { dispatcher: opts.dispatcher } : {})
    });
    if (!probe.ok) throw probe.error || new Error("Download failed");
    total = probe.totalBytes || 0;
    firstChunk = probe.firstChunk || null;
    rangeSupported = probe.rangeSupported;
    if (!total) rangeSupported = false;
  }
  if (total && total > maxSize) throw new Error(`File too large (${(total / 1048576).toFixed(1)}MB)`);

  if (!rangeSupported) {
    return downloadStreamWithCollapse(url, dest, maxSize, deps, opts);
  }

  await fs.ensureDir(path.dirname(dest));
  const fsp = require("fs").promises;
  const handle = await fsp.open(dest, "w");
  const ctl = new AbortController();
  const onExternalAbort = () => ctl.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) ctl.abort(opts.signal.reason);
    else opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  let downloaded = 0;
  let nextOffset = 0;
  let abortErr = null;
  const monitor = makeCollapseMonitor({ ...opts, initialBytes: 0 });
  const monitorTimer = setInterval(() => {
    if (abortErr) return;
    const err = monitor.check(total);
    if (err) {
      abortErr = err;
      ctl.abort(err);
    }
  }, opts.monitorIntervalMs ?? 500);
  if (typeof monitorTimer.unref === "function") monitorTimer.unref();

  const fetchRange = async (start, end) => {
    let lastErr;
    // v2.9.62: 6s per chunk, one retry — a dead chunk fails
    // in ~12s worst case instead of stacking three 5s tries.
    const chunkAttempts = opts.chunkAttempts ?? CHUNK_ATTEMPTS;
    for (let attempt = 1; attempt <= chunkAttempts; attempt++) {
      if (abortErr) throw abortErr;
      const chunkCtl = new AbortController();
      const chunkTimer = setTimeout(() => chunkCtl.abort(new Error("Download timeout")), opts.chunkTimeoutMs ?? CHUNK_TIMEOUT_MS);
      const onCtlAbort = () => chunkCtl.abort(ctl.signal.reason);
      if (ctl.signal.aborted) chunkCtl.abort(ctl.signal.reason);
      else ctl.signal.addEventListener("abort", onCtlAbort, { once: true });
      try {
        const res = await mediaFetch(url, {
          headers: { ...headers, Range: `bytes=${start}-${end}` },
          redirect: "follow",
          signal: chunkCtl.signal,
          // v2.9.67: the retry rides a fresh connection —
          // a stalled pooled socket is never reused.
          // v2.9.82: attempt 1 honors a caller-supplied
          // dispatcher (FastVideo timeout-retry).
          ...(attempt > 1
            ? { dispatcher: zkWeb.freshIpv4Dispatcher() }
            : (opts.dispatcher ? { dispatcher: opts.dispatcher } : {}))
        }, deps);
        if (res.status === 200) {
          const err = new Error("Server ignored Range request");
          err.code = "ZK_NO_RANGE";
          throw err;
        }
        if (res.status !== 206 && !res.ok) throw httpError(res.status);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length !== end - start + 1) throw new Error("Downloaded file is empty");
        return buf;
      } catch (err) {
        lastErr = err;
        if (err.code === "ZK_NO_RANGE" || abortErr) throw err;
        if (attempt < chunkAttempts) {
          const status = errorStatus(err);
          const backoff = status === 403 ? 500 * attempt : 150 * attempt;
          await new Promise((r) => setTimeout(r, backoff));
        }
      } finally {
        clearTimeout(chunkTimer);
        ctl.signal.removeEventListener("abort", onCtlAbort);
      }
    }
    throw lastErr || new Error("Download failed");
  };

  try {
    await handle.truncate(total);
    if (firstChunk && firstChunk.length) {
      const head = firstChunk.subarray(0, Math.min(firstChunk.length, total));
      await handle.write(head, 0, head.length, 0);
      downloaded = head.length;
      nextOffset = head.length;
      monitor.feed(downloaded);
      if (typeof opts.onProgress === "function") opts.onProgress(downloaded, total);
    }
    const worker = async () => {
      while (!abortErr) {
        const start = nextOffset;
        if (start >= total) return;
        const end = Math.min(total - 1, start + sizeFor(start) - 1);
        nextOffset = end + 1;
        const buf = await fetchRange(start, end);
        await handle.write(buf, 0, buf.length, start);
        downloaded += buf.length;
        monitor.feed(downloaded);
        if (typeof opts.onProgress === "function") opts.onProgress(downloaded, total);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (abortErr) throw abortErr;
    if (downloaded !== total) throw new Error("Downloaded file is empty");
    await handle.close();
    return dest;
  } catch (err) {
    await handle.close().catch(() => {});
    await fs.remove(dest).catch(() => {});
    if (err.code === "ZK_NO_RANGE") {
      return downloadStreamWithCollapse(url, dest, maxSize, deps, opts);
    }
    throw abortErr || err;
  } finally {
    clearInterval(monitorTimer);
    if (opts.signal) opts.signal.removeEventListener("abort", onExternalAbort);
  }
}

// Plain-stream download (Range ignored) with the same
// collapse/deadline watch, via downloadToFile's progress hook.
async function downloadStreamWithCollapse(url, dest, maxSize, deps = {}, opts = {}) {
  const downloadFile = deps.downloadFile || downloadToFile;
  const ctl = new AbortController();
  const onExternalAbort = () => ctl.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) ctl.abort(opts.signal.reason);
    else opts.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const monitor = makeCollapseMonitor(opts);
  let abortErr = null;
  const timer = setInterval(() => {
    if (abortErr) return;
    const err = monitor.check(opts.totalBytes || 0);
    if (err) {
      abortErr = err;
      ctl.abort(err);
    }
  }, opts.monitorIntervalMs ?? 500);
  if (typeof timer.unref === "function") timer.unref();
  try {
    await downloadFile(url, dest, maxSize, {
      ...opts,
      signal: ctl.signal,
      onProgress: (bytes) => {
        monitor.feed(bytes);
        if (typeof opts.onProgress === "function") opts.onProgress(bytes, opts.totalBytes || 0);
      }
    });
    if (abortErr) throw abortErr;
    return dest;
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw abortErr || err;
  } finally {
    clearInterval(timer);
    if (opts.signal) opts.signal.removeEventListener("abort", onExternalAbort);
  }
}

// ---------- fast-video candidate builders ----------

function fastCandidate(base) {
  return {
    id: `${base.source}:${base.kind}:${base.height || 0}:${base.probeUrl || base.url || base.videoUrl || base.formatSelector || ""}`,
    urlKind: base.urlKind || urlKindOf(base.probeUrl || base.url || base.videoUrl || "", base.source),
    ...base
  };
}

// v2.9.67 attempt order (VM evidence 2026-12-19): source
// evidence rank first (piped cmf proxy → invidious direct
// → … → cobalt last), then the per-source kind preference
// (piped proxy first, invidious direct first), then 360p
// before 480p, then estimated size.
// v2.9.71 (Ohio live): a 720p proxy answered 403 while
// lower/direct candidates sat unattempted behind it.
// Attempt band is now kind×height: proxy ≤480p first,
// then direct ≤480p, then unknown-height, then proxy
// >480p, then direct >480p — a proxy 403 falls through
// to a reachable lower/direct candidate in the same
// round instead of burning attempts on 720p proxies.
function fastAttemptBand(candidate) {
  const kind = candidate?.urlKind || urlKindOf(candidate?.probeUrl || candidate?.url || candidate?.videoUrl || "", candidate?.source);
  const height = Number(candidate?.height) || 0;
  if (height > 0 && height <= 480) return kind === "proxy" ? 0 : 1;
  if (height > 480) return kind === "proxy" ? 3 : 4;
  return 2;
}

function orderFastCandidates(candidates) {
  const priorityOf = (c) => RESOLVER_PRIORITY[c.source] ?? 9;
  return [...candidates].sort((a, b) =>
    priorityOf(a) - priorityOf(b) ||
    fastAttemptBand(a) - fastAttemptBand(b) ||
    kindRankOf(a) - kindRankOf(b) ||
    // Within a band the smaller height downloads first
    // (360p before 480p), then the smaller estimate.
    (a.height || 9999) - (b.height || 9999) ||
    (a.estBytes || Infinity) - (b.estBytes || Infinity));
}

function buildPipedFastCandidates(data, base) {
  const title = data?.title || null;
  const durationSeconds = Number(data?.duration || 0);
  const candidates = [];
  const muxed = (Array.isArray(data?.videoStreams) ? data.videoStreams : [])
    .filter((s) => s?.url && !s.videoOnly && !/mpegurl|hls/i.test(s.mimeType || ""));
  for (const s of muxed.slice(0, 3)) {
    const height = qualityHeight(s.quality) || (Number(s.itag) === 22 ? 720 : Number(s.itag) === 18 ? 360 : 0);
    // v2.9.65: cmf already returns pipedproxy URLs; instances
    // returning raw googlevideo get the proxy rewrite, with
    // the direct URL kept for the HTTP-400 fallback.
    const urls = pipedStreamUrls(s.url, base);
    candidates.push(fastCandidate({
      source: "piped", label: "Piped server", kind: "single", title, instance: base,
      url: urls.url, probeUrl: urls.url, directUrl: urls.directUrl, urlKind: urls.urlKind, height,
      estBytes: estBytesFromBitrate(s.bitrate, durationSeconds),
      format: s.mimeType || "video/mp4"
    }));
  }
  const seen = new Set();
  for (const cap of [480, 360, 720]) {
    const pair = pickPipedVideoPair(data, { maxHeight: cap });
    if (!pair || seen.has(pair.videoUrl)) continue;
    seen.add(pair.videoUrl);
    const videoUrls = pipedStreamUrls(pair.videoUrl, base);
    const audioUrls = pipedStreamUrls(pair.audioUrl, base);
    const altAudioUrls = pair.altAudioUrl ? pipedStreamUrls(pair.altAudioUrl, base) : null;
    candidates.push(fastCandidate({
      source: "piped", label: "Piped server", kind: "pair", title, instance: base,
      videoUrl: videoUrls.url, audioUrl: audioUrls.url,
      // v2.9.70: next-best audio itag for the one-shot
      // stall retry in probe/download.
      altAudioUrl: altAudioUrls?.url || null,
      altAudioProbeUrl: altAudioUrls?.url || null,
      directVideoUrl: videoUrls.directUrl, directAudioUrl: audioUrls.directUrl,
      urlKind: videoUrls.urlKind,
      probeUrl: videoUrls.url, audioProbeUrl: audioUrls.url,
      height: pair.height,
      videoEstBytes: estBytesFromBitrate(pair.videoBitrate, durationSeconds),
      audioEstBytes: estBytesFromBitrate(pair.audioBitrate, durationSeconds),
      estBytes: estBytesFromBitrate(pair.videoBitrate + pair.audioBitrate, durationSeconds),
      format: pair.format
    }));
  }
  return candidates;
}

// v2.9.67: invidious.darkness.services' local=true proxy
// is broken — its companion redirect strips the host
// (Location: //videoplayback?...) so every proxied
// attempt fails before a byte moves (VM evidence
// 2026-12-19). Darkness serves direct googlevideo fine,
// so only its local-proxy candidates are disabled.
// v2.9.70: the proxy-broken set is a per-instance code
// default, env-overridable via
// ZK_INVIDIOUS_PROXY_BROKEN_HOSTS (comma-separated
// hostnames; set it empty to re-enable every proxy).
const INVIDIOUS_PROXY_BROKEN_DEFAULT_HOSTS = ["invidious.darkness.services"];
function invidiousProxyBrokenHosts() {
  const raw = process.env.ZK_INVIDIOUS_PROXY_BROKEN_HOSTS;
  if (raw === undefined) return new Set(INVIDIOUS_PROXY_BROKEN_DEFAULT_HOSTS);
  return new Set(String(raw).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}
function invidiousLocalProxyEnabled(base) {
  try {
    return !invidiousProxyBrokenHosts().has(new URL(String(base || "")).hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function buildInvidiousFastCandidates(data, base, videoId) {
  const title = data?.title || null;
  const durationSeconds = Number(data?.lengthSeconds || 0);
  const candidates = [];
  const muxed = (Array.isArray(data?.formatStreams) ? data.formatStreams : []).filter((f) => f?.url);
  const directSingles = [];
  for (const f of muxed.slice(0, 3)) {
    const height = qualityHeight(f.qualityLabel || f.resolution) || parseInt(f.resolution) || 0;
    directSingles.push(fastCandidate({
      source: "invidious", label: "Invidious server", kind: "single", title, instance: base,
      url: f.url, probeUrl: f.url, height,
      estBytes: estBytesFromBitrate(f.bitrate, durationSeconds),
      format: f.type || "video/mp4"
    }));
  }
  // v2.9.65: latest_version proxy shape verified against the
  // Invidious Companion handler: GET /latest_version?id=&itag=
  // &local=true redirects to the instance-proxied stream, and
  // the companion answers HTTP 400 when the requested itag is
  // absent from YouTube's response (live SG: the unconditional
  // itag-22 candidate 400'd — most videos have no 720p muxed
  // format). Proxy candidates are therefore built ONLY for
  // itags present in this API response, each carrying its
  // direct URL for the HTTP-400 fallback retry.
  // v2.9.70: where the local proxy works (chocolatemoo,
  // bytes verified 2026-12-20) proxy candidates lead —
  // Ohio only has to reach the instance host, not
  // googlevideo. Proxy-broken instances (darkness) keep
  // direct-only candidates.
  const hasAnyFormat =
    (Array.isArray(data?.adaptiveFormats) && data.adaptiveFormats.length > 0) ||
    (Array.isArray(data?.formatStreams) && data.formatStreams.length > 0);
  const localProxy = invidiousLocalProxyEnabled(base);
  const proxySingles = [];
  if (base && videoId && hasAnyFormat && localProxy) {
    for (const f of muxed) {
      const itag = Number(f.itag);
      if (itag !== 18 && itag !== 22) continue;
      const url = `${base}/latest_version?id=${videoId}&itag=${itag}&local=true`;
      const height = qualityHeight(f.qualityLabel || f.resolution) || (itag === 22 ? 720 : 360);
      proxySingles.push(fastCandidate({
        source: "invidious", label: "Invidious server", kind: "single", title, instance: base,
        url, probeUrl: url, directUrl: f.url, height,
        estBytes: estBytesFromBitrate(f.bitrate, durationSeconds),
        format: f.type || "video/mp4", urlKind: "proxy"
      }));
    }
  }
  candidates.push(...(localProxy ? [...proxySingles, ...directSingles] : directSingles));
  const seen = new Set();
  for (const cap of [480, 360, 720]) {
    const pair = pickInvidiousVideoPair(data, { maxHeight: cap });
    if (!pair || seen.has(pair.videoUrl)) continue;
    seen.add(pair.videoUrl);
    const directPair = fastCandidate({
      source: "invidious", label: "Invidious server", kind: "pair", title, instance: base,
      videoUrl: pair.videoUrl, audioUrl: pair.audioUrl,
      // v2.9.70: next-best audio itag for the stall retry.
      altAudioUrl: pair.altAudioUrl || null,
      altAudioProbeUrl: pair.altAudioUrl || null,
      probeUrl: pair.videoUrl, audioProbeUrl: pair.audioUrl,
      height: pair.height,
      videoEstBytes: estBytesFromBitrate(pair.videoBitrate, durationSeconds),
      audioEstBytes: estBytesFromBitrate(pair.audioBitrate, durationSeconds),
      estBytes: estBytesFromBitrate(pair.videoBitrate + pair.audioBitrate, durationSeconds),
      format: pair.format
    });
    // Proxied twin of the same pair (both itags exist in the
    // response by construction) — direct URLs kept for 400
    // retry. Skipped where the local proxy is broken
    // (darkness, v2.9.67). v2.9.70: the twin leads where
    // the proxy works.
    let proxyPair = null;
    if (base && videoId && localProxy && pair.videoItag && pair.audioItag) {
      // (itag fields come from pickInvidiousVideoPair)
      const videoUrl = `${base}/latest_version?id=${videoId}&itag=${pair.videoItag}&local=true`;
      const audioUrl = `${base}/latest_version?id=${videoId}&itag=${pair.audioItag}&local=true`;
      const altAudioUrl = pair.altAudioItag
        ? `${base}/latest_version?id=${videoId}&itag=${pair.altAudioItag}&local=true`
        : null;
      proxyPair = fastCandidate({
        source: "invidious", label: "Invidious server", kind: "pair", title, instance: base,
        videoUrl, audioUrl,
        altAudioUrl,
        altAudioProbeUrl: altAudioUrl,
        directVideoUrl: pair.videoUrl, directAudioUrl: pair.audioUrl,
        probeUrl: videoUrl, audioProbeUrl: audioUrl,
        height: pair.height,
        videoEstBytes: estBytesFromBitrate(pair.videoBitrate, durationSeconds),
        audioEstBytes: estBytesFromBitrate(pair.audioBitrate, durationSeconds),
        estBytes: estBytesFromBitrate(pair.videoBitrate + pair.audioBitrate, durationSeconds),
        format: pair.format, urlKind: "proxy"
      });
    }
    if (proxyPair) candidates.push(proxyPair, directPair);
    else candidates.push(directPair);
  }
  // v2.9.27 candidate guarantee, kept: an Invidious resolve
  // that returned formats must never yield zero candidates.
  // Last resort is the itag-18 latest_version single — the
  // companion resolves itag 18 fresh from YouTube (the
  // universal muxed itag; the live 400 was itag 22, which
  // is no longer offered unconditionally). Where the local
  // proxy is broken (darkness), the same latest_version
  // URL without local=true redirects to direct googlevideo
  // instead — the verified-working surface.
  if (!candidates.length && base && videoId && hasAnyFormat) {
    const url = localProxy
      ? `${base}/latest_version?id=${videoId}&itag=18&local=true`
      : `${base}/latest_version?id=${videoId}&itag=18`;
    candidates.push(fastCandidate({
      source: "invidious", label: "Invidious server", kind: "single", title, instance: base,
      url, probeUrl: url, height: 360, estBytes: 0, format: "video/mp4",
      urlKind: localProxy ? "proxy" : "direct"
    }));
  }
  return candidates;
}

function buildInnertubeFastCandidates(resolved, clientType) {
  const title = resolved?.title || null;
  const durationSeconds = Number(resolved?.durationSeconds || 0);
  let raw = resolved?.muxed || resolved?.adaptive
    ? pickInnertubeFastCandidates({ muxed: resolved.muxed || [], adaptive: resolved.adaptive || [] })
    : (resolved?.candidates || []);
  // v2.9.27: a successful Innertube resolve always carries the
  // legacy picker's candidates; if the fast picker somehow
  // yields nothing from the same format lists, fall back to
  // those instead of reporting zero candidates.
  if (!raw.length && Array.isArray(resolved?.candidates) && resolved.candidates.length) {
    raw = resolved.candidates.filter((c) => c.kind === "single" || c.kind === "pair");
  }
  return raw.map((c) => {
    if (c.kind === "pair") {
      return fastCandidate({
        source: "innertube", label: "YouTube server", kind: "pair", title, instance: clientType || null,
        videoUrl: c.videoUrl, audioUrl: c.audioUrl,
        probeUrl: c.videoUrl, audioProbeUrl: c.audioUrl,
        height: c.height || 0,
        videoEstBytes: c.videoContentLength || estBytesFromBitrate(c.videoBitrate, durationSeconds),
        audioEstBytes: c.audioContentLength || estBytesFromBitrate(c.audioBitrate, durationSeconds),
        estBytes: (c.videoContentLength || estBytesFromBitrate(c.videoBitrate, durationSeconds)) +
          (c.audioContentLength || estBytesFromBitrate(c.audioBitrate, durationSeconds)),
        format: c.format
      });
    }
    return fastCandidate({
      source: "innertube", label: "YouTube server", kind: "single", title, instance: clientType || null,
      url: c.url, probeUrl: c.url, height: c.height || 0,
      estBytes: c.contentLength || estBytesFromBitrate(c.bitrate, durationSeconds),
      format: c.format
    });
  });
}

function buildYtdlFastCandidates(info) {
  const title = info?.videoDetails?.title || null;
  const durationSeconds = Number(info?.videoDetails?.lengthSeconds || 0);
  const formats = (Array.isArray(info?.formats) ? info.formats : []).filter((f) => f?.url);
  const candidates = [];
  const sizeOf = (f) => Number(f.contentLength || 0) || estBytesFromBitrate((Number(f.bitrate) || 0) * 1000, durationSeconds);
  formats
    .filter((f) => f.hasVideo && f.hasAudio)
    .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))
    .slice(0, 2)
    .forEach((f) => candidates.push(fastCandidate({
      source: "ytdl", label: "YouTube direct", kind: "single", title, instance: null,
      url: f.url, probeUrl: f.url, height: Number(f.height) || 0,
      estBytes: sizeOf(f), format: f.mimeType || "video/mp4"
    })));
  const audios = formats
    .filter((f) => f.hasAudio && !f.hasVideo && /audio\/mp4/i.test(f.mimeType || ""))
    .sort((a, b) => (Number(b.audioBitrate) || 0) - (Number(a.audioBitrate) || 0));
  const bestAudio = audios[0];
  if (bestAudio) {
    const videos = formats
      .filter((f) => f.hasVideo && !f.hasAudio && /video\/mp4/i.test(f.mimeType || ""))
      .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
    const seen = new Set();
    for (const cap of [480, 360, 720]) {
      const v = videos.find((f) => (Number(f.height) || 9999) <= cap);
      if (!v || seen.has(Number(v.height))) continue;
      seen.add(Number(v.height));
      candidates.push(fastCandidate({
        source: "ytdl", label: "YouTube direct", kind: "pair", title, instance: null,
        videoUrl: v.url, audioUrl: bestAudio.url,
        probeUrl: v.url, audioProbeUrl: bestAudio.url,
        height: Number(v.height) || 0,
        videoEstBytes: sizeOf(v), audioEstBytes: sizeOf(bestAudio),
        estBytes: sizeOf(v) + sizeOf(bestAudio),
        format: `video/mp4 ${v.height || "?"}p + audio (muxed)`
      }));
    }
  }
  return candidates;
}

// v2.9.69: a Cobalt tunnel URL is only a candidate once
// it actually delivers bytes — the VM evidence had a
// tunnel that returned 0 bytes, and counting it burned a
// probe/open slot on a dead URL. Open the tunnel under
// the 4s open cap and require >0 bytes inside the cap;
// an empty tunnel fails as tunnel-empty and the resolver
// falls through to the next instance/source.
const COBALT_TUNNEL_VERIFY_MS = 4000;

// A fetchJson test seam owns the network; without a
// fetchImpl seam beside it, a tunnel verify would escape
// to the real network from inside a test — skip it there
// (same seam rule as instance discovery).
function cobaltVerifyEnabled(deps = {}) {
  if (deps.skipCobaltTunnelVerify) return false;
  if (deps.fetchJson && !deps.fetchImpl) return false;
  return true;
}

async function verifyCobaltTunnel(url, deps = {}) {
  const capMs = deps.cobaltTunnelVerifyMs ?? COBALT_TUNNEL_VERIFY_MS;
  const controller = new AbortController();
  const link = linkAbort(controller, deps.signal);
  const timer = setTimeout(() => controller.abort(new Error("Cobalt tunnel verify timeout")), capMs);
  try {
    const res = await mediaFetch(url, {
      headers: browserHeaders(url),
      redirect: "follow",
      signal: controller.signal
    }, deps);
    if (!res.ok) throw httpError(res.status, "Cobalt tunnel");
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      try {
        const { done, value } = await withTimeout(reader.read(), capMs, "Cobalt tunnel verify", controller.signal);
        if (done || !value || value.length === 0) throw new Error("Cobalt tunnel empty");
      } finally {
        try { await reader.cancel(); } catch (_) {}
      }
      return true;
    }
    const buf = Buffer.from(await withTimeout(res.arrayBuffer(), capMs, "Cobalt tunnel verify", controller.signal));
    if (!buf.length) throw new Error("Cobalt tunnel empty");
    return true;
  } finally {
    clearTimeout(timer);
    link.unlink();
  }
}

// Cobalt tunnel resolve (no download): the tunnel URL becomes
// a probe-able single candidate at the requested quality.
async function cobaltResolveTunnel(base, videoId, quality, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  // v2.9.71: POST + tunnel verify share ONE deadline —
  // the verify used to re-arm a fresh 4s cap on top of
  // the POST's clock, so a slow POST plus a silent
  // tunnel stacked past the per-resolver cap.
  const deadlineAt = deps.resolverDeadlineAt
    ?? (Date.now() + (deps.cobaltResolveTimeoutMs ?? COBALT_RESOLVE_MS.video));
  const data = await getJson(`${base}/`, {
    method: "POST",
    body: cobaltPayload(videoId, "video", quality),
    headers: { "Content-Type": "application/json" },
    timeoutMs: deps.cobaltResolveTimeoutMs ?? COBALT_RESOLVE_MS.video,
    deadlineAt,
    signal: deps.signal
  });
  let url = data?.url || null;
  if (!url && Array.isArray(data?.picker)) url = data.picker.find((p) => p?.url)?.url || null;
  if (!url) throw new Error(data?.error?.code || "API did not return a download link");
  if (cobaltVerifyEnabled(deps)) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw timeoutError("Cobalt resolve");
    await verifyCobaltTunnel(url, {
      ...deps,
      cobaltTunnelVerifyMs: Math.min(
        deps.cobaltTunnelVerifyMs ?? COBALT_TUNNEL_VERIFY_MS,
        remainingMs
      )
    });
  }
  const title = data.filename ? String(data.filename).replace(/\.[^.]+$/, "") : null;
  return { url, title };
}

// Resolve candidates under hard speed budgets (v2.9.48):
// per-resolver 3s abort, total resolve budget 6s, and the
// moment ONE usable candidate exists the resolve finishes
// after a short grace (150ms for piped/cobalt/invidious,
// 1200ms for lower-priority sources so a piped answer still
// in flight can join) — pending resolvers are aborted, never
// awaited. yt-dlp is the last resort: it only launches when
// nothing else produced candidates within 1s (or every
// primary settled empty), with a 5s cap inside the budget.
// Live Singapore evidence behind this: resolvers hanging to
// ~42s network timeouts while piped cmf.sh answered in 4.7s.
async function resolveFastCandidates(videoId, deps = {}) {
  if (deps.fastResolveCandidates) return deps.fastResolveCandidates(videoId, deps);
  // v2.9.70: one cooldown-skip log set per resolve round.
  deps = { ...deps, cooldownSkipSeen: deps.cooldownSkipSeen || new Set() };
  const log = deps.log || (() => {});
  const getJson = deps.fetchJson || fetchJson;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const round = deps.resolveRound === 2 ? 2 : 1;
  const budgetMs = round === 2
    ? (deps.round2ResolveBudgetMs ?? ROUND2_RESOLVE_BUDGET_MS)
    : (deps.fastResolveDeadlineMs ?? RESOLVE_BUDGET_MS);
  const perResolverMs = round === 2
    ? (deps.round2PerResolverTimeoutMs ?? ROUND2_PER_RESOLVER_TIMEOUT_MS)
    : (deps.perResolverTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS);
  // v2.9.79: piped leads round 1 with a 6000ms cap
  // (scaled down by small test budgets); the other
  // resolvers stagger behind it. The all-403 round 2
  // gives cobalt 10000ms.
  const pipedCapMs = round === 1
    ? Math.min(deps.pipedResolveTimeoutMs ?? PIPED_RESOLVE_TIMEOUT_MS, budgetMs, perResolverMs * 2)
    : perResolverMs;
  const cobaltCapMs = deps.all403Round2
    ? (deps.cobalt403TimeoutMs ?? COBALT_403_ROUND2_TIMEOUT_MS)
    : perResolverMs;
  const staggerMs = round === 1
    ? (deps.resolverStaggerMs ?? Math.min(RESOLVER_STAGGER_MS, perResolverMs, Math.floor(budgetMs / 3)))
    : 0;
  const ytdlpTimeoutMs = round === 2
    ? (deps.round2YtDlpResolveTimeoutMs ?? ROUND2_YTDLP_RESOLVE_TIMEOUT_MS)
    : (deps.ytDlpResolveTimeoutMs ?? YTDLP_RESOLVE_TIMEOUT_MS);
  const ytdlpDelayMs = round === 2 ? 0 : (deps.ytDlpResolveDelayMs ?? YTDLP_RESOLVE_DELAY_MS);
  const instanceSlices = round === 2
    ? { piped: deps.round2PipedSlice ?? 6, invidious: deps.round2InvidiousSlice ?? 4, cobalt: deps.round2CobaltSlice ?? 3 }
    : { piped: 3, invidious: 2, cobalt: 2 };
  const graceMs = deps.firstCandidateGraceMs ?? FIRST_CANDIDATE_GRACE_MS;
  const lowGraceMs = deps.lowPriorityGraceMs ?? LOW_PRIORITY_GRACE_MS;
  const resolveStartedAt = Date.now();
  const streamCandidates = (batch) => {
    if (typeof deps.onFastCandidates === "function" && batch?.length) {
      try { deps.onFastCandidates(batch); } catch (_) {}
    }
  };
  const instanceResolver = (source, instances, buildCandidates, pathFor) => async (rdeps) => {
    const { candidates } = await raceInstances(source, instances, async (base, signal) => {
      const startedAt = Date.now();
      try {
        // v2.9.65: piped round-2 per-instance cap 4s — cmf
        // answered search in ~2.3s live while its resolve
        // timed out at the generic 8s round-2 clock; a
        // tighter per-instance cap lets the race move on.
        const instanceTimeoutMs = source === "piped" && round === 2
          ? (rdeps.round2PipedTimeoutMs ?? 4000)
          : source === "piped" && round === 1
            ? pipedCapMs
            : (rdeps.resolveTimeoutMs ?? perResolverMs);
        const data = await getJson(pathFor(base), {
          timeoutMs: instanceTimeoutMs,
          // v2.9.71: instance retries share the resolver
          // deadline instead of re-arming per attempt.
          deadlineAt: rdeps.resolverDeadlineAt,
          signal: signal || rdeps.signal
        });
        const candidates = buildCandidates(data, base);
        log(`[ZK FastVideo] resolver round=${round} ${source} instance=${base} ok candidates=${candidates.length} ms=${Date.now() - startedAt}`);
        if (!candidates.length) throw new Error("No suitable format found");
        streamCandidates(candidates);
        return { candidates };
      } catch (err) {
        log(`[ZK FastVideo] resolver round=${round} ${source} instance=${base} FAIL ms=${Date.now() - startedAt} reason=${shortReason(err)} ${failSuffix(err, hostOfUrl(base))}`);
        throw err;
      }
    }, rdeps);
    return candidates;
  };
  const resolvers = [
    {
      id: "piped", label: "Piped server",
      run: (rdeps) => instanceResolver(
        "piped",
        orderInstances("piped", pipedStreamPool(rdeps), rdeps).slice(0, instanceSlices.piped),
        (data, base) => buildPipedFastCandidates(data, base),
        (base) => `${base}/streams/${videoId}`
      )(rdeps)
    },
    {
      id: "cobalt", label: "Cobalt server",
      run: async (rdeps) => {
        const instances = orderInstances("cobalt", instancePool("cobalt", rdeps), rdeps).slice(0, instanceSlices.cobalt);
        const startedAt = Date.now();
        // v2.9.62: round 2 collects tunnels from up to 3
        // instances, 360p first (smaller file, SG egress).
        const wantCandidates = round === 2 ? 3 : 1;
        const qualities = round === 2 ? ["360", "480"] : ["480"];
        const collected = [];
        let lastErr;
        for (const base of instances) {
          if (collected.length >= wantCandidates) break;
          const remaining = remainingBudget(startedAt, cobaltCapMs);
          if (remaining <= 0) break;
          const quality = qualities[Math.min(collected.length, qualities.length - 1)];
          try {
            const { url, title } = await cobaltResolveTunnel(base, videoId, quality, {
              ...rdeps,
              cobaltResolveTimeoutMs: Math.min(rdeps.cobaltResolveTimeoutMs ?? cobaltCapMs, remaining),
              // v2.9.71: every instance + verify shares the
              // resolver's one deadline.
              resolverDeadlineAt: startedAt + cobaltCapMs
            });
            recordInstanceResult("cobalt", base, true, Date.now() - startedAt, rdeps);
            collected.push(fastCandidate({
              source: "cobalt", label: "Cobalt server", kind: "single", title, instance: base,
              url, probeUrl: url, height: Number(quality), estBytes: 0, format: "video/mp4", urlKind: "proxy"
            }));
          } catch (err) {
            lastErr = err;
            if (!rdeps.signal?.aborted) recordInstanceResult("cobalt", base, false, Date.now() - startedAt, rdeps, err);
          }
        }
        if (collected.length) return collected;
        throw lastErr || new Error("Cobalt download failed");
      }
    },
    {
      id: "invidious", label: "Invidious server",
      run: (rdeps) => instanceResolver(
        "invidious",
        orderInstances("invidious", instancePool("invidious", rdeps), rdeps).slice(0, instanceSlices.invidious),
        (data, base) => buildInvidiousFastCandidates(data, base, videoId),
        (base) => `${base}/api/v1/videos/${videoId}?fields=title,lengthSeconds,adaptiveFormats,formatStreams`
      )(rdeps)
    },
    {
      id: "innertube", label: "YouTube server",
      run: async (rdeps) => {
        if (rdeps.innertubeResolve) {
          const resolved = await withTimeout(
            rdeps.innertubeResolve(videoId, "video"),
            rdeps.innertubeResolveTimeoutMs ?? perResolverMs,
            "Innertube resolve",
            rdeps.signal
          );
          const candidates = buildInnertubeFastCandidates(resolved, null);
          if (!candidates.length) throw new Error("No suitable format found");
          return candidates;
        }
        if (round === 2) {
          // Round 2: race the client rotation in parallel,
          // 4s each — one surface answering is enough.
          const clients = rdeps.round2InnertubeClients || ROUND2_INNERTUBE_CLIENTS;
          const clientMs = rdeps.round2InnertubeClientMs ?? ROUND2_INNERTUBE_CLIENT_MS;
          const errors = [];
          const attempts = clients.map((clientType) => {
            const clientStartedAt = Date.now();
            return withAbortTimeout(
              (signal) => innertubeResolveClient(clientType, videoId, "video", { ...rdeps, signal, innertubeClientTimeoutMs: clientMs, innertubeInfoTimeoutMs: clientMs }),
              clientMs,
              `Innertube ${clientType} resolve`,
              rdeps.signal
            ).then((resolved) => {
              const candidates = buildInnertubeFastCandidates(resolved, clientType);
              if (!candidates.length) throw new Error("No suitable format found");
              return candidates;
            }).catch((err) => {
              errors.push(err);
              log(`[ZK FastVideo] resolver round=${round} innertube client=${clientType} FAIL ms=${Date.now() - clientStartedAt} reason=${shortReason(err)} ${failSuffix(err, "www.youtube.com")}`);
              throw err;
            });
          });
          try {
            return await Promise.any(attempts);
          } catch (_) {
            throw errors[errors.length - 1] || new Error("Innertube resolve failed");
          }
        }
        const clients = (rdeps.innertubeClients || INNERTUBE_CLIENTS).slice(0, 2);
        const startedAt = Date.now();
        let lastErr;
        for (const clientType of clients) {
          const remaining = remainingBudget(startedAt, rdeps.innertubeResolveTimeoutMs ?? perResolverMs);
          if (remaining <= 0) break;
          const clientStartedAt = Date.now();
          try {
            const resolved = await withAbortTimeout(
              (signal) => innertubeResolveClient(clientType, videoId, "video", { ...rdeps, signal, innertubeClientTimeoutMs: remaining, innertubeInfoTimeoutMs: remaining }),
              remaining,
              `Innertube ${clientType} resolve`,
              rdeps.signal
            );
            const candidates = buildInnertubeFastCandidates(resolved, clientType);
            if (!candidates.length) throw new Error("No suitable format found");
            return candidates;
          } catch (err) {
            lastErr = err;
            log(`[ZK FastVideo] resolver round=${round} innertube client=${clientType} FAIL ms=${Date.now() - clientStartedAt} reason=${shortReason(err)} ${failSuffix(err, "www.youtube.com")}`);
          }
        }
        throw lastErr || new Error("Innertube resolve failed");
      }
    },
    {
      id: "ytdl", label: "YouTube direct",
      run: async (rdeps) => {
        const ytdl = rdeps.ytdlImpl || require("@distube/ytdl-core");
        const info = await withAbortTimeout(
          (signal) => fetchYtdlInfo(ytdl, videoId, { ...rdeps, signal, infoTimeoutMs: rdeps.infoTimeoutMs ?? perResolverMs, ytdlInfoBudgetMs: perResolverMs }),
          perResolverMs,
          "ytdl resolve",
          rdeps.signal
        );
        const candidates = buildYtdlFastCandidates(info);
        if (!candidates.length) throw new Error("No suitable format found");
        return candidates;
      }
    },
    {
      id: "api", label: "Video server (MP4 API)",
      run: async (rdeps) => {
        const resolveApi = rdeps.resolveApi || ((url, t) => downloadViaApi(url, t, { attempts: 1, timeoutMs: perResolverMs, signal: rdeps.signal }));
        const apiResult = await withTimeout(resolveApi(videoUrl, "video"), perResolverMs, "API resolve", rdeps.signal);
        if (!apiResult?.downloadUrl) throw new Error("API did not return a download link");
        return [fastCandidate({
          source: "api", label: "Video server (MP4 API)", kind: "single", title: apiResult.title || null, instance: null,
          url: apiResult.downloadUrl, probeUrl: apiResult.downloadUrl, height: 0, estBytes: 0, format: "video/mp4"
        })];
      }
    },
    {
      id: "ytdlp", label: "YouTube (yt-dlp)",
      run: async (rdeps) => {
        // v2.9.69: the dump child dies at the per-resolver
        // cap (round 2: 8s) and never past the round
        // budget remainder.
        const dumpBudgetMs = Math.min(ytdlpTimeoutMs, perResolverMs, remainingBudget(resolveStartedAt, budgetMs));
        const dump = round === 2
          ? await ytDlpDumpWithClients(videoId, rdeps, rdeps.round2YtDlpClients || ROUND2_YTDLP_CLIENTS, dumpBudgetMs)
          : await ytDlpDump(videoId, { ...rdeps, ytDlpDumpTimeoutMs: dumpBudgetMs });
        const { title, candidates } = buildYtDlpFastCandidates(dump);
        if (!candidates.length) throw new Error("No suitable format found");
        return candidates.map((c) => fastCandidate({
          source: "ytdlp", label: "YouTube (yt-dlp)", kind: "ytdlp", title, instance: null,
          formatSelector: c.formatSelector, probeUrl: c.probeUrl, audioProbeUrl: c.audioProbeUrl || null,
          height: c.height, estBytes: c.estBytes, format: c.format
        }));
      }
    }
  ];

  const ytdlpIdx = resolvers.findIndex((r) => r.id === "ytdlp");
  const pipedIdx = resolvers.findIndex((r) => r.id === "piped");
  const budgetController = new AbortController();
  const budgetLink = linkAbort(budgetController, deps.signal);
  // v2.9.69: hard round settle. Results/launched live
  // outside the promise so the outer hard cap can settle
  // the round at budget+500ms from the current snapshot
  // even if a resolver ignores every abort signal; the
  // budget timer is ref'd so it fires on a quiet loop.
  const roundResults = new Array(resolvers.length).fill(null);
  const roundLaunched = new Set();
  const settled = await withHardCap(new Promise((resolve) => {
    const results = roundResults;
    const launched = roundLaunched;
    let finished = false;
    let graceTimer = null;
    let ytdlpTimer = null;
    let finishAt = null;
    const okCount = () => results.reduce((n, r) => n + (r?.ok ? r.candidates.length : 0), 0);
    // v2.9.79: round-1 resolvers other than piped launch
    // after a stagger; stagger-pending resolvers count
    // as deadline-aborted when the round settles.
    const launchPending = new Set();
    const budgetTimer = setTimeout(() => finish(true), budgetMs);
    function finish(force = false) {
      if (finished) return;
      // v2.9.79: round 1 never settles before piped
      // settles or hits its 6000ms cap — the Ohio
      // 16:06 round grace-settled at 2198ms and aborted
      // piped at 1889ms, then every direct attempt
      // 403'd. Postpone and re-check at the cap.
      if (!force && round === 1 && launched.has(pipedIdx) && !results[pipedIdx]) {
        const pipedRemainingMs = resolveStartedAt + pipedCapMs - Date.now();
        if (pipedRemainingMs > 0) {
          if (graceTimer) clearTimeout(graceTimer);
          graceTimer = setTimeout(finish, pipedRemainingMs);
          if (graceTimer.unref) graceTimer.unref();
          return;
        }
      }
      finished = true;
      clearTimeout(budgetTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (ytdlpTimer) clearTimeout(ytdlpTimer);
      const abortedIdx = [
        ...[...launched].filter((j) => !results[j]),
        ...launchPending
      ];
      const abortedResolvers = abortedIdx.length;
      // v2.9.61: name the resolvers the deadline cut off, so
      // a slow round is diagnosable from one log line.
      if (abortedResolvers) {
        log(`[ZK FastVideo] resolve deadline round=${round} aborted=${abortedIdx.map((j) => resolvers[j].id).join(",")} resolveMs=${Date.now() - resolveStartedAt}`);
      }
      budgetController.abort(timeoutError("Fast resolve budget"));
      budgetLink.unlink();
      resolve({ results: results.slice(), launched: new Set(launched), abortedResolvers });
    }
    function scheduleGrace(priority) {
      const target = Date.now() + (priority <= 2 ? graceMs : lowGraceMs);
      if (finishAt !== null && target >= finishAt) return;
      finishAt = target;
      if (graceTimer) clearTimeout(graceTimer);
      graceTimer = setTimeout(finish, Math.max(0, target - Date.now()));
      if (graceTimer.unref) graceTimer.unref();
    }
    function launch(i) {
      if (finished || launched.has(i)) return;
      launchPending.delete(i);
      launched.add(i);
      const resolver = resolvers[i];
      const startedAt = Date.now();
      const timeoutMs = resolver.id === "ytdlp"
        ? Math.min(ytdlpTimeoutMs, perResolverMs, remainingBudget(resolveStartedAt, budgetMs))
        : resolver.id === "piped" && round === 1
          ? pipedCapMs
          : resolver.id === "cobalt"
            ? cobaltCapMs
            : perResolverMs;
      // v2.9.75: hard cap race (see sing round) — the
      // resolver FAIL line lands at timeoutMs+250 even
      // when the resolver ignores its abort signal.
      withHardCap(withAbortTimeout((signal) => resolver.run({ ...deps, signal, resolverDeadlineAt: startedAt + timeoutMs }), timeoutMs, `${resolver.id} resolve`, budgetController.signal), timeoutMs + 250, `${resolver.id} resolve`)
        .then((candidates) => {
          results[i] = { ok: true, candidates };
          if (finished) return;
          log(`[ZK FastVideo] resolver round=${round} ${resolver.id} ok candidates=${candidates.length} ms=${Date.now() - startedAt}`);
          streamCandidates(candidates);
          if (candidates.length) scheduleGrace(RESOLVER_PRIORITY[resolver.id] ?? 9);
        })
        .catch((err) => {
          results[i] = { ok: false, err };
          if (finished) return;
          log(`[ZK FastVideo] resolver round=${round} ${resolver.id} FAIL ms=${Date.now() - startedAt} reason=${shortReason(err)} ${failSuffix(err, resolverDnsHost(resolver.id, deps))}`);
        })
        .finally(() => {
          if (finished) return;
          const allLaunchedSettled = [...launched].every((j) => results[j]);
          if (!allLaunchedSettled) return;
          // v2.9.79: stagger-pending resolvers have not
          // launched yet — a fast piped failure must not
          // settle the round before they get their turn.
          if (okCount() === 0 && launchPending.size > 0) return;
          if (okCount() === 0 && !launched.has(ytdlpIdx)) {
            launch(ytdlpIdx);
            return;
          }
          finish();
        });
    }
    resolvers.forEach((resolver, i) => {
      // Round 2 launches yt-dlp with everyone else: round 1
      // already proved the fast sources are down.
      if (resolver.id === "ytdlp" && round !== 2) return;
      // v2.9.79: piped starts first; the rest stagger
      // +1000ms behind it in round 1.
      if (round === 1 && resolver.id !== "piped" && staggerMs > 0) {
        launchPending.add(i);
        const staggerTimer = setTimeout(() => launch(i), staggerMs);
        if (staggerTimer.unref) staggerTimer.unref();
        return;
      }
      launch(i);
    });
    ytdlpTimer = setTimeout(() => {
      if (okCount() === 0) launch(ytdlpIdx);
    }, ytdlpDelayMs);
    if (ytdlpTimer.unref) ytdlpTimer.unref();
  }), budgetMs + 500, `Fast resolve round ${round}`).catch(() => {
    // Hard cap fired: settle from the snapshot — pending
    // resolvers count as aborted, never awaited.
    const abortedIdx = [...roundLaunched].filter((j) => !roundResults[j]);
    if (abortedIdx.length) {
      log(`[ZK FastVideo] resolve deadline round=${round} aborted=${abortedIdx.map((j) => resolvers[j].id).join(",")} resolveMs=${Date.now() - resolveStartedAt}`);
    }
    budgetController.abort(timeoutError("Fast resolve budget"));
    budgetLink.unlink();
    return { results: roundResults.slice(), launched: new Set(roundLaunched), abortedResolvers: abortedIdx.length };
  });

  const candidates = [];
  const failures = [];
  const seen = new Set();
  settled.results.forEach((result, i) => {
    const resolver = resolvers[i];
    if (!settled.launched.has(i)) return; // yt-dlp skipped: candidates already existed
    if (!result) {
      failures.push({ source: resolver.id, label: resolver.label, reason: shortReason(timeoutError("Fast resolve")) });
      return;
    }
    if (!result.ok) {
      failures.push({ source: resolver.id, label: resolver.label, reason: shortReason(result.err) });
      return;
    }
    for (const candidate of result.candidates) {
      if (!candidate.probeUrl || seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      candidates.push(candidate);
    }
  });
  const resolveMs = Date.now() - resolveStartedAt;
  log(`[ZK FastVideo] resolve budget round=${round} resolveBudgetMs=${budgetMs} perResolverMs=${perResolverMs} abortedResolvers=${settled.abortedResolvers} resolveMs=${resolveMs}`);
  log(`[ZK FastVideo] resolve done round=${round} candidates=${candidates.length} failures=${failures.map((f) => `${f.source}:${f.reason}`).join("; ") || "none"} resolveMs=${resolveMs} abortedResolvers=${settled.abortedResolvers}`);

  // First-candidate order: resolver priority (piped first),
  // then 480p band, then smallest estimated file.
  const band = (c) => (c.height === 480 ? 0 : c.height > 0 && c.height <= 360 ? 1 : c.height > 480 ? 3 : 2);
  candidates.sort((a, b) =>
    (RESOLVER_PRIORITY[a.source] ?? 9) - (RESOLVER_PRIORITY[b.source] ?? 9) ||
    band(a) - band(b) ||
    (a.estBytes || Infinity) - (b.estBytes || Infinity));
  return {
    candidates: candidates.slice(0, deps.fastMaxCandidates ?? FAST_MAX_CANDIDATES),
    failures,
    abortedResolvers: settled.abortedResolvers,
    resolveBudgetMs: budgetMs,
    resolveMs,
    round
  };
}

// Rank probed candidates by effective time (download ETA +
// Messenger-send estimate + mux penalty). Rules (v2.9.22):
// - >480p is eligible only at ≥3MB/s probe throughput.
// - If any ≤12MB candidate lands within 30s, the pool is
//   restricted to those (small file = fast download AND fast
//   send; the user asked for speed over resolution).
// - If even the best ETA exceeds 60s, drop to 360p muxed
//   singles when available.
function isPipedProxyCandidate(candidate) {
  const kind = candidate?.urlKind || urlKindOf(candidate?.probeUrl || candidate?.url || candidate?.videoUrl || "", candidate?.source);
  return candidate?.source === "piped" && kind === "proxy";
}

// v2.9.72 size discipline, applied to ranked AND
// unprobed/rest attempts so a 720p or >15MB candidate
// can never re-enter ahead of a smaller <=480p one.
function applySizeDiscipline(candidates, opts = {}) {
  let pool = [...(candidates || [])];
  const preferBytes = opts.sizePreferBytes ?? FAST_SIZE_PREFER_BYTES;
  if (pool.some((c) => c.height > 0 && c.height <= 480)) {
    pool = pool.filter((c) => !(c.height > 480));
  }
  if (pool.some((c) => c.estBytes > 0 && c.estBytes <= preferBytes)) {
    pool = pool.filter((c) => !(c.estBytes > preferBytes));
  } else if (pool.some((c) => c.estBytes > preferBytes)) {
    // Only big candidates: smallest <=480p first.
    const bandOf = (c) => (c.height > 0 && c.height <= 480 ? 0 : c.height > 480 ? 2 : 1);
    pool.sort((a, b) => bandOf(a) - bandOf(b) || (a.estBytes || Infinity) - (b.estBytes || Infinity));
  }
  return pool;
}

function rankFastCandidates(candidates, opts = {}) {
  const MB = 1048576;
  const uploadMbps = opts.uploadMbps ?? FAST_UPLOAD_MBPS;
  const hdMinMbps = opts.hdMinMbps ?? FAST_HD_MIN_MBPS;
  const sizeTarget = opts.sizeTargetBytes ?? FAST_SIZE_TARGET_BYTES;
  const scored = (candidates || [])
    .filter((c) => c.probe?.ok)
    .map((c) => {
      const mbps = c.probe.mbps || 0;
      const est = c.estBytes || 0;
      // Probe-skipped piped-proxy: assume a healthy pipe
      // for ETA so size (send time) decides the order.
      const etaSec = mbps > 0 && est > 0 ? est / (mbps * MB)
        : c.probe.skipped && est > 0 ? est / (2 * MB)
        : 20;
      const effectiveSec =
        etaSec +
        (est > 0 ? est / (uploadMbps * MB) : 0) +
        (c.kind === "pair" ? 1.5 : 0) +
        (c.kind === "ytdlp" ? 1 : 0);
      return { ...c, etaSec, effectiveSec };
    });
  let pool = applySizeDiscipline(scored, opts);
  if (!pool.length) return [];
  const small = pool.filter((c) => c.estBytes > 0 && c.estBytes <= sizeTarget && c.etaSec <= 30);
  if (small.length) pool = small;
  const preferBytes = opts.sizePreferBytes ?? FAST_SIZE_PREFER_BYTES;
  if (!pool.some((c) => c.estBytes > 0 && c.estBytes <= preferBytes) && pool.some((c) => c.estBytes > preferBytes)) {
    pool = applySizeDiscipline(pool, opts);
  } else {
    pool.sort((a, b) => a.effectiveSec - b.effectiveSec);
  }
  if (pool[0].etaSec > 60) {
    const mux360 = pool.filter((c) => c.kind === "single" && c.height > 0 && c.height <= 360);
    if (mux360.length) pool = mux360;
  }
  return pool;
}

// v2.9.22: async ffprobe validation for fast-path videos.
// Runs as a child process (never blocks the event loop) and
// confirms a real video stream + dimensions; returns null
// when ffprobe is unavailable so hosts without it keep the
// head-sniff validation. Also feeds the winner size/height
// log line.
async function ffprobeVideo(dest, deps = {}) {
  if (deps.ffprobeImpl) return deps.ffprobeImpl(dest);
  const { execFile } = require("child_process");
  return new Promise((resolve) => {
    execFile(
      deps.ffprobeBin || "ffprobe",
      ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height", "-show_entries", "format=duration,size", "-of", "json", dest],
      { timeout: deps.ffprobeTimeoutMs ?? 3000 },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const data = JSON.parse(String(stdout || "{}"));
          const video = (data.streams || []).find((s) => s.codec_type === "video");
          if (!video) return resolve(null);
          resolve({
            codec: video.codec_name || null,
            width: Number(video.width) || 0,
            height: Number(video.height) || 0,
            durationSeconds: Number(data.format?.duration) || 0,
            sizeBytes: Number(data.format?.size) || 0
          });
        } catch (_) {
          resolve(null);
        }
      }
    );
  });
}

// Download the winning candidate (single / pair / yt-dlp).
// v2.9.65: a proxied candidate that the proxy rejects with
// HTTP 400 (Invidious companion: itag absent / verify check;
// pipedproxy: stale host param) retries ONCE on the same
// candidate's direct URL inside the same attempt deadline,
// instead of burning the attempt. The proxy status is
// logged so the next live run shows which shape failed.
function fastDirectVariant(candidate) {
  if (candidate.kind === "pair") {
    if (!candidate.directVideoUrl && !candidate.directAudioUrl) return null;
    return {
      ...candidate,
      videoUrl: candidate.directVideoUrl || candidate.videoUrl,
      audioUrl: candidate.directAudioUrl || candidate.audioUrl,
      probeUrl: candidate.directVideoUrl || candidate.probeUrl,
      audioProbeUrl: candidate.directAudioUrl || candidate.audioProbeUrl,
      urlKind: "direct",
      probe: undefined
    };
  }
  if (!candidate.directUrl) return null;
  return {
    ...candidate,
    url: candidate.directUrl,
    probeUrl: candidate.directUrl,
    urlKind: "direct",
    probe: undefined
  };
}

async function downloadFastCandidate(candidate, videoId, dest, deps = {}, ctx = {}) {
  try {
    return await downloadFastCandidateInner(candidate, videoId, dest, deps, ctx);
  } catch (err) {
    const status = errorStatus(err);
    // v2.9.71: a proxy 403 (Ohio live: 720p pipedproxy
    // attempts 1-3 all 403) retries the direct URL in
    // the same attempt, exactly like the HTTP 400 shape
    // — the direct googlevideo URL is a different
    // surface and often serves where the proxy refuses.
    // v2.9.79: in a proxy-only round (piped yielded
    // proxy candidates, or the all-403 round 2) the
    // direct surface is never attempted — Ohio direct
    // googlevideo 403s; the next proxy candidate is
    // the retry.
    const direct = (status === 400 || status === 403) && candidate.urlKind === "proxy" && !ctx._directRetried && !ctx.noDirectRetry
      ? fastDirectVariant(candidate)
      : null;
    if (!direct) throw err;
    const log = ctx.log || deps.log || ((line) => console.log(line));
    log(`[ZK FastVideo] proxy HTTP ${status} source=${candidate.source} kind=${candidate.kind} height=${candidate.height || "?"} retrying direct`);
    return downloadFastCandidateInner(direct, videoId, dest, deps, { ...ctx, _directRetried: true });
  }
}

async function downloadFastCandidateInner(candidate, videoId, dest, deps = {}, ctx = {}) {
  if (candidate.download) return candidate.download(dest, ctx);
  const validate = deps.validateFile || validateMediaFile;
  const rangeDownload = deps.downloadRangeParallel || downloadRangeParallel;
  const deadlineMs = ctx.deadlineMs ?? 20000;
  const attemptStartedAt = Date.now();
  if (candidate.kind === "ytdlp") {
    // v2.9.22: yt-dlp's EJS challenge solving is CPU-heavy in
    // its node subprocess; run it through the heavy queue so
    // it never stacks with a collage render / ffmpeg mux on
    // the 0.5-CPU host (live watchdog: 12-20s loop blocks).
    const result = await withTimeout(zkHeavy.runHeavy("yt-dlp", () => ytDlpAttempt(videoId, "video", dest, {
      ...deps,
      signal: ctx.signal || deps.signal,
      ytDlpCollapseWatch: ctx.allowCollapse === false
        ? undefined
        : deps.ytDlpCollapseWatch || {
          minMbps: Math.max(0.08, Math.min(FAST_COLLAPSE_MIN_MBPS, (candidate.probe?.mbps || FAST_COLLAPSE_MIN_MBPS) * 0.4)),
          windowMs: FAST_COLLAPSE_WINDOW_MS,
          graceMs: ctx.stallCheckMs ?? STALL_CHECK_MS,
          stallCheckMs: ctx.stallCheckMs ?? STALL_CHECK_MS,
          stallMinRatio: ctx.stallMinRatio ?? STALL_MIN_RATIO,
          totalBytes: candidate.estBytes || candidate.probe?.totalBytes || 0
        }
    }, {
      client: candidate.client ?? null,
      timeoutMs: deadlineMs,
      height: candidate.height || 480,
      formatSelector: candidate.formatSelector || null
    })), deadlineMs, "yt-dlp download", ctx.signal || deps.signal);
    return { title: result.title || candidate.title, format: candidate.format || result.format, instance: candidate.instance || null };
  }
  if (candidate.kind === "pair") {
    const videoDest = `${dest}.vpart`;
    const audioDest = `${dest}.apart`;
    const collapseOpts = ctx.allowCollapse === false
      ? { collapseMinMbps: 0, stallCheckMs: 0 }
      : { probeMbps: candidate.probe?.mbps || 0, stallCheckMs: ctx.stallCheckMs ?? STALL_CHECK_MS, stallMinRatio: ctx.stallMinRatio ?? STALL_MIN_RATIO };
    try {
      // v2.9.70: the audio part retries the next-best
      // itag once on a stall/timeout (per-itag cmf
      // stalls); the video part is untouched.
      const downloadAudioPart = async () => {
        try {
          await rangeDownload(candidate.audioUrl, audioDest, MAX_AUDIO_SIZE, deps, {
            firstChunk: candidate.probe?.audioFirstChunk || null,
            totalBytes: candidate.probe?.audioTotalBytes || 0,
            rangeSupported: candidate.probe?.audioRangeSupported,
            concurrency: 4,
            deadlineMs,
            signal: ctx.signal,
            ...(ctx.dispatcher ? { dispatcher: ctx.dispatcher } : {}),
            collapseMinMbps: 0, stallCheckMs: 0 // audio is small; never stall-kill the pair over it
          });
        } catch (audioErr) {
          if (!candidate.altAudioUrl || candidate.altAudioUrl === candidate.audioUrl) throw audioErr;
          if (!/timeout|abort|stall/i.test(String(audioErr?.message || audioErr))) throw audioErr;
          await fs.remove(audioDest).catch(() => {});
          await rangeDownload(candidate.altAudioUrl, audioDest, MAX_AUDIO_SIZE, deps, {
            firstChunk: null,
            totalBytes: 0,
            concurrency: 4,
            deadlineMs: Math.max(3000, remainingBudget(attemptStartedAt, deadlineMs)),
            signal: ctx.signal,
            ...(ctx.dispatcher ? { dispatcher: ctx.dispatcher } : {}),
            collapseMinMbps: 0, stallCheckMs: 0
          });
        }
      };
      await Promise.all([
        rangeDownload(candidate.videoUrl, videoDest, MAX_VIDEO_SIZE, deps, {
          firstChunk: candidate.probe?.firstChunk || null,
          totalBytes: candidate.probe?.videoTotalBytes || 0,
          rangeSupported: candidate.probe?.rangeSupported,
          deadlineMs,
          signal: ctx.signal,
          ...(ctx.dispatcher ? { dispatcher: ctx.dispatcher } : {}),
          ...collapseOpts
        }),
        downloadAudioPart()
      ]);
      await validate(videoDest);
      await validate(audioDest);
      const mux = deps.muxAudioVideo || muxAudioVideo;
      // v2.9.61: the mux draws from the attempt's remaining
      // budget — its heavy-queue wait + ffmpeg run used to
      // sit outside the attempt deadline (20s mux clock on
      // top of a 20s download deadline).
      const muxRemainingMs = Math.max(1000, remainingBudget(attemptStartedAt, deadlineMs));
      await withTimeout(
        mux(videoDest, audioDest, dest, { ...deps, muxTimeoutMs: Math.min(deps.muxTimeoutMs ?? 20000, muxRemainingMs) }),
        muxRemainingMs,
        "ffmpeg mux",
        ctx.signal || deps.signal
      );
      await validate(dest);
      return { title: candidate.title, format: candidate.format, instance: candidate.instance || null };
    } catch (err) {
      await fs.remove(dest).catch(() => {});
      throw err;
    } finally {
      await fs.remove(videoDest).catch(() => {});
      await fs.remove(audioDest).catch(() => {});
    }
  }
  // single
  try {
    await rangeDownload(candidate.url, dest, MAX_VIDEO_SIZE, deps, {
      firstChunk: candidate.probe?.firstChunk || null,
      totalBytes: candidate.probe?.totalBytes || 0,
      rangeSupported: candidate.probe?.rangeSupported,
      deadlineMs,
      signal: ctx.signal,
      ...(ctx.dispatcher ? { dispatcher: ctx.dispatcher } : {}),
      ...(ctx.allowCollapse === false
        ? { collapseMinMbps: 0, stallCheckMs: 0 }
        : { probeMbps: candidate.probe?.mbps || 0, stallCheckMs: ctx.stallCheckMs ?? STALL_CHECK_MS, stallMinRatio: ctx.stallMinRatio ?? STALL_MIN_RATIO })
    });
    await validate(dest);
    return { title: candidate.title, format: candidate.format, instance: candidate.instance || null };
  } catch (err) {
    await fs.remove(dest).catch(() => {});
    throw err;
  }
}

// Fast video entry (v2.9.48): budgeted resolve -> probe the
// first two candidates (2s cap, parallel) -> download the
// best immediately, switching candidates on stall/collapse.
// Probe failure never blocks a download attempt: unprobed and
// probe-failed candidates stay in the attempt list behind the
// probed winners.
async function downloadFastVideo(videoId, dest, deps = {}) {
  const log = deps.log || ((line) => console.log(line));
  const startedAt = Date.now();
  // v2.9.65: hard outer REJECTING race per round (ref'd
  // timer) — even if an inner await ignores its abort
  // signal or the loop is CPU-starved, the round settles
  // at budget + 500ms grace instead of stretching (live
  // sing round 2 hit 34.1s against a 12s budget).
  const resolveRound = (round, extraDeps = {}) => {
    const budgetMs = round === 2
      ? (deps.round2ResolveBudgetMs ?? ROUND2_RESOLVE_BUDGET_MS)
      : (deps.fastResolveDeadlineMs ?? RESOLVE_BUDGET_MS);
    return withHardCap(
      withTimeout(
        resolveFastCandidates(videoId, { ...deps, ...extraDeps, log, resolveRound: round }),
        budgetMs + 500,
        `Fast resolve round ${round}`,
        deps.signal
      ),
      budgetMs + 500,
      `Fast resolve round ${round}`
    ).catch((err) => ({
      candidates: [],
      failures: [{ source: "fast", label: "Fast video", reason: shortReason(err) }],
      resolveBudgetMs: budgetMs,
      resolveMs: budgetMs,
      abortedResolvers: 0,
      round
    }));
  };
  const round1 = await resolveRound(1);
  let all403Round2 = false;
  let timeoutRound2Err = null;
  try {
    return await attemptFastCandidates(round1, 1);
  } catch (err) {
    if (deps.disableRound2) throw err;
    // v2.9.79: round 1 attempts all 403 (Ohio direct
    // googlevideo + stale proxy URLs) earns the same
    // fresh round 2 as zero candidates — piped
    // re-resolves fresh URLs/itags, cobalt gets
    // 10000ms, attempts stay proxy-only.
    if (err.fastAll403) all403Round2 = true;
    // v2.9.82: every round-1 attempt died on a
    // download network timeout (Ohio 2026-12-20
    // 16:34: proxy attempt 1 timed out, then the
    // round ended) — one fresh round after a 5s
    // pause rides out the egress blackhole, like
    // sing's whole-retry.
    else if (err.fastAllTimeout) timeoutRound2Err = err;
    else if (!err.fastZeroCandidates) throw err;
  }
  if (timeoutRound2Err) {
    const pauseMs = deps.timeoutRound2PauseMs ?? 5000;
    log(`[ZK FastVideo] timeout-round2 pauseMs=${pauseMs} proxyOnly=${timeoutRound2Err.fastProxyOnly ? "yes" : "no"}`);
    try { (deps.clearDnsCache || zkWeb.clearDohCache)(); } catch (_) {}
    await sleepMs(pauseMs, deps.signal);
    const freshRound = await resolveRound(2);
    freshRound.failures = [...(round1.failures || []), ...(freshRound.failures || [])];
    return attemptFastCandidates(freshRound, 2, { proxyOnly: timeoutRound2Err.fastProxyOnly === true });
  }
  if (all403Round2) {
    log(`[ZK FastVideo] round 1 all-403 — fresh piped re-resolve + cobalt round 2 (proxy only)`);
  }
  // v2.9.69: round 1 failed with every resolver on a
  // network timeout (host-side DNS/connect stall) —
  // flush the DNS caches and pause 2s before round 2.
  if (allNetworkTimeoutFailures(round1.failures)) {
    const retryDelayMs = deps.allTimeoutRetryDelayMs ?? ALL_TIMEOUT_RETRY_DELAY_MS;
    log(`[ZK FastVideo] round 1 all-network-timeout — flushing DNS cache, round 2 after ${retryDelayMs}ms`);
    try { (deps.clearDnsCache || zkWeb.clearDohCache)(); } catch (_) {}
    await sleepMs(retryDelayMs, deps.signal);
  }
  // Round 2 (v2.9.49): round 1 resolved zero candidates —
  // refresh the discovered instance lists, then resolve
  // wider (more instances, client rotations, 15s budget).
  log(all403Round2
    ? `[ZK FastVideo] round 1 all-403 — refreshing instance lists for round 2`
    : `[ZK FastVideo] round 1 zero candidates — refreshing instance lists for round 2`);
  // v2.9.67: background refresh under a hard 2s rejecting
  // race — round 2 starts on the cached lists instead of
  // waiting on a list fetch (live refreshMs=21204).
  const refreshStartedAt = Date.now();
  withHardCap(
    refreshInstanceLists(deps),
    deps.instanceListTimeoutMs ?? 2000,
    "Instance list refresh"
  ).then(() => {
    log(`[ZK FastVideo] instance refresh round=2 refreshMs=${Date.now() - refreshStartedAt}`);
  }).catch(() => {});
  const round2 = await resolveRound(2, all403Round2 ? { all403Round2: true } : {});
  round2.failures = [...(round1.failures || []), ...(round2.failures || [])];
  return attemptFastCandidates(round2, 2, { proxyOnly: all403Round2 });

  async function attemptFastCandidates(resolveResult, round, attemptOpts = {}) {
  const resolveMs = resolveResult.resolveMs ?? (Date.now() - startedAt);
  // v2.9.62: the 45s user-facing video deadline caps the
  // fast budget too — round 2's 60s fast budget can no
  // longer stretch the command past 45s total.
  // v2.9.85: that cap starved round 2 of attempts. The
  // budget was measured from downloadFastVideo's
  // startedAt, so by the time round 2 resolved, round
  // 1's attempts (up to 25s) + the 5s timeout-round2
  // pause + round-2 resolve (up to 12s) + probes had
  // already spent the whole 45s video deadline — the
  // attempt loop broke before attempt 1 and round 2
  // downloaded nothing (live 2026-12-20 18:08 +06:
  // timeout-round2 ran, resolver round=2 piped ok,
  // then zero attempt lines). Round 2 now gets its
  // own fresh attempt budget measured from this
  // round's start: whatever is left of the video
  // deadline, but never less than
  // round2MinAttemptBudgetMs (default 20000), capped
  // at the round budget. Round 1 keeps the v2.9.62
  // video-deadline cap measured from startedAt.
  const roundStartedAt = Date.now();
  const roundBudgetMs = round === 2
    ? (deps.round2FastBudgetMs ?? ROUND2_FAST_BUDGET_MS)
    : (deps.fastBudgetMs ?? FAST_BUDGET_MS);
  const effectiveBudgetMs = round === 2
    ? Math.min(roundBudgetMs, Math.max(
      deps.round2MinAttemptBudgetMs ?? 20000,
      deps.videoDeadlineAt ? deps.videoDeadlineAt - roundStartedAt : roundBudgetMs
    ))
    : (deps.videoDeadlineAt
      ? Math.min(roundBudgetMs, Math.max(3000, deps.videoDeadlineAt - startedAt))
      : roundBudgetMs);
  const budgetStartedAt = round === 2 ? roundStartedAt : startedAt;
  const failures = resolveResult.failures || [];
  const abortedResolvers = resolveResult.abortedResolvers ?? 0;
  const resolveBudgetMs = resolveResult.resolveBudgetMs ?? (deps.fastResolveDeadlineMs ?? RESOLVE_BUDGET_MS);
  const pool = orderFastCandidates((resolveResult.candidates || []).filter((c) => c.probeUrl));
  const seen = new Set();
  const perSourceCount = new Map();
  let candidates = [];
  for (const candidate of pool) {
    if (seen.has(candidate.id)) continue;
    const count = perSourceCount.get(candidate.source) || 0;
    if (count >= 3) continue;
    perSourceCount.set(candidate.source, count + 1);
    seen.add(candidate.id);
    candidates.push(candidate);
    if (candidates.length >= (deps.fastMaxCandidates ?? FAST_MAX_CANDIDATES)) break;
  }
  candidates = applySizeDiscipline(candidates, deps.rankOpts || {});
  // v2.9.79: the piped proxy is the only proven Ohio
  // video route; direct googlevideo 403s there. When
  // piped yielded proxy candidates (or this is the
  // all-403 round 2), direct candidates never reach
  // an attempt — proxy/pair only.
  const kindOfCandidate = (c) => c.urlKind || urlKindOf(c.probeUrl || c.url || c.videoUrl || "", c.source);
  const proxyOnly = attemptOpts.proxyOnly === true ||
    (candidates.some((c) => c.source === "piped") && candidates.some((c) => kindOfCandidate(c) === "proxy"));
  if (proxyOnly) {
    const beforeCount = candidates.length;
    candidates = candidates.filter((c) => kindOfCandidate(c) === "proxy");
    log(`[ZK FastVideo] proxy-only round=${round} droppedDirect=${beforeCount - candidates.length} kept=${candidates.length} reason=${attemptOpts.proxyOnly ? "all-403" : "piped-proxy"}`);
  }
  log(`[ZK FastVideo] ${videoId} round=${round} resolved=${candidates.length} candidates resolveMs=${resolveMs} resolveBudgetMs=${resolveBudgetMs} abortedResolvers=${abortedResolvers}`);
  if (!candidates.length) {
    const err = new Error("No fast-video candidates resolved");
    err.fastFailures = failures;
    // Zero candidates keeps its own failure class — the caller
    // answers it with the sequential best-effort chain instead
    // of the legacy race.
    err.fastZeroCandidates = true;
    throw err;
  }

  const probeOne = deps.probeCandidate || probeCandidate;
  const probeCapMs = deps.probeTimeoutMs ?? FAST_PROBE_TIMEOUT_MS;
  // v2.9.72: one probe-phase deadline for the initial
  // parallel probes AND any serial probe in the attempt
  // loop; probeMs is honest wall time in probe segments.
  const probePhaseCapMs = deps.fastProbePhaseCapMs ?? FAST_PROBE_PHASE_CAP_MS;
  const probePhaseStartedAt = Date.now();
  const probeDeadlineAt = probePhaseStartedAt + probePhaseCapMs;
  let probeMs = 0;
  const probedIds = new Set();
  const runProbe = async (candidate) => {
    if (isPipedProxyCandidate(candidate)) {
      candidate.probe = { ok: true, skipped: true, mbps: 0, error: null };
      candidate.etaSec = candidate.estBytes > 0 ? candidate.estBytes / (2 * 1048576) : null;
      probedIds.add(candidate.id);
      log(`[ZK FastVideo] probe skip source=piped kind=${candidate.kind} height=${candidate.height || "?"} reason=piped-proxy`);
      return candidate;
    }
    const remainingMs = probeDeadlineAt - Date.now();
    if (remainingMs <= 0) {
      candidate.probe = { ok: false, skipped: true, mbps: 0, error: timeoutError("Probe phase") };
      candidate.etaSec = null;
      probedIds.add(candidate.id);
      log(`[ZK FastVideo] probe skip source=${candidate.source} kind=${candidate.kind} height=${candidate.height || "?"} reason=probe-phase-cap`);
      return candidate;
    }
    let result;
    try {
      result = await withHardCap(withTimeout(
        probeOne(candidate, deps, {
          probeTimeoutMs: Math.min(probeCapMs, remainingMs),
          probeBytes: deps.probeBytes ?? FAST_PROBE_BYTES,
          signal: deps.signal
        }),
        remainingMs,
        "Candidate probe",
        deps.signal
      ), remainingMs, "Candidate probe");
    } catch (err) {
      // Probe failure never blocks the download attempt.
      candidate.probe = { ok: false, mbps: 0, error: err };
      candidate.etaSec = null;
      result = candidate;
    }
    probedIds.add(candidate.id);
    const p = result.probe || {};
    log(
      `[ZK FastVideo] probe source=${result.source} kind=${result.kind} height=${result.height || "?"} ` +
      (p.ok
        ? `mbps=${(p.mbps || 0).toFixed(2)} estMB=${((result.estBytes || 0) / 1048576).toFixed(1)} eta=${result.etaSec != null ? result.etaSec.toFixed(1) + "s" : "?"}`
        : `FAIL ${shortReason(p.error)}`)
    );
    return result;
  };
  const probeTable = () => candidates
    .filter((c) => probedIds.has(c.id))
    .map((c) => ({
      source: c.source,
      kind: c.kind,
      height: c.height || 0,
      ok: Boolean(c.probe?.ok),
      mbps: Number((c.probe?.mbps || 0).toFixed(2)),
      estMB: Number(((c.estBytes || 0) / 1048576).toFixed(1)),
      etaSec: c.etaSec != null ? Number(c.etaSec.toFixed(1)) : null,
      reason: c.probe?.ok ? null : shortReason(c.probe?.error)
    }));

  // Probe the first candidates in parallel (2s cap):
  // enough to rank the likely winners without delaying the
  // download behind a long probe phase. v2.9.71: probe
  // up to 3 concurrently (the attempt cap) so one
  // candidate's probe timeout never serialize-rejects a
  // source while its siblings sit unopened (Ohio: piped
  // pair probe timeout, then serial 403 attempts).
  const probeSegStartedAt = Date.now();
  await withHardCap(
    Promise.all(candidates.slice(0, deps.fastProbeParallel ?? 3).map((c) => runProbe(c))),
    Math.max(1, probeDeadlineAt - Date.now()),
    "Probe phase"
  ).catch(() => {});
  probeMs += Date.now() - probeSegStartedAt;

  const ranked = rankFastCandidates(candidates.filter((c) => probedIds.has(c.id)), deps.rankOpts || {});
  const probeBypass = !ranked.length;
  const rankedIds = new Set(ranked.map((c) => c.id));
  const attempts = applySizeDiscipline(
    [...ranked, ...candidates.filter((c) => !rankedIds.has(c.id))],
    deps.rankOpts || {}
  ).slice(0, FAST_MAX_ATTEMPTS);
  // v2.9.71: a candidate whose PROBE met a proxy 403
  // swaps to its direct variant before the attempt —
  // the proxy surface already refused; the direct URL
  // is a different surface.
  for (let ai = 0; ai < attempts.length; ai++) {
    const c = attempts[ai];
    // v2.9.79: no direct swap in a proxy-only round.
    if (!proxyOnly && c.urlKind === "proxy" && errorStatus(c.probe?.error) === 403) {
      const direct = fastDirectVariant(c);
      if (direct) {
        log(`[ZK FastVideo] probe proxy HTTP 403 source=${c.source} kind=${c.kind} height=${c.height || "?"} attempting direct`);
        attempts[ai] = direct;
      }
    }
  }
  if (probeBypass) {
    log(`[ZK FastVideo] probe gate bypass: probes failed; attempting ${attempts.length} downloads by resolver priority (probe failure never blocks download)`);
  }

  const attemptFailures = [...failures];
  const attemptStatuses = [];
  const attemptTimeouts = [];
  let lastErr;
  let timeoutRetry = false;
  for (let i = 0; i < attempts.length; i++) {
    const candidate = attempts[i];
    // v2.9.85: the budget clock is per-round (round 2
    // measures from its own start), and attempt 1
    // always runs — a fresh round that attempts
    // nothing is the 18:08 live failure.
    if (i > 0 && Date.now() - budgetStartedAt > effectiveBudgetMs) break;
    if (!probedIds.has(candidate.id)) {
      const segStartedAt = Date.now();
      await runProbe(candidate);
      probeMs += Date.now() - segStartedAt;
    }
    const etaDeadlineMs = candidate.etaSec
      ? Math.max(8000, Math.min(20000, Math.round(candidate.etaSec * 1500 + 4000)))
      : (deps.fastBypassDeadlineMs ?? 20000);
    // v2.9.82: reserve a minimum slice for each later
    // attempt so attempt 1's timeout can never eat the
    // whole round budget and starve attempts 2-3 (Ohio
    // 2026-12-20 16:34: only attempt 1 ran).
    const remainingMs = Math.max(3000, effectiveBudgetMs - (Date.now() - budgetStartedAt));
    const reserveMs = (attempts.length - i - 1) * (deps.timeoutRetryReserveMs ?? 4000);
    const attemptDeadlineMs = Math.min(
      etaDeadlineMs,
      Math.max(3000, remainingMs - reserveMs)
    );
    if (round === 2) {
      log(`[ZK FastVideo] round2 attempt=${i + 1} source=${candidate.source} urlKind=${candidate.urlKind || "?"} height=${candidate.height || "?"} deadlineMs=${attemptDeadlineMs}`);
    }
    if (timeoutRetry) {
      log(`[ZK FastVideo] timeout-retry attempt=${i + 1} source=${candidate.source} urlKind=${candidate.urlKind || "?"} height=${candidate.height || "?"} deadlineMs=${attemptDeadlineMs}`);
    }
    const downloadStartedAt = Date.now();
    try {
      // v2.9.61: hard attempt cap — download + mux + validate
      // settle inside the attempt deadline (+1s grace), even
      // if a downloader ignores its own clocks.
      const result = await withTimeout(downloadFastCandidate(candidate, videoId, dest, deps, {
        deadlineMs: attemptDeadlineMs,
        signal: deps.signal,
        // v2.9.82: a timeout-retry rides a fresh
        // connection — the pooled socket that just
        // timed out is never reused.
        ...(timeoutRetry ? { dispatcher: (deps.freshDispatcher || zkWeb.freshIpv4Dispatcher)() } : {}),
        noDirectRetry: proxyOnly,
        // Stall/collapse switching only helps when another
        // candidate is waiting; the last attempt runs to its
        // deadline.
        allowCollapse: i < attempts.length - 1,
        stallCheckMs: deps.stallCheckMs ?? STALL_CHECK_MS,
        stallMinRatio: deps.stallMinRatio ?? STALL_MIN_RATIO
      }), attemptDeadlineMs + 1000, "Fast candidate attempt", deps.signal);
      const downloadMs = Date.now() - downloadStartedAt;
      const totalMs = Date.now() - startedAt;
      const stat = await fs.stat(dest).catch(() => null);
      const sizeMB = stat ? stat.size / 1048576 : (candidate.estBytes || 0) / 1048576;
      const probeInfo = await ffprobeVideo(dest, {
        ...deps,
        ffprobeTimeoutMs: Math.min(deps.ffprobeTimeoutMs ?? 3000, Math.max(500, remainingBudget(budgetStartedAt, effectiveBudgetMs)))
      });
      log(
        `[ZK FastVideo] winner source=${candidate.source} kind=${candidate.kind} urlKind=${candidate.urlKind || "?"} height=${probeInfo?.height || candidate.height || "?"} ` +
        `codec=${probeInfo?.codec || "?"} sizeMB=${sizeMB.toFixed(1)} ` +
        `mbps=${(candidate.probe?.mbps || 0).toFixed(2)} estMB=${((candidate.estBytes || 0) / 1048576).toFixed(1)} ` +
        `downloadMs=${downloadMs} probeMs=${probeMs} resolveMs=${resolveMs} totalMs=${totalMs} ` +
        `resolveBudgetMs=${resolveBudgetMs} abortedResolvers=${abortedResolvers}`
      );
      return {
        title: result.title || candidate.title,
        format: result.format || candidate.format,
        instance: result.instance || candidate.instance || null,
        source: candidate.source,
        height: probeInfo?.height || candidate.height || 0,
        sizeBytes: stat?.size || 0,
        probes: probeTable(),
        resolveMs,
        probeMs,
        downloadMs,
        totalMs,
        abortedResolvers,
        resolveBudgetMs,
        failures: attemptFailures
      };
    } catch (err) {
      lastErr = err;
      attemptStatuses.push(errorStatus(err));
      // v2.9.82: a download network timeout (not a
      // 403) moves to the next ranked candidate on a
      // fresh socket instead of ending the round.
      const timedOut = isDownloadTimeoutError(err);
      attemptTimeouts.push(timedOut);
      timeoutRetry = timedOut && i < attempts.length - 1;
      await fs.remove(dest).catch(() => {});
      const switching = (err.code === "ZK_COLLAPSE" || err.code === "ZK_STALL") && i < attempts.length - 1;
      log(`[ZK FastVideo] attempt ${i + 1} source=${candidate.source} urlKind=${candidate.urlKind || "?"} height=${candidate.height || "?"} failed: ${shortReason(err)}${switching ? " (switching candidate)" : ""}`);
      attemptFailures.push({ source: candidate.source, label: candidate.label || candidate.source, reason: shortReason(err) });
      // v2.9.71: a proxy 403 re-orders the remaining
      // attempts by attempt band (proxy ≤480, direct
      // ≤480, proxy 720, direct 720) so the next try is
      // a reachable lower/direct candidate, not another
      // 720p proxy (Ohio attempts 1-3 all 403'd).
      if (errorStatus(err) === 403 && candidate.urlKind === "proxy" && i < attempts.length - 1) {
        const rest = attempts.splice(i + 1).sort((a, b) =>
          fastAttemptBand(a) - fastAttemptBand(b) ||
          (RESOLVER_PRIORITY[a.source] ?? 9) - (RESOLVER_PRIORITY[b.source] ?? 9) ||
          (a.estBytes || Infinity) - (b.estBytes || Infinity));
        attempts.push(...rest);
        log(`[ZK FastVideo] proxy 403 — remaining attempts re-ordered next=${attempts[i + 1].source}/${attempts[i + 1].urlKind || "?"}/${attempts[i + 1].height || "?"}`);
      }
    }
  }
  const err = lastErr || new Error("Fast video download failed");
  err.fastFailures = attemptFailures;
  err.fastProbes = probeTable();
  // v2.9.79: every attempt met a 403 — round 2
  // re-resolves fresh proxy URLs instead of giving
  // up to the legacy chain.
  err.fastAll403 = attemptStatuses.length > 0 && attemptStatuses.every((s) => s === 403);
  // v2.9.82: every attempt died on a download network
  // timeout — the caller runs one fresh round after a
  // 5s pause (blackhole ride-out). fastProxyOnly
  // carries this round's proxy-only discipline into
  // that fresh round.
  err.fastAllTimeout = attemptTimeouts.length > 0 && attemptTimeouts.every(Boolean);
  err.fastProxyOnly = proxyOnly;
  throw err;
  }
}


// v2.9.27 best-effort single-source chain, used when the fast
// path resolved ZERO candidates. The old answer to that
// failure was the 7-way legacy race: seven concurrent
// resolves+downloads on a 0.5-CPU host, whose CPU pile-up
// (yt-dlp EJS subprocess + Innertube player eval + ffmpeg)
// starved the very timers the resolvers depended on, and
// took 6m27s live. This chain is the opposite: one source at
// a time, generous clocks, streaming downloads, every step
// logged. Piped (cmf.sh pair) and Invidious (darkness muxed/
// pair) lead — they are the sources that delivered from SG
// even in the bad run. Each candidate is probed first (cheap
// size/throughput truth) but attempted even when the probe
// fails. Only when every step here fails does the caller
// fall through to the sequential fallback.
async function downloadBestEffortVideo(videoId, dest, deps = {}) {
  const log = deps.log || ((line) => console.log(line));
  const getJson = deps.fetchJson || fetchJson;
  const startedAt = Date.now();
  const failures = [];
  // v2.9.62: 360p first (smaller file against SG egress).
  const band = (c) => (c.height > 0 && c.height <= 360 ? 0 : c.height === 480 ? 1 : c.height > 480 ? 3 : 2);
  const attemptCandidates = async (candidates, sourceLabel) => {
    const ordered = applySizeDiscipline(candidates).sort((a, b) =>
      band(a) - band(b) ||
      (a.kind === "single" ? 0 : 1) - (b.kind === "single" ? 0 : 1) ||
      (a.estBytes || Infinity) - (b.estBytes || Infinity));
    let lastErr;
    for (const candidate of ordered.slice(0, 3)) {
      if (deps.signal?.aborted) break;
      const attemptStartedAt = Date.now();
      try {
        const probed = isPipedProxyCandidate(candidate)
          ? (candidate.probe = { ok: true, skipped: true, mbps: 0, error: null },
             log(`[ZK FastVideo] probe skip source=piped kind=${candidate.kind} height=${candidate.height || "?"} reason=piped-proxy`),
             candidate)
          : await withTimeout(
            (deps.probeCandidate || probeCandidate)(candidate, deps, { probeTimeoutMs: deps.probeTimeoutMs ?? FAST_PROBE_TIMEOUT_MS }),
            (deps.probeTimeoutMs ?? FAST_PROBE_TIMEOUT_MS) + 500,
            "Candidate probe",
            deps.signal
          ).catch(() => {
            candidate.probe = { ok: false, mbps: 0, error: timeoutError("Candidate probe") };
            return candidate;
          });
        log(`[ZK FastVideo] best-effort ${sourceLabel} attempt kind=${candidate.kind} height=${candidate.height || "?"} probe=${probed.probe?.ok ? `ok ${(probed.probe.mbps || 0).toFixed(2)}MB/s` : `FAIL ${shortReason(probed.probe?.error)}`}`);
        const result = await downloadFastCandidate(probed, videoId, dest, deps, {
          deadlineMs: deps.bestEffortDeadlineMs ?? 20000,
          signal: deps.signal,
          allowCollapse: ordered.length > 1 && candidate !== ordered[ordered.length - 1],
          stallCheckMs: deps.stallCheckMs ?? STALL_CHECK_MS,
          stallMinRatio: deps.stallMinRatio ?? STALL_MIN_RATIO
        });
        const stat = await fs.stat(dest).catch(() => null);
        const probeInfo = await ffprobeVideo(dest, deps);
        log(`[ZK FastVideo] best-effort winner source=${candidate.source} kind=${candidate.kind} height=${probeInfo?.height || candidate.height || "?"} sizeMB=${((stat?.size || 0) / 1048576).toFixed(1)} attemptMs=${Date.now() - attemptStartedAt} totalMs=${Date.now() - startedAt}`);
        return {
          title: result.title || candidate.title,
          format: result.format || candidate.format,
          instance: result.instance || candidate.instance || null,
          source: candidate.source,
          height: probeInfo?.height || candidate.height || 0,
          sizeBytes: stat?.size || 0
        };
      } catch (err) {
        lastErr = err;
        await fs.remove(dest).catch(() => {});
        log(`[ZK FastVideo] best-effort ${sourceLabel} attempt failed ms=${Date.now() - attemptStartedAt} reason=${shortReason(err)}`);
      }
    }
    throw lastErr || new Error("No suitable format found");
  };
  const bestEffortBudgetMs = deps.bestEffortBudgetMs ?? 30000;
  const step = async (id, label, run) => {
    if (deps.signal?.aborted) throw new Error("Download aborted");
    if (Date.now() - startedAt > bestEffortBudgetMs) {
      failures.push({ source: id, label, reason: "network timeout" });
      log(`[ZK FastVideo] best-effort ${id} skipped: budget ${bestEffortBudgetMs}ms exhausted`);
      return null;
    }
    const stepStartedAt = Date.now();
    try {
      const result = await run();
      return result;
    } catch (err) {
      failures.push({ source: id, label, reason: shortReason(err) });
      log(`[ZK FastVideo] best-effort ${id} failed ms=${Date.now() - stepStartedAt} reason=${shortReason(err)}`);
      return null;
    }
  };

  // 1) Piped — cmf stream pool (v2.9.70), health
  // order, 12s resolve.
  const pipedResult = await step("piped", "Piped server", async () => {
    const instances = orderInstances("piped", pipedStreamPool(deps), deps);
    let lastErr;
    for (const base of instances) {
      if (deps.signal?.aborted) break;
      const instanceStartedAt = Date.now();
      try {
        const data = await getJson(`${base}/streams/${videoId}`, {
          timeoutMs: deps.bestEffortResolveMs ?? PER_RESOLVER_TIMEOUT_MS,
          signal: deps.signal
        });
        recordInstanceResult("piped", base, true, Date.now() - instanceStartedAt, deps);
        const candidates = buildPipedFastCandidates(data, base);
        log(`[ZK FastVideo] best-effort piped instance=${base} ok candidates=${candidates.length} ms=${Date.now() - instanceStartedAt}`);
        if (!candidates.length) throw new Error("No suitable format found");
        return await attemptCandidates(candidates, "piped");
      } catch (err) {
        lastErr = err;
        if (!deps.signal?.aborted) recordInstanceResult("piped", base, false, Date.now() - instanceStartedAt, deps, err);
        log(`[ZK FastVideo] best-effort piped instance=${base} FAIL ms=${Date.now() - instanceStartedAt} reason=${shortReason(err)}`);
      }
    }
    throw lastErr || new Error("Piped download failed");
  });
  if (pipedResult) return { ...pipedResult, failures, totalMs: Date.now() - startedAt };

  // 2) Invidious — every instance, 12s resolve.
  const invidiousResult = await step("invidious", "Invidious server", async () => {
    const instances = orderInstances("invidious", instancePool("invidious", deps), deps);
    let lastErr;
    for (const base of instances) {
      if (deps.signal?.aborted) break;
      const instanceStartedAt = Date.now();
      try {
        const data = await getJson(`${base}/api/v1/videos/${videoId}?fields=title,lengthSeconds,adaptiveFormats,formatStreams`, {
          timeoutMs: deps.bestEffortResolveMs ?? PER_RESOLVER_TIMEOUT_MS,
          signal: deps.signal
        });
        recordInstanceResult("invidious", base, true, Date.now() - instanceStartedAt, deps);
        const candidates = buildInvidiousFastCandidates(data, base, videoId);
        log(`[ZK FastVideo] best-effort invidious instance=${base} ok candidates=${candidates.length} ms=${Date.now() - instanceStartedAt}`);
        if (!candidates.length) throw new Error("No suitable format found");
        return await attemptCandidates(candidates, "invidious");
      } catch (err) {
        lastErr = err;
        if (!deps.signal?.aborted) recordInstanceResult("invidious", base, false, Date.now() - instanceStartedAt, deps, err);
        log(`[ZK FastVideo] best-effort invidious instance=${base} FAIL ms=${Date.now() - instanceStartedAt} reason=${shortReason(err)}`);
      }
    }
    throw lastErr || new Error("Invidious download failed");
  });
  if (invidiousResult) return { ...invidiousResult, failures, totalMs: Date.now() - startedAt };

  // 3) Cobalt tunnel at 480p.
  const cobaltResult = await step("cobalt", "Cobalt server", async () => {
    const instances = orderInstances("cobalt", instancePool("cobalt", deps), deps);
    const base = instances[0];
    const { url, title } = await cobaltResolveTunnel(base, videoId, "480", { ...deps, cobaltResolveTimeoutMs: deps.cobaltResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS });
    return attemptCandidates([fastCandidate({
      source: "cobalt", label: "Cobalt server", kind: "single", title, instance: base,
      url, probeUrl: url, height: 480, estBytes: 0, format: "video/mp4"
    })], "cobalt");
  });
  if (cobaltResult) return { ...cobaltResult, failures, totalMs: Date.now() - startedAt };

  // 4) Innertube — one bounded client at a time.
  const innertubeResult = await step("innertube", "YouTube server", async () => {
    if (deps.innertubeResolve) {
      const resolved = await withTimeout(deps.innertubeResolve(videoId, "video"), deps.innertubeResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, "Innertube resolve", deps.signal);
      const candidates = buildInnertubeFastCandidates(resolved, null);
      if (!candidates.length) throw new Error("No suitable format found");
      return attemptCandidates(candidates, "innertube");
    }
    const clients = deps.innertubeClients || INNERTUBE_CLIENTS;
    let lastErr;
    for (const clientType of clients.slice(0, 2)) {
      try {
        const resolved = await withAbortTimeout(
          (signal) => innertubeResolveClient(clientType, videoId, "video", { ...deps, signal }),
          deps.innertubeResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS,
          `Innertube ${clientType} resolve`,
          deps.signal
        );
        const candidates = buildInnertubeFastCandidates(resolved, clientType);
        if (!candidates.length) throw new Error("No suitable format found");
        return await attemptCandidates(candidates, "innertube");
      } catch (err) {
        lastErr = err;
        log(`[ZK FastVideo] best-effort innertube client=${clientType} FAIL reason=${shortReason(err)}`);
      }
    }
    throw lastErr || new Error("Innertube resolve failed");
  });
  if (innertubeResult) return { ...innertubeResult, failures, totalMs: Date.now() - startedAt };

  // 5) yt-dlp — one attempt with its own rotation (already
  // heavy-queued inside downloadViaYtDlp).
  const ytdlpResult = await step("ytdlp", "YouTube (yt-dlp)", async () => {
    const run = deps.ytdlpDownload || downloadViaYtDlp;
    const result = await run(videoId, "video", dest, { ...deps, ytDlpBudgetMs: deps.ytDlpBudgetMs ?? Math.max(3000, bestEffortBudgetMs - (Date.now() - startedAt)) });
    const stat = await fs.stat(dest).catch(() => null);
    log(`[ZK FastVideo] best-effort winner source=ytdlp sizeMB=${((stat?.size || 0) / 1048576).toFixed(1)} totalMs=${Date.now() - startedAt}`);
    return { title: result.title || null, format: result.format || null, instance: result.instance || null, source: "ytdlp", height: 0, sizeBytes: stat?.size || 0 };
  });
  if (ytdlpResult) return { ...ytdlpResult, failures, totalMs: Date.now() - startedAt };

  const err = new Error("Best-effort video download failed");
  err.fastFailures = failures;
  throw err;
}

// Fast path is on in production (no deps). Test seams that
// mock the legacy racers keep the legacy behavior unless a
// test opts in with fastVideo:true. ZK_FAST_VIDEO=0 disables.
function fastVideoEnabled(deps = {}) {
  if (process.env.ZK_FAST_VIDEO === "0") return false;
  if (deps.fastVideo === true) return true;
  if (deps.fastVideo === false) return false;
  const seams = [
    "ytdlpDownload", "innertubeDownload", "pipedDownload", "cobaltDownload",
    "invidiousDownload", "ytdlDownload", "downloadFile", "fetchJson",
    "ytDlpSpawn", "innertubeResolve", "resolveApi", "pipedInstances",
    "invidiousInstances", "cobaltInstances", "ytdlImpl", "innertubeClient",
    "fetchImpl", "downloadChunks"
  ];
  return !seams.some((key) => deps[key] !== undefined);
}

// ---------- source chain ----------
// v2.9.4 speed rework. The old sequential chain (Piped -> Invidious
// -> Cobalt -> API -> ytdl -> MP4 backup, each with retries) could
// take minutes when early sources hung. Now the top three resilient
// sources RACE: Invidious (strongest live), Cobalt and Piped start
// together, each single-shot with tight clocks (6s resolve, 6s
// first byte, 30s total), first finished download wins and the
// losers are aborted. Only if every racer fails does the sequential
// fallback run (full multi-instance/multi-candidate walks with
// fresh-URL retries, then API, ytdl, MP4 backup). The user only
// sees an error after every source failed, with each source's
// English reason, in the canonical order below.

const FAILURE_ORDER = ["piped", "invidious", "cobalt", "innertube", "ytdlp", "api", "ytdl", "video-backup"];

function orderedFailures(failureMap) {
  return FAILURE_ORDER.filter((id) => failureMap.has(id)).map((id) => failureMap.get(id));
}

// Generic first-success race. Racers receive one shared AbortSignal;
// the moment one wins, the signal aborts the rest. Failures that
// settled before the win are reported; late loser settlements are
// ignored (they were cancelled, not failed).
function raceSources(racers, parentSignal) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const link = linkAbort(controller, parentSignal);
    const failures = [];
    const timings = [];
    const timers = [];
    let done = false;
    let settled = 0;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      link.unlink();
      fn(value);
    };
    const startRacer = (racer) => {
      if (done) return;
      const startedAt = Date.now();
      Promise.resolve()
        .then(() => racer.run(controller.signal))
        .then((result) => {
          timings.push({ source: racer.id, ms: Date.now() - startedAt, ok: true });
          if (done) return;
          controller.abort(new Error("Race won by another source"));
          finish(resolve, { winner: racer, result, failures, timings });
        })
        .catch((err) => {
          timings.push({ source: racer.id, ms: Date.now() - startedAt, ok: false });
          if (done) return;
          settled++;
          failures.push({ source: racer.id, label: racer.label, reason: shortReason(err) });
          if (settled === racers.length) {
            const raceErr = new Error("All race sources failed");
            raceErr.failures = failures;
            raceErr.timings = timings;
            finish(reject, raceErr);
          }
        });
    };
    racers.forEach((racer) => {
      // v2.9.48: delayed racers (yt-dlp) only start if the race
      // is still undecided at their delay mark — a fast piped
      // win never pays yt-dlp's CPU cost.
      if (racer.delayMs > 0) {
        const timer = setTimeout(() => startRacer(racer), racer.delayMs);
        if (timer.unref) timer.unref();
        timers.push(timer);
      } else {
        startRacer(racer);
      }
    });
  });
}

// ytdl racer (v2.9.9): PO-token-free client rotation with a
// tight getInfo clock, then the best muxed/audio candidate under
// race clocks. ytdl used to sit at the END of a sequential chain
// (reached only after every other source burned its timeouts);
// as a racer it either delivers early or fails early.
async function raceYtdl(videoId, type, dest, deps = {}) {
  const ytdl = deps.ytdlImpl || require("@distube/ytdl-core");
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const info = await fetchYtdlInfo(ytdl, videoId, {
    ...deps,
    infoTimeoutMs: deps.infoTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS,
    ytdlInfoBudgetMs: PER_RESOLVER_TIMEOUT_MS
  });
  const candidates = pickYtdlFormats(info.formats, type);
  if (!candidates.length) throw new Error("No suitable format found");
  let lastErr;
  for (const format of candidates.slice(0, 2)) {
    if (deps.signal?.aborted) break;
    const size = Number(format.contentLength || 0);
    if (size && size > maxSize) {
      lastErr = new Error(`File too large (${(size / 1048576).toFixed(1)}MB)`);
      continue;
    }
    try {
      await downloadCandidate(format.url, dest, maxSize, deps, raceOpts(type, deps));
      return { title: info.videoDetails?.title || null, format: format.mimeType || null, instance: null };
    } catch (err) {
      lastErr = err;
      if (/timeout|abort/i.test(String(err?.message || err))) break;
    }
  }
  throw lastErr || new Error("No suitable format found");
}

// David Cyril API racer (v2.9.9): one resolve attempt (8s clock)
// + race-clock download. The sequential tryApiSource keeps its
// fresh-URL retry for the fallback.
async function raceApi(videoId, type, dest, deps = {}) {
  const maxSize = type === "audio" ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  // v2.9.78: legacy resolve hard-settle (Ohio api
  // FAIL ms=21495 against a 3s resolve clock).
  const resolveDeadlineAt = legacyResolveDeadlineAt(deps);
  const resolveCapMs = Math.max(1, Math.min(3000, resolveDeadlineAt - Date.now()));
  const resolveApi = deps.resolveApi || ((url, t) => downloadViaApi(url, t, { attempts: 1, timeoutMs: resolveCapMs, deadlineAt: resolveDeadlineAt, signal: deps.signal }));
  const apiResult = await legacyResolveStep(
    () => withTimeout(resolveApi(videoUrl, type), resolveCapMs, "API resolve", deps.signal),
    resolveDeadlineAt,
    "API resolve"
  );
  if (!apiResult?.downloadUrl) throw new Error("API did not return a download link");
  await downloadCandidate(apiResult.downloadUrl, dest, maxSize, deps, raceOpts(type, deps));
  return { title: apiResult.title || null, format: null, instance: null };
}

const RACER_IMPLS = {
  ytdlp: { label: "YouTube (yt-dlp)", depKey: "ytdlpDownload", impl: raceYtDlp },
  innertube: { label: "YouTube server", depKey: "innertubeDownload", impl: raceInnertube },
  invidious: { label: "Invidious server", depKey: "invidiousDownload", impl: raceInvidious },
  cobalt: { label: "Cobalt server", depKey: "cobaltDownload", impl: raceCobalt },
  piped: { label: "Piped server", depKey: "pipedDownload", impl: racePiped },
  ytdl: { label: "YouTube direct", depKey: "ytdlDownload", impl: raceYtdl },
  api: { label: "Video server (MP4 API)", depKey: "apiDownload", impl: raceApi }
};
// v2.9.21: yt-dlp leads both races (strongest direct source in
// live probes); video races every source, audio races the
// resilient set plus yt-dlp.
// v2.9.48 live-evidence order: piped (cmf.sh) first, cobalt,
// invidious (darkness), innertube (3s), ytdl/api, yt-dlp last
// and delayed — it only joins when nothing faster delivered.
const RACE_ORDER = ["piped", "invidious", "innertube", "ytdlp", "cobalt"];
const RACE_ORDER_VIDEO = ["piped", "invidious", "innertube", "ytdl", "api", "ytdlp", "cobalt"];
const RACE_DELAY_MS = { ytdlp: 1500 };

// One racer: download into its own temp file (losers can never
// corrupt the winner's file), then move it onto dest only if this
// racer still owns the race.
async function runRacer(id, videoId, type, dest, deps, signal) {
  const { depKey, impl } = RACER_IMPLS[id];
  const raceDest = `${dest}.race-${id}`;
  const raceDeps = {
    ...deps,
    signal,
    race: true,
    resolveTimeoutMs: legacyCapMs(deps.resolveTimeoutMs ?? RACE_RESOLVE_TIMEOUT_MS, deps),
    firstByteTimeoutMs: deps.firstByteTimeoutMs ?? RACE_FIRST_BYTE_MS,
    totalTimeoutMs: legacyCapMs(deps.totalTimeoutMs ?? RACE_TOTAL_MS[type] ?? RACE_TOTAL_MS.audio, deps)
  };
  try {
    const capMs = legacyCapMs(
      (deps.resolveTimeoutMs ?? RACE_RESOLVE_TIMEOUT_MS) + (deps.totalTimeoutMs ?? RACE_TOTAL_MS[type] ?? RACE_TOTAL_MS.audio) + 3000,
      deps
    );
    // v2.9.78: hard-settle the racer at cap+250 — a
    // racer awaiting a non-abortable inner promise
    // (heavy queue, injected seam) must not log a
    // settle ms past its cap.
    const r = await withHardCap(withTimeout((deps[depKey] || impl)(videoId, type, raceDest, raceDeps), capMs, "Race source", signal), capMs + 250, "Race source");
    if (signal.aborted) throw new Error("Race won by another source");
    await fs.move(raceDest, dest, { overwrite: true });
    return { title: r.title, sendPath: dest, audioAsVideo: false, format: r.format || null, instance: r.instance || null };
  } catch (err) {
    await fs.remove(raceDest).catch(() => {});
    throw err;
  }
}

async function raceThirdParty(videoId, type, dest, deps) {
  const order = type === "video" ? RACE_ORDER_VIDEO : RACE_ORDER;
  const racers = order.map((id) => ({
    id,
    label: id === "api" && type === "audio" ? "Song server (MP3 API)" : RACER_IMPLS[id].label,
    delayMs: RACE_DELAY_MS[id] || 0,
    run: (signal) => runRacer(id, videoId, type, dest, deps, signal)
  }));
  const { winner, result, failures, timings } = await raceSources(racers, deps.signal);
  return { ...result, source: winner.id, raceFailures: failures, raceTimings: timings };
}

async function downloadWithSources({ videoId, type, dest, allowVideoBackup = true }, deps = {}) {
  const isAudio = type === "audio";
  const maxSize = isAudio ? MAX_AUDIO_SIZE : MAX_VIDEO_SIZE;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const startedAt = Date.now();
  const failureMap = new Map();
  const recordFailure = (id, label, err) =>
    failureMap.set(id, { source: id, label, reason: shortReason(err) });
  const timing = { raceMs: null, fallbackMs: null, racers: [] };

  // v2.9.61: one legacy budget shared by the race and the
  // sequential fallback (audio 20s total). The clock starts
  // when the legacy phase begins — fast-path time does not
  // eat it, and the fallback gets only what the race left.
  // Declared before the fast path because the zero-candidate
  // branch jumps straight into the fallback.
  const legacyBudgetMs = deps.legacyBudgetMs ?? (isAudio ? LEGACY_AUDIO_BUDGET_MS : LEGACY_VIDEO_BUDGET_MS);
  // v2.9.62: user-facing total deadline — video 45s, audio
  // bounded by the caller's sing deadline when provided.
  // Legacy gets only what the total has left, so fast +
  // legacy can never stack into the 2–3 minute live waits.
  const totalBudgetMs = isAudio
    ? (deps.totalDeadlineAt ? Math.max(1000, deps.totalDeadlineAt - startedAt) : Infinity)
    : (deps.videoTotalBudgetMs ?? VIDEO_TOTAL_BUDGET_MS);
  const totalDeadlineAt = startedAt + totalBudgetMs;
  const totalRemainingMs = () => remainingBudget(startedAt, totalBudgetMs);
  let legacyStartedAt = null;
  let legacyDeadlineAt = null;
  const legacyRemainingMs = () => {
    if (legacyStartedAt === null) {
      legacyStartedAt = Date.now();
      try { console.log(`[ZK Media] legacy ${type} budgetMs=${legacyBudgetMs} totalBudgetMs=${Number.isFinite(totalBudgetMs) ? totalBudgetMs : "none"}`); } catch (_) {}
    }
    if (legacyDeadlineAt === null) {
      legacyDeadlineAt = Math.min(legacyStartedAt + legacyBudgetMs, totalDeadlineAt);
    }
    return Math.min(remainingBudget(legacyStartedAt, legacyBudgetMs), totalRemainingMs());
  };
  const legacyDeps = () => {
    legacyRemainingMs();
    return { legacyDeadlineAt, resolverDeadlineAt: legacyDeadlineAt };
  };

  // v2.9.79 video cache: a repeat request for the
  // same video sends from cache before any resolver
  // runs. Gated with the fast path so seam-driven
  // tests keep their isolated behavior unless they
  // opt in with videoCache:true.
  const videoCacheOn = !isAudio && !deps.disableVideoCache &&
    (deps.videoCache === true || fastVideoEnabled(deps));
  if (videoCacheOn) {
    const cached = await videoCacheGet(videoId, deps).catch(() => null);
    if (cached) {
      try {
        await fs.ensureDir(path.dirname(dest));
        await fs.copy(cached.path, dest, { overwrite: true });
        const cachedStat = await fs.stat(dest).catch(() => null);
        if (!cachedStat || cachedStat.size === 0) throw new Error("Downloaded file is empty");
        try {
          console.log(`[ZK FastVideo] cache hit videoId=${videoId} height=${cached.height || 0} via=cache-file`);
        } catch (_) {}
        return {
          title: cached.title,
          sendPath: dest,
          audioAsVideo: false,
          format: cached.format || "video/mp4",
          instance: null,
          source: "cache",
          height: cached.height || 0,
          failures: [],
          timing: { ...timing, totalMs: Date.now() - startedAt, winner: "cache", via: "cache-file" }
        };
      } catch (cacheErr) {
        videoCache.delete(videoCacheKeyOf(videoId, cached.height));
        await fs.remove(dest).catch(() => {});
      }
    }
  }
  const cacheVideoWin = async (result) => {
    if (!videoCacheOn || !result) return;
    await videoCachePut(videoId, result.height || 0, result.sendPath || dest, {
      title: result.title,
      format: result.format
    }, deps);
  };

  // 0) VIDEO fast path (v2.9.22): probe-first, single-winner.
  // Only when every probe/attempt fails does the legacy race
  // below run (it remains the resilience last resort).
  if (!isAudio && fastVideoEnabled(deps)) {
    try {
      const fast = await downloadFastVideo(videoId, dest, { ...deps, videoDeadlineAt: totalDeadlineAt });
      (fast.failures || []).forEach((f) => failureMap.set(f.source, f));
      await cacheVideoWin({ ...fast, sendPath: dest });
      return {
        title: fast.title,
        sendPath: dest,
        audioAsVideo: false,
        format: fast.format,
        instance: fast.instance,
        source: fast.source,
        height: fast.height || 0,
        failures: orderedFailures(failureMap),
        timing: {
          ...timing,
          totalMs: Date.now() - startedAt,
          winner: fast.source,
          fast: {
            probes: fast.probes,
            winnerHeight: fast.height,
            resolveMs: fast.resolveMs,
            probeMs: fast.probeMs,
            downloadMs: fast.downloadMs
          }
        }
      };
    } catch (fastErr) {
      (fastErr.fastFailures || []).forEach((f) => failureMap.set(f.source, f));
      timing.fastMs = Date.now() - startedAt;
      timing.fastProbes = fastErr.fastProbes || [];
      // v2.9.27: zero resolved candidates means the parallel
      // resolvers starved (SG live failure). Answer with the
      // sequential best-effort chain — one source at a time,
      // generous clocks — and skip the 7-way race entirely:
      // its CPU pile-up is what starved the resolvers, and
      // re-running it would repeat the 6m27s pile-up. The
      // sequential fallback below remains the last resort.
      if (fastErr.fastZeroCandidates) {
        try {
          const best = await withHardCap(
            downloadBestEffortVideo(videoId, dest, { ...deps, videoDeadlineAt: totalDeadlineAt }),
            totalRemainingMs(),
            "Best-effort video"
          );
          (best.failures || []).forEach((f) => failureMap.set(f.source, f));
          timing.bestEffortMs = Date.now() - startedAt - timing.fastMs;
          await cacheVideoWin({ ...best, sendPath: dest });
          return {
            title: best.title,
            sendPath: dest,
            audioAsVideo: false,
            format: best.format,
            instance: best.instance,
            source: best.source,
            height: best.height || 0,
            failures: orderedFailures(failureMap),
            timing: { ...timing, totalMs: Date.now() - startedAt, winner: best.source }
          };
        } catch (bestErr) {
          (bestErr.fastFailures || []).forEach((f) => failureMap.set(f.source, f));
          timing.bestEffortMs = Date.now() - startedAt - timing.fastMs;
        }
        // Skip the race: fall straight to the sequential
        // fallback with the failures already recorded.
        return runSequentialFallback();
      }
    }
  }

  // 1) Race the top three resilient sources.
  const raceStartedAt = Date.now();
  try {
    const raceBudgetMs = legacyRemainingMs();
    const raced = await withHardCap(withAbortTimeout(
      (signal) => raceThirdParty(videoId, type, dest, { ...deps, ...legacyDeps(), signal }),
      raceBudgetMs,
      "Legacy race",
      deps.signal
    ), raceBudgetMs + 500, "Legacy race");
    timing.raceMs = Date.now() - raceStartedAt;
    timing.racers = raced.raceTimings;
    raced.raceFailures.forEach((f) => failureMap.set(f.source, f));
    await cacheVideoWin(raced);
    return {
      title: raced.title,
      sendPath: raced.sendPath,
      audioAsVideo: false,
      format: raced.format,
      instance: raced.instance,
      source: raced.source,
      height: raced.height || 0,
      failures: orderedFailures(failureMap),
      timing: { ...timing, totalMs: Date.now() - startedAt, winner: raced.source }
    };
  } catch (raceErr) {
    timing.raceMs = Date.now() - raceStartedAt;
    timing.racers = raceErr.timings || [];
    if (raceErr.failures?.length) {
      raceErr.failures.forEach((f) => failureMap.set(f.source, f));
    } else {
      // Legacy budget cut the race off before it could report
      // per-source failures — record the timeout per racer.
      const order = isAudio ? RACE_ORDER : RACE_ORDER_VIDEO;
      order.forEach((id) => {
        if (!failureMap.has(id)) {
          failureMap.set(id, { source: id, label: RACER_IMPLS[id].label, reason: shortReason(raceErr) });
        }
      });
    }
  }

  return runSequentialFallback();

  // 2) Sequential fallback: full walks with retries, strongest first.
  async function runSequentialFallback() {
  const fallbackStartedAt = Date.now();
  const thirdParty = (id, label, depKey, impl) => ({
    id,
    label,
    run: async (sourceDeps) => {
      const r = await (deps[depKey] || impl)(videoId, type, dest, sourceDeps);
      return { title: r.title, sendPath: dest, audioAsVideo: false, format: r.format || null, instance: r.instance || null };
    }
  });

  // v2.9.48 live-evidence order: piped (cmf.sh) and cobalt
  // lead — they delivered from Singapore while the direct
  // YouTube surfaces hung; yt-dlp (full rotation) runs last.
  // Every source is budget-capped (audio 15s / video 20s)
  // inside one overall fallback budget (audio 30s / video
  // 45s), so the chain can never stack into minutes again.
  // v2.9.61: the fallback also inherits whatever the legacy
  // budget (race + fallback, audio 20s total) has left.
  const fallbackBudgetMs = Math.min(
    deps.fallbackBudgetMs ?? (isAudio ? 30000 : 45000),
    legacyRemainingMs()
  );
  const sourceBudgetMs = deps.fallbackSourceBudgetMs ?? (isAudio ? 15000 : 20000);
  const sources = [
    thirdParty("piped", "Piped server", "pipedDownload", downloadViaPiped),
    thirdParty("cobalt", "Cobalt server", "cobaltDownload", downloadViaCobalt),
    thirdParty("invidious", "Invidious server", "invidiousDownload", downloadViaInvidious),
    thirdParty("innertube", "YouTube server", "innertubeDownload", downloadViaInnertube),
    {
      id: "api",
      label: isAudio ? "Song server (MP3 API)" : "Video server (MP4 API)",
      run: async (sourceDeps) => {
        const r = await tryApiSource(videoUrl, type, dest, maxSize, sourceDeps);
        return { title: r.title, sendPath: dest, audioAsVideo: false };
      }
    },
    {
      id: "ytdl",
      label: "YouTube direct",
      run: async (sourceDeps) => {
        const ytdlDownload = deps.ytdlDownload || downloadViaYtDlp;
        const r = await ytdlDownload(videoId, type, dest, sourceDeps);
        return { title: r.title, sendPath: dest, audioAsVideo: false };
      }
    },
    thirdParty("ytdlp", "YouTube (yt-dlp)", "ytdlpDownload", downloadViaYtDlp)
  ];

  if (isAudio && allowVideoBackup) {
    sources.push({
      id: "video-backup",
      label: "Video backup (MP4)",
      run: async (sourceDeps) => {
        // Muxed-video backup: race the resilient video sources
        // first, then walk them sequentially, API last.
        const mp4Dest = dest.replace(/\.[^.]+$/, ".mp4");
        try {
          const raced = await withHardCap(
            raceThirdParty(videoId, "video", mp4Dest, sourceDeps),
            Math.max(1, legacyRemainingMs(sourceDeps)),
            "Video backup race"
          );
          return { title: raced.title, sendPath: mp4Dest, audioAsVideo: true };
        } catch (_) {}
        const backupRuns = [
          () => (deps.pipedDownload || downloadViaPiped)(videoId, "video", mp4Dest, sourceDeps),
          () => (deps.cobaltDownload || downloadViaCobalt)(videoId, "video", mp4Dest, sourceDeps),
          () => (deps.invidiousDownload || downloadViaInvidious)(videoId, "video", mp4Dest, sourceDeps),
          () => (deps.innertubeDownload || downloadViaInnertube)(videoId, "video", mp4Dest, sourceDeps),
          () => tryApiSource(videoUrl, "video", mp4Dest, MAX_VIDEO_SIZE, sourceDeps),
          () => (deps.ytdlpDownload || downloadViaYtDlp)(videoId, "video", mp4Dest, sourceDeps)
        ];
        const reasons = [];
        for (const runBackup of backupRuns) {
          try {
            if (legacyRemainingMs(sourceDeps) <= 0) throw timeoutError("Legacy deadline");
            const r = await withHardCap(runBackup(), Math.max(1, legacyRemainingMs(sourceDeps)), "Video backup");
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
    const remaining = remainingBudget(fallbackStartedAt, fallbackBudgetMs);
    if (remaining <= 0) {
      recordFailure(source.id, source.label, timeoutError("Fallback budget"));
      continue;
    }
    try {
      const sourceCapMs = Math.min(sourceBudgetMs, remaining);
      const result = await withHardCap(withAbortTimeout(
        (signal) => source.run({ ...deps, ...legacyDeps(), signal }),
        sourceCapMs,
        `${source.id} fallback`,
        deps.signal
      ), sourceCapMs + 500, `${source.id} fallback`);
      timing.fallbackMs = Date.now() - startedAt;
      await cacheVideoWin(result);
      return {
        ...result,
        source: source.id,
        height: result.height || 0,
        failures: orderedFailures(failureMap),
        timing: { ...timing, totalMs: Date.now() - startedAt, winner: source.id }
      };
    } catch (err) {
      recordFailure(source.id, source.label, err);
    }
  }

  throw aggregateSourceError(orderedFailures(failureMap), "All download sources failed");
  }
}

// ---------- fast sing: resolve race + streamed send (v2.9.47) ----------
// ZK Zihad: "_sing file ta full song dey ... sing file ta 5 sec
// speed Koro" — _sing keeps the FULL song (never a 30s preview;
// that is _music's job) but must land in ~5s. The legacy audio
// race downloads the whole file from up to 5 sources at once
// (they split one pipe five ways), then uploads it — download
// and upload run back-to-back. This path inverts it like the
// v2.9.41/46 music rounds:
//   1) RESOLVE race: Piped / Invidious / Innertube / Cobalt /
//      DavidCyril resolve in parallel; the first source that
//      yields a downloadable full-song URL whose stream opens
//      and sniffs as real media wins immediately (losers are
//      aborted). No full download is raced.
//   2) BITRATE pick: ~128kbps preferred (a 4-minute song is
//      ~3.8MB); when the estimate passes the ~15MB soft cap a
//      lower bitrate is chosen instead. The 26MB Messenger cap
//      stays the hard limit, and long songs are never rejected
//      for being long — only the bitrate adapts.
//   3) STREAMED send: the response body streams into the
//      Messenger upload at headers (download and upload
//      overlap), teed to a temp file on the side.
//   4) Send-first-verify-later (v2.9.46 music pattern): the
//      ack returns at once; the fetch-back verify runs in the
//      background and only a confirmed-invisible verdict
//      resends (teed file -> legacy download -> caption floor).
// Any pre-ack failure falls through to the legacy race +
// sequential fallback in fetchAndSend, so resilience is
// unchanged. ZK_FAST_SING=0 disables the fast path.
// v2.9.74 (Ohio live 2026-12-20 13:07-13:22: uploadMs
// up to 27089 for a 2.1MB audio — the Facebook upload
// dominates, not the download): prefer <=64kbps and cap
// the estimated size at ~4MB when alternatives exist.
const SING_TARGET_BITRATE_KBPS = 64;
const SING_SOFT_MAX_BYTES = 4 * 1024 * 1024;
const SING_RESOLVE_DEADLINE_MS = 6000;
const SING_STREAM_TIMEOUT_MS = 30000;
const SING_HEADER_TIMEOUT_MS = 3000;
const SING_FIRST_BYTE_TIMEOUT_MS = 3000;
// v2.9.62: one candidate's stream-open (headers + first
// byte) gets at most 4s; on cap the next candidate opens
// immediately. The whole sing command fails fast at 30s
// total instead of the 2-minute live wait.
const SING_OPEN_CAP_MS = 4000;
// v2.9.65: at most 3 candidate opens per resolve ROUND
// (was 3 per resolver — live round 2 burned its budget on
// 9 invidious opens and stretched to 34.1s). Opens draw
// from the round's remaining budget, round-robin across
// settled resolvers, so legacy always keeps its slice.
const SING_MAX_OPENS_PER_ROUND = 3;
const SING_TOTAL_BUDGET_MS = 30000;
const VIDEO_TOTAL_BUDGET_MS = 45000;
// v2.9.68: when every failure is network-class (the SG
// DNS/egress failure mode), the whole resolve+download
// retries once after 3s inside a raised total — a
// transient resolver/egress hiccup gets a second chance
// instead of an instant "download failed".
const SING_RETRY_TOTAL_BUDGET_MS = 45000;
const VIDEO_RETRY_TOTAL_BUDGET_MS = 60000;
const MEDIA_RETRY_DELAY_MS = 3000;
const CHUNK_TIMEOUT_MS = 6000;
const CHUNK_ATTEMPTS = 2; // one retry per chunk
const SING_SEND_TIMEOUT_MS = 20000;
const SING_VERIFY_TIMEOUT_MS = 800;

function slog(line) {
  try { console.log(`[ZK Sing] ${line}`); } catch (_) { /* logging must never break a send */ }
}

function parseDurationToSeconds(value) {
  if (Number.isFinite(value)) return Math.max(0, Math.round(value));
  const parts = String(value || "").trim().split(":").map((p) => Number(p));
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function normalizeBitrateKbps(value) {
  const n = Number(value) || 0;
  if (n <= 0) return 0;
  return n > 1000 ? Math.round(n / 1000) : Math.round(n);
}

function singEstBytes(candidate, durationSeconds) {
  const declared = Number(candidate?.contentLength || candidate?.estBytes || 0);
  if (declared > 0) return declared;
  const kbps = normalizeBitrateKbps(candidate?.bitrateKbps ?? candidate?.bitrate);
  const dur = Number(durationSeconds) || 0;
  return kbps > 0 && dur > 0 ? Math.round(kbps * 125 * dur) : 0;
}

// Pick the full-song candidate closest to ~128kbps that fits
// the ~15MB soft cap (a lower bitrate wins for long songs).
// Unknown bitrate/size scores neutrally — it never beats a
// known-good 128kbps candidate, but it is still usable.
// Candidates whose known size passes the 26MB Messenger cap
// are dropped. Duration never disqualifies a candidate:
// _sing is the full song, however long it runs.
// v2.9.62: ranked candidate list — proxied URLs first
// (reachable from SG), then the bitrate/size score. The
// resolve loop opens them in this order, max 3 per resolver.
function rankSingCandidates(candidates, durationSeconds = 0, source = null) {
  return (Array.isArray(candidates) ? candidates : [])
    .filter((c) => c && c.url)
    .map((c) => {
      const bitrateKbps = normalizeBitrateKbps(c.bitrateKbps ?? c.bitrate);
      const estBytes = singEstBytes(c, durationSeconds);
      const mp4a = /mp4a|audio\/mp4|m4a/i.test(`${c.format || ""} ${c.mimeType || ""} ${c.codec || ""}`);
      // v2.9.74: known-size <=4MB first, unknown size
      // next, known >4MB last (only picked when nothing
      // smaller exists). Within a tier <=64kbps wins —
      // upload time dominates, so smaller beats richer.
      const sizeTier = estBytes === 0 ? 1 : estBytes <= SING_SOFT_MAX_BYTES ? 0 : 2;
      const bitrateScore = bitrateKbps <= 0
        ? 30
        : bitrateKbps <= SING_TARGET_BITRATE_KBPS
          ? (SING_TARGET_BITRATE_KBPS - bitrateKbps) * 0.25
          : 20 + (bitrateKbps - SING_TARGET_BITRATE_KBPS);
      return { ...c, bitrateKbps, estBytes, urlKind: c.urlKind || urlKindOf(c.url, source), score: sizeTier * 1000 + bitrateScore - (mp4a ? 5 : 0) };
    })
    .filter((c) => c.estBytes === 0 || c.estBytes <= MAX_AUDIO_SIZE)
    // v2.9.72 (Ohio live: invidious direct googlevideo
    // timeout/403): proxy audio first for EVERY source,
    // invidious direct last — piped proxy leads.
    .sort((a, b) => (a.urlKind === "proxy" ? 0 : 1) - (b.urlKind === "proxy" ? 0 : 1) || a.score - b.score);
}

function pickSingCandidate(candidates, durationSeconds = 0) {
  return rankSingCandidates(candidates, durationSeconds)[0] || null;
}

function sniffMediaHead(buf) {
  if (!buf || buf.length < 4) return false;
  const head = buf.subarray(0, Math.min(buf.length, 16));
  const ascii = head.toString("latin1");
  const isFtyp = head.length >= 8 && ascii.slice(4, 8) === "ftyp";
  const isMp3 = ascii.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  const isOgg = ascii.startsWith("OggS");
  const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  const isRiff = ascii.startsWith("RIFF");
  return isFtyp || isMp3 || isOgg || isWebm || isRiff;
}

function fastSingEnabled(deps = {}) {
  if (deps.fastSing === false) return false;
  if (deps.fastSing === true) return true;
  if (process.env.ZK_FAST_SING === "0") return false;
  // A downloadWithSources seam means a caller/test owns the
  // download step — never bypass it with the streamed path.
  if (deps.downloadWithSources) return false;
  return true;
}

// --- sing resolvers: each yields full-song candidates ---

async function resolveSingViaPiped(videoId, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("piped", pipedStreamPool(deps), deps)
    .slice(0, deps.singInstanceSlice ?? 4);
  return raceInstances("piped", instances, async (base, signal) => {
    const data = await getJson(`${base}/streams/${videoId}`, {
      // v2.9.65: round-2 piped per-instance cap 4s (cmf
      // search answered in ~2.3s live; its resolve timed
      // out at the generic clock).
      timeoutMs: deps.singRound === 2
        ? (deps.round2PipedTimeoutMs ?? 4000)
        : (deps.singResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS),
      // v2.9.71: shared resolver deadline — retries draw
      // from the same remaining budget.
      deadlineAt: deps.resolverDeadlineAt,
      signal: signal || deps.signal
    });
    const candidates = (Array.isArray(data?.audioStreams) ? data.audioStreams : [])
      .filter((s) => s?.url)
      .map((s) => {
        // cmf returns pipedproxy URLs already; rewrite raw
        // googlevideo URLs to the proxy shape, keeping the
        // direct URL for the HTTP-400 fallback.
        const urls = pipedStreamUrls(s.url, base);
        return {
          url: urls.url,
          directUrl: urls.directUrl,
          urlKind: urls.urlKind,
          bitrate: s.bitrate,
          format: s.mimeType || s.codec || "audio",
          contentLength: Number(s.contentLength || s.size || 0)
        };
      });
    if (!candidates.length) throw new Error("No suitable format found");
    return { title: data.title || null, durationSeconds: Number(data.duration || 0), candidates, instance: base };
  }, deps);
}

async function resolveSingViaInvidious(videoId, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("invidious", instancePool("invidious", deps), deps)
    .slice(0, deps.singInstanceSlice ?? 4);
  return raceInstances("invidious", instances, async (base, signal) => {
    const data = await getJson(
      `${base}/api/v1/videos/${videoId}?fields=title,lengthSeconds,adaptiveFormats,formatStreams`,
      { timeoutMs: deps.singResolveTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, deadlineAt: deps.resolverDeadlineAt, signal: signal || deps.signal }
    );
    const candidates = (Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [])
      .filter((f) => f?.url && /^audio\//i.test(f.type || ""))
      .map((f) => ({
        url: f.url,
        // v2.9.70: instance rides along so kind ranking
        // can prefer the local proxy per-instance
        // (chocolatemoo proxy-first, darkness direct).
        instance: base,
        bitrate: f.bitrate,
        format: f.type,
        contentLength: Number(f.contentLength || f.clen || 0)
      }));
    const hasAnyFormat = candidates.length > 0 ||
      (Array.isArray(data?.formatStreams) && data.formatStreams.length > 0);
    // v2.9.67: darkness' local=true proxy redirect strips
    // the host (guaranteed failure) — its direct candidates
    // above carry the resolve there.
    if (hasAnyFormat && invidiousLocalProxyEnabled(base)) {
      // v2.9.65: local=true makes the instance proxy the
      // stream — reachable from SG where direct googlevideo
      // times out. The companion 400s on absent itags, so
      // proxy candidates are built only for audio itags in
      // this response (140 included when present), each
      // carrying its direct URL for the HTTP-400 fallback.
      const audioFormats = (Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [])
        .filter((f) => f?.url && /^audio\//i.test(f.type || ""));
      const byItag = new Map(audioFormats.filter((f) => f.itag).map((f) => [Number(f.itag), f]));
      const bestAudio = [...audioFormats].sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
      const proxyItags = [...byItag.keys()];
      if (!byItag.has(140) && bestAudio) proxyItags.unshift(140);
      for (const itag of proxyItags) {
        const match = byItag.get(itag) || bestAudio;
        candidates.push({
          url: `${base}/latest_version?id=${videoId}&itag=${itag}&local=true`,
          directUrl: match?.url || null,
          instance: base,
          bitrate: Number(match?.bitrate) || 128000,
          format: match?.type || "audio/mp4",
          urlKind: "proxy"
        });
      }
    }
    if (!candidates.length) throw new Error("No suitable format found");
    return { title: data.title || null, durationSeconds: Number(data.lengthSeconds || 0), candidates, instance: base };
  }, deps);
}

function singCandidatesFromInnertube(resolved) {
  const adaptive = Array.isArray(resolved?.adaptive) ? resolved.adaptive : [];
  const fromAdaptive = adaptive
    .filter((f) => f && f.url && f.hasAudio && !f.hasVideo)
    .map((f) => ({
      url: f.url,
      bitrate: f.bitrate,
      format: f.mimeType || "audio",
      contentLength: Number(f.contentLength || 0)
    }));
  if (fromAdaptive.length) return fromAdaptive;
  return (Array.isArray(resolved?.candidates) ? resolved.candidates : [])
    .filter((c) => c && c.url && c.kind === "audio")
    .map((c) => ({ url: c.url, bitrate: c.bitrate || 0, format: c.format || "audio" }));
}

async function resolveSingViaInnertube(videoId, deps = {}) {
  // v2.9.71: the client walk draws from the shared
  // resolver deadline when one is set.
  const timeoutMs = deps.resolverDeadlineAt
    ? Math.max(1, Math.min(deps.singInnertubeTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, deps.resolverDeadlineAt - Date.now()))
    : (deps.singInnertubeTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS);
  if (deps.innertubeResolve) {
    const resolved = await withTimeout(deps.innertubeResolve(videoId, "audio"), timeoutMs, "Innertube resolve", deps.signal);
    const candidates = singCandidatesFromInnertube(resolved);
    if (!candidates.length) throw new Error("No suitable format found");
    return { title: resolved.title || null, durationSeconds: Number(resolved.durationSeconds || 0), candidates, instance: null };
  }
  const clients = deps.singInnertubeClients ||
    (deps.singRound === 2 ? ROUND2_INNERTUBE_CLIENTS : (deps.innertubeClients || INNERTUBE_CLIENTS).slice(0, 2));
  const startedAt = Date.now();
  let lastErr;
  for (const clientType of clients) {
    if (deps.signal?.aborted) break;
    const remaining = remainingBudget(startedAt, timeoutMs);
    if (remaining <= 0) break;
    try {
      const resolved = await withAbortTimeout(
        (signal) => innertubeResolveClient(clientType, videoId, "audio", { ...deps, signal, innertubeClientTimeoutMs: remaining, innertubeInfoTimeoutMs: remaining }),
        remaining,
        "Innertube resolve",
        deps.signal
      );
      const candidates = singCandidatesFromInnertube(resolved);
      if (!candidates.length) throw new Error("No suitable format found");
      return { title: resolved.title || null, durationSeconds: Number(resolved.durationSeconds || 0), candidates, instance: null };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Innertube resolve failed");
}

async function resolveSingViaCobalt(videoId, deps = {}) {
  const getJson = deps.fetchJson || fetchJson;
  const instances = orderInstances("cobalt", instancePool("cobalt", deps), deps);
  // v2.9.71: ONE deadline for every instance POST +
  // tunnel verify + retry (Ohio: cobalt logged
  // ms=20102/27798 against 3000/8000 caps because each
  // step re-armed its own clock).
  const cobaltDeadlineAt = deps.resolverDeadlineAt
    ?? (Date.now() + (deps.singCobaltTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS));
  const cobaltBudgetMs = Math.max(1, cobaltDeadlineAt - Date.now());
  const cobaltStartedAt = Date.now();
  // v2.9.62: round 2 collects tunnel candidates from up to
  // 3 instances — live SG, the single cobalt tunnel's open
  // hung and the round had nothing else to try.
  const wantCandidates = deps.singRound === 2 ? 3 : 1;
  const candidates = [];
  let title = null;
  let lastErr;
  for (const base of instances) {
    if (deps.signal?.aborted) break;
    if (candidates.length >= wantCandidates) break;
    if (remainingBudget(cobaltStartedAt, cobaltBudgetMs) <= 0) break;
    const startedAt = Date.now();
    try {
      const data = await getJson(`${base}/`, {
        method: "POST",
        body: {
          url: `https://www.youtube.com/watch?v=${videoId}`,
          downloadMode: "audio",
          audioFormat: "mp3",
          audioBitrate: String(SING_TARGET_BITRATE_KBPS)
        },
        headers: { "Content-Type": "application/json" },
        timeoutMs: Math.min(cobaltBudgetMs, remainingBudget(cobaltStartedAt, cobaltBudgetMs)),
        deadlineAt: cobaltDeadlineAt,
        signal: deps.signal
      });
      let url = data?.url || null;
      if (!url && Array.isArray(data?.picker)) url = data.picker.find((p) => p?.url)?.url || null;
      if (!url) throw new Error(data?.error?.code || "API did not return a download link");
      // v2.9.69: verify the tunnel delivers bytes before
      // it counts as a candidate (empty tunnel = fall
      // through to the next instance).
      if (cobaltVerifyEnabled(deps)) {
        // v2.9.71: verify draws from the same deadline —
        // no fresh 4s on top of a slow POST.
        const verifyRemainingMs = cobaltDeadlineAt - Date.now();
        if (verifyRemainingMs <= 0) throw timeoutError("Cobalt resolve");
        await verifyCobaltTunnel(url, {
          ...deps,
          cobaltTunnelVerifyMs: Math.min(
            deps.cobaltTunnelVerifyMs ?? COBALT_TUNNEL_VERIFY_MS,
            verifyRemainingMs
          )
        });
      }
      recordInstanceResult("cobalt", base, true, Date.now() - startedAt, deps);
      if (!title && data.filename) title = String(data.filename).replace(/\.[^.]+$/, "");
      candidates.push({ url, bitrateKbps: SING_TARGET_BITRATE_KBPS, format: "audio/mpeg", instance: base, urlKind: "proxy" });
    } catch (err) {
      lastErr = err;
      if (!deps.signal?.aborted) recordInstanceResult("cobalt", base, false, Date.now() - startedAt, deps, err);
    }
  }
  if (candidates.length) {
    return { title, durationSeconds: 0, candidates, instance: candidates[0].instance };
  }
  throw lastErr || new Error("Cobalt download failed");
}

async function resolveSingViaApi(videoId, deps = {}) {
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  // v2.9.71: shared resolver deadline bounds the API call.
  const apiTimeoutMs = deps.resolverDeadlineAt
    ? Math.max(1, Math.min(deps.singApiTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS, deps.resolverDeadlineAt - Date.now()))
    : (deps.singApiTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS);
  const resolveApi = deps.resolveApi || ((url, t) => downloadViaApi(url, t, { attempts: 1, timeoutMs: apiTimeoutMs, signal: deps.signal }));
  const apiResult = await resolveApi(videoUrl, "audio");
  if (!apiResult?.downloadUrl) throw new Error("API did not return a download link");
  return {
    title: apiResult.title || null,
    durationSeconds: 0,
    candidates: [{ url: apiResult.downloadUrl, bitrateKbps: 0, format: "audio/mpeg" }],
    instance: null
  };
}

// v2.9.67 evidence order: piped (cmf proxy) first,
// invidious direct second, innertube/api next, cobalt
// last (its tunnel returned 0 bytes in the VM evidence)
// — all under the same 3s per-resolver / 6s total budgets
// as video.
const SING_RESOLVERS = [
  { id: "piped", label: "Piped server", run: resolveSingViaPiped },
  { id: "invidious", label: "Invidious server", run: resolveSingViaInvidious },
  { id: "innertube", label: "YouTube server", run: resolveSingViaInnertube },
  { id: "api", label: "Song server (MP3 API)", run: resolveSingViaApi },
  { id: "cobalt", label: "Cobalt server", run: resolveSingViaCobalt }
];

// v2.9.49 round-2 sing resolver: yt-dlp's format dump gives
// direct googlevideo audio URLs; the stream-open sniff in
// resolveSingAudio still gates the win, so a dead URL can
// never be sent as a song.
async function resolveSingViaYtDlp(videoId, deps = {}) {
  // v2.9.69: the dump child dies at the round's
  // per-resolver cap (round 2: 8s), not at the wider
  // 10s yt-dlp resolve allowance.
  const dumpTotalMs = Math.min(
    deps.round2YtDlpResolveTimeoutMs ?? ROUND2_YTDLP_RESOLVE_TIMEOUT_MS,
    deps.singYtDlpCapMs ?? Infinity,
    // v2.9.71: shared resolver deadline.
    deps.resolverDeadlineAt ? Math.max(1, deps.resolverDeadlineAt - Date.now()) : Infinity
  );
  const dump = await ytDlpDumpWithClients(
    videoId,
    deps,
    deps.round2YtDlpClients || ROUND2_YTDLP_CLIENTS,
    dumpTotalMs
  );
  const candidates = (Array.isArray(dump?.formats) ? dump.formats : [])
    .filter((f) => f?.url && f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
    .map((f) => ({
      url: f.url,
      bitrate: Math.round(Number(f.abr || f.tbr || 0) * 1000),
      format: f.mimeType || `audio/${f.ext || "mp4"}`,
      contentLength: Number(f.filesize || f.filesize_approx || 0)
    }));
  if (!candidates.length) throw new Error("No suitable format found");
  return {
    title: dump.title || null,
    durationSeconds: Number(dump.duration || 0),
    candidates,
    instance: null
  };
}

const SING_RESOLVERS_ROUND2 = [
  ...SING_RESOLVERS.filter((r) => r.id !== "cobalt"),
  { id: "ytdlp", label: "YouTube (yt-dlp)", run: resolveSingViaYtDlp },
  ...SING_RESOLVERS.filter((r) => r.id === "cobalt")
];

// Open the winner's stream: headers land, the first bytes are
// sniffed as real media (an HTML bot page can never be sent
// as a song), and every chunk is teed to a temp file so the
// async-verify resend can reuse the exact bytes.
async function openSingStream(candidate, deps = {}) {
  const fetchStreamImpl = deps.fetchStreamImpl || zkWeb.fetchStream;
  const streamStartedAt = Date.now();
  // v2.9.61: the whole open (headers + priming sniff) draws
  // from ONE open budget. Before, each priming chunk re-armed
  // a fresh first-byte clock, so a trickle of tiny chunks
  // could stretch the open far past the resolve deadline.
  const openBudgetMs = deps.singOpenBudgetMs ?? Infinity;
  const openRemainingMs = () => (Number.isFinite(openBudgetMs)
    ? remainingBudget(streamStartedAt, openBudgetMs)
    : Infinity);
  const headerTimeoutMs = Math.min(deps.singHeaderTimeoutMs ?? SING_HEADER_TIMEOUT_MS, openRemainingMs());
  const { stream } = await withTimeout(fetchStreamImpl(candidate.url, {
    maxBytes: MAX_AUDIO_SIZE,
    timeoutMs: deps.singStreamTimeoutMs ?? SING_STREAM_TIMEOUT_MS,
    headerTimeoutMs,
    signal: deps.signal,
    label: "Sing audio",
    headers: { ...browserHeaders(candidate.url), Range: "bytes=0-" },
    filenamePrefix: "zk-sing",
    fallbackExt: /mpeg|mp3/i.test(candidate.format || "") ? ".mp3" : ".m4a",
    fallbackContentType: /mpeg|mp3/i.test(candidate.format || "") ? "audio/mpeg" : "audio/mp4",
    fetchImpl: deps.fetchImpl,
    // v2.9.67: fresh-connection stall retry rides its own
    // dispatcher (zkWeb.fetchWithTimeout honors it).
    ...(deps.dispatcher ? { dispatcher: deps.dispatcher } : {})
  }), headerTimeoutMs + 500, "Sing stream headers", deps.signal);
  await fs.ensureDir(TMP_DIR);
  const teePath = path.join(TMP_DIR, `zk_sing_tee_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp3`);
  const tee = { path: teePath, bytes: 0, complete: false, doneAt: null, startedAt: streamStartedAt };
  let resolveTee;
  tee.done = new Promise((resolve) => { resolveTee = resolve; });
  const finishTee = (complete) => {
    if (tee.doneAt !== null) return;
    tee.complete = complete;
    tee.doneAt = Date.now();
    resolveTee(tee);
  };

  const { Readable } = require("stream");
  const writeStream = fs.createWriteStream(teePath);
  writeStream.on("error", () => { tee.complete = false; });
  // v2.9.61: the tee is best-effort — a drain that never
  // fires must not stall the priming sniff (it could wait
  // forever before). On timeout the tee is marked broken
  // and priming continues without it.
  let teeBroken = false;
  const writeChunk = (chunk) =>
    new Promise((resolve) => {
      if (teeBroken) return resolve();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        teeBroken = true;
        tee.complete = false;
        done();
      }, 1000);
      if (typeof timer.unref === "function") timer.unref();
      try {
        if (!writeStream.write(chunk)) writeStream.once("drain", done);
        else done();
      } catch (_) {
        teeBroken = true;
        done();
      }
    });

  // Prime the stream BEFORE the resolver may win: pull the
  // first bytes now and sniff them, so an HTML bot page or a
  // dead URL rejects this candidate immediately instead of
  // failing mid-upload. Primed chunks are yielded first.
  const iterator = stream[Symbol.asyncIterator]();
  const pending = [];
  let head = Buffer.alloc(0);
  let streamDone = false;
  try {
    while (head.length < 16) {
      const nextTimeoutMs = Math.min(deps.singFirstByteTimeoutMs ?? SING_FIRST_BYTE_TIMEOUT_MS, openRemainingMs());
      if (nextTimeoutMs <= 0) throw timeoutError("Sing stream open");
      const next = await withTimeout(iterator.next(), nextTimeoutMs, "Sing first byte", deps.signal);
      if (next.done) {
        streamDone = true;
        break;
      }
      const buf = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      tee.bytes += buf.length;
      if (tee.bytes > MAX_AUDIO_SIZE) throw new Error("File too large for Messenger");
      await writeChunk(buf);
      pending.push(buf);
      head = Buffer.concat([head, buf]);
    }
    if (head.length === 0 || !sniffMediaHead(head)) {
      throw new Error(head.length === 0 ? "Downloaded file is empty" : "Server returned invalid media (not audio/video)");
    }
  } catch (err) {
    writeStream.destroy();
    finishTee(false);
    if (typeof stream.destroy === "function") stream.destroy();
    await fs.remove(teePath).catch(() => {});
    throw err;
  }

  async function* teeGen() {
    let completed = false;
    try {
      for (const p of pending) yield p;
      if (!streamDone) {
        for (;;) {
          // Per-chunk stall bound: a stream that goes silent
          // mid-song fails fast instead of hanging the upload.
          const next = await withTimeout(iterator.next(), deps.singChunkStallMs ?? STALL_CHECK_MS, "Sing stream stall", deps.signal);
          if (next.done) break;
          const buf = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
          tee.bytes += buf.length;
          if (tee.bytes > MAX_AUDIO_SIZE) throw new Error("File too large for Messenger");
          await writeChunk(buf);
          yield buf;
        }
      }
      completed = true;
    } finally {
      // Runs on completion, on error, and when the consumer
      // destroys the stream early — tee.done always settles.
      if (completed) writeStream.end();
      else writeStream.destroy();
      finishTee(completed && !teeBroken);
    }
  }

  const wrapped = Readable.from(teeGen());
  wrapped.filename = stream.filename || "zk-sing.mp3";
  wrapped.contentType = stream.contentType || "audio/mpeg";
  // streamMs covers headers + first-byte sniff: the moment
  // the upload can actually start.
  return { stream: wrapped, tee, streamMs: Date.now() - streamStartedAt, streamStartedAt };
}

// Resolve race: every resolver starts at once; completions are
// consumed in finish order and the first whose picked
// candidate opens as a real media stream wins (losers are
// aborted). A dead/slow winner URL never blocks the next
// finished resolver.
async function runSingResolveRound(videoId, deps, opts, round) {
  const resolvers = deps.singResolvers || (round === 2 ? SING_RESOLVERS_ROUND2 : SING_RESOLVERS);
  const deadlineMs = round === 2
    ? (deps.round2SingResolveDeadlineMs ?? ROUND2_SING_RESOLVE_DEADLINE_MS)
    : (deps.singResolveDeadlineMs ?? SING_RESOLVE_DEADLINE_MS);
  const perResolverMs = round === 2
    ? (deps.round2SingPerResolverTimeoutMs ?? ROUND2_SING_PER_RESOLVER_TIMEOUT_MS)
    : (deps.singPerResolverTimeoutMs ?? PER_RESOLVER_TIMEOUT_MS);
  deps = {
    ...deps,
    singRound: round,
    // v2.9.70: one cooldown-skip log set per sing round.
    cooldownSkipSeen: deps.cooldownSkipSeen || new Set(),
    singYtDlpCapMs: perResolverMs,
    singInstanceSlice: round === 2 ? (deps.round2SingInstanceSlice ?? 8) : (deps.singInstanceSlice ?? 4),
    singInnertubeTimeoutMs: round === 2
      ? (deps.round2SingPerResolverTimeoutMs ?? ROUND2_SING_PER_RESOLVER_TIMEOUT_MS)
      : deps.singInnertubeTimeoutMs
  };
  const startedAt = Date.now();
  const roundDeadlineAt = startedAt + deadlineMs;
  const controller = new AbortController();
  const link = linkAbort(controller, deps.signal);
  const failures = opts.failuresRef || [];
  const maxOpens = deps.singMaxOpensPerRound ?? SING_MAX_OPENS_PER_ROUND;

  // v2.9.71: event-driven round with a hard budget
  // timer (mirrors the video round that settles at
  // budget+500). Ohio live: cobalt logged ms=20102
  // against a 3000ms cap and the round logged
  // resolveMs=20103/27798 against 6000/12000 budgets —
  // the old loop only processed settles between serial
  // opens, so a resolver that settled at its cap was
  // logged (and its candidates opened) only after the
  // opens ahead of it drained. Now: every resolver
  // settles in its own handler at its real settle time,
  // each resolver shares ONE deadline
  // (min(perResolverMs, round remaining)) that aborts
  // its in-flight HTTP, opens run in parallel (up to
  // maxOpens) the moment a resolver settles — piped's
  // best candidate opens immediately instead of waiting
  // for the round — and a ref'd budget timer finishes
  // the round at deadlineMs with pending resolvers
  // aborted, never awaited.
  return await new Promise((resolveRound) => {
    const pending = new Set();
    const openQueue = [];
    let opensUsed = 0;
    let activeOpens = 0;
    let finished = false;

    const budgetTimer = setTimeout(() => {
      if (finished) return;
      slog(`resolve deadline round=${round} pending=${[...pending].map((i) => resolvers[i].id).join(",")} resolveMs=${Date.now() - startedAt}`);
      finish(null);
    }, deadlineMs);

    function finish(won) {
      if (finished) {
        // A parallel open that completed after the win:
        // its stream/tee must not leak.
        if (won?.stream) {
          try { won.stream.destroy(); } catch (_) {}
          if (won.tee?.path) fs.remove(won.tee.path).catch(() => {});
        }
        return;
      }
      finished = true;
      clearTimeout(budgetTimer);
      slog(`resolve budget round=${round} resolveBudgetMs=${deadlineMs} perResolverMs=${perResolverMs} abortedResolvers=${pending.size} resolveMs=${Date.now() - startedAt}`);
      controller.abort(new Error("Sing resolve settled"));
      link.unlink();
      if (won) return resolveRound(won);
      const err = aggregateSourceError(
        failures.length ? failures : [{ source: "sing", label: "Song sources", reason: "network timeout" }],
        "All sing resolve sources failed"
      );
      err.singFailures = failures;
      resolveRound(err);
    }

    const maybeFinish = () => {
      if (finished) return;
      if (pending.size === 0 && activeOpens === 0 && (openQueue.length === 0 || opensUsed >= maxOpens)) {
        finish(null);
      }
    };

    const doOpen = (candidate, capMs, extraDeps = {}) => withHardCap(withAbortTimeout((signal) => openSingStream(candidate, {
      ...deps,
      ...extraDeps,
      signal,
      singOpenBudgetMs: capMs,
      singHeaderTimeoutMs: Math.min(deps.singHeaderTimeoutMs ?? SING_HEADER_TIMEOUT_MS, capMs),
      singFirstByteTimeoutMs: Math.min(deps.singFirstByteTimeoutMs ?? SING_FIRST_BYTE_TIMEOUT_MS, capMs)
    }), capMs, "Sing stream open", controller.signal), capMs, "Sing stream open");
    // v2.9.67: a stalled proxied open (timeout / fetch
    // failure, not an HTTP answer, not empty/invalid media)
    // earns ONE fresh-connection retry inside the same open
    // slot; a dead/empty tunnel never revives, so those
    // break immediately.
    const isStallishOpenError = (err) => {
      if (errorStatus(err)) return false;
      const msg = String(err?.message || err || "");
      if (/empty|invalid media|too large/i.test(msg)) return false;
      return /stall|timed?\s*out|timeout|abort|fetch failed|network|ECONN|ENOTFOUND|socket|other side closed/i.test(msg);
    };

    const tryOpenCandidate = async (entry) => {
      const { resolver, value, durationSeconds } = entry;
      const candidate = entry.ranked[entry.idx];
      const openAttempts = candidate.urlKind === "proxy" ? 2 : 1;
      for (let attempt = 1; attempt <= openAttempts; attempt++) {
        if (finished) return null;
        const remainingMs = remainingBudget(startedAt, deadlineMs);
        if (remainingMs <= 0) return null;
        const capMs = Math.min(deps.singOpenCapMs ?? SING_OPEN_CAP_MS, remainingMs);
        try {
          let effective = candidate;
          let opened;
          try {
            opened = await doOpen(candidate, capMs, attempt > 1 ? { dispatcher: zkWeb.freshIpv4Dispatcher() } : {});
          } catch (openErr) {
            const status = errorStatus(openErr);
            // v2.9.71: proxy 403 retries the direct URL
            // in the same slot, like the HTTP 400 shape.
            if ((status !== 400 && status !== 403) || !candidate.directUrl || candidate.directUrl === candidate.url) throw openErr;
            slog(`resolve proxy HTTP ${status} source=${resolver.id} retrying direct`);
            const retryRemainingMs = remainingBudget(startedAt, deadlineMs);
            if (retryRemainingMs <= 0) throw openErr;
            effective = { ...candidate, url: candidate.directUrl, urlKind: "direct" };
            opened = await doOpen(effective, Math.min(capMs, retryRemainingMs));
          }
          const resolveMs = Date.now() - startedAt;
          slog(`resolve round=${round} winner=${resolver.id} kind=${effective.urlKind} bitrateKbps=${effective.bitrateKbps || "?"} estMB=${effective.estBytes ? (effective.estBytes / 1048576).toFixed(1) : "?"} durationSec=${durationSeconds || "?"} resolveMs=${resolveMs} streamMs=${opened.streamMs} resolveBudgetMs=${deadlineMs} abortedResolvers=${pending.size} opensUsed=${opensUsed}`);
          return {
            source: resolver.id,
            label: resolver.label,
            title: value.title || null,
            durationSeconds,
            candidate: effective,
            stream: opened.stream,
            tee: opened.tee,
            streamStartedAt: opened.streamStartedAt,
            resolveMs,
            streamMs: opened.streamMs,
            failures
          };
        } catch (err) {
          if (finished) return null;
          failures.push({ source: resolver.id, label: resolver.label, reason: shortReason(err) });
          slog(`resolve candidate rejected source=${resolver.id} kind=${candidate.urlKind} capMs=${capMs} reason=${shortReason(err)} ${failSuffix(err, hostOfUrl(candidate.url))}`);
          if (!isStallishOpenError(err)) break;
        }
      }
      return null;
    };

    // v2.9.71: opens pump in parallel — up to maxOpens
    // concurrent stream-opens, first bytes win. A slow
    // candidate's 4s cap no longer serializes the round
    // behind it (Ohio: piped candidate rejected at cap
    // while other candidates sat unopened).
    const isInvidiousDirect = (e) => e.resolver.id === "invidious" &&
      e.ranked[e.idx] && e.ranked[e.idx].urlKind !== "proxy";
    const pipedPending = () => [...pending].some((i) => resolvers[i].id === "piped");
    const pumpOpens = () => {
      while (!finished && activeOpens < maxOpens && opensUsed < maxOpens && openQueue.length) {
        // v2.9.72: piped proxy audio opens first;
        // invidious direct googlevideo opens last and
        // never burns an open slot while piped is still
        // pending (Ohio timeout/403) — if piped times
        // out, round 2 retries piped before legacy.
        const eligible = openQueue
          .map((e, i) => i)
          .filter((i) => !(isInvidiousDirect(openQueue[i]) && pipedPending()));
        if (!eligible.length) return;
        let pickIdx = eligible[0];
        for (const qi of eligible) {
          const rankOf = (e) => (isInvidiousDirect(e) ? 100 : 0) + (RESOLVER_PRIORITY[e.resolver.id] ?? 9);
          if (rankOf(openQueue[qi]) < rankOf(openQueue[pickIdx])) pickIdx = qi;
        }
        const [entry] = openQueue.splice(pickIdx, 1);
        opensUsed++;
        activeOpens++;
        tryOpenCandidate(entry)
          .then((won) => {
            activeOpens--;
            if (won) return finish(won);
            if (finished) return;
            entry.idx++;
            if (entry.idx < entry.ranked.length && opensUsed < maxOpens) openQueue.push(entry);
            pumpOpens();
            maybeFinish();
          })
          .catch(() => {
            activeOpens--;
            if (finished) return;
            pumpOpens();
            maybeFinish();
          });
      }
      maybeFinish();
    };

    const processSettled = (settled) => {
      pending.delete(settled.i);
      const resolver = resolvers[settled.i];
      const resolverMs = Date.now() - (settled.startedAt || startedAt);
      if (finished) return;
      if (!settled.ok) {
        slog(`resolver round=${round} ${resolver.id} FAIL ms=${resolverMs} reason=${shortReason(settled.err)} ${failSuffix(settled.err, resolverDnsHost(resolver.id, deps))}`);
        failures.push({ source: resolver.id, label: resolver.label, reason: shortReason(settled.err) });
        pumpOpens();
        maybeFinish();
        return;
      }
      const value = settled.value || {};
      slog(`resolver round=${round} ${resolver.id} ok candidates=${Array.isArray(value.candidates) ? value.candidates.length : 0} ms=${resolverMs}`);
      const durationSeconds = Number(value.durationSeconds || opts.durationSeconds || 0);
      const ranked = rankSingCandidates(value.candidates, durationSeconds, resolver.id)
        .slice(0, deps.singMaxOpenCandidates ?? 3);
      if (!ranked.length) {
        failures.push({ source: resolver.id, label: resolver.label, reason: shortReason(new Error("No suitable format found")) });
        maybeFinish();
        return;
      }
      openQueue.push({ resolver, value, durationSeconds, ranked, idx: 0 });
      // v2.9.71: open immediately on settle — piped's
      // best candidate starts downloading while slower
      // resolvers are still pending for fallback.
      pumpOpens();
    };

    resolvers.forEach((resolver, i) => {
      const resolverStartedAt = Date.now();
      pending.add(i);
      // v2.9.71: ONE deadline per resolver =
      // min(perResolverMs, round remaining); the abort
      // signal + resolverDeadlineAt make every inner
      // step (POST, verify, retry, instance walk) draw
      // from it.
      const resolverDeadlineAt = Math.min(resolverStartedAt + perResolverMs, roundDeadlineAt);
      // v2.9.75: hard cap race around the abort timeout —
      // a resolver awaiting a non-abortable promise (yt-dlp
      // child, DNS, instance refresh) settles as FAIL at
      // perResolverMs+250 instead of logging ms=33290
      // against an 8000 cap (Ohio 13:45).
      withHardCap(withAbortTimeout(
        (signal) => resolver.run(videoId, { ...deps, signal, resolverDeadlineAt }),
        Math.max(1, resolverDeadlineAt - resolverStartedAt),
        `${resolver.id} resolve`,
        controller.signal
      ), Math.max(1, resolverDeadlineAt - resolverStartedAt) + 250, `${resolver.id} resolve`).then(
        (value) => processSettled({ i, ok: true, value, startedAt: resolverStartedAt }),
        (err) => processSettled({ i, ok: false, err, startedAt: resolverStartedAt })
      );
    });
    if (!resolvers.length) finish(null);
  }).then((result) => {
    if (result instanceof Error) throw result;
    return result;
  });
}

// Two-round sing resolve (v2.9.49): round 1 keeps the ~5s
// budgets; only when every resolver failed does round 2
// refresh the instance lists and retry wider (8s/resolver,
// 12s total, more instances, yt-dlp dump resolver added).
// v2.9.61: each round runs inside a hard outer abort-timeout
// at its deadline — live round 2 stretched to 31.9s because
// inner awaits (stream-open priming, tee drain) could outlive
// their clocks; the outer race settles the round on time and
// its abort propagates into every inner step.
async function resolveSingAudio(videoId, deps = {}, opts = {}) {
  const runRound = async (round) => {
    const deadlineMs = round === 2
      ? (deps.round2SingResolveDeadlineMs ?? ROUND2_SING_RESOLVE_DEADLINE_MS)
      : (deps.singResolveDeadlineMs ?? SING_RESOLVE_DEADLINE_MS);
    // Live failures array: if the outer deadline settles the
    // round before the inner one throws, the per-resolver
    // failures recorded so far still reach the error merge.
    const failuresRef = [];
    try {
      // v2.9.65: the WHOLE round (resolve + candidate
      // opens) settles inside one outer rejecting race at
      // the round budget (+250ms grace) — live round 2
      // logged resolveMs=34099 against 12000 because the
      // opens loop could outlive the inner deadline race.
      return await withHardCap(
        withAbortTimeout(
          (signal) => runSingResolveRound(videoId, { ...deps, signal }, { ...opts, failuresRef }, round),
          deadlineMs,
          `Sing resolve round ${round}`,
          deps.signal
        ),
        deadlineMs + 250,
        `Sing resolve round ${round}`
      );
    } catch (err) {
      if (!err.singFailures?.length && failuresRef.length) err.singFailures = failuresRef.slice();
      throw err;
    }
  };
  try {
    return await runRound(1);
  } catch (round1Err) {
    if (deps.disableRound2 || deps.signal?.aborted) throw round1Err;
    // v2.9.69: round 1 failed with EVERY resolver on a
    // network timeout — the host-side DNS/connect stall
    // signature. Flush the DNS caches and pause 2s so
    // round 2 starts on fresh lookups and sockets
    // instead of re-hitting the same stalled paths.
    if (allNetworkTimeoutFailures(round1Err.singFailures)) {
      const retryDelayMs = deps.allTimeoutRetryDelayMs ?? ALL_TIMEOUT_RETRY_DELAY_MS;
      slog(`round 1 all-network-timeout — flushing DNS cache, round 2 after ${retryDelayMs}ms`);
      try { (deps.clearDnsCache || zkWeb.clearDohCache)(); } catch (_) {}
      await sleepMs(retryDelayMs, deps.signal);
      if (deps.signal?.aborted) throw round1Err;
    }
    slog(`round 1 resolve failed — refreshing instance lists for round 2 (piped retried before legacy)`);
    // v2.9.67: refresh runs in the BACKGROUND under a hard
    // 2s rejecting race — round 2 starts immediately on
    // the cached lists (live refreshMs=21204 against a 2s
    // cap must not recur), and the refreshed pool serves
    // the next request.
    const refreshStartedAt = Date.now();
    withHardCap(
      refreshInstanceLists(deps),
      deps.instanceListTimeoutMs ?? 2000,
      "Instance list refresh"
    ).then(() => {
      slog(`instance refresh round=2 refreshMs=${Date.now() - refreshStartedAt}`);
    }).catch(() => {});
    try {
      const result = await runRound(2);
      result.failures = [...(round1Err.singFailures || []), ...(result.failures || [])];
      result.round = 2;
      return result;
    } catch (round2Err) {
      round2Err.singFailures = [...(round1Err.singFailures || []), ...(round2Err.singFailures || [])];
      throw round2Err;
    }
  }
}

async function verifySingVisible(api, threadID, messageID, stage, deps = {}) {
  if (!api || typeof api.zkVerifySent !== "function" || !messageID) return null;
  let verdict;
  try {
    verdict = await withTimeout(
      api.zkVerifySent(String(threadID), String(messageID)),
      deps.singVerifyTimeoutMs ?? SING_VERIFY_TIMEOUT_MS,
      "Sing verify"
    );
  } catch (err) {
    slog(`${stage} verify unavailable reason=${String((err && err.message) || err).slice(0, 80)}`);
    return null;
  }
  if (verdict === true) {
    slog(`${stage} verify=visible messageID=${messageID}`);
    return true;
  }
  if (verdict === null) {
    slog(`${stage} verify=unavailable messageID=${messageID}`);
    return null;
  }
  slog(`${stage} verify=not-visible messageID=${messageID}`);
  return false;
}

function singSendTimeout(promise, deps = {}) {
  return withTimeout(promise, deps.singSendTimeoutMs ?? SING_SEND_TIMEOUT_MS, "Sing audio send");
}

// Streamed full-song send. Returns on the send ack; the
// fetch-back verify continues in the background
// (result.pendingVerify) and only a confirmed-invisible
// verdict resends — teed file first, legacy download next,
// caption text as the guaranteed-visible floor.
async function sendSingFast({ videoId, title, channel, message, event, api, searchMs = 0, durationSeconds = 0 }, deps = {}) {
  const startedAt = Date.now();
  const resolved = await resolveSingAudio(videoId, deps, { durationSeconds });
  const finalTitle = resolved.title || title || "Unknown title";
  const caption = mediaCaption("audio", finalTitle, channel, durationSeconds || resolved.durationSeconds);
  const teePath = resolved.tee.path;
  let legacyDest = null;

  const sendFileRoute = async () => {
    let filePath = null;
    const tee = await Promise.race([
      resolved.tee.done,
      new Promise((resolve) => setTimeout(() => resolve(resolved.tee), deps.singTeeWaitMs ?? 3000))
    ]);
    if (tee.complete && tee.bytes > 0) {
      filePath = teePath;
    } else {
      legacyDest = path.join(TMP_DIR, `zk_${videoId}_${Date.now()}.mp3`);
      const download = deps.downloadWithSources || downloadWithSources;
      const result = await download({ videoId, type: "audio", dest: legacyDest }, deps);
      filePath = result.sendPath;
    }
    const sent = await singSendTimeout(
      message.reply({ body: caption, attachment: fs.createReadStream(filePath) }),
      deps
    );
    slog(`audio-file sent messageID=${(sent && sent.messageID) || "?"} source=${resolved.source}`);
    return sent;
  };

  const captionFloor = async () => {
    const sent = await singSendTimeout(message.reply(caption), deps);
    slog(`caption floor sent messageID=${(sent && sent.messageID) || "?"}`);
    return sent;
  };

  const scheduleVerify = (messageID, stage, onInvisible) => {
    const p = (async () => {
      const verdict = await verifySingVisible(api, event.threadID, messageID, stage, deps);
      if (verdict === false) {
        slog(`${stage} async resend start`);
        const resent = await onInvisible();
        // v2.9.78: a background resend that lands marks
        // the single outcome — no later route may emit
        // a failure for this request.
        if (deps.mediaOutcome) deps.mediaOutcome.markSent(resent && typeof resent === "object" ? { ...resent, via: "verify-resend" } : { via: "verify-resend" });
        return resent;
      }
      if (verdict === true && deps.mediaOutcome) deps.mediaOutcome.markSent({ via: "verify-visible" });
      return verdict;
    })()
      .catch((err) => {
        slog(`${stage} async verify FAIL reason=${String((err && err.message) || err).slice(0, 80)}`);
        return null;
      })
      .finally(async () => {
        // v2.9.78: cache the song before the temp files
        // go — a repeat sing then sends from cache.
        try {
          const tee = await Promise.race([
            resolved.tee.done,
            new Promise((resolve) => setTimeout(() => resolve(resolved.tee), deps.singTeeWaitMs ?? 3000))
          ]);
          if (tee.complete && tee.bytes > 0) {
            await singCachePut(videoId, teePath, { title: finalTitle, channel }, deps);
          } else if (legacyDest) {
            await singCachePut(videoId, legacyDest, { title: finalTitle, channel }, deps);
          }
        } catch (_) {}
        await fs.remove(teePath).catch(() => {});
        if (legacyDest) await fs.remove(legacyDest).catch(() => {});
      });
    if (deps.mediaOutcome) deps.mediaOutcome.trackPending(p);
    return p;
  };

  // v2.9.77: parallel pre-download for known-size
  // songs >1MB. The streamed send overlaps download +
  // upload on ONE connection; when that connection
  // collapses (Ohio 15:02: downloadMs=18292 on a 1.4MB
  // song) the whole send crawls. Four parallel Range
  // chunks fetch the file first, then the upload reads
  // from disk. Any parallel failure falls back to the
  // streamed send untouched (the winner stream has not
  // been consumed yet).
  const knownBytes = Number(resolved.candidate?.estBytes || resolved.candidate?.contentLength || 0);
  if (knownBytes > PARALLEL_MIN_BYTES && !deps.disableSingParallelDownload) {
    const parallelDest = path.join(TMP_DIR, `zk_sing_par_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp3`);
    const parallelStartedAt = Date.now();
    try {
      const rangeDownload = deps.downloadRangeParallel || downloadRangeParallel;
      const chunkBytes = Math.ceil(knownBytes / 4);
      await withTimeout(rangeDownload(resolved.candidate.url, parallelDest, MAX_AUDIO_SIZE, deps, {
        concurrency: 4,
        chunkSize: chunkBytes,
        firstChunkBytes: chunkBytes,
        collapseMinMbps: 0,
        stallCheckMs: 0,
        deadlineMs: deps.singParallelTimeoutMs ?? 15000,
        chunkTimeoutMs: deps.singParallelTimeoutMs ?? 15000,
        signal: deps.signal
      }), (deps.singParallelTimeoutMs ?? 15000) + 500, "Sing parallel download", deps.signal);
      await (deps.validateFile || validateMediaFile)(parallelDest);
      const parStat = await fs.stat(parallelDest);
      const downloadMs = Date.now() - parallelStartedAt;
      slog(`parallel download chunks=4 downloadMs=${downloadMs} bytes=${parStat.size}`);
      if (resolved.stream && typeof resolved.stream.destroy === "function") resolved.stream.destroy();
      legacyDest = parallelDest;
      const sendStartedAtPar = Date.now();
      const sentPar = await singSendTimeout(
        message.reply({ body: caption, attachment: fs.createReadStream(parallelDest) }),
        deps
      );
      const uploadMs = Date.now() - sendStartedAtPar;
      const totalMs = (searchMs || 0) + (Date.now() - startedAt);
      slog(`audio-file sent messageID=${(sentPar && sentPar.messageID) || "?"} source=${resolved.source} via=parallel`);
      slog(`timing searchMs=${searchMs || 0} resolveMs=${resolved.resolveMs} streamMs=${resolved.streamMs} downloadMs=${downloadMs} uploadMs=${uploadMs} totalMs=${totalMs} winner=${resolved.source} via=parallel chunks=4 sizeMB=${(parStat.size / 1048576).toFixed(1)}`);
      const pendingVerifyPar = scheduleVerify(sentPar && sentPar.messageID, "audio-file", captionFloor);
      const parResult = {
        ...sentPar,
        via: "parallel",
        source: resolved.source,
        timing: { searchMs: searchMs || 0, resolveMs: resolved.resolveMs, streamMs: resolved.streamMs, downloadMs, uploadMs, totalMs, winner: resolved.source },
        pendingVerify: pendingVerifyPar
      };
      if (deps.mediaOutcome) deps.mediaOutcome.markSent(parResult);
      return parResult;
    } catch (parErr) {
      slog(`parallel download FAIL reason=${shortReason(parErr)} — streamed send`);
      await fs.remove(parallelDest).catch(() => {});
      if (deps.signal?.aborted) throw parErr;
    }
  }

  const form = {
    body: caption,
    attachment: resolved.stream,
    effect: "magic",
    text_effect_id: "5",
    text_effect_ids: ["5"]
  };
  const sendStartedAt = Date.now();
  let sent;
  try {
    sent = await singSendTimeout(message.reply(form), deps);
  } catch (sendErr) {
    // Streamed send failed before ack: the teed file (when
    // complete) is the alternate route; anything else goes
    // back to the legacy chain in fetchAndSend.
    const tee = await Promise.race([
      resolved.tee.done,
      new Promise((resolve) => setTimeout(() => resolve(resolved.tee), deps.singTeeWaitMs ?? 3000))
    ]);
    if (!tee.complete || tee.bytes === 0) {
      await fs.remove(teePath).catch(() => {});
      throw sendErr;
    }
    sent = await sendFileRoute();
    const uploadMs = Date.now() - sendStartedAt;
    const downloadMs = Math.max(0, (resolved.tee.doneAt || Date.now()) - resolved.streamStartedAt);
    const totalMs = (searchMs || 0) + (Date.now() - startedAt);
    slog(`timing searchMs=${searchMs || 0} resolveMs=${resolved.resolveMs} streamMs=${resolved.streamMs} downloadMs=${downloadMs} uploadMs=${uploadMs} totalMs=${totalMs} winner=${resolved.source} via=audio-file`);
    const pendingVerify = scheduleVerify(sent && sent.messageID, "audio-file", captionFloor);
    const fileResult = {
      ...sent,
      via: "audio-file",
      source: resolved.source,
      timing: { searchMs: searchMs || 0, resolveMs: resolved.resolveMs, streamMs: resolved.streamMs, downloadMs, uploadMs, totalMs, winner: resolved.source },
      pendingVerify
    };
    if (deps.mediaOutcome) deps.mediaOutcome.markSent(fileResult);
    return fileResult;
  }
  const uploadMs = Date.now() - sendStartedAt;
  const downloadMs = Math.max(0, (resolved.tee.doneAt || Date.now()) - resolved.streamStartedAt);
  const totalMs = (searchMs || 0) + (Date.now() - startedAt);
  const sizeMB = resolved.tee.bytes ? (resolved.tee.bytes / 1048576).toFixed(1) : "?";
  slog(`timing searchMs=${searchMs || 0} resolveMs=${resolved.resolveMs} streamMs=${resolved.streamMs} downloadMs=${downloadMs} uploadMs=${uploadMs} totalMs=${totalMs} winner=${resolved.source} bitrateKbps=${resolved.candidate.bitrateKbps || "?"} sizeMB=${sizeMB}`);
  const pendingVerify = scheduleVerify(sent && sent.messageID, "audio-stream", async () => {
    const resent = await sendFileRoute();
    const verdict = await verifySingVisible(api, event.threadID, resent && resent.messageID, "audio-file", deps);
    if (verdict === false) return captionFloor();
    return verdict;
  });
  const streamResult = {
    ...sent,
    via: "audio-stream",
    source: resolved.source,
    timing: { searchMs: searchMs || 0, resolveMs: resolved.resolveMs, streamMs: resolved.streamMs, downloadMs, uploadMs, totalMs, winner: resolved.source },
    pendingVerify
  };
  if (deps.mediaOutcome) deps.mediaOutcome.markSent(streamResult);
  return streamResult;
}

// _sing argument shape (same flow as _music): a bare query
// sends the best match directly; -c/--count/count <n> shows
// the numbered list (clamped 1-10, default 5).
function parseSingArgs(args) {
  const rest = (Array.isArray(args) ? args : []).slice();
  let count = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "-c" || rest[i] === "--count" || rest[i] === "count") {
      const parsed = parseInt(rest[i + 1], 10);
      count = Number.isNaN(parsed) ? 5 : Math.min(Math.max(parsed, 1), 10);
      rest.splice(i, 2);
      break;
    }
  }
  return { count, query: rest.join(" ").trim() };
}

// ---------- main flow ----------

// Thumbnail fetch for the cover-card helper below (buildCoverFile),
// hard-capped so a slow thumbnail can never delay a caller.
// _sing/_video no longer send cover cards; the helper stays in
// place for cover-card callers (the _sticker cover flow renders
// through zkFca.buildMusicCoverCard directly).
async function fetchThumbBuffer(videoId, deps = {}) {
  if (deps.fetchThumb) return deps.fetchThumb(videoId);
  try {
    const thumbRes = await mediaFetch(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, {
      headers: { "User-Agent": UA },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined
    }, deps);
    if (thumbRes.ok) return Buffer.from(await thumbRes.arrayBuffer());
  } catch (_) {}
  return null;
}

async function buildCoverFile(videoId, coverTitle, deps, thumbPromise) {
  try {
    const buildMusicCoverCard = deps.buildMusicCoverCard || require("./zkFca.js").buildMusicCoverCard;
    const thumbBuffer = thumbPromise ? await thumbPromise.catch(() => null) : null;
    const card = await buildMusicCoverCard({
      title: coverTitle,
      channel: "",
      duration: "",
      thumbnailBuffer: thumbBuffer
    });
    if (!card) return null;
    const coverPath = path.join(TMP_DIR, `zk_cover_${videoId}_${Date.now()}.jpg`);
    await fs.ensureDir(TMP_DIR);
    await fs.writeFile(coverPath, card);
    return coverPath;
  } catch (_) {
    return null;
  }
}

// Short caption for the media send: "🎵 <title> — <artist>"
// when an artist/channel is known and not already part of the
// title, else just the title. Upstream titles can carry newlines
// and extra spaces — collapse them so the title stays one line.
// 2026-12-24 (user): time on both sides under the title —
// "⏱ 0:00 / 3:45" — so the song/video length in minutes is
// visible. Only when the duration is known; never fake 0:00/0:00.
function mediaCaption(type, title, artist, durationSeconds) {
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const cleanTitle = clean(title) || "Unknown title";
  const cleanArtist = clean(artist);
  const icon = type === "audio" ? "🎵" : "🎬";
  let caption = cleanArtist && !cleanTitle.toLowerCase().includes(cleanArtist.toLowerCase())
    ? `${icon} ${cleanTitle} — ${cleanArtist}`
    : `${icon} ${cleanTitle}`;
  const secs = typeof durationSeconds === "string"
    ? parseDurationToSeconds(durationSeconds)
    : Math.floor(Number(durationSeconds) || 0);
  if (secs > 0) caption += `\n⏱ 0:00 / ${formatDuration(secs)}`;
  return caption;
}

async function fetchAndSend({ type, videoId, title, channel, message, event, api, searchMs = 0, durationSeconds = 0 }, deps = {}) {
  const isAudio = type === "audio";
  const ext = isAudio ? "mp3" : "mp4";
  const download = deps.downloadWithSources || module.exports.downloadWithSources || downloadWithSources;

  // User request (2026-12-18): no cover card, no progress box —
  // _sing/_video send only the finished media with a short
  // one-line caption. The ⏳ → ✅/❌ reaction on the user's
  // message is the only progress signal while the download races.
  let withReactionFeedback = deps.withReactionFeedback;
  if (!withReactionFeedback) {
    try {
      withReactionFeedback = require("./zkFca.js").withReactionFeedback;
    } catch (_) {
      // Reactions are cosmetic — feedback wiring must never break a send.
      withReactionFeedback = async (_ctx, fn) => fn();
    }
  }

  const fetchStartedAt = Date.now();
  // v2.9.62: sing fails fast at 30s total (search included)
  // instead of the 2-minute live wait; legacy inherits only
  // what the deadline has left. v2.9.68: an all-network
  // failure retries the whole resolve+download once after
  // 3s inside a raised total (sing 45s / video 60s).
  const baseTotalBudgetMs = isAudio
    ? (deps.singTotalBudgetMs ?? SING_TOTAL_BUDGET_MS)
    : (deps.videoTotalBudgetMs ?? VIDEO_TOTAL_BUDGET_MS);
  const retryTotalBudgetMs = isAudio
    ? (deps.singRetryTotalBudgetMs ?? SING_RETRY_TOTAL_BUDGET_MS)
    : (deps.videoRetryTotalBudgetMs ?? VIDEO_RETRY_TOTAL_BUDGET_MS);
  const retryDelayMs = deps.mediaRetryDelayMs ?? MEDIA_RETRY_DELAY_MS;
  const deadlineForAttempt = (attempt) => {
    const budgetMs = attempt === 0 ? baseTotalBudgetMs : retryTotalBudgetMs;
    // v2.9.75: a blackhole search (up to the 26s wall
    // cap) must not eat the whole resolve window — live
    // searchMs=39482 left a 1s fast-path cap and the
    // song failed before resolving. Search time past
    // 15s no longer subtracts from the fetch budget.
    const searchChargeMs = isAudio ? Math.min(searchMs || 0, 15000) : 0;
    return fetchStartedAt + Math.max(1000, budgetMs - searchChargeMs);
  };

  // v2.9.78: one outcome spans fast path, legacy
  // route, background verify/resend and retries —
  // first success wins, later failures are suppressed.
  const outcome = deps.mediaOutcome || createMediaOutcome();
  const odeps = { ...deps, mediaOutcome: outcome };

  return withReactionFeedback({ message, api, event }, async () => {
    // v2.9.78 song cache: a repeat sing sends from
    // cache (downloadMs=0) before any resolver runs.
    if (isAudio && !deps.disableSingCache) {
      const cached = await singCacheGet(videoId, odeps).catch(() => null);
      if (cached) {
        try {
          const caption = mediaCaption("audio", title || cached.title || "Unknown title", channel || cached.channel, durationSeconds || cached.durationSeconds);
          const sendStartedAtCache = Date.now();
          const sentCache = await singSendTimeout(
            message.reply({ body: caption, attachment: fs.createReadStream(cached.path) }),
            odeps
          );
          const uploadMsCache = Date.now() - sendStartedAtCache;
          const totalMsCache = (searchMs || 0) + (Date.now() - fetchStartedAt);
          slog(`timing searchMs=${searchMs || 0} resolveMs=0 streamMs=0 downloadMs=0 uploadMs=${uploadMsCache} totalMs=${totalMsCache} winner=cache via=cache-file`);
          const cacheResult = {
            ...sentCache,
            via: "cache-file",
            source: "cache",
            timing: { searchMs: searchMs || 0, resolveMs: 0, streamMs: 0, downloadMs: 0, uploadMs: uploadMsCache, totalMs: totalMsCache, winner: "cache" },
            pendingVerify: Promise.resolve(null)
          };
          outcome.markSent(cacheResult);
          return cacheResult;
        } catch (cacheErr) {
          slog(`cache send FAIL reason=${shortReason(cacheErr)} — live routes`);
          singCache.delete(videoId);
        }
      }
    }
    for (let attempt = 0; ; attempt++) {
    const deadlineAt = deadlineForAttempt(attempt);
    const remainingMs = () => remainingBudget(fetchStartedAt, deadlineAt - fetchStartedAt);
    const dest = path.join(TMP_DIR, `zk_${videoId}_${Date.now()}_${attempt}.${ext}`);
    // v2.9.47 fast sing: resolve race + streamed full-song
    // send (~5s). Any pre-ack failure falls through to the
    // legacy race/fallback below.
    if (isAudio && fastSingEnabled(deps)) {
      try {
        return await withHardCap(
          sendSingFast({ videoId, title, channel, message, event, api, searchMs, durationSeconds }, odeps),
          remainingMs(),
          "Sing total"
        );
      } catch (fastErr) {
        // v2.9.78: a send that already landed (ack, or a
        // background resend still in flight) suppresses
        // the legacy route entirely.
        if (await outcomeSettled(outcome, odeps)) {
          slog(`outcome suppressed route=legacy reason=already-sent`);
          return outcome.result;
        }
        slog(`fast path FAIL reason=${shortReason(fastErr)} totalMs=${(searchMs || 0) + (Date.now() - fetchStartedAt)} retry=${attempt} — legacy route`);
      }
    }
    if (outcome.sent) return outcome.result;
    let sendPath = dest;
    let downloadSucceeded = false;
    try {
      const result = await withHardCap(download({ videoId, type, dest }, isAudio
        ? { ...odeps, legacyBudgetMs: Math.min(deps.legacyBudgetMs ?? LEGACY_AUDIO_BUDGET_MS, remainingMs()), totalDeadlineAt: deadlineAt }
        : { ...odeps, videoTotalBudgetMs: remainingMs() }),
      remainingMs(),
      isAudio ? "Sing total" : "Video total");
      downloadSucceeded = true;
      const finalTitle = result.title || title || "Unknown title";
      sendPath = result.sendPath;
      const audioAsVideo = Boolean(result.audioAsVideo);
      if (result.timing) {
        const fast = result.timing.fast;
        console.log(
          `[ZK Media] ${type} ${videoId} source=${result.source} totalMs=${result.timing.totalMs} raceMs=${result.timing.raceMs ?? "n/a"}` +
          (fast
            ? ` fastWinner=${result.source}:${fast.winnerHeight || "?"}p downloadMs=${fast.downloadMs} probeMs=${fast.probeMs} probes=[${(fast.probes || []).map((p) => `${p.source}:${p.height || "?"}p@${p.ok ? p.mbps + "MB/s" : "FAIL"}`).join(",")}]`
            : "")
        );
      }

      const stat = await fs.stat(sendPath).catch(() => null);
      if (!stat || stat.size === 0) throw new Error("Downloaded file is empty");

      const caption =
        mediaCaption(type, finalTitle, result.channel || channel, durationSeconds || result.durationSeconds) +
        (audioAsVideo ? " (sent as video)" : "");

      const form = {
        body: caption,
        attachment: fs.createReadStream(sendPath)
      };
      // Messenger send effect: music = magic sparkles, video = confetti
      form.effect = isAudio ? "magic" : "confetti";
      form.text_effect_id = isAudio ? "5" : "4";
      form.text_effect_ids = [form.text_effect_id];

      // v2.9.78: a background resend may have landed
      // while the legacy download ran — never send a
      // second copy.
      if (outcome.sent) {
        slog(`outcome suppressed route=legacy-send reason=already-sent`);
        return outcome.result;
      }

      // v2.9.22: log the Messenger send itself (size + ms) —
      // the 6-minute live case hid a 31s send of a 28MB file;
      // the 480p cap shrinks this directly.
      const sendStartedAt = Date.now();
      let sent;
      try {
        sent = await message.reply(form);
      } catch (sendErr) {
        // Effect/attachment combo fail hole plain file pathao
        sent = await message.reply({
          body: caption,
          attachment: fs.createReadStream(sendPath)
        });
      }
      const uploadMs = Date.now() - sendStartedAt;
      console.log(
        `[ZK Media] send ${type} ${videoId} sizeMB=${(stat.size / 1048576).toFixed(1)} sendMs=${uploadMs} source=${result.source || "?"}`
      );
      if (!isAudio) {
        const downloadMs = result.timing?.totalMs ?? 0;
        try {
          console.log(`[ZK Media] video timing searchMs=${searchMs || 0} downloadMs=${downloadMs} uploadMs=${uploadMs} totalMs=${(searchMs || 0) + downloadMs + uploadMs} winner=${result.source || "?"}`);
        } catch (_) {}
      }
      if (isAudio) {
        const downloadMs = result.timing?.totalMs ?? 0;
        slog(`timing searchMs=${searchMs || 0} resolveMs=0 streamMs=0 downloadMs=${downloadMs} uploadMs=${uploadMs} totalMs=${(searchMs || 0) + downloadMs + uploadMs} winner=${result.source || "?"} via=legacy-file`);
        // v2.9.78: cache before the finally-block removes
        // the temp file — repeat sing sends from cache.
        await singCachePut(videoId, sendPath, { title: finalTitle, channel: result.channel || channel, durationSeconds: durationSeconds || result.durationSeconds }, odeps);
      }
      const legacyResult = {
        ...sent,
        via: "legacy-file",
        source: result.source || null,
        timing: {
          searchMs: searchMs || 0,
          downloadMs: result.timing?.totalMs ?? 0,
          uploadMs,
          totalMs: (searchMs || 0) + (result.timing?.totalMs ?? 0) + uploadMs,
          winner: result.source || null
        },
        pendingVerify: Promise.resolve(null)
      };
      outcome.markSent(legacyResult);
      return legacyResult;
    } catch (err) {
      // v2.9.78: first success wins — a send that
      // landed (or a background resend still in flight)
      // suppresses this failure entirely.
      if (await outcomeSettled(outcome, odeps)) {
        slog(`outcome suppressed route=legacy reason=already-sent`);
        return outcome.result;
      }
      // v2.9.62: totalMs is logged on failure too — the next
      // live run is judgeable without screenshots.
      const totalMs = (searchMs || 0) + (Date.now() - fetchStartedAt);
      // v2.9.68: one whole-download retry when EVERY
      // failure is network-class and the raised total still
      // has room after the pause. A download that
      // succeeded but failed to send never retries (the
      // message may already have landed). v2.9.70: an
      // all-network-TIMEOUT failure pauses 5s (Ohio's
      // blackhole outlasts 3s); other network-class
      // failures keep the 3s pause. The pause counts
      // inside the raised budget via deadlineForAttempt.
      const allTimeoutFailure = Array.isArray(err?.failures) && err.failures.length
        ? allNetworkTimeoutFailures(err.failures)
        : /network timeout|timed?\s*out/i.test(shortReason(err));
      const pauseMs = allTimeoutFailure
        ? (deps.allTimeoutDownloadPauseMs ?? ALL_TIMEOUT_DOWNLOAD_PAUSE_MS)
        : retryDelayMs;
      const retryRemainingMs = deadlineForAttempt(1) - Date.now();
      if (
        attempt === 0 &&
        !downloadSucceeded &&
        !deps.disableMediaRetry &&
        isAllNetworkClassFailure(err) &&
        retryRemainingMs > pauseMs + 1000
      ) {
        try {
          console.log(`[ZK Media] ${type} ${videoId} retry=1 afterMs=${pauseMs} reason=${shortReason(err)} totalBudgetMs=${retryTotalBudgetMs}`);
        } catch (_) {}
        await fs.remove(dest).catch(() => {});
        if (sendPath !== dest) await fs.remove(sendPath).catch(() => {});
        await sleepMs(pauseMs);
        continue;
      }
      if (isAudio) slog(`timing searchMs=${searchMs || 0} resolveMs=0 streamMs=0 downloadMs=0 uploadMs=0 totalMs=${totalMs} winner=none via=failed retry=${attempt}`);
      else console.log(`[ZK Media] video ${videoId} totalMs=${totalMs} winner=none via=failed retry=${attempt} reason=${shortReason(err)}`);
      throw err;
    } finally {
      await fs.remove(dest).catch(() => {});
      if (sendPath !== dest) await fs.remove(sendPath).catch(() => {});
    }
    }
  });
}

// v2.9.73: sing blackhole ride-out. Search succeeded
// but every resolver/download died network-timeout
// (Ohio egress blackhole) — one automatic FULL retry
// after an 8s pause with a fresh budget before the
// error reply. The retry's search rides the 10-minute
// search cache, so it costs no new search round. The
// internal fetchAndSend retry already ran inside the
// first attempt; this outer retry exists because the
// blackhole outlasts the raised 45s budget.
const SING_BLACKHOLE_RETRY_DELAY_MS = 8000;

function isSingBlackholeFailure(err) {
  if (!err) return false;
  if (Array.isArray(err.failures) && err.failures.length) {
    return allNetworkTimeoutFailures(err.failures);
  }
  return isAllNetworkClassFailure(err) && /network timeout|timed?\s*out/i.test(shortReason(err));
}

// v2.9.77: whole-search blackhole retry. Ohio 15:02:
// every search source timed out at once (egress
// blackhole), the user got the error box, and his
// manual re-ask seconds later succeeded. Now an
// all-network-timeout search pauses 6s and retries
// the WHOLE search once — the user sees only the ⏳
// reaction meanwhile; the error box appears only when
// the retry also fails. Applies to sing and ytb/video
// searches alike.
const SEARCH_BLACKHOLE_RETRY_DELAY_MS = 6000;

function isSearchBlackholeFailure(err) {
  if (!err) return false;
  if (Array.isArray(err.failures) && err.failures.length) {
    return allNetworkTimeoutFailures(err.failures);
  }
  return isAllNetworkClassFailure(err) && /network timeout|timed?\s*out/i.test(shortReason(err));
}

async function searchYouTubeWithBlackholeRetry(keyword, limit = 6, deps = {}, hooks = {}) {
  try {
    return await (deps.searchYouTube || searchYouTube)(keyword, limit, deps);
  } catch (err) {
    if (deps.disableSearchBlackholeRetry || deps.signal?.aborted || !isSearchBlackholeFailure(err)) throw err;
    const pauseMs = deps.searchBlackholeRetryDelayMs ?? SEARCH_BLACKHOLE_RETRY_DELAY_MS;
    try {
      console.log(`[ZK Media] search all-network-timeout — whole-search retry after ${pauseMs}ms`);
    } catch (_) {}
    if (typeof hooks.onRetry === "function") {
      try { await hooks.onRetry(); } catch (_) {}
    }
    await sleepMs(pauseMs, deps.signal);
    if (deps.signal?.aborted) throw err;
    return (deps.searchYouTube || searchYouTube)(keyword, limit, deps);
  }
}

async function singFetchWithBlackholeRetry(fetchArgs, deps = {}, research = null) {
  // v2.9.78: one outcome spans both attempts — a
  // background resend from attempt 1 that lands during
  // attempt 2 suppresses attempt 2's failure.
  const outcome = deps.mediaOutcome || createMediaOutcome();
  const odeps = { ...deps, mediaOutcome: outcome };
  try {
    return await (deps.fetchAndSend || fetchAndSend)(fetchArgs, odeps);
  } catch (err) {
    if (await outcomeSettled(outcome, odeps)) {
      slog(`outcome suppressed route=blackhole-retry reason=already-sent`);
      return outcome.result;
    }
    if (deps.disableSingBlackholeRetry || deps.signal?.aborted || !isSingBlackholeFailure(err)) throw err;
    const pauseMs = deps.singBlackholeRetryDelayMs ?? SING_BLACKHOLE_RETRY_DELAY_MS;
    try {
      console.log(`[ZK Sing] resolve all-network-timeout — full retry after ${pauseMs}ms (search from cache)`);
    } catch (_) {}
    await sleepMs(pauseMs, deps.signal);
    if (deps.signal?.aborted) throw err;
    if (await outcomeSettled(outcome, odeps)) return outcome.result;
    let retryArgs = fetchArgs;
    if (typeof research === "function") {
      try {
        const fresh = await research();
        if (fresh?.id) {
          retryArgs = {
            ...fetchArgs,
            videoId: fresh.id,
            title: fresh.title ?? fetchArgs.title,
            channel: fresh.channel ?? fetchArgs.channel,
            durationSeconds: fresh.durationSeconds ?? fetchArgs.durationSeconds
          };
        }
      } catch (_) { /* cache research failed: retry the same pick */ }
    }
    try {
      return await (deps.fetchAndSend || fetchAndSend)(retryArgs, odeps);
    } catch (retryErr) {
      if (await outcomeSettled(outcome, odeps)) return outcome.result;
      throw retryErr;
    }
  }
}

// v2.9.78 sing attempt ladder (bare _sing): attempt 1
// runs result #1 (fast path → legacy → blackhole
// retry); only when that whole attempt fails does the
// ladder pause 5s and run result #2 the same way.
// The ❌ reaction lands only after the ladder is
// exhausted. Worst case ~90s; the healthy path is
// unchanged. One outcome spans the ladder.
const SING_LADDER_PAUSE_MS = 5000;

async function singAttemptLadder(fetchArgsList, deps = {}, research = null) {
  const outcome = deps.mediaOutcome || createMediaOutcome();
  const odeps = { ...deps, mediaOutcome: outcome };
  let lastErr = null;
  for (let i = 0; i < fetchArgsList.length; i++) {
    if (i > 0) {
      const pauseMs = deps.singLadderPauseMs ?? SING_LADDER_PAUSE_MS;
      slog(`ladder attempt=${i + 1} videoId=${fetchArgsList[i].videoId} afterMs=${pauseMs} reason=${shortReason(lastErr)}`);
      await sleepMs(pauseMs, deps.signal);
      if (deps.signal?.aborted) throw lastErr;
      if (await outcomeSettled(outcome, odeps)) return outcome.result;
    }
    try {
      return await singFetchWithBlackholeRetry(fetchArgsList[i], odeps, i === 0 ? research : null);
    } catch (err) {
      if (await outcomeSettled(outcome, odeps)) return outcome.result;
      lastErr = err;
      if (deps.signal?.aborted) throw err;
    }
  }
  throw lastErr || new Error("Sing ladder exhausted");
}

// v2.9.79 video attempt ladder (bare/direct-link
// flows only): attempt 1 runs the given video (fast
// path with its all-403 round 2 → legacy); only when
// that whole attempt fails does the ladder pause 5s
// and run result #2. Number-pick flows keep the
// chosen video only — the user picked it.
const VIDEO_LADDER_PAUSE_MS = 5000;

async function videoAttemptLadder(fetchArgsList, deps = {}) {
  const outcome = deps.mediaOutcome || createMediaOutcome();
  const odeps = { ...deps, mediaOutcome: outcome };
  let lastErr = null;
  for (let i = 0; i < fetchArgsList.length; i++) {
    if (i > 0) {
      const pauseMs = deps.videoLadderPauseMs ?? VIDEO_LADDER_PAUSE_MS;
      try {
        console.log(`[ZK Media] video ladder attempt=${i + 1} videoId=${fetchArgsList[i].videoId} afterMs=${pauseMs} reason=${shortReason(lastErr)}`);
      } catch (_) {}
      await sleepMs(pauseMs, deps.signal);
      if (deps.signal?.aborted) throw lastErr;
      if (await outcomeSettled(outcome, odeps)) return outcome.result;
    }
    try {
      return await (deps.fetchAndSend || fetchAndSend)(fetchArgsList[i], odeps);
    } catch (err) {
      if (await outcomeSettled(outcome, odeps)) return outcome.result;
      lastErr = err;
      if (deps.signal?.aborted) throw err;
    }
  }
  throw lastErr || new Error("Video ladder exhausted");
}

// Direct-link video ladder: the linked video first;
// on total failure, one title search picks result #2
// (first different video) and tries that once before
// the ❌ reaction.
async function videoDirectLinkLadder(fetchArgs, deps = {}) {
  try {
    return await videoAttemptLadder([fetchArgs], deps);
  } catch (err) {
    if (deps.disableVideoLadder || deps.signal?.aborted) throw err;
    let title = fetchArgs.title || null;
    if (!title) {
      try {
        const info = await (deps.getVideoInfo || getVideoInfo)(fetchArgs.videoId, deps);
        title = info?.title || null;
      } catch (_) { /* no title: no ladder */ }
    }
    if (!title) throw err;
    let alt = null;
    try {
      const results = await (deps.searchYouTube || searchYouTube)(title, 6, deps);
      alt = (results || []).find((r) => r?.id && r.id !== fetchArgs.videoId) || null;
    } catch (_) { /* search failed: keep the original failure */ }
    if (!alt) throw err;
    const pauseMs = deps.videoLadderPauseMs ?? VIDEO_LADDER_PAUSE_MS;
    try {
      console.log(`[ZK Media] video ladder attempt=2 videoId=${alt.id} afterMs=${pauseMs} reason=${shortReason(err)}`);
    } catch (_) {}
    await sleepMs(pauseMs, deps.signal);
    if (deps.signal?.aborted) throw err;
    const outcome = deps.mediaOutcome || createMediaOutcome();
    if (await outcomeSettled(outcome, deps)) return outcome.result;
    return (deps.fetchAndSend || fetchAndSend)({
      ...fetchArgs,
      videoId: alt.id,
      title: alt.title ?? fetchArgs.title,
      channel: alt.channel ?? fetchArgs.channel,
      durationSeconds: parseDurationToSeconds(alt.time)
    }, { ...deps, mediaOutcome: outcome });
  }
}


// 2026-12-24 (ZK Zihad): _ytb/_video search list —
// duration at the side of every row, next-page system
// (react on the list edits the SAME message to the
// next page, reply "next" does the same), names only,
// no links. Results cached in the reply/reaction
// registration per message, 10-minute expiry.
const SEARCH_PAGE_SIZE = 6;
const SEARCH_MAX_RESULTS = 18;
const SEARCH_LIST_TTL_MS = 10 * 60 * 1000;
const searchReactState = new Map();

function searchListPages(results, pageSize = SEARCH_PAGE_SIZE) {
  return Math.max(1, Math.ceil((results?.length || 0) / (pageSize || SEARCH_PAGE_SIZE)));
}

function formatSearchListPage({ query, results = [], page = 1, pageSize = SEARCH_PAGE_SIZE } = {}) {
  const size = pageSize || SEARCH_PAGE_SIZE;
  const pages = searchListPages(results, size);
  const safePage = Math.min(Math.max(1, page || 1), pages);
  const start = (safePage - 1) * size;
  const rows = results.slice(start, start + size)
    .map((r, i) => `${start + i + 1}. ${r.title}${r.time && r.time !== "0:00" ? ` — ⏱ ${r.time}` : ""}`);
  const footer = [
    `👉 Reply with a number (${start + 1}-${start + rows.length}) to download.`,
    ...(pages > 1 ? [`📄 Page ${safePage}/${pages}${safePage < pages ? " — react or reply \"next\" for next page." : ""}`] : [])
  ];
  return zkBox({
    title: `${results.length} results for "${query}"`,
    icon: "🔍",
    sections: [{ lines: rows }, { lines: footer }]
  });
}

function deleteSearchRegistration(registry, messageID) {
  if (!registry || messageID == null || typeof registry.delete !== "function") return;
  registry.delete(String(messageID));
  if (typeof messageID !== "string") registry.delete(messageID);
  else if (/^\d+$/.test(messageID) && Number.isSafeInteger(Number(messageID)))
    registry.delete(Number(messageID));
}

function registerSearchList(entry, deps = {}) {
  const onReply = deps.onReplyRegistry || global.GoatBot?.onReply;
  if (!onReply || entry?.messageID == null || entry.messageID === "") return null;
  const onReaction = deps.onReactionRegistry || global.GoatBot?.onReaction;
  const now = deps.now ? deps.now() : Date.now();
  const record = {
    ...entry,
    messageID: String(entry.messageID),
    page: entry.page || 1,
    at: entry.at || now,
    expiresAt: entry.expiresAt || now + SEARCH_LIST_TTL_MS
  };
  deleteSearchRegistration(onReply, record.messageID);
  deleteSearchRegistration(onReaction, record.messageID);
  onReply.set(record.messageID, record);
  if (onReaction && record.page < searchListPages(record.results, record.pageSize))
    onReaction.set(record.messageID, record);
  return record;
}

function unregisterSearchList(messageID, deps = {}) {
  deleteSearchRegistration(deps.onReplyRegistry || global.GoatBot?.onReply, messageID);
  deleteSearchRegistration(deps.onReactionRegistry || global.GoatBot?.onReaction, messageID);
}

// Advance one page: edit the same list message in
// place; only when edit is unavailable/fails, send
// the new page fresh and unsend the old list.
async function advanceSearchList(Reply, { message, api, event } = {}, deps = {}) {
  const pages = searchListPages(Reply?.results, Reply?.pageSize);
  if (!Reply || (Reply.page || 1) >= pages) return false;
  const nextPage = (Reply.page || 1) + 1;
  const body = formatSearchListPage({ query: Reply.query, results: Reply.results, page: nextPage, pageSize: Reply.pageSize });
  const messageID = String(Reply.messageID || event?.messageID || "");
  const editMessage = deps.editMessage || (api && typeof api.editMessage === "function"
    ? (text, id) => api.editMessage(text, id) : null);
  if (messageID && editMessage) {
    try {
      await editMessage(body, messageID);
      Reply.page = nextPage;
      registerSearchList({ ...Reply, messageID }, deps);
      try { console.log(`[ZK Media] search page=${nextPage}/${pages} edit=ok`); } catch (_) {}
      return true;
    } catch (err) {
      try { console.log(`[ZK Media] search page=${nextPage}/${pages} edit=fail reason=${shortReason(err)} fallback=send-unsend`); } catch (_) {}
    }
  }
  if (!message || typeof message.reply !== "function") return false;
  const sent = await message.reply(body);
  if (sent?.messageID == null) return false;
  unregisterSearchList(messageID, deps);
  Reply.page = nextPage;
  Reply.messageID = String(sent.messageID);
  registerSearchList({ ...Reply }, deps);
  if (api && typeof api.unsendMessage === "function" && messageID) {
    try {
      const pending = api.unsendMessage(messageID);
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch (_) { /* best-effort */ }
  }
  return true;
}

// React on the list = next page (TikTok/GoatStore
// pattern). Only the list owner pages it; repeat
// reacts inside 2s / while paging are ignored.
async function handleSearchReaction({ event, Reaction, message, api } = {}, deps = {}) {
  if (!event || !Reaction || !Array.isArray(Reaction.results)) return false;
  if (!String(event.reaction || "").trim() && !(Number(event.reactionID) > 0)) return false;
  const reactorID = event.userID != null ? event.userID : event.senderID;
  if (Reaction.author == null || reactorID == null ||
      String(reactorID) !== String(Reaction.author)) return false;
  const now = deps.now ? deps.now() : Date.now();
  if (Reaction.expiresAt && now > Reaction.expiresAt) {
    unregisterSearchList(Reaction.messageID, deps);
    return false;
  }
  if ((Reaction.page || 1) >= searchListPages(Reaction.results, Reaction.pageSize)) return false;
  const messageID = String(Reaction.messageID || event.messageID || "");
  const guard = searchReactState.get(messageID) || { lastAt: 0, inFlight: false };
  if (guard.inFlight || now - guard.lastAt < 2000) return false;
  guard.inFlight = true;
  guard.lastAt = now;
  searchReactState.set(messageID, guard);
  try {
    return await advanceSearchList(Reaction, { message, api, event }, deps);
  } finally {
    guard.inFlight = false;
  }
}

async function handleRequestInner({ type, args, message, event, commandName, api }, deps = {}) {
  const isAudio = type === "audio";
  // v2.9.47: _sing follows the _music flow — a bare query
  // sends the best match's full song DIRECTLY; only
  // `-c <count>` shows the numbered list. _video keeps the
  // list-first flow.
  const { count, query } = isAudio
    ? parseSingArgs(args)
    : { count: 0, query: args.join(" ").trim() };
  const cmdName = isAudio ? "sing" : "video";

  if (!query) {
    return message.reply(simpleBox("Usage", [
      `/${cmdName} <${isAudio ? "song name" : "video name"}>`,
      ...(isAudio ? [`/${cmdName} -c 5 <song name> — choose from a list`] : []),
      `/${cmdName} <YouTube link>`
    ], "💡"));
  }

  // Direct YouTube link
  if (isYouTubeUrl(query)) {
    const videoId = extractVideoId(query);
    if (!videoId) return message.reply(simpleBox(isAudio ? "Sing" : "Video", ["Invalid YouTube link. Please give a valid link."], "❌"));
    try {
      // v2.9.79: direct-link video gets the result-#2
      // ladder; audio keeps the plain fetch (sing has
      // its own ladder on the bare-query flow).
      if (!isAudio) {
        return await videoDirectLinkLadder({ type, videoId, title: null, message, event, api }, deps);
      }
      return await fetchAndSend({ type, videoId, title: null, message, event, api }, deps);
    } catch (err) {
      // v2.9.78: final failure = ❌ reaction only.
      return failReact({ message, event, api }, err, type, deps);
    }
  }

  // Search by name. _sing caps the search phase at ~1.5s and
  // caches for 30 minutes (v2.9.47 speed round).
  const searchDeps = isAudio
    ? {
        ...deps,
        searchTimeoutMs: deps.searchTimeoutMs ?? SING_SEARCH_TIMEOUT_MS,
        searchCacheTtlMs: deps.searchCacheTtlMs ?? SING_SEARCH_CACHE_TTL_MS
      }
    : { ...deps, searchCacheTtlMs: deps.searchCacheTtlMs ?? SING_SEARCH_CACHE_TTL_MS };
  const limit = isAudio ? (count ? Math.min(count * 3, 30) : 6) : SEARCH_MAX_RESULTS;
  let results;
  const searchStartedAt = Date.now();
  try {
    // v2.9.77: an all-timeout search retries the whole
    // search once after 6s (⏳ reaction only) before
    // the error box — Ohio blackholes clear in seconds.
    results = await searchYouTubeWithBlackholeRetry(query, limit, searchDeps, {
      onRetry: async () => {
        if (api && typeof api.setMessageReaction === "function" && event?.messageID) {
          await api.setMessageReaction("⏳", event.messageID);
        }
      }
    });
  } catch (err) {
    // v2.9.78: final failure = ❌ reaction only.
    return failReact({ message, event, api }, err, type, deps);
  }
  const searchMs = Date.now() - searchStartedAt;
  if (!results.length) {
    return failReact({ message, event, api }, new Error(`no results for "${query}"`), type, deps);
  }

  // _sing bare query: best match's full song, directly.
  if (isAudio && !count) {
    // v2.9.78 attempt ladder: result #1 (fast →
    // legacy → blackhole retry), then result #2 after
    // a 5s pause. ❌ only when the ladder exhausts.
    const ladderArgs = results.slice(0, 2).map((picked) => ({
      type,
      videoId: picked.id,
      title: picked.title,
      channel: picked.channel,
      message,
      event,
      api,
      searchMs,
      durationSeconds: parseDurationToSeconds(picked.time)
    }));
    try {
      return await singAttemptLadder(ladderArgs, deps, async () => {
        // Cache-hit research: same normalized query, so
        // the retry re-picks without a new search round.
        const again = await (deps.searchYouTube || searchYouTube)(query, limit, searchDeps);
        const top = again?.[0];
        return top ? { ...top, durationSeconds: parseDurationToSeconds(top.time) } : null;
      });
    } catch (err) {
      return failReact({ message, event, api }, err, type, deps);
    }
  }

  // List shows numbered names + video/song length at
  // the side — no URLs, no channel lines. _video list
  // is text-only paged (2026-12-24 speed: no thumbnail
  // round-trips delaying the list; react/"next" edits
  // the same message to the next page).
  const pageSize = isAudio ? (count || SEARCH_PAGE_SIZE) : SEARCH_PAGE_SIZE;
  const body = formatSearchListPage({ query, results, page: 1, pageSize });

  const sent = await message.reply(body);
  try { console.log(`[ZK Media] ${type} list searchMs=${searchMs} results=${results.length} pageSize=${pageSize}`); } catch (_) {}

  if (sent?.messageID != null && sent.messageID !== "") {
    registerSearchList({
      commandName,
      messageID: String(sent.messageID),
      author: event.senderID,
      threadID: event.threadID,
      type,
      query,
      results,
      page: 1,
      pageSize,
      searchMs
    }, deps);
  }
}

const SING_REPLY_TTL_MS = 5 * 60 * 1000;

function deleteSingRegistration(Reply) {
  const onReply = global.GoatBot?.onReply;
  if (!onReply || !Reply || Reply.messageID == null) return;
  onReply.delete(String(Reply.messageID));
  if (typeof Reply.messageID !== "string") onReply.delete(Reply.messageID);
  else if (/^\d+$/.test(Reply.messageID) && Number.isSafeInteger(Number(Reply.messageID)))
    onReply.delete(Number(Reply.messageID));
}

async function handleReplyInner({ type, event, message, Reply, api }, deps = {}) {
  if (!Reply || Reply.author == null || event.senderID == null ||
      String(event.senderID) !== String(Reply.author)) return;
  if (Reply._zkConsumed) return;

  // TTL: a number reply to a stale list (at + 5min) never
  // downloads; the registration is dropped with the list.
  const now = deps.now ? deps.now() : Date.now();
  const expired = Reply.expiresAt
    ? now > Reply.expiresAt
    : Boolean(Reply.at && now - Reply.at > SING_REPLY_TTL_MS);

  const body = String(event.body || "").trim();
  // Reply "next" pages the list in place, never consumes it.
  if (!expired && /^next$/i.test(body)) {
    await advanceSearchList(Reply, { message, api, event }, deps);
    return;
  }
  // Strict number only: "1abc" / "1.5" cancel, never pick 1.
  const choice = /^\d+$/.test(body) ? Number(body) : NaN;
  const results = Reply.results || [];

  // Consume the list on the author's first reply (pick or
  // cancel), before any download starts.
  Reply._zkConsumed = true;
  deleteSingRegistration(Reply);
  unregisterSearchList(Reply.messageID, deps);

  if (api && typeof api.unsendMessage === "function" && Reply.messageID != null) {
    try {
      const pending = api.unsendMessage(String(Reply.messageID));
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch (_) { /* unsend is best-effort */ }
  }

  if (expired || isNaN(choice) || choice < 1 || choice > results.length) {
    return; // expired / cancel
  }

  const picked = results[choice - 1];
  const fetchArgs = {
    type,
    videoId: picked.id,
    title: picked.title,
    channel: picked.channel,
    message,
    event,
    api,
    searchMs: Reply.searchMs || 0,
    durationSeconds: parseDurationToSeconds(picked.time)
  };
  try {
    // v2.9.73: sing number-picks get the same blackhole
    // ride-out as bare sing (same pick, fresh budget).
    if (type === "audio") await singFetchWithBlackholeRetry(fetchArgs, deps);
    else await fetchAndSend(fetchArgs, deps);
  } catch (err) {
    // v2.9.78: final failure = ❌ reaction only.
    return failReact({ message, event, api }, err, type, deps);
  }
}


// v2.9.74 media gate: heavy jobs (bare sing, direct
// link, number-pick download) dedupe + serialize via
// zkMediaGate; search/list flows stay ungated so a
// list still answers while another song downloads.
function mediaGateMeta(command, query, { message, event, api }) {
  return {
    threadID: event?.threadID,
    senderID: event?.senderID,
    command,
    query,
    message,
    event,
    api
  };
}

async function handleRequest(ctx, deps = {}) {
  const { type, args = [] } = ctx;
  const isAudio = type === "audio";
  const { count, query } = isAudio
    ? parseSingArgs(args)
    : { count: 0, query: args.join(" ").trim() };
  const heavy = Boolean(query) && (isYouTubeUrl(query) || (isAudio && !count));
  if (!heavy) return handleRequestInner(ctx, deps);
  const { result } = await runMediaJob(
    mediaGateMeta(isAudio ? "sing" : "video", query, ctx),
    () => handleRequestInner(ctx, deps),
    deps
  );
  return result;
}

async function handleReply(ctx, deps = {}) {
  const { type, event, Reply } = ctx;
  const body = String(event?.body || "").trim();
  const choice = /^\d+$/.test(body) ? Number(body) : NaN;
  const results = Reply?.results || [];
  const picked = Number.isInteger(choice) && choice >= 1 && choice <= results.length
    ? results[choice - 1]
    : null;
  const now = deps.now ? deps.now() : Date.now();
  const expired = Reply?.expiresAt ? now > Reply.expiresAt
    : Boolean(Reply?.at && now - Reply.at > SING_REPLY_TTL_MS);
  // Invalid choice / wrong author / expired / consumed =
  // cancel path, ungated (inner re-checks every gate).
  if (!picked || expired || Reply?._zkConsumed ||
      Reply?.author == null || event?.senderID == null ||
      String(event.senderID) !== String(Reply.author)) {
    return handleReplyInner(ctx, deps);
  }
  const { result } = await runMediaJob(
    mediaGateMeta(type === "audio" ? "sing" : "video", picked.id || picked.title || String(choice), ctx),
    () => handleReplyInner(ctx, deps),
    deps
  );
  return result;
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
  handleSearchReaction,
  formatSearchListPage,
  registerSearchList,
  advanceSearchList,
  unregisterSearchList,
  SEARCH_PAGE_SIZE,
  SEARCH_MAX_RESULTS,
  SEARCH_LIST_TTL_MS,
  SING_REPLY_TTL_MS,
  fetchAndSend,
  mediaCaption,
  downloadViaApi,
  downloadToFile,
  downloadWithSources,
  downloadViaYtdl,
  downloadViaPiped,
  downloadViaInvidious,
  downloadViaCobalt,
  downloadViaInnertube,
  downloadViaYtDlp,
  raceYtDlp,
  buildYtDlpArgs,
  buildYtDlpDumpArgs,
  ytDlpDump,
  buildYtDlpFastCandidates,
  ytDlpFormat,
  YTDLP_CLIENT_ROTATION,
  INNERTUBE_CLIENTS,
  // v2.9.22 fast video (probe-first, single-winner)
  downloadFastVideo,
  downloadFastCandidate,
  downloadBestEffortVideo,
  resolveFastCandidates,
  rankFastCandidates,
  probeCandidate,
  probeRangeUrl,
  downloadRangeParallel,
  downloadStreamWithCollapse,
  buildPipedFastCandidates,
  buildInvidiousFastCandidates,
  buildInnertubeFastCandidates,
  buildYtdlFastCandidates,
  pickInnertubeFastCandidates,
  ffprobeVideo,
  fastVideoEnabled,
  FAST_PROBE_BYTES,
  FAST_RESOLVE_DEADLINE_MS,
  FAST_RESOLVE_HARD_DEADLINE_MS,
  RESOLVE_BUDGET_MS,
  PER_RESOLVER_TIMEOUT_MS,
  YTDLP_RESOLVE_TIMEOUT_MS,
  YTDLP_RESOLVE_DELAY_MS,
  // v2.9.49 instance discovery + two-round resolve
  parsePipedInstanceList,
  parseInvidiousInstanceList,
  parseCobaltInstanceList,
  refreshInstanceLists,
  clearInstanceListCache,
  instancePool,
  instanceListCache,
  INSTANCE_LIST_TTL_MS,
  INSTANCE_LIST_URLS,
  ROUND2_RESOLVE_BUDGET_MS,
  ROUND2_PER_RESOLVER_TIMEOUT_MS,
  ROUND2_YTDLP_RESOLVE_TIMEOUT_MS,
  ROUND2_INNERTUBE_CLIENT_MS,
  ROUND2_INNERTUBE_CLIENTS,
  ROUND2_YTDLP_CLIENTS,
  ROUND2_FAST_BUDGET_MS,
  ROUND2_SING_RESOLVE_DEADLINE_MS,
  ROUND2_SING_PER_RESOLVER_TIMEOUT_MS,
  LEGACY_AUDIO_BUDGET_MS,
  SING_OPEN_CAP_MS,
  SING_MAX_OPENS_PER_ROUND,
  SING_TOTAL_BUDGET_MS,
  VIDEO_TOTAL_BUDGET_MS,
  SING_RETRY_TOTAL_BUDGET_MS,
  VIDEO_RETRY_TOTAL_BUDGET_MS,
  MEDIA_RETRY_DELAY_MS,
  INSTANCE_FAIL_COOLDOWN_MS,
  INSTANCE_DNS_FAIL_COOLDOWN_MS,
  COBALT_403_COOLDOWN_MS,
  isNetworkClassError,
  isDownloadTimeoutError,
  isAllNetworkClassFailure,
  CHUNK_TIMEOUT_MS,
  CHUNK_ATTEMPTS,
  withHardCap,
  urlKindOf,
  kindRankOf,
  mediaFetch,
  networkErrorCode,
  invidiousLocalProxyEnabled,
  invidiousProxyBrokenHosts,
  SEARCH_SOURCE_CAP_MS,
  SEARCH_TOTAL_CAP_MS,
  FAST_PROBE_PHASE_CAP_MS,
  FAST_SIZE_PREFER_BYTES,
  applySizeDiscipline,
  isPipedProxyCandidate,
  SEARCH_ROUND2_SOURCE_CAP_MS,
  SEARCH_ROUND2_DELAY_MS,
  SEARCH_ROUND3_SOURCE_CAP_MS,
  SEARCH_ROUND3_DELAY_MS,
  SING_BLACKHOLE_RETRY_DELAY_MS,
  singFetchWithBlackholeRetry,
  searchYouTubeWithBlackholeRetry,
  isSearchBlackholeFailure,
  SEARCH_BLACKHOLE_RETRY_DELAY_MS,
  PARALLEL_MIN_BYTES,
  isSingBlackholeFailure,
  clearSearchCache,
  ALL_TIMEOUT_DOWNLOAD_PAUSE_MS,
  FRESH_SOCKET_RETRY_DELAY_MS,
  PIPED_STREAM_INSTANCES,
  PIPED_SEARCH_ONLY_INSTANCES,
  pipedStreamPool,
  pipedSearchOnlyPool,
  searchViaInnertube,
  rawInnertubeSearch,
  searchViaPipedSearchOnly,
  parseInnertubeSearchItems,
  fetchJson,
  isConnectRetryableError,
  FIRST_CHUNK_BYTES,
  FIRST_CHUNK_REGION_BYTES,
  pipedProxyUrl,
  isNetworkProblemError,
  fastDirectVariant,
  rankSingCandidates,
  orderFastCandidates,
  fastAttemptBand,
  LEGACY_VIDEO_BUDGET_MS,
  ytDlpDumpWithClients,
  resolveSingViaYtDlp,
  SING_RESOLVERS_ROUND2,
  FIRST_CANDIDATE_GRACE_MS,
  STALL_CHECK_MS,
  STALL_MIN_RATIO,
  FAST_PROBE_TIMEOUT_MS,
  FAST_BUDGET_MS,
  RESOLVER_PRIORITY,
  FAST_SIZE_TARGET_BYTES,
  FAST_HD_MIN_MBPS,
  FAST_COLLAPSE_MIN_MBPS,
  FAST_PARALLEL_CONCURRENCY,
  raceInnertube,
  racePiped,
  raceInvidious,
  raceCobalt,
  raceYtdl,
  raceApi,
  raceSources,
  raceThirdParty,
  raceInstances,
  // v2.9.47 fast sing (resolve race + streamed send)
  resolveSingAudio,
  resolveSingViaPiped,
  resolveSingViaInvidious,
  resolveSingViaInnertube,
  resolveSingViaCobalt,
  resolveSingViaApi,
  pickSingCandidate,
  singCandidatesFromInnertube,
  openSingStream,
  sendSingFast,
  fastSingEnabled,
  parseSingArgs,
  parseDurationToSeconds,
  normalizeBitrateKbps,
  sniffMediaHead,
  SING_RESOLVERS,
  SING_SEARCH_TIMEOUT_MS,
  SING_SEARCH_CACHE_TTL_MS,
  SING_TARGET_BITRATE_KBPS,
  SING_SOFT_MAX_BYTES,
  runMediaJob,
  SING_RESOLVE_DEADLINE_MS,
  SING_STREAM_TIMEOUT_MS,
  SING_HEADER_TIMEOUT_MS,
  SING_FIRST_BYTE_TIMEOUT_MS,
  SING_SEND_TIMEOUT_MS,
  SING_VERIFY_TIMEOUT_MS,
  clearSearchCache,
  searchCache,
  SEARCH_TIMEOUT_MS,
  SEARCH_CACHE_TTL_MS,
  RACE_ORDER,
  RACE_ORDER_VIDEO,
  orderInstances,
  recordInstanceResult,
  instanceHealth,
  buildCoverFile,
  fetchThumbBuffer,
  fetchYtdlInfo,
  pickPipedStreams,
  pickPipedVideoPair,
  pickInvidiousFormats,
  pickInvidiousVideoPair,
  pickInnertubeCandidates,
  downloadRangeChunks,
  downloadInnertubeCandidate,
  downloadPairAndMux,
  muxAudioVideo,
  cobaltPayload,
  cobaltResolveTunnel,
  verifyCobaltTunnel,
  COBALT_TUNNEL_VERIFY_MS,
  ALL_TIMEOUT_RETRY_DELAY_MS,
  allNetworkTimeoutFailures,
  dnsModeForHost,
  COBALT_VIDEO_QUALITIES,
  validateMediaFile,
  tryApiSource,
  pickYtdlFormats,
  browserHeaders,
  shortReason,
  downloadErrorBox,
  searchErrorBox,
  infoErrorBox,
  // v2.9.78: fail-react UX, single-outcome gate,
  // song cache, sing ladder, legacy resolver caps.
  failReact,
  createMediaOutcome,
  outcomeSettled,
  singCacheGet,
  singCachePut,
  clearSingCache,
  singCache,
  singAttemptLadder,
  singFetchWithBlackholeRetry,
  legacyResolveDeadlineAt,
  legacyResolveStep,
  LEGACY_PER_RESOLVER_MS,
  SING_LADDER_PAUSE_MS,
  SING_CACHE_MAX_FILES,
  SING_CACHE_MAX_BYTES,
  // v2.9.79: piped-first resolve, proxy-only attempts,
  // all-403 round 2, video cache, video ladder.
  PIPED_RESOLVE_TIMEOUT_MS,
  RESOLVER_STAGGER_MS,
  COBALT_403_ROUND2_TIMEOUT_MS,
  VIDEO_CACHE_MAX_FILES,
  VIDEO_CACHE_MAX_BYTES,
  VIDEO_LADDER_PAUSE_MS,
  videoCacheGet,
  videoCachePut,
  clearVideoCache,
  videoCache,
  videoAttemptLadder,
  videoDirectLinkLadder,
  PIPED_INSTANCES,
  INVIDIOUS_INSTANCES,
  COBALT_INSTANCES,
  YTDL_CLIENT_SETS
};
