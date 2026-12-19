"use strict";

// v2.9.42: _raw / _store raw-link store (ZK Zihad asked
// for pastebin-raw style links: "ei rokom raw file banao
// Jate command a raw link ber Kore dey"). Files upload to
// a paste service (paste.rs → dpaste → ix.io → 0x0.st,
// ZK_PASTE_URL override first), links cache per content
// hash in database/zk-rawstore.json. Safety blocklist:
// account.txt, *.session.json, config.json, .env, tmp/,
// cookie-shaped content.
//
// Run: node --test tests/zk-rawstore-v2942.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkRawStore.js"));
const rawCmd = require(path.join(FORK, "scripts/cmds/raw.js"));
const storeCmd = require(path.join(FORK, "scripts/cmds/store.js"));

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-raw-"));
  fs.mkdirSync(path.join(root, "scripts/cmds/assets"), { recursive: true });
  fs.mkdirSync(path.join(root, "fb-chat-api/zk-fca"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/cmds/demo.js"), "// demo command\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(root, "scripts/cmds/assets/helper.js"), "// helper\n");
  fs.writeFileSync(path.join(root, "fb-chat-api/zk-fca/engine.js"), "// engine\n");
  fs.writeFileSync(path.join(root, "config.json"), "{\"adminBot\":[\"1\"]}");
  fs.writeFileSync(path.join(root, "account.txt"), "[]");
  return {
    rootDir: root,
    storePath: path.join(root, "database/zk-rawstore.json")
  };
}

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const route = routes[String(url)];
    if (!route) return { ok: false, status: 404, text: async () => "not found" };
    if (route.throw) throw new Error(route.throw);
    return { ok: route.ok !== false, status: route.status || 200, text: async () => route.body || "" };
  };
  return { fetchImpl, calls };
}

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (text) => { replies.push(String(text)); return { messageID: "m1" }; }
  };
}

test("resolveFile finds commands, assets and zk-fca files by name and path", () => {
  const fx = fixture();
  assert.equal(core.resolveFile("demo", fx).name, "demo.js");
  assert.equal(core.resolveFile("demo.js", fx).relPath, "scripts/cmds/demo.js");
  assert.equal(core.resolveFile("_demo", fx).name, "demo.js");
  assert.equal(core.resolveFile("helper", fx).relPath, "scripts/cmds/assets/helper.js");
  assert.equal(core.resolveFile("engine", fx).relPath, "fb-chat-api/zk-fca/engine.js");
  assert.equal(core.resolveFile("fb-chat-api/zk-fca/engine.js", fx).name, "engine.js");
  assert.equal(core.resolveFile("nope", fx), null);
  assert.equal(core.resolveFile("", fx), null);
});

test("resolveFile blocks secrets, traversal and tmp", () => {
  const fx = fixture();
  assert.equal(core.resolveFile("config.json", fx), null);
  assert.equal(core.resolveFile("account.txt", fx), null);
  assert.equal(core.resolveFile("../config.json", fx), null);
  assert.equal(core.resolveFile("scripts/cmds/../../config.json", fx), null);
  assert.equal(core.resolveFile("scripts/cmds/tmp/x.js", fx), null);
  assert.equal(core.resolveFile(".env", fx), null);
  assert.equal(core.isBlockedName("account.session.json"), true);
  assert.equal(core.isBlockedName("music.js"), false);
});

test("getRawLink uploads via paste.rs and caches by content hash", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({
    "https://paste.rs/": { body: "https://paste.rs/abc123\n" }
  });
  const deps = { ...fx, fetchImpl };
  const first = await core.getRawLink("demo", deps);
  assert.equal(first.url, "https://paste.rs/abc123");
  assert.equal(first.service, "paste.rs");
  assert.equal(first.cached, false);
  assert.equal(calls.length, 1);

  const second = await core.getRawLink("demo", deps);
  assert.equal(second.cached, true);
  assert.equal(second.url, "https://paste.rs/abc123");
  assert.equal(calls.length, 1, "cache hit must not re-upload");

  // Changed content → fresh upload.
  fs.writeFileSync(path.join(fx.rootDir, "scripts/cmds/demo.js"), "// demo v2\n");
  const third = await core.getRawLink("demo", deps);
  assert.equal(third.cached, false);
  assert.equal(calls.length, 2);
});

test("upload falls back paste.rs → dpaste and appends /raw", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({
    "https://paste.rs/": { ok: false, status: 500, body: "boom" },
    "https://dpaste.org/api/": { body: "https://dpaste.org/XyZ9\n" }
  });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.service, "dpaste.org");
  assert.equal(result.url, "https://dpaste.org/XyZ9/raw");
  assert.deepEqual(calls.map((c) => c.url), ["https://paste.rs/", "https://dpaste.org/api/"]);
});

test("upload falls through to ix.io and 0x0.st", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({
    "https://paste.rs/": { throw: "network down" },
    "https://dpaste.org/api/": { ok: false, status: 502, body: "" },
    "https://ix.io/": { ok: false, status: 500, body: "" },
    "https://0x0.st": { body: "https://0x0.st/AbC.txt\n" }
  });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.service, "0x0.st");
  assert.equal(result.url, "https://0x0.st/AbC.txt");
});

test("all services failing rejects with a clean error", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({});
  await assert.rejects(
    () => core.getRawLink("demo", { ...fx, fetchImpl }),
    /All paste services failed/
  );
});

test("ZK_PASTE_URL override is tried first", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({
    "https://paste.example/up": { body: "https://paste.example/raw/42" },
    "https://paste.rs/": { body: "https://paste.rs/should-not-win" }
  });
  process.env.ZK_PASTE_URL = "https://paste.example/up";
  try {
    const result = await core.getRawLink("demo", { ...fx, fetchImpl });
    assert.equal(result.service, "env");
    assert.equal(result.url, "https://paste.example/raw/42");
    assert.equal(calls[0].url, "https://paste.example/up");
  } finally {
    delete process.env.ZK_PASTE_URL;
  }
});

test("cookie-shaped content is refused before any upload", async () => {
  const fx = fixture();
  fs.writeFileSync(
    path.join(fx.rootDir, "scripts/cmds/evil.js"),
    JSON.stringify([{ key: "c_user", value: "100000000000000" }])
  );
  const { fetchImpl, calls } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/x" } });
  await assert.rejects(
    () => core.getRawLink("evil", { ...fx, fetchImpl }),
    (err) => err.code === "ZK_RAW_BLOCKED"
  );
  assert.equal(calls.length, 0);
});

test("_raw command: usage, success box, not-found box", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/demo1" } });
  const deps = { ...fx, fetchImpl };

  const m1 = fakeMessage();
  await rawCmd._test.run({ args: [], message: m1 }, deps);
  assert.match(m1.replies[0], /Usage:/);

  const m2 = fakeMessage();
  await rawCmd._test.run({ args: ["demo"], message: m2 }, deps);
  assert.match(m2.replies[0], /Raw Link/);
  assert.match(m2.replies[0], /File: demo\.js/);
  assert.match(m2.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m3 = fakeMessage();
  await rawCmd._test.run({ args: ["nope"], message: m3 }, deps);
  assert.match(m3.replies[0], /File not found/);
});

test("_store: list, get, admin-only delete", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/demo1" } });
  const deps = { ...fx, fetchImpl };

  const m0 = fakeMessage();
  await storeCmd._test.run({ args: [], message: m0, role: 0 }, deps);
  assert.match(m0.replies[0], /No raw links stored yet/);

  const m1 = fakeMessage();
  await storeCmd._test.run({ args: ["demo"], message: m1, role: 0 }, deps);
  assert.match(m1.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m2 = fakeMessage();
  await storeCmd._test.run({ args: [], message: m2, role: 0 }, deps);
  assert.match(m2.replies[0], /1\. demo\.js/);
  assert.match(m2.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m3 = fakeMessage();
  await storeCmd._test.run({ args: ["del", "demo"], message: m3, role: 0 }, deps);
  assert.match(m3.replies[0], /Admin only/);
  assert.equal(core.listEntries(deps).length, 1, "member delete must not remove");

  const m4 = fakeMessage();
  await storeCmd._test.run({ args: ["del", "demo"], message: m4, role: 1 }, deps);
  assert.match(m4.replies[0], /Deleted: demo\.js/);
  assert.equal(core.listEntries(deps).length, 0);
});

test("command configs: names, aliases, author, roles", () => {
  assert.equal(rawCmd.config.name, "raw");
  assert.equal(rawCmd.config.author, "ZK Zihad");
  assert.equal(rawCmd.config.role, 0);
  assert.equal(storeCmd.config.name, "store");
  assert.deepEqual(storeCmd.config.aliases, ["rawstore"]); // "goatstore" moved to goatstore.js (v2.9.43)
  assert.equal(storeCmd.config.author, "ZK Zihad");
  assert.equal(storeCmd.config.role, 0);
});
