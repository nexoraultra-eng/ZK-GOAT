"use strict";

/**
 * zkGoatStore.js — GoatStore public command store core
 * Author : ZK Zihad
 *
 * A public store of command files for ZK Bot: browse
 * categories, search thousands of entries, view details,
 * and (bot admin only) install a command straight into
 * scripts/cmds/ with a safety scan before anything is
 * written or loaded.
 *
 * Index sources:
 *   1. Static raw catalog (v3.2.0): index.json +
 *      files/<id>.js from ZK Zihad's GitHub data repo
 *      (ZK_STORE_RAW_BASE, default
 *      raw.githubusercontent.com/ventronai/
 *      zk-goatstore-data/main) — the raw CDN never
 *      sleeps, so reads are always on for any fork
 *      with zero config, like a public website. The
 *      index caches in memory + disk snapshot (30-min
 *      TTL); search/list/trending/today run
 *      client-side; installs download the raw file
 *      (safety scan unchanged).
 *   2. Cloud store API (MiraiStore-compatible public
 *      endpoints under ZK_STORE_API_BASE, default
 *      https://zk-goatstore-api.onrender.com — ZK
 *      Zihad's own public GoatStore API) — read
 *      fallback when raw fails (e.g. data repo still
 *      private), wake-wait + stale snapshot (v3.1.9);
 *      writes (like, upload, publish, install
 *      report) always go through the API, all
 *      requests rate-limited (150ms min gap, 12
 *      requests / 10s, remainingSeconds respected).
 *   3. database/zk-goatstore-index.json (local, seeded
 *      with ZK Bot's own original commands) — merged
 *      as the fallback when the cloud API is down.
 *   4. ZK_GOATSTORE_INDEX_URL env (optional remote JSON
 *      index, merged + cached 1h) — lets the public
 *      store grow without code changes.
 * Raw URLs resolve from the entry itself, else from the
 * _raw store (database/zk-rawstore.json). Cloud entries
 * carry numeric ids; code downloads from /raw/<id>
 * (or the search result's rawCode) and still passes
 * the full safety scan before install. Events install
 * into scripts/events/ with the same scan.
 *
 * Install safety scan (all must pass):
 *   - valid JavaScript (vm compile), size cap
 *   - module.exports.config.name present + sane name
 *   - no session/cookie access (account.txt, fbstate,
 *     getAppState, cookie-shaped strings)
 *   - no neokex (malicious FCA proxy) references
 *   - no eval / Function constructor / vm execution
 *   - no child_process (exec/spawn)
 *   - no exfiltration hosts (webhooks, request bins,
 *     Telegram bot API) and no process.env + POST combo
 *   - no writes to account/config/.env/session files
 *   - npm packages must be valid names (no git/file/
 *     shell specifiers) and not blocked session-stealing
 *     FCA packages; valid missing packages are installed
 *     bounded (count + timeout, --ignore-scripts) before
 *     hot-load, so a command needing e.g. jimp works
 *   - no long obfuscated hex-escape runs
 *
 * Installed commands are tracked in
 * database/zk-goatstore-installed.json. Install is
 * transactional: scan + dependency install + hot-load
 * (global.utils.loadScripts, the same loader _cmd load
 * uses, with the zkCommandCompat shape normalization)
 * must all pass, otherwise the previous file/registry
 * state is restored. When the loader is unavailable the
 * file is kept and a restart is reported instead.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { builtinModules } = require("node:module");
const compat = require("./zkCommandCompat.js");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_INDEX_PATH = path.join(ROOT, "database", "zk-goatstore-index.json");
const DEFAULT_INSTALLED_PATH = path.join(ROOT, "database", "zk-goatstore-installed.json");
const DEFAULT_CMDS_DIR = path.join(ROOT, "scripts", "cmds");
const PAGE_SIZE = 10;
const MAX_CODE_BYTES = 512 * 1024;
const REMOTE_CACHE_MS = 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 15000;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;

function indexPath(deps = {}) {
  return deps.indexPath || process.env.ZK_GOATSTORE_INDEX_PATH ||
    (deps.rootDir ? path.join(deps.rootDir, "database", "zk-goatstore-index.json") : DEFAULT_INDEX_PATH);
}
function installedPath(deps = {}) {
  // rootDir must win over the fork default: the boot
  // loader passes only { rootDir } and previously read
  // the registry from the wrong tree whenever cwd/root
  // differed from the module location.
  return deps.installedPath || process.env.ZK_GOATSTORE_INSTALLED_PATH ||
    (deps.rootDir ? path.join(deps.rootDir, "database", "zk-goatstore-installed.json") : DEFAULT_INSTALLED_PATH);
}
function cmdsDir(deps = {}) {
  return deps.cmdsDir || path.join(deps.rootDir || ROOT, "scripts", "cmds");
}
function eventsDir(deps = {}) {
  return deps.eventsDir || path.join(deps.rootDir || ROOT, "scripts", "events");
}
function kindDir(kind, deps = {}) {
  return kind === "event" ? eventsDir(deps) : cmdsDir(deps);
}
function registryKey(name, kind) {
  return kind === "event" ? `event:${name}` : name;
}
function nowMs(deps = {}) {
  return typeof deps.now === "function" ? deps.now() : Date.now();
}

// ————————————————— index —————————————————

function safeStoreName(rawName, fallbackId) {
  let name = String(rawName || "").trim().toLowerCase().replace(/\.js$/, "");
  name = name.replace(/\s+/g, "_").replace(/[^a-z0-9_-]/g, "");
  if (!name) name = fallbackId ? `gs_${fallbackId}` : "";
  if (name && !/^[a-z0-9]/.test(name)) name = `gs_${name}`;
  return NAME_RE.test(name) ? name : "";
}

function parseAliases(rawAliases) {
  if (Array.isArray(rawAliases)) {
    return rawAliases.map((a) => String(a).trim().toLowerCase()).filter(Boolean);
  }
  if (typeof rawAliases === "string" && rawAliases.trim()) {
    return rawAliases.split(/[,\s]+/).map((a) => a.trim().toLowerCase()).filter(Boolean);
  }
  return [];
}

function normalizeEntry(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id != null && String(raw.id).trim() !== "" ? String(raw.id).trim() : "";
  const name = safeStoreName(raw.name || raw.fileName || raw.filename, id);
  if (!name) return null;
  const kind = String(raw.kind || raw.type || "").toLowerCase().includes("event") ? "event" : "command";
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    id,
    name,
    displayName: String(raw.name || name),
    author: String(raw.author || raw.credits || "Unknown"),
    version: String(raw.version || "1.0"),
    category: String(raw.category || "utility").toLowerCase(),
    desc: String(raw.desc || raw.description || raw.changelog || "").slice(0, 200),
    aliases: parseAliases(raw.aliases),
    url: String(raw.url || raw.rawUrl || ""),
    rawCode: typeof raw.rawCode === "string" ? raw.rawCode : typeof raw.code === "string" ? raw.code : "",
    kind,
    framework: String(raw.framework || "goat").toLowerCase(),
    likes: num(raw.likes),
    views: num(raw.views),
    installs: num(raw.installs),
    uploadDate: raw.uploadDate || raw.createdAt || raw.updatedAt || "",
    featured: Boolean(raw.featured),
    source: raw.source || source || "local"
  };
}

function loadLocalIndex(deps = {}) {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath(deps), "utf8"));
    const list = Array.isArray(parsed) ? parsed : parsed.entries || [];
    return list.map((e) => normalizeEntry(e, "local")).filter(Boolean);
  } catch {
    return [];
  }
}

function saveLocalIndex(entries, deps = {}) {
  const target = indexPath(deps);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, target);
}

let remoteCache = { at: 0, url: "", entries: [] };

async function fetchRemoteIndex(deps = {}) {
  const url = deps.indexUrl || process.env.ZK_GOATSTORE_INDEX_URL || "";
  if (!url) return [];
  const at = nowMs(deps);
  if (!deps.noRemoteCache && remoteCache.url === url && at - remoteCache.at < REMOTE_CACHE_MS) {
    return remoteCache.entries;
  }
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.remoteTimeoutMs ?? 5000);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res || (typeof res.ok === "boolean" && !res.ok)) return [];
    const parsed = JSON.parse(await res.text());
    const list = Array.isArray(parsed) ? parsed : parsed.entries || [];
    const entries = list.map((e) => normalizeEntry(e, "remote")).filter(Boolean);
    remoteCache = { at, url, entries };
    return entries;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function getIndex(deps = {}) {
  const local = loadLocalIndex(deps);
  const remote = await fetchRemoteIndex(deps);
  const byName = new Map();
  for (const entry of local) byName.set(entry.name, entry);
  for (const entry of remote) {
    const existing = byName.get(entry.name);
    if (!existing) {
      byName.set(entry.name, entry);
    } else {
      // Remote fills/refreshes public fields; local keeps
      // its featured flag and any local-only URL.
      byName.set(entry.name, {
        ...existing,
        author: entry.author !== "Unknown" ? entry.author : existing.author,
        version: entry.version || existing.version,
        category: entry.category || existing.category,
        desc: entry.desc || existing.desc,
        aliases: entry.aliases.length ? entry.aliases : existing.aliases,
        url: entry.url || existing.url,
        featured: existing.featured || entry.featured,
        source: existing.source
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function categories(entries) {
  const counts = new Map();
  for (const e of entries) counts.set(e.category, (counts.get(e.category) || 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function featured(entries, limit = 5) {
  return entries.filter((e) => e.featured).slice(0, limit);
}

function scoreEntry(entry, query) {
  const q = query.toLowerCase();
  let score = 0;
  if (entry.name === q) score += 100;
  else if (entry.name.startsWith(q)) score += 60;
  else if (entry.name.includes(q)) score += 40;
  if (entry.aliases.includes(q)) score += 35;
  else if (entry.aliases.some((a) => a.includes(q))) score += 15;
  if (entry.author.toLowerCase().includes(q)) score += 20;
  if (entry.category.includes(q)) score += 15;
  if (entry.desc.toLowerCase().includes(q)) score += 10;
  return score;
}

function searchIndex(entries, query, page = 1, pageSize = PAGE_SIZE) {
  const q = String(query || "").trim().toLowerCase();
  let matched;
  if (!q) {
    matched = [...entries];
  } else {
    matched = entries
      .map((e) => ({ e, s: scoreEntry(e, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name))
      .map((x) => x.e);
  }
  const total = matched.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pages);
  const start = (safePage - 1) * pageSize;
  return {
    query: q,
    total,
    page: safePage,
    pages,
    pageSize,
    results: matched.slice(start, start + pageSize),
    all: matched
  };
}

function findEntry(entries, token) {
  const t = String(token || "").trim().toLowerCase().replace(/^_/, "");
  if (!t) return null;
  return (
    entries.find((e) => e.name === t) ||
    entries.find((e) => e.aliases.includes(t)) ||
    null
  );
}

function resolveRawUrl(entry, deps = {}) {
  if (entry.url) return entry.url;
  try {
    const rawStore = deps.rawStoreImpl || require("./zkRawStore.js");
    const entries = rawStore.listEntries(deps.rawDeps || deps);
    const hit = entries.find(
      (e) => e.relPath === `scripts/cmds/${entry.name}.js` || e.name === `${entry.name}.js`
    );
    return hit ? hit.url : "";
  } catch {
    return "";
  }
}

// ————————————————— cloud store API —————————————————
//
// Original ZK client for the public MiraiStore-compatible
// store API. Endpoint facts (public API behavior):
//   GET  /miraistore/search?q=&limit=&offset=&framework=&kind=
//        &author=&alias=1&bucket=&category=
//   GET  /miraistore/list?limit=&offset=&framework=&kind=
//   GET  /miraistore/trending?limit=
//   GET  /miraistore/ratelimit/status?clientFp=
//   GET  /raw/<id>                       file code (text)
//   POST /miraistore/like/<id>           { userID, clientFp }
//   POST /miraistore/install/<id>        { clientFp }
//   POST /miraistore/upload              { rawCode, framework, kind, ... }
// Search/list answer { commands: [...], total } (a numeric
// q answers one object with rawCode). Rate-limit answers
// carry remainingSeconds. All requests pass one limiter:
// 150ms minimum gap, at most 12 per rolling 10s window.

// v3.1.3 fork-ready: the default is ZK Zihad's own public
// GoatStore API (not rX's store.cloudrx.cyou), so a fresh
// fork needs no ZK_STORE_API_BASE env var. Env still wins.
const DEFAULT_STORE_API_BASE = "https://zk-goatstore-api.onrender.com";
const API_MIN_GAP_MS = 150;
const API_WINDOW_MS = 10 * 1000;
const API_MAX_PER_WINDOW = 12;
const API_TIMEOUT_MS = 8000;
// v2.9.71: catalog reads (search/list/home) tolerate
// the store API's free-instance wake-up: 20s timeout
// with one retry after 3s, and the last successful
// catalog responses are cached in memory (30-min TTL)
// so a waking/erroring API serves the stale catalog
// instead of the 37-entry local seed (Ohio live
// 2026-12-20: bot showed total 37 during the API's
// ~6-min boot recovery). Install/remove/upload/like
// stay live-only — no stale installs.
// v3.1.9: the memory cache died with every bot restart,
// so a deploy + sleeping API showed 37 again (Ohio live
// 2026-12-21 22:15 +06: API healthz total=4516, bot
// showed 37). Catalog reads now WAKE-WAIT: retry with
// backoff for up to ~75s (free Render wake is ~30-50s),
// and the last-good catalog snapshot persists to disk
// (database/zk-goatstore-snapshot.json) so restarts
// serve the real total stale. With no snapshot and the
// API unreachable, catalog reads fail ZK_STORE_
// UNREACHABLE and the command reacts ❌ only — the
// local 37-entry seed is never shown as the store total.
const CATALOG_TIMEOUT_MS = 20000;
const CATALOG_RETRY_DELAY_MS = 3000;
const CATALOG_CACHE_TTL_MS = 30 * 60 * 1000;
const CATALOG_WAKE_BUDGET_MS = 75000;
const CATALOG_WAKE_MAX_ATTEMPTS = 8;
const CATALOG_WAKE_DELAYS_MS = [3000, 5000, 8000, 10000, 10000, 10000, 10000];
const DEFAULT_SNAPSHOT_PATH = path.join(ROOT, "database", "zk-goatstore-snapshot.json");
const SNAPSHOT_MAX_KEYS = 200;

function snapshotPath(deps = {}) {
  return deps.snapshotPath || process.env.ZK_GOATSTORE_SNAPSHOT_PATH || path.join(deps.rootDir || ROOT, "database", "zk-goatstore-snapshot.json");
}

function storeApiBase(deps = {}) {
  if (deps.cloud === false) return "";
  if (deps.storeApiBase === "") return "";
  const base = deps.storeApiBase || process.env.ZK_STORE_API_BASE || DEFAULT_STORE_API_BASE;
  return String(base).replace(/\/+$/, "");
}

function cloudEnabled(deps = {}) {
  return Boolean(storeApiBase(deps));
}

function apiState(deps = {}) {
  if (deps.apiState && typeof deps.apiState === "object") return deps.apiState;
  if (!apiState.shared) apiState.shared = { times: [], chain: Promise.resolve(), blockedUntil: 0 };
  return apiState.shared;
}

function sleepMs(ms, deps = {}) {
  if (typeof deps.sleepImpl === "function") return deps.sleepImpl(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleApi(deps, makeReq) {
  const state = apiState(deps);
  const run = state.chain.then(async () => {
    // Reserve a slot time up front (nextAt), then sleep
    // until it. Slot arithmetic — not a sleep-and-recheck
    // loop — so a frozen test clock cannot spin forever.
    let at = Math.max(nowMs(deps), state.nextAt || 0);
    if (state.blockedUntil && at < state.blockedUntil) {
      const wait = state.blockedUntil - at;
      if (wait > (deps.maxRateLimitWaitMs ?? 30000)) {
        const err = new Error(`Store rate limited — try again in ${Math.ceil(wait / 1000)}s.`);
        err.code = "ZK_STORE_RATE_LIMITED";
        err.remainingSeconds = Math.ceil(wait / 1000);
        throw err;
      }
      at = state.blockedUntil;
    }
    while (state.times.length && at - state.times[0] >= API_WINDOW_MS) state.times.shift();
    if (state.times.length >= API_MAX_PER_WINDOW) {
      at = state.times[0] + API_WINDOW_MS + 5;
      while (state.times.length && at - state.times[0] >= API_WINDOW_MS) state.times.shift();
    }
    const waitMs = at - nowMs(deps);
    if (waitMs > 0) await sleepMs(waitMs, deps);
    state.times.push(at);
    state.nextAt = at + API_MIN_GAP_MS;
    return makeReq();
  });
  state.chain = run.then(() => {}, () => {});
  return run;
}

function parseApiBody(text) {
  const raw = String(text || "");
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function storeRequest(method, pathSuffix, opts = {}, deps = {}) {
  const base = storeApiBase(deps);
  if (!base) {
    const err = new Error("Cloud store is disabled.");
    err.code = "ZK_STORE_CLOUD_OFF";
    throw err;
  }
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("No fetch available");
  const clientFp = opts.clientFp || deps.clientFp || deps.senderID || "zk-goatstore";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(opts.params || {})) {
    if (value != null && value !== "") params.set(key, String(value));
  }
  if (method === "GET" && !params.has("clientFp")) params.set("clientFp", String(clientFp));
  const qs = params.toString();
  const url = `${base}${pathSuffix}${qs ? `?${qs}` : ""}`;
  const headers = { accept: "application/json, text/plain" };
  const apiKey = deps.storeApiKey || process.env.ZK_STORE_API_KEY || "";
  if (apiKey) headers["x-api-key"] = apiKey;
  let body;
  if (method !== "GET") {
    headers["content-type"] = "application/json";
    body = JSON.stringify({ clientFp: String(clientFp), ...(opts.body || {}) });
  }

  const attempt = async (timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? opts.timeoutMs ?? deps.apiTimeoutMs ?? API_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { method, headers, body, signal: controller.signal });
      const text = res && typeof res.text === "function" ? await res.text() : "";
      const data = parseApiBody(text);
      const status = res && typeof res.status === "number" ? res.status : 200;
      const remainingSeconds = Number(
        (data && typeof data === "object" && (data.remainingSeconds ?? data.retryAfterSeconds)) || 0
      );
      if (status === 429 || remainingSeconds > 0) {
        const state = apiState(deps);
        state.blockedUntil = nowMs(deps) + Math.max(remainingSeconds, 1) * 1000;
        const err = new Error(
          (data && data.message) || `Store rate limited — try again in ${Math.max(remainingSeconds, 1)}s.`
        );
        err.code = "ZK_STORE_RATE_LIMITED";
        err.remainingSeconds = Math.max(remainingSeconds, 1);
        err.status = status;
        err.data = data;
        throw err;
      }
      if (res && typeof res.ok === "boolean" && !res.ok) {
        const err = new Error((data && (data.message || data.error)) || `Store API error (HTTP ${status})`);
        // v3.1.9: 502/503/504 on a catalog read = the free
        // instance is still waking — retryable, not final.
        err.code = opts.retryOnTimeout && [502, 503, 504].includes(status) ? "ZK_STORE_WAKING" : "ZK_STORE_API_ERROR";
        err.status = status;
        err.data = data;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await scheduleApi(deps, () => attempt());
  } catch (err) {
    // One bounded retry after a short server backoff.
    if (err && err.code === "ZK_STORE_RATE_LIMITED" && err.remainingSeconds * 1000 <= (deps.maxRateLimitWaitMs ?? 30000)) {
      await sleepMs(err.remainingSeconds * 1000 + 100, deps);
      apiState(deps).blockedUntil = 0;
      return scheduleApi(deps, () => attempt());
    }
    // v3.1.9 wake-wait: catalog reads retry with backoff
    // until the wake budget (~75s) is spent — the first
    // request wakes a spun-down free instance, and the
    // wake takes ~30-50s, so a single 3s retry (v2.9.71)
    // still landed on a sleeping API. Virtual elapsed
    // (attempt timeout + delay per round) bounds the loop
    // even under a frozen test clock; real elapsed and an
    // attempt cap bound it in production.
    if (opts.retryOnTimeout && isCatalogRetryableError(err)) {
      const budgetMs = deps.catalogWakeBudgetMs ?? CATALOG_WAKE_BUDGET_MS;
      const maxAttempts = deps.catalogWakeMaxAttempts ?? CATALOG_WAKE_MAX_ATTEMPTS;
      const perAttemptMs = opts.timeoutMs ?? deps.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS;
      const startedAt = Date.now();
      let virtualMs = perAttemptMs;
      let lastErr = err;
      for (let n = 2; n <= maxAttempts; n++) {
        if (virtualMs >= budgetMs || Date.now() - startedAt >= budgetMs) break;
        const rawDelayMs = opts.retryDelayMs ?? deps.catalogRetryDelayMs ?? CATALOG_WAKE_DELAYS_MS[Math.min(n - 2, CATALOG_WAKE_DELAYS_MS.length - 1)];
        const delayMs = Math.min(rawDelayMs, Math.max(0, budgetMs - virtualMs));
        console.log(`[ZK GoatStore] fetch retry n=${n} path=${pathSuffix} reason=${String((lastErr && (lastErr.code || lastErr.message)) || lastErr).slice(0, 60)}`);
        await sleepMs(delayMs, deps);
        virtualMs += delayMs;
        try {
          return await scheduleApi(deps, () => attempt(Math.min(perAttemptMs, Math.max(budgetMs - virtualMs, 1))));
        } catch (retryErr) {
          if (retryErr && retryErr.code === "ZK_STORE_RATE_LIMITED") throw retryErr;
          if (!isCatalogRetryableError(retryErr)) throw retryErr;
          lastErr = retryErr;
          virtualMs += perAttemptMs;
        }
      }
      const unreachable = new Error(`Store API unreachable after wake-wait: ${String((lastErr && lastErr.message) || lastErr).slice(0, 80)}`);
      unreachable.code = "ZK_STORE_UNREACHABLE";
      unreachable.cause = lastErr;
      throw unreachable;
    }
    throw err;
  }
}

function isCatalogRetryableError(err) {
  return Boolean(err && (err.code === "ZK_STORE_WAKING" || isCatalogTimeoutError(err)));
}

function isCatalogTimeoutError(err) {
  if (!err || err.code === "ZK_STORE_RATE_LIMITED" || err.code === "ZK_STORE_API_ERROR") return false;
  if (err.name === "AbortError") return true;
  const text = `${err.code || ""} ${err.message || err}`;
  return /abort|timed?\s*out|timeout|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|network|socket|other side closed/i.test(text);
}

// v2.9.71: last-successful catalog cache. Lives on the
// apiState so production shares one cache and tests
// isolate by passing their own apiState.
// v3.1.9: the cache is backed by a disk snapshot
// (database/zk-goatstore-snapshot.json) — loaded lazily
// on first use, rewritten on every successful catalog
// fetch — so a bot restart still serves the real total
// stale while the API wakes, instead of the 37 seed.
function catalogCache(deps = {}) {
  const state = apiState(deps);
  if (!state.catalogCache) state.catalogCache = new Map();
  if (!state.snapshotLoaded) {
    state.snapshotLoaded = true;
    loadCatalogSnapshot(deps, state.catalogCache);
  }
  return state.catalogCache;
}

function stripSnapshotValue(value) {
  if (!value || typeof value !== "object") return value;
  const copy = { ...value };
  if (Array.isArray(copy.entries)) {
    copy.entries = copy.entries.map((e) => ({ ...e, rawCode: "" }));
  }
  return copy;
}

function loadCatalogSnapshot(deps, cache) {
  try {
    const parsed = JSON.parse(fs.readFileSync(snapshotPath(deps), "utf8"));
    const entries = parsed && typeof parsed === "object" ? parsed.entries : null;
    if (!entries || typeof entries !== "object") return;
    for (const [key, hit] of Object.entries(entries)) {
      if (hit && typeof hit === "object" && hit.value && typeof hit.value === "object") {
        cache.set(key, { at: Number(hit.at) || 0, value: hit.value });
      }
    }
  } catch {
    // No snapshot yet — first successful fetch writes one.
  }
}

// v3.2.2: snapshot persist is ASYNC + debounced + compact.
// The old sync pretty-JSON write of the full catalog
// blocked the event loop on the command path. The payload
// is built in slices with setImmediate yields so even the
// stringify never stalls a reply; the write itself is
// fs.promises. Best-effort: the memory cache still serves.
let snapshotSaveTimer = null;
let snapshotSaveInFlight = null;
let snapshotPendingDeps = null;
function runSnapshotSave(deps) {
    snapshotSaveInFlight = (async () => {
      try {
        const cache = catalogCache(deps);
        const rows = [...cache.entries()]
          .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
          .slice(0, SNAPSHOT_MAX_KEYS);
        const entries = {};
        for (const [key, hit] of rows) entries[key] = { at: hit.at, value: stripSnapshotValue(hit.value) };
        await new Promise((resolve) => setImmediate(resolve));
        const payload = JSON.stringify({ version: 1, savedAt: nowMs(deps), entries }) + "\n";
        const target = snapshotPath(deps);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.tmp-${process.pid}`;
        await fs.promises.writeFile(tmp, payload, "utf8");
        await fs.promises.rename(tmp, target);
      } catch {
        // Snapshot is best-effort; the memory cache still serves.
      } finally {
        snapshotSaveInFlight = null;
      }
    })();
    return snapshotSaveInFlight;
}
function saveCatalogSnapshot(deps) {
  snapshotPendingDeps = deps;
  if (snapshotSaveTimer) return;
  snapshotSaveTimer = setTimeout(() => {
    snapshotSaveTimer = null;
    const pending = snapshotPendingDeps;
    snapshotPendingDeps = null;
    if (pending) runSnapshotSave(pending);
  }, 250);
  if (typeof snapshotSaveTimer.unref === "function") snapshotSaveTimer.unref();
}
function flushCatalogSnapshot() {
  if (snapshotSaveTimer) {
    clearTimeout(snapshotSaveTimer);
    snapshotSaveTimer = null;
    const pending = snapshotPendingDeps;
    snapshotPendingDeps = null;
    if (pending) return runSnapshotSave(pending);
  }
  return snapshotSaveInFlight || Promise.resolve();
}

function catalogCacheSet(deps, key, value) {
  catalogCache(deps).set(key, { at: nowMs(deps), value });
  saveCatalogSnapshot(deps);
}

function catalogCacheGet(deps, key) {
  const hit = catalogCache(deps).get(key);
  if (!hit) return null;
  return { ...hit, ageMs: Math.max(0, nowMs(deps) - hit.at), fresh: nowMs(deps) - hit.at <= (deps.catalogCacheTtlMs ?? CATALOG_CACHE_TTL_MS) };
}

function catalogCacheKey(kind, parts) {
  return `${kind}:${parts.map((p) => String(p ?? "")).join("|")}`;
}

function cloudList(data) {
  if (Array.isArray(data)) return { list: data, total: data.length };
  if (data && typeof data === "object") {
    const list = data.commands || data.events || data.results || data.items || data.data;
    if (Array.isArray(list) && list.length) {
      return { list, total: Number(data.total ?? data.count ?? list.length) || list.length };
    }
    // A numeric-q search answers one object with rawCode.
    if (data.rawCode || data.id != null) return { list: [data], total: 1 };
    if (Array.isArray(list)) return { list, total: Number(data.total ?? data.count ?? 0) || 0 };
  }
  return { list: [], total: 0 };
}

function cloudEntries(data, deps = {}) {
  const { list, total } = cloudList(data);
  const base = storeApiBase(deps);
  const entries = list
    .map((raw) => {
      const entry = normalizeEntry(raw, "cloud");
      if (entry && !entry.url && entry.id) entry.url = `${base}/raw/${encodeURIComponent(entry.id)}`;
      return entry;
    })
    .filter(Boolean);
  return { entries, total };
}

const BUCKETS = {
  goatcmd: { framework: "goat", kind: "command" },
  goatevent: { framework: "goat", kind: "event" },
  miraicmd: { framework: "mirai", kind: "command" },
  miraievent: { framework: "mirai", kind: "event" }
};

function bucketFilters(bucket) {
  return BUCKETS[String(bucket || "").toLowerCase()] || null;
}

// ————————————————— static raw catalog (v3.2.0) —————————————————
//
// GoatStore reads are static-first: the catalog lives
// in ZK Zihad's GitHub data repo (ventronai/
// zk-goatstore-data — the API's own storage), served
// by the raw GitHub CDN, which never sleeps. A fork
// therefore gets always-on reads with zero config,
// like a public website — no hosted API to run or
// wake. Paths mirror the API storage layout
// (lib/storage-github.js): index.json at the repo
// root, approved code at files/<id>.js. The index is
// cached in memory + the disk snapshot (30-min TTL,
// refreshed on demand); search/list/trending/today
// run client-side over it with the API's semantics.
// When raw fails (data repo still private → 404,
// CDN error) reads fall back to the API wake-wait
// path (v3.1.9), then to the stale snapshot. Writes
// (like/upload/publish/install-report) stay on the
// API. ZK_STORE_RAW_BASE overrides the base; "" (or
// deps.raw === false) disables static reads.
//
// Admin approval (ZK Zihad is the approving admin):
// uploads/publishes go to the API pending queue and
// ONLY the admin-key-gated API approve/reject moves
// them. Raw reads touch ONLY index.json (approved
// entries) and files/<id>.js (approved code) —
// pending.json and pending/<id>.js are never read,
// listed or installed, even though the public data
// repo makes them visible. Approval writes the
// entry into index.json + files/, and raw reads
// pick it up on the next refresh (a search miss
// forces one refresh, so approvals are findable
// immediately).

const DEFAULT_STORE_RAW_BASE = "https://raw.githubusercontent.com/ventronai/zk-goatstore-data/main";
const RAW_TIMEOUT_MS = 15000;
const RAW_CATALOG_TTL_MS = 30 * 60 * 1000;
const RAW_CATALOG_KEY = "raw:catalog";

function storeRawBase(deps = {}) {
  if (deps.raw === false) return "";
  if (deps.storeRawBase != null) return String(deps.storeRawBase).replace(/\/+$/, "");
  if (process.env.ZK_STORE_RAW_BASE != null && process.env.ZK_STORE_RAW_BASE !== "") {
    return String(process.env.ZK_STORE_RAW_BASE).replace(/\/+$/, "");
  }
  if (process.env.ZK_STORE_RAW_BASE === "") return "";
  // Legacy remote-off switches (cloud disabled) also
  // disable static reads unless raw was set explicitly.
  if (deps.cloud === false || deps.storeApiBase === "") return "";
  return DEFAULT_STORE_RAW_BASE;
}

function rawEnabled(deps = {}) {
  return Boolean(storeRawBase(deps));
}

function storeReadsEnabled(deps = {}) {
  return rawEnabled(deps) || cloudEnabled(deps);
}

function rawFileUrl(id, deps = {}) {
  const base = storeRawBase(deps);
  return base ? `${base}/files/${encodeURIComponent(String(id))}.js` : "";
}

function rawCatalogCacheGet(deps = {}) {
  const hit = catalogCache(deps).get(RAW_CATALOG_KEY);
  if (!hit || !hit.value || !Array.isArray(hit.value.entries)) return null;
  const ageMs = Math.max(0, nowMs(deps) - hit.at);
  return {
    entries: hit.value.entries,
    total: hit.value.entries.length,
    ageMs,
    fresh: ageMs <= (deps.rawCatalogTtlMs ?? RAW_CATALOG_TTL_MS)
  };
}

async function fetchRawCatalog(deps = {}) {
  const base = storeRawBase(deps);
  if (!base) {
    const err = new Error("Static store reads are disabled.");
    err.code = "ZK_STORE_RAW_OFF";
    throw err;
  }
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("No fetch available");
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    deps.rawTimeoutMs ?? deps.catalogTimeoutMs ?? RAW_TIMEOUT_MS
  );
  try {
    const res = await fetchImpl(`${base}/index.json`, {
      headers: { accept: "application/json" },
      signal: controller.signal
    });
    const status = res && typeof res.status === "number" ? res.status : 200;
    if (!res || (typeof res.ok === "boolean" && !res.ok)) {
      const err = new Error(`Raw catalog fetch failed (HTTP ${status})`);
      err.code = "ZK_STORE_RAW_FAIL";
      err.status = status;
      throw err;
    }
    const parsed = JSON.parse(await res.text());
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.entries) ? parsed.entries : null;
    if (!list) {
      const err = new Error("Raw catalog has no entries list.");
      err.code = "ZK_STORE_RAW_FAIL";
      throw err;
    }
    const entries = list
      .map((raw) => {
        const entry = normalizeEntry(raw, "raw");
        if (entry && entry.id) entry.url = rawFileUrl(entry.id, deps);
        return entry;
      })
      .filter(Boolean);
    catalogCacheSet(deps, RAW_CATALOG_KEY, { entries, total: entries.length });
    return { entries, total: entries.length };
  } finally {
    clearTimeout(timer);
  }
}

// Fresh raw catalog, refreshing on TTL expiry. Fetch
// failure serves the stale snapshot catalog when one
// exists (source "stale"); with no snapshot the error
// propagates so callers fall back to the API path.
async function getRawCatalog(deps = {}) {
  const cached = rawCatalogCacheGet(deps);
  if (cached && cached.fresh) return { ...cached, source: "raw", stale: false };
  const startedAt = nowMs(deps);
  try {
    const fetched = await fetchRawCatalog(deps);
    console.log(`[ZK GoatStore] source=raw total=${fetched.total} ms=${Math.max(0, nowMs(deps) - startedAt)}`);
    return { ...fetched, ageMs: 0, fresh: true, source: "raw", stale: false };
  } catch (err) {
    if (cached) {
      console.log(`[ZK GoatStore] source=stale total=${cached.total} ageMs=${cached.ageMs} reason=${String((err && (err.code || err.message)) || err).slice(0, 60)}`);
      return { ...cached, source: "stale", stale: true, rawError: err };
    }
    throw err;
  }
}

// Client-side mirrors of the API's store semantics
// (lib/store.js _filters/_score/_page/list/trending).
function rawFilters(entries, opts = {}) {
  const bucket = bucketFilters(opts.bucket);
  const framework = String(opts.framework || (bucket && bucket.framework) || "").toLowerCase();
  const kind = String(opts.kind || (bucket && bucket.kind) || "").toLowerCase();
  const category = String(opts.category || "").toLowerCase();
  const author = String(opts.author || "").toLowerCase();
  return entries.filter((e) => {
    if (framework && e.framework !== framework) return false;
    if (kind && e.kind !== kind) return false;
    if (category && e.category !== category) return false;
    if (author && !e.author.toLowerCase().includes(author)) return false;
    return true;
  });
}

function rawScore(entry, q) {
  if (!q) return 0;
  let s = 0;
  if (entry.name === q) s += 100;
  else if (entry.name.startsWith(q)) s += 60;
  else if (entry.name.includes(q)) s += 40;
  if (entry.aliases.some((a) => a === q)) s += 50;
  else if (entry.aliases.some((a) => a.includes(q))) s += 25;
  if (entry.author.toLowerCase().includes(q)) s += 15;
  if (entry.category.includes(q)) s += 10;
  if ((entry.desc || "").toLowerCase().includes(q)) s += 5;
  return s;
}

function rawPage(list, opts = {}, source) {
  const limit = Math.min(Math.max(1, Number(opts.limit) || PAGE_SIZE), 50);
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(1, Number(opts.page) || 1), pages);
  const start = (page - 1) * limit;
  return { entries: list.slice(start, start + limit), total, page, pages, pageSize: limit, source };
}

function searchRawCatalog(catalog, query, opts = {}) {
  const q = String(query || "").trim().toLowerCase();
  const source = catalog.source || "raw";
  if (/^\d+$/.test(q)) {
    const hit = catalog.entries.find((e) => e.id === q);
    const list = hit ? [hit] : [];
    return { entries: list, total: list.length, page: 1, pages: 1, pageSize: Math.min(Math.max(1, Number(opts.limit) || PAGE_SIZE), 50), source };
  }
  let list = rawFilters(catalog.entries, opts);
  if (opts.alias) {
    list = list.filter((e) => e.aliases.some((a) => a === q || a.includes(q)));
  } else if (q) {
    list = list.filter((e) => rawScore(e, q) > 0);
  }
  list = [...list].sort((a, b) => rawScore(b, q) - rawScore(a, q) || a.name.localeCompare(b.name));
  return rawPage(list, opts, source);
}

function listRawCatalog(catalog, opts = {}) {
  const list = rawFilters(catalog.entries, opts).sort(
    (a, b) => String(b.uploadDate).localeCompare(String(a.uploadDate)) || Number(b.id) - Number(a.id)
  );
  return rawPage(list, opts, catalog.source || "raw");
}

function trendingRawCatalog(catalog, limit = 5) {
  const score = (e) => (e.likes || 0) + (e.installs || 0) + (e.views || 0);
  return [...catalog.entries]
    .sort((a, b) => score(b) - score(a) || String(b.uploadDate).localeCompare(String(a.uploadDate)) || Number(b.id) - Number(a.id))
    .slice(0, limit);
}

function todayRawCatalog(catalog, deps = {}) {
  const today = new Date(nowMs(deps)).toDateString();
  return catalog.entries.filter((e) => e.uploadDate && new Date(e.uploadDate).toDateString() === today);
}

async function searchRaw(query, opts = {}, deps = {}) {
  const catalog = await getRawCatalog(deps);
  const result = searchRawCatalog(catalog, query, opts);
  return { ...result, catalogTotal: catalog.total, stale: Boolean(catalog.stale) };
}

async function listRaw(opts = {}, deps = {}) {
  const catalog = await getRawCatalog(deps);
  const result = listRawCatalog(catalog, opts);
  return { ...result, catalogTotal: catalog.total, stale: Boolean(catalog.stale) };
}

async function fetchRawEntry(id, deps = {}) {
  const catalog = await getRawCatalog(deps);
  return catalog.entries.find((e) => e.id === String(id)) || null;
}

async function downloadRawFile(id, deps = {}) {
  const url = rawFileUrl(id, deps);
  if (!url) {
    const err = new Error("Static store reads are disabled.");
    err.code = "ZK_STORE_RAW_OFF";
    throw err;
  }
  const text = await downloadCode(url, deps);
  console.log(`[ZK GoatStore] source=raw file id=${id}`);
  return text;
}

async function searchCloud(query, opts = {}, deps = {}) {
  const limit = Math.min(Math.max(1, Number(opts.limit) || PAGE_SIZE), 50);
  const page = Math.max(1, Number(opts.page) || 1);
  const params = { limit, offset: (page - 1) * limit, page };
  if (opts.author) params.author = opts.author;
  else params.q = query || "";
  if (opts.alias) params.alias = 1;
  const bucket = bucketFilters(opts.bucket);
  if (opts.bucket) params.bucket = opts.bucket;
  const framework = opts.framework || (bucket && bucket.framework);
  const kind = opts.kind || (bucket && bucket.kind);
  if (framework) params.framework = framework;
  if (kind) params.kind = kind;
  if (opts.category) params.category = opts.category;
  const startedAt = nowMs(deps);
  const data = await storeRequest("GET", "/miraistore/search", {
    params,
    clientFp: opts.senderID,
    timeoutMs: deps.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS,
    retryOnTimeout: true
  }, deps);
  const { entries, total } = cloudEntries(data, deps);
  console.log(`[ZK GoatStore] fetch ok total=${total} ms=${Math.max(0, nowMs(deps) - startedAt)}`);
  const pages = Math.max(1, Math.ceil(total / limit));
  return { entries, total, page: Math.min(page, pages), pages, pageSize: limit, source: "cloud" };
}

async function listCloud(opts = {}, deps = {}) {
  const limit = Math.min(Math.max(1, Number(opts.limit) || PAGE_SIZE), 50);
  const page = Math.max(1, Number(opts.page) || 1);
  const params = {
    limit,
    offset: (page - 1) * limit,
    page,
    framework: opts.framework || "goat",
    kind: opts.kind || "command"
  };
  const startedAt = nowMs(deps);
  const data = await storeRequest("GET", "/miraistore/list", {
    params,
    clientFp: opts.senderID,
    timeoutMs: deps.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS,
    retryOnTimeout: true
  }, deps);
  const { entries, total } = cloudEntries(data, deps);
  console.log(`[ZK GoatStore] fetch ok total=${total} ms=${Math.max(0, nowMs(deps) - startedAt)}`);
  const pages = Math.max(1, Math.ceil(total / limit));
  return { entries, total, page: Math.min(page, pages), pages, pageSize: limit, source: "cloud" };
}

async function trendingCloud(limit = 5, deps = {}) {
  if (rawEnabled(deps)) {
    try {
      const catalog = await getRawCatalog(deps);
      const top = trendingRawCatalog(catalog, limit);
      if (top.length) return top;
    } catch {
      // fall through to the API
    }
  }
  const data = await storeRequest("GET", "/miraistore/trending", {
    params: { limit },
    clientFp: deps.senderID,
    timeoutMs: deps.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS,
    retryOnTimeout: true
  }, deps);
  return cloudEntries(data, deps).entries.slice(0, limit);
}

async function todayCloud(deps = {}) {
  if (rawEnabled(deps)) {
    try {
      const catalog = await getRawCatalog(deps);
      if (catalog.total > 0) return todayRawCatalog(catalog, deps);
    } catch {
      // fall through to the API
    }
  }
  const data = await storeRequest(
    "GET",
    "/miraistore/list",
    {
      params: { limit: 50, framework: "goat" },
      clientFp: deps.senderID,
      timeoutMs: deps.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS,
      retryOnTimeout: true
    },
    deps
  );
  const today = new Date(nowMs(deps)).toDateString();
  return cloudEntries(data, deps).entries.filter(
    (e) => e.uploadDate && new Date(e.uploadDate).toDateString() === today
  );
}

async function rateLimitStatus(deps = {}) {
  return storeRequest("GET", "/miraistore/ratelimit/status", { clientFp: deps.senderID }, deps);
}

async function likeCloud(id, deps = {}) {
  const senderID = deps.senderID || "";
  const data = await storeRequest(
    "POST",
    `/miraistore/like/${encodeURIComponent(String(id))}`,
    { body: { userID: senderID, clientFp: senderID || "zk-goatstore" }, clientFp: senderID },
    deps
  );
  if (data && typeof data === "object" && data.error) {
    const err = new Error(data.message || data.error);
    err.code = "ZK_STORE_API_ERROR";
    err.data = data;
    throw err;
  }
  return {
    id: String(id),
    likes: Number((data && data.likes) || 0),
    alreadyLiked: Boolean(data && data.message),
    message: (data && data.message) || ""
  };
}

async function fetchCloudEntry(id, deps = {}) {
  if (rawEnabled(deps)) {
    try {
      const rawEntry = await fetchRawEntry(id, deps);
      if (rawEntry) return rawEntry;
    } catch {
      // fall through to the API
    }
  }
  const data = await storeRequest(
    "GET",
    "/miraistore/search",
    { params: { q: String(id) }, clientFp: deps.senderID },
    deps
  );
  const { entries } = cloudEntries(data, deps);
  return entries.find((e) => e.id === String(id)) || entries[0] || null;
}

async function downloadCloudRaw(id, deps = {}) {
  const data = await storeRequest("GET", `/raw/${encodeURIComponent(String(id))}`, { clientFp: deps.senderID }, deps);
  const text = typeof data === "string" ? data : data && typeof data.rawCode === "string" ? data.rawCode : "";
  if (!text) throw new Error(`Store file ${id} has no code.`);
  if (Buffer.byteLength(text, "utf8") > MAX_CODE_BYTES) throw new Error("File is too large (over 512KB)");
  return text;
}

async function reportCloudInstall(id, deps = {}) {
  try {
    await storeRequest(
      "POST",
      `/miraistore/install/${encodeURIComponent(String(id))}`,
      { body: { clientFp: deps.senderID || "zk-goatstore" }, clientFp: deps.senderID },
      deps
    );
    return true;
  } catch {
    return false;
  }
}

function detectFramework(code) {
  const text = String(code || "");
  if (/require\s*\(\s*["'`](?:discord\.js|telegraf|node-telegram-bot-api)["'`]\s*\)|SlashCommandBuilder/.test(text))
    return "discord";
  const configAt = text.search(/\bconfig\s*[:=]\s*\{/);
  const block = configAt >= 0 ? text.slice(configAt, configAt + 4000) : text.slice(0, 4000);
  if (/\bcredits\s*:/.test(block) && /\bhasPerm(?:i)?ssion\s*[:(]/i.test(block)) return "mirai";
  if (/\bauthor\s*:/.test(block) && /\brole\s*:/.test(block)) return "goat";
  if (/module\.exports\s*=\s*\{/.test(text) && /\bon(?:Start|Chat|Reply|Load|Reaction|AnyEvent)\s*[:(]/.test(text)) return "goat";
  if (/module\.exports\.config\s*=/.test(text) || /module\.exports\.run\s*=/.test(text)) return "mirai";
  return "other";
}

function stampZkUpload(code, deps = {}) {
  const text = String(code || "");
  if (/^\/\/ code from ZK GoatStore/m.test(text)) return text;
  return `// code from ZK GoatStore\n// api: ${storeApiBase(deps)}\n${text}`;
}

function findLocalStoreFile(fileName, kind, deps = {}) {
  const base = path.basename(String(fileName || "").trim());
  if (!base) return "";
  const file = base.endsWith(".js") ? base : `${base}.js`;
  const dirs = kind === "event" ? [eventsDir(deps)] : [cmdsDir(deps), eventsDir(deps)];
  for (const dir of dirs) {
    const target = path.join(dir, file);
    if (fs.existsSync(target)) return target;
  }
  return "";
}

async function uploadCloudFile(fileName, opts = {}, deps = {}) {
  const kind = opts.kind === "event" ? "event" : "command";
  const filePath = findLocalStoreFile(fileName, kind, deps);
  if (!filePath) {
    const err = new Error(`File not found: ${fileName} (looked in scripts/${kind === "event" ? "events" : "cmds"})`);
    err.code = "ZK_STORE_NOT_FOUND";
    throw err;
  }
  const code = fs.readFileSync(filePath, "utf8");
  try {
    new vm.Script(code, { filename: path.basename(filePath) });
  } catch (err) {
    const wrapped = new Error(`Syntax error in ${path.basename(filePath)}: ${String(err.message || err).slice(0, 120)}`);
    wrapped.code = "ZK_STORE_BAD_JS";
    throw wrapped;
  }
  const framework = detectFramework(code);
  if (framework !== "goat") {
    const err = new Error(`Only GoatBot files can be uploaded here (detected: ${framework}).`);
    err.code = "ZK_STORE_FRAMEWORK";
    throw err;
  }
  const config = extractConfig(code);
  if (!config || !config.name) {
    const err = new Error("Missing module.exports.config.name — cannot upload.");
    err.code = "ZK_STORE_BAD_JS";
    throw err;
  }
  const body = {
    rawCode: stampZkUpload(code, deps),
    framework: "goat",
    kind,
    name: String(config.name),
    author: String(config.author || "Unknown"),
    version: String(config.version || "1.0"),
    category: String(config.category || "utility"),
    uploaderID: deps.senderID || "",
    clientFp: deps.senderID || "zk-goatstore"
  };
  const data = await storeRequest("POST", "/miraistore/upload", { body, clientFp: deps.senderID }, deps);
  if (data && typeof data === "object" && data.error) {
    const err = new Error(data.message || data.error);
    err.code = "ZK_STORE_UPLOAD_BLOCKED";
    err.data = data;
    throw err;
  }
  const id = data && data.id != null ? String(data.id) : "";
  const result = {
    id,
    name: String(config.name).toLowerCase(),
    kind,
    version: String((data && data.version) || config.version || "1.0"),
    pending: Boolean(data && data.pending),
    updated: Boolean(data && data.updated),
    olderVersion: Boolean(data && data.olderVersion),
    message: (data && data.message) || "",
    url: id ? `${storeApiBase(deps)}/raw/${encodeURIComponent(id)}` : ""
  };
  // Keep the local fallback index in sync with the upload.
  try {
    const local = loadLocalIndex(deps);
    const entry = normalizeEntry(
      {
        id,
        name: result.name,
        author: body.author,
        version: result.version,
        category: body.category,
        desc: (config.description && (config.description.en || config.description)) || config.shortDescription || "",
        aliases: config.aliases || [],
        url: result.url,
        kind,
        framework: "goat"
      },
      "cloud"
    );
    if (entry) {
      const idx = local.findIndex((e) => e.name === entry.name && e.kind === entry.kind);
      if (idx >= 0) local[idx] = { ...local[idx], ...entry, featured: local[idx].featured };
      else local.push(entry);
      local.sort((a, b) => a.name.localeCompare(b.name));
      saveLocalIndex(local, deps);
    }
  } catch {
    // Upload already succeeded; local index sync is best effort.
  }
  console.log(`[ZK GoatStore] uploaded name=${result.name} kind=${kind} id=${id || "?"} pending=${result.pending}`);
  return result;
}

function localFilter(entries, opts = {}) {
  const bucket = bucketFilters(opts.bucket);
  const framework = opts.framework || (bucket && bucket.framework);
  const kind = opts.kind || (bucket && bucket.kind);
  return entries.filter((e) => {
    if (kind && e.kind !== kind) return false;
    if (framework && e.framework !== framework) return false;
    if (opts.category && e.category !== String(opts.category).toLowerCase()) return false;
    if (opts.author && !e.author.toLowerCase().includes(String(opts.author).toLowerCase())) return false;
    if (opts.alias) {
      const q = String(opts.aliasQuery || "").toLowerCase();
      if (q && !e.aliases.some((a) => a === q || a.includes(q))) return false;
    }
    return true;
  });
}

// Remote-first search/list with the local index as fallback.
// v2.9.71: a successful cloud catalog response is
// cached; when the API times out/errors (free instance
// waking, boot recovery), the cached catalog is served
// stale instead of the 37-entry local seed. The seed
// is only the fallback when no cache exists yet.
async function searchStore(query, opts = {}, deps = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const localSearch = async () =>
    searchIndex(localFilter(await getIndex(deps), { ...opts, aliasQuery: query }), opts.author ? "" : query, page);
  // v3.2.0 static-first: the raw GitHub catalog serves
  // the search client-side; raw failure (private repo,
  // CDN down) falls through to the API wake-wait path.
  if (rawEnabled(deps)) {
    try {
      let raw = await searchRaw(query, { ...opts, page }, deps);
      if (raw.total === 0 && !raw.stale && query) {
        // A just-approved upload lands in index.json
        // immediately but the cached catalog can be up
        // to one TTL old — one forced refresh on a
        // search miss makes approvals findable at once.
        // Pending (unapproved) items are never in
        // index.json, so they stay invisible either way.
        try {
          const catalog = await fetchRawCatalog(deps);
          raw = { ...searchRawCatalog({ ...catalog, source: "raw" }, query, { ...opts, page }), catalogTotal: catalog.total, stale: false };
        } catch {
          // keep the miss result; local fallback below
        }
      }
      if (raw.total > 0 || opts.cloudOnly) {
        return { ...raw, results: raw.entries, all: raw.entries, query: String(query || "") };
      }
      const local = await localSearch();
      return { ...local, source: "local-fallback", cloudEmpty: true };
    } catch (rawErr) {
      console.log(`[ZK GoatStore] source=api reason=raw-failed ${String((rawErr && (rawErr.code || rawErr.message)) || rawErr).slice(0, 60)}`);
    }
  }
  if (cloudEnabled(deps)) {
    const cacheKey = catalogCacheKey("search", [
      String(query || "").toLowerCase(), page, opts.limit || PAGE_SIZE,
      opts.author || "", opts.bucket || "", opts.framework || "", opts.kind || "",
      opts.category || "", opts.alias ? 1 : ""
    ]);
    try {
      const cloud = await searchCloud(query, { ...opts, page }, deps);
      if (cloud.total > 0 || opts.cloudOnly) {
        if (cloud.total > 0) catalogCacheSet(deps, cacheKey, cloud);
        return { ...cloud, results: cloud.entries, all: cloud.entries, query: String(query || "") };
      }
      const local = await localSearch();
      return { ...local, source: "local-fallback", cloudEmpty: true };
    } catch (err) {
      const cached = catalogCacheGet(deps, cacheKey);
      if (cached) {
        console.log(`[ZK GoatStore] stale total=${cached.value.total} ageMs=${cached.ageMs} fresh=${cached.fresh} reason=${String((err && err.message) || err).slice(0, 60)}`);
        return {
          ...cached.value,
          results: cached.value.entries,
          all: cached.value.entries,
          query: String(query || ""),
          source: "cloud-cache",
          stale: true,
          cloudError: err
        };
      }
      // v3.1.9: no snapshot to serve — fail unreachable
      // (command reacts ❌ only) instead of showing the
      // 37-entry local seed as the store.
      throw toUnreachable(err);
    }
  }
  const local = await localSearch();
  return { ...local, source: "local" };
}

async function listStore(opts = {}, deps = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const kind = opts.kind || "command";
  // v3.2.0 static-first list (see searchStore).
  if (rawEnabled(deps)) {
    try {
      const raw = await listRaw({ ...opts, page, kind }, deps);
      if (raw.catalogTotal > 0) {
        return { ...raw, results: raw.entries, all: raw.entries, query: "" };
      }
      // Raw catalog answered empty: fall through to the
      // API/snapshot logic below — never the local seed.
      console.log("[ZK GoatStore] source=api reason=raw-empty");
    } catch (rawErr) {
      console.log(`[ZK GoatStore] source=api reason=raw-failed ${String((rawErr && (rawErr.code || rawErr.message)) || rawErr).slice(0, 60)}`);
    }
  }
  if (cloudEnabled(deps)) {
    const cacheKey = catalogCacheKey("list", [kind, page, opts.limit || PAGE_SIZE, opts.framework || "goat"]);
    try {
      const cloud = await listCloud({ ...opts, page, kind }, deps);
      if (cloud.total > 0) {
        catalogCacheSet(deps, cacheKey, cloud);
        return { ...cloud, results: cloud.entries, all: cloud.entries, query: "" };
      }
      // API answered but empty (mid-boot catalog): serve
      // the snapshot, never the local seed list.
      const cachedEmpty = catalogCacheGet(deps, cacheKey);
      if (cachedEmpty) {
        console.log(`[ZK GoatStore] stale total=${cachedEmpty.value.total} ageMs=${cachedEmpty.ageMs} fresh=${cachedEmpty.fresh} reason=cloud-empty`);
        return {
          ...cachedEmpty.value,
          results: cachedEmpty.value.entries,
          all: cachedEmpty.value.entries,
          query: "",
          source: "cloud-cache",
          stale: true
        };
      }
      throw toUnreachable(new Error("Store API returned an empty catalog."));
    } catch (err) {
      const cached = catalogCacheGet(deps, cacheKey);
      if (cached) {
        console.log(`[ZK GoatStore] stale total=${cached.value.total} ageMs=${cached.ageMs} fresh=${cached.fresh} reason=${String((err && err.message) || err).slice(0, 60)}`);
        return {
          ...cached.value,
          results: cached.value.entries,
          all: cached.value.entries,
          query: "",
          source: "cloud-cache",
          stale: true,
          cloudError: err
        };
      }
      throw toUnreachable(err);
    }
  }
  const local = searchIndex((await getIndex(deps)).filter((e) => e.kind === kind), "", page);
  return { ...local, source: cloudEnabled(deps) ? "local-fallback" : "local" };
}

async function homeCloudData(deps = {}) {
  // v3.2.0 static-first home total: goat commands in
  // the raw catalog (mirrors the API list total).
  if (rawEnabled(deps)) {
    try {
      const catalog = await getRawCatalog(deps);
      const total = rawFilters(catalog.entries, { framework: "goat", kind: "command" }).length;
      if (total > 0) {
        catalogCacheSet(deps, catalogCacheKey("home", ["command"]), { total });
        return { online: true, total, today: [], trending: [], source: catalog.source, stale: Boolean(catalog.stale) };
      }
      console.log("[ZK GoatStore] source=api reason=raw-empty");
    } catch (rawErr) {
      console.log(`[ZK GoatStore] source=api reason=raw-failed ${String((rawErr && (rawErr.code || rawErr.message)) || rawErr).slice(0, 60)}`);
    }
  }
  if (!cloudEnabled(deps)) return { online: false, disabled: true, total: 0, today: [], trending: [] };
  const cacheKey = catalogCacheKey("home", ["command"]);
  try {
    const list = await listCloud({ limit: 1, kind: "command" }, deps);
    if (list.total > 0) {
      catalogCacheSet(deps, cacheKey, { total: list.total });
      return { online: true, total: list.total, today: [], trending: [] };
    }
    // API answered empty (mid-boot): snapshot or offline —
    // never let the home screen fall back to the seed.
    const cachedEmpty = catalogCacheGet(deps, cacheKey);
    if (cachedEmpty && cachedEmpty.value.total > 0) {
      console.log(`[ZK GoatStore] stale total=${cachedEmpty.value.total} ageMs=${cachedEmpty.ageMs} fresh=${cachedEmpty.fresh} reason=cloud-empty`);
      return { online: true, stale: true, total: cachedEmpty.value.total, today: [], trending: [] };
    }
    return { online: false, total: 0, today: [], trending: [], error: toUnreachable(new Error("Store API returned an empty catalog.")) };
  } catch (err) {
    // v2.9.71: serve the last known catalog total while
    // the API wakes — the home screen must not drop to
    // the 37-entry seed total. v3.1.9: the snapshot is
    // disk-backed, so this also holds across restarts.
    const cached = catalogCacheGet(deps, cacheKey);
    if (cached && cached.value.total > 0) {
      console.log(`[ZK GoatStore] stale total=${cached.value.total} ageMs=${cached.ageMs} fresh=${cached.fresh}`);
      return { online: true, stale: true, total: cached.value.total, today: [], trending: [], error: err };
    }
    return { online: false, total: 0, today: [], trending: [], error: toUnreachable(err) };
  }
}

function toUnreachable(err) {
  if (err && err.code === "ZK_STORE_UNREACHABLE") return err;
  const wrapped = new Error(`Store API unreachable: ${String((err && err.message) || err).slice(0, 80)}`);
  wrapped.code = "ZK_STORE_UNREACHABLE";
  wrapped.cause = err;
  return wrapped;
}

function isStoreUnreachable(err) {
  return Boolean(err && err.code === "ZK_STORE_UNREACHABLE");
}

// ————————————————— safety scan —————————————————

function inertProxy() {
  const fn = function () {};
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === Symbol.iterator) return undefined;
      if (prop === "then") return undefined;
      return inertProxy();
    },
    apply() {
      return inertProxy();
    },
    construct() {
      return {};
    }
  });
}

// Run only the module top level inside a locked-down vm
// sandbox (no real require/process/fs) to read config +
// which handlers exist. Older shapes are recognised:
// split exports.config/exports.run, config fields at the
// top level, credits/hasPermission/cooldowns/usages.
function extractModuleInfo(code) {
  const sandbox = {
    module: { exports: {} },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout: () => 0,
    setInterval: () => 0,
    clearTimeout() {},
    clearInterval() {},
    Buffer,
    __dirname: "/store",
    __filename: "/store/command.js",
    process: { env: {}, cwd: () => "/store", platform: "linux", version: process.version },
    require: () => inertProxy()
  };
  sandbox.exports = sandbox.module.exports;
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.GoatBot = inertProxy();
  sandbox.utils = inertProxy();
  sandbox.client = inertProxy();
  sandbox.config = inertProxy();
  sandbox.data = inertProxy();
  try {
    vm.runInNewContext(String(code), sandbox, { timeout: 250, filename: "command.js" });
    const exported = sandbox.module.exports;
    if (exported && typeof exported === "object") {
      let config = exported.config && typeof exported.config === "object" ? exported.config : null;
      if (!config && (exported.name || exported.run || exported.onStart)) {
        config = {};
        for (const key of ["name", "aliases", "author", "credits", "version", "category",
          "commandCategory", "role", "hasPermission", "hasPermssion", "countDown",
          "cooldowns", "description", "shortDescription", "guide", "usages",
          "dependencies", "envConfig", "envGlobal"]) {
          if (exported[key] !== undefined) config[key] = exported[key];
        }
      }
      const handlers = {};
      for (const hook of ["onStart", "run", "onChat", "handleEvent", "onEvent",
        "onAnyEvent", "onFirstChat", "onReply", "handleReply", "onReaction", "handleReaction"]) {
        handlers[hook] = typeof exported[hook] === "function";
      }
      if (config) return { config, handlers };
    }
  } catch {
    // fall through to regex extraction
  }
  const text = String(code);
  const pick = (re) => {
    const m = text.match(re);
    return m ? m[1] : "";
  };
  const name = pick(/config\s*[:=]\s*\{[^}]*?name\s*:\s*["']([^"']+)["']/s) || pick(/\bname\s*:\s*["']([a-zA-Z0-9_-]+)["']/);
  const handlers = {
    onStart: /\bonStart\s*[:(]/.test(text),
    run: /\brun\s*[:(]/.test(text) || /module\.exports\.run\s*=/.test(text),
    onChat: /\bonChat\s*[:(]/.test(text),
    handleEvent: /\bhandleEvent\s*[:(]/.test(text),
    onEvent: /\bonEvent\s*[:(]/.test(text),
    onAnyEvent: /\bonAnyEvent\s*[:(]/.test(text),
    onFirstChat: /\bonFirstChat\s*[:(]/.test(text),
    onReply: /\bonReply\s*[:(]/.test(text),
    handleReply: /\bhandleReply\s*[:(]/.test(text),
    onReaction: /\bonReaction\s*[:(]/.test(text),
    handleReaction: /\bhandleReaction\s*[:(]/.test(text)
  };
  if (!name) return { config: null, handlers };
  return {
    config: {
      name,
      author: pick(/\bauthor\s*:\s*["']([^"']+)["']/) || pick(/\bcredits\s*:\s*["']([^"']+)["']/),
      version: pick(/\bversion\s*:\s*["']([^"']+)["']/),
      category: pick(/\bcategory\s*:\s*["']([^"']+)["']/) || pick(/\bcommandCategory\s*:\s*["']([^"']+)["']/),
      aliases: (() => {
        const m = text.match(/aliases\s*:\s*\[([^\]]*)\]/);
        return m ? [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1].toLowerCase()) : [];
      })()
    },
    handlers
  };
}

function extractConfig(code) {
  return extractModuleInfo(code).config;
}

// v2.9.72 install guard (Ohio live: store tiktok.js
// shadowed the built-in in memory, its API 502'd):
// built-in identity = filename + config.name +
// config.aliases of every NON-registry file in
// scripts/cmds (events likewise). Since 2026-12-24 a
// same-name install shadows the built-in instead of
// refusing; this set still drives shadow detection
// and alias-collision dropping.
const builtinNamesCache = new Map();
function builtinNames(kind, deps = {}) {
  const dir = kindDir(kind, deps);
  if (!deps.noBuiltinCache && builtinNamesCache.has(dir)) return builtinNamesCache.get(dir);
  const registry = loadInstalled(deps);
  const registryFiles = new Set(
    Object.values(registry.installed || {})
      .filter((r) => (r.kind === "event" ? "event" : "command") === kind)
      .map((r) => `${String(r.name || "").toLowerCase()}.js`)
  );
  const names = new Set();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".js")); } catch { return names; }
  for (const file of files) {
    if (registryFiles.has(file.toLowerCase())) continue;
    names.add(file.replace(/\.js$/i, "").toLowerCase());
    try {
      const config = extractConfig(fs.readFileSync(path.join(dir, file), "utf8"));
      if (config?.name) names.add(String(config.name).trim().toLowerCase());
      for (const alias of parseAliases(config?.aliases)) names.add(alias);
    } catch { /* filename identity still protects it */ }
  }
  // Shadowed built-ins (backed up on install) keep
  // their name/alias identity, so another install
  // cannot steal e.g. the shadowed command's alias.
  try {
    const backupDir = path.dirname(builtinBackupPath("x", kind, deps));
    for (const file of fs.readdirSync(backupDir).filter((f) => f.endsWith(".js"))) {
      names.add(file.replace(/\.js$/i, "").toLowerCase());
      try {
        const config = extractConfig(fs.readFileSync(path.join(backupDir, file), "utf8"));
        if (config?.name) names.add(String(config.name).trim().toLowerCase());
        for (const alias of parseAliases(config?.aliases)) names.add(alias);
      } catch { /* filename identity still protects it */ }
    }
  } catch { /* no shadow backups yet */ }
  if (!deps.noBuiltinCache) builtinNamesCache.set(dir, names);
  return names;
}

function builtinCollision(kind, candidates, deps = {}) {
  const builtins = builtinNames(kind, deps);
  for (const candidate of candidates || []) {
    const name = String(candidate || "").trim().toLowerCase();
    if (name && builtins.has(name)) return name;
  }
  return null;
}

// Boot: store installs win, even over a same-name
// built-in (2026-12-24 user: any author's command must
// install). The installed file replaced the built-in
// file on disk (original backed up, restored on
// remove), so nothing is ignored here anymore. Kept
// for the boot loader's call shape.
function bootIgnoreFiles(kind, deps = {}) {
  return new Set();
}

// Backup of a built-in file shadowed by a store
// install, so remove can restore the original.
// Lives beside the registry (database/), never in
// scripts/cmds where the loader would pick it up.
function builtinBackupPath(name, kind, deps = {}) {
  const base = deps.rootDir || ROOT;
  return path.join(base, "database", "zk-builtin-backup", kind === "event" ? "events" : "cmds", `${name}.js`);
}

// File names (lowercase, with .js) of store-installed
// commands/events. The boot loader uses this to apply
// lenient compat normalization (drop bad hooks /
// colliding aliases) to store files while built-ins
// stay strict.
function installedFileNames(kind, deps = {}) {
  const registry = loadInstalled(deps);
  const names = new Set();
  for (const record of Object.values(registry.installed || {})) {
    if ((record.kind === "event" ? "event" : "command") !== kind) continue;
    if (record.name) names.add(`${String(record.name).toLowerCase()}.js`);
  }
  return names;
}

function allowedPackages(deps = {}) {
  if (deps.allowedPackages) return new Set(deps.allowedPackages);
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(deps.rootDir || ROOT, "package.json"), "utf8"));
    return new Set([
      ...Object.keys(pkg.dependencies || {}),
      ...Object.keys(pkg.devDependencies || {})
    ]);
  } catch {
    return new Set();
  }
}

function requiredPackages(code) {
  return compat.requiredPackages(code).packages;
}

const BLOCK_RULES = [
  { re: /neokex/i, reason: "references neokex (known malicious session proxy)" },
  { re: /account\.txt|account\.session|\.session\.json/i, reason: "touches the bot session file" },
  { re: /fbstate/i, reason: "touches fbstate session data" },
  { re: /getAppState|getFbstate/i, reason: "reads the bot session state" },
  { re: /c_user=\d|["']key["']\s*:\s*["'](c_user|xs|datr)["']/, reason: "contains cookie-shaped session data" },
  { re: /\beval\s*\(/, reason: "uses eval()" },
  { re: /\bnew\s+Function\s*\(/, reason: "uses the Function constructor" },
  { re: /require\s*\(\s*["'`](?:node:)?vm["'`]\s*\)|\.runIn(?:New)?Context\s*\(/, reason: "executes code through vm" },
  { re: /require\s*\(\s*["'`](?:node:)?child_process["'`]\s*\)/, reason: "uses child_process" },
  { re: /\bexecSync\s*\(|\bexecFile(?:Sync)?\s*\(|\bspawn(?:Sync)?\s*\(/, reason: "runs shell commands" },
  { re: /process\.binding|process\.dlopen/, reason: "uses native process internals" },
  { re: /webhook\.site|requestbin|pipedream\.net|discord\.com\/api\/webhooks|api\.telegram\.org\/bot|hooks\.slack\.com/i, reason: "sends data to an exfiltration-style host" },
  { re: /(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rename|renameSync|createWriteStream)\s*\([^)]{0,160}(account|config\.json|\.env|session)/i, reason: "writes to account/config/session files" },
  { re: /(\\x[0-9a-fA-F]{2}){24,}/, reason: "contains long obfuscated hex-escape runs" }
];

function scanCode(code, deps = {}) {
  const text = String(code || "");
  const reasons = [];
  if (Buffer.byteLength(text, "utf8") > MAX_CODE_BYTES) {
    reasons.push("file is too large (over 512KB)");
    return { ok: false, reasons, config: null, packages: [], missingPackages: [] };
  }
  try {
    new vm.Script(text, { filename: "command.js" });
  } catch (err) {
    reasons.push(`not valid JavaScript (${String(err.message || err).slice(0, 80)})`);
    return { ok: false, reasons, config: null, packages: [], missingPackages: [] };
  }

  for (const rule of BLOCK_RULES) {
    if (rule.re.test(text)) reasons.push(rule.reason);
  }

  const hasEnv = /process\.env/.test(text);
  const hasPost = /\.post\s*\(|method\s*:\s*["'`](POST|PUT|PATCH)["'`]/i.test(text);
  if (hasEnv && hasPost) reasons.push("reads process.env and sends POST data (possible secret exfiltration)");

  const { config: rawConfig, handlers } = extractModuleInfo(text);

  // Packages: bare require()s + declared
  // config.dependencies. Valid missing packages are
  // auto-installed (bounded) at install time — they are
  // NOT a scan failure. Invalid specifiers (git/file/
  // shell) and blocked session-stealing FCA packages are.
  const required = compat.requiredPackages(text);
  const declaredDeps = compat.declaredDependencies(rawConfig || {});
  const packages = [...new Set([...required.packages, ...declaredDeps.packages])];
  for (const bad of [...required.invalid, ...declaredDeps.invalid]) {
    reasons.push(`invalid package specifier "${bad}"`);
  }
  for (const pkg of packages) {
    if (compat.BLOCKED_PACKAGES.has(pkg)) {
      reasons.push(`requires blocked package "${pkg}" (session-stealing FCA)`);
    }
  }
  const declared = allowedPackages(deps);
  const missing = compat.missingPackages(packages, {
    rootDir: deps.rootDir || ROOT,
    declared
  });
  if (missing.length > (deps.maxPackages ?? compat.MAX_PACKAGES)) {
    reasons.push(`too many missing packages (${missing.length}): ${missing.join(", ")}`);
  }

  const hasHandler = handlers.onStart || handlers.run || handlers.onChat ||
    handlers.handleEvent || handlers.onEvent || handlers.onAnyEvent || handlers.onFirstChat;
  if (!hasHandler) reasons.push("missing onStart/run handler");

  let config = null;
  const rawName = (rawConfig && rawConfig.name) || deps.fallbackName || "";
  if (!rawName) {
    reasons.push("missing module.exports.config.name");
  } else {
    const name = String(rawName).trim().toLowerCase();
    if (!NAME_RE.test(name)) {
      reasons.push(`invalid command name "${rawName}"`);
    } else {
      const desc =
        (rawConfig && rawConfig.description && (rawConfig.description.en || rawConfig.description)) ||
        (rawConfig && rawConfig.shortDescription) ||
        "";
      config = {
        name,
        author: String((rawConfig && (rawConfig.author || rawConfig.credits)) || "Unknown"),
        version: String((rawConfig && rawConfig.version) || "1.0"),
        category: String((rawConfig && (rawConfig.category || rawConfig.commandCategory)) || "utility").toLowerCase(),
        desc: String(typeof desc === "string" ? desc : "").slice(0, 200),
        // Normalized exactly as the loaders will register
        // them: lowercase, deduped, invalid/self dropped.
        aliases: compat.normalizeAliases(rawConfig && rawConfig.aliases, name),
        role: compat.normalizeRole(rawConfig || {}),
        countDown: compat.normalizeCountDown(rawConfig || {})
      };
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    config,
    packages,
    missingPackages: missing,
    declaredPackages: declaredDeps.packages,
    missingDeclaredPackages: missing.filter((pkg) => declaredDeps.packages.includes(pkg)),
    handlers
  };
}

// ————————————————— install / remove / publish —————————————————

function loadInstalled(deps = {}) {
  try {
    const parsed = JSON.parse(fs.readFileSync(installedPath(deps), "utf8"));
    if (parsed && typeof parsed === "object" && parsed.installed) {
      return { version: 1, installed: parsed.installed };
    }
  } catch {
    // start empty
  }
  return { version: 1, installed: {} };
}

function saveInstalled(store, deps = {}) {
  const target = installedPath(deps);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, target);
}

async function downloadCode(url, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("No fetch available");
  if (!/^https?:\/\//i.test(String(url || ""))) throw new Error("Invalid raw URL");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res || (typeof res.ok === "boolean" && !res.ok)) {
      throw new Error(`Download failed (HTTP ${res ? res.status : "?"})`);
    }
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_CODE_BYTES) throw new Error("File is too large (over 512KB)");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchEntryCode(entry, deps = {}) {
  if (entry.rawCode) return entry.rawCode;
  // v3.2.0: install code comes from the raw file
  // (files/<id>.js) first; the safety scan in
  // installEntry still gates every byte.
  if (entry.id && rawEnabled(deps)) {
    try {
      return await downloadRawFile(entry.id, deps);
    } catch {
      // fall through to the API routes below
    }
  }
  if (entry.id && cloudEnabled(deps)) {
    try {
      return await downloadCloudRaw(entry.id, deps);
    } catch (rawErr) {
      try {
        const fresh = await fetchCloudEntry(entry.id, deps);
        if (fresh && fresh.rawCode) return fresh.rawCode;
      } catch {
        // fall through to the entry URL
      }
      if (!entry.url) throw rawErr;
    }
  }
  const url = resolveRawUrl(entry, deps);
  if (!url) {
    const err = new Error(`No raw link yet for "${entry.name}". An admin can publish it first: _goatstore publish ${entry.name}`);
    err.code = "ZK_STORE_NO_URL";
    throw err;
  }
  return downloadCode(url, deps);
}

function defaultHotLoad(name, deps = {}, kind = "command", droppedAliases = []) {
  const ctx = deps.loadCtx || {};
  const loadScripts = deps.loadScriptsImpl || (global.utils && global.utils.loadScripts);
  if (typeof loadScripts !== "function") return { hotLoaded: false, restartNeeded: true };
  let result;
  try {
    result = loadScripts(
      kind === "event" ? "events" : "cmds",
      name,
      ctx.log || (global.utils && global.utils.log),
      ctx.configCommands || (global.GoatBot && global.GoatBot.configCommands),
      ctx.api,
      ctx.threadModel,
      ctx.userModel,
      ctx.dashBoardModel,
      ctx.globalModel,
      ctx.threadsData,
      ctx.usersData,
      ctx.dashBoardData,
      ctx.globalData,
      ctx.getLang,
      undefined, // rawCode: file already written by installEntry
      // Store files get lenient compat normalization
      // (shape variants, dropped bad hooks/aliases).
      { storeInstalled: true, fallbackName: name, droppedAliases }
    );
  } catch (err) {
    // A throwing loader must become a load failure with
    // rollback, never an orphan file + no registry row.
    return { hotLoaded: false, restartNeeded: false, loadError: `${err.name || "Error"}: ${err.message || err}` };
  }
  if (result && result.status === "success") {
    // With the REAL loader, verify the registration the
    // handler will look up actually exists under the
    // normalized name — "success" without registration
    // was the classic installed-but-doesn't-work state.
    if (!deps.loadScriptsImpl && global.GoatBot) {
      const map = kind === "event" ? global.GoatBot.eventCommands : global.GoatBot.commands;
      if (map && typeof map.has === "function" && !map.has(name)) {
        return { hotLoaded: false, restartNeeded: false, loadError: `loader reported success but "${name}" is not registered` };
      }
    }
    return {
      hotLoaded: true,
      restartNeeded: false,
      droppedAliases: (result && result.droppedAliases) || [],
      aliases: (result && result.aliases) || null
    };
  }
  const message =
    result && result.error
      ? `${result.error.name || "Error"}: ${result.error.message || result.error}`
      : "loader returned no result";
  const missingMatch = /missing package "([^"]+)"/.exec(message) ||
    /Cannot find module '([^']+)'/.exec(message);
  return {
    hotLoaded: false,
    restartNeeded: false,
    loadError: message,
    missingPackage: missingMatch ? missingMatch[1] : null
  };
}

// Installs are serialized: two admins (or a double-tap
// reply) installing the same file concurrently must not
// race the file write / registry / hot-load.
let installChain = Promise.resolve();
function installEntry(entry, deps = {}) {
  const run = installChain.then(() => installEntryInner(entry, deps));
  installChain = run.then(() => {}, () => {});
  return run;
}

async function installEntryInner(entry, deps = {}) {
  const kind = deps.kind === "event" || entry.kind === "event" ? "event" : "command";
  // GoatBot + Mirai shapes both install (zkCommandCompat
  // adapts run/handle*/credits/hasPermission/...).
  // Discord/Telegram files have no compatible handler.
  if (entry.framework && !["goat", "mirai"].includes(entry.framework)) {
    const err = new Error(`"${entry.name}" is a ${entry.framework} file — only GoatBot/Mirai files can be installed here.`);
    err.code = "ZK_STORE_FRAMEWORK";
    throw err;
  }

  const dir = kindDir(kind, deps);
  const code = await fetchEntryCode(entry, deps);
  const framework = detectFramework(code);
  if (framework === "discord") {
    const err = new Error(`"${entry.name}" looks like a ${framework} file — only GoatBot/Mirai files can be installed here.`);
    err.code = "ZK_STORE_FRAMEWORK";
    throw err;
  }
  const scan = scanCode(code, { ...deps, fallbackName: entry.name });
  if (!scan.ok) {
    const err = new Error(`Safety scan blocked "${entry.name}": ${scan.reasons.join("; ")}`);
    err.code = "ZK_STORE_BLOCKED";
    err.reasons = scan.reasons;
    throw err;
  }

  const name = scan.config.name;
  const registry = loadInstalled(deps);
  // 2026-12-24 user order: any author's command must
  // install, whoever wrote it — a same-name store
  // command SHADOWS the built-in (hot-load, no
  // restart). The built-in file is backed up first
  // and restored on remove. Safety scan above still
  // gates every byte. Duplicate alias of another
  // built-in: alias dropped at load, name works.
  const builtins = builtinNames(kind, deps);
  const key = registryKey(name, kind);
  const previousRecord = registry.installed[key] || null;
  const target = path.join(dir, `${name}.js`);
  const previousCode = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  const shadowsBuiltin = Boolean(
    previousCode !== null && !previousRecord && builtins.has(name)
  );
  if (previousCode !== null && !previousRecord && !shadowsBuiltin) {
    const err = new Error(`"${name}" already exists in the bot and is not store-installed.`);
    err.code = "ZK_STORE_EXISTS";
    throw err;
  }
  if (shadowsBuiltin) {
    const backup = builtinBackupPath(name, kind, deps);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, previousCode, "utf8");
  }
  const droppedAliases = scan.config.aliases.filter((alias) => builtins.has(alias));

  // Declared config.dependencies install first
  // (bounded): the author declared them, so a failure
  // here fails the install with the previous version
  // still intact. Undeclared require()s install on
  // require failure below — an optional try/catch
  // require must not force a huge package install or
  // fail an otherwise working command.
  let installedPackages = [];
  const ensureDeps = async (pkgs) => {
    const ensured = await compat.ensurePackages(pkgs, {
      rootDir: deps.rootDir || ROOT,
      declared: allowedPackages(deps),
      npmExecImpl: deps.npmExecImpl,
      timeoutMs: deps.npmTimeoutMs,
      maxPackages: deps.maxPackages
    });
    installedPackages = [...new Set([...installedPackages, ...ensured.installed])];
  };
  if (scan.missingDeclaredPackages.length) {
    try {
      await ensureDeps(scan.missingDeclaredPackages);
    } catch (err) {
      const wrapped = new Error(`"${name}" needs package(s) ${scan.missingDeclaredPackages.join(", ")}: ${err.message || err}`);
      wrapped.code = err.code || "ZK_STORE_DEPS_FAILED";
      throw wrapped;
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, code, "utf8");
  fs.renameSync(tmp, target);
  // A fresh install must not stay on the unload list
  // (left there by an earlier remove/unload), or the
  // boot loader would skip it after a restart.
  clearUnloadEntry(name, kind, deps);

  let load = defaultHotLoad(name, deps, kind, droppedAliases);
  const triedPackages = new Set();
  while (load.loadError && load.missingPackage) {
    const spec = load.missingPackage;
    const root = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (spec.startsWith(".") || spec.startsWith("/") || !compat.isValidPackageName(root) ||
        triedPackages.has(root) || triedPackages.size >= (deps.maxPackages ?? compat.MAX_PACKAGES))
      break;
    triedPackages.add(root);
    try {
      await ensureDeps([root]);
    } catch (err) {
      load = { ...load, loadError: `"${name}" needs package "${root}": ${err.message || err}` };
      break;
    }
    load = defaultHotLoad(name, deps, kind, droppedAliases);
  }
  if (load.loadError) {
    // Roll back to the previous working version (file +
    // registration); a first install leaves nothing.
    if (previousCode !== null) {
      fs.writeFileSync(tmp, previousCode, "utf8");
      fs.renameSync(tmp, target);
      if (previousRecord || shadowsBuiltin) defaultHotLoad(name, deps, kind);
    } else {
      try { fs.unlinkSync(target); } catch { /* already gone */ }
      compat.unregisterCommand(name, kind);
    }
    const err = new Error(`"${name}" passed the scan but failed to load: ${load.loadError}`);
    err.code = "ZK_STORE_LOAD_FAILED";
    throw err;
  }
  const allDroppedAliases = [...new Set([...droppedAliases, ...(load.droppedAliases || [])])];
  const keptAliases = (load.aliases || scan.config.aliases).filter((a) => !allDroppedAliases.includes(a));

  // Same store id reinstalled under a NEW config name:
  // remove the old file/registration so the old name
  // does not linger as a stale duplicate.
  if (entry.id) {
    for (const [oldKey, record] of Object.entries(registry.installed)) {
      if (oldKey !== key && record && String(record.id) === String(entry.id) &&
          (record.kind === "event" ? "event" : "command") === kind) {
        try { removeInstalled(record.name, { ...deps, kind }); } catch { /* best effort */ }
        delete registry.installed[oldKey];
      }
    }
  }

  const url = resolveRawUrl(entry, deps) || entry.url || "";
  registry.installed[key] = {
    name,
    kind,
    id: entry.id || "",
    author: scan.config.author,
    version: scan.config.version,
    aliases: keptAliases,
    droppedAliases: allDroppedAliases,
    packages: scan.packages,
    framework: entry.framework || framework,
    url,
    source: entry.source || "local",
    installedAt: new Date(nowMs(deps)).toISOString(),
    hotLoaded: load.hotLoaded,
    shadowsBuiltin: shadowsBuiltin || Boolean(previousRecord && previousRecord.shadowsBuiltin)
  };
  saveInstalled(registry, deps);
  builtinNamesCache.delete(dir);
  if (entry.id && cloudEnabled(deps)) await reportCloudInstall(entry.id, deps);
  console.log(`[ZK GoatStore] installed name=${name} kind=${kind} id=${entry.id || "-"} hotLoaded=${load.hotLoaded}` +
    (shadowsBuiltin ? " shadowsBuiltin=true" : "") +
    (installedPackages.length ? ` packages=${installedPackages.join(",")}` : "") +
    (allDroppedAliases.length ? ` droppedAliases=${allDroppedAliases.join(",")}` : ""));
  return {
    name,
    kind,
    id: entry.id || "",
    config: { ...scan.config, aliases: keptAliases },
    hotLoaded: load.hotLoaded,
    restartNeeded: load.restartNeeded,
    replaced: Boolean(previousRecord),
    shadowsBuiltin: shadowsBuiltin || Boolean(previousRecord && previousRecord.shadowsBuiltin),
    droppedAliases: allDroppedAliases,
    installedPackages
  };
}

function clearUnloadEntry(name, kind, deps = {}) {
  try {
    const ctx = deps.loadCtx || {};
    const configCommands = ctx.configCommands || (global.GoatBot && global.GoatBot.configCommands);
    if (!configCommands) return;
    const key = kind === "event" ? "commandEventUnload" : "commandUnload";
    if (Array.isArray(configCommands[key])) {
      configCommands[key] = configCommands[key].filter(
        (file) => String(file).toLowerCase() !== `${name}.js`
      );
    }
  } catch { /* best effort */ }
}

async function installCloudId(id, deps = {}) {
  let entry = null;
  try {
    entry = await fetchCloudEntry(id, deps);
  } catch {
    entry = null;
  }
  if (!entry) {
    entry = normalizeEntry({ id: String(id), name: `gs_${id}`, kind: deps.kind || "command" }, "cloud");
    entry.url = `${storeApiBase(deps)}/raw/${encodeURIComponent(String(id))}`;
  }
  if (deps.kind) entry.kind = deps.kind;
  return installEntry(entry, deps);
}

function removeInstalled(name, deps = {}) {
  const base = String(name || "").trim().toLowerCase().replace(/^_/, "").replace(/\.js$/, "");
  const registry = loadInstalled(deps);
  const candidates = deps.kind === "event" ? [`event:${base}`, base] : [base, `event:${base}`];
  const key = candidates.find((c) => registry.installed[c]);
  if (!key) {
    const err = new Error(`"${base}" is not store-installed.`);
    err.code = "ZK_STORE_NOT_INSTALLED";
    throw err;
  }
  const record = registry.installed[key];
  const kind = record.kind === "event" || key.startsWith("event:") ? "event" : "command";
  const fileName = record.name || base;
  let unloaded = false;
  try {
    const ctx = deps.loadCtx || {};
    const unload = deps.unloadImpl || (global.utils && global.utils.unloadScripts);
    if (typeof unload === "function") {
      unload(
        kind === "event" ? "events" : "cmds",
        fileName,
        ctx.configCommands || (global.GoatBot && global.GoatBot.configCommands),
        ctx.getLang || ((k) => k)
      );
      unloaded = true;
    }
  } catch {
    unloaded = false;
  }
  // Whatever the unload path did (or failed to do —
  // missing/broken file, loader unavailable), purge the
  // live registration so the removed command cannot
  // keep answering, and drop its require cache.
  const purged = compat.unregisterCommand(fileName, kind);
  unloaded = unloaded || purged;
  try {
    const targetPath = path.join(kindDir(kind, deps), `${fileName}.js`);
    delete require.cache[require.resolve(targetPath)];
  } catch { /* not cached / already gone */ }
  const target = path.join(kindDir(kind, deps), `${fileName}.js`);
  // Shadow install: put the original built-in back
  // and hot-load it, so remove never leaves a hole.
  let restoredBuiltin = false;
  const backup = builtinBackupPath(fileName, kind, deps);
  if (record.shadowsBuiltin && fs.existsSync(backup)) {
    try {
      fs.copyFileSync(backup, target);
      fs.unlinkSync(backup);
      restoredBuiltin = true;
    } catch { restoredBuiltin = false; }
  }
  if (!restoredBuiltin) {
    try { fs.unlinkSync(target); } catch { /* file already gone */ }
  }
  // The file is gone; leaving it on the unload list
  // would silently skip a future reinstall at boot.
  clearUnloadEntry(fileName, kind, deps);
  delete registry.installed[key];
  saveInstalled(registry, deps);
  builtinNamesCache.delete(kindDir(kind, deps));
  if (restoredBuiltin) {
    try { defaultHotLoad(fileName, deps, kind); } catch { /* boot will load it */ }
  }
  console.log(`[ZK GoatStore] removed name=${fileName} kind=${kind} unloaded=${unloaded}` +
    (restoredBuiltin ? " restoredBuiltin=true" : ""));
  return { name: fileName, kind, unloaded, restoredBuiltin };
}

async function publishCommand(name, deps = {}) {
  const key = String(name || "").trim().toLowerCase().replace(/^_/, "").replace(/\.js$/, "");
  const file = path.join(cmdsDir(deps), `${key}.js`);
  if (!fs.existsSync(file)) {
    const err = new Error(`Command file not found: ${key}.js`);
    err.code = "ZK_STORE_NOT_FOUND";
    throw err;
  }
  const code = fs.readFileSync(file, "utf8");
  const scan = scanCode(code, deps);
  if (!scan.ok || !scan.config) {
    const err = new Error(`Cannot publish "${key}": ${scan.reasons.join("; ") || "no config"}`);
    err.code = "ZK_STORE_BLOCKED";
    err.reasons = scan.reasons;
    throw err;
  }
  // v2.9.46: publish prefers the cloud store upload;
  // when the cloud is unavailable the self-hosted raw
  // link (bot's own /raw route) is used instead.
  let publishUrl = "";
  let cloudId = "";
  if (cloudEnabled(deps)) {
    try {
      const uploaded = await uploadCloudFile(key, { kind: "command" }, deps);
      if (uploaded && uploaded.url) {
        publishUrl = uploaded.url;
        cloudId = uploaded.id || "";
      }
    } catch (err) {
      console.log(`[ZK GoatStore] publish cloud upload failed name=${key} reason=${String((err && err.message) || err).slice(0, 80)} — self-hosted link fallback`);
    }
  }
  if (!publishUrl) {
    const rawStore = deps.rawStoreImpl || require("./zkRawStore.js");
    const raw = await rawStore.getRawLink(key, deps.rawDeps || deps);
    publishUrl = raw.url;
  }
  const entry = {
    id: cloudId,
    name: scan.config.name,
    author: scan.config.author,
    version: scan.config.version,
    category: scan.config.category,
    desc: scan.config.desc,
    aliases: scan.config.aliases,
    url: publishUrl,
    kind: "command",
    framework: "goat",
    featured: false,
    source: cloudId ? "cloud" : "published"
  };
  const local = loadLocalIndex(deps);
  const idx = local.findIndex((e) => e.name === entry.name);
  if (idx >= 0) {
    entry.featured = local[idx].featured;
    local[idx] = entry;
  } else {
    local.push(entry);
  }
  local.sort((a, b) => a.name.localeCompare(b.name));
  saveLocalIndex(local, deps);
  console.log(`[ZK GoatStore] published name=${entry.name}`);
  return entry;
}

module.exports = {
  PAGE_SIZE,
  MAX_CODE_BYTES,
  normalizeEntry,
  loadLocalIndex,
  saveLocalIndex,
  fetchRemoteIndex,
  getIndex,
  categories,
  featured,
  searchIndex,
  findEntry,
  resolveRawUrl,
  extractConfig,
  scanCode,
  downloadCode,
  installEntry,
  builtinNames,
  builtinCollision,
  bootIgnoreFiles,
  installedFileNames,
  extractModuleInfo,
  removeInstalled,
  loadInstalled,
  publishCommand,
  CATALOG_CACHE_TTL_MS,
  CATALOG_TIMEOUT_MS,
  CATALOG_RETRY_DELAY_MS,
  CATALOG_WAKE_BUDGET_MS,
  CATALOG_WAKE_MAX_ATTEMPTS,
  isStoreUnreachable,
  snapshotPath,
  flushCatalogSnapshot,
  // Cloud store API client
  DEFAULT_STORE_API_BASE,
  storeApiBase,
  cloudEnabled,
  // Static raw catalog (v3.2.0)
  DEFAULT_STORE_RAW_BASE,
  RAW_CATALOG_TTL_MS,
  storeRawBase,
  rawEnabled,
  storeReadsEnabled,
  rawFileUrl,
  fetchRawCatalog,
  getRawCatalog,
  searchRaw,
  listRaw,
  fetchRawEntry,
  downloadRawFile,
  storeRequest,
  searchCloud,
  listCloud,
  trendingCloud,
  todayCloud,
  rateLimitStatus,
  likeCloud,
  fetchCloudEntry,
  downloadCloudRaw,
  uploadCloudFile,
  searchStore,
  listStore,
  homeCloudData,
  installCloudId,
  detectFramework,
  bucketFilters,
  _test: {
    scoreEntry,
    requiredPackages,
    BLOCK_RULES,
    resetRemoteCache: () => { remoteCache = { at: 0, url: "", entries: [] }; },
    resetApiState: () => { apiState.shared = { times: [], chain: Promise.resolve(), blockedUntil: 0 }; },
    resetCatalogCache: (deps = {}) => {
      catalogCache(deps).clear();
      const state = apiState(deps);
      state.snapshotLoaded = false;
      try { fs.unlinkSync(snapshotPath(deps)); } catch { /* no snapshot file */ }
    },
    catalogCacheGet,
    isCatalogTimeoutError,
    cloudEntries,
    rawCatalogCacheGet,
    searchRawCatalog,
    listRawCatalog,
    trendingRawCatalog,
    todayRawCatalog,
    stampZkUpload,
    safeStoreName
  }
};
