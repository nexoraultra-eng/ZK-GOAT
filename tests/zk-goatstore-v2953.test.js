"use strict";

// v2.9.53: GoatStore reaction paging. ZK Zihad
// (15:50 +06): "search list next page a Hobe Aber react
// dile next a page a jay" — reacting to a search list
// goes to the next page. The next page is a fresh
// message; the reply/reaction session moves to it.
// Only the searcher pages, repeats within 2s are
// debounced, removals and the last page do nothing.
//
// Run: node --test tests/zk-goatstore-v2953.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));
const { run, onReplyRun, onReactionRun, formatSearch, reactPagingState, sessions } = goatCmd._test;

const BASE = "https://store.example";
const TOTAL = 12;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-goatstore-react-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { axios: "^1.0.0" } }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: [] }, null, 2));
  return {
    rootDir: root,
    indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    storeApiBase: BASE,
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    sleepImpl: async () => {}
  };
}

function jsonRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function cloudEntry(i) {
  return {
    id: 100 + i,
    name: `cmd${String(i).padStart(2, "0")}`,
    author: "Store Tester",
    version: "1.0",
    category: "fun",
    description: `cmd ${i} from cloud`,
    aliases: [],
    framework: "goat",
    kind: "command",
    likes: 1,
    views: 2,
    installs: 0,
    uploadDate: "2026-11-21T10:00:00.000Z"
  };
}

function mockApi() {
  const all = Array.from({ length: TOTAL }, (_, i) => cloudEntry(i + 1));
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === "/miraistore/search") {
      const limit = Number(u.searchParams.get("limit")) || 10;
      const offset = Number(u.searchParams.get("offset")) || 0;
      return jsonRes({ commands: all.slice(offset, offset + limit), total: TOTAL });
    }
    return jsonRes({ error: "not found" }, 404);
  };
  return { fetchImpl };
}

function fakeCtx(overrides = {}) {
  const replies = [];
  return {
    replies,
    args: ["music"],
    role: 0,
    event: { threadID: "t1", senderID: "u1", body: "" },
    message: {
      reply: async (text) => {
        replies.push(String(text));
        return { messageID: `m${replies.length}` };
      }
    },
    ...overrides
  };
}

function setup() {
  global.GoatBot = { onReply: new Map(), onReaction: new Map() };
  reactPagingState.clear();
  sessions.clear();
  const clock = { now: Date.now() };
  const deps = { ...fixture(), ...mockApi(), now: () => clock.now };
  const ctx = fakeCtx();
  return { ctx, deps, clock };
}

function reactCtx(ctx, Reaction, over = {}) {
  return {
    event: { threadID: "t1", senderID: "bot1", userID: "u1", reaction: "❤️", messageID: Reaction.messageID, ...over },
    message: ctx.message,
    role: 0,
    Reaction
  };
}

test("react advances to page 2 and moves the session to the new message", async () => {
  const { ctx, deps } = setup();
  await run(ctx, deps);
  assert.match(ctx.replies[0], /╭─► 📦 1\. cmd01/);
  assert.match(ctx.replies[0], /├─► Page 1\/2 • react or reply next for more/);
  assert.equal(global.GoatBot.onReply.has("m1"), true);
  assert.equal(global.GoatBot.onReaction.has("m1"), true);

  const Reaction = global.GoatBot.onReaction.get("m1");
  await onReactionRun(reactCtx(ctx, Reaction), deps);

  assert.equal(ctx.replies.length, 2);
  assert.match(ctx.replies[1], /╭─► 📦 11\. cmd11/);
  assert.match(ctx.replies[1], /╭─► 📦 12\. cmd12/);
  assert.match(ctx.replies[1], /├─► Page 2\/2$/m);
  assert.doesNotMatch(ctx.replies[1], /react or reply next/);

  // Session moved: old message dead, new message live.
  assert.equal(global.GoatBot.onReply.has("m1"), false);
  assert.equal(global.GoatBot.onReaction.has("m1"), false);
  assert.equal(global.GoatBot.onReply.has("m2"), true);
  assert.equal(global.GoatBot.onReaction.has("m2"), false); // last page: nothing to page to

  // Reply-number still works on the new message.
  await onReplyRun({
    event: { threadID: "t1", senderID: "u1", body: "11" },
    message: ctx.message,
    role: 0,
    Reply: global.GoatBot.onReply.get("m2")
  }, deps);
  assert.match(ctx.replies[2], /╭─► 📦 cmd11/);
  assert.match(ctx.replies[2], /╰─► Reply "in" to install \(admin\)/);
});

test("non-requester react is ignored", async () => {
  const { ctx, deps } = setup();
  await run(ctx, deps);
  const Reaction = global.GoatBot.onReaction.get("m1");
  await onReactionRun(reactCtx(ctx, Reaction, { userID: "u2" }), deps);
  assert.equal(ctx.replies.length, 1);
  assert.equal(global.GoatBot.onReaction.has("m1"), true);
  assert.equal(global.GoatBot.onReply.has("m1"), true);
});

test("last page react does nothing", async () => {
  const { ctx, deps, clock } = setup();
  const Reaction = {
    type: "search",
    commandName: "goatstore",
    messageID: "mLast",
    author: "u1",
    threadID: "t1",
    mode: "search",
    query: "music",
    filters: { kind: "command" },
    kind: "command",
    page: 2,
    totalPages: 2,
    offset: 10,
    results: [],
    at: clock.now
  };
  await onReactionRun(reactCtx(ctx, Reaction), deps);
  assert.equal(ctx.replies.length, 0);
});

test("repeat reacts within 2s are debounced", async () => {
  const { ctx, deps, clock } = setup();
  await run(ctx, deps);
  const Reaction = global.GoatBot.onReaction.get("m1");
  await onReactionRun(reactCtx(ctx, Reaction), deps);
  assert.equal(ctx.replies.length, 2);
  clock.now += 500;
  await onReactionRun(reactCtx(ctx, Reaction), deps);
  assert.equal(ctx.replies.length, 2);
});

test("reaction removal (no emoji/id) is ignored", async () => {
  const { ctx, deps } = setup();
  await run(ctx, deps);
  const Reaction = global.GoatBot.onReaction.get("m1");
  await onReactionRun(reactCtx(ctx, Reaction, { reaction: "" }), deps);
  assert.equal(ctx.replies.length, 1);
});

test("unknown requester: anyone may page", async () => {
  const { ctx, deps, clock } = setup();
  const Reaction = {
    type: "search",
    commandName: "goatstore",
    messageID: "mFree",
    threadID: "t1",
    mode: "search",
    query: "music",
    filters: { kind: "command" },
    kind: "command",
    page: 1,
    totalPages: 2,
    offset: 0,
    results: [],
    at: clock.now
  };
  await onReactionRun(reactCtx(ctx, Reaction, { userID: "u9" }), deps);
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0], /├─► Page 2\/2$/m);
});

test("footer hint mentions react paging", () => {
  const out = formatSearch({
    query: "music",
    page: 1,
    pages: 3,
    pageSize: 10,
    total: 25,
    results: [{
      name: "music", displayName: "", id: "5989", kind: "command", framework: "goat",
      author: "Neoaz", version: "2.0", category: "media", aliases: [], desc: "",
      uploadDate: "2026-11-21T10:00:00.000Z"
    }]
  });
  assert.match(out, /├─► Page 1\/3 • react or reply next for more/);
});
