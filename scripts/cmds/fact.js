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
  "An octopus has three hearts, and two of them pump blood to the gills.",
  "Honey almost never spoils; honey thousands of years old has still been eaten.",
  "Bananas are berries in botanical terms, but strawberries are not.",
  "Sharks have no bones; their skeleton is made of cartilage.",
  "The Eiffel Tower can grow about 15 cm taller in summer because the metal expands.",
  "Sea otters hold hands while sleeping so they don't drift away.",
  "A day on Venus is longer than a year on Venus.",
  "Research suggests the human nose can distinguish about a trillion different smells.",
  "Wombat poop is cube-shaped.",
  "The first oranges were not orange; Southeast Asian oranges were greenish.",
  "Footprints on the Moon can last for many years because there is no wind or rain there.",
  "A group of flamingos is called a flamboyance.",
  "Hot water can sometimes freeze faster than cold water; this is called the Mpemba effect.",
  "Koala fingerprints can have unique patterns very similar to human ones.",
  "The heart of a blue whale can weigh as much as a small car.",
  "Cox's Bazar in Bangladesh is one of the longest natural sea beaches in the world.",
  "A single bolt of lightning is about five times hotter than the surface of the Sun.",
  "Sea cucumbers can push out parts of their insides when scared, then grow them back.",
  "The unicorn is Scotland's national animal.",
  "About 60% of the human body is water.",
  "Cows have best friends and can become stressed when separated from them.",
  "The Great Wall of China is not a single wall; it is a network of many walls and fortresses.",
  "A jiffy is an actual unit of time in physics and computing contexts.",
  "A single pineapple fruit can take about 18-24 months to grow on the plant.",
  "The fingerprints of a koala are so similar to humans that they can contaminate crime scenes.",
  "Saturn is less dense than water; in a big enough bathtub, it would float.",
  "A bolt of lightning can heat air to about 30,000 kelvin.",
  "Bangla is one of the most widely spoken native languages in the world.",
  "The inventor of the Pringles can is buried in one.",
  "A mantis shrimp's punch is so powerful it creates tiny bubbles in the water.",
  "Scotland is said to have 421 words for snow.",
  "A day on Mercury lasts about 59 Earth days.",
  "Human bone can be stronger than steel for its weight.",
  "The tongue print of every person is different.",
  "Some turtles can breathe through their rear ends.",
  "The first computer programmer was Ada Lovelace.",
  "A group of porcupines is called a prickle.",
  "Jellyfish have no brain, heart or bones, yet they have lived in the ocean for millions of years.",
  "The Sahara desert is almost as big as the entire United States.",
  "A cheetah can go from 0 to 100 km/h in about 3 seconds.",
  "A cloud can weigh more than a million pounds.",
  "The human eye can distinguish about 10 million colors.",
  "The Great Barrier Reef is the largest living structure on Earth.",
  "Pandas spend most of the day eating because bamboo is low in calories.",
  "A single strand of spaghetti is called a spaghetto.",
  "The world's smallest country is Vatican City, only about 0.49 square kilometres.",
  "Octopuses can taste with their arms.",
  "The moon is drifting away from Earth about 3.8 cm per year.",
  "The human brain stays active while you sleep.",
  "A group of owls is called a parliament.",
  "Some trees can warn other trees about danger using chemical signals.",
  "The first oranges from Southeast Asia were green, not orange.",
  "Hummingbirds can fly backwards.",
  "A neutron star is so dense that a teaspoon of it would weigh billions of tons.",
  "The national fruit of Bangladesh is the jackfruit.",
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
  if (!text) throw new Error("No fact returned from the Fact API");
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
      `ℹ️ API failed (${safeErrorMessage(err)}), so here is a local fact.`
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
      en: "{pn} — random fact\n{pn} api — fact from API (local fallback)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { FACTS, localFact, apiFact, formatFact, run }
};
