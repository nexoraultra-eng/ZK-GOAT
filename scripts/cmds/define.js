"use strict";

/**
 * Define — ZK Bot (by ZK Zihad)
 * English word meaning, pronunciation, examples and
 * synonyms from the free Dictionary API (no key).
 *
 * Source: https://api.dictionaryapi.dev/api/v2/entries/en/<word>
 *
 * Usage: _define <word>
 */

const { zkBox, simpleBox } = require("./assets/zkBox.js");
const { fetchJson, truncate, cleanText } = require("./assets/zkWeb.js");

// v2.9.9 speed: per-word cache (definitions don't change, 1h
// TTL) + API timeout tightened 20s -> 8s.
const DEFINE_CACHE_TTL_MS = 60 * 60 * 1000;
const defineCache = new Map();

async function lookupWord(word, deps = {}) {
  const now = deps.now || Date.now;
  const cacheOn = deps.useCache === true || !deps.fetchImpl;
  const key = String(word || "").toLowerCase();
  if (cacheOn) {
    const hit = defineCache.get(key);
    if (hit && hit.expiresAt > now()) return hit.entry;
  }
  const data = await fetchJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "Dictionary API",
    fetchImpl: deps.fetchImpl
  });
  if (!Array.isArray(data) || !data.length) throw new Error("No meaning found for that word");
  if (cacheOn) defineCache.set(key, { entry: data[0], expiresAt: now() + DEFINE_CACHE_TTL_MS });
  return data[0];
}

function firstPhonetic(entry) {
  if (entry?.phonetic) return entry.phonetic;
  const found = (entry?.phonetics || []).find((p) => p?.text);
  return found?.text || "";
}

function audioUrl(entry) {
  const found = (entry?.phonetics || []).find((p) => p?.audio);
  return found?.audio || "";
}

function formatDefinition(entry) {
  const lines = [];
  const phonetic = firstPhonetic(entry);
  if (phonetic) lines.push({ label: "Pronunciation", value: phonetic });
  const audio = audioUrl(entry);
  if (audio) lines.push(`🔊 Audio: ${audio}`);

  const sections = [{ lines }];
  for (const meaning of (entry?.meanings || []).slice(0, 3)) {
    const defs = (meaning.definitions || []).slice(0, 3);
    const sectionLines = [];
    defs.forEach((def, index) => {
      sectionLines.push(`${index + 1}. ${truncate(def.definition, 260)}`);
      if (def.example) sectionLines.push(`Example: ${truncate(def.example, 180)}`);
    });
    const synonyms = [...new Set([...(meaning.synonyms || []), ...defs.flatMap((d) => d.synonyms || [])])].slice(0, 8);
    if (synonyms.length) sectionLines.push({ label: "Synonyms", value: synonyms.join(", ") });
    sections.push({ heading: meaning.partOfSpeech || "Meaning", lines: sectionLines });
  }

  return zkBox({
    title: cleanText(entry?.word || "Dictionary"),
    icon: "📖",
    sections
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const word = args.join(" ").trim().split(/\s+/)[0] || "";
  if (!word) {
    return message.reply(simpleBox("Dictionary", ["Enter a word:", "_define serendipity"], "📖"));
  }
  if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(word)) {
    return message.reply(simpleBox("Dictionary", ["Enter an English word, e.g.: _define brave"], "📖"));
  }

  try {
    const entry = await lookupWord(word, deps);
    return message.reply(formatDefinition(entry));
  } catch (err) {
    if (err.status === 404) {
      return message.reply(simpleBox("Dictionary", [`"${word}" was not found in the dictionary. Check the spelling.`], "❌"));
    }
    // Short failure box only — never raw err.message.
    return message.reply(simpleBox("Dictionary", ["Could not fetch the meaning. Try again in a bit."], "❌"));
  }
}

module.exports = {
  config: {
    name: "define",
    aliases: ["dict", "dictionary", "meaning"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Get English word meaning, pronunciation and examples"
    },
    shortDescription: "English word meaning",
    longDescription:
      "Look up an English word in the free Dictionary API and show pronunciation, meanings, examples, synonyms and audio link when available.",
    category: "utility",
    guide: {
      en: "{pn} <word>\nExample: {pn} serendipity"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { lookupWord, firstPhonetic, audioUrl, formatDefinition, run }
};
