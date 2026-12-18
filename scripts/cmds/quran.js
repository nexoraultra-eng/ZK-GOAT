"use strict";

/**
 * Quran — ZK Bot (by ZK Zihad)
 * A random ayah in Arabic (Uthmani script) with Bangla translation,
 * from the AlQuran Cloud API (free, no API key).
 * https://alquran.cloud/api
 *
 * Usage:
 *   /quran           random ayah
 *   /quran 2:255     specific ayah (surah:ayah)
 */

const { httpGetJson } = require("./assets/zkFca.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

function withTimeout(promise, ms = 20000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("request timed out")), ms))
  ]);
}

function parseRef(input) {
  const m = String(input || "").trim().match(/^(\d{1,3})\s*[:.\-]\s*(\d{1,3})$/);
  if (!m) return null;
  const surah = Number(m[1]);
  const ayah = Number(m[2]);
  if (surah < 1 || surah > 114 || ayah < 1 || ayah > 286) return null;
  return `${surah}:${ayah}`;
}

function formatAyah(arabic, bangla) {
  const surah = arabic.surah || {};
  const ref = `${surah.number}:${arabic.numberInSurah}`;
  const meta = [];
  if (surah.englishNameTranslation) meta.push(surah.englishNameTranslation);
  if (surah.revelationType) meta.push(surah.revelationType);
  if (arabic.juz) meta.push(`Juz ${arabic.juz}`);
  return zkBox({
    title: `Surah ${surah.englishName || ""} (${surah.name || ""}) — Ayah ${ref}`,
    icon: "📖",
    sections: [
      { lines: [arabic.text] },
      { heading: "Bangla", lines: [`🇧🇩 ${bangla.text}`] },
      ...(meta.length ? [{ lines: [`ℹ️ ${meta.join(" • ")}`] }] : [])
    ]
  });
}

module.exports = {
  config: {
    name: "quran",
    aliases: ["ayah", "ayat"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Random Quran ayah with Bangla translation (AlQuran Cloud, no key)"
    },
    category: "info",
    guide: {
      en: "{pn} — random ayah\n{pn} <surah>:<ayah> — specific ayah\nExample: {pn} 2:255"
    }
  },

  onStart: async function ({ args, message }) {
    const ref = parseRef(args.join(" "));
    const url = ref
      ? `https://api.alquran.cloud/v1/ayah/${ref}/editions/quran-uthmani,bn.bengali`
      : "https://api.alquran.cloud/v1/ayah/random/editions/quran-uthmani,bn.bengali";

    try {
      const data = await withTimeout(httpGetJson(url));
      const editions = data?.data;
      if (!Array.isArray(editions) || editions.length < 2)
        return message.reply(simpleBox("Quran", ["Ayah pawa jayni. Abar try koro."], "❌"));
      const arabic = editions.find((e) => e.edition?.identifier === "quran-uthmani") || editions[0];
      const bangla = editions.find((e) => e.edition?.identifier === "bn.bengali") || editions[1];
      if (!arabic?.text || !bangla?.text)
        return message.reply(simpleBox("Quran", ["Ayah pawa jayni. Abar try koro."], "❌"));
      const full = formatAyah(arabic, bangla);
      // v2.8.9: the longest ayahs (Arabic + Bangla) can exceed a
      // safe single-message length. Split into two messages
      // instead of truncating scripture.
      const MAX_SINGLE_MESSAGE_CHARS = 3500;
      if (full.length <= MAX_SINGLE_MESSAGE_CHARS)
        return message.reply(full);
      const surah = arabic.surah || {};
      const ref = `${surah.number}:${arabic.numberInSurah}`;
      await message.reply(zkBox({
        title: `Surah ${surah.englishName || ""} (${surah.name || ""}) — Ayah ${ref}`,
        icon: "📖",
        sections: [{ lines: [arabic.text] }]
      }));
      return message.reply(zkBox({
        title: `Ayah ${ref} — Bangla`,
        icon: "📖",
        sections: [{ lines: [`🇧🇩 ${bangla.text}`] }]
      }));
    } catch (err) {
      return message.reply(simpleBox("Quran", [`Quran ayah ante parlam na: ${err.message || err}`], "❌"));
    }
  }
};
