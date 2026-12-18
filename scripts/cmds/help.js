// ============================================
//  HELP.JS — ZK Bot command list (simple)
//  Author : ZK Zihad
//  Place  : scripts/cmds/help.js
//
//  Usage:
//    {p}help                 → ALL commands in one simple list
//    {p}help <command>       → details of a command
//    {p}help search <word>   → filtered list
// ============================================

const { zkBox, simpleBox } = require("./assets/zkBox.js");

const CATEGORY_EMOJI = {
  system: "⚙️",
  info: "ℹ️",
  media: "🎬",
  music: "🎵",
  download: "⬇️",
  downloader: "⬇️",
  fun: "🎮",
  game: "🎮",
  games: "🎮",
  economy: "💰",
  money: "💰",
  admin: "🛡️",
  group: "👥",
  ai: "🤖",
  image: "🖼️",
  canvas: "🎨",
  utility: "🧰",
  tools: "🧰",
  anime: "🌸",
  owner: "👑",
  no_prefix: "✨",
  noprefix: "✨",
  rank: "🏆",
  boxchat: "💬",
  chat: "💬",
  religion: "🕌",
  islamic: "🕌",
  other: "📦",
  others: "📦",
  uncategorized: "📦"
};

const ROLE_NAME = {
  0: "Everyone",
  1: "Group Admin",
  2: "Bot Admin",
  3: "Premium",
  4: "Developer"
};

// Messenger gets unhappy with very long single messages; the
// full list splits into a second plain message only past this.
const MAX_MESSAGE_CHARS = 6000;

// ---------- helpers ----------

function pickLang(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    return value.en || value.bn || value.vi || Object.values(value)[0] || "";
  }
  return String(value);
}

function getGuide(config, prefix, commandName) {
  let guide = config.guide;
  if (!guide) return `${prefix}${commandName}`;
  if (typeof guide === "object") {
    guide = guide.en || guide.bn || guide.vi || Object.values(guide)[0] || "";
    if (guide && typeof guide === "object") guide = guide.body || "";
  }
  return String(guide)
    .replaceAll("{pn}", `${prefix}${commandName}`)
    .replaceAll("{p}", prefix)
    .replaceAll("{n}", commandName)
    .trim();
}

function getDescription(config) {
  return (
    pickLang(config.longDescription) ||
    pickLang(config.shortDescription) ||
    pickLang(config.description) ||
    "No description available."
  );
}

function getShortDescription(config) {
  const text =
    pickLang(config.shortDescription) ||
    pickLang(config.description) ||
    pickLang(config.longDescription) ||
    "";
  return text.split("\n")[0].trim();
}

function getAllCommands() {
  const commandsMap = global.GoatBot?.commands;
  if (!commandsMap) return [];

  const list = commandsMap instanceof Map
    ? [...commandsMap.values()]
    : Object.values(commandsMap);

  const seen = new Set();
  const result = [];

  for (const cmd of list) {
    const config = cmd?.config;
    if (!config?.name) continue;
    const name = String(config.name).toLowerCase();
    if (seen.has(name)) continue;
    seen.add(name);

    const category = String(config.category || "uncategorized").toLowerCase().trim();
    if (config.hideFromHelp === true || category === "hidden") continue;

    result.push({ cmd, config, name, category });
  }

  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function groupByCategory(commands) {
  const groups = new Map();
  for (const item of commands) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  return new Map([...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

function findCommand(commands, query) {
  const q = query.toLowerCase();
  return (
    commands.find((c) => c.name === q) ||
    commands.find((c) =>
      (c.config.aliases || []).some((a) => String(a).toLowerCase() === q)
    ) ||
    null
  );
}

function lockMark(config, userRole) {
  const need = Number(config.role ?? config.permission ?? 0);
  return need > userRole ? " 🔒" : "";
}

function commandLine(item, prefix, userRole) {
  const short = getShortDescription(item.config);
  return `${prefix}${item.name}${lockMark(item.config, userRole)}${short ? ` — ${short}` : ""}`;
}

// The whole menu: one simple box, every command grouped by
// category. Returns an array of message strings (usually 1;
// splits plainly into 2 only when the text is very long).
function formatFullList(commands, prefix, userRole) {
  const groups = groupByCategory(commands);
  const sections = [
    {
      lines: [
        { label: "Prefix", value: prefix === "" ? "(no prefix)" : prefix },
        { label: "Total commands", value: String(commands.length) }
      ]
    }
  ];

  for (const [category, cmds] of groups) {
    const emoji = CATEGORY_EMOJI[category] || "📁";
    sections.push({
      heading: `${emoji} ${category.toUpperCase()} (${cmds.length})`,
      lines: cmds.map((item) => commandLine(item, prefix, userRole))
    });
  }

  sections.push({
    lines: [
      `Details: ${prefix}help <command name>`,
      `Search: ${prefix}help search <word>`,
      "🔒 = permission nai oi command e"
    ]
  });

  const full = zkBox({ title: "ZK Bot Commands", icon: "📋", sections });
  if (full.length <= MAX_MESSAGE_CHARS) return [full];

  // Plain split: first box keeps as many whole categories as
  // fit, the rest go into a second box. No pages, no numbers.
  const messages = [];
  let chunk = [sections[0]];
  let chunkText = zkBox({ title: "ZK Bot Commands", icon: "📋", sections: chunk });
  for (const section of sections.slice(1)) {
    const trial = zkBox({ title: "ZK Bot Commands", icon: "📋", sections: [...chunk, section] });
    if (trial.length > MAX_MESSAGE_CHARS && chunk.length > 1) {
      messages.push(chunkText);
      chunk = [section];
      chunkText = zkBox({ title: "ZK Bot Commands (baki)", icon: "📋", sections: chunk });
    } else {
      chunk.push(section);
      chunkText = trial;
    }
  }
  messages.push(chunkText);
  return messages;
}

function formatCommandDetails(item, prefix, userRole) {
  const { config, name, category } = item;
  const aliases = (config.aliases || []).filter(Boolean);
  const need = Number(config.role ?? config.permission ?? 0);
  const cooldown = config.countDown ?? config.cooldowns ?? config.cooldown ?? 0;

  const lines = [
    { label: "Description", value: getDescription(config) },
    { label: "Category", value: category },
    {
      label: "Permission",
      value: `${ROLE_NAME[need] || `Role ${need}`}${need > userRole ? " 🔒 (tomar permission nai)" : ""}`
    },
    { label: "Cooldown", value: `${cooldown}s` }
  ];
  if (aliases.length) lines.push({ label: "Aliases", value: aliases.join(", ") });
  if (config.author) lines.push({ label: "Author", value: String(config.author) });
  if (config.version) lines.push({ label: "Version", value: String(config.version) });

  return zkBox({
    title: `Command: ${prefix}${name}`,
    icon: "📌",
    sections: [
      { lines },
      { heading: "Usage", lines: getGuide(config, prefix, name).split("\n") }
    ]
  });
}

function formatSearchResults(results, prefix, userRole, keyword) {
  if (!results.length) {
    return simpleBox("Search", [
      `"${keyword}" diye kono command pawa gelo na.`,
      `Full list: ${prefix}help`
    ], "🔍");
  }

  return zkBox({
    title: `Search: "${keyword}" (${results.length})`,
    icon: "🔍",
    sections: [
      {
        lines: results
          .slice(0, 30)
          .map((item) => `${commandLine(item, prefix, userRole)} [${item.category}]`)
      },
      { lines: [`Details: ${prefix}help <command name>`] }
    ]
  });
}

async function getPrefix(event, threadsData) {
  try {
    if (typeof global.utils?.getPrefix === "function") {
      const prefix = global.utils.getPrefix(event.threadID);
      if (typeof prefix === "string") return prefix;
    }
  } catch (_) {}
  try {
    const noPrefix = await threadsData.get(event.threadID, "data.noPrefix");
    if (noPrefix === true) return "";
    const prefix = await threadsData.get(event.threadID, "data.prefix");
    if (typeof prefix === "string") return prefix;
  } catch (_) {}
  return global.GoatBot?.config?.prefix || global.config?.prefix || "/";
}

// ---------- command ----------

module.exports = {
  config: {
    name: "help",
    aliases: ["menu", "commands", "cmds"],
    version: "3.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show all bot commands in one simple list"
    },
    shortDescription: "Show all bot commands",
    longDescription:
      "Show every command in one simple list grouped by category, view details of any command, or search commands.",
    category: "info",
    guide: {
      en:
        "{pn} — all commands (one list)\n" +
        "{pn} <command> — details of a command\n" +
        "{pn} search <word> — search commands"
    }
  },

  onStart: async function ({ event, args, message, threadsData, role }) {
    const prefix = await getPrefix(event, threadsData);
    const userRole = Number(role ?? 0);
    const commands = getAllCommands();

    if (!commands.length) {
      return message.reply(simpleBox("Help", ["Kono command load hoy nai. Bot restart kore abar try koro."], "❌"));
    }

    const input = args.join(" ").trim().toLowerCase();

    // {p}help search <word>
    if (input.startsWith("search ")) {
      const keyword = input.slice(7).trim();
      if (!keyword) return message.reply(simpleBox("Search", [`Usage: ${prefix}help search <word>`], "🔍"));
      const results = commands.filter(
        (c) =>
          c.name.includes(keyword) ||
          c.category.includes(keyword) ||
          getDescription(c.config).toLowerCase().includes(keyword) ||
          (c.config.aliases || []).some((a) => String(a).toLowerCase().includes(keyword))
      );
      return message.reply(formatSearchResults(results, prefix, userRole, keyword));
    }

    // {p}help <command>
    if (input) {
      const found = findCommand(commands, input);
      if (found) {
        return message.reply(formatCommandDetails(found, prefix, userRole));
      }

      const suggestions = commands
        .filter((c) => c.name.includes(input))
        .slice(0, 5)
        .map((c) => `${prefix}${c.name}`);

      return message.reply(simpleBox("Help", [
        `"${input}" naam e kono command nai.`,
        ...(suggestions.length ? ["Tumi ki egulo khujcho?", ...suggestions] : []),
        `Full list: ${prefix}help`
      ], "❌"));
    }

    // {p}help — everything in one simple list
    const messages = formatFullList(commands, prefix, userRole);
    for (const text of messages) {
      await message.reply(text);
    }
  },

  // Exported for tests
  _test: { formatFullList, formatCommandDetails, formatSearchResults, getAllCommands, MAX_MESSAGE_CHARS }
};
