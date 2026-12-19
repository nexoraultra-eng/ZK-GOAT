"use strict";

/**
 * GOATSTORE — ZK Bot (by ZK Zihad)
 * Public command store: browse categories, search
 * thousands of command files, view details, and let
 * the bot admin install a command with one tap.
 * Every install passes a safety scan first (session
 * access, eval, shell, exfiltration hosts and unknown
 * packages are blocked).
 *
 * Usage: _goatstore                    store home
 *        _goatstore search <text>      search (reply number / next)
 *        _goatstore <number>           details
 *        _goatstore install <name>     install (bot admin)
 *        _goatstore installed          installed list
 *        _goatstore remove <name>      remove (bot admin)
 *        _goatstore publish <command>  publish own command (bot admin)
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const store = require("./assets/zkGoatStore.js");

const TITLE = "GoatStore";
const SESSION_TTL_MS = 10 * 60 * 1000;
const sessions = new Map(); // threadID:senderID -> { results, query, page, at }

function sessionKey(event) {
  return `${event.threadID}:${event.senderID}`;
}

function setSession(event, data, deps = {}) {
  sessions.set(sessionKey(event), { ...data, at: deps.now ? deps.now() : Date.now() });
}

function getSession(event, deps = {}) {
  const s = sessions.get(sessionKey(event));
  if (!s) return null;
  const at = deps.now ? deps.now() : Date.now();
  if (at - s.at > SESSION_TTL_MS) {
    sessions.delete(sessionKey(event));
    return null;
  }
  return s;
}

function registerReply(sent, event, data) {
  const onReply = global.GoatBot && global.GoatBot.onReply;
  const id = sent && sent.messageID;
  if (!id || !onReply) return;
  onReply.set(id, {
    commandName: "goatstore",
    messageID: id,
    author: event.senderID,
    threadID: event.threadID,
    ...data,
    at: Date.now()
  });
}

function entryLine(entry, index, offset = 0) {
  const desc = entry.desc ? ` — ${entry.desc.slice(0, 60)}` : "";
  return `${offset + index + 1}. ${entry.name} (${entry.category}) by ${entry.author}${desc}`;
}

function formatHome(entries) {
  const cats = store.categories(entries);
  const feat = store.featured(entries, 5);
  const sections = [
    {
      heading: "Categories",
      lines: cats.length
        ? cats.map((c) => `${c.name}: ${c.count}`)
        : ["Store is empty."]
    }
  ];
  if (feat.length) {
    sections.push({
      heading: "Featured",
      lines: feat.map((e, i) => entryLine(e, i))
    });
  }
  sections.push({
    heading: "Usage",
    lines: [
      `_goatstore search <text>`,
      `_goatstore <number> — details`,
      `_goatstore install <name> (admin)`,
      `Total commands: ${entries.length}`
    ]
  });
  return zkBox({ title: TITLE, sections });
}

function formatSearch(result) {
  const offset = (result.page - 1) * result.pageSize;
  const lines = result.results.map((e, i) => entryLine(e, i, offset));
  lines.push(`Page ${result.page}/${result.pages} • ${result.total} found`);
  lines.push(`Reply a number for details${result.page < result.pages ? ", or next for more" : ""}.`);
  return zkBox({
    title: result.query ? `Search: ${result.query}` : TITLE,
    sections: [{ lines }]
  });
}

function formatDetails(entry, deps = {}) {
  const url = store.resolveRawUrl(entry, deps);
  const lines = [
    `Name: ${entry.name}`,
    `Author: ${entry.author}`,
    `Version: ${entry.version}`,
    `Category: ${entry.category}`
  ];
  if (entry.aliases.length) lines.push(`Aliases: ${entry.aliases.join(", ")}`);
  if (entry.desc) lines.push(`About: ${entry.desc}`);
  lines.push(url ? `Raw link: ${url}` : "Raw link: pending");
  lines.push(`Install: _goatstore install ${entry.name} (bot admin)`);
  return zkBox({ title: TITLE, sections: [{ lines }] });
}

function formatInstalled(registry) {
  const list = Object.values(registry.installed || {});
  if (!list.length) {
    return simpleBox(TITLE, [
      "No store commands installed yet.",
      "Use _goatstore install <name> (bot admin)."
    ]);
  }
  return zkBox({
    title: TITLE,
    sections: [
      {
        heading: "Installed",
        lines: list.map((e, i) => `${i + 1}. ${e.name} v${e.version} by ${e.author}`)
      }
    ]
  });
}

function isBotAdmin(role) {
  return Number(role) >= 2;
}

function resolveToken(entries, token, event, deps) {
  const text = String(token || "").trim();
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    const session = getSession(event, deps);
    if (session && session.results && session.results[n - 1]) return session.results[n - 1];
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    return sorted[n - 1] || null;
  }
  return store.findEntry(entries, text);
}

async function sendSearch(ctx, entries, query, page, deps) {
  const { message, event } = ctx;
  const result = store.searchIndex(entries, query, page);
  if (!result.total) {
    return message.reply(simpleBox(TITLE, [`No commands found for "${query}".`], "❌"));
  }
  setSession(event, { results: result.all, query: result.query, page: result.page }, deps);
  const sent = await message.reply(formatSearch(result));
  registerReply(sent, event, { type: "search", query: result.query, page: result.page, results: result.all });
  return sent;
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, role } = ctx;
  const sub = String(args[0] || "").toLowerCase();
  const rest = args.slice(1).join(" ").trim();
  const coreDeps = {
    ...deps,
    loadCtx: {
      api: ctx.api,
      log: ctx.log,
      configCommands: ctx.configCommands,
      threadModel: ctx.threadModel,
      userModel: ctx.userModel,
      dashBoardModel: ctx.dashBoardModel,
      globalModel: ctx.globalModel,
      threadsData: ctx.threadsData,
      usersData: ctx.usersData,
      dashBoardData: ctx.dashBoardData,
      globalData: ctx.globalData,
      getLang: ctx.getLang,
      ...(deps.loadCtx || {})
    }
  };

  try {
    if (!sub) {
      const entries = await store.getIndex(coreDeps);
      const feat = store.featured(entries, 5);
      setSession(event, { results: feat, query: "", page: 1 }, deps);
      const sent = await message.reply(formatHome(entries));
      registerReply(sent, event, { type: "search", query: "", page: 1, results: feat });
      return sent;
    }

    if (sub === "search" || sub === "find") {
      const entries = await store.getIndex(coreDeps);
      return sendSearch(ctx, entries, rest, 1, deps);
    }

    if (sub === "all" || sub === "list" || sub === "browse") {
      const entries = await store.getIndex(coreDeps);
      return sendSearch(ctx, entries, "", 1, deps);
    }

    if (sub === "cat" || sub === "category") {
      const entries = await store.getIndex(coreDeps);
      const inCat = entries.filter((e) => e.category === rest.toLowerCase());
      if (!inCat.length) return message.reply(errorBox(TITLE, `No commands in category "${rest}".`));
      return sendSearch(ctx, inCat, "", 1, deps);
    }

    if (sub === "installed") {
      return message.reply(formatInstalled(store.loadInstalled(coreDeps)));
    }

    if (sub === "install" || sub === "get") {
      if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore install <name>"]));
      const entries = await store.getIndex(coreDeps);
      const entry = resolveToken(entries, rest, event, deps);
      if (!entry) return message.reply(errorBox(TITLE, `Command not found: ${rest}`));
      try {
        const done = await store.installEntry(entry, coreDeps);
        return message.reply(simpleBox(TITLE, [
          `Installed: ${done.name} v${done.config.version} by ${done.config.author}`,
          done.hotLoaded
            ? `Loaded — try it: _${done.name}`
            : "Saved — restart the bot to load it."
        ], "✅"));
      } catch (err) {
        return message.reply(errorBox(TITLE, String((err && err.message) || err)));
      }
    }

    if (sub === "remove" || sub === "uninstall" || sub === "del") {
      if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore remove <name>"]));
      try {
        const done = store.removeInstalled(rest, coreDeps);
        return message.reply(simpleBox(TITLE, [
          `Removed: ${done.name}`,
          done.unloaded ? "Unloaded from the bot." : "File deleted — restart clears it fully."
        ], "✅"));
      } catch (err) {
        return message.reply(errorBox(TITLE, String((err && err.message) || err)));
      }
    }

    if (sub === "publish") {
      if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore publish <command>"]));
      try {
        const entry = await store.publishCommand(rest, coreDeps);
        return message.reply(simpleBox(TITLE, [
          `Published: ${entry.name} v${entry.version}`,
          `• ${entry.url}`
        ], "✅"));
      } catch (err) {
        return message.reply(errorBox(TITLE, String((err && err.message) || err)));
      }
    }

    if (sub === "info" || sub === "details" || sub === "view") {
      const entries = await store.getIndex(coreDeps);
      const entry = resolveToken(entries, rest, event, deps);
      if (!entry) return message.reply(errorBox(TITLE, `Command not found: ${rest}`));
      return message.reply(formatDetails(entry, coreDeps));
    }

    // Bare number or name → details.
    const entries = await store.getIndex(coreDeps);
    const entry = resolveToken(entries, args.join(" ").trim(), event, deps);
    if (!entry) {
      return message.reply(simpleBox(TITLE, [
        `Command not found: ${args.join(" ").trim()}`,
        "Try _goatstore search <text>"
      ], "❌"));
    }
    return message.reply(formatDetails(entry, coreDeps));
  } catch (err) {
    return message.reply(errorBox(TITLE, "Store error — try again in a bit."));
  }
}

async function onReplyRun(ctx, deps = {}) {
  const { event, message, Reply } = ctx;
  if (!Reply) return;
  if (Reply.at && Date.now() - Reply.at > SESSION_TTL_MS) {
    return message.reply(simpleBox(TITLE, ["This list has expired — search again."], "⏳"));
  }
  const body = String(event.body || "").trim().toLowerCase();
  const results = Reply.results || [];
  if (body === "next") {
    const entries = await store.getIndex(deps);
    const query = Reply.query || "";
    const pool = query ? entries : results.length ? entries : entries;
    const result = store.searchIndex(pool, query, (Reply.page || 1) + 1);
    if (result.page === Reply.page) {
      return message.reply(simpleBox(TITLE, ["No more pages."], "⏳"));
    }
    setSession(event, { results: result.all, query, page: result.page }, deps);
    const sent = await message.reply(formatSearch(result));
    registerReply(sent, event, { type: "search", query, page: result.page, results: result.all });
    return sent;
  }
  const n = Number(body);
  if (Number.isInteger(n) && n >= 1 && results[n - 1]) {
    return message.reply(formatDetails(results[n - 1], deps));
  }
  return message.reply(simpleBox(TITLE, ["Reply a number for details, or next for more."], "❌"));
}

module.exports = {
  config: {
    name: "goatstore",
    aliases: ["gs", "cmdstore"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Public command store — search and install commands"
    },
    shortDescription: "Public command store",
    longDescription:
      "Browse and search the public GoatStore command index, view command details, and let the bot admin install commands after a safety scan. Publish your own commands to the store.",
    category: "utility",
    guide: {
      en: "{pn} — store home\n{pn} search <text> — search commands\n{pn} <number> — details\n{pn} install <name> — install (bot admin)\n{pn} installed — installed list\n{pn} remove <name> — remove (bot admin)\n{pn} publish <command> — publish (bot admin)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return onReplyRun(ctx);
  },

  _test: { run, onReplyRun, formatHome, formatSearch, formatDetails, formatInstalled, sessions }
};
