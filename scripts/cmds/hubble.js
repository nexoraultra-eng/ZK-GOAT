const { fetchJson, fetchText, fetchBuffer, safeErrorMessage, LIMITS } = require("./assets/zkWeb.js");
const { errorBox, simpleBox } = require("./assets/zkBox.js");
const fs = require("fs-extra");
const path = require("path");

/**
 * Hubble — ZK Bot v2 (by ZK Zihad)
 * "What did Hubble see on your birthday?" — data from local nasa.json,
 * image resolved live from the NASA Science page (og:image).
 *
 * v2.9.3 audit fix: network steps are time-boxed via zkWeb
 * (data 10s, page 8s, image 15s) so a slow NASA response cannot
 * stall the command; the local-data/text-only fallbacks stay.
 */

const pathData = path.join(__dirname, "assets", "hubble", "nasa.json");
let hubbleData = null;

async function loadData(deps = {}) {
  if (hubbleData) return hubbleData;
  if (!fs.existsSync(pathData)) {
    const data = await fetchJson(
      "https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2/main/scripts/cmds/assets/hubble/nasa.json",
      { timeoutMs: deps.timeoutMs ?? 10000, label: "Hubble data", fetchImpl: deps.fetchImpl }
    );
    await fs.ensureDir(path.dirname(pathData));
    await fs.writeJson(pathData, data, { spaces: 2 });
  }
  hubbleData = await fs.readJson(pathData);
  return hubbleData;
}

async function resolveImage(url, deps = {}) {
  // Old hubblesite.org links redirect to science.nasa.gov asset pages,
  // which carry the real image in og:image.
  const html = await fetchText(url, {
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "NASA page",
    fetchImpl: deps.fetchImpl
  });
  const m = html.match(/property="og:image" content="([^"]+)"/);
  return m ? m[1].replace(/&amp;/g, "&") : null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parseDateText(input) {
  const parts = String(input || "").split(/[-/]/).map((s) => parseInt(s, 10));
  if (parts.length !== 2 || parts.some(isNaN)) return null;
  const [month, day] = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${MONTHS[month - 1]} ${day}`;
}

module.exports = {
  config: {
    name: "hubble",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "View Hubble telescope image for a birthday date"
    },
    category: "image",
    guide: {
      en: "{pn} <date (mm-dd)>\nExample: {pn} 01-01"
    }
  },

  onLoad: async function () {
    try {
      await loadData();
    } catch (_) {}
  },

  onStart: async function ({ message, args }) {
    const dateText = parseDateText(args[0]);
    if (!dateText) return message.reply(simpleBox("Hubble", ["Enter a date in mm-dd format.", "Example: _hubble 01-01"], "🔭"));

    try {
      const data = await loadData();
      const entry = data.find((e) => e.date.startsWith(dateText + " ") || e.date === dateText);
      if (!entry) return message.reply(errorBox("Hubble", "No Hubble image found for this date."));

      const msg =
        `📅 Date: ${entry.date}\n`
        + `🌀 Name: ${entry.name}\n`
        + `📖 Caption: ${entry.caption}\n`
        + `🔗 Source: ${entry.url}`;

      let imageUrl = null;
      try {
        imageUrl = await resolveImage(entry.url);
      } catch (_) {}

      // Local fallback: caption/link reply even when the image
      // page or download times out.
      if (!imageUrl) return message.reply(msg);

      const tmpPath = path.join(__dirname, "tmp", `hubble_${Date.now()}.jpg`);
      try {
        const { buffer } = await fetchBuffer(imageUrl, {
          timeoutMs: 10000,
          maxBytes: LIMITS.image,
          label: "Hubble image"
        });
        await fs.ensureDir(path.dirname(tmpPath));
        await fs.writeFile(tmpPath, buffer);
        await message.reply({ body: msg, attachment: fs.createReadStream(tmpPath) });
      } catch (_) {
        await message.reply(msg);
      } finally {
        await fs.remove(tmpPath).catch(() => {});
      }
    } catch (err) {
      return message.reply(errorBox("Hubble", `Could not fetch the Hubble image: ${safeErrorMessage(err, "NASA server did not respond")}. Try again in a bit.`));
    }
  },

  _test: { parseDateText, resolveImage, loadData }
};
