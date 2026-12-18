"use strict";

/**
 * Joke — ZK Bot (by ZK Zihad)
 * Random clean joke (Bangla Roman + English mix).
 * Local list only — API down holeo cholbe.
 *
 * Usage: _joke
 */

const { zkBox } = require("./assets/zkBox.js");
const { pickRandom } = require("./assets/zkWeb.js");

const JOKES = [
  "Teacher: Why didn't you do your homework? Student: Sir, it was so easy I thought it would do itself!",
  "Why did the scarecrow win an award? Because he was outstanding in his field.",
  "Doctor: You're not sleeping enough. Patient: Doctor, when sleep comes I sleep — when it doesn't, I use my phone!",
  "Why don't scientists trust atoms? Because they make up everything.",
  "Friend: Why does your phone battery die so fast? Me: My phone is like me — it doesn't want to sleep.",
  "What do you call a fish without eyes? A fsh.",
  "Mom: Bring eggs from the market. Son: What if they break? Mom: Then we'll make omelettes!",
  "Why did the math book look sad? Because it had too many problems.",
  "Student: Sir, I left my exam paper blank. Teacher: Why? Student: Sir, everything starts from zero!",
  "What did one wall say to the other wall? I'll meet you at the corner.",
  "Rickshaw puller: Where to? Passenger: Straight ahead. Rickshaw puller: Ahead is a big place — which part?",
  "Why did the bicycle fall over? Because it was two-tired.",
  "Friend: Why are you always late? Me: I'm not late, I'm fashionably delayed!",
  "What do you call cheese that isn't yours? Nacho cheese.",
  "Teacher: Tell me, what's the formula for water? Student: H2O. Teacher: And cold water? Student: H2O plus ice!",
  "Why did the cookie go to the doctor? Because it was feeling crumby.",
  "Me: I was very productive today. Friend: What did you do? Me: I got out of bed — that was the big task!",
  "What did the ocean say to the beach? Nothing, it just waved.",
  "Shopkeeper: Want some tea? Customer: No thanks — I'm not in a tea-rrible mood!",
  "Why did the computer go to the doctor? Because it had a virus.",
  "Student: Sir, I wasn't sleeping in class, I was thinking with my eyes closed. Teacher: Thinking about what? Student: When to sleep!",
  "What do you call a bear with no teeth? A gummy bear.",
  "Friend: Who's your crush? Me: Wi-Fi. Because when it's gone, I feel sad.",
  "Why did the tomato blush? Because it saw the salad dressing.",
  "Mom: Put the phone down and study. Son: Mom, I put it down — now I'm looking for the charger!",
  "What did the zero say to the eight? Nice belt!",
  "Teacher: Why are you late? Student: Sir, there was a sign 'School Ahead, Go Slow'. So I came slowly!",
  "Why don't skeletons fight each other? They don't have the guts.",
  "Me: I'm on a diet. Friend: Then why the biryani? Me: Today is my diet's cheat day!",
  "What do you call a factory that makes okay products? A satisfactory.",
  "Friend: Why is getting up so hard? Me: My bed won't let me go — we're in love!",
  "Why did the golfer bring two pairs of pants? In case he got a hole in one.",
  "Student: Sir, I didn't understand the question. Teacher: Which part? Student: Sir, the question itself!",
  "What did one plate say to the other? Lunch is on me.",
  "In the kitchen: Mom, where's the salt? Mom: Where I kept it. Son: Then why am I searching?",
  "Why did the music teacher go to jail? Because she got caught with too many notes.",
  "Friend: Why are you laughing? Me: I remembered a joke — but I forgot it!",
  "What do you call a sleeping bull? A bulldozer.",
  "Teacher: Tell me, what's the longest word? Student: Smiles, because there's a mile between the first and last letters!",
  "Why did the student eat his homework? Because the teacher said it was a piece of cake.",
  "Me: I woke up at 5 this morning. Friend: Why? Me: My sleep broke — so I went back to sleep!",
  "What did the left eye say to the right eye? Between us, something smells.",
  "At the shop: Brother, give me a pen. Shopkeeper: Black or blue? Customer: As long as it writes!",
  "Why did the banana go to the doctor? Because it wasn't peeling well.",
  "Friend: Your memory is terrible. Me: What did I say? Friend: See?",
  "What do you call a can opener that doesn't work? A can't opener.",
  "Student: Sir, I wasn't absent — I was invisible!",
  "Why did the frog call his insurance company? He had a jump in his car."
];

function randomJoke(random = Math.random) {
  return pickRandom(JOKES, random);
}

function formatJoke(text) {
  return zkBox({
    title: "ZK Bot Joke",
    icon: "😂",
    sections: [{ lines: [text] }]
  });
}

async function run(ctx, deps = {}) {
  return ctx.message.reply(formatJoke(randomJoke(deps.random || Math.random)));
}

module.exports = {
  config: {
    name: "joke",
    aliases: ["jokes", "funny"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Get a random clean joke"
    },
    shortDescription: "Random clean joke",
    longDescription:
      "Get a random clean joke from ZK Bot's local joke list. No API needed.",
    category: "fun",
    guide: {
      en: "{pn} — random joke"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { JOKES, randomJoke, formatJoke, run }
};
