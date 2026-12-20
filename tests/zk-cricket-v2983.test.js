"use strict";

// v2.9.83: ZK Zihad's own cricket file (cric.js v8.0,
// ~/workspace/cric-user.js) added as scripts/cmds/
// cricket.js. His rule: "code Kono change korba nah
// shudu simple design koro" — logic/data/API code
// byte-identical; ONLY reply-text formatting
// simplified (heavy emoji/box decoration removed,
// short plain lines, every data field kept).
// Compat: his global.GoatBot.onReply.set(info.
// messageID, { commandName, ... }) registration
// already matches this fork (handlerEvents onReply
// reads Reply.commandName), so no registration
// change was needed. Deps: axios only (present).
//
// Tests drive onStart/onReply with axios stubbed to
// ESPN fixtures (Cricbuzz stubbed down, so the ESPN
// source wins, same as his source order).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const axios = require("axios");

const now = Date.now();
const LIST = {
  matches: [
    {
      objectId: 123,
      series: { objectId: 9, longName: "India tour of Bangladesh" },
      format: "T20",
      state: "LIVE",
      statusText: "Bangladesh need 21 off 12 balls",
      startTime: new Date(now - 3600000).toISOString(),
      ground: { name: "Shere Bangla National Stadium, Mirpur" },
      teams: [
        { team: { longName: "India" }, score: "200/6", scoreInfo: "20 ov" },
        { team: { longName: "Bangladesh" }, score: "180/5", scoreInfo: "18 ov" }
      ]
    },
    {
      objectId: 124,
      series: { objectId: 9, longName: "India tour of Bangladesh" },
      format: "ODI",
      state: "PRE",
      statusText: "Match starts at 1:30 PM",
      startTime: new Date(now + 2 * 3600000).toISOString(),
      ground: { name: "Zahur Ahmed Chowdhury Stadium, Chattogram" },
      teams: [
        { team: { longName: "Bangladesh" }, score: "", scoreInfo: "" },
        { team: { longName: "India" }, score: "", scoreInfo: "" }
      ]
    },
    {
      objectId: 125,
      series: { objectId: 7, longName: "Ashes" },
      format: "Test",
      state: "POST",
      statusText: "Australia won by 5 wickets",
      startTime: new Date(now - 86400000).toISOString(),
      ground: { name: "MCG, Melbourne" },
      teams: [
        { team: { longName: "England" }, score: "300", scoreInfo: "" },
        { team: { longName: "Australia" }, score: "302/5", scoreInfo: "80 ov" }
      ]
    }
  ]
};

const DETAIL = {
  content: {
    livePerformance: {
      batsmen: [
        { player: { objectId: 11, longName: "Litton Das" }, runs: 45, balls: 30, fours: 5, sixes: 1, strikerate: 150, isStriker: true },
        { player: { objectId: 12, longName: "Towhid Hridoy" }, runs: 20, balls: 15, fours: 2, sixes: 0, strikerate: 133.33 }
      ],
      bowlers: [
        { player: { objectId: 21, longName: "Jasprit Bumrah" }, overs: "4.2", maidens: 0, conceded: 30, wickets: 2, economy: 7.5, isCurrent: true },
        { player: { objectId: 22, longName: "Hardik Pandya" }, overs: "3", maidens: 0, conceded: 25, wickets: 0, economy: 8.33 }
      ],
      partnership: { runs: 50, balls: 30 }
    }
  }
};

axios.get = async (url) => {
  const u = String(url);
  if (u.includes("cricbuzz.com")) throw new Error("cricbuzz down (test stub)");
  if (u.includes("/matches/current")) return { data: LIST };
  if (u.includes("/match/home")) return { data: DETAIL };
  throw new Error("unexpected url (test stub): " + u);
};

global.GoatBot = { onReply: new Map(), config: { adminBot: [] } };

const cricket = require("../scripts/cmds/cricket.js");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "scripts", "cmds", "cricket.js"), "utf8");

function makeCtx() {
  const replies = [];
  const unsent = [];
  let seq = 0;
  return {
    replies,
    unsent,
    message: {
      reply: async (text, cb) => {
        replies.push(String(text && text.body !== undefined ? text.body : text));
        const info = { messageID: "m" + (++seq) };
        if (typeof cb === "function") cb(null, info);
        return info;
      },
      unsend: async (id) => { unsent.push(id); }
    },
    threadsData: { get: async () => ({ adminIDs: [] }) },
    api: { sendMessage: async () => {} },
    event: { threadID: "t1", senderID: "u1", body: "" },
    commandName: "cricket"
  };
}

test("v2.9.83: package version + cricket config untouched (his)", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(cricket.config.name, "cricket");
  assert.deepEqual(cricket.config.aliases, ["cric", "score"]);
  assert.equal(cricket.config.author, "Zihad");
  assert.equal(cricket.config.category, "sports");
  assert.equal(cricket.config.version, "8.0");
  assert.equal(typeof cricket.onStart, "function");
  assert.equal(typeof cricket.onReply, "function");
  assert.equal(typeof cricket.onLoad, "function");
});

test("v2.9.83: his logic/API code present, heavy decoration gone", () => {
  // His multi-source logic markers (byte-identical code).
  assert.ok(SOURCE.includes("hs-consumer-api.espncricinfo.com/v1/pages/matches/current"));
  assert.ok(SOURCE.includes("CB_PAGES"));
  assert.ok(SOURCE.includes("api.cricapi.com/v1/currentMatches"));
  assert.ok(SOURCE.includes("global.GoatBot.onReply.set(info.messageID, { commandName: commandName"));
  assert.ok(SOURCE.includes("function fmtCard(h, d)"));
  assert.ok(SOURCE.includes("function pickMatches(list, mode, filt)"));
  // Simple design: no box borders / heavy emoji decoration left.
  for (const deco of ["━━", "🏏", "📢", "🔴", "▶", "🎯", "🏆", "🕒", "↩️", "🔥", "⏸"]) {
    assert.ok(!SOURCE.includes(deco), "decoration still present: " + deco);
  }
});

test("v2.9.83: match list is simple, keeps every field, registers onReply", async () => {
  const ctx = makeCtx();
  await cricket.onStart({ ...ctx, args: [] });
  const page = ctx.replies[ctx.replies.length - 1];
  assert.ok(page.includes("এখন লাইভ ম্যাচ [1-1 / 1]"), page);
  assert.ok(page.includes("1. LIVE • T20"), page);
  assert.ok(page.includes("India tour of Bangladesh"), page);
  assert.ok(page.includes("India  200/6 (20 ov)"), page);
  assert.ok(page.includes("Bangladesh  180/5 (18 ov)"), page);
  assert.ok(page.includes("Bangladesh need 21 off 12 balls"), page);
  assert.ok(page.includes("নম্বর (যেমন 2) → লাইভ কার্ড"), page);
  assert.ok(!page.includes("━━"), page);
  const reg = global.GoatBot.onReply.get("m" + ctx.replies.length);
  assert.ok(reg, "onReply registration missing");
  assert.equal(reg.commandName, "cricket");
  assert.deepEqual(reg.ids, ["123"]);
  assert.equal(reg.page, 0);
});

test("v2.9.83: onReply number -> scorecard with all figures, plain lines", async () => {
  const ctx = makeCtx();
  await cricket.onStart({ ...ctx, args: [] });
  const Reply = global.GoatBot.onReply.get("m" + ctx.replies.length);
  const ctx2 = makeCtx();
  await cricket.onReply({ ...ctx2, event: { threadID: "t1", senderID: "u1", body: "1" }, Reply });
  const card = ctx2.replies[ctx2.replies.length - 1];
  assert.ok(card.includes("India vs Bangladesh"), card);
  assert.ok(card.includes("Bangladesh need 21 off 12 balls"), card);
  assert.ok(card.includes("Bangladesh — ব্যাটিং"), card);
  assert.ok(card.includes("180-5 (18)"), card);
  assert.ok(card.includes("CRR 10.00"), card);
  assert.ok(card.includes("P'SHIP 50 (30)"), card);
  assert.ok(card.includes("ব্যাটার (এখন ক্রিজে):"), card);
  assert.ok(card.includes("Litton Das (স্ট্রাইকে) — 45 (30), 4s 5, 6s 1, SR 150.00"), card);
  assert.ok(card.includes("Towhid Hridoy (নন-স্ট্রাইকে) — 20 (15), 4s 2, 6s 0, SR 133.33"), card);
  assert.ok(card.includes("বোলার (India — বোলিং):"), card);
  assert.ok(card.includes("Jasprit Bumrah (এখন বল করছে) — 4.2-0-30-2, ECO 7.50"), card);
  assert.ok(card.includes("Hardik Pandya — 3-0-25-0, ECO 8.33"), card);
  assert.ok(!card.includes("🏏") && !card.includes("🎯"), card);
});

test("v2.9.83: next list keeps BD time + countdown; bad number replies plain", async () => {
  const ctx = makeCtx();
  await cricket.onStart({ ...ctx, args: ["next"] });
  const page = ctx.replies[ctx.replies.length - 1];
  assert.ok(page.includes("আসন্ন ম্যাচ (বাংলাদেশ সময়) [1-1 / 1]"), page);
  assert.ok(page.includes("1. আসন্ন • ODI"), page);
  assert.ok(page.includes("(BD)"), page);
  assert.ok(page.includes("আর "), page);
  const Reply = global.GoatBot.onReply.get("m" + ctx.replies.length);
  const ctx2 = makeCtx();
  await cricket.onReply({ ...ctx2, event: { threadID: "t1", senderID: "u1", body: "5" }, Reply });
  assert.equal(ctx2.replies[ctx2.replies.length - 1], "ম্যাচের তথ্য পাওয়া যায়নি।");
});

test("v2.9.83: test command reports his counts/source plainly", async () => {
  const ctx = makeCtx();
  await cricket.onStart({ ...ctx, args: ["test"] });
  const out = ctx.replies[ctx.replies.length - 1];
  assert.ok(out.includes("cricket.js v8.0"), out);
  assert.ok(out.includes("ম্যাচ পাওয়া গেছে: 3 (লাইভ 1 • আসন্ন 1 • শেষ 1)"), out);
  assert.ok(out.includes("সোর্স: fromEspn"), out);
});
