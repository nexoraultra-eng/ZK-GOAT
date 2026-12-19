"use strict";

// v2.9.42: _raw / _store raw-link store (ZK Zihad asked
// for pastebin-raw style links: "ei rokom raw file banao
// Jate command a raw link ber Kore dey"). Files upload to
// a paste service (paste.rs → ix.io → 0x0.st,
// ZK_PASTE_URL override first; dpaste.org removed in
// v2.9.44 — its links hit a bot-check page in Messenger),
// every returned URL is fetched back and must answer 200
// with the file's own plain text before it is cached.
// Links cache per content hash in database/zk-rawstore.json.
// Safety blocklist: account.txt, *.session.json,
// config.json, .env, tmp/, cookie-shaped content.
// v2.9.44: _raw/_store are bot admin only (role 2).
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

// Mock fetch: POST routes answer like the paste services;
// a POST whose body yields a URL registers that URL so the
// core's verify GET serves the uploaded text back (exact
// content, text/plain) — unless a test pins an explicit
// route for that URL (e.g. an HTML interstitial).
function mockFetch(routes) {
  const calls = [];
  const served = new Map();
  const respond = (route) => ({
    ok: route.ok !== false,
    status: route.status || 200,
    headers: { get: (name) => (route.headers || {})[String(name).toLowerCase()] || null },
    text: async () => route.body || ""
  });
  const fetchImpl = async (url, options = {}) => {
    const key = String(url);
    calls.push({ url: key, options });
    const method = String(options.method || "GET").toUpperCase();
    if (method === "GET" && !routes[key] && served.has(key)) {
      return respond({ body: served.get(key), headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    const route = routes[key];
    if (!route) return respond({ ok: false, status: 404, body: "not found" });
    if (route.throw) throw new Error(route.throw);
    if (method === "POST") {
      const first = String(route.body || "").trim().split(/\s+/)[0];
      if (/^https?:\/\//.test(first)) {
        let uploaded = "";
        if (typeof options.body === "string") uploaded = options.body;
        else if (options.body && typeof options.body.get === "function") {
          const part = options.body.get("f:1") || options.body.get("file") || options.body.get("sprunge");
          uploaded = typeof part === "string" ? part : part && typeof part.text === "function" ? await part.text() : "";
        }
        served.set(first, uploaded);
      }
    }
    return respond(route);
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
  assert.equal(calls.length, 2, "upload POST + verify GET");

  const second = await core.getRawLink("demo", deps);
  assert.equal(second.cached, true);
  assert.equal(second.url, "https://paste.rs/abc123");
  assert.equal(calls.length, 2, "cache hit must not re-upload");

  // Changed content → fresh upload.
  fs.writeFileSync(path.join(fx.rootDir, "scripts/cmds/demo.js"), "// demo v2\n");
  const third = await core.getRawLink("demo", deps);
  assert.equal(third.cached, false);
  assert.equal(calls.length, 4, "re-upload POST + verify GET");
});

test("HTML interstitial on verify falls through to the next service (v2.9.44)", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({
    "https://paste.rs/": { body: "https://paste.rs/blocked1\n" },
    // The returned link lands on a bot-check page (dpaste-style).
    "https://paste.rs/blocked1": {
      body: "<!DOCTYPE html><html><title>Security check</title>Please verify you are human</html>",
      headers: { "content-type": "text/html; charset=utf-8" }
    },
    "https://ix.io/": { body: "https://ix.io/good42\n" }
  });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.service, "ix.io", "HTML verify must reject paste.rs and fall through");
  assert.equal(result.url, "https://ix.io/good42");
  assert.deepEqual(calls.map((c) => c.url), [
    "https://paste.rs/",
    "https://paste.rs/blocked1",
    "https://ix.io/",
    "https://ix.io/good42"
  ]);
  // Only the verified link is cached.
  const entries = core.listEntries({ ...fx, fetchImpl });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, "https://ix.io/good42");
});

test("verify rejects non-200 and content mismatch; dpaste is gone (v2.9.44)", async () => {
  assert.ok(!core.SERVICES.some((s) => s.id === "dpaste.org"), "dpaste.org must not be in the chain");
  assert.deepEqual(core.SERVICES.map((s) => s.id), ["env", "paste.rs", "ix.io", "sprunge.us", "hastebin", "0x0.st"]);

  const fx = fixture();
  const { fetchImpl } = mockFetch({
    "https://paste.rs/": { body: "https://paste.rs/gone404\n" },
    "https://paste.rs/gone404": { ok: false, status: 404, body: "not found" },
    "https://ix.io/": { body: "https://ix.io/wrong7\n" },
    "https://ix.io/wrong7": { body: "totally different text", headers: { "content-type": "text/plain" } },
    "https://0x0.st": { body: "https://0x0.st/ok9.txt\n" }
  });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.service, "0x0.st");
  assert.equal(result.url, "https://0x0.st/ok9.txt");
});

test("cached dpaste.org links are re-uploaded, never served (v2.9.44)", async () => {
  const fx = fixture();
  const crypto = require("node:crypto");
  const content = fs.readFileSync(path.join(fx.rootDir, "scripts/cmds/demo.js"), "utf8");
  const hash = crypto.createHash("sha256").update(content).digest("hex");
  fs.writeFileSync(fx.storePath, JSON.stringify({
    version: 1,
    entries: {
      "scripts/cmds/demo.js": {
        name: "demo.js", relPath: "scripts/cmds/demo.js", hash,
        url: "https://dpaste.org/OldLink/raw", service: "dpaste.org"
      }
    }
  }));
  const { fetchImpl } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/fresh1\n" } });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.cached, false);
  assert.equal(result.url, "https://paste.rs/fresh1");
});

test("upload falls through to ix.io and 0x0.st", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({
    "https://paste.rs/": { throw: "network down" },
    "https://ix.io/": { ok: false, status: 500, body: "" },
    "https://0x0.st": { body: "https://0x0.st/AbC.txt\n" }
  });
  const result = await core.getRawLink("demo", { ...fx, fetchImpl });
  assert.equal(result.service, "0x0.st");
  assert.equal(result.url, "https://0x0.st/AbC.txt");
});

test("memory cache: second call hits with zero uploads even if the store file is lost (v2.9.45)", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({
    "https://paste.rs/": { body: "https://paste.rs/mem1\n" }
  });
  const deps = { ...fx, fetchImpl };
  const first = await core.getRawLink("demo", deps);
  assert.equal(first.cached, false);
  assert.equal(calls.length, 2);

  // Simulate the live cache-miss: the file cache vanishes
  // (ephemeral disk / lost write) between calls.
  fs.rmSync(fx.storePath, { force: true });
  const second = await core.getRawLink("demo", deps);
  assert.equal(second.cached, true, "memory layer must hit for an unchanged file");
  assert.equal(second.url, "https://paste.rs/mem1");
  assert.equal(calls.length, 2, "second call must not upload again");
  // List still shows it from the memory layer.
  assert.equal(core.listEntries(deps).length, 1);
});

test("paste.rs HTTP 400 retries once after a pause (v2.9.45)", async () => {
  const fx = fixture();
  const content = fs.readFileSync(path.join(fx.rootDir, "scripts/cmds/demo.js"), "utf8");
  let posts = 0;
  const sleeps = [];
  const fetchImpl = async (url, options = {}) => {
    const method = String(options.method || "GET").toUpperCase();
    if (String(url) === "https://paste.rs/" && method === "POST") {
      posts++;
      if (posts === 1) return { ok: false, status: 400, headers: { get: () => null }, text: async () => "bad request" };
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => "https://paste.rs/retry1\n" };
    }
    if (String(url) === "https://paste.rs/retry1") {
      return { ok: true, status: 200, headers: { get: () => "text/plain" }, text: async () => content };
    }
    return { ok: false, status: 404, headers: { get: () => null }, text: async () => "not found" };
  };
  const result = await core.getRawLink("demo", {
    ...fx,
    fetchImpl,
    sleepImpl: async (ms) => { sleeps.push(ms); }
  });
  assert.equal(result.service, "paste.rs");
  assert.equal(result.url, "https://paste.rs/retry1");
  assert.equal(posts, 2, "400 must retry exactly once");
  assert.deepEqual(sleeps, [2000]);
});

test("sprunge.us and hastebin fallthrough (v2.9.45)", async () => {
  const fx = fixture();
  const sprunge = mockFetch({
    "https://paste.rs/": { throw: "network down" },
    "https://ix.io/": { ok: false, status: 500, body: "" },
    "https://sprunge.us": { body: "http://sprunge.us/AbC1\n" }
  });
  const viaSprunge = await core.getRawLink("demo", { ...fx, fetchImpl: sprunge.fetchImpl });
  assert.equal(viaSprunge.service, "sprunge.us");
  assert.equal(viaSprunge.url, "http://sprunge.us/AbC1");

  const fx2 = fixture();
  const content = fs.readFileSync(path.join(fx2.rootDir, "scripts/cmds/demo.js"), "utf8");
  const fetchImpl = async (url, options = {}) => {
    const key = String(url);
    if (key === "https://hastebin.com/documents") {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ key: "zkkey1" }) };
    }
    if (key === "https://hastebin.com/raw/zkkey1") {
      return { ok: true, status: 200, headers: { get: () => "text/plain" }, text: async () => content };
    }
    return { ok: false, status: 503, headers: { get: () => null }, text: async () => "down" };
  };
  const viaHaste = await core.getRawLink("demo", { ...fx2, fetchImpl });
  assert.equal(viaHaste.service, "hastebin");
  assert.equal(viaHaste.url, "https://hastebin.com/raw/zkkey1");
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

test("_raw command: usage, success box, not-found box (bot admin)", async () => {
  const fx = fixture();
  const { fetchImpl } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/demo1" } });
  const deps = { ...fx, fetchImpl };

  const m1 = fakeMessage();
  await rawCmd._test.run({ args: [], message: m1, role: 2 }, deps);
  assert.match(m1.replies[0], /Usage:/);

  const m2 = fakeMessage();
  await rawCmd._test.run({ args: ["demo"], message: m2, role: 2 }, deps);
  assert.match(m2.replies[0], /╭─「 Raw 」/);
  assert.match(m2.replies[0], /📄 File: demo\.js/);
  assert.match(m2.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m3 = fakeMessage();
  await rawCmd._test.run({ args: ["nope"], message: m3, role: 2 }, deps);
  assert.match(m3.replies[0], /❌ nope\.js not found\./);
});

test("_raw command: members and group admins are refused (v2.9.44)", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/demo1" } });
  const deps = { ...fx, fetchImpl };

  for (const role of [0, 1, undefined]) {
    const m = fakeMessage();
    await rawCmd._test.run({ args: ["demo"], message: m, role }, deps);
    assert.match(m.replies[0], /Bot admin only/, `role ${role} must be refused`);
  }
  assert.equal(calls.length, 0, "refused calls must not upload anything");
});

test("_store: list, get, delete (bot admin only, v2.9.44)", async () => {
  const fx = fixture();
  const { fetchImpl, calls } = mockFetch({ "https://paste.rs/": { body: "https://paste.rs/demo1" } });
  const deps = { ...fx, fetchImpl };

  // Members and group admins cannot list, get, or delete.
  for (const role of [0, 1]) {
    for (const args of [[], ["demo"], ["del", "demo"]]) {
      const m = fakeMessage();
      await storeCmd._test.run({ args, message: m, role }, deps);
      assert.match(m.replies[0], /Bot admin only/, `role ${role} args ${args} must be refused`);
    }
  }
  assert.equal(calls.length, 0, "refused calls must not upload anything");
  assert.equal(core.listEntries(deps).length, 0);

  const m0 = fakeMessage();
  await storeCmd._test.run({ args: [], message: m0, role: 2 }, deps);
  assert.match(m0.replies[0], /No raw links stored yet/);

  const m1 = fakeMessage();
  await storeCmd._test.run({ args: ["demo"], message: m1, role: 2 }, deps);
  assert.match(m1.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m2 = fakeMessage();
  await storeCmd._test.run({ args: [], message: m2, role: 2 }, deps);
  assert.match(m2.replies[0], /1\. demo\.js/);
  assert.match(m2.replies[0], /https:\/\/paste\.rs\/demo1/);

  const m3 = fakeMessage();
  await storeCmd._test.run({ args: ["del", "demo"], message: m3, role: 2 }, deps);
  assert.match(m3.replies[0], /Deleted: demo\.js/);
  assert.equal(core.listEntries(deps).length, 0);
});

test("command configs: names, aliases, author, roles", () => {
  assert.equal(rawCmd.config.name, "raw");
  assert.equal(rawCmd.config.author, "ZK Zihad");
  assert.equal(rawCmd.config.role, 2); // bot admin only (v2.9.44)
  assert.equal(storeCmd.config.name, "store");
  assert.deepEqual(storeCmd.config.aliases, ["rawstore"]); // "goatstore" moved to goatstore.js (v2.9.43)
  assert.equal(storeCmd.config.author, "ZK Zihad");
  assert.equal(storeCmd.config.role, 2); // bot admin only (v2.9.44)
});
