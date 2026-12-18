"use strict";

/**
 * Namaz — ZK Bot (by ZK Zihad)
 * Prayer times by city from the Aladhan API (free, no API key).
 * https://aladhan.com/prayer-times-api
 */

const { httpGetJson } = require("./assets/zkFca.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

const PRAYERS = [
  ["Fajr", "🌅"],
  ["Sunrise", "🌄"],
  ["Dhuhr", "☀️"],
  ["Asr", "🌤️"],
  ["Maghrib", "🌇"],
  ["Isha", "🌙"]
];

function withTimeout(promise, ms = 20000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("request timed out")), ms))
  ]);
}

function to12h(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm || "--:--";
  const suffix = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function minutesOf(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
}

// Current minutes-of-day in the city's timezone, so "next prayer"
// is right even when the server runs in another timezone.
function nowMinutesIn(timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone || "Asia/Dhaka",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return (h % 24) * 60 + m;
  } catch (_) {
    return null;
  }
}

module.exports = {
  config: {
    name: "namaz",
    aliases: ["prayer", "salah", "namaj"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Prayer times for a city (Aladhan API, no key needed)"
    },
    category: "info",
    guide: {
      en: "{pn} [city]\n{pn} [city], [country]\nExample: {pn} Dhaka\nExample: {pn} London, UK"
    }
  },

  onStart: async function ({ args, message }) {
    const input = args.join(" ").trim();
    let city = "Dhaka";
    let country = "Bangladesh";
    if (input) {
      const parts = input.split(",").map((s) => s.trim()).filter(Boolean);
      city = parts[0] || city;
      if (parts[1]) country = parts[1];
    }

    try {
      const data = await withTimeout(httpGetJson("https://api.aladhan.com/v1/timingsByCity", {
        city,
        country,
        method: 1
      }));
      const timings = data?.data?.timings;
      if (!timings) return message.reply(simpleBox("Prayer Times", [`Prayer times not found for "${city}". Check the city name and try again.`], "❌"));

      const meta = data.data.meta || {};
      const hijri = data.data.date?.hijri;
      const readable = data.data.date?.readable || "";

      const nowMin = nowMinutesIn(meta.timezone);
      let nextName = null;
      let nextInMin = null;
      if (nowMin != null) {
        for (const [name] of PRAYERS) {
          if (name === "Sunrise") continue; // sunrise is not a prayer
          const t = minutesOf(timings[name]);
          if (t != null && t > nowMin) {
            nextName = name;
            nextInMin = t - nowMin;
            break;
          }
        }
        if (!nextName) {
          nextName = "Fajr (tomorrow)";
          const fajr = minutesOf(timings.Fajr);
          nextInMin = fajr != null ? fajr + 1440 - nowMin : null;
        }
      }

      const dateLines = [];
      if (readable) dateLines.push(`📅 ${readable}`);
      if (hijri) dateLines.push(`${hijri.day} ${hijri.month?.en || ""} ${hijri.year} AH`);

      const prayerLines = PRAYERS.map(([name, emoji]) => {
        const mark = nextName === name ? " ⏭️" : "";
        return `${emoji} ${name}: ${to12h(timings[name])}${mark}`;
      });

      const footLines = [];
      if (nextName && nextInMin != null) {
        const h = Math.floor(nextInMin / 60);
        const m = nextInMin % 60;
        footLines.push(`⏭️ Next: ${nextName} (in ${h ? `${h}h ` : ""}${m}m)`);
      }
      if (meta.method?.name) footLines.push(`📐 Method: ${meta.method.name}`);

      return message.reply(zkBox({
        title: `Prayer Times — ${city}, ${country}`,
        icon: "🕌",
        sections: [
          ...(dateLines.length ? [{ lines: dateLines }] : []),
          { heading: "Prayer Times", lines: prayerLines },
          ...(footLines.length ? [{ lines: footLines }] : [])
        ]
      }));
    } catch (err) {
      return message.reply(simpleBox("Prayer Times", [`Could not fetch prayer times: ${err.message || err}`], "❌"));
    }
  }
};
