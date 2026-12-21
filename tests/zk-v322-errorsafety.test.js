"use strict";

/**
 * v3.2.2 error safety net (by ZK Zihad: "kisu ta Kono
 * jayga fix Koro jate error na ache").
 *
 * Before: handlerEvents replied to the chat with the full
 * error text + stack trace on any command failure (8
 * sites). Now user-invoked failures degrade to exactly one
 * ❌ reaction; the error stays in the server log.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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
  getTime: () => "22/12/2026 00:18:00",
  getText: (_head, key, ...args) => `${key}:${args.join("|")}`,
  isNumber: (v) => !isNaN(parseFloat(v))
};

function fakeGlobalData() {
  const store = new Map();
  return {
    get: async (key, _path, def) => (store.has(key) ? store.get(key) : def),
    set: async (key, value) => { store.set(key, value); },
    create: async () => {}
  };
}

function setup() {
  global.client.countDown = {};
  const boom = {
    config: { name: "boom", role: 0, countDown: 0 },
    onStart: async () => { throw new Error("API exploded: cannot read properties of undefined"); }
  };
  const boomChat = {
    config: { name: "boomchat", role: 0, countDown: 0 },
    onChat: async () => async () => { throw new Error("onChat API down"); }
  };
  global.GoatBot.commands = new Map([["boom", boom], ["boomchat", boomChat]]);
  global.GoatBot.aliases = new Map();
  global.GoatBot.onChat = ["boomchat"];
  global.GoatBot.onAnyEvent = [];
  global.GoatBot.onFirstChat = [];
  global.GoatBot.onReply = new Map();
  global.GoatBot.onReaction = new Map();
  global.db.allThreadData = [
    { threadID: "123", adminIDs: [], settings: {}, data: {}, banned: { status: false } }
  ];
  global.db.allUserData = [
    { userID: "555", name: "Member User", banned: { status: false } }
  ];
  global.db.receivedTheFirstMessage = { 123: true };

  const factory = require(path.join(FORK, "bot/handler/handlerEvents.js"));
  const handler = factory({}, {}, {}, {}, {}, {}, {}, {}, fakeGlobalData());

  async function fire(event) {
    const replies = [];
    const reactions = [];
    const message = {
      reply: async (payload) => { replies.push(payload); return { messageID: `r${replies.length}` }; },
      reaction: async (emoji, messageID) => { reactions.push({ emoji, messageID }); }
    };
    const handlers = await handler(event, message);
    handlers.onChat();
    await handlers.onStart();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { replies, reactions };
  }
  return { fire };
}

test("safety net: throwing onStart → exactly one ❌, zero replies, zero unhandled rejections", async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { fire } = setup();
    const { replies, reactions } = await fire({
      body: "_boom now", threadID: "123", senderID: "555", isGroup: true, messageID: "m1", type: "message"
    });
    assert.equal(replies.length, 0, "no error text reaches the chat");
    assert.deepEqual(reactions, [{ emoji: "❌", messageID: "m1" }], "exactly one ❌ reaction");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(unhandled.length, 0, "no unhandled rejections");
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
});

test("safety net: throwing onChat handler → ❌ only, no error text", async () => {
  const { fire } = setup();
  const { replies, reactions } = await fire({
    body: "hello there", threadID: "123", senderID: "555", isGroup: true, messageID: "m2", type: "message"
  });
  assert.equal(replies.length, 0);
  assert.deepEqual(reactions, [{ emoji: "❌", messageID: "m2" }]);
});

test("safety net: no errorOccurred stack replies remain in handlerEvents", () => {
  const src = fs.readFileSync(path.join(FORK, "bot/handler/handlerEvents.js"), "utf8");
  assert.doesNotMatch(src, /errorOccurred/);
  assert.match(src, /function fireFailureReaction/);
  // Global process guards stay in Goat.js.
  const goat = fs.readFileSync(path.join(FORK, "Goat.js"), "utf8");
  assert.match(goat, /unhandledRejection/);
  assert.match(goat, /uncaughtException/);
});
