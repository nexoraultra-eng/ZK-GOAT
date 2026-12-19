"use strict";

/**
 * zkRawStore.js — raw-link store core
 * Author : ZK Zihad
 *
 * Uploads a bot code file to a public paste service and
 * returns a RAW link (plain-text URL), like the
 * pastebin-raw links ZK Zihad showed (goatstore.js /
 * autolink.js). Links are cached per file content-hash
 * in database/zk-rawstore.json, so repeat calls are
 * instant and a changed file gets a fresh link.
 *
 * Services are tried in order until one answers with a
 * usable URL (10s timeout each). Every returned URL is
 * fetched back and must answer 200 with the file's own
 * plain text before it is cached or returned — a link
 * that lands on an HTML bot-check/interstitial page
 * (dpaste.org did this in Messenger's in-app browser)
 * is rejected and the next service is tried:
 *   1. ZK_PASTE_URL env override (POST text, URL back)
 *   2. paste.rs   (POST https://paste.rs/; one retry
 *      after 2s on HTTP 400 — live 2026-12-19 a second
 *      upload 16s after a success hit paste.rs 400)
 *   3. ix.io      (POST https://ix.io/ f:1)
 *   4. sprunge.us (POST sprunge=<text>)
 *   5. hastebin   (POST /documents → /raw/<key>)
 *   6. 0x0.st     (POST https://0x0.st file)
 * Per-service failures log the HTTP status. The cache
 * is two-layer (in-memory + file, key path+sha256) so
 * an unchanged file always hits on the same instance
 * even if the file write is lost (ephemeral disk).
 *
 * Safety: only .js/.md/.json files under scripts/ and
 * fb-chat-api/ can be shared. account.txt, *.session.json,
 * config.json and .env are hard-blocked, tmp/ is blocked,
 * and cookie-shaped content (fbstate JSON) is refused.
 *
 * v2.9.46 self-hosting: every public paste service
 * failed live from the Singapore host (paste.rs 400,
 * ix.io no URL, sprunge 404, hastebin 401, 0x0.st
 * fetch failed), so raw files are now served by the
 * bot's own HTTP server (bot/healthServer.js route
 * GET /raw/<relPath>, text/plain, same allowlist +
 * blocklist). _raw returns the deterministic
 * self-hosted link instantly — no upload. The paste
 * chain below remains only as a fallback when no
 * public base URL is known (ZK_RAW_BASE_URL env, else
 * Render's RENDER_EXTERNAL_URL).
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_STORE_PATH = path.join(ROOT, "database", "zk-rawstore.json");
const ALLOWED_EXTS = new Set([".js", ".md", ".json"]);
const ALLOWED_ROOTS = ["scripts", "fb-chat-api"];
const NAME_SEARCH_DIRS = [
  path.join("scripts", "cmds"),
  path.join("scripts", "cmds", "assets"),
  path.join("fb-chat-api", "zk-fca")
];
const MAX_BYTES = 1024 * 1024;
// Reply/typed code (v2.9.58) caps at 512KB — pasted
// snippets, not whole repos.
const MAX_CONTENT_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 10000;

function storePath(deps = {}) {
  return deps.storePath || process.env.ZK_RAWSTORE_PATH || DEFAULT_STORE_PATH;
}

function isBlockedName(base) {
  const lower = String(base || "").toLowerCase();
  if (lower === "account.txt" || lower === "config.json" || lower === ".env") return true;
  if (lower.endsWith(".session.json")) return true;
  if (lower.startsWith("account.")) return true;
  if (lower.includes(".env")) return true;
  return false;
}

// Refuse cookie-shaped content (fbstate JSON / cookie
// strings) even inside an otherwise allowed file or a
// replied/typed snippet (v2.9.58: reply code goes
// through the same gate before any upload).
function looksLikeSecrets(content) {
  const text = String(content || "");
  if (/"key"\s*:\s*"(c_user|xs|datr|sb|fr|presence)"/.test(text)) return true;
  if (/\bc_user=\d{6,}/.test(text)) return true;
  if (/\b(xs|datr|sb|fr)=[A-Za-z0-9%._-]{8,}/.test(text)) return true;
  // appState/fbstate dumps: a cookie array literal.
  if (/(appState|fbstate)\s*[:=]\s*\[?\s*\{\s*"key"\s*:/i.test(text)) return true;
  return false;
}

function normalizeInput(input) {
  let text = String(input || "").trim();
  text = text.replace(/\\/g, "/");
  text = text.replace(/^\.\//, "").replace(/^\//, "");
  if (text.startsWith("_")) text = text.slice(1);
  return text.trim();
}

function checkCandidate(rootDir, relPosix) {
  const rel = path.posix.normalize(relPosix);
  if (rel.startsWith("..") || rel.includes("/../")) return null;
  const parts = rel.split("/");
  if (!ALLOWED_ROOTS.includes(parts[0])) return null;
  if (parts.includes("tmp")) return null;
  const base = parts[parts.length - 1];
  if (isBlockedName(base)) return null;
  if (!ALLOWED_EXTS.has(path.posix.extname(base).toLowerCase())) return null;
  const abs = path.join(rootDir, ...parts);
  const relToRoot = path.relative(rootDir, abs);
  if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) return null;
  try {
    if (!fs.statSync(abs).isFile()) return null;
  } catch {
    return null;
  }
  return { abs, relPath: rel, name: base };
}

// Resolve a user-supplied name/path to an allowed file.
// Accepts: "music", "music.js", "_music",
// "scripts/cmds/music.js", "fb-chat-api/zk-fca/music.js".
function resolveFile(input, deps = {}) {
  const rootDir = deps.rootDir || ROOT;
  const text = normalizeInput(input);
  if (!text) return null;

  if (text.includes("/")) {
    return checkCandidate(rootDir, text);
  }

  const ext = path.posix.extname(text).toLowerCase();
  const stem = ext ? text.slice(0, -ext.length) : text;
  const exts = ext ? [ext] : [".js", ".md", ".json"];
  for (const dir of NAME_SEARCH_DIRS) {
    for (const e of exts) {
      const hit = checkCandidate(rootDir, `${dir.split(path.sep).join("/")}/${stem}${e}`);
      if (hit) return hit;
    }
  }
  return null;
}

// ---------- self-hosted raw links (v2.9.46) ----------

function selfHostBase(deps = {}) {
  for (const candidate of [deps.rawBaseUrl, process.env.ZK_RAW_BASE_URL, process.env.RENDER_EXTERNAL_URL]) {
    const clean = String(candidate || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\//.test(clean)) return clean;
  }
  return "";
}

function selfHostUrl(relPath, deps = {}) {
  const base = selfHostBase(deps);
  if (!base) return "";
  const encoded = String(relPath || "").split("/").map(encodeURIComponent).join("/");
  return `${base}/raw/${encoded}`;
}

// Serve one allowlisted file for the health server's
// GET /raw/<relPath> route. Accepts a relPath
// ("scripts/cmds/music.js") or a bare name ("music.js"
// / "music"). Returns { status, body, name } — 404 for
// anything blocked, missing, oversized or secret-shaped
// (the route never reveals which).
function serveRawFile(input, deps = {}) {
  const rootDir = deps.rootDir || ROOT;
  const text = normalizeInput(String(input || "").replace(/^raw\//, ""));
  if (!text) return { status: 404, body: "Not Found\n", name: "" };
  const hit = text.includes("/") ? checkCandidate(rootDir, text) : resolveFile(text, deps);
  if (!hit) return { status: 404, body: "Not Found\n", name: "" };
  let content;
  try {
    content = fs.readFileSync(hit.abs, "utf8");
  } catch {
    return { status: 404, body: "Not Found\n", name: "" };
  }
  if (Buffer.byteLength(content, "utf8") > MAX_BYTES || looksLikeSecrets(content)) {
    return { status: 404, body: "Not Found\n", name: "" };
  }
  return { status: 200, body: content, name: hit.name, relPath: hit.relPath };
}

// In-memory cache layer, keyed by store path + relPath +
// sha256. The file cache alone missed live on 2026-12-19
// (second _raw 16s after a success re-uploaded): on an
// ephemeral disk a lost/failed file write must not cost
// a re-upload on the same instance.
const memoryCache = new Map();

function memoryKey(deps, relPath, hash) {
  return `${storePath(deps)}|${relPath}|${hash}`;
}

function rememberEntry(deps, entry) {
  if (!entry || !entry.relPath || !entry.hash) return;
  memoryCache.set(memoryKey(deps, entry.relPath, entry.hash), entry);
}

function recallEntry(deps, relPath, hash) {
  return memoryCache.get(memoryKey(deps, relPath, hash)) || null;
}

function forgetEntry(deps, relPath) {
  const prefix = `${storePath(deps)}|${relPath}|`;
  for (const key of [...memoryCache.keys()]) {
    if (key.startsWith(prefix)) memoryCache.delete(key);
  }
}

function loadStore(deps = {}) {
  let entries = {};
  try {
    const raw = fs.readFileSync(storePath(deps), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object") {
      entries = parsed.entries;
    }
  } catch {
    // missing or corrupt store → memory layer still applies
  }
  // Merge this instance's memory entries over the file.
  const prefix = `${storePath(deps)}|`;
  for (const [key, entry] of memoryCache.entries()) {
    if (key.startsWith(prefix) && entry && entry.relPath) entries[entry.relPath] = entry;
  }
  return { version: 1, entries };
}

function saveStore(store, deps = {}) {
  for (const entry of Object.values(store.entries || {})) rememberEntry(deps, entry);
  const target = storePath(deps);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
    return true;
  } catch (err) {
    console.log(`[ZK Raw] cache save failed (memory cache kept): ${err && err.message ? err.message : err}`);
    return false;
  }
}

function listEntries(deps = {}) {
  const store = loadStore(deps);
  return Object.values(store.entries)
    .filter((e) => e && e.url && e.name)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function deleteEntry(input, deps = {}) {
  const hit = resolveFile(input, deps);
  const store = loadStore(deps);
  const key = hit ? hit.relPath : null;
  if (key && store.entries[key]) {
    delete store.entries[key];
    forgetEntry(deps, key);
    saveStore(store, deps);
    return { deleted: true, name: hit.name };
  }
  // Allow deleting by stored name even if the file moved.
  const wanted = normalizeInput(input).toLowerCase();
  for (const [k, entry] of Object.entries(store.entries)) {
    if (String(entry.name || "").toLowerCase() === wanted || k.toLowerCase() === wanted) {
      delete store.entries[k];
      forgetEntry(deps, k);
      saveStore(store, deps);
      return { deleted: true, name: entry.name };
    }
  }
  return { deleted: false, name: hit ? hit.name : normalizeInput(input) };
}

function extractUrl(text) {
  const first = String(text || "").trim().split(/\s+/)[0] || "";
  return /^https?:\/\/[^\s]+$/.test(first) ? first : null;
}

async function postWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readUrlResponse(res, service) {
  if (!res || (typeof res.ok === "boolean" && !res.ok)) {
    const err = new Error(`${service} answered HTTP ${res ? res.status : "?"}`);
    err.status = res ? res.status : 0;
    throw err;
  }
  const text = typeof res.text === "function" ? await res.text() : "";
  const url = extractUrl(text);
  if (!url) {
    const err = new Error(`${service} returned no URL`);
    err.status = res && typeof res.status === "number" ? res.status : 0;
    throw err;
  }
  return url;
}

// Each service: upload(content, fileName, ctx) → raw URL.
const SERVICES = [
  {
    id: "env",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const target = process.env.ZK_PASTE_URL;
      if (!target) throw new Error("ZK_PASTE_URL not set");
      const res = await postWithTimeout(fetchImpl, target, {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: content
      }, timeoutMs);
      return readUrlResponse(res, "ZK_PASTE_URL");
    }
  },
  {
    id: "paste.rs",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const res = await postWithTimeout(fetchImpl, "https://paste.rs/", {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: content
      }, timeoutMs);
      return readUrlResponse(res, "paste.rs");
    }
  },
  {
    id: "ix.io",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const form = new FormData();
      form.append("f:1", content);
      const res = await postWithTimeout(fetchImpl, "https://ix.io/", {
        method: "POST",
        body: form
      }, timeoutMs);
      return readUrlResponse(res, "ix.io");
    }
  },
  {
    id: "sprunge.us",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const form = new FormData();
      form.append("sprunge", content);
      const res = await postWithTimeout(fetchImpl, "https://sprunge.us", {
        method: "POST",
        body: form
      }, timeoutMs);
      return readUrlResponse(res, "sprunge.us");
    }
  },
  {
    id: "hastebin",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const res = await postWithTimeout(fetchImpl, "https://hastebin.com/documents", {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: content
      }, timeoutMs);
      if (!res || (typeof res.ok === "boolean" && !res.ok)) {
        const err = new Error(`hastebin answered HTTP ${res ? res.status : "?"}`);
        err.status = res ? res.status : 0;
        throw err;
      }
      const text = typeof res.text === "function" ? await res.text() : "";
      let key = "";
      try {
        key = JSON.parse(text).key || "";
      } catch {
        const m = text.match(/"key"\s*:\s*"([^"]+)"/);
        key = m ? m[1] : "";
      }
      if (!key) {
        const err = new Error("hastebin returned no key");
        err.status = typeof res.status === "number" ? res.status : 0;
        throw err;
      }
      return `https://hastebin.com/raw/${encodeURIComponent(key)}`;
    }
  },
  {
    id: "0x0.st",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const form = new FormData();
      form.append("file", new Blob([content], { type: "text/plain" }), fileName);
      const res = await postWithTimeout(fetchImpl, "https://0x0.st", {
        method: "POST",
        body: form
      }, timeoutMs);
      return readUrlResponse(res, "0x0.st");
    }
  }
];

// ---------- reply/typed code chain (v2.9.58) ----------
// ZK Zihad's own raw.js chain, re-implemented: his
// Vercel service first when configured (env
// ZK_RAW_VERCEL_URL + ZK_RAW_API_KEY — never hardcoded),
// then bpa.st, paste.rs, and dpaste LAST (dpaste links
// hit a security-check page in Messenger before, so it
// only runs when the others fail). Every link is
// fetched back and verified before caching, as with
// bot files.
function vercelConfig(deps = {}) {
  const url = String(deps.rawVercelUrl || process.env.ZK_RAW_VERCEL_URL || "").trim().replace(/\/+$/, "");
  const key = String(deps.rawApiKey || process.env.ZK_RAW_API_KEY || "").trim();
  if (!/^https?:\/\//.test(url) || url.includes("YOUR-APP")) return null;
  return { url, key };
}

const CONTENT_SERVICES = [
  {
    id: "vercel",
    skip(deps = {}) {
      return !vercelConfig(deps);
    },
    async upload(content, fileName, { fetchImpl, timeoutMs, deps }) {
      const cfg = vercelConfig(deps);
      if (!cfg) throw new Error("ZK_RAW_VERCEL_URL not set");
      const headers = { "content-type": "text/plain; charset=utf-8" };
      if (cfg.key) headers["x-api-key"] = cfg.key;
      const res = await postWithTimeout(fetchImpl, `${cfg.url}/api/new`, {
        method: "POST",
        headers,
        body: content
      }, timeoutMs);
      if (!res || (typeof res.ok === "boolean" && !res.ok)) {
        const err = new Error(`vercel answered HTTP ${res ? res.status : "?"}`);
        err.status = res ? res.status : 0;
        throw err;
      }
      const text = typeof res.text === "function" ? await res.text() : "";
      let url = "";
      try {
        url = JSON.parse(text).url || "";
      } catch {
        const m = text.match(/"url"\s*:\s*"(https?:\/\/[^"]+)"/);
        url = m ? m[1] : "";
      }
      if (!/^https?:\/\//.test(url)) {
        const err = new Error("vercel returned no URL");
        err.status = typeof res.status === "number" ? res.status : 0;
        throw err;
      }
      return url;
    }
  },
  {
    id: "bpa.st",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const form = new URLSearchParams({ raw: content, expiry: "1month" });
      const res = await postWithTimeout(fetchImpl, "https://bpa.st/curl", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString()
      }, timeoutMs);
      if (!res || (typeof res.ok === "boolean" && !res.ok)) {
        const err = new Error(`bpa.st answered HTTP ${res ? res.status : "?"}`);
        err.status = res ? res.status : 0;
        throw err;
      }
      const text = typeof res.text === "function" ? await res.text() : "";
      const raw = text.match(/Raw URL:\s*(https?:\/\/\S+)/i);
      if (raw) return raw[1];
      const paste = text.match(/Paste URL:\s*(https?:\/\/bpa\.st\/(\S+))/i);
      if (paste) return `https://bpa.st/raw/${paste[2]}`;
      const err = new Error("bpa.st returned no URL");
      err.status = typeof res.status === "number" ? res.status : 0;
      throw err;
    }
  },
  {
    id: "paste.rs",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const res = await postWithTimeout(fetchImpl, "https://paste.rs/", {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: content
      }, timeoutMs);
      return readUrlResponse(res, "paste.rs");
    }
  },
  {
    id: "dpaste",
    async upload(content, fileName, { fetchImpl, timeoutMs }) {
      const form = new URLSearchParams({ content, syntax: "js", expiry_days: "365" });
      const res = await postWithTimeout(fetchImpl, "https://dpaste.org/api/v2/", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString()
      }, timeoutMs);
      if (!res || (typeof res.ok === "boolean" && !res.ok)) {
        const err = new Error(`dpaste answered HTTP ${res ? res.status : "?"}`);
        err.status = res ? res.status : 0;
        throw err;
      }
      const text = typeof res.text === "function" ? await res.text() : "";
      const link = text.trim().replace(/"/g, "").split(/\s+/)[0] || "";
      if (!/^https?:\/\//.test(link)) {
        const err = new Error("dpaste returned no URL");
        err.status = typeof res.status === "number" ? res.status : 0;
        throw err;
      }
      return link.endsWith("/raw") ? link : `${link.replace(/\/+$/, "")}/raw`;
    }
  }
];

// Fetch the returned URL back and require 200 + the
// file's own plain text. An HTML answer (bot-check /
// security interstitial, e.g. dpaste.org in Messenger's
// in-app browser) or a content mismatch rejects the
// service so the chain falls through — only verified
// links are ever cached or returned.
async function verifyRawUrl(url, content, { fetchImpl, timeoutMs }) {
  const res = await postWithTimeout(fetchImpl, url, {
    method: "GET",
    headers: { accept: "text/plain, */*" }
  }, timeoutMs);
  if (!res || (typeof res.ok === "boolean" && !res.ok)) {
    const err = new Error(`verify answered HTTP ${res ? res.status : "?"}`);
    err.status = res ? res.status : 0;
    throw err;
  }
  const contentType = res.headers && typeof res.headers.get === "function"
    ? String(res.headers.get("content-type") || "")
    : "";
  const body = typeof res.text === "function" ? await res.text() : "";
  const head = body.trimStart().slice(0, 64).toLowerCase();
  if (/text\/html/i.test(contentType) || head.startsWith("<!doctype html") || head.startsWith("<html")) {
    throw new Error("verify returned HTML (bot-check/interstitial)");
  }
  const norm = (s) => String(s || "").replace(/\r\n/g, "\n").trimEnd();
  if (norm(body) !== norm(content)) {
    const firstLine = norm(content).split("\n").find((line) => line.trim()) || "";
    if (!firstLine || !body.includes(firstLine)) {
      throw new Error("verify content mismatch");
    }
  }
  return true;
}

function sleepRaw(ms, deps = {}) {
  if (typeof deps.sleepImpl === "function") return deps.sleepImpl(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadWithServices(content, fileName, deps, services) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("No fetch available");
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failures = [];
  for (const service of services) {
    if (service.id === "env" && !process.env.ZK_PASTE_URL && !deps.services) continue;
    if (typeof service.skip === "function" && service.skip(deps)) continue;
    const maxAttempts = service.id === "paste.rs" ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const url = await service.upload(content, fileName, { fetchImpl, timeoutMs, deps });
        await verifyRawUrl(url, content, { fetchImpl, timeoutMs });
        console.log(`[ZK Raw] uploaded file=${fileName} service=${service.id} verify=ok`);
        return { url, service: service.id };
      } catch (err) {
        const status = err && typeof err.status === "number" ? err.status : 0;
        const reason = err && err.message ? err.message : String(err);
        console.log(`[ZK Raw] service=${service.id} attempt=${attempt} failed status=${status || "-"} reason=${reason}`);
        // paste.rs intermittently answers 400 right after
        // a successful upload (live 2026-12-19) — one
        // retry after a short pause before falling through.
        if (service.id === "paste.rs" && status === 400 && attempt < maxAttempts) {
          await sleepRaw(deps.retryDelayMs ?? 2000, deps);
          continue;
        }
        failures.push(`${service.id}: ${reason}`);
        break;
      }
    }
  }
  const err = new Error("All paste services failed. Try again in a bit.");
  err.zkFailures = failures;
  throw err;
}

async function uploadRaw(content, fileName, deps = {}) {
  return uploadWithServices(content, fileName, deps, deps.services || SERVICES);
}

// Raw link for replied/typed code (v2.9.58): no bot
// file path exists, so the content uploads via
// CONTENT_SERVICES and the verified link caches by
// content hash (memory + file, key `content:<hash>`).
async function getContentRawLink(content, title, deps = {}) {
  const text = String(content == null ? "" : content);
  const name = String(title || "Code").trim() || "Code";
  if (!text.trim()) {
    const err = new Error("No code to share.");
    err.code = "ZK_RAW_EMPTY";
    throw err;
  }
  if (Buffer.byteLength(text, "utf8") > MAX_CONTENT_BYTES) {
    const err = new Error("Code is too large to share (max 512KB).");
    err.code = "ZK_RAW_TOO_LARGE";
    throw err;
  }
  if (looksLikeSecrets(text)) {
    const err = new Error("Refused: the code looks like it contains session data.");
    err.code = "ZK_RAW_BLOCKED";
    throw err;
  }
  const hash = crypto.createHash("sha256").update(text).digest("hex");
  const key = `content:${hash}`;
  const memoryHit = recallEntry(deps, key, hash);
  if (memoryHit && memoryHit.url) {
    console.log(`[ZK Raw] content cache hit title=${name} layer=memory`);
    return { name, url: memoryHit.url, service: memoryHit.service || "", cached: true };
  }
  const store = loadStore(deps);
  const cached = store.entries[key];
  if (cached && cached.hash === hash && cached.url) {
    rememberEntry(deps, cached);
    console.log(`[ZK Raw] content cache hit title=${name} layer=file`);
    return { name, url: cached.url, service: cached.service || "", cached: true };
  }
  const { url, service } = await uploadWithServices(text, name, deps, deps.contentServices || CONTENT_SERVICES);
  const entry = {
    name,
    relPath: key,
    hash,
    url,
    service,
    kind: "content",
    updatedAt: new Date().toISOString()
  };
  rememberEntry(deps, entry);
  store.entries[key] = entry;
  saveStore(store, deps);
  return { name, url, service, cached: false };
}

async function getRawLink(input, deps = {}) {
  const hit = resolveFile(input, deps);
  if (!hit) {
    const err = new Error(`File not found: ${normalizeInput(input) || "(empty)"}. Use a command name like: _raw music`);
    err.code = "ZK_RAW_NOT_FOUND";
    throw err;
  }
  const content = fs.readFileSync(hit.abs, "utf8");
  if (Buffer.byteLength(content, "utf8") > MAX_BYTES) {
    const err = new Error(`File is too large to share: ${hit.name}`);
    err.code = "ZK_RAW_TOO_LARGE";
    throw err;
  }
  if (looksLikeSecrets(content)) {
    const err = new Error(`Refused: ${hit.name} looks like it contains session data.`);
    err.code = "ZK_RAW_BLOCKED";
    throw err;
  }

  const hash = crypto.createHash("sha256").update(content).digest("hex");
  // v2.9.46: self-hosted link first — deterministic,
  // instant, no upload (every paste service failed
  // live from Singapore). The entry is still recorded
  // so _store lists it; the link itself never changes
  // for a given file path.
  const selfUrl = selfHostUrl(hit.relPath, deps);
  if (selfUrl) {
    const store = loadStore(deps);
    const cached = store.entries[hit.relPath];
    const already = Boolean(cached && cached.hash === hash && cached.url === selfUrl);
    if (!already) {
      const entry = {
        name: hit.name,
        relPath: hit.relPath,
        hash,
        url: selfUrl,
        service: "self",
        updatedAt: new Date().toISOString()
      };
      rememberEntry(deps, entry);
      store.entries[hit.relPath] = entry;
      saveStore(store, deps);
    }
    console.log(`[ZK Raw] self-hosted file=${hit.name} cached=${already}`);
    return { name: hit.name, relPath: hit.relPath, url: selfUrl, service: "self", cached: already };
  }
  // Memory layer first: same instance + unchanged file
  // must hit even if the file cache write was lost.
  const memoryHit = recallEntry(deps, hit.relPath, hash);
  if (memoryHit && memoryHit.url && !String(memoryHit.url).includes("dpaste.org")) {
    console.log(`[ZK Raw] cache hit file=${hit.name} layer=memory`);
    return { name: hit.name, relPath: hit.relPath, url: memoryHit.url, service: memoryHit.service || "", cached: true };
  }
  const store = loadStore(deps);
  const cached = store.entries[hit.relPath];
  // Cached dpaste.org links land on a bot-check page in
  // Messenger — never serve them again; re-upload instead.
  const cachedUsable = cached && cached.hash === hash && cached.url
    && !String(cached.url).includes("dpaste.org");
  if (cachedUsable) {
    rememberEntry(deps, cached);
    console.log(`[ZK Raw] cache hit file=${hit.name} layer=file`);
    return { name: hit.name, relPath: hit.relPath, url: cached.url, service: cached.service || "", cached: true };
  }
  const missReason = !cached ? "no-entry" : cached.hash !== hash ? "hash-mismatch" : !cached.url ? "no-url" : "dpaste-link";
  console.log(`[ZK Raw] cache miss file=${hit.name} reason=${missReason}`);

  const { url, service } = await uploadRaw(content, hit.name, deps);
  const entry = {
    name: hit.name,
    relPath: hit.relPath,
    hash,
    url,
    service,
    updatedAt: new Date().toISOString()
  };
  rememberEntry(deps, entry);
  store.entries[hit.relPath] = entry;
  const saved = saveStore(store, deps);
  console.log(`[ZK Raw] cache saved file=${hit.name} layer=${saved ? "file+memory" : "memory-only"}`);
  return { name: hit.name, relPath: hit.relPath, url, service, cached: false };
}

module.exports = {
  resolveFile,
  serveRawFile,
  selfHostBase,
  selfHostUrl,
  getRawLink,
  getContentRawLink,
  uploadRaw,
  listEntries,
  deleteEntry,
  loadStore,
  saveStore,
  isBlockedName,
  looksLikeSecrets,
  normalizeInput,
  SERVICES,
  CONTENT_SERVICES,
  _test: { extractUrl, checkCandidate, verifyRawUrl, vercelConfig, MAX_BYTES, MAX_CONTENT_BYTES, memoryCache, recallEntry }
};
