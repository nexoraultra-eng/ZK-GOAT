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
  "Teacher: Homework keno koroni? Student: Sir, homework ta eto shohoj chilo je mone holo nijei hoye jabe!",
  "Why did the scarecrow win an award? Because he was outstanding in his field.",
  "Doctor: Apnar ghum kom hocche. Patient: Doctor, ghum ashle to ghumai, na ashle mobile chalai!",
  "Why don't scientists trust atoms? Because they make up everything.",
  "Bondhu: Tor phone er battery eto taratari shesh hoy keno? Ami: Phone ta o amar moto, ghumate chay na.",
  "What do you call a fish without eyes? A fsh.",
  "Maa: Bajar theke dim ano. Chele: Dim venge gele? Maa: Tahole omlet baniye khabo!",
  "Why did the math book look sad? Because it had too many problems.",
  "Student: Sir, ami porikkhay khata khali rekhechi. Teacher: Keno? Student: Sir, shunno thekei to shuru hoy!",
  "What did one wall say to the other wall? I'll meet you at the corner.",
  "Rikshawala: Kothay jaben? Passenger: Samne. Rikshawala: Samne to onek jayga ache, konta?",
  "Why did the bicycle fall over? Because it was two-tired.",
  "Bondhu: Tui eto late koris keno? Ami: Late na, ami fashionably delayed!",
  "What do you call cheese that isn't yours? Nacho cheese.",
  "Teacher: Bol to, pani er formula ki? Student: H2O. Teacher: Thanda pani? Student: H2O plus borof!",
  "Why did the cookie go to the doctor? Because it was feeling crumby.",
  "Ami: Ajke khub productive chilam. Bondhu: Ki korli? Ami: Ghum theke uthchi, etai boro kaj!",
  "What did the ocean say to the beach? Nothing, it just waved.",
  "Dokandar: Cha khaben? Customer: Cha na, chaile khabo!",
  "Why did the computer go to the doctor? Because it had a virus.",
  "Student: Sir, ami class e ghumai ni, chokh bondho kore vabchilam. Teacher: Ki vabchile? Student: Kokhon ghumabo!",
  "What do you call a bear with no teeth? A gummy bear.",
  "Bondhu: Tor crush ke? Ami: Wi-Fi. Karon o na thakle mon kharap hoye jay.",
  "Why did the tomato blush? Because it saw the salad dressing.",
  "Maa: Phone rekhe poro. Chele: Maa, phone rekhechi, ekhon charger khujchi!",
  "What did the zero say to the eight? Nice belt!",
  "Teacher: Tumi late keno? Student: Sir, rastay board chilo 'School Ahead, Go Slow'. Tai slow eshechi!",
  "Why don't skeletons fight each other? They don't have the guts.",
  "Ami: Ami diet korchi. Bondhu: Tahole biryani keno? Ami: Diet er cheat day ajke!",
  "What do you call a factory that makes okay products? A satisfactory.",
  "Bondhu: Ghum theke uthte eto kosto keno? Ami: Bed ta amake charte chay na, prem hoye geche!",
  "Why did the golfer bring two pairs of pants? In case he got a hole in one.",
  "Student: Sir, question ta bujhi ni. Teacher: Kon part? Student: Sir, question tai!",
  "What did one plate say to the other? Lunch is on me.",
  "Ranna ghore: Maa, lobon koi? Maa: Jekhane rekhechi sekhanei. Chele: Tahole ami khujchi keno?",
  "Why did the music teacher go to jail? Because she got caught with too many notes.",
  "Bondhu: Tui hasis keno? Ami: Joke ta mone porlo, kintu bhule gelam!",
  "What do you call a sleeping bull? A bulldozer.",
  "Teacher: Bolo to, sobcheye lomba word ki? Student: Smiles, karon prothom ar shesh letter er majhe ek mile ache!",
  "Why did the student eat his homework? Because the teacher said it was a piece of cake.",
  "Ami: Ajke sokale uthchi 5 tay. Bondhu: Keno? Ami: Ghum vanglo, tai abar ghumiye gelam!",
  "What did the left eye say to the right eye? Between us, something smells.",
  "Dokane: Bhai, ekta pen den. Dokandar: Kalo naki nil? Customer: Likhte parlei hobe!",
  "Why did the banana go to the doctor? Because it wasn't peeling well.",
  "Bondhu: Tor memory khub kharap. Ami: Ki bollam? Bondhu: Dekhli?",
  "What do you call a can opener that doesn't work? A can't opener.",
  "Student: Sir, ami absent chilam na, invisible chilam!",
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
      "Get a random clean joke from ZK Bot's local Bangla Roman + English joke list. No API needed.",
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
