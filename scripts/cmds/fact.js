"use strict";

/**
 * Fact — ZK Bot (by ZK Zihad)
 * Random interesting fact. Local list first (works even
 * when the internet/API is down); `_fact api` tries the
 * free Useless Facts API and falls back to the local list.
 *
 * Usage: _fact | _fact api
 */

const { zkBox, simpleBox } = require("./assets/zkBox.js");
const { fetchJson, pickRandom, cleanText, safeErrorMessage } = require("./assets/zkWeb.js");

const FACTS = [
  "Octopus er tin ta heart ache, ar duto heart gills e blood pathay.",
  "Honey kokhono noshto hoy na bollei chole; hajar bochor purono honey o khawa geche.",
  "Bananas are berries in botanical terms, but strawberries are not.",
  "Shark der haddi nai; tader skeleton cartilage diye toiri.",
  "The Eiffel Tower gorom kale pray 15 cm porjonto lomba hote pare metal expansion er karone.",
  "Sea otter ra ghumanor somoy eke oporer haat dhore rakhe jate vese na jay.",
  "A day on Venus is longer than a year on Venus.",
  "Manusher naak pray ek trillion alada gondho chinte pare bole gobeshonay bola hoy.",
  "Wombat er poop cube shape er hoy.",
  "The first oranges were not orange; Southeast Asian oranges were greenish.",
  "Moon e footprint onek bochor thakte pare karon okhane batash ba brishti nai.",
  "A group of flamingos is called a flamboyance.",
  "Hot water can sometimes freeze faster than cold water; this is called the Mpemba effect.",
  "Koala der fingerprint manush er motoi unique pattern er hote pare.",
  "The heart of a blue whale can weigh as much as a small car.",
  "Bangladesh er Cox's Bazar bishwer onnotomo dirghotomo natural sea beach.",
  "A single bolt of lightning is about five times hotter than the surface of the Sun.",
  "Sea cucumber ra bhoye nijer bhitore r ongsho ber kore dite pare, pore abar gojiye ney.",
  "The unicorn is Scotland's national animal.",
  "Manusher shorir er pray 60% pani.",
  "Cows have best friends and can become stressed when separated from them.",
  "The Great Wall of China ekta matro deyal na; onek deyal ar durger network.",
  "A jiffy is an actual unit of time in physics and computing contexts.",
  "Pineapple gach e ekta fol hote pray 18-24 mash lagte pare.",
  "The fingerprints of a koala are so similar to humans that they can contaminate crime scenes.",
  "Saturn er ghonotto panir cheye kom; boro bathtub thakle vashte parto.",
  "A bolt of lightning can heat air to about 30,000 kelvin.",
  "Bangla bhasha bishwer onnotomo beshi manush er matribhasha.",
  "The inventor of the Pringles can is buried in one.",
  "Mantis shrimp er punch eto shoktishali je pani te chhoto bubble toiri kore.",
  "Scotland e 421 ta word ache snow bojhanor jonno bole oneke bole.",
  "A day on Mercury lasts about 59 Earth days.",
  "Manusher haddi steel er cheye weight onujayi shoktishali hote pare.",
  "The tongue print of every person is different.",
  "Kichu turtle tader pichon diye shash nite pare.",
  "The first computer programmer was Ada Lovelace.",
  "A group of porcupines is called a prickle.",
  "Jellyfish der brain, heart ba haddi nai, tobuo tara shomudre beche ache million bochor dhore.",
  "The Sahara desert pray puro United States er soman boro.",
  "Cheetah 0 theke 100 km/h uthte pare pray 3 second e.",
  "A cloud can weigh more than a million pounds.",
  "Manusher chokh pray 10 million color alada korte pare.",
  "The Great Barrier Reef is the largest living structure on Earth.",
  "Panda ra diner beshirbhag somoy kheye katay, karon bamboo te calorie kom.",
  "A single strand of spaghetti is called a spaghetto.",
  "Bishwer sobcheye chhoto desh Vatican City, matro pray 0.49 square kilometre.",
  "Octopus ra tader bahu diye taste korte pare.",
  "The moon is drifting away from Earth about 3.8 cm per year.",
  "Manusher mostishko ghumanor somoy o active thake.",
  "A group of owls is called a parliament.",
  "Kichu gach onno gach ke chemical signal diye bipod somporke sotorko korte pare.",
  "The first oranges from Southeast Asia were green, not orange.",
  "Hummingbird pichoneo urte pare.",
  "A neutron star is so dense that a teaspoon of it would weigh billions of tons.",
  "Bangladesh er jatiyo fol kathal.",
  "Sea turtles can navigate using Earth's magnetic field."
];

function localFact(random = Math.random) {
  return pickRandom(FACTS, random);
}

async function apiFact(deps = {}) {
  const data = await fetchJson("https://uselessfacts.jsph.pl/api/v2/facts/random", {
    params: { language: "en" },
    timeoutMs: 8000,
    label: "Fact API",
    fetchImpl: deps.fetchImpl
  });
  const text = cleanText(data?.text);
  if (!text) throw new Error("Fact API theke fact pawa jayni");
  return text;
}

function formatFact(text, source = "ZK Bot fact list", note = "") {
  const sections = [
    { lines: [text] },
    { lines: [{ label: "Source", value: source }] }
  ];
  if (note) sections.push({ lines: [note] });
  return zkBox({
    title: "Did You Know?",
    icon: "💡",
    sections
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const random = deps.random || Math.random;
  const wantsApi = String(args[0] || "").toLowerCase() === "api" || deps.useApi === true;

  if (!wantsApi) return message.reply(formatFact(localFact(random)));

  try {
    return message.reply(formatFact(await apiFact(deps), "Useless Facts API"));
  } catch (err) {
    return message.reply(formatFact(
      localFact(random),
      "ZK Bot fact list",
      `ℹ️ API kaj koreni (${safeErrorMessage(err)}), tai local fact dilam.`
    ));
  }
}

module.exports = {
  config: {
    name: "fact",
    aliases: ["facts", "randomfact"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Get a random interesting fact"
    },
    shortDescription: "Random interesting fact",
    longDescription:
      "Get a random interesting fact from ZK Bot's local list, or try the free Useless Facts API with local fallback.",
    category: "fun",
    guide: {
      en: "{pn} — random fact\n{pn} api — API theke fact (fallback local)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { FACTS, localFact, apiFact, formatFact, run }
};
