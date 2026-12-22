"use strict";

/**
 * ZK Bot v2.9.13 — whitelist (wl) + angry-react unsend tests.
 * Run: node --test tests/zk-wl-v2913.test.js
 *
 * Covers: zkWhitelist gate matrix + globalData persistence,
 * the _wl command (status / admin-only toggle), handler
 * integration (WL on silently blocks non-admin onStart /
 * onReply / onChat, admins pass, WL off allows everyone),
 * angry-react unsend (admin only, bot messages only,
 * registry + getMessage proof, dedupe), and _unsend role 0.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const zkWhitelist = require("../bot/handler/zkWhitelist.js");
const zkAngryUnsend = require("../bot/handler/zkAngryUnsend.js");
const wl = require("../scripts/cmds/wl.js");
const unsend = require("../scripts/cmds/unsend.js");

// ---------- fakes ----------

function fakeGlobalData(store) {
  return {
    get: async (key, path, defaultValue) => {
      let row = store.find((u) => u.key === key);
      if (!row) {
        if (defaultValue === undefined) return undefined;
        row = { key, data: structuredClone(defaultValue) };
        store.push(row);
      }
      if (path === "data") return structuredClone(row.data);
      return structuredClone(row);
    },
    set: async (key, value, path) => {
      const row = store.find((u) => u.key === key);
      if (!row) throw new Error("KEY_NOT_FOUND");
      if (path === "data") row.data = structuredClone(value);
      return structuredClone(row);
    }
  };
}

function fakeMessage() {
  const replies = [];
  const unsent = [];
  return {
    replies,
    unsent,
    reply: async (body, callback) => {
      replies.push(body);
      const info = { messageID: `r${replies.length}` };
      if (typeof callback === "function") callback(null, info);
      return info;
    },
    send: async (body, callback) => {
      replies.push(body);
      const info = { messageID: `s${replies.length}` };
      if (typeof callback === "function") callback(null, info);
      return info;
    },
    unsend: async (messageID) => { unsent.push(String(messageID)); },
    reaction: async () => {}
  };
}

// ---------- zkWhitelist unit ----------

test("whitelist: default OFF, shouldBlock matrix follows role", () => {
  global.db = { allGlobalData: [] };
  zkWhitelist._test.resetCache();
  assert.equal(zkWhitelist.isEnabled(), false);
  assert.equal(zkWhitelist.shouldBlock(0), false);
  assert.equal(zkWhitelist.shouldBlock(1), false);
  assert.equal(zkWhitelist.shouldBlock(2), false);

  global.db.allGlobalData.push({ key: "zkWhitelist", data: { enabled: true } });
  assert.equal(zkWhitelist.isEnabled(), true);
  assert.equal(zkWhitelist.shouldBlock(0), true); // regular user blocked
  assert.equal(zkWhitelist.shouldBlock(1), true); // thread admin blocked too (v3.2.7 global admin switch)
  assert.equal(zkWhitelist.shouldBlock(2), false); // bot admin passes

  global.db.allGlobalData[0].data.enabled = false;
  assert.equal(zkWhitelist.shouldBlock(0), false);
});

test("whitelist: setEnabled persists via globalData and getState seeds default", async () => {
  const store = [];
  const globalData = fakeGlobalData(store);
  const initial = await zkWhitelist.getState(globalData);
  assert.equal(initial.enabled, false);
  assert.equal(store.length, 1); // row seeded

  const next = await zkWhitelist.setEnabled(globalData, true, "admin1");
  assert.equal(next.enabled, true);
  assert.equal(store[0].data.enabled, true);
  assert.equal(store[0].data.updatedBy, "admin1");
  assert.equal(typeof store[0].data.updatedAt, "number");

  global.db = { allGlobalData: store };
  assert.equal(zkWhitelist.isEnabled(), true); // sync gate read sees it

  await zkWhitelist.setEnabled(globalData, false, "admin1");
  assert.equal(store[0].data.enabled, false);
  assert.equal(zkWhitelist.isEnabled(), false);
});

// ---------- _wl command ----------

test("wl config: ZK Zihad, role 2 (bot admin only), whitelist alias", () => {
  assert.equal(wl.config.name, "wl");
  assert.equal(wl.config.author, "ZK Zihad");
  assert.equal(wl.config.role, 2);
  assert.deepEqual(wl.config.aliases, ["whitelist"]);
  assert.equal(wl.config.category, "config");
});

test("wl: status shows OFF by default; non-admin cannot toggle", async () => {
  const store = [];
  const globalData = fakeGlobalData(store);
  const message = fakeMessage();

  await wl._test.run({ event: { senderID: "u0" }, args: [], message, role: 0, globalData, prefix: "_" });
  assert.match(message.replies[0], /Whitelist OFF/);

  await wl._test.run({ event: { senderID: "u0" }, args: ["on"], message, role: 0, globalData, prefix: "_" });
  assert.match(message.replies[1], /Only the bot admin can turn WL on\/off/);
  assert.equal((await zkWhitelist.getState(globalData)).enabled, false);
});

test("wl: thread admin cannot toggle, bot admin turns ON/OFF, bad arg errors", async () => {
  const store = [];
  const globalData = fakeGlobalData(store);
  const message = fakeMessage();

  await wl._test.run({ event: { senderID: "tadmin" }, args: ["on"], message, role: 1, globalData, prefix: "_" });
  assert.match(message.replies[0], /Only the bot admin can turn WL on\/off/);
  assert.equal((await zkWhitelist.getState(globalData)).enabled, false);

  await wl._test.run({ event: { senderID: "botadmin" }, args: ["on"], message, role: 2, globalData, prefix: "_" });
  assert.match(message.replies[1], /Whitelist ON/);
  assert.equal((await zkWhitelist.getState(globalData)).enabled, true);

  await wl._test.run({ event: { senderID: "botadmin" }, args: ["off"], message, role: 2, globalData, prefix: "_" });
  assert.match(message.replies[2], /Whitelist OFF/);
  assert.equal((await zkWhitelist.getState(globalData)).enabled, false);

  await wl._test.run({ event: { senderID: "botadmin" }, args: ["maybe"], message, role: 2, globalData, prefix: "_" });
  assert.match(message.replies[3], /wl on\/off/);
});

// ---------- angry unsend unit ----------

function angrySetup({ getMessage } = {}) {
  zkAngryUnsend._test.reset();
  const message = fakeMessage();
  const api = {
    getCurrentUserID: () => "bot1",
    getMessage: getMessage || (async (tid, mid) => ({ senderID: mid === "botmsg" ? "bot1" : "someone", messageID: mid }))
  };
  return { message, api };
}

const angryEvent = (over = {}) => ({
  type: "message_reaction",
  threadID: "t1",
  messageID: "botmsg",
  reaction: "😡",
  userID: "tadmin",
  senderID: "tadmin",
  ...over
});

test("angry: admin 😡 on bot message unsends it (getMessage proof)", async () => {
  const { message, api } = angrySetup();
  const done = await zkAngryUnsend.handleAngryUnsend({ event: angryEvent(), role: 1, api, message, botID: "bot1" });
  assert.equal(done, true);
  assert.deepEqual(message.unsent, ["botmsg"]);
});

test("angry: bot admin (role 2) works; numeric reactionID 5 counts as angry", async () => {
  const { message, api } = angrySetup();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ reaction: "", reactionID: 5 }), role: 2, api, message, botID: "bot1"
  });
  assert.equal(done, true);
  assert.deepEqual(message.unsent, ["botmsg"]);
});

test("angry: non-admin 😡 does nothing", async () => {
  const { message, api } = angrySetup();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ userID: "u0", senderID: "u0" }), role: 0, api, message, botID: "bot1"
  });
  assert.equal(done, false);
  assert.deepEqual(message.unsent, []);
});

test("angry: admin 😡 on someone else's message does nothing", async () => {
  const { message, api } = angrySetup();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ messageID: "othermsg" }), role: 1, api, message, botID: "bot1"
  });
  assert.equal(done, false);
  assert.deepEqual(message.unsent, []);
});

test("angry: non-angry reactions and un-reacts do nothing", async () => {
  const { message, api } = angrySetup();
  for (const reaction of ["❤️", "👍", ""]) {
    const done = await zkAngryUnsend.handleAngryUnsend({
      event: angryEvent({ reaction }), role: 2, api, message, botID: "bot1"
    });
    assert.equal(done, false);
  }
  assert.deepEqual(message.unsent, []);
});

test("angry: sent-message registry proves ownership when getMessage fails", async () => {
  const { message, api } = angrySetup({
    getMessage: async () => { throw new Error("not implemented"); }
  });
  zkAngryUnsend.noteBotMessage("botmsg");
  const done = await zkAngryUnsend.handleAngryUnsend({ event: angryEvent(), role: 1, api, message, botID: "bot1" });
  assert.equal(done, true);
  assert.deepEqual(message.unsent, ["botmsg"]);
});

test("angry: second admin 😡 does not unsend twice (dedupe)", async () => {
  const { message, api } = angrySetup();
  await zkAngryUnsend.handleAngryUnsend({ event: angryEvent(), role: 1, api, message, botID: "bot1" });
  const again = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ userID: "botadmin", senderID: "botadmin" }), role: 2, api, message, botID: "bot1"
  });
  assert.equal(again, true);
  assert.deepEqual(message.unsent, ["botmsg"]);
});

// ---------- angry unsend v2.9.15 (live nx shape) ----------

test("angry: nx shape senderID=bot author, userID=thread-admin unsends with no registry/getMessage", async () => {
  zkAngryUnsend._test.reset();
  const lines = [];
  const unsentCalls = [];
  const api = {
    getCurrentUserID: () => "bot1",
    getMessage: async () => { throw new Error("getMessage unavailable"); },
    __zkUnsendThreadAware: true,
    unsendMessage: async (messageID, threadID) => { unsentCalls.push([messageID, threadID]); }
  };
  const message = fakeMessage();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ senderID: "bot1", userID: "tadmin" }),
    role: 1, api, message, botID: "bot1",
    log: (line) => lines.push(line)
  });
  assert.equal(done, true);
  assert.deepEqual(unsentCalls, [["botmsg", "t1"]]); // threadID passed (nx LS task needs it)
  assert.match(lines.join("\n"), /\[ZK Angry\] userID=tadmin role=1 own=true via=event-sender action=unsent/);
});

test("angry: nx shape with non-admin reactor does nothing", async () => {
  zkAngryUnsend._test.reset();
  const lines = [];
  const api = {
    getCurrentUserID: () => "bot1",
    unsendMessage: async () => { throw new Error("must not be called"); }
  };
  const message = fakeMessage();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ senderID: "bot1", userID: "u0" }),
    role: 0, api, message, botID: "bot1",
    log: (line) => lines.push(line)
  });
  assert.equal(done, false);
  assert.deepEqual(message.unsent, []);
  assert.match(lines.join("\n"), /action=skip-role/);
});

test("angry: after restart (empty registry) getMessage author proof unsends", async () => {
  zkAngryUnsend._test.reset();
  const unsentCalls = [];
  const api = {
    getCurrentUserID: () => "bot1",
    // the former nx engine event-type messages expose author, regular ones senderID
    getMessage: async (tid, mid) => ({ author: "bot1", messageID: mid }),
    __zkUnsendThreadAware: true,
    unsendMessage: async (messageID, threadID) => { unsentCalls.push([messageID, threadID]); }
  };
  const message = fakeMessage();
  const done = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent(), role: 1, api, message, botID: "bot1"
  });
  assert.equal(done, true);
  assert.deepEqual(unsentCalls, [["botmsg", "t1"]]);
});

test("angry: failed unsend is not deduped; remove event does not poison retry", async () => {
  zkAngryUnsend._test.reset();
  let attempts = 0;
  const api = {
    getCurrentUserID: () => "bot1",
    getMessage: async () => ({ senderID: "bot1" }),
    unsendMessage: async () => {
      attempts++;
      if (attempts === 1) throw new Error("ls ack missing");
    }
  };
  const message = fakeMessage();
  const first = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ senderID: "bot1" }), role: 1, api, message, botID: "bot1"
  });
  assert.equal(first, false);
  // reaction-remove event (reaction undefined) in between
  const removed = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ senderID: "bot1", reaction: undefined }), role: 1, api, message, botID: "bot1"
  });
  assert.equal(removed, false);
  const retry = await zkAngryUnsend.handleAngryUnsend({
    event: angryEvent({ senderID: "bot1" }), role: 1, api, message, botID: "bot1"
  });
  assert.equal(retry, true);
  assert.equal(attempts, 2);
});

test("angry: trackMessage registers bot sends (promise + callback styles)", async () => {
  zkAngryUnsend._test.reset();
  const message = fakeMessage();
  zkAngryUnsend.trackMessage(message);
  await message.reply("hello");
  assert.equal(zkAngryUnsend._test.sentMessages.has("r1"), true);
  await new Promise((resolve) => message.reply("again", () => resolve()));
  assert.equal(zkAngryUnsend._test.sentMessages.has("r2"), true);
});

// ---------- _unsend command ----------

test("unsend: role 0 (everyone) and unsends replied bot message", async () => {
  assert.equal(unsend.config.role, 0);
  const message = fakeMessage();
  const api = { getCurrentUserID: () => "bot1" };
  const getLang = () => "syntax";
  await unsend.onStart({
    message, api, getLang,
    event: { messageReply: { messageID: "m9", senderID: "bot1" } }
  });
  assert.deepEqual(message.unsent, ["m9"]);

  await unsend.onStart({
    message, api, getLang,
    event: { messageReply: { messageID: "m10", senderID: "someone" } }
  });
  assert.deepEqual(message.unsent, ["m9"]); // not a bot message -> syntax reply
  assert.equal(message.replies.length, 1);
});

// ---------- handler integration ----------

const handlerEventsFactory = require("../bot/handler/handlerEvents.js");

function setupHandler({ wlOn = false, getMessage } = {}) {
  zkAngryUnsend._test.reset();
  zkWhitelist._test.resetCache();

  const store = [{ key: "zkWhitelist", data: { enabled: wlOn } }];
  const globalData = fakeGlobalData(store);

  const calls = { ping: 0, pingReply: 0, chat: 0 };
  const pingCmd = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async ({ message }) => { calls.ping++; await message.reply("pong"); },
    onReply: async ({ message }) => { calls.pingReply++; await message.reply("reply-pong"); }
  };
  const chatCmd = {
    config: { name: "chatcmd", role: 0, countDown: 0 },
    onChat: async ({ message }) => { calls.chat++; await message.reply("chat-hi"); }
  };

  const thread = {
    threadID: "t1",
    adminIDs: ["tadmin"],
    data: {},
    settings: {},
    banned: { status: false }
  };
  const mkUser = (id) => ({ userID: id, name: `U-${id}`, banned: { status: false } });

  global.GoatBot = {
    config: {
      prefix: "_",
      adminBot: ["botadmin"],
      language: "en",
      hideNotiMessage: {},
      adminOnly: { enable: false, ignoreCommand: [] },
      database: { autoRefreshThreadInfoFirstTime: false }
    },
    configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
    commands: new Map([["ping", pingCmd], ["wl", wl], ["chatcmd", chatCmd]]),
    aliases: new Map([["whitelist", "wl"]]),
    onChat: ["chatcmd"],
    onReply: new Map(),
    onReaction: new Map(),
    onAnyEvent: [],
    onFirstChat: [],
    onEvent: [],
    eventCommands: new Map()
  };
  global.utils = {
    getPrefix: () => "_",
    removeHomeDir: (s) => s,
    log: { info: () => {}, err: () => {} },
    getTime: () => "01/01/2026 00:00:00",
    isNumber: (v) => typeof v === "number",
    getText: () => "txt"
  };
  global.client = { countDown: {} };
  global.db = {
    allThreadData: [thread],
    allUserData: [mkUser("u0"), mkUser("tadmin"), mkUser("botadmin")],
    receivedTheFirstMessage: {},
    allGlobalData: store
  };
  global.temp = { createThreadDataError: [] };

  const api = {
    getCurrentUserID: () => "bot1",
    getMessage: getMessage || (async (tid, mid) => ({ senderID: mid === "botmsg" ? "bot1" : "someone", messageID: mid }))
  };
  const usersData = { create: async (id) => mkUser(id) };
  const threadsData = { create: async () => thread, refreshInfo: async () => {} };
  const handler = handlerEventsFactory(api, null, null, null, null, usersData, threadsData, null, globalData);

  return { handler, calls, store, globalData, api };
}

const msgEvent = (over = {}) => ({
  type: "message",
  body: "_ping",
  messageID: "e1",
  threadID: "t1",
  senderID: "u0",
  isGroup: true,
  ...over
});

test("handler: WL ON silently blocks non-admin _ping (no call, no reply)", async () => {
  const { handler, calls } = setupHandler({ wlOn: true });
  const message = fakeMessage();
  const h = await handler(msgEvent(), message);
  await h.onStart();
  assert.equal(calls.ping, 0);
  assert.deepEqual(message.replies, []);
});

test("handler: WL ON blocks thread admin too; only bot admin uses _ping (v3.2.7)", async () => {
  const { handler, calls } = setupHandler({ wlOn: true });
  const mT = fakeMessage();
  const hT = await handler(msgEvent({ senderID: "tadmin", messageID: "e-tadmin" }), mT);
  await hT.onStart();
  assert.deepEqual(mT.replies, []); // thread admin: nothing
  const message = fakeMessage();
  const h = await handler(msgEvent({ senderID: "botadmin", messageID: "e-botadmin" }), message);
  await h.onStart();
  assert.deepEqual(message.replies, ["pong"]);
  assert.equal(calls.ping, 1);
});

test("handler: WL OFF allows everyone; unknown command still notified", async () => {
  const { handler, calls } = setupHandler({ wlOn: false });
  const message = fakeMessage();
  const h = await handler(msgEvent(), message);
  await h.onStart();
  assert.equal(calls.ping, 1);
  assert.deepEqual(message.replies, ["pong"]);

  const message2 = fakeMessage();
  const h2 = await handler(msgEvent({ body: "_nope", messageID: "e2" }), message2);
  await h2.onStart();
  assert.equal(message2.replies.length, 1); // commandNotFound text
});

test("handler: WL ON blocks non-admin onReply and onChat; admin _wl off reopens", async () => {
  const { handler, calls, store } = setupHandler({ wlOn: true });
  global.GoatBot.onReply.set("listmsg", { commandName: "ping" });

  const m1 = fakeMessage();
  const h1 = await handler(msgEvent({
    type: "message_reply", body: "1", messageID: "e3",
    messageReply: { messageID: "listmsg", senderID: "bot1" }
  }), m1);
  await h1.onReply();
  assert.equal(calls.pingReply, 0);

  const m2 = fakeMessage();
  const h2 = await handler(msgEvent({ body: "hello", messageID: "e4" }), m2);
  await h2.onChat();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.chat, 0);
  assert.deepEqual(m2.replies, []);

  // admin turns WL off through the real command path
  const m3 = fakeMessage();
  const h3 = await handler(msgEvent({ body: "_wl off", senderID: "botadmin", messageID: "e5" }), m3);
  await h3.onStart();
  assert.match(m3.replies[0], /Whitelist OFF/);
  assert.equal(store[0].data.enabled, false);

  // now the non-admin reply flow works again
  const m4 = fakeMessage();
  const h4 = await handler(msgEvent({
    type: "message_reply", body: "1", messageID: "e6",
    messageReply: { messageID: "listmsg", senderID: "bot1" }
  }), m4);
  await h4.onReply();
  assert.equal(calls.pingReply, 1);
});

test("handler: admin 😡 reaction unsends bot message; non-admin 😡 does not", async () => {
  const { handler } = setupHandler({ wlOn: false });

  const m1 = fakeMessage();
  const h1 = await handler({
    type: "message_reaction", threadID: "t1", messageID: "botmsg",
    reaction: "😡", userID: "tadmin", senderID: "tadmin", isGroup: true
  }, m1);
  await h1.onReaction();
  assert.deepEqual(m1.unsent, ["botmsg"]);

  zkAngryUnsend._test.reset();
  const m2 = fakeMessage();
  const h2 = await handler({
    type: "message_reaction", threadID: "t1", messageID: "botmsg",
    reaction: "😡", userID: "u0", senderID: "u0", isGroup: true
  }, m2);
  await h2.onReaction();
  assert.deepEqual(m2.unsent, []);
});

test("handler: nx-shaped reaction (senderID=bot, userID=thread-admin) unsends; non-admin reactor does not", async () => {
  const { handler } = setupHandler({
    wlOn: false,
    getMessage: async () => { throw new Error("getMessage unavailable"); }
  });
  const m1 = fakeMessage();
  const h1 = await handler({
    type: "message_reaction", threadID: "t1", messageID: "botmsg",
    reaction: "😡", userID: "tadmin", senderID: "bot1", isGroup: true
  }, m1);
  await h1.onReaction();
  assert.deepEqual(m1.unsent, ["botmsg"]);

  zkAngryUnsend._test.reset();
  const m2 = fakeMessage();
  const h2 = await handler({
    type: "message_reaction", threadID: "t1", messageID: "botmsg",
    reaction: "😡", userID: "u0", senderID: "bot1", isGroup: true
  }, m2);
  await h2.onReaction();
  assert.deepEqual(m2.unsent, []);
});

test("handler: bot reply via handler is registered for angry unsend", async () => {
  const { handler } = setupHandler({
    wlOn: false,
    getMessage: async () => { throw new Error("no getMessage on this engine"); }
  });
  const m1 = fakeMessage();
  const h1 = await handler(msgEvent({ senderID: "tadmin" }), m1);
  await h1.onStart(); // ping replies "pong" as r1 -> registered
  assert.equal(zkAngryUnsend._test.sentMessages.has("r1"), true);

  const m2 = fakeMessage();
  const h2 = await handler({
    type: "message_reaction", threadID: "t1", messageID: "r1",
    reaction: "😡", userID: "tadmin", senderID: "tadmin", isGroup: true
  }, m2);
  await h2.onReaction();
  assert.deepEqual(m2.unsent, ["r1"]);
});

// ---------- pacing ----------

test("pacing: wl + unsend are fast commands (no jitter, no ⏳)", () => {
  const zkAntiSuspend = require("../bot/login/zkAntiSuspend.js");
  assert.equal(zkAntiSuspend.isFastCommand("wl"), true);
  assert.equal(zkAntiSuspend.isFastCommand("unsend"), true);
  assert.equal(zkAntiSuspend.isSlowCommand("wl"), false);
});
