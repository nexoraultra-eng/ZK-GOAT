"use strict";

/**
 * zkBox.js — ZK Bot simple reply formatter
 * Author : ZK Zihad
 *
 * One clean tree-box style for every ZK Bot custom command,
 * matching the design of scripts/cmds/help.js:
 *
 *   ┌───── ZK Bot Uptime ⬤
 *   │ Running for: 0d 0h 10m
 *   ├───── SYSTEM ⬡
 *   │ Node: v20.20.2
 *   ├─────────⬡
 *   │ » ZK Bot • by ZK Zihad
 *   └──────────⬤
 *
 * The first section opens with ┌───── TITLE ⬤, later sections
 * use ├───── SECTION ⬡, every content line starts with "│ ",
 * and the box closes with └──────────⬤. No padding or width
 * tricks — long lines stay whole and Messenger wraps them.
 */

const DEFAULT_FOOTER = null; // no footer line by default (ZK Zihad's preference)

// Icons that carry status meaning; they prefix the first
// content line instead of decorating the header.
const STATUS_ICONS = new Set(["❌", "✅", "⚠️", "🚫", "⏳", "⭕"]);

// Visual width helper kept for compatibility (emoji count as
// 2 cells, combining marks as 0). The tree-box design does
// not pad, so the builder itself does not need it.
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

// Word-wrap helper kept for compatibility; the tree-box
// builder keeps lines whole instead of wrapping.
function wrapLine(text, width = 34) {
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

function headerLine(text, first) {
  return first ? `┌───── ${text} ⬤` : `├───── ${text} ⬡`;
}

function contentLines(entry) {
  // { text, raw: true } keeps a line exactly as written
  // (phrases users/tests read verbatim).
  const text =
    entry && typeof entry === "object" && "label" in entry
      ? `${entry.label}: ${entry.value}`
      : String(entry?.text ?? entry ?? "");
  return text.split("\n").map((line) => (line ? `│ ${line}` : "│"));
}

function headingText(heading) {
  const text = String(heading).trim();
  // Short label headings read like help.js (NAME / INFO /
  // USAGE); quoted or long headings keep their own case.
  if (text.length <= 30 && !text.startsWith('"')) return text.toUpperCase();
  return text;
}

// Build one tree box.
//   zkBox({ title, icon, sections, footer })
// sections: [{ heading, lines }] — heading optional; lines are
// strings (already formatted) or { label, value } pairs.
function zkBox({ title = "", icon = "", sections = [], footer = DEFAULT_FOOTER } = {}) {
  const out = [];
  const statusIcon = STATUS_ICONS.has(icon) ? icon : "";
  let headerWritten = false;
  let firstContentLine = true;

  const writeHeader = (text) => {
    out.push(headerLine(text, !headerWritten));
    headerWritten = true;
  };
  const writeLines = (lines) => {
    for (const entry of lines) {
      for (const line of contentLines(entry)) {
        if (firstContentLine && statusIcon && line !== "│") {
          out.push(`│ ${statusIcon} ${line.slice(2)}`);
        } else {
          out.push(line);
        }
        firstContentLine = false;
      }
    }
  };

  const titleText = String(title || "").trim();
  if (titleText) writeHeader(titleText);

  for (const section of sections) {
    if (!section) continue;
    const lines = Array.isArray(section.lines) ? section.lines : [];
    if (!section.heading && !lines.length) continue;
    if (section.heading) writeHeader(headingText(section.heading));
    else if (!headerWritten) writeHeader("ZK Bot");
    writeLines(lines);
  }

  if (!headerWritten) writeHeader("ZK Bot");

  if (footer) {
    out.push("├─────────⬡");
    for (const line of String(footer).split("\n")) {
      out.push(line ? `│ » ${line}` : "│");
    }
  }
  out.push("└──────────⬤");
  return out.join("\n");
}

// Convenience: one title + flat lines.
function simpleBox(title, lines, icon = "") {
  return zkBox({ title, icon, sections: [{ lines }] });
}

// Convenience: an error box (keeps the ❌ visible inside the
// box for users scanning quickly).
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
  WIDTH: 34,
  DEFAULT_FOOTER
};
