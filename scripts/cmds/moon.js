const fs = require("fs-extra");
const { httpGetBuffer } = require("./assets/zkFca.js");
const path = require("path");

/**
 * Moon — ZK Bot v2 (by ZK Zihad)
 * Moon phase is calculated locally (no scraping, never breaks).
 * Phase images: lunaf.com moon phase PNGs.
 */

const SYNODIC = 29.53058867;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14); // Jan 6, 2000

function moonPhase(date) {
  const days = (date.getTime() - KNOWN_NEW_MOON) / 86400000;
  const age = ((days % SYNODIC) + SYNODIC) % SYNODIC;
  const illumination = (1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2;
  const phaseIndex = Math.round(age) % 30;

  let name;
  if (age < 1.8) name = "New Moon 🌑";
  else if (age < 5.5) name = "Waxing Crescent 🌒";
  else if (age < 9.2) name = "First Quarter 🌓";
  else if (age < 12.9) name = "Waxing Gibbous 🌔";
  else if (age < 16.6) name = "Full Moon 🌕";
  else if (age < 20.3) name = "Waning Gibbous 🌖";
  else if (age < 24.0) name = "Last Quarter 🌗";
  else if (age < 27.7) name = "Waning Crescent 🌘";
  else name = "New Moon 🌑";

  return { age, illumination, phaseIndex, name };
}

function parseDate(str) {
  if (!str) return new Date();
  const parts = str.split(/[/-]/).map((s) => parseInt(s, 10));
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  let [a, b, c] = parts;
  // support DD/MM/YYYY and YYYY/MM/DD
  let day, month, year;
  if (a > 31) { year = a; month = b; day = c; }
  else { day = a; month = b; year = c; }
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

async function fetchPhaseImage(phaseIndex) {
  const urls = [
    `https://lunaf.com/img/moon/h-phase-${phaseIndex}.png`,
    `https://lunaf.com/img/moon/h-phase-${(phaseIndex + 1) % 30}.png`
  ];
  for (const url of urls) {
    try {
      const buffer = await httpGetBuffer(url);
      if (buffer && buffer.length > 1000) return buffer;
    } catch (_) {}
  }
  return null;
}

async function makeWallpaper(moonBuffer, caption) {
  let Canvas;
  try {
    Canvas = require("canvas");
  } catch (_) {
    return null;
  }
  try {
    const canvas = Canvas.createCanvas(1080, 2400);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, 1080, 2400);
    const img = await Canvas.loadImage(moonBuffer);
    const size = 970;
    ctx.drawImage(img, 540 - size / 2, 1200 - size / 2, size, size);
    ctx.fillStyle = "white";
    ctx.font = "60px sans-serif";
    ctx.textAlign = "center";
    const words = caption.split(/\s+/);
    const lines = [];
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > 900 && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
    let y = 2050 - (lines.length / 2) * 75;
    for (const l of lines) { ctx.fillText(l, 540, y); y += 75; }
    return canvas.toBuffer("image/png");
  } catch (_) {
    return null;
  }
}

module.exports = {
  config: {
    name: "moon",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "View the moon phase image for a chosen night (dd/mm/yyyy)"
    },
    category: "image",
    guide: {
      en: "{pn} <day/month/year>\n{pn} <day/month/year> <caption> — wallpaper with caption\nExample: {pn} 17/12/2026"
    }
  },

  onStart: async function ({ args, message }) {
    const date = parseDate(args[0]);
    if (!date) return message.reply("🌙 Sothik date dao DD/MM/YYYY format e.\nExample: /moon 17/12/2026");

    const { age, illumination, phaseIndex, name } = moonPhase(date);
    const dateText = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    const msg =
      `🌙 Moon on ${dateText}\n`
      + `Phase: ${name}\n`
      + `Illumination: ${Math.round(illumination * 100)}%\n`
      + `Moon age: ${age.toFixed(1)} days`;

    const moonBuffer = await fetchPhaseImage(phaseIndex);
    if (!moonBuffer) return message.reply(msg + "\n\n⚠️ Moon image ante parlam na, kintu phase info upore dilam.");

    const tmpPath = path.join(__dirname, "tmp", `moon_${Date.now()}.png`);
    try {
      await fs.ensureDir(path.dirname(tmpPath));
      const caption = args.slice(1).join(" ").trim();
      let finalBuffer = moonBuffer;
      if (caption) {
        const wallpaper = await makeWallpaper(moonBuffer, caption);
        if (wallpaper) finalBuffer = wallpaper;
      }
      await fs.writeFile(tmpPath, finalBuffer);
      await message.reply({ body: msg, attachment: fs.createReadStream(tmpPath) });
    } catch (err) {
      await message.reply(msg + `\n\n⚠️ Image pathate problem: ${err.message || err}`);
    } finally {
      await fs.remove(tmpPath).catch(() => {});
    }
  }
};
