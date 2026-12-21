"use strict";

// v3.2.0 (ZK Zihad, 2026-12-21 22:22 +06): GoatStore
// should work like a public website — no "run" /
// hosting dependence, always available for any fork,
// forever ("ei gula all time boshor khula thakbe").
// Reads go static-first: index.json + files/<id>.js
// from the GitHub data repo (ventronai/
// zk-goatstore-data) via the raw CDN, which never
// sleeps. Raw failure (repo still private → 404)
// falls back to the API wake-wait path, then to the
// stale snapshot. Writes stay on the API.
//
// Run: node --test tests/zk-v320-goatstore-raw.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));

const RAW_BASE = "https://raw.githubusercontent.com/ventronai/zk-goatstore-data/main";
const API_BASE = "https://store.example";
const NOW = Date.UTC(2026, 11, 21, 16, 22, 0);

const GOOD_CODE = [
  "module.exports = {",
  "  config: { name: \"rawcmd\", version: \"1.0\", author: \"Raw Tester\", category: \"fun\", role: 0, countDown: 3, aliases: [\"rc\"], description: { en: \"raw test\" }, guide: { en: \"{pn}\" } },",
  "  onStart: async function () {}",
  "};"
].join("\n");

const BAD_CODE = GOOD_CODE.replace("onStart: async function () {}", "onStart: async function () { eval(\"1\"); }");

function rawIndex() {
  return {
    version: 1,
    nextId: 2000,
    entries: [
      { id: 1001, name: "rawcmd", kind: "command", framework: "goat", author: "Raw Tester", version: "1.0", category: "fun", desc: "raw test command", aliases: ["rc"], likes: 5, views: 50, installs: 2, uploadDate: new Date(NOW).toISOString(), featured: false, source: "upload" },
      { id: 1002, name: "musicpro", kind: "command", framework: "goat", author: "ZK Zihad", version: "2.0", category: "media", desc: "music player", aliases: [], likes: 9, views: 90, installs: 4, uploadDate: "2026-12-20T10:00:00.000Z", featured: true, source: "upload" },
      { id: 1003, name: "welcomer", kind: "event", framework: "goat", author: "Raw Tester", version: "1.1", category: "events", desc: "welcome event", aliases: [], likes: 1, views: 5, installs: 0, uploadDate: "2026-12-19T10:00:00.000Z", featured: false, source: "upload" }
    ]
  };
}

function fixture(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-v320-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { axios: "^1.0.0" } }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: [] }, null, 2));
  return {
    rootDir: root,
    indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    storeApiBase: API_BASE,
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    now: () => NOW,
    sleepImpl: async () => {},
    ...extra
  };
}

function jsonRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function textRes(text, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

// Raw CDN + API router. rawStatus/rawCode let a test
// flip the raw side (404 = data repo still private).
function router(calls, { rawStatus = 200, rawCode = GOOD_CODE, apiDown = false } = {}) {
  return async (url) => {
    const u = new URL(String(url));
    calls.push({ host: u.hostname, path: u.pathname });
    if (u.hostname === "raw.githubusercontent.com") {
      if (rawStatus !== 200) return jsonRes({ error: "not found" }, rawStatus);
      if (u.pathname.endsWith("/index.json")) return jsonRes(rawIndex());
      if (/\/files\/\d+\.js$/.test(u.pathname)) return textRes(rawCode);
      return jsonRes({ error: "not found" }, 404);
    }
    if (apiDown) return jsonRes({ error: "down" }, 500);
    if (u.pathname === "/miraistore/search" || u.pathname === "/miraistore/list") {
      return jsonRes({ commands: [{ id: 42, name: "apicmd", author: "API Tester", version: "1.0", category: "fun", description: "from api", aliases: [], framework: "goat", kind: "command" }], total: 4516 });
    }
    return jsonRes({ error: "not found" }, 404);
  };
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

function fakeCtx(overrides = {}) {
  const replies = [];
  const reactions = [];
  return {
    replies,
    reactions,
    args: [],
    role: 0,
    event: { threadID: "t1", senderID: "u1", body: "", messageID: "cmd1" },
    message: {
      reply: async (text) => { replies.push(String(text)); return { messageID: `m${replies.length}` }; },
      reaction: async (emoji) => { reactions.push(emoji); }
    },
    ...overrides
  };
}

test("v3.2.0: version pins + raw defaults", () => {
  assert.equal(require("../package.json").version, "3.2.3");
  assert.equal(goatCmd.config.version, "2.5");
  assert.equal(core.DEFAULT_STORE_RAW_BASE, RAW_BASE);
  assert.equal(core.storeRawBase({}), RAW_BASE, "zero-env fork gets static reads");
  assert.equal(core.rawFileUrl(1001, {}), `${RAW_BASE}/files/1001.js`);
  assert.equal(core.rawEnabled({ storeRawBase: "" }), false);
  assert.equal(core.rawEnabled({ raw: false }), false);
  assert.equal(core.storeReadsEnabled({ storeApiBase: "", storeRawBase: RAW_BASE }), true, "raw-only reads work with the API off");
});

test("raw catalog serves search/list/home client-side, source=raw logged", async () => {
  const deps = fixture();
  const calls = [];
  const { result: search, lines } = await captureLogs(() =>
    core.searchStore("music", { kind: "command" }, { ...deps, fetchImpl: router(calls) })
  );
  assert.equal(search.source, "raw");
  assert.equal(search.total, 1);
  assert.equal(search.results[0].name, "musicpro");
  assert.equal(search.results[0].url, `${RAW_BASE}/files/1002.js`);
  assert.ok(lines.some((l) => /\[ZK GoatStore\] source=raw total=3 ms=/.test(l)), "source=raw log line");
  assert.ok(calls.every((c) => c.host === "raw.githubusercontent.com"), "API never touched");
  assert.equal(calls.filter((c) => c.path.endsWith("/index.json")).length, 1, "index fetched once");

  const list = await core.listStore({ kind: "command", page: 1 }, { ...deps, fetchImpl: router(calls) });
  assert.equal(list.source, "raw");
  assert.equal(list.total, 2, "commands only");
  assert.equal(list.results[0].name, "rawcmd", "newest first (uploadDate desc)");

  const events = await core.listStore({ kind: "event", page: 1 }, { ...deps, fetchImpl: router(calls) });
  assert.equal(events.total, 1);
  assert.equal(events.results[0].name, "welcomer");

  const home = await core.homeCloudData({ ...deps, fetchImpl: router(calls) });
  assert.equal(home.online, true);
  assert.equal(home.total, 2, "home total = goat commands in raw catalog");
  assert.equal(home.source, "raw");
  assert.equal(calls.filter((c) => c.path.endsWith("/index.json")).length, 1, "TTL cache: index still fetched once");
});

test("raw search semantics: alias, author, numeric id, trending, today", async () => {
  const deps = fixture();
  const fetchImpl = router([]);
  const byAlias = await core.searchStore("rc", { alias: true, kind: "command" }, { ...deps, fetchImpl });
  assert.equal(byAlias.total, 1);
  assert.equal(byAlias.results[0].name, "rawcmd");

  const byAuthor = await core.searchStore("", { author: "ZK Zihad" }, { ...deps, fetchImpl });
  assert.equal(byAuthor.total, 1);
  assert.equal(byAuthor.results[0].name, "musicpro");

  const byId = await core.searchStore("1003", {}, { ...deps, fetchImpl });
  assert.equal(byId.total, 1);
  assert.equal(byId.results[0].name, "welcomer");

  const entry = await core.fetchCloudEntry("1002", { ...deps, fetchImpl });
  assert.equal(entry.name, "musicpro");

  const trending = await core.trendingCloud(2, { ...deps, fetchImpl });
  assert.deepEqual(trending.map((e) => e.name), ["musicpro", "rawcmd"], "likes+installs+views order");

  const today = await core.todayCloud({ ...deps, fetchImpl });
  assert.deepEqual(today.map((e) => e.name), ["rawcmd"], "uploaded today (fixture clock)");
});

test("raw 404 (repo private) falls back to the API, source=api logged", async () => {
  const deps = fixture();
  const calls = [];
  const { result, lines } = await captureLogs(() =>
    core.searchStore("api", { kind: "command" }, { ...deps, fetchImpl: router(calls, { rawStatus: 404 }) })
  );
  assert.equal(result.source, "cloud");
  assert.equal(result.total, 4516);
  assert.ok(lines.some((l) => /\[ZK GoatStore\] source=api reason=raw-failed/.test(l)), "fallback log line");
  assert.ok(calls.some((c) => c.path === "/miraistore/search"), "API served the read");
});

test("raw + API both down: stale snapshot catalog serves, source=stale", async () => {
  const deps = fixture();
  const okDeps = { ...deps, fetchImpl: router([]) };
  const fresh = await core.searchStore("music", { kind: "command" }, okDeps);
  assert.equal(fresh.source, "raw");

  // Snapshot on disk carries the raw catalog.
  await core.flushCatalogSnapshot();
  const snapshot = JSON.parse(fs.readFileSync(path.join(deps.rootDir, "database", "zk-goatstore-snapshot.json"), "utf8"));
  assert.equal(snapshot.entries["raw:catalog"].value.entries.length, 3);

  // Restart: new apiState, raw 404 + API 500, TTL forced
  // expired so a refresh is attempted and fails.
  const restartDeps = {
    ...deps,
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    fetchImpl: router([], { rawStatus: 404, apiDown: true }),
    rawCatalogTtlMs: -1,
    catalogTimeoutMs: 60,
    catalogWakeBudgetMs: 400
  };
  const { result, lines } = await captureLogs(() => core.searchStore("music", { kind: "command" }, restartDeps));
  assert.equal(result.source, "stale");
  assert.equal(result.total, 1);
  assert.equal(result.results[0].name, "musicpro");
  assert.ok(lines.some((l) => /\[ZK GoatStore\] source=stale total=3 ageMs=/.test(l)), "stale log line");
});

test("install fetches the raw file; safety scan still blocks bad code", async () => {
  const deps = fixture();
  const calls = [];
  const entry = await core.fetchCloudEntry("1001", { ...deps, fetchImpl: router(calls) });
  const done = await core.installEntry(entry, { ...deps, fetchImpl: router(calls) });
  assert.equal(done.name, "rawcmd");
  assert.ok(fs.existsSync(path.join(deps.cmdsDir, "rawcmd.js")), "file written");
  assert.ok(calls.some((c) => c.path === "/ventronai/zk-goatstore-data/main/files/1001.js"), "raw file URL fetched");
  const apiCalls = calls.filter((c) => c.host !== "raw.githubusercontent.com");
  assert.ok(
    apiCalls.every((c) => c.path === "/miraistore/install/1001"),
    "API only received the install report (a write); all reads were raw"
  );

  const deps2 = fixture();
  const badEntry = await core.fetchCloudEntry("1001", { ...deps2, fetchImpl: router([], { rawCode: BAD_CODE }) });
  await assert.rejects(
    core.installEntry(badEntry, { ...deps2, fetchImpl: router([], { rawCode: BAD_CODE }) }),
    (err) => err && err.code === "ZK_STORE_BLOCKED",
    "eval() in raw file blocked by the scan"
  );
  assert.equal(fs.existsSync(path.join(deps2.cmdsDir, "rawcmd.js")), false, "blocked file never written");
});

test("install by id with the API off: raw-only path works end to end", async () => {
  const deps = fixture({ storeApiBase: "", storeRawBase: RAW_BASE });
  const calls = [];
  const done = await core.installCloudId("1002", { ...deps, fetchImpl: router(calls) });
  assert.equal(done.name, "rawcmd", "config name from the raw file");
  assert.ok(calls.every((c) => c.host === "raw.githubusercontent.com"));
});

test("command: home + search render from raw with the API down", async () => {
  const deps = fixture();
  const downApi = { ...deps, fetchImpl: router([], { apiDown: true }) };
  const home = fakeCtx({ args: [] });
  await goatCmd._test.run(home, downApi);
  assert.equal(home.replies.length, 1);
  assert.match(home.replies[0], /Total commands: 2/);
  assert.deepEqual(home.reactions, ["⏳", "✅"]);

  const search = fakeCtx({ args: ["search", "music"] });
  await goatCmd._test.run(search, downApi);
  assert.equal(search.replies.length, 1);
  assert.match(search.replies[0], /musicpro/);
});

test("admin approval: pending items are never listed or installable via raw reads", async () => {
  const deps = fixture();
  const calls = [];
  // The public data repo also exposes pending.json +
  // pending/<id>.js — raw reads must never touch them.
  // Pending id 1500 ("pendcmd") exists only there.
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(String(url));
    calls.push({ host: u.hostname, path: u.pathname });
    if (u.hostname === "raw.githubusercontent.com") {
      if (u.pathname.endsWith("/index.json")) return jsonRes(rawIndex());
      if (u.pathname.endsWith("/pending.json")) {
        return jsonRes({ entries: [{ id: 1500, name: "pendcmd", kind: "command", framework: "goat", author: "Someone", version: "1.0", category: "fun" }] });
      }
      if (/\/files\/(1001|1002|1003)\.js$/.test(u.pathname)) return textRes(GOOD_CODE);
      if (/\/pending\/\d+\.js$/.test(u.pathname)) return textRes(GOOD_CODE);
      return jsonRes({ error: "not found" }, 404);
    }
    if (u.pathname === "/miraistore/search") return jsonRes({ commands: [], total: 0 });
    return jsonRes({ error: "not found" }, 404);
  };

  const search = await core.searchStore("pendcmd", { kind: "command" }, { ...deps, fetchImpl });
  assert.equal(search.total, 0, "pending item absent from raw search");
  const list = await core.listStore({ kind: "command", page: 1 }, { ...deps, fetchImpl });
  assert.ok(!list.results.some((e) => e.name === "pendcmd"), "pending item absent from raw list");
  assert.equal(await core.fetchCloudEntry("1500", { ...deps, fetchImpl }), null, "pending id resolves to nothing");
  await assert.rejects(
    core.installCloudId("1500", { ...deps, fetchImpl }),
    "pending id is not installable"
  );
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "pendcmd.js")), false);
  assert.ok(
    calls.every((c) => !c.path.includes("pending")),
    "raw reads never request pending.json or pending/ files"
  );
});

test("admin approval: approved item enters the raw catalog and becomes installable", async () => {
  const deps = fixture();
  let approved = false;
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === "raw.githubusercontent.com") {
      if (u.pathname.endsWith("/index.json")) {
        const body = rawIndex();
        if (approved) {
          body.entries.push({ id: 1500, name: "pendcmd", kind: "command", framework: "goat", author: "Someone", version: "1.0", category: "fun", desc: "approved now", aliases: [], likes: 0, views: 0, installs: 0, uploadDate: new Date(NOW).toISOString(), featured: false, source: "upload" });
        }
        return jsonRes(body);
      }
      if (/\/files\/\d+\.js$/.test(u.pathname)) return textRes(GOOD_CODE);
      return jsonRes({ error: "not found" }, 404);
    }
    return jsonRes({ error: "not found" }, 404);
  };

  const before = await core.searchStore("pendcmd", { kind: "command" }, { ...deps, fetchImpl });
  assert.equal(before.total, 0, "absent before approval");

  approved = true; // API approve wrote index.json + files/1500.js
  const after = await core.searchStore("pendcmd", { kind: "command" }, { ...deps, fetchImpl });
  assert.equal(after.source, "raw");
  assert.equal(after.total, 1, "search miss forced a refresh — approval visible at once");
  assert.equal(after.results[0].name, "pendcmd");

  const done = await core.installCloudId("1500", { ...deps, fetchImpl });
  assert.equal(done.name, "rawcmd", "installs from files/1500.js after approval (config name wins)");
});

test("admin approval: upload still lands in the API pending queue", async () => {
  const deps = fixture();
  fs.writeFileSync(path.join(deps.cmdsDir, "rawcmd.js"), GOOD_CODE);
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(String(url));
    calls.push({ host: u.hostname, path: u.pathname, method: opts.method || "GET" });
    if (u.pathname === "/miraistore/upload") return jsonRes({ pending: true });
    return jsonRes({ error: "not found" }, 404);
  };
  const done = await core.uploadCloudFile("rawcmd", { kind: "command" }, { ...deps, fetchImpl, senderID: "admin1" });
  assert.equal(done.pending, true, "upload waits for admin approval");
  assert.ok(calls.some((c) => c.path === "/miraistore/upload" && c.method === "POST"), "write went to the API, not raw");
  assert.ok(calls.every((c) => c.host !== "raw.githubusercontent.com"), "uploads never touch the raw catalog");
});

test("source pins: raw base, paths, fallback chain", () => {
  const coreSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"), "utf8");
  assert.match(coreSrc, /raw\.githubusercontent\.com\/ventronai\/zk-goatstore-data\/main/);
  assert.match(coreSrc, /\/index\.json/);
  assert.match(coreSrc, /\/files\/\$\{encodeURIComponent\(String\(id\)\)\}\.js/);
  assert.match(coreSrc, /source=raw total=/);
  assert.match(coreSrc, /source=api reason=raw-failed/);
  assert.match(coreSrc, /source=stale total=/);
  assert.match(coreSrc, /ZK_STORE_RAW_BASE/);
  const cmdSrc = fs.readFileSync(path.join(FORK, "scripts/cmds/goatstore.js"), "utf8");
  assert.match(cmdSrc, /storeReadsEnabled/);
  assert.match(cmdSrc, /static-first/);
});
