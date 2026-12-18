const { httpGetBuffer } = require("./assets/zkFca.js");
const fs = require("fs-extra");
const path = require("path");

/**
 * Avatar — ZK Bot v2 (by ZK Zihad)
 * Source: DiceBear API (free, no key) + local canvas signature frame.
 */

const STYLES = [
  "adventurer", "avataaars", "bottts", "lorelei", "micah",
  "notionists", "personas", "pixel-art", "thumbs", "fun-emoji",
  "big-smile", "croodles", "dylan", "glass", "identicon"
];

// API re-verify (2026-12-18): DiceBear 9.x answered 200 PNG.
// The zkFca fetch path has no socket timeout, so the download is
// deadline-wrapped — a hung socket must never hang the command.
function withTimeout(promise, ms = 30000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Avatar server took too long to respond (timeout ${Math.round(ms / 1000)}s)`);
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchAvatar(style, seed, bgColor, deps = {}) {
  const params = new URLSearchParams({ seed, size: "512" });
  if (bgColor) params.set("backgroundColor", bgColor.replace(/^#/, ""));
  const url = `https://api.dicebear.com/9.x/${style}/png?${params.toString()}`;
  const getBuffer = deps.httpGetBuffer || httpGetBuffer;
  return await withTimeout(getBuffer(url, { timeoutMs: deps.timeoutMs ?? 8000 }), deps.timeoutMs ?? 8000);
}

async function addSignatureFrame(avatarBuffer, signature, bgText) {
  let Canvas;
  try {
    Canvas = require("canvas");
  } catch (_) {
    return avatarBuffer;
  }
  try {
    const W = 720;
    const H = 860;
    const canvas = Canvas.createCanvas(W, H);
    const ctx = canvas.getContext("2d");

    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, "#1b1035");
    grad.addColorStop(1, "#0b3d91");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    if (bgText) {
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 90px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(bgText.slice(0, 12), W / 2, 150);
      ctx.globalAlpha = 1;
    }

    const img = await Canvas.loadImage(avatarBuffer);
    const size = 560;
    const x = (W - size) / 2;
    const y = 90;
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, x, y, size, size);
    ctx.restore();

    ctx.strokeStyle = "#8f7bff";
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(W / 2, y + size / 2, size / 2 + 4, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 52px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText((signature || "ZK Bot").slice(0, 24), W / 2, y + size + 85);

    // v2.8.9: no footer branding text on avatar cards (ZK Zihad).

    // v2.3.7: async JPEG encode — the old synchronous PNG encode
    // of a 720x860 canvas blocked the event loop long enough to
    // starve hosting health checks on a 512MB host.
    await new Promise((resolve) => setImmediate(resolve));
    return await new Promise((resolve, reject) => {
      canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/jpeg", { quality: 0.88 });
    });
  } catch (_) {
    return avatarBuffer;
  }
}

module.exports = {
  config: {
    name: "avatar",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Create a cartoon avatar with signature frame (DiceBear)"
    },
    category: "image",
    guide: {
      en: "{pn} <name/seed> | <signature> | <style> | <bg color hex>\n"
        + "{pn} styles — show all styles\n"
        + "Example: {pn} ZK Zihad | ZK Zihad | adventurer\n"
        + "Example: {pn} Rafi | Rafi | bottts | 00bfff"
    }
  },

  onStart: async function ({ args, message }) {
    const raw = args.join(" ").trim();
    if (!raw) return message.SyntaxError();

    if (raw.toLowerCase() === "styles" || raw.toLowerCase() === "help") {
      return message.reply(
        "🎨 Avatar styles:\n" + STYLES.join(", ") + "\n\n"
        + "Usage: /avatar <name> | <signature> | <style>\n"
        + "Example: /avatar ZK Zihad | ZK Zihad | adventurer"
      );
    }

    const parts = raw.split("|").map((s) => s.trim());
    const seed = parts[0] || "ZK";
    const signature = parts[1] || seed;
    let style = (parts[2] || "adventurer").toLowerCase();
    const bgColor = parts[3] || "";

    if (!STYLES.includes(style)) {
      // numeric style index support (old usage: character id)
      const idx = parseInt(style, 10);
      if (!isNaN(idx) && STYLES[idx]) style = STYLES[idx];
      else return message.reply(`❌ Style "${style}" not found.\nAvailable: ${STYLES.join(", ")}`);
    }

    const waitMsg = await message.reply("🎨 Making your avatar, please wait...");
    let tmpPath = path.join(__dirname, "tmp", `avatar_${Date.now()}.jpg`);
    try {
      const avatar = await fetchAvatar(style, seed, bgColor);
      const framed = await addSignatureFrame(avatar, signature, seed);
      // Canvas-failure fallback returns the raw DiceBear PNG —
      // keep the file extension honest for the uploader's mime pick.
      if (!(framed[0] === 0xff && framed[1] === 0xd8))
        tmpPath = tmpPath.replace(/\.jpg$/, ".png");
      await fs.ensureDir(path.dirname(tmpPath));
      await fs.writeFile(tmpPath, framed);
      await message.reply({
        body: `✅ Your avatar is ready!\n👤 Name: ${seed}\n🎨 Style: ${style}\n✍️ Signature: ${signature}`,
        attachment: fs.createReadStream(tmpPath)
      });
    } catch (err) {
      await message.reply(`❌ Could not create the avatar: ${err.message || err}`);
    } finally {
      await fs.remove(tmpPath).catch(() => {});
      if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
    }
  },

  _test: { fetchAvatar, withTimeout, STYLES }
};
