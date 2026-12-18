"use strict";

/**
 * zkBox.js — ZK Bot simple reply formatter
 * Author : ZK Zihad
 *
 * One clean framed-box style for every ZK Bot custom command,
 * so all replies look consistent and easy to read:
 *
 *   ╔═ ZK BOT ══════════════════╗
 *   ║  ⏱️ UPTIME                 ║
 *   ╠════════════════════════════╣
 *   ║  Running for: 0d 0h 10m    ║
 *   ║  ── System ──              ║
 *   ║  Node: v20.20.2            ║
 *   ╠════════════════════════════╣
 *   ║  ZK Bot • by ZK Zihad      ║
 *   ╚════════════════════════════╝
 *
 * Long lines are word-wrapped to the box width; very long
 * single tokens (URLs, Arabic text) are kept intact on their
 * own line instead of being cut in the middle.
 */

const WIDTH = 34; // inner width (between the two border bars)
const DEFAULT_FOOTER = "ZK Bot • by ZK Zihad";

// Visual width that copes with the emoji/symbols we use.
// Emoji count as 2 cells, combining marks as 0.
function displayWidth(str) {
  let width = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    if (code === 0xfe0f || code === 0x200d) continue; // variation selector / ZWJ
    if (code >= 0x0300 && code <= 0x036f) continue; // combining marks
    if (
      code >= 0x1100 &&
      (code <= 0x115f || // Hangul Jamo
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf) || // CJK
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0x1f300 && code <= 0x1f9ff) || // emoji blocks
        (code >= 0x1f000 && code <= 0x1f2ff) ||
        (code >= 0x2600 && code <= 0x27bf)) // misc symbols / dingbats
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

// Word-wrap one logical line to `width` display cells.
// A single token longer than the width stays whole (URLs,
// Arabic words) — it simply makes that row wider.
function wrapLine(text, width = WIDTH) {
  const raw = String(text ?? "");
  if (!raw) return [""];
  const words = raw.split(/\s+/).filter(Boolean);
  if (!words.length) return [""];

  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
      continue;
    }
    if (displayWidth(current) + 1 + displayWidth(word) <= width) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function padRow(text, width = WIDTH) {
  const w = displayWidth(text);
  const pad = w < width ? " ".repeat(width - w) : "";
  return `║  ${text}${pad}║`;
}

function borderRow(left, fill, right, width = WIDTH) {
  return left + fill.repeat(width + 2) + right;
}

// Build one framed box.
//   zkBox({ title, icon, sections, footer })
// sections: [{ heading, lines }] — heading optional; lines are
// strings (already formatted) or { label, value } pairs.
function zkBox({ title = "", icon = "", sections = [], footer = DEFAULT_FOOTER } = {}) {
  const out = [];
  out.push(borderRow("╔", "═", "╗"));

  const titleText = `${icon ? icon + " " : ""}${title}`.trim();
  if (titleText) {
    for (const line of wrapLine(titleText)) out.push(padRow(line));
    out.push(borderRow("╠", "═", "╣"));
  }

  let firstSection = true;
  for (const section of sections) {
    if (!section) continue;
    const lines = Array.isArray(section.lines) ? section.lines : [];
    if (!section.heading && !lines.length) continue;
    if (!firstSection) out.push(padRow(""));
    firstSection = false;

    if (section.heading) {
      out.push(padRow(`── ${section.heading} ──`));
    }
    for (const entry of lines) {
      // { text, raw: true } keeps a line unwrapped (exact
      // instruction phrases users/tests read verbatim).
      if (entry && typeof entry === "object" && entry.raw) {
        out.push(padRow(String(entry.text ?? "")));
        continue;
      }
      const text =
        entry && typeof entry === "object" && "label" in entry
          ? `${entry.label}: ${entry.value}`
          : String(entry ?? "");
      for (const line of wrapLine(text)) out.push(padRow(line));
    }
  }

  if (footer) {
    out.push(borderRow("╠", "═", "╣"));
    for (const line of wrapLine(footer)) out.push(padRow(line));
  }
  out.push(borderRow("╚", "═", "╝"));
  return out.join("\n");
}

// Convenience: one title + flat lines.
function simpleBox(title, lines, icon = "") {
  return zkBox({ title, icon, sections: [{ lines }] });
}

// Convenience: an error box (keeps the ❌ visible for users
// scanning quickly, still in the same frame).
function errorBox(title, message) {
  return zkBox({
    title,
    icon: "❌",
    sections: [{ lines: [message] }]
  });
}

module.exports = {
  zkBox,
  simpleBox,
  errorBox,
  wrapLine,
  displayWidth,
  WIDTH,
  DEFAULT_FOOTER
};
