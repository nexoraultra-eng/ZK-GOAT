"use strict";

/**
 * ZK Bot v3.4.0 pack A (fun/games) tests — zkPackFun.
 * NOTE: the task list names 45 commands (it said 42);
 * all 45 named commands are built and asserted here.
 * Run: node --test tests/zk-v340-packfun.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pack = require(path.join(FORK, "scripts/cmds/assets/zkPackFun.js"));

const NAMES = "coin dice rps eightball slot trivia truth dare ship lovecalc hackprank choose randompick rollnumber lottery scratch wheel bottle kiss hug slap pat wink dance roast compliment pickup dadjoke pun riddle quiz mathquiz scramble hangman tictactoe reactiontest typingtest luck fortune horoscope zodiac compatibility crushrate iqtest superpower".split(" ");

let seq = 0;
function mockCtx(args = [], extra = {}) {
  seq += 1;
  const replies = [];
  const reactions = [];
  const ctx = {
    args,
    event: {
      threadID: `t${seq}`,
      senderID: `u${seq}`,
      messageID: `m${seq}`,
      mentions: {},
      body: args.join(" "),
      ...(extra.event || {})
    },
    message: {
      reply: async (body) => {
        replies.push(String(body && body.body ? body.body : body));
        return { messageID: `sent${seq}-${replies.length}` };
      },
      reaction: async (emoji, id) => { reactions.push([emoji, id]); }
    },
    api: {},
    usersData: {},
    threadsData: {},
    role: 0
  };
  ctx.replies = replies;
  ctx.reactions = reactions;
  ctx.last = () => replies[replies.length - 1] || "";
  return ctx;
}
// Deterministic seeded random (mulberry32).
function seeded(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const zero = () => 0; // always first pick / minimum

async function run(name, args, deps = { random: seeded() }, extra) {
  const ctx = mockCtx(args, extra);
  await pack.command(name)._test.run(ctx, deps);
  return ctx;
}

test("registry holds every named command, no extras", () => {
  assert.equal(NAMES.length, 45);
  assert.deepEqual([...pack._test.names].sort(), [...NAMES].sort());
});

test("wrapper files exist with exact format and valid configs", () => {
  for (const name of NAMES) {
    const file = path.join(FORK, "scripts/cmds", `${name}.js`);
    const src = fs.readFileSync(file, "utf8");
    const title = name[0].toUpperCase() + name.slice(1);
    assert.equal(src, `"use strict";\n// ${title} — ZK Bot (by ZK Zihad)\nconst pack = require("./assets/zkPackFun.js");\nmodule.exports = pack.command("${name}");\n`, name);
    const cmd = require(file);
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(cmd.config.countDown, 3);
    assert.equal(cmd.config.role, 0);
    assert.ok(["fun", "game"].includes(cmd.config.category), name);
    assert.ok(cmd.config.description.en.length > 3, name);
    assert.equal(cmd.config.shortDescription, cmd.config.description.en);
    assert.ok(cmd.config.guide.en.includes("{pn}"), name);
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd.onReply, "function");
  }
});

// Success args for every command (games are started here;
// their answer flow is tested separately below).
const SUCCESS_ARGS = {
  coin: ["heads"], dice: ["2d6"], rps: ["rock"], eightball: ["Will", "I", "win?"],
  slot: [], trivia: [], truth: [], dare: [], ship: ["Ali", "+", "Rina"],
  lovecalc: ["Ali", "+", "Rina"], hackprank: ["@Rina"], choose: ["pizza", "|", "burger"],
  randompick: ["Ali", "Rina", "Karim"], rollnumber: ["10", "20"], lottery: [],
  scratch: [], wheel: [], bottle: ["Ali", "Rina", "Karim"], kiss: ["@Rina"],
  hug: ["@Rina"], slap: ["@Rina"], pat: ["@Rina"], wink: ["@Rina"], dance: ["@Rina"],
  roast: ["@Rina"], compliment: ["@Rina"], pickup: [], dadjoke: [], pun: [],
  riddle: [], quiz: [], mathquiz: [], scramble: [], hangman: [], tictactoe: [],
  reactiontest: [], typingtest: [], luck: [], fortune: [], horoscope: ["leo"],
  zodiac: ["15-08"], compatibility: ["Ali", "+", "Rina"], crushrate: ["Rina"],
  iqtest: [], superpower: []
};

test("every command succeeds with a boxed reply", async () => {
  for (const name of NAMES) {
    const deps = { random: seeded(7), setTimeout: () => ({ unref() {} }) };
    const ctx = await run(name, SUCCESS_ARGS[name], deps);
    assert.ok(ctx.replies.length >= 1, `${name} replied`);
    assert.match(ctx.last(), /^┌───── /, name);
    assert.match(ctx.last(), /└──────────⬤$/, name);
    assert.doesNotMatch(ctx.last(), /Usage:/, name);
  }
});

test("arg commands show short usage when args are missing/invalid", async () => {
  const cases = {
    rps: [], eightball: [], ship: [], lovecalc: [], compatibility: [],
    choose: ["only"], randompick: ["only"], kiss: [], hug: [], slap: [],
    pat: [], wink: [], dance: [], horoscope: [], zodiac: ["hello"],
    crushrate: [], coin: ["edge"], dice: ["abc"], rollnumber: ["x"]
  };
  for (const [name, args] of Object.entries(cases)) {
    const ctx = await run(name, args);
    assert.match(ctx.last(), /Usage:/, name);
  }
  const badSign = await run("horoscope", ["banana"]);
  assert.match(badSign.last(), /Usage:/);
});

test("coin/dice/rps/slot/lottery results are sane with seeded random", async () => {
  assert.match((await run("coin", [], { random: zero })).last(), /Heads/);
  const dice = await run("dice", ["2d6"], { random: zero });
  assert.match(dice.last(), /1 \+ 1/);
  assert.match(dice.last(), /Total: 2/);
  assert.match((await run("dice", ["20"], { random: zero })).last(), /🎲 1/);
  // bot picks rock with zero random -> rock draws, paper wins
  assert.match((await run("rps", ["rock"], { random: zero })).last(), /Draw/);
  assert.match((await run("rps", ["paper"], { random: zero })).last(), /You win/);
  assert.match((await run("slot", [], { random: zero })).last(), /JACKPOT/);
  const lotto = await run("lottery", [], { random: seeded(3) });
  const nums = lotto.last().match(/🎟️ ([\d -]+)/)[1].split(" - ").map(Number);
  assert.equal(nums.length, 6);
  assert.equal(new Set(nums).size, 6);
  assert.ok(nums.every((n) => n >= 1 && n <= 49));
  const roll = await run("rollnumber", ["5", "5"], { random: seeded() });
  assert.match(roll.last(), /🔢 5/);
});

test("ship/lovecalc/compatibility/crushrate are deterministic", async () => {
  for (const name of ["ship", "lovecalc", "compatibility"]) {
    const a = await run(name, ["Ali", "+", "Rina"]);
    const b = await run(name, ["Rina", "+", "Ali"]);
    const pct = (s) => s.match(/(\d+)%/)[1];
    assert.equal(pct(a.last()), pct(b.last()), `${name} order-insensitive`);
    assert.ok(Number(pct(a.last())) >= 0 && Number(pct(a.last())) <= 100);
  }
  const c1 = await run("crushrate", ["Rina"]);
  const c2 = await run("crushrate", ["Rina"]);
  assert.equal(c1.last(), c2.last());
  // mentions work as names
  const m = await run("ship", [], { random: seeded() },
    { event: { mentions: { 1: "@Ali", 2: "@Rina" } } });
  assert.match(m.last(), /Ali \+ Rina/);
});

test("hackprank is clearly a simulation", async () => {
  const ctx = await run("hackprank", ["@Rina"], { random: zero });
  assert.match(ctx.last(), /PRANK/);
  assert.match(ctx.last(), /simulation/);
  assert.match(ctx.last(), /No real data/);
});

test("zodiac and horoscope logic", async () => {
  assert.match((await run("zodiac", ["15-08"])).last(), /Leo/);
  assert.match((await run("zodiac", ["01-01"])).last(), /Capricorn/);
  assert.match((await run("zodiac", ["25-12"])).last(), /Capricorn/);
  assert.match((await run("horoscope", ["leo"])).last(), /Leo today/);
});

// Interactive games: start + answer via args (fallback path).
async function play(name, answerArgs, deps = { random: zero }) {
  const ctx = mockCtx([]);
  const cmd = pack.command(name);
  await cmd._test.run(ctx, deps);
  const started = ctx.last();
  ctx.args = answerArgs;
  await cmd._test.run(ctx, deps);
  return { ctx, started };
}

test("trivia/quiz/riddle/mathquiz/scramble answer flow", async () => {
  // zero random -> first item each time
  let g = await play("trivia", ["answer", "b"]); // Mars is option B
  assert.match(g.started, /Red Planet/);
  assert.match(g.ctx.last(), /Correct/);
  g = await play("trivia", ["answer", "a"]);
  assert.match(g.ctx.last(), /Wrong\. Answer: B\) Mars/);
  g = await play("quiz", ["answer", "water"]);
  assert.match(g.ctx.last(), /Correct/);
  g = await play("riddle", ["answer", "piano"]);
  assert.match(g.ctx.last(), /Correct/);
  g = await play("riddle", ["answer", "banana"]);
  assert.match(g.ctx.last(), /Wrong/);
  // mathquiz with zero random: op +, a=3, b=2 -> 5
  g = await play("mathquiz", ["answer", "5"]);
  assert.match(g.started, /3 \+ 2/);
  assert.match(g.ctx.last(), /Correct/);
  // scramble first word banana (scrambled form differs)
  g = await play("scramble", ["answer", "banana"]);
  assert.match(g.ctx.last(), /Correct/);
  assert.doesNotMatch(g.started, /BANANA/);
});

test("answer without a running game asks to start", async () => {
  const ctx = await run("trivia", ["answer", "a"]);
  assert.match(ctx.last(), /No game running/);
});

test("hangman letter flow, win and lose", async () => {
  const cmd = pack.command("hangman");
  const ctx = mockCtx([]);
  await cmd._test.run(ctx, { random: zero }); // word: banana
  assert.match(ctx.last(), /_ _ _ _ _ _/);
  ctx.args = ["answer", "a"];
  await cmd._test.run(ctx, { random: zero });
  assert.match(ctx.last(), /_ A _ A _ A/);
  ctx.args = ["answer", "z"];
  await cmd._test.run(ctx, { random: zero });
  assert.match(ctx.last(), /Wrong: 1\/6/);
  ctx.args = ["answer", "banana"];
  await cmd._test.run(ctx, { random: zero });
  assert.match(ctx.last(), /You win/);

  const ctx2 = mockCtx([]);
  await cmd._test.run(ctx2, { random: zero });
  for (const letter of ["c", "d", "e", "f", "g", "h"]) {
    ctx2.args = ["answer", letter];
    await cmd._test.run(ctx2, { random: zero });
  }
  assert.match(ctx2.last(), /Game over/);
});

test("tictactoe move flow vs bot", async () => {
  const cmd = pack.command("tictactoe");
  const ctx = mockCtx([]);
  await cmd._test.run(ctx, { random: seeded(5) });
  assert.match(ctx.last(), /1 \| 2 \| 3/);
  ctx.args = ["move", "5"];
  await cmd._test.run(ctx, { random: seeded(5) });
  assert.match(ctx.last(), /X/);
  assert.match(ctx.last(), /O/); // bot replied
  ctx.args = ["move", "5"]; // occupied
  await cmd._test.run(ctx, { random: seeded(5) });
  assert.match(ctx.last(), /free number/);
});

test("typingtest exact phrase + speed", async () => {
  let clock = 100000;
  const deps = { random: zero, now: () => clock };
  const cmd = pack.command("typingtest");
  const ctx = mockCtx([]);
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /the quick brown fox jumps over/);
  ctx.args = ["answer", "wrong", "phrase"];
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /Not exact/);
  clock += 6000;
  ctx.args = ["answer", ..."the quick brown fox jumps over".split(" ")];
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /Perfect/);
  assert.match(ctx.last(), /WPM/);
});

test("reactiontest GO timing with injected clock/timer", async () => {
  let clock = 50000;
  let goCallback = null;
  const deps = {
    random: zero, // delay = 2000ms
    now: () => clock,
    setTimeout: (fn) => { goCallback = fn; return { unref() {} }; }
  };
  const cmd = pack.command("reactiontest");
  const ctx = mockCtx([]);
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /Get ready/);
  ctx.args = ["answer", "go"]; // too soon
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /Too soon/);
  clock += 2000;
  await goCallback(); // GO message sent
  assert.match(ctx.last(), /GO!/);
  clock += 350;
  ctx.args = ["answer", "go"];
  await cmd._test.run(ctx, deps);
  assert.match(ctx.last(), /Reaction: 350ms/);
});

test("onReply flow registers and answers via reply body", async () => {
  const onReply = new Map();
  global.GoatBot = { onReply };
  try {
    const cmd = pack.command("trivia");
    const ctx = mockCtx([]);
    await cmd._test.run(ctx, { random: zero });
    assert.equal(onReply.size, 1);
    const [id, entry] = [...onReply.entries()][0];
    assert.equal(entry.commandName, "trivia");
    assert.equal(entry.author, ctx.event.senderID);
    const replyCtx = mockCtx([]);
    replyCtx.event.threadID = ctx.event.threadID;
    replyCtx.event.senderID = ctx.event.senderID;
    replyCtx.event.body = "b";
    replyCtx.Reply = entry;
    await cmd._test.onReply(replyCtx, { random: zero });
    assert.match(replyCtx.last(), /Correct/);
    assert.ok(id);
    // another user cannot answer someone else's game
    const ctx2 = mockCtx([]);
    await cmd._test.run(ctx2, { random: zero });
    const entry2 = [...onReply.values()].pop();
    const other = mockCtx([]);
    other.event.body = "b";
    other.Reply = entry2;
    const out = await cmd._test.onReply(other, { random: zero });
    assert.equal(out, undefined);
    assert.equal(other.replies.length, 0);
  } finally {
    delete global.GoatBot;
  }
});
