"use strict";

// zkPackFun.js — ZK Bot fun/games pack (by ZK Zihad)
// Original local logic only. No API, no copied lists.
// Interactive games register global.GoatBot.onReply when
// available and also keep in-memory state keyed by
// command+thread+sender, so "_trivia answer a" style
// commands always work as a fallback.

const { simpleBox } = require("./zkBox.js");

const states = new Map();
const STATE_TTL_MS = 10 * 60 * 1000;

function rng(deps) {
  return deps && typeof deps.random === "function" ? deps.random : Math.random;
}
function nowMs(deps) {
  return deps && typeof deps.now === "function" ? deps.now() : Date.now();
}
function pick(deps, list) {
  return list[Math.min(list.length - 1, Math.floor(rng(deps)() * list.length))];
}
function randInt(deps, min, max) {
  return min + Math.floor(rng(deps)() * (max - min + 1));
}
function argsOf(ctx) {
  return Array.isArray(ctx && ctx.args) ? ctx.args.map(String) : [];
}
function textOf(ctx) {
  return argsOf(ctx).join(" ").trim();
}
async function reply(ctx, title, lines) {
  const body = simpleBox(title, Array.isArray(lines) ? lines : [lines]);
  return ctx.message.reply(body);
}
function usage(ctx, title, line) {
  return reply(ctx, title, [`Usage: ${line}`]);
}
function mentions(ctx) {
  const m = (ctx.event && ctx.event.mentions) || {};
  return Object.values(m).map((v) => String(v).replace(/^@/, "").trim()).filter(Boolean);
}
function targetOf(ctx) {
  const m = mentions(ctx);
  if (m.length) return m[0];
  const t = textOf(ctx).replace(/^@/, "").trim();
  return t || "";
}
function hashOf(str) {
  let h = 2166136261;
  for (const ch of String(str).toLowerCase()) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function pairOf(ctx) {
  const m = mentions(ctx);
  if (m.length >= 2) return [m[0], m[1]];
  const t = textOf(ctx);
  if (!t) return m.length ? ["You", m[0]] : null;
  const parts = t.split(/\s*(?:\+|&|,|\bvs\b|\band\b)\s*/i).map((s) => s.replace(/^@/, "").trim()).filter(Boolean);
  if (parts.length >= 2) return [parts[0], parts.slice(1).join(" ")];
  const words = t.split(/\s+/);
  if (words.length >= 2 && !m.length) return [words[0], words.slice(1).join(" ")];
  return ["You", m[0] || t.replace(/^@/, "")];
}
function pairPercent(a, b, salt) {
  const key = [a, b].map((s) => String(s).trim().toLowerCase()).sort().join("|");
  return hashOf(`${salt}:${key}`) % 101;
}
function bar(pct) {
  const filled = Math.round(pct / 10);
  return "█".repeat(filled) + "░".repeat(10 - filled);
}
function splitList(ctx) {
  const t = textOf(ctx);
  if (!t) return [];
  const parts = /[|,]/.test(t) ? t.split(/[|,]/) : t.split(/\s+/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

// ---------- interactive game state / reply flow ----------
function stateKey(name, ctx) {
  const e = ctx.event || {};
  return `${name}:${e.threadID || ""}:${e.senderID || ""}`;
}
function getState(name, ctx, deps) {
  const key = stateKey(name, ctx);
  const s = states.get(key);
  if (!s) return null;
  if (nowMs(deps) - s.at > STATE_TTL_MS) { states.delete(key); return null; }
  return s;
}
function setState(name, ctx, deps, state) {
  state.at = nowMs(deps);
  const key = stateKey(name, ctx);
  const previous = states.get(key);
  // A fresh game replaces the old one: disarm the old
  // board too, or replying to it answers the old game
  // and clears the new one.
  if (previous && previous !== state && Array.isArray(previous.zkReplyIDs)) {
    for (const id of previous.zkReplyIDs) deleteGameRegistration(id);
    previous.zkReplyIDs = [];
  }
  states.set(key, state);
  return state;
}
function clearState(name, ctx) {
  states.delete(stateKey(name, ctx));
}
function deleteGameRegistration(messageID) {
  const onReply = global.GoatBot && global.GoatBot.onReply;
  if (!onReply || messageID == null || typeof onReply.delete !== "function") return;
  onReply.delete(String(messageID));
  // Drop a stale non-string duplicate key for the same message.
  if (typeof messageID !== "string") onReply.delete(messageID);
  else if (/^\d+$/.test(messageID) && Number.isSafeInteger(Number(messageID)))
    onReply.delete(Number(messageID));
}
function registerGameReply(ctx, name, sent, state) {
  const onReply = global.GoatBot && global.GoatBot.onReply;
  const rawID = sent && sent.messageID;
  if (rawID == null || rawID === "" || !onReply || typeof onReply.set !== "function") return;
  const id = String(rawID);
  // Only the latest board stays armed: registrations for
  // earlier boards of this game are stale duplicates.
  const previous = Array.isArray(state.zkReplyIDs) ? state.zkReplyIDs : [];
  for (const oldID of previous) {
    if (String(oldID) !== id) deleteGameRegistration(oldID);
  }
  deleteGameRegistration(rawID);
  onReply.set(id, {
    commandName: name,
    messageID: id,
    author: ctx.event && ctx.event.senderID,
    threadID: ctx.event && ctx.event.threadID,
    zkPackFun: name,
    zkState: state,
    at: Date.now()
  });
  state.zkReplyIDs = [id];
}
async function sendGame(ctx, name, title, lines, state) {
  const sent = await reply(ctx, title, lines);
  registerGameReply(ctx, name, sent, state);
  return sent;
}
// Returns the answer text if args are an answer attempt, else null.
function answerArg(ctx) {
  const a = argsOf(ctx);
  if (!a.length) return null;
  const first = a[0].toLowerCase();
  if (["new", "start", "restart"].includes(first)) return null;
  if (["answer", "guess", "move", "type", "go"].includes(first)) {
    return a.slice(1).join(" ").trim() || (first === "go" ? "go" : "");
  }
  return a.join(" ").trim();
}
function isNewGame(ctx) {
  const a = argsOf(ctx);
  return !a.length || ["new", "start", "restart"].includes(a[0].toLowerCase());
}

// Generic question game: start(ctx,deps) -> {state,lines}
// check(state, answer, ctx, deps) -> {done, lines}
function questionGame(name, title, start, check) {
  return async (ctx, deps) => {
    if (!isNewGame(ctx)) {
      const state = getState(name, ctx, deps);
      if (!state) return reply(ctx, title, [`No game running. Start: _${name}`]);
      const ans = answerArg(ctx);
      if (!ans) return usage(ctx, title, `_${name} answer <your answer>`);
      return finishCheck(ctx, deps, name, title, state, ans, check);
    }
    const made = start(ctx, deps);
    setState(name, ctx, deps, made.state);
    return sendGame(ctx, name, title, made.lines, made.state);
  };
}
async function finishCheck(ctx, deps, name, title, state, ans, check) {
  const result = check(state, ans, ctx, deps);
  if (result.done) {
    clearState(name, ctx);
    // Finished game: disarm every reply registration for
    // it (the answered board plus any tracked board), so
    // a late reply cannot replay the finished state.
    const ids = new Set(Array.isArray(state.zkReplyIDs) ? state.zkReplyIDs : []);
    if (ctx.Reply && ctx.Reply.messageID != null) ids.add(ctx.Reply.messageID);
    for (const id of ids) deleteGameRegistration(id);
    state.zkReplyIDs = [];
    return reply(ctx, title, result.lines);
  }
  setState(name, ctx, deps, state);
  return sendGame(ctx, name, title, result.lines, state);
}
async function onReplyGame(name, ctx, deps) {
  const entry = ctx.Reply || {};
  const state = entry.zkState || getState(name, ctx, deps);
  if (!state) return undefined;
  // TTL: a reply to a stale board never answers; disarm it.
  const registeredAt = entry.at || state.at;
  if (registeredAt && nowMs(deps) - registeredAt > STATE_TTL_MS) {
    const ids = new Set(Array.isArray(state.zkReplyIDs) ? state.zkReplyIDs : []);
    if (entry.messageID != null) ids.add(entry.messageID);
    for (const id of ids) deleteGameRegistration(id);
    state.zkReplyIDs = [];
    clearState(name, ctx);
    return undefined;
  }
  if (entry.author && ctx.event && ctx.event.senderID &&
      String(entry.author) !== String(ctx.event.senderID)) return undefined;
  const def = registry[name];
  if (!def || !def.check) return undefined;
  const ans = String((ctx.event && ctx.event.body) || "").trim();
  if (!ans) return undefined;
  // Keep fallback state in sync for the answer-args path.
  setState(name, ctx, deps, state);
  return finishCheck(ctx, deps, name, def.title, state, ans, def.check);
}

// ---------- original small lists ----------
const EIGHTBALL = ["Yes, surely.", "No, not this time.", "Maybe. Ask again later.", "Signs point to yes.", "Very doubtful.", "It is certain.", "Better not tell you now.", "Most likely.", "Outlook not so good.", "Without a doubt.", "Reply hazy, try again.", "Yes, in time."];
const TRUTHS = ["What is your most embarrassing moment?", "What is a secret talent you have?", "What was your worst haircut ever?", "Who was your first crush?", "What is the strangest food you like?", "What song do you secretly love?", "What is your biggest fear?", "Have you ever pretended to be busy to avoid someone?", "What is the silliest thing you believed as a child?", "What is your most used emoji and why?"];
const DARES = ["Send a voice note singing one line.", "Type your next message with your eyes closed.", "Change your nickname to a funny name for 10 minutes.", "Send the 5th photo in your gallery.", "Speak in a robot voice for one minute.", "Do 10 jumping jacks right now.", "Text a friend only the word banana.", "Make a funny face selfie and send it.", "Balance a book on your head for one minute.", "Say the alphabet backwards as far as you can."];
const ROASTS = ["{t}, your Wi-Fi signal has more personality than your jokes.", "{t}, even autocorrect gave up on you.", "{t}, you bring everyone joy — when you leave the chat.", "{t}, your cooking could be used as a warning label.", "{t}, you are proof that evolution can take a break.", "{t}, your secrets are safe with me. I never listen anyway.", "{t}, if laziness was a sport, you would still come last.", "{t}, your phone battery lasts longer than your attention span.", "{t}, you have a face made for radio.", "{t}, even your shadow tries to walk away."];
const COMPLIMENTS = ["{t}, your smile can fix a bad day.", "{t}, you make this group better just by being here.", "{t}, your ideas are always worth hearing.", "{t}, you have a kind heart and it shows.", "{t}, your laugh is contagious in the best way.", "{t}, you are stronger than you think.", "{t}, talking with you is always easy.", "{t}, your style is effortlessly cool.", "{t}, you turn small moments into good memories.", "{t}, the world needs more people like you."];
const PICKUPS = ["Are you Wi-Fi? Because I feel a strong connection.", "Do you have a map? I keep getting lost in your eyes.", "Are you a camera? Every time I look at you, I smile.", "Is your name Google? You have everything I search for.", "Are you a star? Because your beauty lights up the night.", "Do you believe in love at first text?", "Are you made of copper and tellurium? Because you are Cu-Te.", "If kisses were messages, I would spam you.", "Are you a magician? Everyone else disappears when you appear.", "Can I follow you home? My heart says I already do."];
const DADJOKES = ["I only know 25 letters of the alphabet. I do not know y.", "Why did the bicycle fall over? It was two-tired.", "I used to hate facial hair, but then it grew on me.", "What do you call cheese that is not yours? Nacho cheese.", "Why did the coffee file a police report? It got mugged.", "How does a penguin build its house? Igloos it together.", "What did the ocean say to the beach? Nothing, it just waved.", "Why do cows have hooves instead of feet? They lactose.", "I am reading a book about anti-gravity. It is impossible to put down.", "What do you call a fish without eyes? A fsh."];
const PUNS = ["I am outstanding in my field — said the scarecrow.", "Time flies like an arrow; fruit flies like a banana.", "The math book looked sad because it had too many problems.", "I used to be a banker, but I lost interest.", "A boiled egg is hard to beat.", "The calendar's days are numbered.", "I wondered why the ball kept getting bigger. Then it hit me.", "Reading while sunbathing makes you well red.", "The spider got a job in IT — great at web design.", "Lettuce be friends, it would be a big dill."];
const FORTUNES = ["A small kindness today returns as big luck tomorrow.", "Good news is travelling toward you. Be ready.", "Your patience this week will pay off.", "An old friend will bring a new opportunity.", "Trust your first idea today — it is the right one.", "Money saved slowly grows into freedom.", "A surprise message will make you smile.", "Your hard work is noticed, even in silence.", "Take the short road today; adventure waits there.", "Happiness is closer than your phone screen."];
const POWERS = ["Invisibility for 10 minutes a day", "Reading minds, but only on Tuesdays", "Teleporting anywhere you have seen a photo of", "Talking to animals fluently", "Super speed when nobody is watching", "Healing any wound with a touch", "Controlling the weather in your street", "Perfect memory for everything you read", "Flying, but only as fast as a bicycle", "Pausing time for 30 seconds", "Turning any drink into your favourite juice", "Understanding every language instantly"];
const TRIVIA = [
  { q: "Which planet is called the Red Planet?", o: ["Venus", "Mars", "Jupiter", "Saturn"], a: 1 },
  { q: "How many sides does a hexagon have?", o: ["5", "6", "7", "8"], a: 1 },
  { q: "Which gas do plants absorb from air?", o: ["Oxygen", "Nitrogen", "Carbon dioxide", "Helium"], a: 2 },
  { q: "What is the capital of Japan?", o: ["Seoul", "Beijing", "Tokyo", "Bangkok"], a: 2 },
  { q: "Which animal is known as man's best friend?", o: ["Cat", "Dog", "Horse", "Parrot"], a: 1 },
  { q: "How many minutes are in 2.5 hours?", o: ["120", "140", "150", "160"], a: 2 },
  { q: "Which ocean is the largest?", o: ["Atlantic", "Indian", "Arctic", "Pacific"], a: 3 },
  { q: "What force keeps us on the ground?", o: ["Magnetism", "Gravity", "Friction", "Inertia"], a: 1 },
  { q: "Which instrument measures temperature?", o: ["Barometer", "Thermometer", "Altimeter", "Speedometer"], a: 1 },
  { q: "How many colours are in a rainbow?", o: ["5", "6", "7", "8"], a: 2 }
];
const QUIZ = [
  { q: "What is H2O commonly called?", a: ["water"] },
  { q: "How many legs does a spider have?", a: ["8", "eight"] },
  { q: "Which month has 28 days in a normal year?", a: ["february", "feb"] },
  { q: "What colour do you get mixing blue and yellow paint?", a: ["green"] },
  { q: "How many continents are there on Earth?", a: ["7", "seven"] },
  { q: "Which bird cannot fly but swims?", a: ["penguin"] },
  { q: "What is the fastest land animal?", a: ["cheetah"] },
  { q: "How many hours are in two days?", a: ["48"] },
  { q: "Which shape has three sides?", a: ["triangle"] },
  { q: "What do bees produce?", a: ["honey"] }
];
const RIDDLES = [
  { q: "I have keys but open no locks. What am I?", a: ["piano", "keyboard"] },
  { q: "The more of me you take, the more you leave behind. What am I?", a: ["footsteps", "steps"] },
  { q: "I speak without a mouth and hear without ears. What am I?", a: ["echo"] },
  { q: "What has a head and a tail but no body?", a: ["coin"] },
  { q: "What gets wetter the more it dries?", a: ["towel"] },
  { q: "What has many teeth but cannot bite?", a: ["comb"] },
  { q: "What runs but never walks and has a mouth but never talks?", a: ["river"] },
  { q: "What belongs to you but others use it more?", a: ["name", "your name"] },
  { q: "What has one eye but cannot see?", a: ["needle"] },
  { q: "What can you catch but never throw?", a: ["cold", "a cold"] }
];
const WORDS = ["banana", "rocket", "garden", "puzzle", "dragon", "planet", "silver", "tiger", "coffee", "bridge", "monkey", "winter"];
const PHRASES = ["the quick brown fox jumps over", "practice makes every skill better", "a journey begins with one step", "knowledge grows when you share it", "the early bird catches the worm", "small habits build big results", "music makes the whole world smile", "never stop learning new things"];
const SIGNS = ["aries", "taurus", "gemini", "cancer", "leo", "virgo", "libra", "scorpio", "sagittarius", "capricorn", "aquarius", "pisces"];
const SIGN_LINES = ["Energy is high today — start that task.", "Money matters need a calm head today.", "A conversation opens a new door.", "Rest first, then decide. Home brings peace.", "Your confidence shines; use it kindly.", "Small details bring a big win today.", "Balance work and fun — both need you.", "A secret plan is ready to move.", "Adventure calls; answer with a smile.", "Steady steps beat fast jumps today.", "A friend needs your bright idea.", "Trust your dreams, then act on one."];

function zodiacOf(day, month) {
  const cuts = [[19, "capricorn", "aquarius"], [18, "aquarius", "pisces"], [20, "pisces", "aries"], [19, "aries", "taurus"], [20, "taurus", "gemini"], [20, "gemini", "cancer"], [22, "cancer", "leo"], [22, "leo", "virgo"], [22, "virgo", "libra"], [22, "libra", "scorpio"], [21, "scorpio", "sagittarius"], [21, "sagittarius", "capricorn"]];
  const [cut, before, after] = cuts[month - 1];
  return day <= cut ? before : after;
}
function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }
function social(emoji, verb, title) {
  return async (ctx) => {
    const t = targetOf(ctx);
    if (!t) return usage(ctx, title, `_${title.toLowerCase()} @name`);
    return reply(ctx, title, [`${emoji} You ${verb} ${t}!`]);
  };
}
function pairCmd(title, salt, label) {
  return async (ctx) => {
    const pair = pairOf(ctx);
    if (!pair) return usage(ctx, title, `_${title.toLowerCase()} Name1 + Name2`);
    const pct = pairPercent(pair[0], pair[1], salt);
    return reply(ctx, title, [`${pair[0]} + ${pair[1]}`, `${label}: ${pct}%`, bar(pct)]);
  };
}
function mcCheck(state, ans) {
  const item = state.item;
  const a = ans.trim().toLowerCase().replace(/\s+/g, " ");
  // Exact match only: the letter, or the full option text.
  const ok = (a.length === 1 && "abcd".indexOf(a) === item.a) ||
    a === item.o[item.a].toLowerCase();
  return { done: true, lines: ok ? ["✅ Correct! Well done."] : [`❌ Wrong. Answer: ${"ABCD"[item.a]}) ${item.o[item.a]}`] };
}
function textCheck(state, ans) {
  const a = ans.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  // Exact match only — an answer buried in a longer
  // sentence ("the answer is water") does not count.
  const ok = state.answers.some((x) => a === x);
  return { done: true, lines: ok ? ["✅ Correct! Well done."] : [`❌ Wrong. Answer: ${cap(state.answers[0])}`] };
}

const registry = {};
function def(name, desc, guide, category, run, check) {
  registry[name] = { desc, guide, category, role: 0, title: cap(name), run, check };
}

// ----- chance / simple games -----
def("coin", "Flip a coin", "{pn} [heads|tails] — flip, optional guess", "game", async (ctx, deps) => {
  const guess = textOf(ctx).toLowerCase();
  if (guess && !["heads", "tails", "head", "tail"].includes(guess)) return usage(ctx, "Coin", "_coin [heads|tails]");
  const side = rng(deps)() < 0.5 ? "Heads" : "Tails";
  const lines = [`🪙 ${side}!`];
  if (guess) lines.push(guess.startsWith(side.toLowerCase().slice(0, 4)) ? "✅ You guessed right!" : "❌ Wrong guess.");
  return reply(ctx, "Coin", lines);
});
def("dice", "Roll dice", "{pn} [sides|2d6] — roll dice", "game", async (ctx, deps) => {
  const t = textOf(ctx).toLowerCase();
  let count = 1, sides = 6;
  const m = t.match(/^(\d*)d(\d+)$/);
  if (m) { count = Number(m[1] || 1); sides = Number(m[2]); }
  else if (t) {
    if (!/^\d+$/.test(t)) return usage(ctx, "Dice", "_dice [sides|2d6]");
    sides = Number(t);
  }
  if (count < 1 || count > 10 || sides < 2 || sides > 1000) return usage(ctx, "Dice", "_dice [2-1000 sides, max 10 dice]");
  const rolls = Array.from({ length: count }, () => randInt(deps, 1, sides));
  const lines = [`🎲 ${rolls.join(" + ")}`];
  if (count > 1) lines.push(`Total: ${rolls.reduce((a, b) => a + b, 0)}`);
  return reply(ctx, "Dice", lines);
});
def("rps", "Rock paper scissors", "{pn} rock|paper|scissors", "game", async (ctx, deps) => {
  const mine = textOf(ctx).toLowerCase();
  const beats = { rock: "scissors", paper: "rock", scissors: "paper" };
  const icon = { rock: "🪨", paper: "📄", scissors: "✂️" };
  if (!beats[mine]) return usage(ctx, "Rps", "_rps rock|paper|scissors");
  const bot = pick(deps, Object.keys(beats));
  const result = mine === bot ? "🤝 Draw!" : beats[mine] === bot ? "✅ You win!" : "❌ Bot wins!";
  return reply(ctx, "Rps", [`You: ${icon[mine]} ${cap(mine)}`, `Bot: ${icon[bot]} ${cap(bot)}`, result]);
});
def("eightball", "Magic 8-ball answers", "{pn} <question>", "fun", async (ctx, deps) => {
  const q = textOf(ctx);
  if (!q) return usage(ctx, "Eightball", "_eightball <question>");
  return reply(ctx, "Eightball", [`❓ ${q}`, `🎱 ${pick(deps, EIGHTBALL)}`]);
});
def("slot", "Slot machine", "{pn} — spin the slots", "game", async (ctx, deps) => {
  const syms = ["🍒", "🍋", "⭐", "💎", "🍇", "🔔"];
  const s = [pick(deps, syms), pick(deps, syms), pick(deps, syms)];
  const result = s[0] === s[1] && s[1] === s[2] ? "🎉 JACKPOT! Three of a kind!"
    : s[0] === s[1] || s[1] === s[2] || s[0] === s[2] ? "✨ Two match — small win!" : "No match. Try again!";
  return reply(ctx, "Slot", [`[ ${s.join(" | ")} ]`, result]);
});
def("lottery", "Lottery numbers", "{pn} — 6 lucky numbers + bonus", "game", async (ctx, deps) => {
  const pool = Array.from({ length: 49 }, (_, i) => i + 1);
  const nums = [];
  for (let i = 0; i < 7; i++) nums.push(pool.splice(Math.floor(rng(deps)() * pool.length), 1)[0]);
  const main = nums.slice(0, 6).sort((a, b) => a - b);
  return reply(ctx, "Lottery", [`🎟️ ${main.join(" - ")}`, `Bonus: ${nums[6]}`]);
});
def("scratch", "Scratch card", "{pn} — scratch and match 3", "game", async (ctx, deps) => {
  const syms = ["🍀", "⭐", "💎", "🍒", "🔔"];
  const cells = Array.from({ length: 9 }, () => pick(deps, syms));
  const counts = {};
  cells.forEach((c) => { counts[c] = (counts[c] || 0) + 1; });
  const best = Math.max(...Object.values(counts));
  const rows = [0, 3, 6].map((i) => cells.slice(i, i + 3).join(" "));
  const prize = best >= 5 ? "🎉 Big prize!" : best >= 3 ? "✨ You win a prize!" : "No prize this time.";
  return reply(ctx, "Scratch", [...rows, prize]);
});
def("wheel", "Spin the wheel", "{pn} [option | option | ...]", "game", async (ctx, deps) => {
  const custom = splitList(ctx);
  const options = custom.length >= 2 ? custom : ["100 coins", "Try again", "500 coins", "Mystery box", "50 coins", "Jackpot"];
  return reply(ctx, "Wheel", [`🎡 Spinning...`, `Result: ${pick(deps, options)}`]);
});
def("bottle", "Spin the bottle", "{pn} [name name ...] — who does it point to?", "game", async (ctx, deps) => {
  const names = mentions(ctx).length ? mentions(ctx) : splitList(ctx);
  if (names.length >= 2) return reply(ctx, "Bottle", [`🍾 The bottle points to: ${pick(deps, names)}`]);
  const dirs = ["North ⬆️", "North-East ↗️", "East ➡️", "South-East ↘️", "South ⬇️", "South-West ↙️", "West ⬅️", "North-West ↖️"];
  return reply(ctx, "Bottle", [`🍾 The bottle points: ${pick(deps, dirs)}`]);
});
def("choose", "Choose between options", "{pn} option1 | option2 | ...", "fun", async (ctx, deps) => {
  const options = splitList(ctx);
  if (options.length < 2) return usage(ctx, "Choose", "_choose pizza | burger | pasta");
  return reply(ctx, "Choose", [`🤔 I choose: ${pick(deps, options)}`]);
});
def("randompick", "Pick a random name/item", "{pn} name1 name2 name3 ...", "fun", async (ctx, deps) => {
  const items = mentions(ctx).length >= 2 ? mentions(ctx) : splitList(ctx);
  if (items.length < 2) return usage(ctx, "Randompick", "_randompick Ali Rahim Karim");
  return reply(ctx, "Randompick", [`🎯 Picked: ${pick(deps, items)}`]);
});
def("rollnumber", "Random number in a range", "{pn} [max|min max]", "game", async (ctx, deps) => {
  const nums = argsOf(ctx).map(Number);
  if (nums.some((n) => !Number.isFinite(n)) || nums.length > 2) return usage(ctx, "Rollnumber", "_rollnumber [max|min max]");
  let min = 1, max = 100;
  if (nums.length === 1) max = nums[0];
  if (nums.length === 2) [min, max] = nums;
  if (max < min || Math.abs(max - min) > 1000000) return usage(ctx, "Rollnumber", "_rollnumber [max|min max]");
  const lo = Math.ceil(min), hi = Math.floor(max);
  // No whole number inside e.g. 0.5-0.6: usage, never
  // an out-of-range roll.
  if (hi < lo) return usage(ctx, "Rollnumber", "_rollnumber [max|min max]");
  return reply(ctx, "Rollnumber", [`🔢 ${randInt(deps, lo, hi)}`, `Range: ${min} - ${max}`]);
});

// ----- interactive question games -----
def("trivia", "Multiple choice trivia", "{pn} — new question\nReply with a/b/c/d, or {pn} answer a", "game",
  questionGame("trivia", "Trivia", (ctx, deps) => {
    const item = pick(deps, TRIVIA);
    return { state: { item }, lines: [`❓ ${item.q}`, ...item.o.map((o, i) => `${"ABCD"[i]}) ${o}`), "Reply a/b/c/d or _trivia answer a"] };
  }, mcCheck), mcCheck);
def("quiz", "Quick quiz question", "{pn} — new question\nReply with the answer, or {pn} answer <text>", "game",
  questionGame("quiz", "Quiz", (ctx, deps) => {
    const item = pick(deps, QUIZ);
    return { state: { answers: item.a }, lines: [`❓ ${item.q}`, "Reply with your answer or _quiz answer <text>"] };
  }, textCheck), textCheck);
def("riddle", "Solve a riddle", "{pn} — new riddle\nReply with the answer, or {pn} answer <text>", "game",
  questionGame("riddle", "Riddle", (ctx, deps) => {
    const item = pick(deps, RIDDLES);
    return { state: { answers: item.a }, lines: [`🧩 ${item.q}`, "Reply with your answer or _riddle answer <text>"] };
  }, textCheck), textCheck);
def("mathquiz", "Mental maths quiz", "{pn} — new sum\nReply with the number, or {pn} answer <number>", "game",
  questionGame("mathquiz", "Mathquiz", (ctx, deps) => {
    const op = pick(deps, ["+", "-", "*"]);
    let a = randInt(deps, 3, 50), b = randInt(deps, 2, 30);
    if (op === "*") { a = randInt(deps, 3, 15); b = randInt(deps, 3, 12); }
    if (op === "-" && b > a) [a, b] = [b, a];
    const ans = op === "+" ? a + b : op === "-" ? a - b : a * b;
    return { state: { answers: [String(ans)] }, lines: [`🧮 What is ${a} ${op === "*" ? "×" : op} ${b}?`, "Reply with the number or _mathquiz answer <number>"] };
  }, textCheck), textCheck);
def("scramble", "Unscramble the word", "{pn} — new word\nReply with the word, or {pn} answer <word>", "game",
  questionGame("scramble", "Scramble", (ctx, deps) => {
    const word = pick(deps, WORDS);
    let letters = word.split("");
    for (let tries = 0; tries < 10 && letters.join("") === word; tries++) {
      for (let i = letters.length - 1; i > 0; i--) {
        const j = Math.floor(rng(deps)() * (i + 1));
        [letters[i], letters[j]] = [letters[j], letters[i]];
      }
    }
    if (letters.join("") === word) letters.reverse();
    return { state: { answers: [word] }, lines: [`🔤 Unscramble: ${letters.join("").toUpperCase()}`, "Reply with the word or _scramble answer <word>"] };
  }, textCheck), textCheck);

function hangmanLines(state, note) {
  const shown = state.word.split("").map((c) => (state.guessed.includes(c) ? c.toUpperCase() : "_")).join(" ");
  return [note, `Word: ${shown}`, `Wrong: ${state.wrong}/6${state.bad.length ? " (" + state.bad.join(", ") + ")" : ""}`];
}
function hangmanCheck(state, ans) {
  const a = ans.trim().toLowerCase();
  if (a === state.word) return { done: true, lines: [`🎉 You win! Word: ${state.word.toUpperCase()}`] };
  if (!/^[a-z]$/.test(a)) return { done: false, lines: hangmanLines(state, "Guess one letter, or the whole word.") };
  if (state.guessed.includes(a) || state.bad.includes(a)) return { done: false, lines: hangmanLines(state, `Already tried: ${a}`) };
  if (state.word.includes(a)) {
    state.guessed.push(a);
    const won = state.word.split("").every((c) => state.guessed.includes(c));
    if (won) return { done: true, lines: [`🎉 You win! Word: ${state.word.toUpperCase()}`] };
    return { done: false, lines: hangmanLines(state, `✅ ${a.toUpperCase()} is in the word!`) };
  }
  state.bad.push(a);
  state.wrong += 1;
  if (state.wrong >= 6) return { done: true, lines: [`💀 Game over! Word was: ${state.word.toUpperCase()}`] };
  return { done: false, lines: hangmanLines(state, `❌ No ${a.toUpperCase()} in the word.`) };
}
def("hangman", "Hangman word game", "{pn} — new game\nReply a letter, or {pn} answer <letter>", "game",
  questionGame("hangman", "Hangman", (ctx, deps) => {
    const state = { word: pick(deps, WORDS), guessed: [], bad: [], wrong: 0 };
    return { state, lines: hangmanLines(state, "🪢 Guess the word! Reply a letter or _hangman answer <letter>") };
  }, hangmanCheck), hangmanCheck);

function boardLines(board, note) {
  const cell = (i) => board[i] || String(i + 1);
  return [note, `${cell(0)} | ${cell(1)} | ${cell(2)}`, `${cell(3)} | ${cell(4)} | ${cell(5)}`, `${cell(6)} | ${cell(7)} | ${cell(8)}`];
}
function winnerOf(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [x, y, z] of lines) if (b[x] && b[x] === b[y] && b[y] === b[z]) return b[x];
  return b.every(Boolean) ? "draw" : null;
}
function botMove(board, deps) {
  const empty = board.map((v, i) => (v ? null : i)).filter((v) => v !== null);
  for (const mark of ["O", "X"]) {
    for (const i of empty) {
      board[i] = mark;
      const wins = winnerOf(board) === mark;
      board[i] = "";
      if (wins) return i;
    }
  }
  if (!board[4]) return 4;
  return pick(deps, empty);
}
function tttCheck(state, ans, ctx, deps) {
  const pos = Number(ans.trim());
  if (!Number.isInteger(pos) || pos < 1 || pos > 9 || state.board[pos - 1]) {
    return { done: false, lines: boardLines(state.board, "Pick a free number 1-9.") };
  }
  state.board[pos - 1] = "X";
  let w = winnerOf(state.board);
  if (w) return { done: true, lines: boardLines(state.board, w === "draw" ? "🤝 Draw!" : "🎉 You win!") };
  state.board[botMove(state.board, deps)] = "O";
  w = winnerOf(state.board);
  if (w) return { done: true, lines: boardLines(state.board, w === "draw" ? "🤝 Draw!" : "❌ Bot wins!") };
  return { done: false, lines: boardLines(state.board, "Your turn (X). Reply 1-9 or _tictactoe move <1-9>") };
}
def("tictactoe", "Tic-tac-toe vs bot", "{pn} — new game, you are X\nReply 1-9, or {pn} move <1-9>", "game",
  questionGame("tictactoe", "Tictactoe", () => {
    const state = { board: Array(9).fill("") };
    return { state, lines: boardLines(state.board, "❌ You are X, bot is O. Reply 1-9 or _tictactoe move <1-9>") };
  }, tttCheck), tttCheck);

function typingCheck(state, ans, ctx, deps) {
  const typed = ans.trim().toLowerCase().replace(/\s+/g, " ");
  const target = state.phrase.toLowerCase();
  const secs = Math.max(1, (nowMs(deps) - state.startedAt) / 1000);
  if (typed !== target) return { done: false, lines: ["❌ Not exact. Type it again:", state.phrase] };
  const wpm = Math.round((target.split(" ").length / secs) * 60);
  return { done: true, lines: [`✅ Perfect! Time: ${secs.toFixed(1)}s`, `Speed: ${wpm} WPM`] };
}
def("typingtest", "Typing speed test", "{pn} — get a phrase\nReply it exactly, or {pn} answer <phrase>", "game",
  questionGame("typingtest", "Typingtest", (ctx, deps) => {
    const phrase = pick(deps, PHRASES);
    return { state: { phrase, startedAt: nowMs(deps) }, lines: ["⌨️ Type this exactly, fast:", phrase, "Reply it or _typingtest answer <phrase>"] };
  }, typingCheck), typingCheck);

function reactionCheck(state, ans, ctx, deps) {
  if (ans.trim().toLowerCase() !== "go") return { done: false, lines: ["Wait for GO, then reply: go"] };
  const at = nowMs(deps);
  if (at < state.goAt) return { done: false, lines: ["⚠️ Too soon! Wait for the GO message."] };
  const ms = at - state.goAt;
  const rank = ms < 500 ? "⚡ Lightning!" : ms < 1200 ? "🔥 Fast!" : ms < 3000 ? "👍 Good." : "🐢 Slow — try again!";
  return { done: true, lines: [`⏱️ Reaction: ${ms}ms`, rank] };
}
def("reactiontest", "Reaction speed test", "{pn} — wait for GO, then reply go fast (or {pn} answer go)", "game",
  async (ctx, deps) => {
    if (!isNewGame(ctx)) {
      const state = getState("reactiontest", ctx, deps);
      if (!state) return reply(ctx, "Reactiontest", ["No game running. Start: _reactiontest"]);
      return finishCheck(ctx, deps, "reactiontest", "Reactiontest", state, answerArg(ctx) || "", reactionCheck);
    }
    const delay = randInt(deps, 2000, 5000);
    const state = { goAt: nowMs(deps) + delay };
    setState("reactiontest", ctx, deps, state);
    const sent = await sendGame(ctx, "reactiontest", "Reactiontest",
      ["⏳ Get ready... when GO appears, reply: go", "Or use _reactiontest answer go"], state);
    const schedule = (deps && deps.setTimeout) || setTimeout;
    const timer = schedule(async () => {
      // Stale timer: the game was restarted or already
      // finished — its GO must not fire into the new one.
      if (getState("reactiontest", ctx, deps) !== state) return;
      try {
        const go = await reply(ctx, "Reactiontest", ["🟢 GO! Reply: go"]);
        registerGameReply(ctx, "reactiontest", go, state);
      } catch (_) { /* GO send failed; answer-args path still works */ }
    }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
    return sent;
  }, reactionCheck);

// ----- social / fun text -----
def("truth", "Truth question", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx);
  return reply(ctx, "Truth", [`🤫 ${t ? t + ", " : ""}${pick(deps, TRUTHS)}`]);
});
def("dare", "Dare challenge", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx);
  return reply(ctx, "Dare", [`🔥 ${t ? t + ", " : ""}${pick(deps, DARES)}`]);
});
def("ship", "Ship two people", "{pn} Name1 + Name2", "fun", pairCmd("Ship", "ship", "💘 Ship"));
def("lovecalc", "Love calculator", "{pn} Name1 + Name2", "fun", pairCmd("Lovecalc", "love", "❤️ Love"));
def("compatibility", "Compatibility check", "{pn} Name1 + Name2", "fun", pairCmd("Compatibility", "compat", "🧩 Compatibility"));
def("crushrate", "Crush rate", "{pn} <name>", "fun", async (ctx) => {
  const t = targetOf(ctx);
  if (!t) return usage(ctx, "Crushrate", "_crushrate <name>");
  const pct = pairPercent("You", t, "crush");
  return reply(ctx, "Crushrate", [`💗 Crush on ${t}: ${pct}%`, bar(pct)]);
});
def("hackprank", "Fake hack prank (simulation)", "{pn} [@name] — prank only", "fun", async (ctx, deps) => {
  const t = targetOf(ctx) || "your friend";
  const pct = randInt(deps, 87, 99);
  return reply(ctx, "Hackprank", [
    `💻 Hacking ${t}...`,
    "▓▓▓▓▓▓▓▓░░ Bypassing firewall...",
    `▓▓▓▓▓▓▓▓▓▓ ${pct}% complete`,
    "😂 PRANK! This is only a simulation.",
    "No real data was touched."
  ]);
});
def("kiss", "Kiss someone", "{pn} @name", "fun", social("😘", "kissed", "Kiss"));
def("hug", "Hug someone", "{pn} @name", "fun", social("🤗", "hugged", "Hug"));
def("slap", "Slap someone (fun)", "{pn} @name", "fun", social("👋", "slapped", "Slap"));
def("pat", "Pat someone", "{pn} @name", "fun", social("🫳", "patted", "Pat"));
def("wink", "Wink at someone", "{pn} @name", "fun", social("😉", "winked at", "Wink"));
def("dance", "Dance with someone", "{pn} @name", "fun", social("💃", "danced with", "Dance"));
def("roast", "Friendly roast", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx) || "You";
  return reply(ctx, "Roast", [`🔥 ${pick(deps, ROASTS).replace("{t}", t)}`]);
});
def("compliment", "Give a compliment", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx) || "You";
  return reply(ctx, "Compliment", [`💐 ${pick(deps, COMPLIMENTS).replace("{t}", t)}`]);
});
def("pickup", "Pickup line", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx);
  return reply(ctx, "Pickup", [`😏 ${t ? t + ", " : ""}${pick(deps, PICKUPS)}`]);
});
def("dadjoke", "Dad joke", "{pn}", "fun", async (ctx, deps) =>
  reply(ctx, "Dadjoke", [`👨 ${pick(deps, DADJOKES)}`]));
def("pun", "Random pun", "{pn}", "fun", async (ctx, deps) =>
  reply(ctx, "Pun", [`😄 ${pick(deps, PUNS)}`]));
def("luck", "Today's luck", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx);
  const pct = randInt(deps, 1, 100);
  const label = pct >= 80 ? "🍀 Very lucky!" : pct >= 50 ? "✨ Good luck." : pct >= 25 ? "😐 Average day." : "⚠️ Careful today.";
  return reply(ctx, "Luck", [`${t ? t + " — " : ""}Luck: ${pct}%`, bar(pct), label]);
});
def("fortune", "Fortune cookie", "{pn}", "fun", async (ctx, deps) =>
  reply(ctx, "Fortune", [`🥠 ${pick(deps, FORTUNES)}`]));
def("horoscope", "Daily horoscope", "{pn} <sign> — e.g. _horoscope leo", "fun", async (ctx, deps) => {
  const sign = textOf(ctx).toLowerCase();
  const idx = SIGNS.indexOf(sign);
  if (idx < 0) return usage(ctx, "Horoscope", "_horoscope leo");
  const dayKey = new Date(nowMs(deps)).toISOString().slice(0, 10);
  const luck = (hashOf(`horo:${sign}:${dayKey}`) % 100) + 1;
  return reply(ctx, "Horoscope", [`♈ ${cap(sign)} today`, SIGN_LINES[idx], `Luck: ${luck}%`]);
});
def("zodiac", "Find zodiac sign", "{pn} <day-month> — e.g. _zodiac 15-08", "fun", async (ctx) => {
  const t = textOf(ctx);
  const m = t.match(/^(\d{1,2})[-/. ](\d{1,2})(?:[-/. ]\d{2,4})?$/);
  if (!m) return usage(ctx, "Zodiac", "_zodiac 15-08");
  const day = Number(m[1]), month = Number(m[2]);
  const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth) return usage(ctx, "Zodiac", "_zodiac 15-08");
  const sign = zodiacOf(day, month);
  return reply(ctx, "Zodiac", [`✨ Born ${day}-${month}: ${cap(sign)}`, SIGN_LINES[SIGNS.indexOf(sign)]]);
});
def("iqtest", "Fun IQ test", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx) || "You";
  const iq = randInt(deps, 70, 145);
  const label = iq >= 130 ? "🧠 Genius level!" : iq >= 110 ? "🌟 Above average." : iq >= 90 ? "👍 Average." : "😅 Room to grow!";
  return reply(ctx, "Iqtest", [`${t} — IQ: ${iq}`, label, "(Just for fun)"]);
});
def("superpower", "Random superpower", "{pn} [@name]", "fun", async (ctx, deps) => {
  const t = targetOf(ctx) || "You";
  return reply(ctx, "Superpower", [`🦸 ${t}: ${pick(deps, POWERS)}`]);
});

function command(name) {
  const entry = registry[name];
  if (!entry) throw new Error(`zkPackFun: unknown command ${name}`);
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 3,
      role: entry.role,
      description: { en: entry.desc },
      shortDescription: entry.desc,
      category: entry.category,
      guide: { en: entry.guide }
    },
    onStart: async (ctx) => entry.run(ctx, {}),
    onReply: async (ctx) => onReplyGame(name, ctx, {}),
    _test: {
      run: (ctx, deps) => entry.run(ctx, deps || {}),
      onReply: (ctx, deps) => onReplyGame(name, ctx, deps || {})
    }
  };
}

module.exports = {
  command,
  _test: { registry, names: Object.keys(registry), states, hashOf, pairPercent, zodiacOf }
};
