"use strict";

/**
 * ZK Pack Image — ZK Bot (by ZK Zihad)
 * Local canvas cards. No external images or fonts: bundled fonts in
 * assets/font are registered when present, system fonts are the fallback.
 * Failure throws (the handler reacts ❌ only). Missing text = usage.
 * clockimage/calendarimage use current Asia/Dhaka time; text is an
 * optional label there. asciiart replies with block-letter text.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_TEXT = 120;
const MAX_ASCII = 18;

let Canvas = null;
let fontsReady = false;
function loadCanvas() {
  if (!Canvas) Canvas = require("canvas");
  if (!fontsReady) {
    fontsReady = true;
    const fonts = [
      ["BeVietnamPro-Bold.ttf", "ZK Bold"],
      ["BeVietnamPro-SemiBold.ttf", "ZK SemiBold"],
      ["BeVietnamPro-Regular.ttf", "ZK Regular"],
      ["Kanit-SemiBoldItalic.ttf", "ZK Italic"]
    ];
    for (const [file, family] of fonts) {
      try {
        const p = path.join(__dirname, "font", file);
        if (fs.existsSync(p)) Canvas.registerFont(p, { family });
      } catch (_) { /* system font fallback */ }
    }
  }
  return Canvas;
}

const FONT = {
  bold: '"ZK Bold", "BeVietnamPro-Bold", sans-serif',
  semi: '"ZK SemiBold", "BeVietnamPro-SemiBold", sans-serif',
  regular: '"ZK Regular", "BeVietnamPro-Regular", sans-serif',
  italic: '"ZK Italic", "Kanit-SemiBoldItalic", sans-serif'
};

// name -> style. desc is the short English description.
const registry = {
  textcard:      { desc: "Text on a clean card", title: "Text Card", bg: ["#ffffff", "#e8eefc"], fg: "#17233f", accent: "#3b6fe0", pattern: "dots" },
  quotecard:     { desc: "Quote card", title: "Quote", bg: ["#1b1e2b", "#2c3049"], fg: "#f4f1e6", accent: "#e8c476", pattern: "stars", font: "italic", quote: true },
  namecard:      { desc: "Name card with initials", title: "Name Card", bg: ["#5b2ee5", "#9b3de0"], fg: "#ffffff", accent: "#ffd166", pattern: "circles", avatar: true },
  birthdaycard:  { desc: "Birthday card", title: "Happy Birthday", bg: ["#ff8fab", "#ffc2d4"], fg: "#5c1031", accent: "#ffffff", pattern: "confetti", balloons: true },
  lovecard:      { desc: "Love card with hearts", title: "Love", bg: ["#c9184a", "#ff5d8f"], fg: "#ffffff", accent: "#ffe5ec", pattern: "hearts" },
  wantedposter:  { desc: "Wanted poster", title: "WANTED", bg: ["#e8d5a8", "#d9bd7f"], fg: "#3d2a10", accent: "#7a4a12", pattern: "none", frame: true, silhouette: true, w: 800, h: 1000 },
  jailcard:      { desc: "Jail card with bars", title: "Jail", bg: ["#3a3f47", "#22262d"], fg: "#f2f2f2", accent: "#9aa3ad", pattern: "none", bars: true, w: 800, h: 1000 },
  ripcard:       { desc: "RIP tombstone card", title: "R.I.P", bg: ["#14161c", "#262a35"], fg: "#e8e8e8", accent: "#8b93a3", pattern: "stars", tombstone: true, w: 800, h: 1000 },
  certificate:   { desc: "Certificate card", title: "Certificate", bg: ["#fffaf0", "#f7ead0"], fg: "#4a3410", accent: "#b8860b", pattern: "none", frame: true, seal: true },
  idcard:        { desc: "ID card", title: "ID Card", bg: ["#ffffff", "#e6f0ff"], fg: "#12305e", accent: "#1f6feb", pattern: "dots", idcard: true },
  profilecard:   { desc: "Profile card", title: "Profile", bg: ["#0f2027", "#2c5364"], fg: "#ffffff", accent: "#37e0b0", pattern: "circles", avatar: true, barsStat: true },
  bannertext:    { desc: "Wide banner text", title: "", bg: ["#111111", "#333333"], fg: "#ffffff", accent: "#ffcc00", pattern: "stripes", upper: true, maxSize: 130, w: 1200, h: 400 },
  logotext:      { desc: "Logo text card", title: "", bg: ["#0b0b12", "#1c1c2e"], fg: "#ffffff", accent: "#00d4ff", pattern: "stars", logo: true, upper: true },
  gradientcard:  { desc: "Gradient text card", title: "Gradient", bg: ["#12002e", "#2b0057"], fg: "#ffffff", accent: "#ff71ce", pattern: "circles", effect: "gradient" },
  neontext:      { desc: "Neon glowing text", title: "", bg: ["#05050a", "#0d0d1f"], fg: "#b6ffff", accent: "#00e5ff", pattern: "none", effect: "neon", upper: true, maxSize: 110 },
  firetext:      { desc: "Fire text", title: "", bg: ["#160404", "#3d0a02"], fg: "#ffd23f", accent: "#ff6b00", pattern: "embers", effect: "fire", upper: true, maxSize: 110 },
  icetext:       { desc: "Ice text", title: "", bg: ["#0a2a4a", "#1668a8"], fg: "#eaf7ff", accent: "#7fdcff", pattern: "snow", effect: "ice", upper: true, maxSize: 110 },
  goldtext:      { desc: "Gold text", title: "", bg: ["#0a0a0a", "#201a08"], fg: "#ffd700", accent: "#b8860b", pattern: "stars", effect: "gold", upper: true, maxSize: 110 },
  rainbowtext:   { desc: "Rainbow text", title: "", bg: ["#191927", "#2a2a44"], fg: "#ffffff", accent: "#ff5d8f", pattern: "dots", effect: "rainbow", upper: true, maxSize: 100 },
  shadowtext:    { desc: "Shadow text", title: "", bg: ["#f4f1ea", "#e3dccb"], fg: "#222222", accent: "#c0392b", pattern: "dots", effect: "shadow", upper: true, maxSize: 110 },
  polaroid:      { desc: "Polaroid photo card", title: "", bg: ["#ffffff", "#ffffff"], fg: "#333333", accent: "#3b6fe0", pattern: "none", polaroid: true, w: 800, h: 1000 },
  memecaption:   { desc: "Meme caption card", title: "", bg: ["#2b6cb0", "#90cdf4"], fg: "#ffffff", accent: "#000000", pattern: "none", meme: true, upper: true },
  asciiart:      { desc: "Big block-letter text", title: "ASCII", bg: ["#0b0f0c", "#12241a"], fg: "#7dff9a", accent: "#2ecc71", pattern: "none", ascii: true },
  clockimage:    { desc: "Clock image (Dhaka time)", title: "Clock", bg: ["#101827", "#1d2f4d"], fg: "#ffffff", accent: "#ffb703", pattern: "stars", clock: true, optional: true, w: 900, h: 900 },
  calendarimage: { desc: "Calendar image (Dhaka date)", title: "Calendar", bg: ["#ffffff", "#eef3ff"], fg: "#17233f", accent: "#e63946", pattern: "none", calendar: true, optional: true, w: 900, h: 900 }
};
const names = Object.keys(registry);

function cleanText(text, max = MAX_TEXT) {
  return String(text == null ? "" : text).replace(/\s+/g, " ").trim().slice(0, max);
}

function usage(name) {
  const s = registry[name];
  return s && s.optional ? `Usage: _${name} [label]` : `Usage: _${name} <text>`;
}

// Deterministic RNG so a card looks the same on every render.
function rng(seedText) {
  let seed = 2166136261;
  for (const ch of String(seedText)) { seed ^= ch.charCodeAt(0); seed = Math.imul(seed, 16777619); }
  return function () {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507);
    seed = Math.imul(seed ^ (seed >>> 13), 3266489909);
    return ((seed ^= seed >>> 16) >>> 0) / 4294967296;
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function heart(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy + size * 0.35);
  ctx.bezierCurveTo(cx - size, cy - size * 0.45, cx - size * 0.35, cy - size, cx, cy - size * 0.35);
  ctx.bezierCurveTo(cx + size * 0.35, cy - size, cx + size, cy - size * 0.45, cx, cy + size * 0.35);
  ctx.fill();
  ctx.restore();
}

function pattern(ctx, kind, w, h, accent, rand) {
  if (!kind || kind === "none") return;
  ctx.save();
  if (kind === "dots") {
    ctx.fillStyle = accent; ctx.globalAlpha = 0.14;
    for (let x = 30; x < w; x += 56) for (let y = 30; y < h; y += 56) {
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === "stripes") {
    ctx.fillStyle = accent; ctx.globalAlpha = 0.16;
    for (let x = -h; x < w; x += 72) {
      ctx.beginPath();
      ctx.moveTo(x, h); ctx.lineTo(x + 28, h); ctx.lineTo(x + 28 + h, 0); ctx.lineTo(x + h, 0);
      ctx.closePath(); ctx.fill();
    }
  } else if (kind === "circles") {
    for (let i = 0; i < 26; i++) {
      ctx.globalAlpha = 0.07 + rand() * 0.12;
      ctx.fillStyle = i % 3 ? accent : "#ffffff";
      ctx.beginPath(); ctx.arc(rand() * w, rand() * h, 24 + rand() * 110, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === "stars" || kind === "snow" || kind === "embers") {
    for (let i = 0; i < 130; i++) {
      ctx.globalAlpha = 0.25 + rand() * 0.7;
      ctx.fillStyle = kind === "embers" ? (i % 2 ? "#ff8c00" : "#ffd23f") : "#ffffff";
      const r = kind === "snow" ? 2 + rand() * 4 : 1 + rand() * 2.6;
      ctx.beginPath(); ctx.arc(rand() * w, rand() * h, r, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === "confetti") {
    const colors = ["#ffffff", "#ffd166", "#06d6a0", "#118ab2", "#ef476f"];
    for (let i = 0; i < 150; i++) {
      ctx.globalAlpha = 0.55 + rand() * 0.45;
      ctx.fillStyle = colors[i % colors.length];
      ctx.save();
      ctx.translate(rand() * w, rand() * h);
      ctx.rotate(rand() * Math.PI);
      ctx.fillRect(-7, -3, 14, 6);
      ctx.restore();
    }
  } else if (kind === "hearts") {
    for (let i = 0; i < 34; i++) {
      ctx.globalAlpha = 0.12 + rand() * 0.3;
      heart(ctx, rand() * w, rand() * h, 16 + rand() * 42, "#ffffff");
    }
  }
  ctx.restore();
}

function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const word of text.split(" ")) {
    if (!word) continue;
    const last = lines[lines.length - 1];
    if (last && ctx.measureText(`${last} ${word}`).width <= maxWidth) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else if (ctx.measureText(word).width <= maxWidth) {
      lines.push(word);
    } else { // break a very long word by characters
      let chunk = "";
      for (const ch of word) {
        if (chunk && ctx.measureText(chunk + ch).width > maxWidth) { lines.push(chunk); chunk = ch; }
        else chunk += ch;
      }
      if (chunk) lines.push(chunk);
    }
  }
  return lines.length ? lines : [text];
}

// Draw wrapped, auto-sized text centered in box {x,y,w,h}.
function drawMainText(ctx, text, box, style) {
  const family = FONT[style.font || "bold"];
  let size = style.maxSize || 84;
  let lines = [];
  for (; size >= 26; size -= 4) {
    ctx.font = `${size}px ${family}`;
    lines = wrapLines(ctx, text, box.w);
    if (lines.length * size * 1.18 <= box.h) break;
  }
  lines = lines.slice(0, Math.max(1, Math.floor(box.h / (size * 1.18))));
  ctx.font = `${size}px ${family}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lineH = size * 1.18;
  const startY = box.y + box.h / 2 - ((lines.length - 1) * lineH) / 2;
  const cx = box.x + box.w / 2;

  lines.forEach((line, i) => {
    const y = startY + i * lineH;
    ctx.save();
    if (style.effect === "neon") {
      ctx.shadowColor = style.accent; ctx.shadowBlur = 34;
      ctx.strokeStyle = style.accent; ctx.lineWidth = 2;
      ctx.strokeText(line, cx, y); ctx.strokeText(line, cx, y);
      ctx.fillStyle = style.fg; ctx.fillText(line, cx, y);
    } else if (style.effect === "fire" || style.effect === "ice" || style.effect === "gold" || style.effect === "gradient") {
      const stops = {
        fire: ["#fff3b0", "#ffb703", "#fb8500", "#d00000"],
        ice: ["#ffffff", "#caf0f8", "#48cae4", "#0077b6"],
        gold: ["#fff8cc", "#ffd700", "#c99600", "#8a5a00"],
        gradient: ["#ff71ce", "#b967ff", "#01cdfe", "#05ffa1"]
      }[style.effect];
      const g = ctx.createLinearGradient(0, y - size / 2, 0, y + size / 2);
      stops.forEach((c, j) => g.addColorStop(j / (stops.length - 1), c));
      ctx.shadowColor = style.accent; ctx.shadowBlur = style.effect === "gold" ? 6 : 22;
      ctx.fillStyle = g; ctx.fillText(line, cx, y);
    } else if (style.effect === "rainbow") {
      const total = ctx.measureText(line).width;
      let x = cx - total / 2;
      ctx.textAlign = "left";
      [...line].forEach((ch, j) => {
        ctx.fillStyle = `hsl(${(j * 32 + i * 60) % 360}, 90%, 62%)`;
        ctx.fillText(ch, x, y);
        x += ctx.measureText(ch).width;
      });
    } else if (style.effect === "shadow") {
      ctx.fillStyle = style.accent;
      ctx.fillText(line, cx + size * 0.09, y + size * 0.09);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillText(line, cx + size * 0.045, y + size * 0.045);
      ctx.fillStyle = style.fg; ctx.fillText(line, cx, y);
    } else if (style.meme) {
      ctx.lineWidth = Math.max(4, size / 9);
      ctx.strokeStyle = "#000000"; ctx.strokeText(line, cx, y);
      ctx.fillStyle = "#ffffff"; ctx.fillText(line, cx, y);
    } else {
      ctx.fillStyle = style.fg; ctx.fillText(line, cx, y);
    }
    ctx.restore();
  });
  return lines.length;
}

function initials(text) {
  const words = text.split(" ").filter(Boolean);
  // Code points, not UTF-16 units: an emoji first letter
  // must not become a lone surrogate in the avatar.
  const first = [...(words[0] || "Z")][0] || "Z";
  const second = [...(words[1] || "")][0] || "";
  return (first + second).toUpperCase();
}

// Shrink the font until one line fits maxWidth (labels).
function fitFont(ctx, text, maxWidth, size, family) {
  let s = size;
  ctx.font = `${s}px ${family}`;
  while (s > 16 && ctx.measureText(text).width > maxWidth) {
    s -= 2;
    ctx.font = `${s}px ${family}`;
  }
  return s;
}

function drawAvatar(ctx, cx, cy, r, text, style) {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = style.accent; ctx.fill();
  ctx.lineWidth = 7; ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `${r * 0.85}px ${FONT.bold}`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(initials(text), cx, cy + 2);
  ctx.restore();
}

function scene(ctx, x, y, w, h) { // simple drawn landscape, no external image
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, "#7ec8f7"); g.addColorStop(0.65, "#cfeeff"); g.addColorStop(1, "#8fd18b");
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#ffd93b";
  ctx.beginPath(); ctx.arc(x + w * 0.8, y + h * 0.2, h * 0.11, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffffff";
  for (const [cx, cy, r] of [[0.22, 0.18, 0.07], [0.3, 0.15, 0.09], [0.55, 0.26, 0.06]]) {
    ctx.beginPath(); ctx.arc(x + w * cx, y + h * cy, h * r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = "#3e7d4e";
  ctx.beginPath();
  ctx.moveTo(x, y + h); ctx.lineTo(x + w * 0.34, y + h * 0.48); ctx.lineTo(x + w * 0.58, y + h);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#2f623d";
  ctx.beginPath();
  ctx.moveTo(x + w * 0.42, y + h); ctx.lineTo(x + w * 0.72, y + h * 0.55); ctx.lineTo(x + w, y + h);
  ctx.closePath(); ctx.fill();
}

// ---- 5x5 block font (original, A-Z 0-9) ----
const GLYPHS = {
  A: [".###.", "#...#", "#####", "#...#", "#...#"], B: ["####.", "#...#", "####.", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", ".####"], D: ["###..", "#..#.", "#...#", "#..#.", "###.."],
  E: ["#####", "#....", "####.", "#....", "#####"], F: ["#####", "#....", "####.", "#....", "#...."],
  G: [".####", "#....", "#.###", "#...#", ".###."], H: ["#...#", "#...#", "#####", "#...#", "#...#"],
  I: ["#####", "..#..", "..#..", "..#..", "#####"], J: ["..###", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "###..", "#..#.", "#...#"], L: ["#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"], N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", ".###."], P: ["####.", "#...#", "####.", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#..#.", ".##.#"], R: ["####.", "#...#", "####.", "#..#.", "#...#"],
  S: [".####", "#....", ".###.", "....#", "####."], T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", ".###."], V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"], X: ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", ".#.#.", "..#..", "..#..", "..#.."], Z: ["#####", "...#.", "..#..", ".#...", "#####"],
  "0": [".###.", "#..##", "#.#.#", "##..#", ".###."], "1": ["..#..", ".##..", "..#..", "..#..", "#####"],
  "2": [".###.", "#...#", "..##.", ".#...", "#####"], "3": ["####.", "....#", ".###.", "....#", "####."],
  "4": ["...#.", "..##.", ".#.#.", "#####", "...#."], "5": ["#####", "#....", "####.", "....#", "####."],
  "6": [".###.", "#....", "####.", "#...#", ".###."], "7": ["#####", "....#", "...#.", "..#..", "..#.."],
  "8": [".###.", "#...#", ".###.", "#...#", ".###."], "9": [".###.", "#...#", ".####", "....#", ".###."],
  " ": [".....", ".....", ".....", ".....", "....."]
};

function asciiChars(text) {
  return cleanText(text, MAX_ASCII).toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

function asciiText(text) {
  const chars = asciiChars(text);
  if (!chars) return "";
  const blocks = [];
  for (let i = 0; i < chars.length; i += 6) {
    const chunk = [...chars.slice(i, i + 6)];
    const rows = [];
    for (let r = 0; r < 5; r++)
      rows.push(chunk.map(ch => GLYPHS[ch][r].replace(/#/g, "█").replace(/\./g, " ")).join(" ").trimEnd());
    blocks.push(rows.join("\n"));
  }
  return blocks.join("\n\n");
}

function dhakaParts(date = new Date()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23", weekday: "long"
  }).formatToParts(date)) parts[p.type] = p.value;
  return {
    year: +parts.year, month: +parts.month, day: +parts.day,
    hour: +parts.hour % 24, minute: +parts.minute, second: +parts.second,
    weekday: parts.weekday
  };
}

function renderClock(ctx, w, h, label, style) {
  const t = dhakaParts();
  const cx = w / 2, cy = h * 0.42, r = Math.min(w, h) * 0.31;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff"; ctx.fill();
  ctx.lineWidth = 14; ctx.strokeStyle = style.accent; ctx.stroke();
  ctx.fillStyle = "#17233f"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `44px ${FONT.bold}`;
  ctx.fillText("12", cx, cy - r + 52); ctx.fillText("6", cx, cy + r - 52);
  ctx.fillText("3", cx + r - 44, cy); ctx.fillText("9", cx - r + 44, cy);
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2, big = i % 5 === 0;
    ctx.strokeStyle = "#17233f"; ctx.lineWidth = big ? 6 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(a) * (r - (big ? 30 : 18)), cy - Math.cos(a) * (r - (big ? 30 : 18)));
    ctx.lineTo(cx + Math.sin(a) * (r - 8), cy - Math.cos(a) * (r - 8));
    ctx.stroke();
  }
  const hand = (frac, len, width, color) => {
    const a = frac * Math.PI * 2;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.sin(a) * len, cy - Math.cos(a) * len); ctx.stroke();
  };
  hand(((t.hour % 12) + t.minute / 60) / 12, r * 0.52, 16, "#17233f");
  hand((t.minute + t.second / 60) / 60, r * 0.78, 10, "#17233f");
  hand(t.second / 60, r * 0.86, 4, "#e63946");
  ctx.beginPath(); ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.fillStyle = "#e63946"; ctx.fill();
  const pad = n => String(n).padStart(2, "0");
  ctx.fillStyle = style.fg;
  ctx.font = `72px ${FONT.bold}`;
  ctx.fillText(`${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}`, cx, h * 0.82);
  ctx.fillStyle = style.accent;
  const clockLabel = label || `${t.weekday} · Asia/Dhaka`;
  fitFont(ctx, clockLabel, w - 80, 36, FONT.semi);
  ctx.fillText(clockLabel, cx, h * 0.9);
  ctx.restore();
}

function renderCalendar(ctx, w, h, label, style) {
  const t = dhakaParts();
  const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", month: "long" }).format(new Date());
  const firstDay = new Date(Date.UTC(t.year, t.month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(t.year, t.month, 0)).getUTCDate();
  ctx.save();
  ctx.fillStyle = style.accent; ctx.fillRect(0, 0, w, 150);
  ctx.fillStyle = "#ffffff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `64px ${FONT.bold}`;
  ctx.fillText(`${monthName} ${t.year}`, w / 2, 76);
  const gridX = 70, gridY = 210, cellW = (w - 140) / 7, cellH = 92;
  ctx.font = `34px ${FONT.bold}`; ctx.fillStyle = style.accent;
  ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].forEach((d, i) =>
    ctx.fillText(d, gridX + cellW * (i + 0.5), gridY));
  ctx.font = `40px ${FONT.semi}`;
  for (let d = 1; d <= days; d++) {
    const idx = firstDay + d - 1;
    const x = gridX + cellW * ((idx % 7) + 0.5);
    const y = gridY + 74 + Math.floor(idx / 7) * cellH;
    if (d === t.day) {
      ctx.beginPath(); ctx.arc(x, y, 40, 0, Math.PI * 2);
      ctx.fillStyle = style.accent; ctx.fill();
      ctx.fillStyle = "#ffffff";
    } else ctx.fillStyle = style.fg;
    ctx.fillText(String(d), x, y);
  }
  ctx.fillStyle = style.fg;
  const calLabel = label || `${t.weekday} ${t.day}/${t.month}/${t.year} · Asia/Dhaka`;
  fitFont(ctx, calLabel, w - 80, 38, FONT.semi);
  ctx.fillText(calLabel, w / 2, h - 56);
  ctx.restore();
}

function render(name, text) {
  const style = registry[name];
  if (!style) throw new Error(`Unknown image command: ${name}`);
  const C = loadCanvas();
  const w = style.w || 1000, h = style.h || 630;
  const canvas = C.createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const label = cleanText(text);
  const main = style.upper ? (label || style.title || name).toUpperCase() : (label || style.title || name);
  const rand = rng(name);

  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, style.bg[0]); bg.addColorStop(1, style.bg[1]);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  pattern(ctx, style.pattern, w, h, style.accent, rand);

  if (style.clock) { renderClock(ctx, w, h, label, style); return canvas.toBuffer("image/png"); }
  if (style.calendar) { renderCalendar(ctx, w, h, label, style); return canvas.toBuffer("image/png"); }

  if (style.ascii) {
    const chars = [...(asciiChars(label) || "ZK")];
    const cell = Math.min(34, Math.floor((w - 100) / (chars.length * 6 - 1)), Math.floor((h - 160) / 5));
    const totalW = (chars.length * 6 - 1) * cell;
    const x0 = (w - totalW) / 2, y0 = (h - 5 * cell) / 2;
    ctx.fillStyle = style.fg;
    ctx.shadowColor = style.accent; ctx.shadowBlur = 14;
    chars.forEach((ch, i) => GLYPHS[ch].forEach((row, r) => [...row].forEach((px, c) => {
      if (px === "#") ctx.fillRect(x0 + (i * 6 + c) * cell + 1, y0 + r * cell + 1, cell - 2, cell - 2);
    })));
    return canvas.toBuffer("image/png");
  }

  if (style.polaroid) {
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.3)"; ctx.shadowBlur = 26;
    ctx.fillStyle = "#ffffff"; ctx.fillRect(46, 36, w - 92, h - 72);
    ctx.restore();
    scene(ctx, 86, 76, w - 172, h - 330);
    drawMainText(ctx, label || "Polaroid", { x: 90, y: h - 235, w: w - 180, h: 160 },
      { ...style, font: "italic", maxSize: 58 });
    return canvas.toBuffer("image/png");
  }

  if (style.meme) {
    scene(ctx, 0, 0, w, h);
    const words = main.split(" ");
    const half = Math.ceil(words.length / 2);
    const top = words.slice(0, half).join(" ");
    const bottom = words.slice(half).join(" ");
    drawMainText(ctx, top, { x: 50, y: 24, w: w - 100, h: bottom ? 190 : h - 48 },
      { ...style, maxSize: 76 });
    if (bottom)
      drawMainText(ctx, bottom, { x: 50, y: h - 214, w: w - 100, h: 190 }, { ...style, maxSize: 76 });
    return canvas.toBuffer("image/png");
  }

  // Decorations behind the text.
  if (style.tombstone) {
    ctx.fillStyle = "#4a4f5c";
    roundRect(ctx, w * 0.18, h * 0.14, w * 0.64, h * 0.72, 190); ctx.fill();
    ctx.strokeStyle = style.accent; ctx.lineWidth = 5; ctx.stroke();
    ctx.fillStyle = "#333842"; ctx.fillRect(w * 0.1, h * 0.84, w * 0.8, 26);
  }
  if (style.frame) {
    ctx.strokeStyle = style.accent; ctx.lineWidth = 6;
    ctx.strokeRect(34, 34, w - 68, h - 68);
    ctx.lineWidth = 2; ctx.strokeRect(52, 52, w - 104, h - 104);
  }
  if (style.balloons) {
    for (const [bx, by, color] of [[110, 130, "#ef476f"], [w - 110, 120, "#118ab2"], [w - 180, 210, "#ffd166"]]) {
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.ellipse(bx, by, 56, 70, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(bx, by + 70);
      ctx.quadraticCurveTo(bx - 24, by + 140, bx + 8, by + 210); ctx.stroke();
    }
  }
  // Below the text, clear of the LOVE title.
  if (name === "lovecard") heart(ctx, w / 2, h - 72, 46, "rgba(255,255,255,0.9)");

  // Title.
  let textBox = { x: 90, y: 150, w: w - 180, h: h - 250 };
  // Keep long text on the tombstone / clear of the seal.
  if (style.tombstone) textBox = { x: w * 0.22, y: 240, w: w * 0.56, h: h - 420 };
  if (style.seal) textBox = { x: 90, y: 150, w: w - 180, h: h - 350 };
  if (style.title && !style.avatar && !style.silhouette && !style.idcard) {
    ctx.save();
    ctx.fillStyle = style.accent;
    ctx.font = `${style.title.length > 10 ? 54 : 64}px ${FONT.bold}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(style.title.toUpperCase(), w / 2, style.tombstone ? 190 : 96);
    ctx.restore();
  }
  if (style.quote) {
    ctx.save();
    ctx.fillStyle = style.accent; ctx.globalAlpha = 0.5;
    ctx.font = `220px ${FONT.bold}`; ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillText("“", 44, 8);
    ctx.restore();
  }
  if (style.avatar) {
    drawAvatar(ctx, w / 2, 196, 96, main, style);
    textBox = { x: 90, y: 320, w: w - 180, h: style.barsStat ? 170 : h - 400 };
  }
  if (style.logo) {
    ctx.save();
    ctx.beginPath(); ctx.arc(w / 2, 180, 92, 0, Math.PI * 2);
    ctx.lineWidth = 8; ctx.strokeStyle = style.accent;
    ctx.shadowColor = style.accent; ctx.shadowBlur = 24; ctx.stroke();
    ctx.fillStyle = style.fg; ctx.font = `72px ${FONT.bold}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(initials(main), w / 2, 184);
    ctx.restore();
    textBox = { x: 90, y: 310, w: w - 180, h: h - 390 };
  }
  if (style.silhouette) {
    ctx.save();
    ctx.fillStyle = style.accent;
    ctx.font = `92px ${FONT.bold}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("WANTED", w / 2, 130);
    ctx.fillStyle = "#5a4322";
    ctx.beginPath(); ctx.arc(w / 2, 330, 92, 0, Math.PI * 2); ctx.fill(); // head
    ctx.beginPath(); ctx.ellipse(w / 2, 540, 150, 105, 0, Math.PI, 0); ctx.fill(); // shoulders
    ctx.restore();
    textBox = { x: 90, y: 590, w: w - 180, h: 300 };
  }
  if (style.idcard) {
    ctx.save();
    ctx.fillStyle = style.accent; ctx.fillRect(0, 0, w, 110);
    ctx.fillStyle = "#ffffff"; ctx.font = `52px ${FONT.bold}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("ID CARD", w / 2, 56);
    roundRect(ctx, 80, 170, 230, 290, 18);
    ctx.fillStyle = "#dbeafe"; ctx.fill();
    ctx.strokeStyle = style.accent; ctx.lineWidth = 4; ctx.stroke();
    drawAvatar(ctx, 195, 300, 78, main, style);
    ctx.strokeStyle = "rgba(18,48,94,0.35)"; ctx.lineWidth = 6; ctx.lineCap = "round";
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(370, 420 + i * 44); ctx.lineTo(370 + 430 - i * 70, 420 + i * 44); ctx.stroke();
    }
    ctx.restore();
    textBox = { x: 350, y: 160, w: w - 430, h: 230 };
  }

  drawMainText(ctx, main, textBox, style);

  // Decorations over / under the text.
  if (style.barsStat) {
    ctx.save();
    [0.85, 0.62, 0.74].forEach((frac, i) => {
      const y = 520 + i * 40;
      roundRect(ctx, 220, y, w - 440, 18, 9);
      ctx.fillStyle = "rgba(255,255,255,0.25)"; ctx.fill();
      roundRect(ctx, 220, y, (w - 440) * frac, 18, 9);
      ctx.fillStyle = style.accent; ctx.fill();
    });
    ctx.restore();
  }
  if (style.seal) {
    ctx.save();
    ctx.beginPath(); ctx.arc(w - 150, h - 130, 62, 0, Math.PI * 2);
    ctx.fillStyle = "#c99600"; ctx.fill();
    ctx.beginPath(); ctx.arc(w - 150, h - 130, 46, 0, Math.PI * 2);
    ctx.strokeStyle = "#fff3b0"; ctx.lineWidth = 4; ctx.stroke();
    // v3.4.2: no watermark/branding text on generated
    // cards (user order) — seal stays a plain gold seal.
    ctx.strokeStyle = "rgba(74,52,16,0.5)"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(120, h - 110); ctx.lineTo(430, h - 110); ctx.stroke();
    ctx.restore();
  }
  if (style.bars) {
    ctx.save();
    for (let x = 70; x < w; x += 92) {
      const g = ctx.createLinearGradient(x, 0, x + 30, 0);
      g.addColorStop(0, "#565d68"); g.addColorStop(0.5, "#c7cedb"); g.addColorStop(1, "#454b55");
      ctx.fillStyle = g; ctx.fillRect(x, 0, 30, h);
    }
    ctx.fillStyle = "#2c3038"; ctx.fillRect(0, 60, w, 34); ctx.fillRect(0, h - 94, w, 34);
    ctx.restore();
    // The top rail covers the title: redraw it on a plate.
    ctx.save();
    ctx.fillStyle = "rgba(34,38,45,0.92)";
    roundRect(ctx, w / 2 - 150, 58, 300, 76, 14); ctx.fill();
    ctx.fillStyle = style.accent;
    ctx.font = `64px ${FONT.bold}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(style.title.toUpperCase(), w / 2, 98);
    ctx.restore();
  }
  if (name === "firetext") {
    ctx.save();
    for (let x = 0; x < w; x += 64) {
      const fh = 70 + rand() * 110;
      ctx.fillStyle = x % 128 ? "rgba(255,107,0,0.75)" : "rgba(255,183,3,0.8)";
      ctx.beginPath();
      ctx.moveTo(x, h); ctx.quadraticCurveTo(x + 32, h - fh, x + 64, h);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
  return canvas.toBuffer("image/png");
}

async function run(name, ctx) {
  const style = registry[name];
  if (!style) throw new Error(`Unknown image command: ${name}`);
  const text = cleanText((ctx.args || []).join(" "));
  if (!text && !style.optional) return ctx.message.reply(usage(name));

  if (style.ascii) {
    const art = asciiText(text);
    if (!art) return ctx.message.reply(usage(name));
    return ctx.message.reply(art);
  }

  const buffer = render(name, text);
  const tmpPath = path.join(
    os.tmpdir(),
    `zkpack_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`
  );
  await fs.promises.writeFile(tmpPath, buffer);
  const stream = fs.createReadStream(tmpPath);
  stream.on("error", () => {}); // a failed send must not crash on cleanup
  // Delete the temp file only once the stream is done:
  // a sender may read the attachment after reply()
  // resolves, and unlinking first breaks that read
  // (ENOENT). A stream nobody reads is cleaned up by
  // the timer instead of leaking.
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return Promise.resolve();
    cleaned = true;
    return fs.promises.unlink(tmpPath).catch(() => {});
  };
  stream.once("close", cleanup);
  const timer = setTimeout(() => { stream.destroy(); cleanup(); }, 60000);
  if (timer.unref) timer.unref();
  try {
    await ctx.message.reply({ attachment: stream });
  } catch (err) {
    stream.destroy();
    await cleanup();
    throw err;
  }
  if (stream.readableEnded || stream.destroyed) await cleanup();
}

function command(name) {
  const style = registry[name];
  if (!style) throw new Error(`Unknown image command: ${name}`);
  const arg = style.optional ? "[label]" : "<text>";
  const onStart = ctx => run(name, ctx);
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 5,
      role: 0,
      description: { en: style.desc },
      shortDescription: style.desc,
      category: "image",
      guide: { en: `{pn} ${arg} — ${style.desc}` }
    },
    onStart,
    _test: { run: onStart }
  };
}

module.exports = {
  command,
  _test: { registry, names, render, run, asciiText, dhakaParts, usage }
};
