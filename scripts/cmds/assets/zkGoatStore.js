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
 *   1. database/zk-goatstore-index.json (local, seeded
 *      with ZK Bot's own original commands)
 *   2. ZK_GOATSTORE_INDEX_URL env (optional remote JSON
 *      index, merged + cached 1h) — lets the public
 *      store grow without code changes.
 * Raw URLs resolve from the entry itself, else from the
 * _raw store (database/zk-rawstore.json).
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
 *   - no npm packages outside the bot's own dependencies
 *     (the loader auto-installs missing packages, so an
 *     unknown package is refused before it can run)
 *   - no long obfuscated hex-escape runs
 *
 * Installed commands are tracked in
 * database/zk-goatstore-installed.json. Hot-load uses
 * the framework loader (global.utils.loadScripts, the
 * same one _cmd load uses); when it is unavailable the
 * file is kept and a restart is reported instead.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { builtinModules } = require("node:module");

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
  return deps.indexPath || process.env.ZK_GOATSTORE_INDEX_PATH || DEFAULT_INDEX_PATH;
}
function installedPath(deps = {}) {
  return deps.installedPath || process.env.ZK_GOATSTORE_INSTALLED_PATH || DEFAULT_INSTALLED_PATH;
}
function cmdsDir(deps = {}) {
  return deps.cmdsDir || path.join(deps.rootDir || ROOT, "scripts", "cmds");
}
function nowMs(deps = {}) {
  return typeof deps.now === "function" ? deps.now() : Date.now();
}

// ————————————————— index —————————————————

function normalizeEntry(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "").trim().toLowerCase();
  if (!name || !NAME_RE.test(name)) return null;
  const aliases = Array.isArray(raw.aliases)
    ? raw.aliases.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
    : raw.aliases
      ? [String(raw.aliases).trim().toLowerCase()]
      : [];
  return {
    name,
    author: String(raw.author || "Unknown"),
    version: String(raw.version || "1.0"),
    category: String(raw.category || "utility").toLowerCase(),
    desc: String(raw.desc || raw.description || "").slice(0, 200),
    aliases,
    url: String(raw.url || raw.rawUrl || ""),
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

function extractConfig(code) {
  // Run only the module top level inside a locked-down vm
  // sandbox (no real require/process/fs) to read config.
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
  try {
    vm.runInNewContext(String(code), sandbox, { timeout: 250, filename: "command.js" });
    const config = sandbox.module.exports && sandbox.module.exports.config;
    if (config && typeof config === "object") return config;
  } catch {
    // fall through to regex extraction
  }
  const text = String(code);
  const pick = (re) => {
    const m = text.match(re);
    return m ? m[1] : "";
  };
  const name = pick(/config\s*:\s*\{[^}]*?name\s*:\s*["']([^"']+)["']/s) || pick(/\bname\s*:\s*["']([a-zA-Z0-9_-]+)["']/);
  if (!name) return null;
  return {
    name,
    author: pick(/\bauthor\s*:\s*["']([^"']+)["']/),
    version: pick(/\bversion\s*:\s*["']([^"']+)["']/),
    category: pick(/\bcategory\s*:\s*["']([^"']+)["']/),
    aliases: []
  };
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
  const found = new Set();
  const re = /require\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const id = m[1];
    if (id.startsWith(".") || id.startsWith("/") || id.startsWith("node:")) continue;
    const root = id.startsWith("@") ? id.split("/").slice(0, 2).join("/") : id.split("/")[0];
    if (builtinModules.includes(root)) continue;
    found.add(root);
  }
  return [...found];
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
    return { ok: false, reasons, config: null };
  }
  try {
    new vm.Script(text, { filename: "command.js" });
  } catch (err) {
    reasons.push(`not valid JavaScript (${String(err.message || err).slice(0, 80)})`);
    return { ok: false, reasons, config: null };
  }

  for (const rule of BLOCK_RULES) {
    if (rule.re.test(text)) reasons.push(rule.reason);
  }

  const hasEnv = /process\.env/.test(text);
  const hasPost = /\.post\s*\(|method\s*:\s*["'`](POST|PUT|PATCH)["'`]/i.test(text);
  if (hasEnv && hasPost) reasons.push("reads process.env and sends POST data (possible secret exfiltration)");

  const allowed = allowedPackages(deps);
  for (const pkg of requiredPackages(text)) {
    if (!allowed.has(pkg)) reasons.push(`requires unknown package "${pkg}" (not in bot dependencies)`);
  }

  const rawConfig = extractConfig(text);
  let config = null;
  if (!rawConfig || !rawConfig.name) {
    reasons.push("missing module.exports.config.name");
  } else {
    const name = String(rawConfig.name).trim().toLowerCase();
    if (!NAME_RE.test(name)) {
      reasons.push(`invalid command name "${rawConfig.name}"`);
    } else {
      const desc =
        (rawConfig.description && (rawConfig.description.en || rawConfig.description)) ||
        rawConfig.shortDescription ||
        "";
      config = {
        name,
        author: String(rawConfig.author || "Unknown"),
        version: String(rawConfig.version || "1.0"),
        category: String(rawConfig.category || "utility").toLowerCase(),
        desc: String(desc).slice(0, 200),
        // Array.from: config may come from the vm realm;
        // copy into a host-realm array.
        aliases: Array.from(
          Array.isArray(rawConfig.aliases)
            ? rawConfig.aliases
            : rawConfig.aliases
              ? [rawConfig.aliases]
              : [],
          (a) => String(a).toLowerCase()
        ),
        role: Number(rawConfig.role) || 0
      };
      if (config.role < 0 || config.role > 2) reasons.push("config.role must be 0, 1 or 2");
    }
  }

  return { ok: reasons.length === 0, reasons, config };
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

function defaultHotLoad(name, deps = {}) {
  const ctx = deps.loadCtx || {};
  const loadScripts = deps.loadScriptsImpl || (global.utils && global.utils.loadScripts);
  if (typeof loadScripts !== "function") return { hotLoaded: false, restartNeeded: true };
  const result = loadScripts(
    "cmds",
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
    ctx.getLang
  );
  if (result && result.status === "success") return { hotLoaded: true, restartNeeded: false };
  const message =
    result && result.error
      ? `${result.error.name || "Error"}: ${result.error.message || result.error}`
      : "loader returned no result";
  return { hotLoaded: false, restartNeeded: false, loadError: message };
}

async function installEntry(entry, deps = {}) {
  const url = resolveRawUrl(entry, deps);
  if (!url) {
    const err = new Error(`No raw link yet for "${entry.name}". An admin can publish it first: _goatstore publish ${entry.name}`);
    err.code = "ZK_STORE_NO_URL";
    throw err;
  }

  const dir = cmdsDir(deps);
  const registry = loadInstalled(deps);
  const targetGuess = path.join(dir, `${entry.name}.js`);
  if (fs.existsSync(targetGuess) && !registry.installed[entry.name]) {
    const err = new Error(`"${entry.name}" is already built into ZK Bot.`);
    err.code = "ZK_STORE_EXISTS";
    throw err;
  }

  const code = await downloadCode(url, deps);
  const scan = scanCode(code, deps);
  if (!scan.ok) {
    const err = new Error(`Safety scan blocked "${entry.name}": ${scan.reasons.join("; ")}`);
    err.code = "ZK_STORE_BLOCKED";
    err.reasons = scan.reasons;
    throw err;
  }

  const name = scan.config.name;
  const target = path.join(dir, `${name}.js`);
  if (fs.existsSync(target) && !registry.installed[name]) {
    const err = new Error(`"${name}" already exists in the bot and is not store-installed.`);
    err.code = "ZK_STORE_EXISTS";
    throw err;
  }

  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, code, "utf8");
  fs.renameSync(tmp, target);

  const load = defaultHotLoad(name, deps);
  if (load.loadError) {
    try { fs.unlinkSync(target); } catch { /* already gone */ }
    const err = new Error(`"${name}" passed the scan but failed to load: ${load.loadError}`);
    err.code = "ZK_STORE_LOAD_FAILED";
    throw err;
  }

  registry.installed[name] = {
    name,
    author: scan.config.author,
    version: scan.config.version,
    url,
    installedAt: new Date(nowMs(deps)).toISOString(),
    hotLoaded: load.hotLoaded
  };
  saveInstalled(registry, deps);
  console.log(`[ZK GoatStore] installed name=${name} hotLoaded=${load.hotLoaded}`);
  return { name, config: scan.config, hotLoaded: load.hotLoaded, restartNeeded: load.restartNeeded };
}

function removeInstalled(name, deps = {}) {
  const key = String(name || "").trim().toLowerCase().replace(/^_/, "");
  const registry = loadInstalled(deps);
  if (!registry.installed[key]) {
    const err = new Error(`"${key}" is not store-installed.`);
    err.code = "ZK_STORE_NOT_INSTALLED";
    throw err;
  }
  let unloaded = false;
  try {
    const ctx = deps.loadCtx || {};
    const unload = deps.unloadImpl || (global.utils && global.utils.unloadScripts);
    if (typeof unload === "function") {
      unload(
        "cmds",
        key,
        ctx.configCommands || (global.GoatBot && global.GoatBot.configCommands),
        ctx.getLang || ((k) => k)
      );
      unloaded = true;
    }
  } catch {
    unloaded = false;
  }
  const target = path.join(cmdsDir(deps), `${key}.js`);
  try { fs.unlinkSync(target); } catch { /* file already gone */ }
  delete registry.installed[key];
  saveInstalled(registry, deps);
  console.log(`[ZK GoatStore] removed name=${key} unloaded=${unloaded}`);
  return { name: key, unloaded };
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
  const rawStore = deps.rawStoreImpl || require("./zkRawStore.js");
  const raw = await rawStore.getRawLink(key, deps.rawDeps || deps);
  const entry = {
    name: scan.config.name,
    author: scan.config.author,
    version: scan.config.version,
    category: scan.config.category,
    desc: scan.config.desc,
    aliases: scan.config.aliases,
    url: raw.url,
    featured: false,
    source: "published"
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
  removeInstalled,
  loadInstalled,
  publishCommand,
  _test: { scoreEntry, requiredPackages, BLOCK_RULES, resetRemoteCache: () => { remoteCache = { at: 0, url: "", entries: [] }; } }
};
