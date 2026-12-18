const { httpGetBuffer } = require("./assets/zkFca.js");
const fs = require("fs-extra");
const path = require("path");

/**
 * EmojiMix — ZK Bot v2 (by ZK Zihad)
 * Source: Emoji Kitchen (Google) via emojik API — free, no key.
 */

// API re-verify (2026-12-18): emojik answered 200 PNG. The zkFca
// fetch path has no socket timeout, so the download is
// deadline-wrapped — a hung socket must never hang the command.
function withTimeout(promise, ms = 30000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Emojimix server response dite deri koreche (timeout ${Math.round(ms / 1000)}s)`);
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchMix(emoji1, emoji2, deps = {}) {
  const url = `https://emojik.vercel.app/s/${encodeURIComponent(emoji1)}_${encodeURIComponent(emoji2)}?size=256`;
  const getBuffer = deps.httpGetBuffer || httpGetBuffer;
  const buffer = await withTimeout(getBuffer(url, { timeoutMs: deps.timeoutMs ?? 8000 }), deps.timeoutMs ?? 8000);
  if (!buffer || buffer.length < 100) return null;
  return buffer;
}

module.exports = {
  config: {
    name: "emojimix",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Mix 2 emojis together (Emoji Kitchen)"
    },
    guide: {
      en: "{pn} <emoji1> <emoji2>\nExample: {pn} 🤣 🥰"
    },
    category: "fun"
  },

  onStart: async function ({ message, args }) {
    const emoji1 = args[0];
    const emoji2 = args[1];
    if (!emoji1 || !emoji2) return message.SyntaxError();

    const tmpFiles = [];
    try {
      // v2.9.9: both mix directions fetch in parallel.
      const [mix1, mix2] = await Promise.all([
        fetchMix(emoji1, emoji2).catch(() => null),
        fetchMix(emoji2, emoji1).catch(() => null)
      ]);
      const buffers = [];
      if (mix1) buffers.push(mix1);
      if (mix2 && (!mix1 || !mix2.equals(mix1))) buffers.push(mix2);

      if (!buffers.length) {
        return message.reply(`❌ Sorry, ${emoji1} ar ${emoji2} mix kora jayna. Onno emoji diye try koro.`);
      }

      const attachments = [];
      for (let i = 0; i < buffers.length; i++) {
        const p = path.join(__dirname, "tmp", `emojimix_${Date.now()}_${i}.png`);
        await fs.ensureDir(path.dirname(p));
        await fs.writeFile(p, buffers[i]);
        tmpFiles.push(p);
        attachments.push(fs.createReadStream(p));
      }

      await message.reply({
        body: `✨ ${emoji1} + ${emoji2} mix kore ${attachments.length} ta emoji banano hoyeche!`,
        attachment: attachments
      });
    } catch (err) {
      return message.reply(`❌ Emojimix fail hoise: ${err.message || err}`);
    } finally {
      for (const p of tmpFiles) await fs.remove(p).catch(() => {});
    }
  },

  _test: { fetchMix, withTimeout }
};
