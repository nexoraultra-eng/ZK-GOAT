"use strict";

// v2.9.58 raw upgrade: ZK Zihad's own raw.js adopted —
// _raw <command> (self-hosted first), reply to code or
// a .js file, _raw <code...> typed code. Content chain:
// Vercel (env ZK_RAW_VERCEL_URL + ZK_RAW_API_KEY) →
// bpa.st → paste.rs → dpaste (last), verify-then-cache
// by content hash, 512KB cap, secret-shaped content
// refused. Simple box, aliases rw + rawlink, role 2.
//
// Run: node --test tests/zk-raw-v2958.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkRawStore.js"));
const rawCmd = require(path.join(FORK, "scripts/cmds/raw.js"));

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-raw58-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/cmds/demo.js"), "// demo command\nmodule.exports = {};\n");
  return { rootDir: root, storePath: path.join(root, "database/zk-rawstore.json") };
}

function respond(status, body, contentType = "text/plain; charset=utf-8") {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (String(n).toLowerCase() === "content-type" ? contentType : null) },
    text: async () => body
  };
}

// Mock network: paste endpoints register their raw URL
// so the verify GET serves the uploaded text back.
function mockNet(opts = {}) {
  const calls = [];
  const served = new Map(Object.entries(opts.files || {}));
  const fetchImpl = async (url, options = {}) => {
    const key = String(url);
    const method = String(options.method || "GET").toUpperCase();
    calls.push({ url: key, method, headers: options.headers || {}, body: options.body });
    if (method === "GET") {
      if (opts.bpaVerifyHtml && key === "https://bpa.st/raw/b1") {
        return respond(200, "<!DOCTYPE html><html>Security check</html>", "text/html");
      }
      if (served.has(key)) return respond(200, served.get(key));
      return respond(404, "not found");
    }
    if (key.endsWith("/api/new")) {
      if (opts.vercelFail) return respond(500, "down");
      served.set("https://vercel.example/raw/v1", String(options.body || ""));
      return respond(200, JSON.stringify({ url: "https://vercel.example/raw/v1" }), "application/json");
    }
    if (key === "https://bpa.st/curl") {
      if (opts.bpaFail) return respond(500, "down");
      const raw = new URLSearchParams(String(options.body || "")).get("raw") || "";
      served.set("https://bpa.st/raw/b1", raw);
      return respond(200, "Paste URL: https://bpa.st/b1\nRaw URL: https://bpa.st/raw/b1\n");
    }
    if (key === "https://paste.rs/") {
      if (opts.pasteFail) return respond(503, "down");
      served.set("https://paste.rs/p1", String(options.body || ""));
      return respond(200, "https://paste.rs/p1\n");
    }
    if (key === "https://dpaste.org/api/v2/") {
      if (opts.dpasteFail) return respond(500, "down");
      const content = new URLSearchParams(String(options.body || "")).get("content") || "";
      served.set("https://dpaste.org/AbC1/raw", content);
      return respond(200, "\"https://dpaste.org/AbC1\"");
    }
    return respond(404, "not found");
  };
  return { fetchImpl, calls, served };
}

function fakeMessage() {
  const replies = [];
  return {
    replies,
    reply: async (text) => { replies.push(String(text)); return { messageID: "m1" }; }
  };
}

test("config: aliases rw + rawlink, role 2, author ZK Zihad", () => {
  assert.equal(rawCmd.config.name, "raw");
  assert.deepEqual(rawCmd.config.aliases, ["rw", "rawlink"]);
  assert.equal(rawCmd.config.role, 2);
  assert.equal(rawCmd.config.author, "ZK Zihad");
  assert.equal(rawCmd.config.version, "2.0");
  assert.deepEqual(core.CONTENT_SERVICES.map((s) => s.id), ["vercel", "bpa.st", "paste.rs", "dpaste"]);
});

test("command file: self-hosted link first, zero uploads, simple box", async () => {
  const fx = fixture();
  let calls = 0;
  const deps = {
    ...fx,
    rawBaseUrl: "https://zk-bot-sg.onrender.com",
    fetchImpl: async () => { calls++; throw new Error("must not upload"); }
  };
  const m = fakeMessage();
  await rawCmd._test.run({ args: ["demo"], message: m, role: 2, event: {} }, deps);
  assert.equal(m.replies[0], [
    "╭─「 Raw 」",
    "│ 📄 File: demo.js",
    "╰─ https://zk-bot-sg.onrender.com/raw/scripts/cmds/demo.js"
  ].join("\n"));
  assert.equal(calls, 0);
});

test("reply to code: uploads via bpa.st, verified, simple box", async () => {
  const fx = fixture();
  const net = mockNet();
  const m = fakeMessage();
  await rawCmd._test.run({
    args: [], message: m, role: 2,
    event: { messageReply: { body: "console.log('hi');" } }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.match(m.replies[0], /📄 File: Reply Code/);
  assert.match(m.replies[0], /╰─ https:\/\/bpa\.st\/raw\/b1/);
  assert.deepEqual(net.calls.map((c) => `${c.method} ${c.url}`), [
    "POST https://bpa.st/curl",
    "GET https://bpa.st/raw/b1"
  ]);
  assert.equal(net.served.get("https://bpa.st/raw/b1"), "console.log('hi');");
});

test("reply to .js file attachment: downloads then uploads", async () => {
  const fx = fixture();
  const net = mockNet({ files: { "https://files.example/code.js": "// from file\n" } });
  const m = fakeMessage();
  await rawCmd._test.run({
    args: [], message: m, role: 2,
    event: { messageReply: { attachments: [{ type: "file", url: "https://files.example/code.js", filename: "code.js" }] } }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.match(m.replies[0], /📄 File: code\.js/);
  assert.match(m.replies[0], /https:\/\/bpa\.st\/raw\/b1/);
  assert.equal(net.served.get("https://bpa.st/raw/b1"), "// from file\n");
});

test("typed code: multi-line preserved, File: Text Code", async () => {
  const fx = fixture();
  const net = mockNet();
  const m = fakeMessage();
  await rawCmd._test.run({
    args: ["const", "a=1;", "const", "b=2;"], message: m, role: 2,
    event: { body: "_raw const a=1;\nconst b=2;" }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.match(m.replies[0], /📄 File: Text Code/);
  assert.equal(net.served.get("https://bpa.st/raw/b1"), "const a=1;\nconst b=2;");
});

test("single word not a file → ❌ <name>.js not found.; no input → 3-line usage", async () => {
  const fx = fixture();
  const net = mockNet();
  const m1 = fakeMessage();
  await rawCmd._test.run({ args: ["nope"], message: m1, role: 2, event: {} }, { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(m1.replies[0], "❌ nope.js not found.");

  const m2 = fakeMessage();
  await rawCmd._test.run({ args: [], message: m2, role: 2, event: {} }, { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(m2.replies[0].split("\n").length, 3);
  assert.match(m2.replies[0], /^Usage:/);
  assert.equal(net.calls.length, 0);
});

test("chain order: bpa.st fails → paste.rs wins; dpaste only last", async () => {
  const fx = fixture();
  const net = mockNet({ bpaFail: true });
  const result = await core.getContentRawLink("let x = 1;", "Text Code", { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(result.service, "paste.rs");
  assert.deepEqual(net.calls.map((c) => `${c.method} ${c.url}`), [
    "POST https://bpa.st/curl",
    "POST https://paste.rs/",
    "GET https://paste.rs/p1"
  ]);

  const fx2 = fixture();
  const net2 = mockNet({ bpaFail: true, pasteFail: true });
  const viaDpaste = await core.getContentRawLink("let y = 2;", "Text Code", { ...fx2, fetchImpl: net2.fetchImpl });
  assert.equal(viaDpaste.service, "dpaste");
  assert.equal(viaDpaste.url, "https://dpaste.org/AbC1/raw");
});

test("verify rejects an HTML interstitial and falls through", async () => {
  const fx = fixture();
  const net = mockNet({ bpaVerifyHtml: true });
  const result = await core.getContentRawLink("let z = 3;", "Text Code", { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(result.service, "paste.rs");
});

test("Vercel env: tried first with x-api-key when configured", async () => {
  const fx = fixture();
  const net = mockNet();
  process.env.ZK_RAW_VERCEL_URL = "https://vercel.example";
  process.env.ZK_RAW_API_KEY = "test-key";
  try {
    const result = await core.getContentRawLink("let v = 1;", "Text Code", { ...fx, fetchImpl: net.fetchImpl });
    assert.equal(result.service, "vercel");
    assert.equal(result.url, "https://vercel.example/raw/v1");
    assert.equal(net.calls[0].url, "https://vercel.example/api/new");
    assert.equal(net.calls[0].headers["x-api-key"], "test-key");
  } finally {
    delete process.env.ZK_RAW_VERCEL_URL;
    delete process.env.ZK_RAW_API_KEY;
  }
});

test("cache by content hash: second call uploads nothing", async () => {
  const fx = fixture();
  const net = mockNet();
  const deps = { ...fx, fetchImpl: net.fetchImpl };
  const first = await core.getContentRawLink("cache me", "Text Code", deps);
  assert.equal(first.cached, false);
  const postsAfterFirst = net.calls.filter((c) => c.method === "POST").length;
  const second = await core.getContentRawLink("cache me", "Reply Code", deps);
  assert.equal(second.cached, true);
  assert.equal(second.url, first.url);
  assert.equal(net.calls.filter((c) => c.method === "POST").length, postsAfterFirst);
});

test("secret-shaped content refused before any upload", async () => {
  const fx = fixture();
  const net = mockNet();
  const secret = JSON.stringify([{ key: "c_user", value: "100000000000000" }, { key: "xs", value: "abc" }]);
  await assert.rejects(
    () => core.getContentRawLink(secret, "Reply Code", { ...fx, fetchImpl: net.fetchImpl }),
    (err) => err.code === "ZK_RAW_BLOCKED"
  );
  const m = fakeMessage();
  await rawCmd._test.run({
    args: [], message: m, role: 2,
    event: { messageReply: { body: secret } }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(m.replies[0], "❌ That cannot be shared.");
  assert.equal(net.calls.length, 0);
});

test("512KB cap: oversized typed code refused", async () => {
  const fx = fixture();
  const net = mockNet();
  const big = "x " + "a".repeat(600 * 1024);
  await assert.rejects(
    () => core.getContentRawLink(big, "Text Code", { ...fx, fetchImpl: net.fetchImpl }),
    (err) => err.code === "ZK_RAW_TOO_LARGE"
  );
  const m = fakeMessage();
  await rawCmd._test.run({ args: ["x", "a".repeat(600 * 1024)], message: m, role: 2, event: {} }, { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(m.replies[0], "❌ Too large to share.");
  assert.equal(net.calls.length, 0);
});

test("all services failing → ❌ Upload failed. Try again.", async () => {
  const fx = fixture();
  const net = mockNet({ bpaFail: true, pasteFail: true, dpasteFail: true });
  const m = fakeMessage();
  await rawCmd._test.run({
    args: [], message: m, role: 2,
    event: { messageReply: { body: "let q = 0;" } }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.equal(m.replies[0], "❌ Upload failed. Try again.");
});

test("members refused on the content path too", async () => {
  const fx = fixture();
  const net = mockNet();
  const m = fakeMessage();
  await rawCmd._test.run({
    args: [], message: m, role: 0,
    event: { messageReply: { body: "let q = 0;" } }
  }, { ...fx, fetchImpl: net.fetchImpl });
  assert.match(m.replies[0], /Bot admin only/);
  assert.equal(net.calls.length, 0);
});
