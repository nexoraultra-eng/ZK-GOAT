"use strict";

/**
 * STORE — ZK Bot (by ZK Zihad)
 * Raw-link store: lists every stored raw link
 * (name → link), makes one on demand, and lets an
 * admin delete a stored entry.
 *
 * Usage: _store                 list stored raw links
 *        _store <command>       raw link (same as _raw)
 *        _store del <command>   delete entry (admin)
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const rawStore = require("./assets/zkRawStore.js");

// Same simple three-line box the raw command uses.
function formatRawBox(result) {
  return [
    "╭─「 Raw 」",
    `│ 📄 File: ${result.name}`,
    `╰─ ${result.url}`
  ].join("\n");
}

function formatListBox(entries) {
  if (!entries.length) {
    return simpleBox("Raw Store", [
      "No raw links stored yet.",
      "Use _raw <command> to make one."
    ]);
  }
  const lines = [];
  entries.forEach((entry, i) => {
    lines.push(`${i + 1}. ${entry.name}`);
    lines.push(`• ${entry.url}`);
  });
  return zkBox({
    title: "Raw Store",
    sections: [{ lines }]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message, role } = ctx;
  // The whole raw store is bot admin only (role 2) — listing,
  // creating and deleting raw links all expose bot source code.
  if (!(Number(role) >= 2)) {
    return message.reply(errorBox("Raw Store", "Bot admin only."));
  }
  const first = String(args[0] || "").toLowerCase();

  if (!args.length) {
    return message.reply(formatListBox(rawStore.listEntries(deps)));
  }

  if (first === "del" || first === "delete" || first === "remove") {
    const name = args.slice(1).join(" ").trim();
    if (!name) {
      return message.reply(simpleBox("Raw Store", ["Usage:", "_store del <command>"]));
    }
    const result = rawStore.deleteEntry(name, deps);
    return message.reply(result.deleted
      ? simpleBox("Raw Store", [`Deleted: ${result.name}`], "✅")
      : errorBox("Raw Store", `No stored link for: ${name}`));
  }

  try {
    const result = await rawStore.getRawLink(args.join(" ").trim(), deps);
    return message.reply(formatRawBox(result));
  } catch (err) {
    const text = err && err.code === "ZK_RAW_NOT_FOUND"
      ? `File not found: ${args.join(" ").trim()}. Use a command name like: _store music`
      : err && err.code === "ZK_RAW_BLOCKED"
        ? "That file cannot be shared."
        : err && err.code === "ZK_RAW_TOO_LARGE"
          ? "That file is too large to share."
          : "Could not upload the file. Try again in a bit.";
    return message.reply(errorBox("Raw Store", text));
  }
}

module.exports = {
  config: {
    name: "store",
    aliases: ["rawstore"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "List stored raw links for bot files (bot admin only)"
    },
    shortDescription: "Raw link store (admin)",
    longDescription:
      "Lists stored raw links (name and link), creates one for a command file, and deletes stored entries. Bot admin only.",
    category: "utility",
    guide: {
      en: "{pn} — list stored raw links\n{pn} <command> — raw link for a file\n{pn} del <command> — delete entry (admin)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { run, formatListBox, formatRawBox }
};
