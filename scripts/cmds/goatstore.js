"use strict";

/**
 * GOATSTORE — ZK Bot (by ZK Zihad)
 * Public command store: browse, search, trend, like
 * and install GoatBot commands/events. Reads are
 * static-first (v3.2.0): the catalog comes from the
 * raw GitHub data repo (index.json + files/<id>.js),
 * which never sleeps — always on for any fork, like
 * a public website. When raw fails, reads fall back
 * to the cloud API with wake-wait (⏳ reaction
 * meanwhile) and the last-good disk snapshot; with
 * no snapshot and everything down they react ❌
 * only — the local seeded index is never shown as
 * the store total. Writes (like/upload/publish)
 * stay on the API. Browsing is public; install,
 * remove, publish and upload are bot-admin only, and
 * every install passes the safety scan first.
 *
 * Usage: _goatstore                    short menu
 *        _goatstore <query|id>         search / details
 *        _goatstore search <text>      search commands
 *        _goatstore -a <author>        by author
 *        _goatstore -al <alias>        by alias
 *        _goatstore -c <bucket|cat>    browse bucket/category
 *        _goatstore -e <text>          search events
 *        _goatstore list [page]        command list
 *        _goatstore n                  today's updates
 *        _goatstore trend              trending
 *        _goatstore like <id>          like a file
 *        _goatstore install <id>       install (bot admin)
 *        _goatstore upload <file>      upload (bot admin)
 *        Reply "in" / "in <id>"        install from a result
 *        React to a list               next page
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const store = require("./assets/zkGoatStore.js");

const TITLE = "GoatStore";
const SESSION_TTL_MS = 10 * 60 * 1000;
const REACT_DEBOUNCE_MS = 2000;
const sessions = new Map(); // threadID:senderID -> { results, offset, query, page, filters, mode, at }
const reactPagingState = new Map(); // list messageID -> { lastAt, inFlight }

function sessionKey(event) {
  return `${event.threadID}:${event.senderID}`;
}

// v3.1.9: catalog fetches can wake-wait ~75s for the
// sleeping free API — ⏳ on the user's message while
// waiting, ✅ when the reply lands, ❌ only (no error
// text) when the API is unreachable with no snapshot.
function reactStore(ctx, emoji) {
  try {
    const { message, event, api } = ctx || {};
    if (message && typeof message.reaction === "function" && event && event.messageID) {
      const p = message.reaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return;
    }
    if (api && typeof api.setMessageReaction === "function" && event && event.messageID) {
      const p = api.setMessageReaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) { /* reactions are cosmetic */ }
}

function storeUnreachable(ctx, err) {
  console.log(`[ZK GoatStore] unreachable react=❌ reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
  reactStore(ctx, "❌");
  return undefined;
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

// Registrations are keyed by String(messageID) (send acks
// can be numeric, reply/reaction targets are strings).
// Deleting also drops a stale non-string duplicate key.
function deleteRegistration(registry, messageID) {
  if (!registry || messageID == null || typeof registry.delete !== "function") return;
  registry.delete(String(messageID));
  if (typeof messageID !== "string") registry.delete(messageID);
  else if (/^\d+$/.test(messageID) && Number.isSafeInteger(Number(messageID)))
    registry.delete(Number(messageID));
}
function deleteListRegistrations(messageID) {
  if (!global.GoatBot || messageID == null) return;
  deleteRegistration(global.GoatBot.onReply, messageID);
  deleteRegistration(global.GoatBot.onReaction, messageID);
}

function registerReply(sent, event, data) {
  const onReply = global.GoatBot && global.GoatBot.onReply;
  const rawID = sent && sent.messageID;
  if (rawID == null || rawID === "" || !onReply) return;
  const id = String(rawID);
  deleteRegistration(onReply, rawID);
  onReply.set(id, {
    commandName: "goatstore",
    messageID: id,
    author: event.senderID,
    threadID: event.threadID,
    ...data,
    at: Date.now()
  });
}

// Reaction paging: a react on a list message with a next
// page EDITS that same message to the next page (see
// onReactionRun). Registered beside the reply session so
// both flows share one state.
function registerReaction(sent, event, data) {
  const onReaction = global.GoatBot && global.GoatBot.onReaction;
  const rawID = sent && sent.messageID;
  if (rawID == null || rawID === "" || !onReaction) return;
  const id = String(rawID);
  deleteRegistration(onReaction, rawID);
  onReaction.set(id, {
    commandName: "goatstore",
    messageID: id,
    author: event.senderID,
    threadID: event.threadID,
    ...data,
    at: Date.now()
  });
}

function pruneReactPaging(now) {
  if (reactPagingState.size <= 200) return;
  for (const [id, state] of reactPagingState) {
    if (!state.inFlight && now - state.lastAt > SESSION_TTL_MS) reactPagingState.delete(id);
  }
}

function entryLine(entry, index, offset = 0) {
  const desc = entry.desc ? ` — ${entry.desc.slice(0, 60)}` : "";
  const id = entry.id ? ` [ID ${entry.id}]` : "";
  const kind = entry.kind === "event" ? " (event)" : "";
  return `${offset + index + 1}. ${entry.name}${id}${kind} (${entry.category}) by ${entry.author}${desc}`;
}

function formatHome(entries, cloud = {}) {
  const cloudTotal = Number(cloud && cloud.total);
  const total = cloud && cloud.online && Number.isFinite(cloudTotal) && cloudTotal > 0
    ? cloudTotal
    : entries.length;
  return [
    "╭─「 GoatStore 」",
    "│ _goatstore <query> — search",
    "│ _goatstore list — command list",
    "│ _goatstore n — today's updates",
    "│ _goatstore trend — trending",
    "│ _goatstore install <id> (admin)",
    `╰─ Total commands: ${total}`
  ].join("\n");
}

function typeLabel(entry) {
  if (entry.kind === "event") return "Event";
  return entry.framework === "mirai" ? "Mirai" : "G-Bot";
}

function uploadDateText(entry) {
  if (!entry.uploadDate) return "";
  const d = new Date(entry.uploadDate);
  return Number.isNaN(d.getTime()) ? "" : d.toDateString();
}

// One branch block per store file: name on the top branch,
// fields on ├─► lines, ╰─◇ close, then the ☆ Upload line.
function branchBlock(entry, number, extraLines = []) {
  const lines = [`╭─► 📦 ${number ? `${number}. ` : ""}${entry.displayName || entry.name}`];
  if (entry.id) lines.push(`├─► 🆔 ID : ${entry.id}`);
  lines.push(`├─► 🏷️ Type : ${typeLabel(entry)}`);
  lines.push(`├─► 👤 Author : ${entry.author}`);
  lines.push(`├─► 🔢 Version : ${entry.version}`);
  lines.push(`├─► 📂 Category : ${entry.category}`);
  lines.push(...extraLines);
  lines.push("╰─◇");
  const upload = uploadDateText(entry);
  if (upload) lines.push(`⬆️ Upload : ${upload}`);
  return lines;
}

function formatSearch(result, title) {
  const offset = (result.page - 1) * result.pageSize;
  const head = title || (result.query ? `Search : ${result.query}` : TITLE);
  const lines = [`╭─「 ${TITLE} 」`];
  if (head && head !== TITLE) lines.push(`├─► ${head}`);
  result.results.forEach((e, i) => {
    if (i > 0) lines.push("");
    lines.push(...branchBlock(e, offset + i + 1));
  });
  if (result.source === "local-fallback") lines.push("├─► Cloud store unreachable — showing local store.");
  lines.push("├─► Reply a number for details");
  if (result.pages > 1) {
    lines.push(`├─► Page ${result.page}/${result.pages}${result.page < result.pages ? " • react or reply next for more" : ""}`);
  }
  lines.push(`╰─► Reply in <id> to install (admin)`);
  return lines.join("\n");
}

function formatDetails(entry) {
  const extra = [];
  if (entry.aliases.length) extra.push(`├─► 🔀 Aliases : ${entry.aliases.join(", ")}`);
  if (entry.desc) extra.push(`├─► 📝 About : ${entry.desc.replace(/\s+/g, " ").slice(0, 80)}`);
  // Raw link on the circled line between About and Upload
  // (user spec 2026-12-24): his own API raw, no key.
  const rawUrl = entry.id
    ? `https://zk-goatstore-api.onrender.com/raw/${encodeURIComponent(entry.id)}`
    : "";
  if (rawUrl) extra.push(`├─► 🔗 Raw : ${rawUrl}`);
  const lines = [`╭─「 ${TITLE} 」`, ...branchBlock(entry, 0, extra)];
  lines.push(`╰─► Reply "in" to install (admin)`);
  return lines.join("\n");
}

function formatInstalled(registry) {
  const list = Object.values(registry.installed || {});
  if (!list.length) {
    return simpleBox(TITLE, [
      "No store commands installed yet.",
      "Use _goatstore install <id> (bot admin)."
    ]);
  }
  return zkBox({
    title: TITLE,
    sections: [
      {
        heading: "Installed",
        lines: list.map(
          (e, i) => `${i + 1}. ${e.name} v${e.version} by ${e.author}${e.kind === "event" ? " (event)" : ""}${e.id ? ` [ID ${e.id}]` : ""}`
        )
      }
    ]
  });
}

function formatTrending(entries) {
  if (!entries.length) return simpleBox(TITLE, ["No trending files right now."], "❌");
  return zkBox({
    title: "Trending",
    sections: [
      {
        lines: entries.map(
          (e, i) => `${i + 1}. ${e.name} [ID ${e.id}] — Likes: ${e.likes} • Views: ${e.views}`
        )
      },
      { lines: [`Install: _goatstore install <id> (bot admin)`] }
    ]
  });
}

function formatToday(entries) {
  if (!entries.length) return simpleBox(TITLE, ["No updates today."], "⏳");
  return zkBox({
    title: "Today's updates",
    sections: [{ lines: entries.map((e, i) => entryLine(e, i)) }]
  });
}

function isBotAdmin(role) {
  return Number(role) >= 2;
}

function sessionEntry(session, n) {
  if (!session || !Array.isArray(session.results)) return null;
  const byId = session.results.find((e) => e.id && e.id === String(n));
  if (byId && session.preferId) return byId;
  if (!Number.isInteger(n) || n < 1) return null;
  // Displayed numbers run offset+1 .. offset+results.length
  // (page 2 shows 11-20); a number outside that window is
  // not on this page and must not wrap to another row.
  const offset = Number(session.offset) || 0;
  const idx = n - offset - 1;
  return idx >= 0 ? session.results[idx] || null : null;
}

function resolveToken(entries, token, event, deps) {
  const text = String(token || "").trim();
  if (/^\d+$/.test(text)) {
    const session = getSession(event, deps);
    const hit = sessionEntry(session, Number(text));
    if (hit) return hit;
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    return sorted[Number(text) - 1] || null;
  }
  return store.findEntry(entries, text);
}

async function sendDetails(ctx, entry, deps) {
  const sent = await ctx.message.reply(formatDetails(entry, deps));
  reactStore(ctx, "✅");
  registerReply(sent, ctx.event, {
    type: "details",
    singleId: entry.id || "",
    results: [entry],
    offset: 0,
    kind: entry.kind,
    page: 1,
    totalPages: 1
  });
  return sent;
}

async function sendResultList(ctx, result, meta, deps) {
  const { message, event } = ctx;
  if (!result.total) {
    reactStore(ctx, "✅");
    return message.reply(simpleBox(TITLE, [`No commands found${meta.query ? ` for "${meta.query}"` : ""}.`], "❌"));
  }
  const offset = (result.page - 1) * result.pageSize;
  const data = {
    type: "search",
    mode: meta.mode || "search",
    query: meta.query || "",
    filters: meta.filters || {},
    kind: meta.kind || (meta.filters && meta.filters.kind) || "command",
    title: meta.title || "",
    page: result.page,
    totalPages: result.pages,
    offset,
    results: result.results,
    all: result.all || result.results
  };
  setSession(event, data, deps);
  const sent = await message.reply(formatSearch(result, meta.title));
  reactStore(ctx, "✅");
  registerReply(sent, event, data);
  if (result.page < result.pages) registerReaction(sent, event, data);
  return sent;
}

async function doInstall(ctx, target, deps, kindOverride) {
  const { message, role } = ctx;
  if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
  // Dependency installs can take a while: ⏳ while
  // working, ✅ on success, ❌ only on failure (reason
  // in the bot log — no error text in chat).
  reactStore(ctx, "⏳");
  try {
    let done;
    if (target && typeof target === "object") {
      done = await store.installEntry(target, { ...deps, kind: kindOverride || target.kind });
    } else if (/^\d+$/.test(String(target)) && store.storeReadsEnabled(deps)) {
      done = await store.installCloudId(String(target), { ...deps, kind: kindOverride });
    } else {
      const entries = await store.getIndex(deps);
      let entry = resolveToken(entries, target, ctx.event, deps);
      if (!entry && store.storeReadsEnabled(deps)) {
        const found = await store.searchCloud(String(target), { limit: 5, kind: kindOverride || "command", senderID: ctx.event.senderID }, deps);
        entry = found.entries.find((e) => e.name === String(target).toLowerCase()) || found.entries[0] || null;
      }
      if (!entry) {
        reactStore(ctx, "❌");
        return message.reply(errorBox(TITLE, `Command not found: ${target}`));
      }
      done = await store.installEntry(entry, { ...deps, kind: kindOverride || entry.kind });
    }
    reactStore(ctx, "✅");
    const lines = [
      `Installed: ${done.name} v${done.config.version} by ${done.config.author}${done.id ? ` [ID ${done.id}]` : ""}`,
      done.hotLoaded
        ? done.kind === "event"
          ? "Event loaded."
          : `Loaded — try it: _${done.name}`
        : "Saved — restart the bot to load it."
    ];
    if (done.shadowsBuiltin)
      lines.push(`Replaced the built-in _${done.name} — remove it to get the original back.`);
    if (done.droppedAliases && done.droppedAliases.length)
      lines.push(`Alias already used, skipped: ${done.droppedAliases.join(", ")}`);
    if (done.installedPackages && done.installedPackages.length)
      lines.push(`Packages installed: ${done.installedPackages.join(", ")}`);
    return message.reply(simpleBox(TITLE, lines, "✅"));
  } catch (err) {
    console.log(`[ZK GoatStore] install failed react=❌ reason=${String((err && (err.code + " " + err.message)) || err).slice(0, 160)}`);
    reactStore(ctx, "❌");
    return undefined;
  }
}

function parseCategoryFilters(token) {
  const lower = String(token || "").toLowerCase();
  const bucket = store.bucketFilters(lower);
  if (bucket) return { bucket: lower, ...bucket };
  if (["goat", "mirai", "other", "discord", "telegram"].includes(lower)) return { framework: lower };
  return { category: token };
}

function coreDepsFor(ctx, deps) {
  return {
    ...deps,
    senderID: ctx.event && ctx.event.senderID,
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
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, role } = ctx;
  const sub = String(args[0] || "").toLowerCase();
  const rest = args.slice(1).join(" ").trim();
  const coreDeps = coreDepsFor(ctx, deps);

  try {
    if (!sub) {
      reactStore(ctx, "⏳");
      const entries = await store.getIndex(coreDeps);
      const cloud = await store.homeCloudData(coreDeps);
      // v3.1.9: API down + no snapshot → ❌ only. The
      // local seed total (37) is never shown as the store.
      if (!cloud.online && !cloud.disabled) return storeUnreachable(ctx, cloud.error);
      reactStore(ctx, "✅");
      return message.reply(formatHome(entries, cloud));
    }

    if (sub === "n" || sub === "today" || sub === "updates" || sub === "new") {
      if (!store.storeReadsEnabled(coreDeps)) return message.reply(errorBox(TITLE, "Cloud store is disabled."));
      reactStore(ctx, "⏳");
      try {
        const today = await store.todayCloud(coreDeps);
        reactStore(ctx, "✅");
        const sent = await message.reply(formatToday(today));
        if (today.length) {
          registerReply(sent, event, { type: "search", mode: "today", query: "", page: 1, totalPages: 1, offset: 0, results: today, filters: {} });
          setSession(event, { results: today, offset: 0, query: "", page: 1, mode: "today", filters: {} }, deps);
        }
        return sent;
      } catch (err) {
        if (store.isStoreUnreachable(err)) return storeUnreachable(ctx, err);
        return message.reply(errorBox(TITLE, String((err && err.message) || err)));
      }
    }

    if (sub === "trend" || sub === "trending") {
      reactStore(ctx, "⏳");
      let entries = [];
      if (store.storeReadsEnabled(coreDeps)) {
        try {
          entries = await store.trendingCloud(5, coreDeps);
        } catch {
          entries = [];
        }
      }
      if (!entries.length) entries = store.featured(await store.getIndex(coreDeps), 5);
      reactStore(ctx, "✅");
      const sent = await message.reply(formatTrending(entries));
      registerReply(sent, event, { type: "search", mode: "trend", query: "", page: 1, totalPages: 1, offset: 0, results: entries, filters: {} });
      setSession(event, { results: entries, offset: 0, query: "", page: 1, mode: "trend", filters: {} }, deps);
      return sent;
    }

    if (sub === "like") {
      if (!rest || !/^\d+$/.test(rest)) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore like <id>"]));
      try {
        const liked = await store.likeCloud(rest, coreDeps);
        return message.reply(simpleBox(TITLE, [
          liked.alreadyLiked ? "Already liked." : `Liked! Total likes: ${liked.likes}`
        ], liked.alreadyLiked ? "⏳" : "✅"));
      } catch (err) {
        return message.reply(errorBox(TITLE, String((err && err.message) || err)));
      }
    }

    if (sub === "search" || sub === "find") {
      reactStore(ctx, "⏳");
      const result = await store.searchStore(rest, { kind: "command", page: 1 }, coreDeps);
      return sendResultList(ctx, result, { query: rest, filters: { kind: "command" }, mode: "search" }, deps);
    }

    if (sub === "-a" || sub === "--author" || sub === "author") {
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore -a <author>"]));
      reactStore(ctx, "⏳");
      const result = await store.searchStore("", { author: rest, page: 1 }, coreDeps);
      return sendResultList(ctx, result, { query: rest, filters: { author: rest }, mode: "search", title: `Author: ${rest}` }, deps);
    }

    if (sub === "-al" || sub === "--alias" || sub === "alias") {
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore -al <alias>"]));
      reactStore(ctx, "⏳");
      const result = await store.searchStore(rest, { alias: true, kind: "command", page: 1 }, coreDeps);
      return sendResultList(ctx, result, { query: rest, filters: { alias: true, kind: "command" }, mode: "search", title: `Alias: ${rest}` }, deps);
    }

    if (sub === "-c" || sub === "--cat" || sub === "--category" || sub === "cat" || sub === "category") {
      const token = args[1];
      if (!token) {
        return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore -c <goat|goatcmd|goatevent|mirai|miraicmd|miraievent|category>"]));
      }
      const filters = parseCategoryFilters(token);
      const query = args.slice(2).join(" ").trim();
      reactStore(ctx, "⏳");
      const result = await store.searchStore(query, { ...filters, page: 1 }, coreDeps);
      return sendResultList(ctx, result, { query, filters, mode: "search", title: `Category: ${token}` }, deps);
    }

    if (sub === "-e" || sub === "--event" || sub === "event" || sub === "events") {
      const action = String(args[1] || "").toLowerCase();
      if (action === "install") {
        if (!args[2]) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore -e install <id>"]));
        return doInstall(ctx, args[2], coreDeps, "event");
      }
      if (action === "upload") {
        if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
        if (!args[2]) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore -e upload <fileName>"]));
        return uploadReply(ctx, args[2], "event", coreDeps);
      }
      if (action === "remove" || action === "uninstall") {
        if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
        return removeReply(ctx, args.slice(2).join(" "), "event", coreDeps);
      }
      const query = args.slice(1).join(" ").trim();
      reactStore(ctx, "⏳");
      const result = query
        ? await store.searchStore(query, { kind: "event", page: 1 }, coreDeps)
        : await store.listStore({ kind: "event", page: 1 }, coreDeps);
      return sendResultList(ctx, result, { query, filters: { kind: "event" }, kind: "event", mode: query ? "search" : "list", title: "Events" }, deps);
    }

    if (sub === "all" || sub === "list" || sub === "ls" || sub === "browse") {
      const isEvent = String(args[1] || "").toLowerCase() === "event";
      const page = Math.max(1, Number(isEvent ? args[2] : args[1]) || 1);
      const kind = isEvent ? "event" : "command";
      reactStore(ctx, "⏳");
      const result = await store.listStore({ kind, page }, coreDeps);
      return sendResultList(ctx, result, { query: "", filters: { kind }, kind, mode: "list", title: isEvent ? "Events" : "Commands" }, deps);
    }

    if (sub === "installed") {
      return message.reply(formatInstalled(store.loadInstalled(coreDeps)));
    }

    if (sub === "install" || sub === "get") {
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore install <id>"]));
      return doInstall(ctx, rest, coreDeps, null);
    }

    if (sub === "remove" || sub === "uninstall" || sub === "del") {
      if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
      if (!rest) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore remove <name>"]));
      return removeReply(ctx, rest, null, coreDeps);
    }

    if (sub === "upload") {
      if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
      const isEvent = String(args[1] || "").toLowerCase() === "event";
      const fileName = isEvent ? args[2] : args[1];
      if (!fileName) return message.reply(simpleBox(TITLE, ["Usage:", "_goatstore upload <fileName>"]));
      return uploadReply(ctx, fileName, isEvent ? "event" : "command", coreDeps);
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
      const entry = await resolveDetails(rest, ctx, coreDeps, deps);
      if (!entry) return message.reply(errorBox(TITLE, `Command not found: ${rest}`));
      return sendDetails(ctx, entry, coreDeps);
    }

    // Bare number → session details, else cloud id details.
    // Bare text → cloud search (single hit shows details).
    const bare = args.join(" ").trim();
    if (/^\d+$/.test(bare)) {
      const session = getSession(event, deps);
      const hit = sessionEntry(session, Number(bare));
      if (hit) return sendDetails(ctx, hit, coreDeps);
      const entry = await resolveDetails(bare, ctx, coreDeps, deps);
      if (!entry) return message.reply(errorBox(TITLE, `Command not found: ${bare}`));
      return sendDetails(ctx, entry, coreDeps);
    }
    reactStore(ctx, "⏳");
    const result = await store.searchStore(bare, { kind: "command", page: 1 }, coreDeps);
    if (!result.total) {
      reactStore(ctx, "✅");
      return message.reply(simpleBox(TITLE, [
        `Command not found: ${bare}`,
        "Try _goatstore search <text>"
      ], "❌"));
    }
    if (result.total === 1) return sendDetails(ctx, result.results[0], coreDeps);
    return sendResultList(ctx, result, { query: bare, filters: { kind: "command" }, mode: "search" }, deps);
  } catch (err) {
    // v3.1.9: API unreachable + no snapshot = ❌ only,
    // zero error text (his failure rule).
    if (store.isStoreUnreachable(err)) return storeUnreachable(ctx, err);
    return message.reply(errorBox(TITLE, "Store error — try again in a bit."));
  }
}

async function resolveDetails(token, ctx, coreDeps, deps) {
  const text = String(token || "").trim();
  if (!text) return null;
  if (/^\d+$/.test(text) && store.storeReadsEnabled(coreDeps)) {
    try {
      const cloud = await store.fetchCloudEntry(text, coreDeps);
      if (cloud) return cloud;
    } catch {
      // fall back to local below
    }
  }
  const entries = await store.getIndex(coreDeps);
  const local = resolveToken(entries, text, ctx.event, deps);
  if (local) return local;
  if (store.storeReadsEnabled(coreDeps)) {
    try {
      const found = await store.searchCloud(text, { limit: 5, kind: "command", senderID: ctx.event.senderID }, coreDeps);
      return found.entries.find((e) => e.name === text.toLowerCase()) || found.entries[0] || null;
    } catch {
      return null;
    }
  }
  return null;
}

async function uploadReply(ctx, fileName, kind, coreDeps) {
  try {
    const done = await store.uploadCloudFile(fileName, { kind }, coreDeps);
    if (done.pending) {
      return ctx.message.reply(simpleBox(TITLE, [
        `Submitted for review: ${done.name} v${done.version}`,
        "It will appear in the store once approved."
      ], "⏳"));
    }
    return ctx.message.reply(simpleBox(TITLE, [
      `${done.updated ? "Updated" : "Uploaded"}: ${done.name} v${done.version}${done.id ? ` [ID ${done.id}]` : ""}`,
      done.url ? `• ${done.url}` : "Store saved the file."
    ], "✅"));
  } catch (err) {
    return ctx.message.reply(errorBox(TITLE, String((err && err.message) || err)));
  }
}

async function removeReply(ctx, name, kind, coreDeps) {
  try {
    const done = store.removeInstalled(name, { ...coreDeps, kind: kind || undefined });
    reactStore(ctx, "✅");
    return ctx.message.reply(simpleBox(TITLE, [
      `Removed: ${done.name}${done.kind === "event" ? " (event)" : ""}`,
      done.unloaded ? "Unloaded from the bot." : "File deleted — restart clears it fully."
    ], "✅"));
  } catch (err) {
    console.log(`[ZK GoatStore] remove failed react=❌ reason=${String((err && (err.code + " " + err.message)) || err).slice(0, 160)}`);
    reactStore(ctx, "❌");
    return undefined;
  }
}

async function fetchPage(ctx, meta, page, deps) {
  const coreDeps = coreDepsFor(ctx, deps);
  if (meta.mode === "list") {
    return store.listStore({ kind: meta.kind || "command", page }, coreDeps);
  }
  return store.searchStore(meta.query || "", { ...(meta.filters || {}), page }, coreDeps);
}

async function onReplyRun(ctx, deps = {}) {
  const { event, message, Reply, role } = ctx;
  if (!Reply) return;
  const now = deps.now ? deps.now() : Date.now();
  if (Reply.at && now - Reply.at > SESSION_TTL_MS) {
    deleteListRegistrations(Reply.messageID);
    return message.reply(simpleBox(TITLE, ["This list has expired — search again."], "⏳"));
  }
  const body = String(event.body || "").trim();
  const lower = body.toLowerCase();
  const results = Reply.results || [];
  const coreDeps = coreDepsFor(ctx, deps);

  // Author check BEFORE the install branch: another user
  // replying to this list can neither browse it nor (as a
  // bot admin) install from someone else's list. Install
  // additionally fails closed when the entry has no
  // recorded author; plain browsing of a legacy
  // author-less entry stays public, like the store itself.
  const isAuthor = Reply.author != null && event.senderID != null &&
    String(event.senderID) === String(Reply.author);
  if (Reply.author != null && !isAuthor) {
    return message.reply(simpleBox(TITLE, ["This list belongs to another user — run _goatstore yourself."], "❌"));
  }

  const inMatch = lower.match(/^in(?:\s+(\S+))?$/);
  if (inMatch) {
    if (!isAuthor) {
      return message.reply(simpleBox(TITLE, ["This list belongs to another user — run _goatstore yourself."], "❌"));
    }
    if (!isBotAdmin(role)) return message.reply(errorBox(TITLE, "Bot admin only."));
    const token = inMatch[1];
    if (token) {
      const byId = results.find((e) => e.id && e.id === token);
      if (byId) return doInstall(ctx, byId, coreDeps, byId.kind);
      return doInstall(ctx, token, coreDeps, Reply.kind || null);
    }
    const single =
      (Reply.singleId && results.find((e) => e.id === Reply.singleId)) ||
      (results.length === 1 ? results[0] : null);
    if (single) return doInstall(ctx, single, coreDeps, single.kind);
    return message.reply(simpleBox(TITLE, ["Reply \"in <id>\" to install a file from this list."], "❌"));
  }

  const pageMatch = lower.match(/^(?:page|p)\s*(\d+)$/);
  if (lower === "next" || pageMatch) {
    const target = pageMatch ? Number(pageMatch[1]) : (Reply.page || 1) + 1;
    if (target < 1 || (Reply.totalPages && target > Reply.totalPages)) {
      return message.reply(simpleBox(TITLE, ["No more pages."], "⏳"));
    }
    let result;
    try {
      result = await fetchPage(ctx, Reply, target, deps);
    } catch (err) {
      if (store.isStoreUnreachable(err)) return storeUnreachable(ctx, err);
      throw err;
    }
    if (result.page === Reply.page && target !== Reply.page) {
      return message.reply(simpleBox(TITLE, ["No more pages."], "⏳"));
    }
    return sendResultList(ctx, result, {
      query: Reply.query || "",
      filters: Reply.filters || {},
      kind: Reply.kind || "command",
      mode: Reply.mode || "search",
      title: Reply.title || ""
    }, deps);
  }

  if (/^\d+$/.test(body)) {
    const entry = sessionEntry({ results, offset: Reply.offset || 0 }, Number(body));
    if (entry) return sendDetails(ctx, entry, coreDeps);
  }
  return message.reply(simpleBox(TITLE, ["Reply a number for details, \"in <id>\" to install, or next for more."], "❌"));
}

// React on a list message -> EDIT that same message to
// the next page (user: "react dile jeita chilo oita edit
// kore next page jabe"). Only the user who ran the
// search pages it (unknown requester = anyone may).
// The reaction handler stays armed on the same
// messageID with page state updated in place, so the
// next react edits to the following page. Only when
// editMessage is unavailable/fails: send the new page
// as a fresh message, unsend the old one, log fallback.
// Repeat reacts within 2s (or while a page fetch is in
// flight) are ignored, and the last page never pages.
async function onReactionRun(ctx, deps = {}) {
  const { event, Reaction } = ctx;
  if (!event || !Reaction || Reaction.type !== "search") return;
  // Reaction removals arrive with no emoji and no id.
  const reactionText = String(event.reaction || "").trim();
  if (!reactionText && !(Number(event.reactionID) > 0)) return;
  // Reaction events carry the reactor in userID; senderID
  // is the reacted message's author on the nx engine.
  const reactorID = event.userID != null ? event.userID : event.senderID;
  if (Reaction.author && reactorID != null && String(reactorID) !== String(Reaction.author)) return;
  const now = deps.now ? deps.now() : Date.now();
  if (Reaction.at && now - Reaction.at > SESSION_TTL_MS) {
    deleteListRegistrations(Reaction.messageID != null ? Reaction.messageID : event.messageID);
    return;
  }
  const page = Number(Reaction.page) || 1;
  const totalPages = Number(Reaction.totalPages) || 1;
  if (page >= totalPages) return;

  const messageID = String(Reaction.messageID || event.messageID || "");
  pruneReactPaging(now);
  const state = reactPagingState.get(messageID) || { lastAt: 0, inFlight: false };
  if (state.inFlight || now - state.lastAt < REACT_DEBOUNCE_MS) return;
  state.inFlight = true;
  state.lastAt = now;
  reactPagingState.set(messageID, state);
  const log = deps.log || ((line) => console.log(line));
  try {
    // Page as the requester so the session stays keyed to
    // them (event.senderID may be the bot on nx).
    const reactEvent = { ...event, senderID: reactorID != null ? reactorID : Reaction.author || event.senderID };
    const reactCtx = { ...ctx, event: reactEvent };
    const result = await fetchPage(reactCtx, Reaction, page + 1, deps);
    if (!result || result.page <= page) return;
    const meta = {
      query: Reaction.query || "",
      filters: Reaction.filters || {},
      kind: Reaction.kind || "command",
      mode: Reaction.mode || "search",
      title: Reaction.title || ""
    };
    const body = formatSearch(result, meta.title);
    const offset = (result.page - 1) * result.pageSize;
    const data = {
      type: "search",
      mode: meta.mode,
      query: meta.query,
      filters: meta.filters,
      kind: meta.kind,
      title: meta.title,
      page: result.page,
      totalPages: result.pages,
      offset,
      results: result.results,
      all: result.all || result.results
    };
    setSession(reactEvent, data, deps);
    const api = ctx.api || deps.api;
    const editMessage = deps.editMessage || (api && typeof api.editMessage === "function"
      ? (text, id) => api.editMessage(text, id)
      : null);
    if (messageID && editMessage) {
      try {
        await editMessage(body, messageID);
        log(`[ZK GoatStore] react page=${result.page} edit=ok`);
        // Stay armed on the SAME messageID: reply +
        // reaction registrations update in place.
        const onReply = global.GoatBot && global.GoatBot.onReply;
        const onReaction = global.GoatBot && global.GoatBot.onReaction;
        const entry = {
          commandName: "goatstore",
          messageID: String(messageID),
          author: Reaction.author || reactEvent.senderID,
          threadID: Reaction.threadID || event.threadID,
          ...data,
          at: Date.now()
        };
        // Re-register under the string key only: drop any
        // stale non-string duplicate of the same message.
        deleteRegistration(onReply, Reaction.messageID != null ? Reaction.messageID : event.messageID);
        deleteRegistration(onReaction, Reaction.messageID != null ? Reaction.messageID : event.messageID);
        if (onReply) onReply.set(String(messageID), entry);
        if (onReaction && result.page < result.pages) onReaction.set(String(messageID), entry);
        // Keep the live Reaction object in sync for
        // handlers that hold the reference.
        Object.assign(Reaction, data, { at: entry.at });
        return { messageID, edited: true, page: result.page };
      } catch (err) {
        log(`[ZK GoatStore] react page=${result.page} edit=fail reason=${String((err && err.message) || err).slice(0, 80)} fallback=send-unsend`);
      }
    } else {
      log(`[ZK GoatStore] react page=${result.page} edit=fail reason=editMessage-unavailable fallback=send-unsend`);
    }
    // Last resort: fresh message + unsend the old list.
    const sent = await sendResultList(reactCtx, result, meta, deps);
    if (messageID && String(sent && sent.messageID) !== String(messageID)) {
      deleteListRegistrations(Reaction.messageID != null ? Reaction.messageID : messageID);
    }
    if (messageID && api && typeof api.unsendMessage === "function") {
      try { await api.unsendMessage(messageID, Reaction.threadID || event.threadID); } catch (_) {}
    }
    return sent;
  } catch (err) {
    if (store.isStoreUnreachable(err)) return storeUnreachable(ctx, err);
    throw err;
  } finally {
    const current = reactPagingState.get(messageID);
    if (current) current.inFlight = false;
  }
}

module.exports = {
  config: {
    name: "goatstore",
    aliases: ["gs", "cmdstore"],
    version: "2.5",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Cloud command store — search and install commands"
    },
    shortDescription: "Cloud command store",
    longDescription:
      "Browse the public cloud GoatStore (MiraiStore-compatible API): search by name, author or alias, browse categories and events, see today's updates and trending files, like files, and let the bot admin install commands/events after a safety scan or upload local files. Reads are static-first from the raw GitHub catalog (always on); the API is the fallback and handles writes.",
    category: "utility",
    guide: {
      en: "{pn} — short menu\n{pn} <query|id> — search / details\n{pn} search <text> — search commands\n{pn} -a <author> — by author\n{pn} -al <alias> — by alias\n{pn} -c <goatcmd|goatevent|category> — browse\n{pn} -e <text> — search events\n{pn} list [page] — command list\n{pn} n — today's updates\n{pn} trend — trending\n{pn} like <id> — like\n{pn} install <id> — install (bot admin)\n{pn} upload <file> — upload (bot admin)\n{pn} installed — installed list\n{pn} remove <name> — remove (bot admin)\nReply \"in\" / \"in <id>\" — install from a result\nReact to a list — next page"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  onReply: async function (ctx) {
    return onReplyRun(ctx);
  },

  onReaction: async function (ctx) {
    return onReactionRun(ctx);
  },

  _test: { run, onReplyRun, onReactionRun, formatHome, formatSearch, formatDetails, formatInstalled, formatTrending, formatToday, sessions, reactPagingState, REACT_DEBOUNCE_MS }
};
