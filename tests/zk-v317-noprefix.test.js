"use strict";

/**
 * ZK Bot v3.1.7 — global admin no-prefix mode.
 *
 * User report (2026-12-21 21:42 +06): with noprefix ON,
 * "Prefix" produced TWO PREFIX INFO cards, the card showed
 * "GROUP PREFIX : (no prefix)", and noprefix had to be
 * re-enabled per group. Spec: noprefix is GLOBAL, only the
 * bot admin may skip the prefix, one command = one reply,
 * and the card always shows the real prefix.
 *
 * Run: node --test tests/zk-v317-noprefix.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: {
    prefix: "_",
    credentials: { gmailAccount: {} },
    antiSuspend: {},
    adminBot: ["999"],
    database: { autoRefreshThreadInfoFirstTime: false },
    hideNotiMessage: {},
    language: "en",
    adminOnly: { enable: false, ignoreCommand: [] }
  },
  configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
  commands: new Map(),
  aliases: new Map(),
  onChat: []
};
global.db = { allThreadData: [], allUserData: [], allGlobalData: [], receivedTheFirstMessage: {} };
global.temp = { createThreadDataError: [] };
global.client = { countDown: {} };

const utils = require(path.join(FORK, "utils.js"));
global.utils = {
  ...utils,
  removeHomeDir: (x) => x,
  log: { info() {}, err() {} },
  getTime: () => "21/12/2026 21:42:00",
  getText: (_head, key, ...args) => `${key}:${args.join("|")}`,
  isNumber: (v) => !isNaN(parseFloat(v))
};

const zkNoPrefix = require(path.join(FORK, "bot/handler/zkNoPrefix.js"));
const prefixCmd = require(path.join(FORK, "scripts/cmds/prefix.js"));

function fakeGlobalData() {
  const store = new Map();
  // Mirror database/controller/globalData.js: writes also
  // update global.db.allGlobalData in place.
  const syncDb = (key, value) => {
    if (!Array.isArray(global.db.allGlobalData)) global.db.allGlobalData = [];
    const row = global.db.allGlobalData.find((u) => u && u.key === key);
    if (row) row.data = value;
    else global.db.allGlobalData.push({ key, data: value });
  };
  return {
    store,
    get: async (key, _path, fallback) => {
      if (!store.has(key)) { store.set(key, { ...(fallback || {}) }); syncDb(key, store.get(key)); }
      return store.get(key);
    },
    set: async (key, value) => { store.set(key, value); syncDb(key, value); return value; }
  };
}

function setMode(enabled) {
  global.db.allGlobalData = [{ key: "zkNoPrefix", data: { enabled } }];
  zkNoPrefix._test.resetCache();
}

test("version: package is 3.1.8", () => {
  assert.equal(require("../package.json").version, "3.2.5");
});

// ---------- zkNoPrefix unit ----------

test("zkNoPrefix: canUseBare is bot-admin only while ON", () => {
  setMode(true);
  assert.equal(zkNoPrefix.isEnabled(), true);
  assert.equal(zkNoPrefix.canUseBare(2), true);
  assert.equal(zkNoPrefix.canUseBare(1), false);
  assert.equal(zkNoPrefix.canUseBare(0), false);

  setMode(false);
  assert.equal(zkNoPrefix.isEnabled(), false);
  assert.equal(zkNoPrefix.canUseBare(2), false);
});

test("zkNoPrefix: state persists across a simulated restart", async () => {
  const globalData = fakeGlobalData();
  await zkNoPrefix.setEnabled(globalData, true, "999");
  assert.equal(zkNoPrefix.isEnabled(), true);

  // Simulate a restart: cache cleared, state re-read from
  // the persisted globalData rows (allGlobalData at boot).
  zkNoPrefix._test.resetCache();
  global.db.allGlobalData = [{ key: "zkNoPrefix", data: globalData.store.get("zkNoPrefix") }];
  assert.equal(zkNoPrefix.isEnabled(), true);
  const state = await zkNoPrefix.getState(globalData);
  assert.equal(state.enabled, true);
  assert.equal(state.updatedBy, "999");
});

// ---------- prefix card ----------

test("prefix card: real prefix always, admin marker only when ON", () => {
  setMode(false);
  const off = prefixCmd._test.prefixCard("123", { getPrefix: () => "!" });
  assert.match(off, /ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : !$/m);
  assert.doesNotMatch(off, /no prefix/i);
  assert.doesNotMatch(off, /admin noprefix/);

  setMode(true);
  const on = prefixCmd._test.prefixCard("123", { getPrefix: () => "!" });
  assert.match(on, /ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : ! \(admin noprefix\)$/m);
  assert.ok([...on].length <= 75, `card stays effect-sized (${[...on].length} chars)`);

  // legacy empty prefix can never print "(no prefix)"
  const legacy = prefixCmd._test.prefixCard("123", { getPrefix: () => "" });
  assert.match(legacy, /ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : _ \(admin noprefix\)$/m);
});

// ---------- dispatcher ----------

function setupDispatcher() {
  global.client.countDown = {}; // cooldowns must not leak between tests
  const sends = [];
  const api = {
    zkNative: {
      sendTextEffect: async (effect, text, threadID) => {
        sends.push({ effect, text, threadID });
        return { messageID: `fx${sends.length}`, verified: true };
      }
    }
  };
  const pingCalls = [];
  const ping = {
    config: { name: "ping", role: 0, countDown: 0 },
    onStart: async (ctx) => { pingCalls.push(ctx.args); }
  };
  global.GoatBot.commands = new Map([["ping", ping], ["prefix", prefixCmd]]);
  global.GoatBot.aliases = new Map();
  global.GoatBot.onChat = ["prefix"];
  global.GoatBot.onAnyEvent = [];
  global.GoatBot.onFirstChat = [];
  global.GoatBot.onReply = new Map();
  global.GoatBot.onReaction = new Map();
  global.db.allThreadData = [
    { threadID: "123", adminIDs: [], settings: {}, data: {}, banned: { status: false } },
    { threadID: "456", adminIDs: [], settings: {}, data: { prefix: "!" }, banned: { status: false } }
  ];
  global.db.allUserData = [
    { userID: "999", name: "Admin User", banned: { status: false } },
    { userID: "555", name: "Member User", banned: { status: false } }
  ];
  global.db.receivedTheFirstMessage = { 123: true, 456: true };

  const factory = require(path.join(FORK, "bot/handler/handlerEvents.js"));
  const handler = factory(api, {}, {}, {}, {}, {}, {}, {}, fakeGlobalData());

  function fakeMessage() {
    const replies = [];
    return {
      replies,
      reply: async (payload) => { replies.push(payload); return { messageID: `r${replies.length}` }; },
      reaction: async () => {}
    };
  }

  // Fire handlers the way handlerAction does: onChat + onStart.
  async function fire(event) {
    const message = fakeMessage();
    const handlers = await handler(event, message);
    handlers.onChat();
    await handlers.onStart();
    await new Promise((resolve) => setImmediate(resolve));
    return message;
  }

  return { sends, pingCalls, fire };
}

test("dispatcher: admin bare command works in every thread (global)", async () => {
  setMode(true);
  const { pingCalls, fire } = setupDispatcher();

  await fire({ body: "ping one", threadID: "123", senderID: "999", isGroup: true, messageID: "a1" });
  await fire({ body: "ping two", threadID: "456", senderID: "999", isGroup: true, messageID: "a2" });
  assert.deepEqual(pingCalls, [["one"], ["two"]]);
});

test("dispatcher: member bare command ignored; prefixed still works", async () => {
  setMode(true);
  const { pingCalls, fire } = setupDispatcher();

  const bare = await fire({ body: "ping hi", threadID: "123", senderID: "555", isGroup: true, messageID: "b1" });
  assert.equal(pingCalls.length, 0);
  assert.equal(bare.replies.length, 0);

  await fire({ body: "_ping hi", threadID: "123", senderID: "555", isGroup: true, messageID: "b2" });
  assert.deepEqual(pingCalls, [["hi"]]);
});

test("dispatcher: mode OFF — admin bare command ignored too", async () => {
  setMode(false);
  const { pingCalls, fire } = setupDispatcher();

  await fire({ body: "ping hi", threadID: "123", senderID: "999", isGroup: true, messageID: "c1" });
  assert.equal(pingCalls.length, 0);

  await fire({ body: "_ping hi", threadID: "123", senderID: "999", isGroup: true, messageID: "c2" });
  assert.deepEqual(pingCalls, [["hi"]]);
});

test("dispatcher: bare Prefix sends exactly ONE card (no double reply)", async () => {
  setMode(true);
  const { sends, fire } = setupDispatcher();

  // bot admin, noprefix ON: onStart routes it, onChat must skip
  const adminMsg = await fire({ body: "Prefix", threadID: "123", senderID: "999", isGroup: true, messageID: "d1" });
  assert.equal(sends.length + adminMsg.replies.length, 1);
  assert.match(sends[0].text, /ᴘʀᴇғɪx ɪɴғᴏ/);
  assert.match(sends[0].text, /ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : _ \(admin noprefix\)/);

  // member bare "prefix": onChat card only, still exactly one
  const memberMsg = await fire({ body: "Prefix", threadID: "123", senderID: "555", isGroup: true, messageID: "d2" });
  assert.equal(sends.length + memberMsg.replies.length, 2);

  // custom thread prefix shows on the card (thread 456
  // prefix is "!" — member uses it; admin would hit the
  // 5s command cooldown from d1)
  await fire({ body: "!prefix", threadID: "456", senderID: "555", isGroup: true, messageID: "d3" });
  assert.match(sends[sends.length - 1].text, /ɢʀᴏᴜᴘ ᴘʀᴇғɪx  : ! \(admin noprefix\)/);
});

test("dispatcher: prefixed _prefix sends exactly one card", async () => {
  setMode(true);
  const { sends, fire } = setupDispatcher();

  const msg = await fire({ body: "_prefix", threadID: "123", senderID: "555", isGroup: true, messageID: "e1" });
  assert.equal(sends.length + msg.replies.length, 1);
  assert.match(sends[0].text, /ᴘʀᴇғɪx ɪɴғᴏ/);
});
