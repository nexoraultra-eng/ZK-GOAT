"use strict";

/**
 * v3.4.5 GoatStore install fix (ZK Zihad 2026-12-22:
 * installed commands often don't work).
 *
 * Real install path with mocked network (entry.rawCode)
 * and mocked npm (npmExecImpl): scan -> dependency
 * install -> file write -> REAL hot loader
 * (scripts/cmds/cmd.js loadScripts) -> registration ->
 * dispatch by name/alias. Shapes covered per fork era:
 * standard, split exports, run/handle* (Mirai/old Goat),
 * top-level config, missing name/category, string
 * aliases/guide/description, role/countDown variants,
 * broken files, duplicate name/alias, reinstall
 * (good, broken, renamed), uninstall/reinstall, event
 * kind, concurrent install, boot-loader survival.
 *
 * Run: node --test tests/zk-v345-goatstore-install.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));
const compat = require(path.join(FORK, "scripts/cmds/assets/zkCommandCompat.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));

const logStub = { info() {}, err() {}, master() {}, dev() {}, warn() {} };
// One stable utils object: cmd.js captures log/removeHomeDir
// at require time and installs loadScripts onto it.
global.utils = {
  log: logStub,
  loading: { info() {} },
  getText: () => "txt",
  colors: { hex: () => (s) => s, yellow: (s) => s, green: (s) => s, red: (s) => s },
  removeHomeDir: (s) => s
};
global.GoatBot = { config: {}, configCommands: { commandUnload: [], commandEventUnload: [], envGlobal: {}, envCommands: {}, envEvents: {} } };
global.client = { dirConfigCommands: path.join(os.tmpdir(), "zk-v345-configCommands.json"), countDown: {} };
delete require.cache[require.resolve(path.join(FORK, "scripts/cmds/cmd.js"))];
require(path.join(FORK, "scripts/cmds/cmd.js")); // sets global.utils.loadScripts/unloadScripts
assert.equal(typeof global.utils.loadScripts, "function");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-gs-install-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { axios: "^1.0.0" } }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: [] }));

  global.GoatBot = {
    config: {},
    configCommands: { commandUnload: [], commandEventUnload: [], envGlobal: {}, envCommands: {}, envEvents: {} },
    commands: new Map(),
    eventCommands: new Map(),
    aliases: new Map(),
    onChat: [], onFirstChat: [], onEvent: [], onAnyEvent: [],
    onReply: new Map(), onReaction: new Map(),
    commandFilesPath: [], eventCommandsFilesPath: []
  };
  global.client = { dirConfigCommands: path.join(root, "configCommands.json"), countDown: {} };
  global.temp = { contentScripts: { cmds: {}, events: {} } };
  global.db = { allUserData: [], allThreadData: [] };

  const usersData = {
    get: async (id) => ({ userID: id, name: "Tester", money: 50, exp: 1 }),
    set: async () => {},
    create: async (id) => ({ userID: id, name: "Tester" })
  };
  const threadsData = {
    get: async (id) => ({ threadID: id, data: {} }),
    set: async () => {},
    create: async (id) => ({ threadID: id, data: {} })
  };
  const deps = {
    rootDir: root,
    indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    storeApiBase: "",
    storeRawBase: "",
    loadCtx: {
      log: logStub,
      configCommands: global.GoatBot.configCommands,
      api: {},
      usersData,
      threadsData,
      getLang: (k) => k
    }
  };
  const prevCwd = process.cwd();
  process.chdir(root);
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, deps, usersData, threadsData };
}

function entry(name, rawCode, extra = {}) {
  return { name, kind: "command", framework: "goat", rawCode, ...extra };
}

async function dispatch(word, fx, args = []) {
  const G = global.GoatBot;
  const command = G.commands.get(word) || G.commands.get(G.aliases.get(word));
  assert.ok(command, `dispatch: "${word}" resolves to a command`);
  const replies = [];
  await command.onStart({
    args,
    event: { threadID: "t1", senderID: "u1", messageID: "m1", body: `_${word}` },
    message: { reply: async (text) => { replies.push(String(text)); return { messageID: "r1" }; } },
    api: {},
    role: 2,
    commandName: command.config.name,
    prefix: "_",
    usersData: fx.usersData,
    threadsData: fx.threadsData,
    getLang: () => ""
  });
  return replies;
}

test("standard shape, mixed-case name/aliases, all hooks registered", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "HelloStore", aliases: ["HS", "hello2"], author: "A", version: "1.0",
      category: "Fun", role: 0, countDown: 3, description: { en: "hi" }, guide: { en: "{pn}" } },
    onStart: async ({ message }) => message.reply("hello-ok"),
    onChat: async () => {},
    onFirstChat: async () => {},
    onAnyEvent: async () => {},
    onReply: async ({ message }) => message.reply("reply-ok"),
    onReaction: async ({ message }) => message.reply("react-ok")
  };`;
  const done = await core.installEntry(entry("hellostore", code), fx.deps);
  assert.equal(done.hotLoaded, true);
  const G = global.GoatBot;
  assert.ok(G.commands.has("hellostore"), "registered under lowercase name");
  assert.equal(G.aliases.get("hs"), "hellostore");
  assert.deepEqual(await dispatch("hellostore", fx), ["hello-ok"]);
  assert.deepEqual(await dispatch("hs", fx), ["hello-ok"], "alias dispatch works immediately");
  assert.ok(G.onChat.includes("hellostore"));
  assert.ok(G.onAnyEvent.includes("hellostore"));
  assert.deepEqual(G.onFirstChat.map((i) => i.commandName), ["hellostore"]);
  assert.equal(typeof G.commands.get("hellostore").onReply, "function");
  assert.equal(typeof G.commands.get("hellostore").onReaction, "function");
  assert.equal(G.commands.get("hellostore").config.category, "fun");
});

test("split exports, no category, string aliases/guide/description, role+countDown strings", async (t) => {
  const fx = fixture(t);
  const code = `
    exports.config = { name: "splitcmd", aliases: "sp split2", author: "B",
      role: "1", countDown: "5", description: "split desc", guide: "{pn} go" };
    exports.onStart = async ({ message }) => message.reply("split-ok");
  `;
  const done = await core.installEntry(entry("splitcmd", code), fx.deps);
  assert.equal(done.hotLoaded, true);
  const cmd = global.GoatBot.commands.get("splitcmd");
  assert.equal(cmd.config.category, "utility", "missing category defaults, not a load failure");
  assert.deepEqual(cmd.config.aliases, ["sp", "split2"]);
  assert.equal(cmd.config.role, 1);
  assert.equal(cmd.config.countDown, 5);
  assert.deepEqual(cmd.config.description, { en: "split desc" });
  assert.deepEqual(cmd.config.guide, { en: "{pn} go" });
  assert.deepEqual(await dispatch("sp", fx), ["split-ok"]);
});

test("run/handle* shape (Mirai/old Goat): credits, hasPermission, cooldowns, usages", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "miraicmd", credits: "Old Dev", hasPermission: 2, cooldowns: 7,
      commandCategory: "tools", usages: "{pn} x", description: "old" },
    run: async ({ message, Users, event }) => {
      const name = await Users.getNameUser(event.senderID);
      return message.reply("run-ok " + name);
    },
    handleReply: async ({ message, handleReply }) => message.reply("hr:" + handleReply.type),
    handleReaction: async ({ message }) => message.reply("hreact-ok"),
    handleEvent: async () => {}
  };`;
  const done = await core.installEntry(entry("miraicmd", code, { framework: "mirai" }), fx.deps);
  assert.equal(done.hotLoaded, true, "mirai shape installs instead of being refused");
  const cmd = global.GoatBot.commands.get("miraicmd");
  assert.equal(cmd.config.author, "Old Dev");
  assert.equal(cmd.config.role, 2);
  assert.equal(cmd.config.countDown, 7);
  assert.equal(cmd.config.category, "tools");
  assert.deepEqual(cmd.config.guide, { en: "{pn} x" });
  assert.deepEqual(await dispatch("miraicmd", fx), ["run-ok Tester"], "run adapted with Users ctx");
  assert.ok(global.GoatBot.onChat.includes("miraicmd"), "handleEvent -> onChat hook");
  const replies = [];
  await cmd.onReply({
    Reply: { type: "pick" },
    event: { threadID: "t1", senderID: "u1" },
    message: { reply: async (x) => replies.push(String(x)) },
    usersData: fx.usersData, threadsData: fx.threadsData
  });
  assert.deepEqual(replies, ["hr:pick"], "handleReply -> onReply with handleReply ctx");
  assert.equal(typeof cmd.onReaction, "function");
});

test("top-level config fields + missing config.name falls back to entry name", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    author: "Top", category: "fun",
    run: async ({ message }) => message.reply("top-ok")
  };`;
  const done = await core.installEntry(entry("fallbackcmd", code), fx.deps);
  assert.equal(done.name, "fallbackcmd");
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(await dispatch("fallbackcmd", fx), ["top-ok"]);
});

test("role object variant normalized", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "rolecmd", author: "A", category: "fun", role: { onStart: "2", onReply: 0 } },
    onStart: async ({ message }) => message.reply("role-ok"),
    onReply: async () => {}
  };`;
  await core.installEntry(entry("rolecmd", code), fx.deps);
  assert.deepEqual(global.GoatBot.commands.get("rolecmd").config.role, { onStart: 2, onReply: 0 });
  assert.deepEqual(await dispatch("rolecmd", fx), ["role-ok"]);
});

function npmMock(calls) {
  return async (args, opts) => {
    calls.push({ args, opts });
    assert.ok(args.includes("--ignore-scripts"), "npm install ignores lifecycle scripts");
    assert.ok(args.includes("--no-save"));
    for (const pkg of args.filter((a) => !a.startsWith("-") && a !== "install")) {
      const dir = path.join(opts.cwd, "node_modules", ...pkg.split("/"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkg, version: "1.0.0", main: "index.js" }));
      fs.writeFileSync(path.join(dir, "index.js"), `module.exports = () => "${pkg}-ok";`);
    }
  };
}

test("declared dependency auto-installs bounded, then command works", async (t) => {
  const fx = fixture(t);
  const calls = [];
  const code = `
    const dep = require("zk-fake-dep");
    module.exports = {
      config: { name: "depcmd", author: "A", category: "fun", dependencies: { "zk-fake-dep": "1.0.0" } },
      onStart: async ({ message }) => message.reply(dep())
    };`;
  const done = await core.installEntry(entry("depcmd", code), { ...fx.deps, npmExecImpl: npmMock(calls) });
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(done.installedPackages, ["zk-fake-dep"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(await dispatch("depcmd", fx), ["zk-fake-dep-ok"]);
});

test("undeclared require installs on require failure and retries load", async (t) => {
  const fx = fixture(t);
  const calls = [];
  const code = `
    const dep = require("zk-fake-dep2");
    module.exports = {
      config: { name: "depcmd2", author: "A", category: "fun" },
      onStart: async ({ message }) => message.reply(dep())
    };`;
  const done = await core.installEntry(entry("depcmd2", code), { ...fx.deps, npmExecImpl: npmMock(calls) });
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(done.installedPackages, ["zk-fake-dep2"]);
  assert.deepEqual(await dispatch("depcmd2", fx), ["zk-fake-dep2-ok"]);
});

test("optional try/catch require does not force a package install", async (t) => {
  const fx = fixture(t);
  const code = `
    let opt = null;
    try { opt = require("zk-optional-nope"); } catch (_) {}
    module.exports = {
      config: { name: "optcmd", author: "A", category: "fun" },
      onStart: async ({ message }) => message.reply(opt ? "with" : "without")
    };`;
  const done = await core.installEntry(entry("optcmd", code), {
    ...fx.deps,
    npmExecImpl: async () => { throw new Error("npm must not run for optional require"); }
  });
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(done.installedPackages, []);
  assert.deepEqual(await dispatch("optcmd", fx), ["without"]);
});

test("scan blocks invalid/blocked package specifiers and too many deps", async (t) => {
  const fx = fixture(t);
  const wrap = (body, extra = "") =>
    `module.exports = { config: { name: "badpkg", author: "A", category: "fun" ${extra} }, onStart: async () => { ${body} } };`;
  for (const code of [
    wrap(`require("foo;rm -rf /");`),
    wrap(`require("neokex-fca");`),
    wrap("", `, dependencies: { a1: "1", a2: "1", a3: "1", a4: "1", a5: "1", a6: "1", a7: "1" }`)
  ]) {
    const scan = core.scanCode(code, fx.deps);
    assert.equal(scan.ok, false, scan.reasons.join("; "));
  }
  await assert.rejects(
    core.installEntry(entry("badpkg", wrap(`require("neokex-fca");`)), fx.deps),
    (err) => err.code === "ZK_STORE_BLOCKED"
  );
  assert.equal(fs.existsSync(path.join(fx.deps.cmdsDir, "badpkg.js")), false);
});

test("broken files: syntax error, top-level throw, onLoad throw — nothing registered, no crash", async (t) => {
  const fx = fixture(t);
  const cases = [
    ["brokensyntax", "module.exports = { config: { name: \"brokensyntax\" }, onStart: async () => {"],
    ["brokentop", `throw new Error("top boom");
      module.exports = { config: { name: "brokentop", author: "A", category: "fun" }, onStart: async () => {} };`],
    ["brokenload", `module.exports = {
      config: { name: "brokenload", author: "A", category: "fun", aliases: ["bl"] },
      onLoad: () => { throw new Error("onLoad boom"); },
      onStart: async () => {}, onChat: async () => {} };`],
    ["nohandler", `module.exports = { config: { name: "nohandler", author: "A", category: "fun" } };`]
  ];
  for (const [name, code] of cases) {
    await assert.rejects(core.installEntry(entry(name, code), fx.deps), (err) => Boolean(err.code), name);
    assert.equal(fs.existsSync(path.join(fx.deps.cmdsDir, `${name}.js`)), false, `${name}: file rolled back`);
    assert.equal(global.GoatBot.commands.has(name), false, `${name}: not registered`);
    assert.equal(core.loadInstalled(fx.deps).installed[name], undefined, `${name}: no registry row`);
  }
  assert.equal(global.GoatBot.aliases.has("bl"), false, "failed onLoad leaves no alias");
  assert.equal(global.GoatBot.onChat.includes("brokenload"), false);
});

test("async onLoad rejection does not crash or unregister the command", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "asyncload", author: "A", category: "fun" },
    onLoad: async () => { throw new Error("async boom"); },
    onStart: async ({ message }) => message.reply("async-ok")
  };`;
  const done = await core.installEntry(entry("asyncload", code), fx.deps);
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(await dispatch("asyncload", fx), ["async-ok"]);
  await new Promise((r) => setImmediate(r)); // rejection handled, process alive
});

test("duplicate built-in name shadows; alias collision drops alias, command works", async (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.deps.cmdsDir, "tiktok.js"),
    `module.exports = { config: { name: "tiktok", aliases: ["tt"], author: "ZK", category: "media" }, onStart: async () => {} };`);
  const shadow = await core.installEntry(entry("tiktok",
    `module.exports = { config: { name: "tiktok", author: "X", category: "fun" },
       onStart: async ({ message }) => message.reply("store-tiktok") };`), fx.deps);
  assert.equal(shadow.shadowsBuiltin, true);
  assert.deepEqual(await dispatch("tiktok", fx), ["store-tiktok"]);
  const done = await core.installEntry(entry("newcmd",
    `module.exports = { config: { name: "newcmd", aliases: ["tt", "mine", "mine"], author: "X", category: "fun" },
       onStart: async ({ message }) => message.reply("new-ok") };`), fx.deps);
  assert.equal(done.hotLoaded, true);
  assert.deepEqual(done.droppedAliases, ["tt"]);
  assert.equal(global.GoatBot.aliases.has("tt"), false, "built-in alias not stolen");
  assert.deepEqual(await dispatch("mine", fx), ["new-ok"]);
  assert.deepEqual(await dispatch("newcmd", fx), ["new-ok"]);
});

test("reinstall replaces without duplicate hooks; broken reinstall keeps old version working", async (t) => {
  const fx = fixture(t);
  const v1 = `module.exports = {
    config: { name: "recmd", aliases: ["re"], author: "A", version: "1.0", category: "fun" },
    onStart: async ({ message }) => message.reply("v1"),
    onChat: async () => {}, onFirstChat: async () => {}, onAnyEvent: async () => {}
  };`;
  const v2 = v1.replace('"1.0"', '"2.0"').replace('"v1"', '"v2"');
  await core.installEntry(entry("recmd", v1), fx.deps);
  const done2 = await core.installEntry(entry("recmd", v2), fx.deps);
  assert.equal(done2.replaced, true);
  assert.deepEqual(await dispatch("recmd", fx), ["v2"]);
  const G = global.GoatBot;
  assert.deepEqual(G.onChat.filter((n) => n === "recmd"), ["recmd"], "no duplicate onChat");
  assert.deepEqual(G.onAnyEvent.filter((n) => n === "recmd"), ["recmd"]);
  assert.deepEqual(G.onFirstChat.map((i) => i.commandName), ["recmd"], "no duplicate onFirstChat");

  const broken = `throw new Error("v3 boom");
    module.exports = { config: { name: "recmd", author: "A", version: "3.0", category: "fun" }, onStart: async () => {} };`;
  await assert.rejects(core.installEntry(entry("recmd", broken), fx.deps),
    (err) => err.code === "ZK_STORE_LOAD_FAILED");
  assert.equal(fs.readFileSync(path.join(fx.deps.cmdsDir, "recmd.js"), "utf8"), v2, "old file restored");
  assert.deepEqual(await dispatch("recmd", fx), ["v2"], "old version still works");
  assert.equal(core.loadInstalled(fx.deps).installed.recmd.version, "2.0");
});

test("reinstall under a new config name removes the old registration", async (t) => {
  const fx = fixture(t);
  const mk = (name) => `module.exports = {
    config: { name: "${name}", aliases: ["${name}al"], author: "A", category: "fun" },
    onStart: async ({ message }) => message.reply("${name}-ok"), onChat: async () => {}
  };`;
  await core.installEntry(entry("firstcmd", mk("firstcmd"), { id: "77" }), fx.deps);
  await core.installEntry(entry("secondcmd", mk("secondcmd"), { id: "77" }), fx.deps);
  const G = global.GoatBot;
  assert.equal(G.commands.has("firstcmd"), false, "old name gone");
  assert.equal(G.aliases.has("firstcmdal"), false);
  assert.equal(G.onChat.includes("firstcmd"), false);
  assert.equal(fs.existsSync(path.join(fx.deps.cmdsDir, "firstcmd.js")), false);
  assert.deepEqual(await dispatch("secondcmd", fx), ["secondcmd-ok"]);
  assert.equal(core.loadInstalled(fx.deps).installed.firstcmd, undefined);
});

test("uninstall purges registration + pending flows; reinstall works after", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "gone", aliases: ["gn"], author: "A", category: "fun" },
    onStart: async ({ message }) => message.reply("gone-ok"),
    onChat: async () => {}, onReply: async () => {}
  };`;
  await core.installEntry(entry("gone", code), fx.deps);
  global.GoatBot.onReply.set("m9", { commandName: "gone", messageID: "m9" });
  const removed = core.removeInstalled("gone", fx.deps);
  assert.equal(removed.unloaded, true);
  const G = global.GoatBot;
  assert.equal(G.commands.has("gone"), false);
  assert.equal(G.aliases.has("gn"), false);
  assert.equal(G.onChat.includes("gone"), false);
  assert.equal(G.onReply.has("m9"), false, "pending reply purged");
  assert.equal(fs.existsSync(path.join(fx.deps.cmdsDir, "gone.js")), false);
  assert.ok(!G.configCommands.commandUnload.includes("gone.js"), "not left on unload list");
  assert.throws(() => core.removeInstalled("gone", fx.deps), /not store-installed/);

  const done = await core.installEntry(entry("gone", code), fx.deps);
  assert.equal(done.hotLoaded, true, "reinstall after uninstall hot-loads");
  assert.deepEqual(await dispatch("gn", fx), ["gone-ok"]);
});

test("event kind installs into events with onEvent hook", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "welcomestore", author: "A", category: "events" },
    onStart: async () => {},
    onEvent: async () => {}
  };`;
  const done = await core.installEntry(
    { name: "welcomestore", kind: "event", framework: "goat", rawCode: code }, fx.deps);
  assert.equal(done.hotLoaded, true);
  assert.ok(global.GoatBot.eventCommands.has("welcomestore"));
  assert.ok(global.GoatBot.onEvent.includes("welcomestore"));
  assert.ok(fs.existsSync(path.join(fx.deps.eventsDir, "welcomestore.js")));
  const removed = core.removeInstalled("welcomestore", { ...fx.deps, kind: "event" });
  assert.equal(removed.unloaded, true);
  assert.equal(global.GoatBot.eventCommands.has("welcomestore"), false);
  assert.equal(global.GoatBot.onEvent.includes("welcomestore"), false);
});

test("concurrent installs of the same entry serialize, one registration", async (t) => {
  const fx = fixture(t);
  const code = `module.exports = {
    config: { name: "racecmd", author: "A", category: "fun" },
    onStart: async ({ message }) => message.reply("race-ok"), onChat: async () => {}
  };`;
  const [a, b] = await Promise.all([
    core.installEntry(entry("racecmd", code), fx.deps),
    core.installEntry(entry("racecmd", code), fx.deps)
  ]);
  assert.equal(a.hotLoaded, true);
  assert.equal(b.hotLoaded, true);
  assert.deepEqual(global.GoatBot.onChat.filter((n) => n === "racecmd"), ["racecmd"]);
  assert.deepEqual(await dispatch("racecmd", fx), ["race-ok"]);
});

test("installed shapes survive the boot loader (restart)", async (t) => {
  const fx = fixture(t);
  // Built-in occupying alias "tt".
  fs.writeFileSync(path.join(fx.deps.cmdsDir, "tiktok.js"),
    `module.exports = { config: { name: "tiktok", aliases: ["tt"], author: "ZK", category: "media" }, onStart: async () => {} };`);
  await core.installEntry(entry("splitcmd", `
    exports.config = { name: "SplitCmd", aliases: "tt sp", author: "B", role: "1" };
    exports.onStart = async ({ message }) => message.reply("split-ok");
    exports.onChat = "not-a-function";
  `), fx.deps);
  await core.installEntry(entry("miraicmd", `module.exports = {
    config: { name: "miraicmd", credits: "Old", hasPermission: 0, cooldowns: 2 },
    run: async ({ message }) => message.reply("run-ok"),
    handleEvent: async () => {}
  };`, { framework: "mirai" }), fx.deps);

  // Simulate restart: fresh registries, boot loader over
  // the same files. Prewarm is network-y: stub it.
  const prewarmPath = require.resolve(path.join(FORK, "bot/login/zkPrewarm.js"));
  const prevPrewarm = require.cache[prewarmPath];
  require.cache[prewarmPath] = { exports: { prewarm: () => {} } };
  global.GoatBot.commands = new Map();
  global.GoatBot.eventCommands = new Map();
  global.GoatBot.aliases = new Map();
  global.GoatBot.onChat = []; global.GoatBot.onFirstChat = [];
  global.GoatBot.onEvent = []; global.GoatBot.onAnyEvent = [];
  global.GoatBot.commandFilesPath = []; global.GoatBot.eventCommandsFilesPath = [];
  for (const f of ["splitcmd.js", "miraicmd.js", "tiktok.js"]) {
    try { delete require.cache[require.resolve(path.join(fx.deps.cmdsDir, f))]; } catch (_) {}
  }
  const bootPath = require.resolve(path.join(FORK, "bot/login/loadScripts.js"));
  delete require.cache[bootPath];
  const bootLoad = require(bootPath);
  const realLog = console.log;
  console.log = () => {};
  try {
    await bootLoad({}, null, null, null, null, {}, {}, null,
      { get: async () => [] }, () => "line");
  } finally {
    console.log = realLog;
    if (prevPrewarm) require.cache[prewarmPath] = prevPrewarm;
    else delete require.cache[prewarmPath];
    delete require.cache[bootPath];
  }
  const G = global.GoatBot;
  assert.ok(G.commands.has("splitcmd"), "split/no-category/string-alias shape loads at boot");
  assert.equal(G.aliases.get("sp"), "splitcmd");
  assert.equal(G.aliases.get("tt"), "tiktok", "colliding alias dropped for store file, built-in keeps it");
  assert.equal(G.commands.get("splitcmd").config.category, "utility");
  assert.equal(G.onChat.includes("splitcmd"), false, "bad hook dropped for store file");
  assert.ok(G.commands.has("miraicmd"), "run shape loads at boot");
  assert.ok(G.onChat.includes("miraicmd"), "handleEvent hook registered at boot");
  assert.deepEqual(await dispatch("splitcmd", fx), ["split-ok"]);
  assert.deepEqual(await dispatch("miraicmd", fx), ["run-ok"]);
});

test("goatstore command: install success ⏳->✅, failure ❌ only with no error text", async (t) => {
  const fx = fixture(t);
  const good = `module.exports = {
    config: { name: "cmdok", author: "A", version: "1.0", category: "fun" },
    onStart: async ({ message }) => message.reply("cmdok-ok")
  };`;
  const broken = `module.exports = { config: { name: "cmdbad" }, onStart: async () => {`;
  fs.writeFileSync(fx.deps.indexPath, JSON.stringify({
    version: 1,
    entries: [
      { name: "cmdok", author: "A", category: "fun", rawCode: good },
      { name: "cmdbad", author: "A", category: "fun", rawCode: broken }
    ]
  }));
  const mkCtx = (args) => {
    const replies = [];
    const reactions = [];
    return {
      replies, reactions, args, role: 2,
      event: { threadID: "t1", senderID: "admin1", messageID: "m1", body: "" },
      message: {
        reply: async (text) => { replies.push(String(text)); return { messageID: "r1" }; },
        reaction: async (emoji) => { reactions.push(emoji); }
      },
      api: {},
      ...fx.deps.loadCtx
    };
  };
  const okCtx = mkCtx(["install", "cmdok"]);
  await goatCmd._test.run(okCtx, fx.deps);
  assert.deepEqual(okCtx.reactions, ["⏳", "✅"]);
  assert.match(okCtx.replies[0], /Installed: cmdok/);
  assert.deepEqual(await dispatch("cmdok", fx), ["cmdok-ok"]);

  const badCtx = mkCtx(["install", "cmdbad"]);
  const realLog = console.log;
  console.log = () => {};
  try {
    await goatCmd._test.run(badCtx, fx.deps);
  } finally {
    console.log = realLog;
  }
  assert.deepEqual(badCtx.reactions, ["⏳", "❌"]);
  assert.deepEqual(badCtx.replies, [], "failure is ❌ only, no error text");
  assert.equal(global.GoatBot.commands.has("cmdbad"), false);
});

test("compat: ensurePackages bounds (count, invalid, blocked, timeout error shape)", async (t) => {
  const fx = fixture(t);
  await assert.rejects(
    compat.ensurePackages(["a1", "a2", "a3", "a4", "a5", "a6", "a7"], { rootDir: fx.root, npmExecImpl: async () => {} }),
    (err) => err.code === "ZK_NPM_TOO_MANY"
  );
  await assert.rejects(
    compat.ensurePackages(["foo;rm"], { rootDir: fx.root, npmExecImpl: async () => {} }),
    (err) => err.code === "ZK_NPM_INVALID"
  );
  await assert.rejects(
    compat.ensurePackages(["neokex-fca"], { rootDir: fx.root, npmExecImpl: async () => {} }),
    (err) => err.code === "ZK_NPM_BLOCKED"
  );
  const calls = [];
  const done = await compat.ensurePackages(["zk-fake-dep"], { rootDir: fx.root, npmExecImpl: npmMock(calls) });
  assert.deepEqual(done.installed, ["zk-fake-dep"]);
  assert.ok(calls[0].opts.timeoutMs > 0, "npm exec carries a timeout");
});

test("legacy globals + client.handleReply registration shape loads", async (t) => {
  const fx = fixture(t);
  delete global.config;
  delete global.data;
  const code = `
    const prefix = global.config.PREFIX;
    module.exports = {
      config: { name: "legacycmd", author: "A", category: "fun" },
      run: async ({ api, event }) => {
        api.sendMessage("pick " + prefix, event.threadID, (err, info) => {
          global.client.handleReply.push({ name: "legacycmd", messageID: info.messageID, author: event.senderID, type: "pick" });
        });
      },
      handleReply: async ({ message, handleReply }) => message.reply("legacy:" + handleReply.type)
    };`;
  const done = await core.installEntry(entry("legacycmd", code, { framework: "mirai" }), fx.deps);
  assert.equal(done.hotLoaded, true, "top-level global.config read does not kill load");
  assert.ok(Array.isArray(global.client.handleReply), "handleReply array shimmed");
  const cmd = global.GoatBot.commands.get("legacycmd");
  let sent = null;
  await cmd.onStart({
    args: [],
    event: { threadID: "t1", senderID: "u1", messageID: "m1" },
    message: { reply: async () => ({ messageID: "r1" }) },
    api: { sendMessage: (text, threadID, cb) => { sent = text; cb(null, { messageID: "sent1" }); } },
    role: 0, commandName: "legacycmd", prefix: "_",
    usersData: fx.usersData, threadsData: fx.threadsData, getLang: () => ""
  });
  assert.match(sent, /pick/);
  assert.equal(global.client.handleReply.length, 1, "flow registered in legacy array for handler bridge");
  assert.equal(global.client.handleReply[0].name, "legacycmd");
});
