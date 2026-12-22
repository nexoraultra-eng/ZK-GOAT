"use strict";
/**
 * ZK Bot v3.4.5 batch A — handler + loader fixes.
 * 1. onReaction lookup/delete raw+String(+numeric) keys;
 *    Reply.delete deletes the reply TARGET, not the reply.
 * 2. Reaction refreshInfo only for angry/registered, TTL'd.
 * 3. countDown stamped at acceptance (also on throw).
 * 4. getRoleConfig clones object role (no mutation leak).
 * 5. handlerAction catches async sub-handlers, excludes
 *    message_unsend, registered-reply+prefixed body runs
 *    onReply only (no onStart/onChat double-run).
 * 6. onChat banned/onlyAdmin gate before direct-work onChat;
 *    onAnyEvent/handlerEvent/onEvent whitelist gate.
 * 7. loadScripts: setalias duplicate log+skip, lowercase
 *    name/alias normalization + normalized duplicate check,
 *    rollback on onLoad throw, hook type validation,
 *    idempotent registration (relogin dedupe).
 * Plus handlerCheckData: existing thread must not skip
 * user-row creation.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const tick = () => new Promise((r) => setImmediate(r));
async function flush() { await tick(); await tick(); }

function fakeMessage() {
  const m = { replies: [], reactions: [], unsent: [] };
  m.reply = async (body) => { m.replies.push(String(body)); return { messageID: `sent-${m.replies.length}` }; };
  m.send = m.reply;
  m.reaction = async (emoji, id) => { m.reactions.push([emoji, id]); };
  m.unsend = async (id) => { m.unsent.push(id); };
  return m;
}

const mkThread = (threadID, over = {}) => ({
  threadID, adminIDs: ["tadmin"], data: {}, settings: {},
  banned: { status: false }, ...over
});
const mkUser = (userID, over = {}) => ({
  userID, name: `U-${userID}`, banned: { status: false }, ...over
});

/**
 * Install fresh globals + a fresh handlerEvents factory.
 * opts: { wlOn, commands: {name: cmd}, onChat: [], onEvent: [],
 *         onAnyEvent: [], eventCommands: {name: cmd},
 *         threads: [rows], users: [rows] }
 */
function setup(opts = {}) {
  const calls = { refreshInfo: 0, logErr: [] };
  const wlStore = [{ key: "zkWhitelist", data: { enabled: !!opts.wlOn } }];
  const threads = opts.threads || [mkThread("t1")];
  const users = opts.users || [mkUser("u0"), mkUser("tadmin"), mkUser("botadmin")];
  const commands = new Map(Object.entries(opts.commands || {}));

  global.GoatBot = {
    config: {
      prefix: "_", adminBot: ["botadmin"], language: "en",
      hideNotiMessage: {},
      adminOnly: { enable: false, ignoreCommand: [] },
      database: { autoRefreshThreadInfoFirstTime: false }
    },
    configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
    commands,
    aliases: new Map(),
    onChat: opts.onChat || [],
    onFirstChat: [],
    onEvent: opts.onEvent || [],
    onAnyEvent: opts.onAnyEvent || [],
    onReply: new Map(),
    onReaction: new Map(),
    eventCommands: new Map(Object.entries(opts.eventCommands || {}))
  };
  global.utils = {
    getPrefix: () => "_",
    removeHomeDir: (s) => s,
    log: { info: () => {}, err: (...a) => calls.logErr.push(a) },
    getTime: () => "01/01/2026 00:00:00",
    isNumber: (v) => typeof v === "number",
    getText: () => "txt",
    message: (api, event) => event.__message
  };
  global.client = { countDown: {}, database: { creatingThreadData: [], creatingUserData: [] } };
  global.db = {
    allThreadData: threads,
    allUserData: users,
    receivedTheFirstMessage: {},
    allGlobalData: wlStore
  };
  global.temp = { createThreadDataError: [] };

  const api = {
    getCurrentUserID: () => "bot1",
    getMessage: async (tid, mid) => ({ senderID: "someone", messageID: mid })
  };
  const usersData = { create: async (id) => mkUser(id) };
  const threadsData = {
    create: async (id) => mkThread(id),
    refreshInfo: async (id) => {
      calls.refreshInfo++;
      return threads.find((t) => String(t.threadID) === String(id)) || mkThread(id);
    }
  };
  const globalData = {
    get: async () => ({}),
    set: async () => {}
  };

  // Fresh module instances so captured globals + the
  // reaction-refresh TTL cache start clean per setup.
  for (const rel of ["bot/handler/handlerEvents.js", "bot/handler/handlerAction.js", "bot/handler/handlerCheckData.js"])
    delete require.cache[require.resolve(path.join(FORK, rel))];
  const handlerEventsFactory = require(path.join(FORK, "bot/handler/handlerEvents.js"));
  const handler = handlerEventsFactory(api, null, null, null, null, usersData, threadsData, null, globalData);

  return { handler, calls, wlStore, threads, users, api, usersData, threadsData, globalData };
}

const msgEvent = (over = {}) => ({
  type: "message", body: "_ping", messageID: "e1",
  threadID: "t1", senderID: "u0", isGroup: true, ...over
});

// ---------- 1. reaction / reply key handling ----------

test("onReaction: numeric registered key found from string target; delete removes both key types", async () => {
  let seen = 0;
  const reactcmd = {
    config: { name: "reactcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onReaction: async ({ Reaction }) => { seen++; Reaction.delete(); }
  };
  const { handler } = setup({ commands: { reactcmd } });
  const entry = { commandName: "reactcmd" };
  global.GoatBot.onReaction.set(12345, entry);
  global.GoatBot.onReaction.set("12345", entry);

  const h = await handler(msgEvent({
    type: "message_reaction", body: undefined, messageID: "12345",
    userID: "u0", senderID: "bot1", reaction: "❤️"
  }), fakeMessage());
  await h.onReaction();
  assert.equal(seen, 1);
  assert.equal(global.GoatBot.onReaction.has(12345), false);
  assert.equal(global.GoatBot.onReaction.has("12345"), false);
});

test("onReaction: string registered key found from numeric target; delete removes it", async () => {
  let seen = 0;
  const reactcmd = {
    config: { name: "reactcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onReaction: async ({ Reaction }) => { seen++; Reaction.delete(); }
  };
  const { handler } = setup({ commands: { reactcmd } });
  global.GoatBot.onReaction.set("999", { commandName: "reactcmd" });

  const h = await handler(msgEvent({
    type: "message_reaction", body: undefined, messageID: 999,
    userID: "u0", senderID: "bot1", reaction: "👍"
  }), fakeMessage());
  await h.onReaction();
  assert.equal(seen, 1);
  assert.equal(global.GoatBot.onReaction.size, 0);
});

test("onReply: Reply.delete deletes the reply TARGET entry (both key types), not the replying message", async () => {
  let seen = 0;
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async () => {},
    onReply: async ({ Reply }) => { seen++; Reply.delete(); }
  };
  const { handler } = setup({ commands: { ping } });
  const entry = { commandName: "ping" };
  global.GoatBot.onReply.set(555, entry);
  global.GoatBot.onReply.set("555", entry);
  global.GoatBot.onReply.set("reply-msg", { commandName: "ping" }); // decoy: the reply's own id

  const h = await handler(msgEvent({
    type: "message_reply", body: "1", messageID: "reply-msg",
    messageReply: { messageID: "555", senderID: "bot1" }
  }), fakeMessage());
  await h.onReply();
  assert.equal(seen, 1);
  assert.equal(global.GoatBot.onReply.has(555), false);
  assert.equal(global.GoatBot.onReply.has("555"), false);
  assert.equal(global.GoatBot.onReply.has("reply-msg"), true, "replying message entry untouched");
});

// ---------- 2. reaction refreshInfo gating + TTL ----------

test("onReaction: refreshInfo only for angry/registered reactions, once per thread per TTL", async () => {
  let reacted = 0;
  const reactcmd = {
    config: { name: "reactcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onReaction: async () => { reacted++; }
  };
  const threads = ["t-plain", "t-angry", "t-reg"].map((id) => mkThread(id, { adminIDs: [] }));
  const { handler, calls } = setup({ commands: { reactcmd }, threads });
  const react = async (threadID, over = {}) => {
    const h = await handler(msgEvent({
      type: "message_reaction", body: undefined, threadID,
      messageID: "m1", userID: "u0", senderID: "someone", reaction: "❤️", ...over
    }), fakeMessage());
    await h.onReaction();
  };

  // Plain member reaction, nothing registered: no Facebook call.
  await react("t-plain");
  await react("t-plain", { reaction: "👍" });
  assert.equal(calls.refreshInfo, 0);

  // Angry: refresh once, then TTL blocks repeats in that thread.
  await react("t-angry", { reaction: "😡" });
  assert.equal(calls.refreshInfo, 1);
  await react("t-angry", { reaction: "😡" });
  assert.equal(calls.refreshInfo, 1, "TTL: no second refresh in same thread");

  // Registered reaction flow: refresh allowed (own thread), TTL'd.
  global.GoatBot.onReaction.set("m1", { commandName: "reactcmd" });
  await react("t-reg");
  assert.equal(reacted, 1);
  assert.equal(calls.refreshInfo, 2);
  await react("t-reg");
  assert.equal(reacted, 2);
  assert.equal(calls.refreshInfo, 2, "TTL: registered repeat does not refresh again");
});

// ---------- 3. countDown stamp at acceptance ----------

test("onStart: countDown stamped before run and kept on throw", async () => {
  let runs = 0;
  let stampDuringRun;
  const boom = {
    config: { name: "boom", role: 0, countDown: 60 },
    onStart: async () => {
      runs++;
      stampDuringRun = global.client.countDown.boom && global.client.countDown.boom.u0;
      throw new Error("kaboom");
    }
  };
  const { handler } = setup({ commands: { boom } });

  const m1 = fakeMessage();
  const h1 = await handler(msgEvent({ body: "_boom" }), m1);
  await h1.onStart();
  assert.equal(runs, 1);
  assert.equal(typeof stampDuringRun, "number", "cooldown stamped before the command ran");
  assert.equal(global.client.countDown.boom.u0, stampDuringRun, "stamp kept after throw");

  // Immediate retry is cooled down, command does not run again.
  const m2 = fakeMessage();
  const h2 = await handler(msgEvent({ body: "_boom", messageID: "e2" }), m2);
  await h2.onStart();
  assert.equal(runs, 1);
  assert.equal(m2.replies.length, 1, "waiting-for-command notice");
});

// ---------- 4. getRoleConfig clone ----------

test("getRoleConfig: object role cloned per call; thread setRole/defaults never mutate config", async () => {
  let runs = 0;
  const rolecmd = {
    config: { name: "rolecmd", role: { onStart: 0, onChat: 2 }, countDown: 0 },
    onStart: async () => { runs++; }
  };
  const partial = {
    config: { name: "partial", role: { onChat: 1 }, countDown: 0 },
    onStart: async () => { runs++; }
  };
  const thread = mkThread("t1", { data: { setRole: { rolecmd: 1 } } });
  const { handler } = setup({ commands: { rolecmd, partial }, threads: [thread] });

  // Thread setRole raises onStart to 1: member blocked.
  const h1 = await handler(msgEvent({ body: "_rolecmd" }), fakeMessage());
  await h1.onStart();
  assert.equal(runs, 0);
  assert.deepEqual(rolecmd.config.role, { onStart: 0, onChat: 2 }, "config.role untouched");

  // Without setRole the same member runs it (no leak from call 1).
  thread.data = {};
  const h2 = await handler(msgEvent({ body: "_rolecmd", messageID: "e2" }), fakeMessage());
  await h2.onStart();
  assert.equal(runs, 1);
  assert.deepEqual(rolecmd.config.role, { onStart: 0, onChat: 2 });

  // Missing onStart defaults to 0 on the clone only.
  const h3 = await handler(msgEvent({ body: "_partial", messageID: "e3" }), fakeMessage());
  await h3.onStart();
  assert.equal(runs, 2);
  assert.deepEqual(partial.config.role, { onChat: 1 }, "no onStart/onReaction/onReply written into config");
});

// ---------- 5. handlerAction sequencing / unsend / catch ----------

function setupAction(opts = {}) {
  const ctx = setup(opts);
  delete require.cache[require.resolve(path.join(FORK, "bot/handler/handlerAction.js"))];
  delete require.cache[require.resolve(path.join(FORK, "bot/handler/handlerCheckData.js"))];
  const factory = require(path.join(FORK, "bot/handler/handlerAction.js"));
  const dispatch = factory(ctx.api, null, null, null, null, ctx.usersData, ctx.threadsData, null, ctx.globalData);
  return { ...ctx, dispatch };
}

test("handlerAction: message_unsend excluded from onChat/onStart/onReply", async () => {
  const counts = { start: 0, chat: 0, reply: 0, any: 0 };
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async () => { counts.start++; },
    onReply: async () => { counts.reply++; }
  };
  const chatcmd = {
    config: { name: "chatcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onChat: async () => { counts.chat++; },
    onAnyEvent: async () => { counts.any++; }
  };
  const { dispatch } = setupAction({ commands: { ping, chatcmd }, onChat: ["chatcmd"], onAnyEvent: ["chatcmd"] });
  global.GoatBot.onReply.set("listmsg", { commandName: "ping" });

  await dispatch(msgEvent({
    type: "message_unsend", body: "_ping",
    messageReply: { messageID: "listmsg" }, __message: fakeMessage()
  }));
  await flush();
  assert.deepEqual(counts, { start: 0, chat: 0, reply: 0, any: 1 });
});

test("handlerAction: reply to registered list with prefixed body runs onReply only", async () => {
  const counts = { start: 0, chat: 0, reply: 0 };
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async () => { counts.start++; },
    onReply: async () => { counts.reply++; }
  };
  const chatcmd = {
    config: { name: "chatcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onChat: async () => { counts.chat++; }
  };
  const { dispatch } = setupAction({ commands: { ping, chatcmd }, onChat: ["chatcmd"] });
  global.GoatBot.onReply.set("listmsg", { commandName: "ping" });

  await dispatch(msgEvent({
    type: "message_reply", body: "_ping", messageID: "r1",
    messageReply: { messageID: "listmsg" }, __message: fakeMessage()
  }));
  await flush();
  assert.deepEqual(counts, { start: 0, chat: 0, reply: 1 }, "no double-run");

  // Plain number reply: onReply still owns it, onStart stays off.
  await dispatch(msgEvent({
    type: "message_reply", body: "1", messageID: "r2",
    messageReply: { messageID: "listmsg" }, __message: fakeMessage()
  }));
  await flush();
  assert.equal(counts.reply, 2);
  assert.equal(counts.start, 0);

  // Ordinary prefixed message (no registered reply): onStart runs.
  await dispatch(msgEvent({ body: "_ping", messageID: "r3", __message: fakeMessage() }));
  await flush();
  assert.equal(counts.start, 1);
});

test("handlerAction: async sub-handler rejections are caught, dispatch resolves", async () => {
  const thrower = {
    config: { name: "thrower", role: 0, countDown: 0 },
    onStart: async () => { throw new Error("start boom"); },
    onChat: async () => { throw new Error("chat boom"); },
    onAnyEvent: async () => { throw new Error("any boom"); },
    onEvent: async () => { throw new Error("event boom"); }
  };
  const evcmd = {
    config: { name: "evcmd", role: 0, countDown: 0 },
    onStart: async () => { throw new Error("handlerEvent boom"); }
  };
  const { dispatch, calls } = setupAction({
    commands: { thrower }, onChat: ["thrower"], onAnyEvent: ["thrower"],
    onEvent: ["thrower"], eventCommands: { evcmd }
  });

  await dispatch(msgEvent({ body: "_thrower", __message: fakeMessage() }));
  await dispatch(msgEvent({ type: "event", body: undefined, author: "u0", __message: fakeMessage() }));
  await flush();
  assert.ok(calls.logErr.length >= 2, "rejections logged, not unhandled");
});

// ---------- 6. onChat gate + WL event gates ----------

test("onChat: banned / onlyAdmin gate runs before direct-work onChat, silently", async () => {
  let runs = 0;
  const chatcmd = {
    config: { name: "chatcmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onChat: async () => { runs++; } // direct work, no returned handler
  };
  const thread = mkThread("t1");
  const bannedUser = mkUser("u0", { banned: { status: true, reason: "x", date: "y" } });
  const { handler } = setup({
    commands: { chatcmd }, onChat: ["chatcmd"],
    threads: [thread], users: [bannedUser, mkUser("tadmin"), mkUser("botadmin")]
  });
  const chat = async (over = {}) => {
    const m = fakeMessage();
    const h = await handler(msgEvent({ body: "hello", ...over }), m);
    await h.onChat();
    await flush();
    return m;
  };

  // Banned user: direct-work onChat never invoked, no reply spam.
  const m1 = await chat();
  assert.equal(runs, 0);
  assert.deepEqual(m1.replies, []);

  // Unbanned member: runs.
  bannedUser.banned = { status: false };
  await chat({ messageID: "e2" });
  assert.equal(runs, 1);

  // onlyAdminBox thread: member blocked, thread admin passes
  // (same gate semantics as onStart).
  thread.data = { onlyAdminBox: true };
  await chat({ messageID: "e3" });
  assert.equal(runs, 1);
  await chat({ messageID: "e4", senderID: "tadmin" });
  assert.equal(runs, 2);
  thread.data = {};

  // adminOnly mode: member blocked.
  global.GoatBot.config.adminOnly.enable = true;
  await chat({ messageID: "e5" });
  assert.equal(runs, 2);
  global.GoatBot.config.adminOnly.enable = false;
});

test("onAnyEvent/handlerEvent/onEvent: whitelist gate blocks non-admin only while WL on", async () => {
  const counts = { any: 0, handlerEvent: 0, onEvent: 0 };
  const anycmd = {
    config: { name: "anycmd", role: 0, countDown: 0 },
    onStart: async () => {},
    onAnyEvent: async () => { counts.any++; },
    onEvent: async () => { counts.onEvent++; }
  };
  const evcmd = {
    config: { name: "evcmd", role: 0, countDown: 0 },
    onStart: async () => { counts.handlerEvent++; }
  };
  const { handler, wlStore } = setup({
    wlOn: true, commands: { anycmd },
    onAnyEvent: ["anycmd"], onEvent: ["anycmd"], eventCommands: { evcmd }
  });
  const fireAll = async (senderID) => {
    const h = await handler(msgEvent({
      type: "event", body: undefined, author: senderID, senderID
    }), fakeMessage());
    await h.onAnyEvent();
    await h.handlerEvent();
    await h.onEvent();
    await flush();
  };

  await fireAll("u0"); // WL on, member: nothing (welcome-style handlers gated)
  assert.deepEqual(counts, { any: 0, handlerEvent: 0, onEvent: 0 });

  await fireAll("botadmin"); // WL on, bot admin: passes
  assert.deepEqual(counts, { any: 1, handlerEvent: 1, onEvent: 1 });

  wlStore[0].data.enabled = false;
  await fireAll("u0"); // WL off, member: welcome etc. work again
  assert.deepEqual(counts, { any: 2, handlerEvent: 2, onEvent: 2 });
});

// ---------- handlerCheckData ----------

test("handlerCheckData: existing thread does not skip user creation", async () => {
  const ctx = setup({ threads: [mkThread("t1")], users: [] });
  delete require.cache[require.resolve(path.join(FORK, "bot/handler/handlerCheckData.js"))];
  const handlerCheckData = require(path.join(FORK, "bot/handler/handlerCheckData.js"));
  const created = [];
  const usersData = { create: async (id) => { created.push(id); return mkUser(id); } };
  const threadsData = { create: async (id) => mkThread(id) };

  await handlerCheckData(usersData, threadsData, { threadID: "t1", senderID: "newuser" });
  assert.deepEqual(created, ["newuser"]);

  global.temp.createThreadDataError.push("t-bad");
  await handlerCheckData(usersData, threadsData, { threadID: "t-bad", senderID: "newuser2" });
  assert.deepEqual(created, ["newuser", "newuser2"]);
  assert.ok(ctx);
});

// ---------- 7. loadScripts ----------

test("loadScripts: setalias skip, normalization, rollback, hook validation, idempotent relogin", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zk-loader-"));
  const prevCwd = process.cwd();
  const seededCache = [];
  const seedCache = (rel, exports) => {
    const resolved = require.resolve(path.join(FORK, rel));
    seededCache.push([resolved, require.cache[resolved]]);
    require.cache[resolved] = { exports };
  };
  try {
    fs.mkdirSync(path.join(tmp, "scripts/cmds"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "scripts/events"), { recursive: true });
    const write = (rel, src) => fs.writeFileSync(path.join(tmp, rel), src);

    write("scripts/cmds/aaa.js", `module.exports = {
      config: { name: "Alpha", category: "test", aliases: ["AL", "Alpha2"] },
      onStart: async () => {}, onChat: async () => {},
      onFirstChat: async () => {}, onAnyEvent: async () => {}, onEvent: async () => {}
    };`);
    write("scripts/cmds/bbb.js", `module.exports = {
      config: { name: "beta", category: "test", aliases: ["al"] },
      onStart: async () => {}, onChat: async () => {}
    };`);
    write("scripts/cmds/ccc.js", `module.exports = {
      config: { name: "gamma", category: "test", aliases: ["g1"] },
      onStart: async () => {}, onChat: async () => {},
      onLoad: async () => { throw new Error("onLoad boom"); }
    };`);
    write("scripts/cmds/ddd.js", `module.exports = {
      config: { name: "delta", category: "test" },
      onStart: async () => {}, onChat: "not-a-function"
    };`);
    write("scripts/cmds/eee.js", `module.exports = {
      config: { name: "EPSILON", category: "test" }, onStart: async () => {}
    };`);
    write("scripts/cmds/fff.js", `module.exports = {
      config: { name: "epsilon", category: "test" }, onStart: async () => {}
    };`);
    write("scripts/events/welcome2.js", `module.exports = {
      config: { name: "Welcome2", category: "event" },
      onStart: async () => {}, onEvent: async () => {}
    };`);

    const logErrs = [];
    global.utils = {
      log: { info: () => {}, err: (...a) => logErrs.push(a.join(" ")) },
      loading: { info: () => {} },
      getText: () => "txt",
      colors: {
        hex: () => (s) => s, yellow: (s) => s, green: (s) => s, red: (s) => s
      },
      removeHomeDir: (s) => s
    };
    global.GoatBot = {
      config: {},
      configCommands: {
        commandUnload: [], commandEventUnload: [],
        envGlobal: {}, envCommands: {}, envEvents: {}
      },
      commands: new Map(), eventCommands: new Map(), aliases: new Map(),
      onChat: [], onFirstChat: [], onEvent: [], onAnyEvent: [],
      commandFilesPath: [], eventCommandsFilesPath: []
    };
    global.temp = { contentScripts: { cmds: {}, events: {} } };
    const globalData = {
      get: async (key) => key === "setalias" ? [
        { aliases: ["AL", "set1", "SET1"], commandName: "Alpha" },
        { aliases: ["set1"], commandName: "beta" },
        { aliases: "broken", commandName: "alpha" },
        null
      ] : []
    };

    // Isolate boot side-effects (network prewarm / store guard).
    seedCache("bot/login/zkPrewarm.js", { prewarm: () => {} });
    seedCache("scripts/cmds/assets/zkGoatStore.js", { bootIgnoreFiles: () => new Set() });
    delete require.cache[require.resolve(path.join(FORK, "bot/login/loadScripts.js"))];
    const loadScripts = require(path.join(FORK, "bot/login/loadScripts.js"));

    process.chdir(tmp);
    const realLog = console.log;
    console.log = () => {};
    try {
      // First load: duplicate setalias must not abort boot.
      await loadScripts({}, null, null, null, null, {}, {}, null, globalData, () => "line");
      // Relogin: loader runs again over the same registries.
      await loadScripts({}, null, null, null, null, {}, {}, null, globalData, () => "line");
    } finally {
      console.log = realLog;
    }

    const G = global.GoatBot;
    // Normalized registration.
    assert.ok(G.commands.has("alpha"), "Alpha registered as alpha");
    assert.equal(G.commands.get("alpha").config.name, "alpha");
    assert.deepEqual(G.commands.get("alpha").config.aliases, ["al", "alpha2"]);
    assert.equal(G.aliases.get("al"), "alpha");
    assert.equal(G.aliases.get("alpha2"), "alpha");
    assert.equal(G.aliases.get("set1"), "alpha", "first setalias wins, duplicates skipped");
    assert.ok(logErrs.some((l) => l.includes("SETALIAS")), "duplicate setalias logged");

    // Normalized duplicate alias (beta's "al") rejected.
    assert.equal(G.commands.has("beta"), false);
    // Normalized duplicate name: exactly one epsilon.
    assert.ok(G.commands.has("epsilon"));
    assert.equal([...G.commands.keys()].filter((k) => k === "epsilon").length, 1);
    // onLoad throw: aliases/hooks/map rolled back.
    assert.equal(G.commands.has("gamma"), false);
    assert.equal(G.aliases.has("g1"), false);
    assert.equal(G.onChat.includes("gamma"), false);
    // Hook type validation.
    assert.equal(G.commands.has("delta"), false);
    assert.equal(G.onChat.includes("delta"), false);
    // Event command normalized.
    assert.ok(G.eventCommands.has("welcome2"));

    // Idempotent relogin: no duplicated hook/file entries.
    assert.deepEqual(G.onChat, ["alpha"]);
    assert.deepEqual(G.onAnyEvent, ["alpha"]);
    assert.deepEqual(G.onFirstChat.map((i) => i.commandName), ["alpha"]);
    assert.deepEqual([...G.onEvent].sort(), ["alpha", "welcome2"]);
    const alphaPaths = G.commandFilesPath.filter((e) => e.commandName.includes("alpha"));
    assert.equal(alphaPaths.length, 1);
    assert.deepEqual(alphaPaths[0].commandName, ["alpha", "al", "alpha2"]);
  } finally {
    process.chdir(prevCwd);
    for (const [resolved, prev] of seededCache) {
      if (prev) require.cache[resolved] = prev;
      else delete require.cache[resolved];
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
