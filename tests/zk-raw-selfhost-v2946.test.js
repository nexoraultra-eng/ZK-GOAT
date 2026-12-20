"use strict";

// v2.9.46 raw self-hosting: every public paste
// service failed live from Singapore (paste.rs 400,
// ix.io no URL, sprunge 404, hastebin 401, 0x0.st
// fetch failed), so raw files are served by the
// bot's own HTTP server at GET /raw/<relPath>
// (text/plain, same allowlist + blocklist as _raw).
// _raw returns the deterministic self-hosted link
// instantly; the paste chain is fallback only when
// no public base URL is known. GoatStore publish
// prefers the cloud upload, else the self-hosted link.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rawStore = require("../scripts/cmds/assets/zkRawStore.js");
const health = require("../bot/healthServer.js");
const goatCore = require("../scripts/cmds/assets/zkGoatStore.js");

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-raw-self-"));
  fs.mkdirSync(path.join(root, "scripts", "cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "fb-chat-api", "fca-zk"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "cmds", "music.js"), "// music command\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(root, "scripts", "cmds", "config.json"), "{\"secret\":true}");
  fs.writeFileSync(path.join(root, "account.txt"), "[]");
  return root;
}

function depsFor(root, extra = {}) {
  return {
    rootDir: root,
    storePath: path.join(root, "database", "zk-rawstore.json"),
    rawBaseUrl: "https://zk-bot-sg.onrender.com",
    ...extra
  };
}

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    headersSent: false,
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers || {};
      this.headersSent = true;
    },
    setHeader(k, v) { this.headers[k] = v; },
    end(body) { this.body = body == null ? "" : String(body); }
  };
}

test("serveRawFile: allowlisted file serves as text, blocklist and traversal 404", () => {
  const root = tmpRoot();
  const deps = depsFor(root);
  const ok = rawStore.serveRawFile("scripts/cmds/music.js", deps);
  assert.equal(ok.status, 200);
  assert.match(ok.body, /music command/);
  assert.equal(rawStore.serveRawFile("music.js", deps).status, 200, "bare name resolves");
  assert.equal(rawStore.serveRawFile("scripts/cmds/config.json", deps).status, 404, "config blocked");
  assert.equal(rawStore.serveRawFile("account.txt", deps).status, 404, "account blocked");
  assert.equal(rawStore.serveRawFile("../account.txt", deps).status, 404, "traversal blocked");
  assert.equal(rawStore.serveRawFile("scripts/cmds/nope.js", deps).status, 404, "missing 404");
  assert.equal(rawStore.serveRawFile("database/zk-rawstore.json", deps).status, 404, "outside allowlist roots");
});

test("health route: GET /raw/<relPath> answers text/plain; blocked path 404", () => {
  // The route resolves against the real repo root:
  // scripts/cmds/music.js exists there.
  const res = mockRes();
  health.handleHealthRequest({ url: "/raw/scripts/cmds/music.js", method: "GET" }, res, { dashboardHandler: null });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["Content-Type"]), /text\/plain/);
  assert.match(res.body, /MUSIC\.JS|music/i);

  const blocked = mockRes();
  health.handleHealthRequest({ url: "/raw/account.txt", method: "GET" }, blocked, { dashboardHandler: null });
  assert.equal(blocked.statusCode, 404);

  const traversal = mockRes();
  health.handleHealthRequest({ url: "/raw/..%2Faccount.txt", method: "GET" }, traversal, { dashboardHandler: null });
  assert.equal(traversal.statusCode, 404);
});

test("_raw: self-hosted link returned instantly with zero uploads", async () => {
  const root = tmpRoot();
  let fetchCalls = 0;
  const deps = depsFor(root, {
    fetchImpl: async () => { fetchCalls += 1; throw new Error("paste must not be called"); }
  });
  const first = await rawStore.getRawLink("music", deps);
  assert.equal(first.url, "https://zk-bot-sg.onrender.com/raw/scripts/cmds/music.js");
  assert.equal(first.service, "self");
  assert.equal(fetchCalls, 0, "no paste upload on the self-host path");
  const second = await rawStore.getRawLink("music", deps);
  assert.equal(second.url, first.url, "deterministic link");
  assert.equal(second.cached, true);
  assert.equal(fetchCalls, 0);
  const listed = rawStore.listEntries(deps);
  assert.equal(listed.length, 1, "_store lists the self-hosted link");
  assert.equal(listed[0].url, first.url);
});

test("_raw: no public base URL falls back to the paste chain", async () => {
  const root = tmpRoot();
  const savedRaw = process.env.ZK_RAW_BASE_URL;
  const savedRender = process.env.RENDER_EXTERNAL_URL;
  delete process.env.ZK_RAW_BASE_URL;
  delete process.env.RENDER_EXTERNAL_URL;
  try {
    const deps = depsFor(root, { rawBaseUrl: "" });
    // deps.rawBaseUrl "" is falsy -> env consulted (both
    // cleared) -> paste chain with a mocked service.
    deps.services = [{
      id: "mockpaste",
      upload: async () => "https://paste.example/abc"
    }];
    deps.fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/plain" },
      text: async () => "// music command\nmodule.exports = {};\n"
    });
    const result = await rawStore.getRawLink("music", deps);
    assert.equal(result.url, "https://paste.example/abc");
    assert.equal(result.service, "mockpaste");
  } finally {
    if (savedRaw != null) process.env.ZK_RAW_BASE_URL = savedRaw;
    if (savedRender != null) process.env.RENDER_EXTERNAL_URL = savedRender;
  }
});

test("selfHostBase: ZK_RAW_BASE_URL wins, RENDER_EXTERNAL_URL next, junk rejected", () => {
  const savedRaw = process.env.ZK_RAW_BASE_URL;
  const savedRender = process.env.RENDER_EXTERNAL_URL;
  try {
    delete process.env.ZK_RAW_BASE_URL;
    process.env.RENDER_EXTERNAL_URL = "https://zk-bot-sg.onrender.com/";
    assert.equal(rawStore.selfHostBase({}), "https://zk-bot-sg.onrender.com");
    process.env.ZK_RAW_BASE_URL = "https://raw.example.com";
    assert.equal(rawStore.selfHostBase({}), "https://raw.example.com");
    assert.equal(rawStore.selfHostBase({ rawBaseUrl: "not-a-url" }), "https://raw.example.com", "junk deps value falls back to env");
    delete process.env.ZK_RAW_BASE_URL;
    delete process.env.RENDER_EXTERNAL_URL;
    assert.equal(rawStore.selfHostBase({}), "");
  } finally {
    if (savedRaw != null) process.env.ZK_RAW_BASE_URL = savedRaw; else delete process.env.ZK_RAW_BASE_URL;
    if (savedRender != null) process.env.RENDER_EXTERNAL_URL = savedRender; else delete process.env.RENDER_EXTERNAL_URL;
  }
});

test("publish: cloud upload preferred; cloud failure falls back to self-hosted link", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-publish-"));
  const cmdsDir = path.join(root, "cmds");
  fs.mkdirSync(cmdsDir, { recursive: true });
  const code = `module.exports = { config: { name: "hellostore", version: "1.0", author: "Store Tester", category: "utility", description: { en: "hi" } }, onStart: async () => {} };\n`;
  fs.writeFileSync(path.join(cmdsDir, "hellostore.js"), code);
  const baseDeps = {
    cmdsDir,
    indexPath: path.join(root, "index.json"),
    installedPath: path.join(root, "installed.json"),
    rootDir: root,
    rawDeps: { rootDir: root, storePath: path.join(root, "rawstore.json"), rawBaseUrl: "https://zk-bot-sg.onrender.com" }
  };
  // rawStore resolves scripts/cmds under rootDir — mirror the layout.
  fs.mkdirSync(path.join(root, "scripts", "cmds"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "cmds", "hellostore.js"), code);

  const cloudOk = await goatCore.publishCommand("hellostore", {
    ...baseDeps,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: "777" })
    })
  });
  assert.equal(cloudOk.id, "777");
  assert.match(cloudOk.url, /\/raw\/777$/);
  assert.equal(cloudOk.source, "cloud");

  const cloudDown = await goatCore.publishCommand("hellostore", {
    ...baseDeps,
    fetchImpl: async () => { throw new Error("cloud down"); }
  });
  assert.equal(cloudDown.url, "https://zk-bot-sg.onrender.com/raw/scripts/cmds/hellostore.js");
  assert.equal(cloudDown.source, "published");
});
