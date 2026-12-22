"use strict";
/**
 * ZK Bot v3.4.5 batch D — command error behaviour.
 * Media failures are a ❌ reaction only (no error text);
 * non-media failures keep a short box with no raw
 * err.message; help shows Usage for guide.en.body commands.
 * Run: node --test tests/zk-v345-command-errors.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const CMD = (n) => path.join(FORK, "scripts/cmds", n);
const SECRET = "SECRET_RAW_ERROR_XYZ";
const boom = () => { throw new Error(SECRET); };

// Globals some commands destructure at load time. Note:
// no configCommands — rankup must still load (defaults).
global.utils = {
  getPrefix: () => "_",
  getStreamFromURL: async () => null,
  getStreamsFromAttachment: async () => [],
  getExtFromUrl: () => "png",
  getTime: () => "",
  drive: { getFile: async () => null },
  uploadImgbb: async () => { throw new Error(SECRET); },
  removeHomeDir: (s) => String(s),
  log: { err: () => {}, info: () => {} }
};
global.GoatBot = {
  commands: new Map(),
  aliases: new Map(),
  config: { prefix: "_", language: "en", adminBot: ["admin1"] },
  onReply: new Map(),
  onReaction: new Map()
};
global.client = {};

const EVENT = {
  messageID: "m1", threadID: "t1", senderID: "u1",
  attachments: [], mentions: {}, body: "", isGroup: true
};

function mockMessage() {
  const m = {
    replies: [], reactions: [], errCalls: [], unsent: [], syntax: 0,
    reply: async (payload, cb) => {
      m.replies.push(payload);
      const info = { messageID: `r${m.replies.length}` };
      if (typeof cb === "function") cb(null, info);
      return info;
    },
    reaction: async (emoji, id) => { m.reactions.push([emoji, id]); },
    err: (e) => { m.errCalls.push(e); },
    unsend: async (id) => { m.unsent.push(id); },
    SyntaxError: async () => { m.syntax++; return { messageID: "syntax" }; }
  };
  return m;
}
const getLang = (key, ...a) => `${key}${a.length ? " " + a.join(" ") : ""}`;
const repliesText = (m) => JSON.stringify(m.replies, (k, v) => (v && v.readable ? "[stream]" : v));

function assertCrossOnly(m, label) {
  assert.deepEqual(m.reactions, [["❌", "m1"]], `${label}: exactly one ❌ reaction`);
  assert.equal(m.replies.length, 0, `${label}: no error text reply, got ${repliesText(m)}`);
  assert.equal(m.errCalls.length, 0, `${label}: message.err not used`);
}
function assertShortBoxNoSecret(m, label) {
  assert.equal(m.errCalls.length, 0, `${label}: message.err not used`);
  assert.ok(m.replies.length >= 1, `${label}: short failure reply sent`);
  assert.ok(!repliesText(m).includes(SECRET), `${label}: raw err.message leaked: ${repliesText(m)}`);
}

async function withFetchThrow(fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => boom();
  try { return await fn(); } finally { globalThis.fetch = orig; }
}

// ---------- help guide.en.body ----------
test("help: Usage shown for guide.en.body commands", () => {
  const help = require(CMD("help.js"));
  const cases = [
    ["setname.js", /Usage: _setname <nick name>/],
    ["setleave.js", /Usage: _setleave on/],
    ["setwelcome.js", /Usage: _setwelcome text/],
    ["customrankcard.js", /Usage: _customrankcard \[maincolor/]
  ];
  for (const [file, re] of cases) {
    const cfg = require(CMD(file)).config;
    const details = help._test.formatCommandDetails(cfg, "_");
    assert.match(details, re, `${file} usage line`);
    assert.match(details, /Author:/, `${file} author kept`);
    assert.match(details, /Version:/, `${file} version kept`);
  }
  // String and {en:string} shapes still work.
  const base = { name: "x", author: "A", version: "1", role: 0, countDown: 3, category: "c", description: { en: "d" }, aliases: [] };
  assert.match(help._test.formatCommandDetails({ ...base, guide: "{pn} hi" }, "_"), /Usage: _x hi/);
  assert.match(help._test.formatCommandDetails({ ...base, guide: { en: "{pn} hi" } }, "_"), /Usage: _x hi/);
  assert.match(help._test.formatCommandDetails({ ...base, guide: { body: "{pn} hi" } }, "_"), /Usage: _x hi/);
});

// ---------- media failure = ❌ only ----------
test("media: lyrics/songinfo failure is ❌ only, usage stays", async () => {
  const lyrics = require(CMD("lyrics.js"));
  const songinfo = require(CMD("songinfo.js"));
  await withFetchThrow(async () => {
    const m1 = mockMessage();
    await lyrics.onStart({ args: ["uniquebatchdsong"], message: m1, event: EVENT, api: {} });
    assertCrossOnly(m1, "lyrics");
    const m2 = mockMessage();
    await songinfo.onStart({ args: ["uniquebatchdsong"], message: m2, event: EVENT, api: {} });
    assertCrossOnly(m2, "songinfo");
  });
  const m3 = mockMessage();
  await lyrics.onStart({ args: [], message: m3, event: EVENT, api: {} });
  assert.match(repliesText(m3), /Enter a song name/, "lyrics usage text stays");
  assert.equal(m3.reactions.length, 0);
});

test("media: meme/wallpaper/qr/appstore/pinterest/define-style deps failure is ❌ only", async () => {
  const fetchImpl = async () => boom();
  const runs = [
    ["meme", require(CMD("meme.js"))._test.run, { args: [] }],
    ["wallpaper", require(CMD("wallpaper.js"))._test.run, { args: ["seedx"] }],
    ["qr", require(CMD("qr.js"))._test.run, { args: ["hello"] }],
    ["pinterest", require(CMD("pinterest.js"))._test.run, { args: ["uniquebatchdquery"] }]
  ];
  for (const [label, run, extra] of runs) {
    const m = mockMessage();
    await run({ ...extra, message: m, event: EVENT, api: {} }, { fetchImpl, cleanupDelayMs: 0 });
    assertCrossOnly(m, label);
  }
  const appstore = require(CMD("appstore.js"));
  const m = mockMessage();
  await appstore._test.run(
    { args: ["someapp"], message: m, event: EVENT, api: {}, commandName: "appstore", envCommands: { appstore: { limitResult: 3 } }, getLang },
    { fetchImpl }
  );
  assertCrossOnly(m, "appstore");
  const m2 = mockMessage();
  await appstore._test.run(
    { args: [], message: m2, event: EVENT, api: {}, commandName: "appstore", envCommands: { appstore: {} }, getLang },
    { fetchImpl }
  );
  assert.match(repliesText(m2), /missingKeyword/, "appstore missing-args text stays");
});

test("media: texttoimage/emojimix/emojimean/setavt failure is ❌ only", async () => {
  await withFetchThrow(async () => {
    const m1 = mockMessage();
    await require(CMD("texttoimage.js")).onStart({ args: ["a", "cat"], message: m1, event: EVENT, api: {}, getLang });
    assert.deepEqual(m1.reactions, [["❌", "m1"]], "texttoimage ❌");
    assert.ok(!repliesText(m1).includes(SECRET) && !/error/i.test(repliesText(m1)), "texttoimage no error text");

    const m2 = mockMessage();
    await require(CMD("emojimix.js")).onStart({ args: ["😀", "🔥"], message: m2, event: EVENT, api: {} });
    assertCrossOnly(m2, "emojimix");

    const m3 = mockMessage();
    await require(CMD("emojimean.js")).onStart({
      args: ["🦄"], message: m3, event: EVENT, api: {}, getLang, commandName: "emojimean",
      threadsData: { get: async () => ({ data: {} }) }
    });
    assertCrossOnly(m3, "emojimean");

    const m4 = mockMessage();
    await require(CMD("setavt.js")).onStart({ args: ["https://example.com/x.jpg"], message: m4, event: EVENT, api: {}, getLang });
    assertCrossOnly(m4, "setavt");
  });
  const m5 = mockMessage();
  await require(CMD("emojimix.js")).onStart({ args: ["😀"], message: m5, event: EVENT, api: {} });
  assert.equal(m5.syntax, 1, "emojimix usage (SyntaxError) stays");
});

test("music: onReply expired/invalid/empty is ❌ only; failure does not double-❌", async () => {
  const music = require(CMD("music.js"));
  const tracks = [{ title: "One" }, { title: "Two" }];
  const cases = [
    ["expired", { messageID: "l1", tracks, at: Date.now() - 10 * 60 * 1000 }, "1"],
    ["invalid", { messageID: "l1", tracks, at: Date.now() }, "9"],
    ["non-numeric", { messageID: "l1", tracks, at: Date.now() }, "hello"],
    ["empty", { messageID: "l1", tracks: [], at: Date.now() }, "1"]
  ];
  for (const [label, Reply, body] of cases) {
    const m = mockMessage();
    await music.onReply({ event: { ...EVENT, body }, message: m, Reply, api: {} });
    assertCrossOnly(m, `music ${label}`);
  }
  const m = mockMessage();
  const api = { searchMusic: async () => boom() };
  await music.onStart({ args: ["uniquebatchdsong"], message: m, event: EVENT, api });
  assert.deepEqual(m.reactions.map(([e]) => e), ["⏳", "❌"], "music single ❌ (no double-react)");
  assert.equal(m.replies.length, 0, "music no error text");
});

// ---------- message.err raw leaks ----------
test("callad/customrankcard/rules: failure is short box, no message.err/raw leak", async () => {
  const rules = require(CMD("rules.js"));
  const m1 = mockMessage();
  await rules.onStart({
    role: 1, args: ["add", "no", "spam"], message: m1, event: EVENT, getLang, commandName: "rules",
    threadsData: { get: async () => [], set: async () => boom() }
  });
  assertShortBoxNoSecret(m1, "rules");

  const crc = require(CMD("customrankcard.js"));
  const m2 = mockMessage();
  await crc.onStart({
    args: ["reset"], message: m2, event: EVENT, getLang,
    threadsData: { get: async () => ({}), set: async () => boom() },
    usersData: {}, envCommands: {}
  });
  assertShortBoxNoSecret(m2, "customrankcard");

  const callad = require(CMD("callad.js"));
  const m3 = mockMessage();
  await callad.onReply({
    args: ["hi"], event: EVENT, message: m3, getLang, commandName: "callad",
    Reply: { type: "userCallAdmin", threadID: "t9", messageIDSender: "m0" },
    usersData: { getName: async () => "Admin" },
    api: { sendMessage: (form, tid, cb) => cb(new Error(SECRET)) }
  });
  assertShortBoxNoSecret(m3, "callad");
});

// ---------- item 4 guards ----------
test("eval syntax error is ❌ only; setname loop guarded; autosetname countDown; rankup loads with defaults", async () => {
  const evalCmd = require(CMD("eval.js"));
  const m1 = mockMessage();
  await evalCmd.onStart({ args: ["const", "=", ";"], message: m1, event: EVENT, api: {}, getLang });
  assertCrossOnly(m1, "eval syntax");

  const setname = require(CMD("setname.js"));
  const calls = [];
  const m2 = mockMessage();
  await setname.onStart({
    args: ["@A", "@B", "@C", "Nick"], message: m2, getLang,
    event: { ...EVENT, mentions: { u1: "@A", u2: "@B", u3: "@C" } },
    usersData: { getName: async () => "Name" },
    api: { changeNickname: async (nick, tid, uid) => { calls.push(uid); if (uid === "u2") boom(); } }
  });
  assert.deepEqual(calls, ["u1", "u2", "u3"], "setname continues past a failed target");
  assert.match(repliesText(m2), /error/, "setname reports failure once");

  assert.equal(require(CMD("autosetname.js")).config.countDown, 5, "autosetname countDown");
  const rankup = require(CMD("rankup.js")); // loaded above without configCommands
  assert.equal(rankup.config.name, "rankup");
});

test("backupdata/moon: streams carry error handlers, ensureDir present", async () => {
  const backup = require(CMD("backupdata.js"));
  const m1 = mockMessage();
  const empty = { getAll: async () => ({}) };
  await backup.onStart({ message: m1, getLang, threadsData: empty, usersData: empty, dashBoardData: empty, globalData: empty });
  const atts = m1.replies[0].attachment;
  assert.equal(atts.length, 4);
  for (const s of atts) { assert.ok(s.listenerCount("error") >= 1, "backup stream error handler"); s.destroy(); }
  assert.match(fs.readFileSync(CMD("backupdata.js"), "utf8"), /ensureDir/);

  const moon = require(CMD("moon.js"));
  await withFetchThrow(async () => {
    const m2 = mockMessage();
    await moon.onStart({ args: [], message: m2, event: EVENT, api: {} });
    const att = m2.replies[0]?.attachment;
    assert.ok(att && att.listenerCount("error") >= 1, "moon stream error handler");
    assert.ok(!repliesText(m2).includes(SECRET), "moon no raw leak");
    att.destroy();
  });
});

// ---------- non-media err.message leaks ----------
test("define/namaz/quran/weather/gpt/translate: short failure, no raw err.message", async () => {
  const define = require(CMD("define.js"));
  const m1 = mockMessage();
  await define._test.run({ args: ["serendipity"], message: m1, event: EVENT, api: {} }, { fetchImpl: async () => boom() });
  assertShortBoxNoSecret(m1, "define");

  await withFetchThrow(async () => {
    const m2 = mockMessage();
    await require(CMD("namaz.js")).onStart({ args: ["Dhaka"], message: m2, event: EVENT, api: {} });
    assertShortBoxNoSecret(m2, "namaz");
    const m3 = mockMessage();
    await require(CMD("quran.js")).onStart({ args: ["2:255"], message: m3, event: EVENT, api: {} });
    assertShortBoxNoSecret(m3, "quran");
    const m4 = mockMessage();
    await require(CMD("weather.js")).onStart({ args: ["Dhaka"], message: m4, event: EVENT, api: {} });
    assertShortBoxNoSecret(m4, "weather");
    const m5 = mockMessage();
    await require(CMD("gpt.js")).onStart({ args: ["draw", "a", "cat"], message: m5, event: EVENT, api: {} });
    assertShortBoxNoSecret(m5, "gpt draw");
  });

  const translate = require(CMD("translate.js"));
  const m6 = mockMessage();
  await translate._test.translateAndSendMessage("hello batch d", "bn", m6, getLang, {
    fetchImpl: async () => boom(), sleep: async () => {}, aiRetryDelayMs: 0
  });
  assertShortBoxNoSecret(m6, "translate");
  assert.match(repliesText(m6), /Could not translate/);

  // raw/news: no err.message in any reply path (source check —
  // raw uploads via axios to external paste services).
  for (const f of ["raw.js", "news.js"]) {
    const src = fs.readFileSync(CMD(f), "utf8");
    assert.doesNotMatch(src, /message\.reply\([^)]*(err|e)\.message/, `${f} reply leak`);
    assert.doesNotMatch(src, /message\.err\(/, `${f} message.err`);
  }
});
