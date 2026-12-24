"use strict";

// v2.9.50: GoatStore home simplification. ZK Zihad's
// screenshot showed the home reply was too long
// (categories + featured + usage); he marked only the
// usage block + total to keep. Bare _goatstore now
// sends just that short box. Every subcommand keeps
// working; the total is the cloud total when the
// cloud answers, else the local index count.
//
// Run: node --test tests/zk-goatstore-v2950.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));

const BASE = "https://store.example";
const NOW = Date.UTC(2026, 11, 19, 9, 27, 0);

function fixture(entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-home-"));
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
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    now: () => NOW,
    sleepImpl: async () => {}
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
    uploadDate: new Date(NOW).toISOString(),
    ...extra
  };
}

function mockApi() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, params: u.searchParams, method: init.method || "GET" });
    if (u.pathname === "/miraistore/list") {
      return jsonRes({ commands: [cloudEntry(42, "hellostore")], total: 123 });
    }
    if (u.pathname === "/miraistore/trending") {
      return jsonRes({ commands: [cloudEntry(43, "cloudcmd", { likes: 9 })], total: 1 });
    }
    if (u.pathname === "/miraistore/search") {
      return jsonRes({ commands: [cloudEntry(42, "hellostore")], total: 1 });
    }
    return jsonRes({ error: "not found" }, 404);
  };
  return { fetchImpl, calls };
}

function fakeCtx(overrides = {}) {
  const replies = [];
  return {
    replies,
    args: [],
    role: 0,
    event: { threadID: "t1", senderID: "u1", body: "" },
    message: {
      reply: async (text) => {
        replies.push(String(text));
        return { messageID: `m${replies.length}` };
      }
    },
    ...overrides
  };
}

test.beforeEach(() => {
  global.GoatBot = { onReply: new Map() };
  goatCmd._test.sessions.clear();
});

test("formatHome: exact short box; cloud total wins, local count is fallback", () => {
  const entries = [localEntry("music"), localEntry("sing")];
  const expected = (total) => [
    "╭─「 GoatStore 」",
    "│ _goatstore <query> — search",
    "│ _goatstore list — command list",
    "│ _goatstore n — today's updates",
    "│ _goatstore trend — trending",
    "│ _goatstore install <id> (admin)",
    `╰─ Total commands: ${total}`
  ].join("\n");

  assert.equal(goatCmd._test.formatHome(entries, { online: true, total: 123 }), expected(123));
  assert.equal(goatCmd._test.formatHome(entries, { online: false, total: 123 }), expected(2));
  assert.equal(goatCmd._test.formatHome(entries, { online: true, total: 0 }), expected(2));
  assert.equal(goatCmd._test.formatHome(entries), expected(2));
  assert.doesNotMatch(
    goatCmd._test.formatHome(entries, { online: true, total: 123, today: [cloudEntry(1, "x")], trending: [cloudEntry(2, "y")] }),
    /CATEGORIES|FEATURED|NOTIFICATIONS|TRENDING|music \(fun\)/
  );
});

test("homeCloudData: one light list call supplies total; failure stays offline", async () => {
  const deps = fixture([]);
  const { fetchImpl, calls } = mockApi();
  const online = await core.homeCloudData({ ...deps, fetchImpl });
  assert.deepEqual(online, { online: true, total: 123, today: [], trending: [] });
  // v3.2.0: the raw catalog is tried first (mock 404s
  // it), then exactly one light API list call.
  const apiCalls = calls.filter((c) => c.path.startsWith("/miraistore/"));
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].path, "/miraistore/list");
  assert.equal(apiCalls[0].params.get("limit"), "1");
  assert.equal(apiCalls[0].params.get("kind"), "command");

  // v2.9.71 spec change: the successful call above
  // cached the catalog total, so a failing API now
  // serves the stale cached total instead of dropping
  // to the local seed (Ohio live: home showed 37 while
  // the API woke). No-cache offline behavior is covered
  // in zk-goatstore-v2971.test.js.
  const offline = await core.homeCloudData({ ...deps, fetchImpl: async () => { throw new Error("down"); } });
  assert.equal(offline.online, true);
  assert.equal(offline.stale, true);
  assert.equal(offline.total, 123);
});

test("command: bare home is short; n/trend/list/search subcommands still work", async () => {
  const deps = fixture([localEntry("music", { featured: true })]);
  const { fetchImpl } = mockApi();

  const home = fakeCtx({ args: [] });
  await goatCmd._test.run(home, { ...deps, fetchImpl });
  assert.match(home.replies[0], /╰─ Total commands: 123/);
  assert.equal(home.replies[0].split("\n").length, 7);
  assert.equal(global.GoatBot.onReply.size, 0);
  assert.equal(goatCmd._test.sessions.size, 0);

  const today = fakeCtx({ args: ["n"] });
  await goatCmd._test.run(today, { ...deps, fetchImpl });
  assert.match(today.replies[0], /Today's updates/);
  assert.match(today.replies[0], /hellostore \[ID 42\]/);

  const trend = fakeCtx({ args: ["trend"] });
  await goatCmd._test.run(trend, { ...deps, fetchImpl });
  assert.match(trend.replies[0], /cloudcmd \[ID 43\]/);
  assert.match(trend.replies[0], /Likes: 9/);

  const list = fakeCtx({ args: ["list"] });
  await goatCmd._test.run(list, { ...deps, fetchImpl });
  assert.match(list.replies[0], /├─► 🆔 ID : 42/);
  assert.match(list.replies[0], /├─► Page 1\/13 • react or reply next for more/);

  const search = fakeCtx({ args: ["search", "hello"] });
  await goatCmd._test.run(search, { ...deps, fetchImpl });
  assert.match(search.replies[0], /Search : hello/);
  assert.match(search.replies[0], /├─► 🆔 ID : 42/);
});
