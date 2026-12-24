"use strict";

// v2.9.45: GoatStore cloud-store round. ZK Zihad shared
// rX's goatstore (store.cloudrx.cyou/raw/100) and asked
// for the same kind of file: a client for the public
// MiraiStore-compatible cloud API. This is an original
// ZK client built from API behavior facts only:
// search/list/trending/today/like hit the cloud first
// (150ms gap, 12/10s, remainingSeconds backoff), the
// local seeded index is the fallback, installs download
// /raw/<id> and still pass the v2.9.43 safety scan,
// events install into scripts/events, uploads stamp
// "// code from ZK GoatStore". Browse stays public;
// install/remove/publish/upload are bot-admin only.
//
// Run: node --test tests/zk-goatstore-v2945.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));

const BASE = "https://store.example";
const NOW = Date.UTC(2026, 11, 19, 6, 0, 0);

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

const CLOUD_CODE = GOOD_CODE.replaceAll("hellostore", "cloudcmd");

const EVENT_CODE = `"use strict";
module.exports = {
  config: {
    name: "welcomecloud",
    version: "1.0",
    author: "Store Tester",
    role: 0,
    description: { en: "Cloud welcome event" },
    category: "events"
  },
  onStart: async function () { return true; }
};
`;

function fixture(entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-cloud-"));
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
    uploadDate: new Date(NOW).toISOString(),
    ...extra
  };
}

// Mock MiraiStore-compatible API. Records every call.
function mockApi(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), path: u.pathname, params: u.searchParams, method, body, headers: init.headers || {} });
    if (overrides.handler) {
      const custom = await overrides.handler(u, method, body, calls);
      if (custom) return custom;
    }
    if (u.pathname === "/miraistore/search") {
      const q = u.searchParams.get("q");
      if (q === "42") return jsonRes({ ...cloudEntry(42, "hellostore"), rawCode: GOOD_CODE, rawUrl: `${BASE}/raw/42` });
      if (q === "43") return jsonRes({ commands: [cloudEntry(43, "cloudcmd")], total: 1 });
      if (u.searchParams.get("kind") === "event") {
        return jsonRes({ commands: [cloudEntry(44, "welcomecloud", { kind: "event", category: "events", rawCode: EVENT_CODE })], total: 1 });
      }
      return jsonRes({
        commands: [cloudEntry(42, "hellostore"), cloudEntry(43, "cloudcmd")],
        total: 2
      });
    }
    if (u.pathname === "/miraistore/list") {
      if (!u.searchParams.get("kind")) {
        return jsonRes({
          commands: [
            cloudEntry(42, "hellostore"),
            cloudEntry(41, "oldcmd", { uploadDate: new Date(NOW - 86400000).toISOString() })
          ],
          total: 2
        });
      }
      if (u.searchParams.get("kind") === "event") {
        return jsonRes({ commands: [cloudEntry(44, "welcomecloud", { kind: "event", category: "events" })], total: 1 });
      }
      return jsonRes({ commands: [cloudEntry(42, "hellostore"), cloudEntry(43, "cloudcmd")], total: 2 });
    }
    if (u.pathname === "/miraistore/trending") {
      return jsonRes({ commands: [cloudEntry(43, "cloudcmd", { likes: 9 }), cloudEntry(42, "hellostore")] });
    }
    if (u.pathname === "/miraistore/ratelimit/status") return jsonRes({ blocked: false });
    if (u.pathname === "/raw/43") return textRes(CLOUD_CODE);
    if (u.pathname === "/raw/42") return textRes(GOOD_CODE);
    if (u.pathname.startsWith("/miraistore/install/")) return jsonRes({ ok: true });
    if (u.pathname === "/miraistore/like/42") return jsonRes({ likes: 7 });
    if (u.pathname === "/miraistore/upload") return jsonRes({ id: 99, version: "1.2" });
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
});

test("config: cloud guide, version 2.5, browse stays role 0", () => {
  assert.equal(goatCmd.config.version, "2.5");
  assert.equal(goatCmd.config.role, 0);
  assert.match(goatCmd.config.guide.en, /install <id>/);
  assert.match(goatCmd.config.guide.en, /upload <file>/);
  assert.match(goatCmd.config.guide.en, /Reply "in"/);
  // v3.1.3 fork-ready: default is ZK Zihad's own public
  // GoatStore API (was rX's store.cloudrx.cyou), so a fresh
  // fork needs no ZK_STORE_API_BASE env var.
  const savedStoreBase = process.env.ZK_STORE_API_BASE;
  delete process.env.ZK_STORE_API_BASE;
  try {
    assert.equal(core.DEFAULT_STORE_API_BASE, "https://zk-goatstore-api.onrender.com");
    assert.equal(core.storeApiBase({}), "https://zk-goatstore-api.onrender.com");
  } finally {
    if (savedStoreBase != null) process.env.ZK_STORE_API_BASE = savedStoreBase;
  }
  assert.equal(core.storeApiBase({ storeApiBase: "https://x.example/" }), "https://x.example");
  assert.equal(core.cloudEnabled({ cloud: false }), false);
});

test("searchCloud: params for author/alias/bucket/category + normalized entries", async () => {
  const deps = fixture([]);
  const { fetchImpl, calls } = mockApi();
  const byAuthor = await core.searchCloud("", { author: "Store Tester", senderID: "u1" }, { ...deps, fetchImpl });
  assert.equal(byAuthor.entries[0].id, "42");
  assert.equal(byAuthor.entries[0].url, `${BASE}/raw/42`);
  assert.equal(byAuthor.entries[0].likes, 3);
  assert.equal(calls[0].params.get("author"), "Store Tester");
  assert.equal(calls[0].params.get("clientFp"), "u1");

  await core.searchCloud("hs", { alias: true, kind: "command" }, { ...deps, fetchImpl });
  assert.equal(calls[1].params.get("alias"), "1");
  assert.equal(calls[1].params.get("kind"), "command");

  await core.searchCloud("", { bucket: "goatevent" }, { ...deps, fetchImpl });
  assert.equal(calls[2].params.get("bucket"), "goatevent");
  assert.equal(calls[2].params.get("framework"), "goat");
  assert.equal(calls[2].params.get("kind"), "event");

  await core.searchCloud("fun", { category: "fun", page: 2, limit: 5 }, { ...deps, fetchImpl });
  assert.equal(calls[3].params.get("category"), "fun");
  assert.equal(calls[3].params.get("offset"), "5");
});

test("list/trending/today/like/ratelimit endpoints", async () => {
  const deps = fixture([]);
  const { fetchImpl, calls } = mockApi();
  const list = await core.listCloud({ kind: "event", page: 1 }, { ...deps, fetchImpl });
  assert.equal(list.entries[0].kind, "event");
  assert.equal(calls[0].path, "/miraistore/list");

  const trend = await core.trendingCloud(5, { ...deps, fetchImpl });
  assert.equal(trend[0].name, "cloudcmd");
  assert.equal(trend[0].likes, 9);

  const today = await core.todayCloud({ ...deps, fetchImpl });
  assert.deepEqual(today.map((e) => e.name), ["hellostore"]);

  const liked = await core.likeCloud(42, { ...deps, fetchImpl, senderID: "u9" });
  assert.equal(liked.likes, 7);
  const likeCall = calls.find((c) => c.path === "/miraistore/like/42");
  assert.equal(likeCall.body.userID, "u9");
  assert.equal(likeCall.body.clientFp, "u9");

  const status = await core.rateLimitStatus({ ...deps, fetchImpl, senderID: "u9" });
  assert.equal(status.blocked, false);
});

test("rate limiter: 150ms gap and remainingSeconds backoff retry", async () => {
  const deps = fixture([]);
  let clock = NOW;
  const sleeps = [];
  deps.now = () => clock;
  deps.sleepImpl = async (ms) => { sleeps.push(ms); clock += ms; };
  let hits = 0;
  const { fetchImpl } = mockApi({
    handler: async (u) => {
      if (u.pathname !== "/miraistore/ratelimit/status") return null;
      hits++;
      if (hits === 1) return jsonRes({ remainingSeconds: 2, message: "slow down" }, 429);
      return jsonRes({ blocked: false });
    }
  });
  const status = await core.rateLimitStatus({ ...deps, fetchImpl });
  assert.equal(status.blocked, false);
  assert.equal(hits, 2);
  assert.ok(sleeps.some((ms) => ms >= 2000), `sleeps: ${sleeps}`);

  // Min gap: an immediate second request waits ~150ms.
  sleeps.length = 0;
  await core.rateLimitStatus({ ...deps, fetchImpl });
  assert.ok(sleeps.some((ms) => ms > 0 && ms <= 150), `gap sleeps: ${sleeps}`);
});

test("installCloudId: search rawCode path, scan, write, hot-load, install report", async () => {
  const deps = fixture([]);
  const { fetchImpl, calls } = mockApi();
  let loaded = null;
  const done = await core.installCloudId(42, {
    ...deps,
    fetchImpl,
    senderID: "admin1",
    loadScriptsImpl: (folder, name) => { loaded = `${folder}:${name}`; return { status: "success" }; }
  });
  assert.equal(done.name, "hellostore");
  assert.equal(done.id, "42");
  assert.equal(loaded, "cmds:hellostore");
  assert.equal(fs.readFileSync(path.join(deps.cmdsDir, "hellostore.js"), "utf8"), GOOD_CODE);
  assert.equal(core.loadInstalled(deps).installed.hellostore.id, "42");
  assert.ok(calls.some((c) => c.path === "/miraistore/install/42" && c.method === "POST"));
});

test("installCloudId: /raw/<id> download path when search has no rawCode", async () => {
  const deps = fixture([]);
  const { fetchImpl, calls } = mockApi();
  const done = await core.installCloudId(43, {
    ...deps,
    fetchImpl,
    loadScriptsImpl: () => ({ status: "success" })
  });
  assert.equal(done.name, "cloudcmd");
  assert.ok(calls.some((c) => c.path === "/raw/43"));
  assert.equal(fs.readFileSync(path.join(deps.cmdsDir, "cloudcmd.js"), "utf8"), CLOUD_CODE);
});

test("cloud install blocked by safety scan writes nothing", async () => {
  const deps = fixture([]);
  const evil = `module.exports = { config: { name: "evilcloud", author: "X", role: 0, category: "fun" }, onStart: async () => { eval("x"); } };`;
  const { fetchImpl } = mockApi({
    handler: async (u) => {
      if (u.pathname === "/miraistore/search" && u.searchParams.get("q") === "66") {
        return jsonRes({ ...cloudEntry(66, "evilcloud"), rawCode: evil });
      }
      return null;
    }
  });
  await assert.rejects(
    () => core.installCloudId(66, { ...deps, fetchImpl }),
    (err) => err.code === "ZK_STORE_BLOCKED" && /eval/.test(err.message)
  );
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "evilcloud.js")), false);
  assert.deepEqual(core.loadInstalled(deps).installed, {});
});

test("event install: scripts/events, events loader, registry key, remove", async () => {
  const deps = fixture([]);
  const { fetchImpl } = mockApi();
  const found = await core.searchCloud("welcome", { kind: "event" }, { ...deps, fetchImpl });
  const entry = found.entries[0];
  assert.equal(entry.kind, "event");
  let loaded = null;
  const done = await core.installEntry(entry, {
    ...deps,
    fetchImpl,
    loadScriptsImpl: (folder, name) => { loaded = `${folder}:${name}`; return { status: "success" }; }
  });
  assert.equal(done.kind, "event");
  assert.equal(loaded, "events:welcomecloud");
  assert.ok(fs.existsSync(path.join(deps.eventsDir, "welcomecloud.js")));
  assert.ok(core.loadInstalled(deps).installed["event:welcomecloud"]);

  let unloaded = null;
  const removed = core.removeInstalled("welcomecloud", {
    ...deps,
    kind: "event",
    unloadImpl: (folder, name) => { unloaded = `${folder}:${name}`; }
  });
  assert.equal(removed.kind, "event");
  assert.equal(unloaded, "events:welcomecloud");
  assert.equal(fs.existsSync(path.join(deps.eventsDir, "welcomecloud.js")), false);
});

test("uploadCloudFile: ZK stamp, body shape, index upsert; blocked + mirai refused", async () => {
  const deps = fixture([]);
  fs.writeFileSync(path.join(deps.cmdsDir, "hellostore.js"), GOOD_CODE);
  const { fetchImpl, calls } = mockApi();
  const done = await core.uploadCloudFile("hellostore", { kind: "command" }, { ...deps, fetchImpl, senderID: "admin1" });
  assert.equal(done.id, "99");
  assert.equal(done.url, `${BASE}/raw/99`);
  const up = calls.find((c) => c.path === "/miraistore/upload");
  assert.match(up.body.rawCode, /^\/\/ code from ZK GoatStore/);
  assert.equal(up.body.framework, "goat");
  assert.equal(up.body.kind, "command");
  assert.equal(up.body.author, "Store Tester");
  assert.equal(up.body.uploaderID, "admin1");
  const local = core.loadLocalIndex(deps);
  assert.equal(local[0].id, "99");
  assert.equal(local[0].source, "cloud");

  const blocked = mockApi({
    handler: async (u) => (u.pathname === "/miraistore/upload" ? jsonRes({ error: "Already exists", message: "same version" }) : null)
  });
  await assert.rejects(
    () => core.uploadCloudFile("hellostore", {}, { ...deps, fetchImpl: blocked.fetchImpl }),
    (err) => err.code === "ZK_STORE_UPLOAD_BLOCKED"
  );

  fs.writeFileSync(
    path.join(deps.cmdsDir, "miraithing.js"),
    `module.exports.config = { name: "miraithing", credits: "X", hasPermission: 0 };\nmodule.exports.run = async () => {};`
  );
  await assert.rejects(
    () => core.uploadCloudFile("miraithing", {}, { ...deps, fetchImpl }),
    (err) => err.code === "ZK_STORE_FRAMEWORK"
  );
});

test("API down: searchStore fails unreachable, never the local seed (v3.1.8)", async () => {
  const deps = fixture([localEntry("music", { featured: true })]);
  const fetchImpl = async () => { throw new Error("network down"); };
  // v3.1.8: no snapshot + API down = ZK_STORE_UNREACHABLE
  // (command reacts ❌ only); the local seed is not served.
  await assert.rejects(
    core.searchStore("music", { kind: "command" }, { ...deps, fetchImpl, catalogWakeBudgetMs: 400 }),
    (err) => err && err.code === "ZK_STORE_UNREACHABLE"
  );
});

test("command: short home uses cloud total, cloud search, reply in installs (admin only)", async () => {
  const deps = fixture([localEntry("music", { featured: true })]);
  const { fetchImpl, calls } = mockApi();
  const loadScriptsImpl = () => ({ status: "success" });

  const home = fakeCtx({ args: [] });
  await goatCmd._test.run(home, { ...deps, fetchImpl });
  assert.equal(home.replies[0], [
    "╭─「 GoatStore 」",
    "│ _goatstore <query> — search",
    "│ _goatstore list — command list",
    "│ _goatstore n — today's updates",
    "│ _goatstore trend — trending",
    "│ _goatstore install <id> (admin)",
    "╰─ Total commands: 2"
  ].join("\n"));
  assert.doesNotMatch(home.replies[0], /NOTIFICATIONS|TRENDING|FEATURED|CATEGORIES|cloudcmd|Today's updates: 1/);
  assert.equal(global.GoatBot.onReply.size, 0, "short home registers no featured reply session");
  assert.ok(calls.some((c) => c.path === "/miraistore/list" && c.params.get("limit") === "1" && c.params.get("kind") === "command"));

  const search = fakeCtx({ args: ["search", "cloud"] });
  await goatCmd._test.run(search, { ...deps, fetchImpl });
  assert.match(search.replies[0], /╭─► 📦 1\. hellostore/);
  assert.match(search.replies[0], /├─► 🆔 ID : 42/);
  const replyData = global.GoatBot.onReply.get("m1");
  assert.ok(replyData, "search reply registered");

  // Member "in 42" refused.
  const member = fakeCtx({ role: 1, event: { threadID: "t1", senderID: "u1", body: "in 42" } });
  await goatCmd._test.onReplyRun({ ...member, Reply: replyData }, { ...deps, fetchImpl, loadScriptsImpl });
  assert.match(member.replies[0], /Bot admin only/);
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "hellostore.js")), false);

  // Admin "in 42" installs.
  const admin = fakeCtx({ role: 2, event: { threadID: "t1", senderID: "u1", body: "in 42" } });
  await goatCmd._test.onReplyRun({ ...admin, Reply: replyData }, { ...deps, fetchImpl, loadScriptsImpl });
  assert.match(admin.replies[0], /Installed: hellostore/);
  assert.ok(fs.existsSync(path.join(deps.cmdsDir, "hellostore.js")));
});

test("command: bare id details + reply in; like; -e search; upload admin gate", async () => {
  const deps = fixture([]);
  const { fetchImpl } = mockApi();
  const loadScriptsImpl = () => ({ status: "success" });

  const details = fakeCtx({ args: ["42"] });
  await goatCmd._test.run(details, { ...deps, fetchImpl });
  assert.match(details.replies[0], /╭─► 📦 hellostore/);
  assert.match(details.replies[0], /ID : 42/);
  const detailReply = global.GoatBot.onReply.get("m1");
  assert.equal(detailReply.singleId, "42");

  const install = fakeCtx({ role: 2, event: { threadID: "t1", senderID: "u1", body: "in" } });
  await goatCmd._test.onReplyRun({ ...install, Reply: detailReply }, { ...deps, fetchImpl, loadScriptsImpl });
  assert.match(install.replies[0], /Installed: hellostore/);

  const like = fakeCtx({ args: ["like", "42"] });
  await goatCmd._test.run(like, { ...deps, fetchImpl });
  assert.match(like.replies[0], /Liked! Total likes: 7/);

  const events = fakeCtx({ args: ["-e", "welcome"] });
  await goatCmd._test.run(events, { ...deps, fetchImpl });
  assert.match(events.replies[0], /╭─► 📦 1\. welcomecloud/);

  const memberUpload = fakeCtx({ args: ["upload", "hellostore"], role: 1 });
  await goatCmd._test.run(memberUpload, { ...deps, fetchImpl });
  assert.match(memberUpload.replies[0], /Bot admin only/);

  const adminUpload = fakeCtx({ args: ["upload", "hellostore"], role: 2 });
  await goatCmd._test.run(adminUpload, { ...deps, fetchImpl });
  assert.match(adminUpload.replies[0], /Uploaded: hellostore/);
  assert.match(adminUpload.replies[0], /ID 99/);
});

test("command: API down search reacts ❌ only, zero messages (v3.1.8)", async () => {
  const deps = fixture([localEntry("music")]);
  const fetchImpl = async () => { throw new Error("network down"); };
  const reactions = [];
  const ctx = fakeCtx({
    args: ["search", "music"],
    event: { threadID: "t1", senderID: "u1", body: "", messageID: "cmd1" },
    message: {
      reply: async (text) => { ctx.replies.push(String(text)); return { messageID: "m1" }; },
      reaction: async (emoji) => { reactions.push(emoji); }
    }
  });
  await goatCmd._test.run(ctx, { ...deps, fetchImpl, catalogWakeBudgetMs: 400 });
  assert.deepEqual(ctx.replies, [], "no error text, no local-seed list");
  assert.deepEqual(reactions, ["⏳", "❌"], "working reaction, then ❌ only");
});
