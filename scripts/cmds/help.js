// ============================================
//  HELP.JS — GoatBot V2 Command Menu
//  Author : ZK Zihad
//  Place  : scripts/cmds/help.js
//
//  Usage:
//    {p}help                 → category list (reply with a number)
//    {p}help <category>      → commands of that category
//    {p}help <command>       → details of a command
//    {p}help search <word>   → search commands
//    {p}help all [page]      → all commands, page by page
// ============================================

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

const COMMANDS_PER_PAGE = 15;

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

function formatCategoryList(groups, prefix, total) {
  const lines = [
    "╔══════════════════════╗",
    "   📋  BOT COMMAND MENU",
    "╚══════════════════════╝",
    "",
    `🔹 Prefix: ${prefix}`,
    `🔹 Total commands: ${total}`,
    "",
    "📂 Categories (reply with a number):",
    ""
  ];

  let i = 1;
  for (const [category, cmds] of groups) {
    const emoji = CATEGORY_EMOJI[category] || "📁";
    lines.push(`${i}. ${emoji} ${category.toUpperCase()} — ${cmds.length} cmd`);
    i++;
  }

  lines.push(
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    `💡 ${prefix}help <command> — command details`,
    `💡 ${prefix}help search <word> — search`,
    `💡 ${prefix}help all — all commands`
  );

  return lines.join("\n");
}

function formatCategoryCommands(category, cmds, prefix, userRole) {
  const emoji = CATEGORY_EMOJI[category] || "📁";
  const lines = [
    `${emoji} ${category.toUpperCase()} (${cmds.length})`,
    "━━━━━━━━━━━━━━━━━━━━",
    ""
  ];

  cmds.forEach((item, index) => {
    const short = getShortDescription(item.config);
    lines.push(
      `${index + 1}. ${prefix}${item.name}${lockMark(item.config, userRole)}${short ? ` — ${short}` : ""}`
    );
  });

  lines.push(
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    `💡 Details: ${prefix}help <command name>`,
    "🔒 = you don't have permission for that command"
  );

  return lines.join("\n");
}

function formatCommandDetails(item, prefix, userRole) {
  const { config, name, category } = item;
  const aliases = (config.aliases || []).filter(Boolean);
  const need = Number(config.role ?? config.permission ?? 0);
  const cooldown = config.countDown ?? config.cooldowns ?? config.cooldown ?? 0;

  const lines = [
    `📌 Command: ${prefix}${name}`,
    "━━━━━━━━━━━━━━━━━━━━",
    `📝 Description: ${getDescription(config)}`,
    `📂 Category: ${category}`,
    `🔐 Permission: ${ROLE_NAME[need] || `Role ${need}`}${need > userRole ? " 🔒 (you can't use this)" : ""}`,
    `⏱️ Cooldown: ${cooldown}s`
  ];

  if (aliases.length) lines.push(`🔀 Aliases: ${aliases.join(", ")}`);
  if (config.author) lines.push(`👤 Author: ${config.author}`);
  if (config.version) lines.push(`🔖 Version: ${config.version}`);

  lines.push("", "📖 Usage:", getGuide(config, prefix, name));

  return lines.join("\n");
}

function formatAllCommands(commands, prefix, userRole, page) {
  const totalPages = Math.max(1, Math.ceil(commands.length / COMMANDS_PER_PAGE));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * COMMANDS_PER_PAGE;
  const slice = commands.slice(start, start + COMMANDS_PER_PAGE);

  const lines = [
    `📋 ALL COMMANDS — Page ${safePage}/${totalPages}`,
    "━━━━━━━━━━━━━━━━━━━━",
    ""
  ];

  slice.forEach((item, index) => {
    const short = getShortDescription(item.config);
    lines.push(
      `${start + index + 1}. ${prefix}${item.name}${lockMark(item.config, userRole)}${short ? ` — ${short}` : ""}`
    );
  });

  lines.push("", "━━━━━━━━━━━━━━━━━━━━");
  if (safePage < totalPages) lines.push(`➡️ Next page: ${prefix}help all ${safePage + 1}`);
  if (safePage > 1) lines.push(`⬅️ Previous page: ${prefix}help all ${safePage - 1}`);
  lines.push(`💡 Details: ${prefix}help <command name>`);

  return { text: lines.join("\n"), page: safePage, totalPages };
}

function formatSearchResults(results, prefix, userRole, keyword) {
  if (!results.length) {
    return `❌ "${keyword}" diye kono command pawa gelo na.\n\n💡 ${prefix}help likhe full menu dekho.`;
  }

  const lines = [
    `🔍 Search: "${keyword}" (${results.length} found)`,
    "━━━━━━━━━━━━━━━━━━━━",
    ""
  ];

  results.slice(0, 20).forEach((item, index) => {
    const short = getShortDescription(item.config);
    lines.push(
      `${index + 1}. ${prefix}${item.name}${lockMark(item.config, userRole)} [${item.category}]${short ? ` — ${short}` : ""}`
    );
  });

  lines.push("", `💡 Details: ${prefix}help <command name>`);
  return lines.join("\n");
}

async function getPrefix(event, threadsData) {
  try {
    if (typeof global.utils?.getPrefix === "function") {
      const prefix = global.utils.getPrefix(event.threadID);
      if (prefix) return prefix;
    }
  } catch (_) {}
  try {
    const prefix = await threadsData.get(event.threadID, "data.prefix");
    if (prefix) return prefix;
  } catch (_) {}
  return global.GoatBot?.config?.prefix || global.config?.prefix || "/";
}

// ---------- command ----------

module.exports = {
  config: {
    name: "help",
    aliases: ["menu", "commands", "cmds"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Show all bot commands by category, search commands and view command details"
    },
    shortDescription: "Show all bot commands",
    longDescription:
      "Show the full command menu by category, view details of any command, search commands, or browse all commands page by page.",
    category: "info",
    guide: {
      en:
        "{pn} — category menu (reply with a number)\n" +
        "{pn} <category> — commands of a category\n" +
        "{pn} <command> — details of a command\n" +
        "{pn} search <word> — search commands\n" +
        "{pn} all [page] — all commands"
    }
  },

  onStart: async function ({ event, args, message, threadsData, role }) {
    const prefix = await getPrefix(event, threadsData);
    const userRole = Number(role ?? 0);
    const commands = getAllCommands();
    const groups = groupByCategory(commands);

    if (!commands.length) {
      return message.reply("❌ Kono command load hoy nai. Bot restart kore abar try koro.");
    }

    const input = args.join(" ").trim().toLowerCase();

    // {p}help all [page]
    if (input === "all" || input.startsWith("all ")) {
      const page = parseInt(input.split(" ")[1], 10) || 1;
      const { text, page: currentPage, totalPages } = formatAllCommands(
        commands, prefix, userRole, page
      );
      const sent = await message.reply(text);
      if (sent?.messageID && global.GoatBot?.onReply) {
        global.GoatBot.onReply.set(sent.messageID, {
          commandName: "help",
          author: event.senderID,
          type: "all",
          page: currentPage,
          totalPages
        });
      }
      return;
    }

    // {p}help search <word>
    if (input.startsWith("search ")) {
      const keyword = input.slice(7).trim();
      if (!keyword) return message.reply(`💡 Usage: ${prefix}help search <word>`);
      const results = commands.filter(
        (c) =>
          c.name.includes(keyword) ||
          c.category.includes(keyword) ||
          getDescription(c.config).toLowerCase().includes(keyword) ||
          (c.config.aliases || []).some((a) => String(a).toLowerCase().includes(keyword))
      );
      return message.reply(formatSearchResults(results, prefix, userRole, keyword));
    }

    // {p}help <category> or {p}help <command>
    if (input) {
      if (groups.has(input)) {
        return message.reply(formatCategoryCommands(input, groups.get(input), prefix, userRole));
      }

      const found = findCommand(commands, input);
      if (found) {
        return message.reply(formatCommandDetails(found, prefix, userRole));
      }

      // partial match suggestion
      const suggestions = commands
        .filter((c) => c.name.includes(input))
        .slice(0, 5)
        .map((c) => `${prefix}${c.name}`);

      return message.reply(
        `❌ "${input}" naam e kono command/category nai.` +
          (suggestions.length ? `\n\n🔍 Tumi ki egulo khujcho?\n${suggestions.join("\n")}` : "") +
          `\n\n💡 Full menu: ${prefix}help`
      );
    }

    // {p}help — main menu
    const sent = await message.reply(formatCategoryList(groups, prefix, commands.length));
    if (sent?.messageID && global.GoatBot?.onReply) {
      global.GoatBot.onReply.set(sent.messageID, {
        commandName: "help",
        author: event.senderID,
        type: "category",
        categories: [...groups.keys()]
      });
    }
  },

  onReply: async function ({ event, message, Reply, threadsData, role }) {
    if (event.senderID !== Reply.author) return;

    const prefix = await getPrefix(event, threadsData);
    const userRole = Number(role ?? 0);
    const commands = getAllCommands();
    const groups = groupByCategory(commands);
    const body = (event.body || "").trim().toLowerCase();

    // reply with category number
    if (Reply.type === "category") {
      const index = parseInt(body, 10) - 1;
      const category = Reply.categories?.[index];
      if (!category || !groups.has(category)) {
        return message.reply("❌ Vul number. Menu theke sothik number diye reply dao.");
      }
      return message.reply(formatCategoryCommands(category, groups.get(category), prefix, userRole));
    }

    // reply next / prev on all-commands pages
    if (Reply.type === "all") {
      let page = Reply.page || 1;
      if (["next", "n", ">", "porer"].includes(body)) page++;
      else if (["prev", "previous", "p", "<", "ager"].includes(body)) page--;
      else if (!isNaN(parseInt(body, 10))) page = parseInt(body, 10);
      else return;

      const { text, page: currentPage, totalPages } = formatAllCommands(
        commands, prefix, userRole, page
      );
      const sent = await message.reply(text);
      if (sent?.messageID && global.GoatBot?.onReply) {
        global.GoatBot.onReply.set(sent.messageID, {
          commandName: "help",
          author: event.senderID,
          type: "all",
          page: currentPage,
          totalPages
        });
      }
    }
  }
};
