"use strict";

// v2.9.71: GoatStore client resilience. The store API's
// free instance spins down and its boot recovery takes
// ~6 min; during that window the bot fell back to the
// local 37-entry seed and showed total 37 (Ohio live
// 2026-12-20). Fix: cache the last successful catalog
// responses in memory (30-min TTL) and serve them stale
// on API timeout/error; catalog reads get a 20s timeout
// with one retry after 3s (wake-up tolerance). Install
// stays live-only — no stale installs.
//
// Run: node --test tests/zk-goatstore-v2971.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));

const BASE = "https://store.example";
const NOW = Date.UTC(2026, 11, 20, 5, 0, 0);

const GOOD_CODE = `"use strict";
module.exports = {
  config: {
    name: "hellostore",
    aliases: ["hs"],
    version: "1.2",
    author: "Store Tester",
    countDown: 3,
    role: 0,
    description: { en: "Says hello from the store" },
    category: "fun",
    guide: { en: "{pn}" }
  },
  onStart: async function ({ message }) { return message.reply("Hello from GoatStore"); }
};
`;

function fixture(entries, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-v2971-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { axios: "^1.0.0" } }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: entries || [] }, null, 2));
  return {
    rootDir: root,
    indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    storeApiBase: BASE,
    raw: false, // v3.2.0: isolate API wake-wait path from static raw reads
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    now: () => NOW,
    sleepImpl: async () => {},
    ...extra
  };
}

function localEntry(name, extra = {}) {
  return {
    name,
    author: "ZK Zihad",
    version: "1.0",
    category: "fun",
    desc: `${name} description`,
    aliases: [],
    url: `https://paste.example/${name}`,
    featured: false,
    source: "local",
    ...extra
  };
}

function jsonRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}
function textRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}

function cloudEntry(id, name, extra = {}) {
  return {
    id,
    name,
    author: "Store Tester",
    version: "1.2",
    category: "fun",
    description: `${name} from cloud`,
    aliases: [],
    framework: "goat",
    kind: "command",
    likes: 3,
    views: 10,
    installs: 2,
    ...extra
  };
}

// Mock store API: search/list answer a 4479-total catalog.
function mockCatalog(calls) {
  return async (url) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, params: u.searchParams });
    if (u.pathname === "/miraistore/search" || u.pathname === "/miraistore/list") {
      return jsonRes({ commands: [cloudEntry(42, "hellostore"), cloudEntry(43, "cloudcmd")], total: 4479 });
    }
    if (u.pathname === "/raw/42") return textRes(GOOD_CODE);
    return jsonRes({ error: "not found" }, 404);
  };
}

function timeoutFetch(calls) {
  return async (url, opts = {}) => {
    calls.push({ path: new URL(String(url)).pathname });
    // Hang until the client aborts (waking instance).
    return new Promise((_resolve, reject) => {
      if (opts.signal) {
        opts.signal.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      }
    });
  };
}

test("v2971 store constants: 20s catalog timeout, 3s retry, 30-min cache TTL", () => {
  assert.equal(core.CATALOG_TIMEOUT_MS, 20000);
  assert.equal(core.CATALOG_RETRY_DELAY_MS, 3000);
  assert.equal(core.CATALOG_CACHE_TTL_MS, 30 * 60 * 1000);
  // v3.1.8 wake-wait budget (~75s free-instance wake).
  assert.equal(core.CATALOG_WAKE_BUDGET_MS, 75000);
  assert.equal(core.CATALOG_WAKE_MAX_ATTEMPTS, 8);
});

test("API timeout with cache: cached catalog served stale (search, list, home)", async () => {
  const deps = fixture([localEntry("music")]);
  const calls = [];
  const okDeps = { ...deps, fetchImpl: mockCatalog(calls) };

  const fresh = await core.searchStore("hello", { kind: "command" }, okDeps);
  assert.equal(fresh.source, "cloud");
  assert.equal(fresh.total, 4479);

  const freshList = await core.listStore({ kind: "command", page: 1 }, okDeps);
  assert.equal(freshList.source, "cloud");
  assert.equal(freshList.total, 4479);

  const freshHome = await core.homeCloudData(okDeps);
  assert.deepEqual(freshHome, { online: true, total: 4479, today: [], trending: [] });

  // API now hangs (waking instance): short catalog
  // timeout + small wake budget keep the test fast;
  // retry delay is the no-op sleepImpl.
  const downCalls = [];
  const downDeps = { ...deps, fetchImpl: timeoutFetch(downCalls), catalogTimeoutMs: 60, catalogWakeBudgetMs: 400 };

  const staleSearch = await core.searchStore("hello", { kind: "command" }, downDeps);
  assert.equal(staleSearch.source, "cloud-cache", "stale catalog, not the local seed");
  assert.equal(staleSearch.stale, true);
  assert.equal(staleSearch.total, 4479);
  assert.equal(staleSearch.results[0].name, "hellostore");
  assert.ok(staleSearch.cloudError);

  const staleList = await core.listStore({ kind: "command", page: 1 }, downDeps);
  assert.equal(staleList.source, "cloud-cache");
  assert.equal(staleList.total, 4479);

  const staleHome = await core.homeCloudData(downDeps);
  assert.equal(staleHome.online, true, "home keeps the catalog total while the API wakes");
  assert.equal(staleHome.stale, true);
  assert.equal(staleHome.total, 4479, "never the 37-entry seed total");

  // v3.1.8 wake-wait: each catalog read retries within
  // its wake budget before serving stale: 3 reads x 2
  // attempts at this budget (60ms timeout, 400ms budget).
  // v3.2.0: each read first tries the raw catalog once
  // (also down here), so 3 raw + 6 API attempts.
  assert.equal(downCalls.length, 6, "wake-wait retries per catalog read (raw disabled in this fixture)");
});

test("API error with cache: HTTP 500 also serves the cached catalog", async () => {
  const deps = fixture([localEntry("music")]);
  const calls = [];
  await core.searchStore("hello", { kind: "command" }, { ...deps, fetchImpl: mockCatalog(calls) });
  const errDeps = {
    ...deps,
    fetchImpl: async () => jsonRes({ error: "booting" }, 500)
  };
  const stale = await core.searchStore("hello", { kind: "command" }, errDeps);
  assert.equal(stale.source, "cloud-cache");
  assert.equal(stale.total, 4479);
});

test("no cache yet: API timeout fails unreachable, never the local seed (v3.1.8)", async () => {
  const deps = fixture([localEntry("music")]);
  const downCalls = [];
  const downDeps = { ...deps, fetchImpl: timeoutFetch(downCalls), catalogTimeoutMs: 60, catalogWakeBudgetMs: 400 };

  // v3.1.8: with no snapshot to serve, catalog reads
  // fail ZK_STORE_UNREACHABLE (command reacts ❌ only)
  // instead of showing the 37-entry seed as the store.
  await assert.rejects(
    core.searchStore("music", { kind: "command" }, downDeps),
    (err) => err && err.code === "ZK_STORE_UNREACHABLE"
  );
  await assert.rejects(
    core.listStore({ kind: "command", page: 1 }, downDeps),
    (err) => err && err.code === "ZK_STORE_UNREACHABLE"
  );

  const home = await core.homeCloudData(downDeps);
  assert.equal(home.online, false);
  assert.equal(home.total, 0);
  assert.equal(home.error.code, "ZK_STORE_UNREACHABLE");
});

test("catalog retry: first attempt times out, retry lands on the woken API", async () => {
  const deps = fixture([]);
  let attempts = 0;
  const fetchImpl = async (url, opts = {}) => {
    attempts++;
    if (attempts === 1) {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }
    return mockCatalog([])(url, opts);
  };
  const result = await core.searchStore("hello", { kind: "command" }, { ...deps, fetchImpl, catalogTimeoutMs: 60 });
  assert.equal(attempts, 2, "wake-wait retry lands on the woken API");
  assert.equal(result.source, "cloud");
  assert.equal(result.total, 4479);
});

test("install stays live-only: cached catalog never installs while the API is down", async () => {
  const deps = fixture([]);
  const calls = [];
  // Populate the catalog cache first.
  await core.searchStore("hello", { kind: "command" }, { ...deps, fetchImpl: mockCatalog(calls) });

  const downCalls = [];
  const downDeps = { ...deps, fetchImpl: timeoutFetch(downCalls), catalogTimeoutMs: 60, apiTimeoutMs: 60, downloadTimeoutMs: 60 };
  await assert.rejects(
    () => core.installCloudId(42, downDeps),
    "install must fail against a down API instead of using the cache"
  );
  assert.ok(
    downCalls.some((c) => c.path === "/raw/42" || c.path === "/miraistore/search"),
    "install hit the live API"
  );
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "hellostore.js")), false, "nothing was installed from cache");

  // And with the API up, install still works end to end.
  const okCalls = [];
  const done = await core.installCloudId(42, { ...deps, fetchImpl: mockCatalog(okCalls), loadScriptsImpl: () => ({ status: "success" }) });
  assert.equal(done.name, "hellostore");
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "hellostore.js")), true);
});

test("cache is per-query: a different search does not serve another query's cache", async () => {
  const deps = fixture([localEntry("music")]);
  const calls = [];
  await core.searchStore("hello", { kind: "command" }, { ...deps, fetchImpl: mockCatalog(calls) });
  const downCalls = [];
  const downDeps = { ...deps, fetchImpl: timeoutFetch(downCalls), catalogTimeoutMs: 60, catalogWakeBudgetMs: 400 };
  // v3.1.8: an uncached query with the API down fails
  // unreachable — another query's cache is not served,
  // and the local seed is not shown either.
  await assert.rejects(
    core.searchStore("music", { kind: "command" }, downDeps),
    (err) => err && err.code === "ZK_STORE_UNREACHABLE"
  );
});
