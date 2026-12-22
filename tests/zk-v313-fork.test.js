"use strict";

/**
 * ZK Bot v3.1.3 — fork-ready zero-env audit (by ZK Zihad).
 *
 * ZK Zihad (2026-12-21 19:17 +06): he will open a new repo
 * with another Gmail and fork this bot — "shudu fb cookies
 * bot name r uid korbe": a fresh fork must need ONLY
 *   1. account.txt        (bot FB cookie)
 *   2. config.json        (nickNameBot + prefix + adminBot)
 *   3. deploy
 * No env vars, no tokens, no extra setup.
 *
 * This suite simulates a fresh clone with NO env vars set
 * and pins every default a fork relies on:
 *   - GoatStore base resolves to ZK Zihad's own public API
 *   - FCA engine resolves to zk (FCA ZK)
 *   - warm-session mirror is inert (no-token, no log spam)
 *   - FB_EMAIL/FB_PASSWORD are optional (cookie-only boot)
 *   - _gpt answers with no API key (free fallback)
 *   - zkEnv boot in a clean env is silent + config-preserving
 *   - an optional .env still applies when present
 *   - README/render/.env.example ask for no env vars
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { EventEmitter } = require("node:events");

const FORK = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(FORK, p), "utf8");

const ENV_KEYS = [
  "ZK_STORE_API_BASE", "ZK_STORE_API_KEY", "ZK_FCA_ENGINE",
  "ZK_SESSION_GITHUB_TOKEN", "ZK_SESSION_KEY", "ZK_SESSION_REPO",
  "ZK_SESSION_PATH", "ZK_SESSION_BRANCH",
  "FB_COOKIE", "FB_APPSTATE", "FB_EMAIL", "FB_PASSWORD",
  "GEMINI_API_KEY", "OPENAI_API_KEY",
  "ADMIN_UID", "BOT_PREFIX", "BOT_NAME", "BOT_TIMEZONE", "BOT_UA",
  "NODE_ENV", "PORT"
];

function withCleanEnv(fn) {
  const saved = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    return fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function withCleanEnvAsync(fn) {
  const saved = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("v3.1.3: version pins", () => {
  assert.equal(require("../package.json").version, "3.4.5");
  assert.match(read("README.md"), /Bot-v3.4.5/);
  assert.match(read("docs/CHANGELOG.md"), /## v3\.1\.3/);
});

test("zero-env: GoatStore base defaults to ZK Zihad's own public API", () => {
  withCleanEnv(() => {
    const core = require("../scripts/cmds/assets/zkGoatStore.js");
    assert.equal(core.DEFAULT_STORE_API_BASE, "https://zk-goatstore-api.onrender.com");
    assert.equal(core.storeApiBase({}), "https://zk-goatstore-api.onrender.com");
    assert.equal(core.cloudEnabled({}), true);
    // explicit deps + env still win over the default
    assert.equal(core.storeApiBase({ storeApiBase: "https://x.example/" }), "https://x.example");
    process.env.ZK_STORE_API_BASE = "https://env.example/";
    assert.equal(core.storeApiBase({}), "https://env.example");
    delete process.env.ZK_STORE_API_BASE;
    assert.equal(core.storeApiBase({}), "https://zk-goatstore-api.onrender.com");
    // cloud can still be switched off explicitly
    assert.equal(core.storeApiBase({ cloud: false }), "");
    assert.equal(core.cloudEnabled({ cloud: false }), false);
  });
  // the rX default is gone from the client source
  const src = read("scripts/cmds/assets/zkGoatStore.js");
  assert.doesNotMatch(src, /DEFAULT_STORE_API_BASE = "https:\/\/store\.cloudrx\.cyou"/);
});

function fakeLog() {
  const lines = [];
  return {
    lines,
    info: (...a) => lines.push(a.join(" ")),
    warn: (...a) => lines.push(a.join(" ")),
    error: (...a) => lines.push(a.join(" "))
  };
}

function makeFakeApi() {
  const api = {
    _sent: [],
    getCurrentUserID: () => "100000000000001",
    getAppState: () => ([
      { key: "c_user", value: "100000000000001", domain: ".facebook.com", path: "/", hostOnly: false },
      { key: "xs", value: "fake-xs", domain: ".facebook.com", path: "/", hostOnly: false }
    ]),
    setOptions: () => {},
    sendMessage: async (msg, threadID) => {
      api._sent.push({ msg, threadID });
      return { threadID: String(threadID), messageID: "mid.1" };
    },
    listenMqtt: (callback) => {
      const emitter = new EventEmitter();
      emitter.stopListening = (cb) => { if (cb) cb(); };
      emitter.stopListeningAsync = async () => {};
      api.stopListening = emitter.stopListening;
      return emitter;
    }
  };
  return api;
}

test("zero-env: FCA engine resolves to zk with no ZK_FCA_ENGINE", async () => {
  const zkEngine = require("../fb-chat-api/zkEngine.js");
  assert.equal(zkEngine.normalizeEngineName(undefined), "zk");
  assert.equal(zkEngine.normalizeEngineName(""), "zk");
  assert.equal(zkEngine.normalizeEngineName("   "), "zk");

  const log = fakeLog();
  const calls = { legacy: 0, zk: 0 };
  const fakeApi = makeFakeApi();
  const engineLogin = zkEngine.createEngineLogin(
    (creds, opts, cb) => { calls.legacy++; cb(null, { legacy: true }); },
    {
      env: {},
      log,
      verifyTimeoutMs: 500,
      listenWatchdogMs: 80,
      loadZkLogin: () => (creds, opts, cb) => { calls.zk++; cb(null, fakeApi); }
    }
  );
  const api = await new Promise((resolve, reject) => {
    engineLogin(
      { appState: [{ key: "c_user", value: "100000000000001", domain: "facebook.com", path: "/" }] },
      {},
      (err, a) => (err ? reject(err) : resolve(a))
    );
  });
  assert.equal(calls.zk, 1, "FCA ZK login used with zero env");
  assert.equal(calls.legacy, 0, "legacy engine not used");
  assert.equal(api.zkEngine, "zk");
  assert.ok(log.lines.some((l) => l.includes("FCA engine: FCA ZK")), "engine log names FCA ZK");
  assert.ok(log.lines.some((l) => l.includes("ZK_FCA_ENGINE=default")), "log shows the default path");
});

test("zero-env: warm-session mirror is inert without ZK_SESSION_*", async () => {
  const remote = require("../bot/login/zkRemoteSession.js");
  assert.equal(remote.remoteConfig({}), null);
  assert.equal(remote.remoteConfig({ ZK_SESSION_KEY: "some-key" }), null, "key alone does not enable the mirror");
  assert.equal(remote.remoteConfig({ ZK_SESSION_REPO: "a/b" }), null, "repo alone does not enable the mirror");

  const restore = await remote.restoreRemoteSession({ env: {} });
  // v3.2.5: restore also reports the Running-count boot decision.
  assert.equal(restore.restored, false);
  assert.equal(restore.reason, "no-token");
  assert.equal(restore.quietRestored, false);
  assert.equal(typeof restore.runStartedAtMs, "number");
  const push = await remote.pushRemoteSession({ env: {} });
  assert.deepEqual(push, { pushed: false, reason: "no-token" });

  // boot wiring logs only on success — zero-env boot stays silent
  const loginSrc = read("bot/login/login.js");
  assert.match(loginSrc, /if \(restore\.restored\)/);
  assert.match(loginSrc, /if \(push\.pushed\)/);
});

test("zero-env: FB_EMAIL/FB_PASSWORD optional — cookie-only boot needs no credentials", () => {
  const { hasCredentials } = require("../bot/login/zkCredentialFallback.js");
  assert.equal(hasCredentials(undefined), false);
  assert.equal(hasCredentials({}), false);
  assert.equal(hasCredentials({ email: "", password: "" }), false);
  assert.equal(hasCredentials({ email: "bot@example.com", password: "" }), false);
  assert.equal(hasCredentials({ email: "bot@example.com", password: "x" }), true);

  const config = JSON.parse(read("config.json"));
  assert.equal(config.facebookAccount.email, "", "shipped config carries no email");
  assert.equal(config.facebookAccount.password, "", "shipped config carries no password");

  // zkEnv only applies credentials when BOTH are set
  const envSrc = read("zkEnv.js");
  assert.match(envSrc, /if \(fbEmail && fbPassword\)/);
});

test("zero-env: _gpt answers via the free fallback with no API key", async () => {
  const gpt = require("../scripts/cmds/gpt.js");
  const result = await gpt._test.chatCompletion(
    [{ role: "user", content: "hi" }],
    {
      geminiKey: "", openaiKey: "",
      sleep: async () => {},
      httpPostJson: async () => ({ choices: [{ message: { content: "free-tier answer" } }] }),
      httpGetText: async () => { throw new Error("GET should not run"); }
    }
  );
  assert.equal(result, "free-tier answer");
  assert.match(gpt.config.description.en, /works without API key/);
});

test("zero-env: config.json fork fields are the only edits (name/prefix/adminBot)", () => {
  const config = JSON.parse(read("config.json"));
  assert.equal(typeof config.nickNameBot, "string");
  assert.ok(config.nickNameBot.length > 0, "nickNameBot (bot name) is set");
  assert.equal(typeof config.prefix, "string");
  assert.ok(config.prefix.length > 0, "prefix is set");
  assert.ok(Array.isArray(config.adminBot) && config.adminBot.length >= 1, "adminBot has an admin");
  for (const uid of config.adminBot) assert.match(String(uid), /^\d+$/, "adminBot entries are numeric UIDs");
  assert.equal(config.database.type, "sqlite", "sqlite needs no env/URI");
  assert.match(config._zkSetup.step1, /account\.txt/);
  assert.match(config._zkSetup.step2, /adminBot/);
  assert.match(config._zkSetup.notes, /no env vars/i);
});

function runZkEnvInTmp({ envFileText = null, extraEnv = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-fork-test-"));
  try {
    fs.copyFileSync(path.join(FORK, "zkEnv.js"), path.join(dir, "zkEnv.js"));
    fs.copyFileSync(path.join(FORK, "config.json"), path.join(dir, "config.json"));
    fs.copyFileSync(path.join(FORK, "configCommands.json"), path.join(dir, "configCommands.json"));
    fs.writeFileSync(path.join(dir, "account.txt"), "[]");
    if (envFileText != null) fs.writeFileSync(path.join(dir, ".env"), envFileText);
    // Fresh-clone simulation: almost-empty environment.
    const env = { PATH: process.env.PATH || "", ...extraEnv };
    const res = spawnSync(process.execPath, ["-e", "require('./zkEnv.js')"], {
      cwd: dir, env, encoding: "utf8", timeout: 30000
    });
    const config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    const account = fs.readFileSync(path.join(dir, "account.txt"), "utf8");
    return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "", config, account };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("fresh clone: zkEnv boot with zero env is silent and preserves config", () => {
  const before = JSON.parse(read("config.json"));
  const { status, stdout, config, account } = runZkEnvInTmp();
  assert.equal(status, 0, "zero-env boot exits cleanly");
  assert.equal(stdout.trim(), "", "no env warnings/logs with zero env");
  assert.equal(config.nickNameBot, before.nickNameBot);
  assert.equal(config.prefix, before.prefix);
  assert.deepEqual(config.adminBot, before.adminBot);
  assert.equal(config.facebookAccount.email, "");
  assert.equal(config.facebookAccount.password, "");
  assert.equal(account, "[]", "account.txt untouched without FB_COOKIE");
});

test("fresh clone: optional .env still applies (host env wins, values never logged)", () => {
  const { status, stdout, config, account } = runZkEnvInTmp({
    envFileText: "# optional overrides\nBOT_PREFIX=!\nFB_COOKIE=c_user=100000000000001; xs=fake-xs-test\n"
  });
  assert.equal(status, 0);
  assert.equal(config.prefix, "!", ".env BOT_PREFIX applied");
  assert.match(account, /c_user=100000000000001/, ".env FB_COOKIE written to account.txt");
  assert.ok(!stdout.includes("fake-xs-test"), "cookie value never logged");
});

test("fresh clone: boot config resolution with NO env vars (store + engine + config)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-fork-boot-"));
  try {
    fs.copyFileSync(path.join(FORK, "zkEnv.js"), path.join(dir, "zkEnv.js"));
    fs.copyFileSync(path.join(FORK, "config.json"), path.join(dir, "config.json"));
    fs.copyFileSync(path.join(FORK, "configCommands.json"), path.join(dir, "configCommands.json"));
    fs.writeFileSync(path.join(dir, "account.txt"), "[]");
    const script = `
      require("./zkEnv.js");
      const fs = require("fs");
      const config = JSON.parse(fs.readFileSync("config.json", "utf8"));
      const core = require(${JSON.stringify(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"))});
      const zkEngine = require(${JSON.stringify(path.join(FORK, "fb-chat-api/zkEngine.js"))});
      const remote = require(${JSON.stringify(path.join(FORK, "bot/login/zkRemoteSession.js"))});
      console.log(JSON.stringify({
        storeBase: core.storeApiBase({}),
        engine: zkEngine.normalizeEngineName(process.env.ZK_FCA_ENGINE),
        mirror: remote.remoteConfig(process.env),
        nickNameBot: config.nickNameBot,
        prefix: config.prefix,
        adminBot: config.adminBot,
        email: config.facebookAccount.email,
        password: config.facebookAccount.password
      }));
    `;
    const res = spawnSync(process.execPath, ["-e", script], {
      cwd: dir, env: { PATH: process.env.PATH || "" }, encoding: "utf8", timeout: 30000
    });
    assert.equal(res.status, 0, `boot resolution failed: ${res.stderr}`);
    const out = JSON.parse(res.stdout.trim().split("\n").pop());
    assert.equal(out.storeBase, "https://zk-goatstore-api.onrender.com");
    assert.equal(out.engine, "zk");
    assert.equal(out.mirror, null);
    assert.ok(out.nickNameBot.length > 0);
    assert.ok(out.prefix.length > 0);
    assert.ok(out.adminBot.length >= 1);
    assert.equal(out.email, "");
    assert.equal(out.password, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fork docs: README 3 steps, no env asks, FCA version on one line", () => {
  const readme = read("README.md");
  assert.match(readme, /Fork setup \(3 steps\)/);
  assert.match(readme, /account\.txt/);
  assert.match(readme, /nickNameBot/);
  assert.match(readme, /adminBot/);
  assert.match(readme, /No env vars, no tokens/);
  assert.match(readme, /No env vars are needed on any host/);
  assert.doesNotMatch(readme, /Keep `ZK_FCA_ENGINE=zk`/);
  assert.doesNotMatch(readme, /set env, deploy/);
  const versionMentions = readme.split("2.5.0").length - 1;
  assert.equal(versionMentions, 1, "FCA version appears exactly once (badge line)");
});

test("fork docs: render.yaml prompts for nothing and overrides nothing", () => {
  const yaml = read("render.yaml");
  assert.match(yaml, /healthCheckPath: \/healthz/);
  assert.doesNotMatch(yaml, /sync: false/, "no prompted secrets");
  assert.doesNotMatch(yaml, /- key: BOT_PREFIX/, "blueprint must not override fork prefix");
  assert.doesNotMatch(yaml, /- key: BOT_NAME/, "blueprint must not override fork bot name");
  assert.doesNotMatch(yaml, /REQUIRED/, "no required env vars");
});

test("fork docs: .env.example is all-optional with empty defaults", () => {
  const example = read(".env.example");
  assert.match(example, /NO env vars are required/);
  assert.doesNotMatch(example, /^BOT_PREFIX=\S/m, "no preset prefix override");
  assert.doesNotMatch(example, /^BOT_NAME=\S/m, "no preset name override");
  assert.doesNotMatch(example, /^FB_COOKIE=\S/m, "no preset cookie");
  assert.match(example, /zk-goatstore-api\.onrender\.com/, "store default documented");
});

test("fork docs: PM2/VPS/Docker start without a .env file", () => {
  const eco = read("ecosystem.config.js");
  assert.doesNotMatch(eco, /--env-file/, "missing .env must not break PM2 start");
  const compose = read("docker-compose.yml");
  assert.match(compose, /required: false/, "compose env_file is optional");
  const vps = read("install-vps.sh");
  assert.match(vps, /no env vars/i);
  assert.doesNotMatch(vps, /cp \.env\.example \.env/, "installer no longer creates a mandatory .env");
  const replit = read(".replit");
  assert.match(replit, /no Secrets needed/);
});
