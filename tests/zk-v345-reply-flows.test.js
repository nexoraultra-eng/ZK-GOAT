"use strict";

/**
 * ZK Bot v3.4.5 batch B — reply/reaction flow fixes:
 * String(messageID) registration keys, panel/game/list
 * consumption, TTL + author gates, exact game answers,
 * strict number replies, goatstore page-offset numbers,
 * listbox group-name fallback. All mocked, no network.
 * Run: node --test tests/zk-v345-reply-flows.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: ["admin1"] },
  onReply: new Map(),
  onReaction: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-v345-test-config.json" };

const { createPanel } = require(path.join(FORK, "scripts/cmds/assets/zkPanel.js"));
const pack = require(path.join(FORK, "scripts/cmds/assets/zkPackFun.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));
const goatCmd = require(path.join(FORK, "scripts/cmds/goatstore.js"));
const zkMedia = require(path.join(FORK, "scripts/cmds/assets/zkMedia.js"));
const joinCmd = require(path.join(FORK, "scripts/cmds/join.js"));
const acpCmd = require(path.join(FORK, "scripts/cmds/acp.js"));
const settingsCmd = require(path.join(FORK, "scripts/cmds/settings.js"));
const listboxCmd = require(path.join(FORK, "scripts/cmds/listbox.js"));

function resetGlobals() {
  global.GoatBot = {
    config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: ["admin1"] },
    onReply: new Map(),
    onReaction: new Map()
  };
}

let seq = 0;
function mockMessage(replies, reactions, numericIDs = false) {
  return {
    reply: async (text) => {
      replies.push(String(text && text.body ? text.body : text));
      seq += 1;
      return { messageID: numericIDs ? 1000 + seq : `m${seq}` };
    },
    reaction: async (emoji) => { reactions.push(emoji); }
  };
}

// ---------- zkPanel consumption ----------

test("panel: numeric id keyed as string, consumed once, restored only on fail", async () => {
  const store = new Map();
  let answers = 0;
  const panel = createPanel({
    name: "testpanel",
    title: "Test",
    items: [{
      label: "Ask",
      run: (ctx, h) => h.prompt("Say good", async (body, c, hh) => {
        if (body !== "good") return hh.fail();
        answers += 1;
        return hh.reply("done");
      })
    }]
  }, { store });

  const replies = [];
  const reactions = [];
  const ctx = {
    role: 2,
    event: { threadID: "panel-t1", senderID: "admin1", messageID: "req", body: "" },
    message: mockMessage(replies, reactions, true)
  };
  await panel.onStart(ctx);
  const menuID = [...store.keys()][0];
  assert.equal(typeof menuID, "string", "menu key is a string");
  assert.equal(store.has(Number(menuID)), false, "no numeric duplicate key");
  const menu = store.get(menuID);
  assert.equal(menu.messageID, menuID);

  const replyTo = (entry, body) => panel.onReply({
    ...ctx,
    event: { ...ctx.event, body, messageID: `r${++seq}` },
    Reply: entry
  });

  // Unrelated chat and out-of-range numbers keep the menu armed.
  await replyTo(menu, "hello");
  assert.equal(store.get(menuID), menu);
  await replyTo(menu, "9");
  assert.deepEqual(reactions, ["❌"]);
  assert.equal(store.get(menuID), menu, "out-of-range pick does not consume");

  // Valid pick consumes the menu and registers the prompt.
  await replyTo(menu, "1");
  assert.equal(store.has(menuID), false, "menu consumed");
  const promptID = [...store.keys()][0];
  const prompt = store.get(promptID);
  assert.equal(prompt.step, "prompt");
  await replyTo(menu, "1");
  assert.equal([...store.keys()].length, 1, "double menu reply does not re-run");

  // Failed answer restores the prompt for a retry.
  await replyTo(prompt, "bad");
  assert.equal(answers, 0);
  assert.equal(store.get(promptID), prompt, "prompt restored after h.fail()");
  await replyTo(prompt, "good");
  assert.equal(answers, 1);
  assert.equal(store.has(promptID), false, "prompt consumed on success");
  await replyTo(prompt, "good");
  assert.equal(answers, 1, "double prompt reply does not re-run");
});

test("panel: a throwing action restores the registration", async () => {
  const store = new Map();
  let attempts = 0;
  const panel = createPanel({
    name: "throwpanel",
    title: "Test",
    items: [{
      label: "Boom",
      run: async (ctx, h) => {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
        return h.reply("ok");
      }
    }]
  }, { store });
  const replies = [];
  const ctx = {
    role: 2,
    event: { threadID: "panel-t2", senderID: "admin1", messageID: "req", body: "" },
    message: mockMessage(replies, [])
  };
  await panel.onStart(ctx);
  const menu = [...store.values()][0];
  const replyCtx = { ...ctx, event: { ...ctx.event, body: "1" }, Reply: menu };
  await assert.rejects(panel.onReply(replyCtx), /boom/);
  assert.equal(store.get(menu.messageID), menu, "menu restored after throw");
  await panel.onReply(replyCtx);
  assert.equal(attempts, 2);
  assert.equal(store.has(menu.messageID), false, "consumed after success");
});

// ---------- zkPackFun games ----------

const zero = () => 0;
function gameCtx(tag) {
  const replies = [];
  seq += 1;
  return {
    args: [],
    event: {
      threadID: `game-${tag}-${seq}`,
      senderID: `player-${tag}-${seq}`,
      messageID: `req${seq}`,
      mentions: {},
      body: ""
    },
    message: mockMessage(replies, [], true),
    replies,
    last: () => replies[replies.length - 1] || ""
  };
}

test("games: string key, exact answers only, finished game disarms", async () => {
  resetGlobals();
  const onReply = global.GoatBot.onReply;

  // Trivia: "b please" is not an exact answer (was: first
  // letter counted). Finished -> registration deleted.
  let cmd = pack.command("trivia");
  let ctx = gameCtx("trivia");
  await cmd._test.run(ctx, { random: zero });
  assert.equal(onReply.size, 1);
  const [triviaID, triviaEntry] = [...onReply.entries()][0];
  assert.equal(typeof triviaID, "string");
  assert.equal(onReply.has(Number(triviaID)), false);
  const triviaReply = gameCtx("trivia-reply");
  triviaReply.event.threadID = ctx.event.threadID;
  triviaReply.event.senderID = ctx.event.senderID;
  triviaReply.event.body = "b please";
  triviaReply.Reply = triviaEntry;
  await cmd._test.onReply(triviaReply, { random: zero });
  assert.match(triviaReply.last(), /Wrong/);
  assert.equal(onReply.size, 0, "finished trivia registration deleted");

  // Quiz: substring answers no longer count.
  cmd = pack.command("quiz");
  ctx = gameCtx("quiz");
  await cmd._test.run(ctx, { random: zero });
  const quizEntry = [...onReply.values()][0];
  const quizReply = gameCtx("quiz-reply");
  quizReply.event.threadID = ctx.event.threadID;
  quizReply.event.senderID = ctx.event.senderID;
  quizReply.event.body = "the answer is water";
  quizReply.Reply = quizEntry;
  await cmd._test.onReply(quizReply, { random: zero });
  assert.match(quizReply.last(), /Wrong/);
  assert.equal(onReply.size, 0);

  // Exact answer still wins and disarms.
  ctx = gameCtx("quiz2");
  await cmd._test.run(ctx, { random: zero });
  const quiz2Entry = [...onReply.values()][0];
  const quiz2Reply = gameCtx("quiz2-reply");
  quiz2Reply.event.threadID = ctx.event.threadID;
  quiz2Reply.event.senderID = ctx.event.senderID;
  quiz2Reply.event.body = "Water";
  quiz2Reply.Reply = quiz2Entry;
  await cmd._test.onReply(quiz2Reply, { random: zero });
  assert.match(quiz2Reply.last(), /Correct/);
  assert.equal(onReply.size, 0);
});

test("games: TTL reply is ignored and disarmed; hangman keeps only latest board", async () => {
  resetGlobals();
  const onReply = global.GoatBot.onReply;

  const trivia = pack.command("trivia");
  const ctx = gameCtx("ttl");
  await trivia._test.run(ctx, { random: zero });
  const entry = [...onReply.values()][0];
  entry.at = Date.now() - 11 * 60 * 1000;
  const replyCtx = gameCtx("ttl-reply");
  replyCtx.event.threadID = ctx.event.threadID;
  replyCtx.event.senderID = ctx.event.senderID;
  replyCtx.event.body = "b";
  replyCtx.Reply = entry;
  const out = await trivia._test.onReply(replyCtx, { random: zero });
  assert.equal(out, undefined);
  assert.equal(replyCtx.replies.length, 0, "expired board never answers");
  assert.equal(onReply.size, 0, "expired registration deleted");

  // Hangman: each new board replaces the old registration;
  // finishing via the args path deletes the live one.
  const hangman = pack.command("hangman");
  const hctx = gameCtx("hangman");
  await hangman._test.run(hctx, { random: zero }); // banana
  const firstID = [...onReply.keys()][0];
  const hReply = gameCtx("hangman-reply");
  hReply.event.threadID = hctx.event.threadID;
  hReply.event.senderID = hctx.event.senderID;
  hReply.event.body = "a";
  hReply.Reply = onReply.get(firstID);
  await hangman._test.onReply(hReply, { random: zero });
  assert.equal(onReply.size, 1, "only the latest board stays armed");
  assert.equal(onReply.has(firstID), false, "stale board registration removed");
  hctx.args = ["answer", "banana"];
  await hangman._test.run(hctx, { random: zero });
  assert.match(hctx.last(), /You win/);
  assert.equal(onReply.size, 0, "finished hangman registration deleted");
});

// ---------- goatstore ----------

function storeEntry(i) {
  return {
    id: String(100 + i),
    name: `cmd${String(i).padStart(2, "0")}`,
    author: "Store Tester",
    version: "1.0",
    category: "fun",
    kind: "command",
    aliases: [],
    desc: ""
  };
}
function goatCtx(body, senderID = "u1", role = 0) {
  const replies = [];
  return {
    replies,
    role,
    event: { threadID: "t1", senderID, body, messageID: "req" },
    message: {
      reply: async (text) => { replies.push(String(text)); return { messageID: `g${++seq}` }; },
      reaction: async () => {}
    }
  };
}

test("goatstore: page-offset numbers, strict number, author before install", async () => {
  resetGlobals();
  const page2 = Array.from({ length: 10 }, (_, i) => storeEntry(i + 11));
  const Reply = {
    author: "u1", at: Date.now(), page: 2, totalPages: 2, offset: 10, results: page2
  };

  // Page 2 shows 11-20: "1" must not wrap to cmd11.
  let ctx = goatCtx("1");
  await goatCmd._test.onReplyRun({ ...ctx, Reply }, {});
  assert.doesNotMatch(ctx.replies[0], /cmd11/);
  assert.match(ctx.replies[0], /Reply a number/);

  ctx = goatCtx("11");
  await goatCmd._test.onReplyRun({ ...ctx, Reply }, {});
  assert.match(ctx.replies[0], /cmd11/);

  for (const bad of ["11abc", "11.0", "1e1", "+11"]) {
    ctx = goatCtx(bad);
    await goatCmd._test.onReplyRun({ ...ctx, Reply }, {});
    assert.match(ctx.replies[0], /Reply a number/, `${bad} is not a strict number`);
  }

  // Another bot admin cannot install from someone else's list.
  ctx = goatCtx("in 111", "other-admin", 2);
  await goatCmd._test.onReplyRun({ ...ctx, Reply }, {});
  assert.match(ctx.replies[0], /belongs to another user/);

  // Install fails closed when the entry has no author.
  ctx = goatCtx("in", "u1", 2);
  await goatCmd._test.onReplyRun({
    ...ctx,
    Reply: { at: Date.now(), singleId: "111", results: [page2[0]], offset: 0 }
  }, {});
  assert.match(ctx.replies[0], /belongs to another user/);
});

test("goatstore: expired entry deleted from both registries", async () => {
  resetGlobals();
  global.GoatBot.onReply.set("301", { stale: true });
  global.GoatBot.onReply.set(301, { stale: true });
  global.GoatBot.onReaction.set("301", { stale: true });
  const ctx = goatCtx("1");
  await goatCmd._test.onReplyRun({
    ...ctx,
    Reply: {
      author: "u1", messageID: 301, at: Date.now() - 11 * 60 * 1000,
      results: [storeEntry(1)], offset: 0
    }
  }, {});
  assert.match(ctx.replies[0], /expired/);
  assert.equal(global.GoatBot.onReply.size, 0);
  assert.equal(global.GoatBot.onReaction.size, 0);
});

test("goatstore: numeric list id registers as string; react-edit drops stale duplicates", async () => {
  resetGlobals();
  goatCmd._test.reactPagingState.clear();
  goatCmd._test.sessions.clear();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v345-goatstore-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: {} }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: [] }));
  const all = Array.from({ length: 12 }, (_, i) => ({
    ...storeEntry(i + 1), id: 101 + i, description: `cmd ${i + 1}`,
    framework: "goat", likes: 1, views: 2, installs: 0,
    uploadDate: "2026-11-21T10:00:00.000Z"
  }));
  const deps = {
    rootDir: root,
    indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    storeApiBase: "https://store.example",
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      const limit = Number(u.searchParams.get("limit")) || 10;
      const offset = Number(u.searchParams.get("offset")) || 0;
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ commands: all.slice(offset, offset + limit), total: 12 })
      };
    }
  };
  const replies = [];
  const ctx = {
    args: ["cmd"], role: 0,
    event: { threadID: "t1", senderID: "u1", body: "", messageID: "req" },
    message: {
      reply: async (text) => { replies.push(String(text)); return { messageID: 401 }; },
      reaction: async () => {}
    }
  };
  await goatCmd._test.run(ctx, deps);
  assert.equal(global.GoatBot.onReply.has("401"), true);
  assert.equal(global.GoatBot.onReply.has(401), false);
  assert.equal(global.GoatBot.onReaction.has("401"), true);

  // Stale numeric duplicates from an older registration.
  global.GoatBot.onReply.set(401, { stale: true });
  global.GoatBot.onReaction.set(401, { stale: true });
  const Reaction = global.GoatBot.onReaction.get("401");
  const edits = [];
  const result = await goatCmd._test.onReactionRun({
    event: { threadID: "t1", senderID: "bot", userID: "u1", reaction: "❤️", messageID: "401" },
    message: ctx.message,
    role: 0,
    api: { editMessage: async (body, id) => { edits.push([body, id]); } },
    Reaction
  }, deps);
  assert.equal(result.edited, true);
  assert.equal(edits[0][1], "401");
  assert.deepEqual([...global.GoatBot.onReply.keys()], ["401"], "only the string key remains");
  assert.equal(global.GoatBot.onReply.get("401").page, 2);
  assert.equal(global.GoatBot.onReply.get("401").messageID, "401");
  assert.equal(global.GoatBot.onReaction.size, 0, "last page disarms, stale key gone");
});

// ---------- tiktok ----------

function ttVideo(i) {
  return { id: String(i), title: `Clip ${i}`, author: { unique_id: `user${i}` }, cover: "" };
}

test("tiktok: registerListSession collapses numeric/string duplicate keys", () => {
  const onReply = new Map([[501, { stale: true }]]);
  const onReaction = new Map([[501, { stale: true }]]);
  const state = {
    keyword: "clip", videos: [ttVideo(1)], restVideos: [ttVideo(2)],
    page: 1, seenIds: ["1"]
  };
  const ok = tiktok._test.registerListSession([501, "501", 502], state, {
    commandName: "tiktok",
    event: { senderID: "u1", threadID: "t1" }
  }, { onReplyRegistry: onReply, onReactionRegistry: onReaction });
  assert.equal(ok, true);
  assert.deepEqual([...onReply.keys()].sort(), ["501", "502"]);
  assert.deepEqual([...onReaction.keys()].sort(), ["501", "502"]);
  assert.deepEqual(onReply.get("501").siblingIDs, ["501", "502"]);
  assert.equal(onReply.get("501").messageID, "501");
});

test("tiktok: invalid reply validates before unsend and keeps the list armed", async () => {
  const onReply = new Map();
  const onReaction = new Map();
  const deps = { onReplyRegistry: onReply, onReactionRegistry: onReaction, log: () => {} };
  const videos = Array.from({ length: 10 }, (_, i) => ttVideo(i + 1));
  tiktok._test.registerListSession([601], {
    keyword: "clip", videos, restVideos: [], page: 1, seenIds: videos.map((v) => v.id)
  }, { commandName: "tiktok", event: { senderID: "u1", threadID: "t1" } }, deps);
  const Reply = onReply.get("601");
  const unsent = [];
  for (const body of ["1abc", "99", "hello", "next"]) {
    const replies = [];
    await tiktok._test.handleReply({
      event: { senderID: "u1", threadID: "t1", messageID: "req", body },
      message: { reply: async (t) => { replies.push(String(t)); return { messageID: "x" }; } },
      Reply,
      api: { unsendMessage: async (id) => { unsent.push(id); } }
    }, deps);
    assert.equal(replies.length, 1, `${body} gets guidance`);
    assert.equal(unsent.length, 0, `${body} must not unsend the list`);
    assert.equal(onReply.has("601"), true, `${body} keeps the list armed`);
  }
});

test("tiktok: valid next consumes synchronously and debounces duplicates", async () => {
  const onReply = new Map();
  const onReaction = new Map();
  const deps = {
    onReplyRegistry: onReply, onReactionRegistry: onReaction,
    log: () => {}, sleep: async () => {}, prefetchDownloads: false
  };
  const videos = Array.from({ length: 12 }, (_, i) => ttVideo(i + 1));
  tiktok._test.registerListSession([602], {
    keyword: "clip", videos: videos.slice(0, 10), restVideos: videos.slice(10),
    page: 1, seenIds: videos.slice(0, 10).map((v) => v.id)
  }, { commandName: "tiktok", event: { senderID: "u1", threadID: "t1" } }, deps);
  const Reply = onReply.get("602");

  let release;
  const gate = new Promise((r) => { release = r; });
  let replyCalls = 0;
  const unsent = [];
  const ctx = {
    event: { senderID: "u1", threadID: "t1", messageID: "req", body: "next" },
    message: {
      reply: async () => { replyCalls += 1; await gate; return { messageID: 603 }; }
    },
    Reply,
    api: { unsendMessage: async (id) => { unsent.push(id); } }
  };
  const first = tiktok._test.handleReply(ctx, deps);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(onReply.has("602"), false, "registration consumed before the advance finishes");
  const second = await tiktok._test.handleReply(ctx, deps);
  assert.equal(second, undefined, "concurrent duplicate is debounced");
  release();
  const sent = await first;
  assert.equal(replyCalls, 1, "only one next page was sent");
  assert.equal(String(sent.messageID), "603");
  assert.deepEqual(unsent, ["602"], "old list unsent once, by string id");
  assert.equal(onReply.has("603"), true, "new page registered under string key");
});

test("tiktok: reaction fails closed without a matching author", async () => {
  let edits = 0;
  const deps = {
    log: () => {},
    editMessage: async () => { edits += 1; },
    onReplyRegistry: new Map(), onReactionRegistry: new Map()
  };
  const base = {
    type: "tiktok-search", messageID: "701", threadID: "t1",
    keyword: "clip", videos: [ttVideo(1)], restVideos: [ttVideo(2)],
    page: 1, seenIds: ["1"], expiresAt: Date.now() + 60000
  };
  for (const [Reaction, userID] of [
    [{ ...base }, "u1"],                    // no author recorded
    [{ ...base, author: "u1" }, "u2"],      // wrong reactor
    [{ ...base, author: "u1" }, undefined]  // no reactor id (senderID is the bot)
  ]) {
    const out = await tiktok._test.onReactionRun({
      event: { messageID: "701", threadID: "t1", userID, senderID: undefined, reaction: "❤️", reactionID: 1 },
      Reaction,
      message: { reply: async () => ({ messageID: "x" }) },
      api: {}
    }, deps);
    assert.equal(out, undefined);
  }
  assert.equal(edits, 0, "no page advance without the list owner");
});

// ---------- sing (zkMedia) ----------

test("sing: list registers under string key with at timestamp", async () => {
  resetGlobals();
  const replies = [];
  await zkMedia.handleRequest({
    type: "audio",
    args: ["saiyara", "-c", "10"],
    message: {
      reply: async (text) => { replies.push(String(text)); return { messageID: 702 }; }
    },
    event: { senderID: "999", threadID: "t1", messageID: "req" },
    commandName: "sing",
    api: {}
  }, {
    searchYouTube: async () => ([
      { id: "abc12345678", title: "First Song", time: "4:00", channel: "Ch", thumbnail: "" },
      { id: "def12345678", title: "Second Song", time: "3:30", channel: "Ch", thumbnail: "" }
    ])
  });
  assert.equal(global.GoatBot.onReply.has("702"), true);
  assert.equal(global.GoatBot.onReply.has(702), false);
  const entry = global.GoatBot.onReply.get("702");
  assert.equal(entry.messageID, "702");
  assert.equal(typeof entry.at, "number");
});

test("sing: strict number, TTL, string author, non-promise unsend guard", async () => {
  resetGlobals();
  const results = [{ id: "abc12345678", title: "First Song", time: "4:00" }];
  const makeReply = (over = {}) => ({
    commandName: "sing", messageID: 703, author: "999",
    type: "audio", results, at: Date.now(), ...over
  });
  const run = async (Reply, body, senderID = 999) => {
    const unsent = [];
    const replies = [];
    await zkMedia.handleReply({
      type: "audio",
      event: { senderID, threadID: "t1", messageID: "req", body },
      message: {
        reply: async (t) => { replies.push(t); return { messageID: "x" }; },
        reaction: async () => {}
      },
      Reply,
      // Non-promise unsend return must not throw.
      api: { unsendMessage: (id) => { unsent.push(id); return undefined; } }
    }, {});
    return { unsent, replies };
  };

  // Wrong author: nothing consumed, nothing unsent.
  let Reply = makeReply();
  global.GoatBot.onReply.set("703", Reply);
  let out = await run(Reply, "1", "someone-else");
  assert.deepEqual(out.unsent, []);
  assert.equal(global.GoatBot.onReply.has("703"), true);

  // Numeric senderID matches string author; "1abc" cancels
  // (never picks 1), consumes and unsends by string id.
  global.GoatBot.onReply.set(703, { stale: true });
  out = await run(Reply, "1abc");
  assert.deepEqual(out.unsent, ["703"]);
  assert.equal(out.replies.length, 0, "cancel sends nothing");
  assert.equal(global.GoatBot.onReply.size, 0, "registration + stale duplicate deleted");

  // Expired list: a valid number downloads nothing.
  Reply = makeReply({ at: Date.now() - zkMedia.SING_REPLY_TTL_MS - 1000 });
  global.GoatBot.onReply.set("703", Reply);
  out = await run(Reply, "1");
  assert.deepEqual(out.unsent, ["703"]);
  assert.equal(out.replies.length, 0, "expired list sends nothing");
  assert.equal(global.GoatBot.onReply.size, 0);
});

// ---------- partial-number parses + listbox name ----------

function panelCtx(tag, extra = {}) {
  const replies = [];
  const reactions = [];
  seq += 1;
  return {
    replies,
    reactions,
    role: 2,
    args: [],
    event: {
      threadID: `${tag}-${seq}`, senderID: "admin1",
      messageID: `req${seq}`, isGroup: true, body: "", mentions: {}
    },
    message: mockMessage(replies, reactions, true),
    ...extra
  };
}
async function replyLatest(cmd, ctx, body) {
  const entry = [...global.GoatBot.onReply.values()].at(-1);
  assert.ok(entry, "a panel prompt is registered");
  return cmd.onReply({
    ...ctx,
    event: { ...ctx.event, body, messageID: `r${++seq}` },
    Reply: entry
  });
}

test("join pending: partial number joins nothing, prompt restored", async () => {
  resetGlobals();
  const calls = [];
  const ctx = panelCtx("join", {
    args: ["pending"],
    api: {
      getThreadList: async () => [{ threadID: "111", name: "Pending Group", isGroup: true }],
      handleMessageRequest: async (tid, accept) => { calls.push([tid, accept]); }
    }
  });
  await joinCmd.onStart(ctx);
  assert.match(ctx.replies.at(-1), /Pending Group/);
  await replyLatest(joinCmd, ctx, "1abc");
  assert.deepEqual(ctx.reactions, ["❌"]);
  assert.deepEqual(calls, [], "1abc must not join group 1");
  await replyLatest(joinCmd, ctx, "1");
  assert.deepEqual(calls, [["111", true]]);
  assert.match(ctx.replies.at(-1), /Joined: Pending Group/);
});

test("settings unban: partial number unbans nobody", async () => {
  resetGlobals();
  const calls = [];
  const ctx = panelCtx("settings", {
    usersData: {
      getName: async (uid) => `User ${uid}`,
      getAll: async () => [{ userID: "777", name: "Bad User", banned: { status: true } }],
      set: async (uid, value) => { calls.push([uid, value]); }
    },
    threadsData: { getAll: async () => [], set: async () => {} },
    api: { getCurrentUserID: () => "bot1" }
  });
  await settingsCmd.onStart(ctx);
  await replyLatest(settingsCmd, ctx, "7");
  assert.match(ctx.replies.at(-1), /Bad User/);
  await replyLatest(settingsCmd, ctx, "1abc");
  assert.deepEqual(ctx.reactions, ["❌"]);
  assert.deepEqual(calls, [], "1abc must not unban row 1");
  await replyLatest(settingsCmd, ctx, "1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "777");
});

test("acp reject: partial number rejects nobody", async () => {
  resetGlobals();
  const calls = [];
  const api = {
    getFriendRequests: async () => [{ userID: "555", name: "Requester" }],
    handleFriendRequest: async (uid, accept) => { calls.push([uid, accept]); }
  };
  let ctx = panelCtx("acp", { args: ["reject", "1abc"], api });
  await acpCmd.onStart(ctx);
  assert.deepEqual(ctx.reactions, ["❌"]);
  assert.deepEqual(calls, [], "reject 1abc must not reject row 1");
  ctx = panelCtx("acp", { args: ["reject", "1"], api });
  await acpCmd.onStart(ctx);
  assert.deepEqual(calls, [["555", false]]);
});

test("listbox groupName: name/threadName/participants fallback like join", () => {
  const { groupName } = listboxCmd._test;
  assert.equal(groupName({ name: "  Alpha ", threadName: "Beta" }), "Alpha");
  assert.equal(groupName({ threadName: "Beta" }), "Beta");
  assert.equal(
    groupName({ participants: [{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }] }),
    "A, B, C"
  );
  assert.equal(groupName({ name: " ", participants: [{ name: "A" }] }), "A");
  assert.equal(groupName({}), "Unnamed group");
  assert.equal(groupName(null), "Unnamed group");
});
