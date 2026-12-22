"use strict";

// v3.2.0 (ZK Zihad, 2026-12-21 22:15 +06): "_goatstore
// shows 37 commands" while the API healthz total was
// 4516. Root cause: the free API was asleep, the bot's
// catalog fetch timed out after one 3s retry, the
// in-memory catalog cache had died with the last bot
// restart, and the home screen fell back to the
// 37-entry local seed total. Fix: catalog reads
// wake-wait with backoff for up to ~75s (⏳ reaction
// meanwhile), the last-good catalog snapshot persists
// to disk (database/zk-goatstore-snapshot.json) so
// restarts serve the real total stale, and with no
// snapshot + API down the command reacts ❌ only —
// the local seed is never shown as the store total.
//
// Run: node --test tests/zk-v319-goatstore.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));

const BASE = "https://store.example";
const NOW = Date.UTC(2026, 11, 21, 16, 15, 0);
const TOTAL = 4516;

function fixture(entries, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-v319-"));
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

function mockCatalog(calls) {
  return async (url) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, params: u.searchParams });
    if (u.pathname === "/miraistore/search" || u.pathname === "/miraistore/list") {
      return jsonRes({ commands: [cloudEntry(42, "hellostore"), cloudEntry(43, "cloudcmd")], total: TOTAL });
    }
    return jsonRes({ error: "not found" }, 404);
  };
}

// Sleeping free instance: hangs until the client aborts.
function hangOnce(opts) {
  return new Promise((_resolve, reject) => {
    if (opts && opts.signal) {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        reject(err);
      });
    }
  });
}

function timeoutFetch(calls) {
  return async (url, opts = {}) => {
    calls.push({ path: new URL(String(url)).pathname });
    return hangOnce(opts);
  };
}

function fakeCtx(overrides = {}) {
  const replies = [];
  const reactions = [];
  const ctx = {
    replies,
    reactions,
    args: [],
    role: 0,
    event: { threadID: "t1", senderID: "u1", body: "", messageID: "cmd1" },
    message: {
      reply: async (text) => {
        replies.push(String(text));
        return { messageID: `m${replies.length}` };
      },
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    ...overrides
  };
  return ctx;
}

function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((result) => ({ result, lines }));
}

test("v3.2.0: version pins", () => {
  assert.equal(require("../package.json").version, "3.4.4");
  assert.equal(goatCmd.config.version, "2.5");
  assert.equal(core.CATALOG_WAKE_BUDGET_MS, 75000);
  assert.equal(core.CATALOG_WAKE_MAX_ATTEMPTS, 8);
});

test("sleeping API: wake-wait retries land on the woken API, real total shown", async () => {
  const deps = fixture([localEntry("music")]);
  let attempts = 0;
  const fetchImpl = async (url, opts = {}) => {
    // v3.2.0: raw catalog is tried first — 404 it (data
    // repo private) so this test exercises the API path.
    if (new URL(String(url)).hostname === "raw.githubusercontent.com") return jsonRes({ error: "not found" }, 404);
    attempts++;
    // First two attempts hang (instance waking), third lands.
    if (attempts <= 2) return hangOnce(opts);
    return mockCatalog([])(url, opts);
  };
  const { result, lines } = await captureLogs(() =>
    core.searchStore("hello", { kind: "command" }, { ...deps, fetchImpl, catalogTimeoutMs: 60 })
  );
  assert.equal(attempts, 3, "two wake retries then success");
  assert.equal(result.source, "cloud");
  assert.equal(result.total, TOTAL, "real catalog total, not 37");
  assert.ok(lines.some((l) => /\[ZK GoatStore\] fetch retry n=2/.test(l)), "retry log line");
  assert.ok(lines.some((l) => /\[ZK GoatStore\] fetch retry n=3/.test(l)), "second retry log line");
  assert.ok(lines.some((l) => new RegExp(`\\[ZK GoatStore\\] fetch ok total=${TOTAL} ms=`).test(l)), "fetch ok log line");
});

test("sleeping API: 503 while waking is retryable, not final", async () => {
  const deps = fixture([]);
  let attempts = 0;
  const fetchImpl = async (url, opts = {}) => {
    attempts++;
    if (attempts === 1) return jsonRes({ error: "waking" }, 503);
    return mockCatalog([])(url, opts);
  };
  const result = await core.listStore({ kind: "command", page: 1 }, { ...deps, fetchImpl, catalogTimeoutMs: 60 });
  assert.equal(attempts, 2);
  assert.equal(result.source, "cloud");
  assert.equal(result.total, TOTAL);
});

test("wake budget is bounded: always-down API stops retrying and fails unreachable", async () => {
  const deps = fixture([]);
  const calls = [];
  const downDeps = { ...deps, fetchImpl: timeoutFetch(calls), catalogTimeoutMs: 60, catalogWakeBudgetMs: 400 };
  await assert.rejects(
    core.searchStore("hello", { kind: "command" }, downDeps),
    (err) => err && err.code === "ZK_STORE_UNREACHABLE"
  );
  assert.ok(calls.length >= 2, "retried at least once");
  assert.ok(calls.length <= core.CATALOG_WAKE_MAX_ATTEMPTS, "attempts bounded");
});

test("snapshot persists across restart: fresh apiState serves the real total stale", async () => {
  const deps = fixture([localEntry("music")]);
  const calls = [];
  const okDeps = { ...deps, fetchImpl: mockCatalog(calls) };

  const home = await core.homeCloudData(okDeps);
  assert.equal(home.total, TOTAL);
  const search = await core.searchStore("hello", { kind: "command" }, okDeps);
  assert.equal(search.total, TOTAL);

  // Snapshot hit the disk under the fixture root.
  await core.flushCatalogSnapshot();
  const snapshotFile = path.join(deps.rootDir, "database", "zk-goatstore-snapshot.json");
  assert.ok(fs.existsSync(snapshotFile), "snapshot file written");
  const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
  assert.equal(snapshot.entries["home:command"].value.total, TOTAL);

  // Simulated restart: brand-new apiState (memory cache
  // empty), API down. The disk snapshot must serve.
  const downCalls = [];
  const restartDeps = {
    ...deps,
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    fetchImpl: timeoutFetch(downCalls),
    catalogTimeoutMs: 60,
    catalogWakeBudgetMs: 400
  };
  const { result: staleHome, lines } = await captureLogs(() => core.homeCloudData(restartDeps));
  assert.equal(staleHome.online, true);
  assert.equal(staleHome.stale, true);
  assert.equal(staleHome.total, TOTAL, "real total after restart, never 37");
  assert.ok(lines.some((l) => new RegExp(`\\[ZK GoatStore\\] stale total=${TOTAL} ageMs=`).test(l)), "stale log line");

  const staleSearch = await core.searchStore("hello", { kind: "command" }, restartDeps);
  assert.equal(staleSearch.source, "cloud-cache");
  assert.equal(staleSearch.total, TOTAL);
  assert.equal(staleSearch.results[0].name, "hellostore");
});

test("API down + no snapshot: command reacts ❌ only, zero messages, home never shows 37", async () => {
  const deps = fixture([localEntry("music")]);
  const downDeps = { ...deps, fetchImpl: timeoutFetch([]), catalogTimeoutMs: 60, catalogWakeBudgetMs: 400 };

  const home = fakeCtx({ args: [] });
  await goatCmd._test.run(home, downDeps);
  assert.deepEqual(home.replies, [], "no home card with the seed total");
  assert.deepEqual(home.reactions, ["⏳", "❌"]);

  const search = fakeCtx({ args: ["search", "music"] });
  await goatCmd._test.run(search, downDeps);
  assert.deepEqual(search.replies, [], "no error text, no local-seed list");
  assert.deepEqual(search.reactions, ["⏳", "❌"]);

  const list = fakeCtx({ args: ["list"] });
  await goatCmd._test.run(list, downDeps);
  assert.deepEqual(list.replies, []);
  assert.deepEqual(list.reactions, ["⏳", "❌"]);
});

test("command: sleeping API wakes during home fetch — ⏳ then real total card", async () => {
  const deps = fixture([localEntry("music")]);
  let attempts = 0;
  const fetchImpl = async (url, opts = {}) => {
    attempts++;
    if (attempts === 1) return hangOnce(opts);
    return mockCatalog([])(url, opts);
  };
  const ctx = fakeCtx({ args: [] });
  await goatCmd._test.run(ctx, { ...deps, fetchImpl, catalogTimeoutMs: 60 });
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0], new RegExp(`Total commands: ${TOTAL}`));
  assert.deepEqual(ctx.reactions, ["⏳", "✅"]);
});

test("shipped seed snapshot carries the real home total", () => {
  const seed = JSON.parse(fs.readFileSync(path.join(FORK, "database", "zk-goatstore-snapshot.json"), "utf8"));
  assert.equal(seed.entries["home:command"].value.total, TOTAL);
});

test("source pins: wake-wait, snapshot, ❌-only failure path", () => {
  const coreSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"), "utf8");
  assert.match(coreSrc, /CATALOG_WAKE_BUDGET_MS = 75000/);
  assert.match(coreSrc, /fetch retry n=/);
  assert.match(coreSrc, /fetch ok total=/);
  assert.match(coreSrc, /stale total=/);
  assert.match(coreSrc, /zk-goatstore-snapshot\.json/);
  assert.match(coreSrc, /ZK_STORE_UNREACHABLE/);
  const cmdSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/goatstore.js"), "utf8");
  assert.match(cmdSrc, /reactStore\(ctx, "⏳"\)/);
  assert.match(cmdSrc, /storeUnreachable/);
  assert.match(cmdSrc, /isStoreUnreachable/);
});

// ————————————————— v3.2.0 static raw layer —————————————————

function rawCatalogBody() {
  const entries = [cloudEntry(42, "hellostore")];
  for (let i = 1; i < TOTAL; i++) {
    entries.push({ id: 1000 + i, name: `cmd${i}`, author: "A", version: "1.0", category: "fun", framework: "goat", kind: "command" });
  }
  return { entries };
}

function rawDeps(deps, fetchImpl) {
  const copy = { ...deps, fetchImpl };
  delete copy.raw; // enable static reads
  return copy;
}

test("v3.2.0 raw: static catalog serves home + search with zero API calls", async () => {
  const deps = fixture([localEntry("music")]);
  const apiCalls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) return jsonRes(rawCatalogBody());
    apiCalls.push(u);
    return mockCatalog([])(url, opts);
  };
  const rDeps = rawDeps(deps, fetchImpl);

  const home = await core.homeCloudData(rDeps);
  assert.equal(home.online, true);
  assert.equal(home.total, TOTAL, "home total from the raw catalog");
  assert.equal(home.source, "raw");

  const search = await core.searchStore("hellostore", { kind: "command" }, rDeps);
  assert.equal(search.source, "raw");
  assert.equal(search.results[0].name, "hellostore");
  assert.equal(search.catalogTotal, TOTAL);
  assert.equal(apiCalls.length, 0, "API never touched while raw serves");
});

test("v3.2.0 raw: private data repo (404) falls back to the API wake-wait path", async () => {
  const deps = fixture([]);
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) return jsonRes({ error: "not found" }, 404);
    return mockCatalog([])(url, opts);
  };
  const { result, lines } = await captureLogs(() =>
    core.searchStore("hello", { kind: "command" }, rawDeps(deps, fetchImpl))
  );
  assert.equal(result.source, "cloud");
  assert.equal(result.total, TOTAL);
  assert.ok(lines.some((l) => /source=api reason=raw-failed/.test(l)), "fallback log line");
});

test("v3.2.0 raw: raw + API down after restart serves the snapshot catalog stale", async () => {
  const deps = fixture([]);
  const okFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) return jsonRes(rawCatalogBody());
    return mockCatalog([])(url, opts);
  };
  const first = await core.searchStore("hellostore", { kind: "command" }, rawDeps(deps, okFetch));
  assert.equal(first.source, "raw");
  // v3.2.2: snapshot persist is async/debounced — flush it
  // to disk before simulating the restart.
  await core.flushCatalogSnapshot();

  // Restart: fresh apiState; raw CDN down, API hanging.
  const downFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) throw new Error("network down");
    return hangOnce(opts);
  };
  const restartDeps = rawDeps(
    {
      ...deps,
      apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
      catalogTimeoutMs: 60,
      catalogWakeBudgetMs: 400,
      // 31 min later: snapshot catalog is past its TTL,
      // so the raw refresh is attempted and fails stale.
      now: () => NOW + 31 * 60 * 1000
    },
    downFetch
  );
  const stale = await core.searchStore("hellostore", { kind: "command" }, restartDeps);
  assert.equal(stale.stale, true, "snapshot catalog served stale");
  assert.equal(stale.results[0].name, "hellostore");
  assert.equal(stale.catalogTotal, TOTAL);
});
