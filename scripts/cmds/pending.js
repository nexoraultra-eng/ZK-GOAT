// ============================================
//  PENDING.JS — message-request (pending folder) manager
//  Author : ZK Zihad
//  Place  : scripts/cmds/pending.js
//
//  Bot admin only (role 2, same as guard).
//    {p}pending             → list pending/other-folder threads
//    reply <number>         → approve thread #n (reply to the list)
//    reply reject <number>  → reject thread #n (reply to the list)
//    {p}pending approve <n> → move thread #n to inbox
//    {p}pending reject <n>  → move thread #n back to other/spam
//
//  Uses api.getThreadList(limit, null, ["PENDING","OTHER"]) and
//  api.handleMessageRequest(threadID, accept). Both exist on the
//  legacy fb-chat-api and on fca-nx (normalised by zkEngine).
//  The last list is cached per sender (5 min TTL) so the number
//  in approve/reject resolves to the thread the admin saw. The
//  list message also registers an onReply handler (GoatBot
//  convention: global.GoatBot.onReply keyed by messageID) so the
//  admin can approve by simply replying with the number. Only
//  one list stays active per thread+admin; after an action the
//  refreshed list is sent with a fresh onReply registration.
// ============================================

const { zkBox, simpleBox } = require("./assets/zkBox.js");

const LIST_LIMIT = 10;
const CACHE_TTL_MS = 5 * 60 * 1000;

// senderID -> { at: number, threads: [{ threadID, name, count, folder }] }
const listCache = new Map();

// `${threadID}:${ownerID}` -> messageID of the active list message
const activeLists = new Map();

function cacheList(senderID, threads) {
  listCache.set(String(senderID), { at: Date.now(), threads });
  // Keep the cache tiny: drop expired entries on write.
  for (const [key, value] of listCache) {
    if (Date.now() - value.at > CACHE_TTL_MS) listCache.delete(key);
  }
}

function getCachedList(senderID) {
  const entry = listCache.get(String(senderID));
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    listCache.delete(String(senderID));
    return null;
  }
  return entry.threads;
}

function classifyError(err) {
  const text = String((err && (err.error || err.message)) || err || "").toLowerCase();
  if (/not logged in|1357004|session/.test(text)) return "auth";
  if (/checkpoint|verification|1357032/.test(text)) return "checkpoint";
  if (/timeout|econnreset|enotfound|network|socket/.test(text)) return "network";
  if (/rate|too many|spam/.test(text)) return "rate-limit";
  return "unknown";
}

function errorLine(err) {
  const cls = classifyError(err);
  const hints = {
    auth: "Facebook session problem hote pare — /guard diye check koro.",
    checkpoint: "Facebook checkpoint ache — bot account e login kore verify koro.",
    network: "Network problem — ektu pore abar try koro.",
    "rate-limit": "Facebook rate limit diyeche — kichukkhon pore try koro.",
    unknown: "Abar try koro; bar bar hole bot restart dao."
  };
  return simpleBox("Pending", [`Kaj ta holo na [${cls}]. ${hints[cls] || hints.unknown}`], "❌");
}

// Promisify a callback-or-promise FCA call without trusting it.
function callApi(fn, thisArg, args) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, data) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(data);
    };
    try {
      const result = fn.call(thisArg, ...args, done);
      if (result && typeof result.then === "function") {
        result.then((data) => done(null, data), (err) => done(err));
      }
    } catch (err) {
      done(err);
    }
  });
}

function threadName(thread) {
  const name = thread?.name || thread?.threadName;
  if (name && String(name).trim()) return String(name).trim();
  const participants = Array.isArray(thread?.participants) ? thread.participants : [];
  const names = participants.map((p) => p?.name).filter(Boolean);
  if (names.length) return names.slice(0, 3).join(", ") + (names.length > 3 ? "…" : "");
  return "Unnamed thread";
}

function participantCount(thread) {
  if (Array.isArray(thread?.participantIDs)) return thread.participantIDs.length;
  if (Array.isArray(thread?.participants)) return thread.participants.length;
  return 0;
}

async function fetchPendingThreads(api) {
  if (!api || typeof api.getThreadList !== "function") {
    const err = new Error("getThreadList unavailable");
    err.zkErrorClass = "unknown";
    throw err;
  }
  const threads = await callApi(api.getThreadList, api, [50, null, ["PENDING", "OTHER"]]);
  const list = Array.isArray(threads) ? threads : [];
  return list
    .filter((t) => t && t.threadID != null)
    .slice(0, LIST_LIMIT)
    .map((t) => ({
      threadID: String(t.threadID),
      name: threadName(t),
      count: participantCount(t),
      folder: t.folder || "PENDING"
    }));
}

function formatList(threads, prefix) {
  if (!threads.length) {
    return simpleBox("Pending", ["Pending folder faka — kono message request nai. ✅"], "📥");
  }
  return zkBox({
    title: `Pending message requests (${threads.length})`,
    icon: "📥",
    sections: [
      {
        lines: threads.map((t, i) => `${i + 1}. ${t.name} — ${t.count} jon [${t.folder}]`)
      },
      {
        lines: [
          { text: "💬 Reply diye number dao — approve hoye jabe (reject korte: reject <number>)", raw: true },
          { text: `✅ Direct: ${prefix}pending approve <number>`, raw: true },
          { text: `🚫 Direct: ${prefix}pending reject <number>`, raw: true },
          "⏳ List ta 5 minute valid — erpor abar /pending dao."
        ]
      }
    ]
  });
}

// --- onReply list registration (one active list per thread+admin) ---

function activeKey(threadID, ownerID) {
  return `${threadID}:${ownerID}`;
}

function registerListReply(sent, event, threads) {
  const store = global.GoatBot?.onReply;
  if (!sent?.messageID || !store) return;
  const key = activeKey(event.threadID, event.senderID);
  const previous = activeLists.get(key);
  if (previous && previous !== sent.messageID) store.delete(previous);
  store.set(sent.messageID, {
    commandName: "pending",
    messageID: sent.messageID,
    author: event.senderID,
    threadID: event.threadID,
    threads,
    at: Date.now()
  });
  activeLists.set(key, sent.messageID);
}

function clearListReply(threadID, ownerID, messageID) {
  const store = global.GoatBot?.onReply;
  const key = activeKey(threadID, ownerID);
  const active = activeLists.get(key);
  if (store) {
    if (messageID) store.delete(messageID);
    if (active && active !== messageID) store.delete(active);
  }
  activeLists.delete(key);
}

async function sendList({ event, message, api, prefix }) {
  const threads = await fetchPendingThreads(api);
  cacheList(event.senderID, threads);
  const sent = await message.reply(formatList(threads, prefix));
  if (threads.length) registerListReply(sent, event, threads);
  else clearListReply(event.threadID, event.senderID);
  return threads;
}

// Reply grammar: "1".."10" → approve; "approve <n>"/"a <n>" →
// approve; "reject <n>"/"r <n>" → reject. Anything else → null
// (unrelated chat on the list message stays silent).
function parseReplyAction(body) {
  const text = String(body || "").trim().toLowerCase();
  let m = text.match(/^(\d{1,2})$/);
  if (m) return { action: "approve", n: parseInt(m[1], 10) };
  m = text.match(/^(?:approve|accept|a)\s+(\d{1,2})$/);
  if (m) return { action: "approve", n: parseInt(m[1], 10) };
  m = text.match(/^(?:reject|decline|r)\s+(\d{1,2})$/);
  if (m) return { action: "reject", n: parseInt(m[1], 10) };
  return null;
}

async function performAction(api, thread, accept) {
  if (!api || typeof api.handleMessageRequest !== "function") {
    const err = new Error("handleMessageRequest unavailable");
    err.zkErrorClass = "unknown";
    throw err;
  }
  await callApi(api.handleMessageRequest, api, [thread.threadID, accept]);
}

function confirmationLine(thread, accept) {
  return accept
    ? simpleBox("Pending", [`Approved: "${thread.name}" ekhon inbox e ache. Bot ekhon oi thread e reply dite parbe.`], "✅")
    : simpleBox("Pending", [`Rejected: "${thread.name}" pending theke soriye deya hoyeche.`], "🚫");
}

async function resolveThread(api, senderID, indexArg) {
  const n = parseInt(indexArg, 10);
  if (!Number.isInteger(n) || n < 1) return { error: simpleBox("Pending", ["Sothik number dao. Example: /pending approve 1"], "❌") };
  let threads = getCachedList(senderID);
  if (!threads) {
    threads = await fetchPendingThreads(api);
    cacheList(senderID, threads);
  }
  const thread = threads[n - 1];
  if (!thread) {
    return { error: simpleBox("Pending", [{ text: `${n} number e kono thread nai (mot ${threads.length} ta). /pending diye list ta abar dekho.`, raw: true }], "❌") };
  }
  return { thread };
}

module.exports = {
  config: {
    name: "pending",
    aliases: ["pend"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Manage pending message requests (bot admin only): list, approve or reject threads waiting in the pending/other folder"
    },
    shortDescription: "Pending message requests (admin)",
    longDescription:
      "List threads waiting in the pending/other folder and approve (move to inbox) or reject them by number — reply to the list with a number to approve, or use approve/reject commands. Bot admin only.",
    category: "owner",
    guide: {
      en:
        "{pn} — pending thread list\n" +
        "List e reply diye number dile approve (reject korte: reject <number>)\n" +
        "{pn} approve <number> — thread ta inbox e nao\n" +
        "{pn} reject <number> — thread ta reject koro"
    }
  },

  onStart: async function ({ event, args, message, api }) {
    const prefix = global.GoatBot?.config?.prefix || "/";
    const sub = (args[0] || "").toLowerCase();

    try {
      if (sub === "approve" || sub === "accept" || sub === "reject" || sub === "decline") {
        const accept = sub === "approve" || sub === "accept";
        const { thread, error } = await resolveThread(api, event.senderID, args[1]);
        if (error) return message.reply(error);
        if (typeof api.handleMessageRequest !== "function") {
          return message.reply(simpleBox("Pending", ["Ei engine e message request handle korar API nai."], "❌"));
        }
        await performAction(api, thread, accept);
        listCache.delete(String(event.senderID));
        clearListReply(event.threadID, event.senderID);
        return message.reply(confirmationLine(thread, accept));
      }

      if (sub && sub !== "list") {
        return message.reply(simpleBox("Usage:", [
          `${prefix}pending — list dekho`,
          `${prefix}pending approve <number>`,
          `${prefix}pending reject <number>`
        ], "❓"));
      }

      await sendList({ event, message, api, prefix });
      return;
    } catch (err) {
      return message.reply(errorLine(err));
    }
  },

  onReply: async function ({ event, message, Reply, api }) {
    const prefix = global.GoatBot?.config?.prefix || "/";
    const parsed = parseReplyAction(event.body);
    if (!parsed) return; // unrelated chat on the list message — stay silent

    const owner = Reply.author;
    if (String(event.senderID) !== String(owner)) {
      return message.reply(simpleBox("Pending", ["Shudhu admin approve korte parbe — jini list ta ber korechen, tini reply dilei hobe."], "⚠️"));
    }

    if (Reply.at && Date.now() - Reply.at > CACHE_TTL_MS) {
      clearListReply(event.threadID, owner, Reply.messageID);
      return message.reply(simpleBox("Pending", [`List ta expire hoye geche. ${prefix}pending diye abar list dao.`], "⏳"));
    }

    const threads = Array.isArray(Reply.threads) && Reply.threads.length
      ? Reply.threads
      : getCachedList(owner);
    if (!threads || !threads.length) {
      clearListReply(event.threadID, owner, Reply.messageID);
      return message.reply(simpleBox("Pending", [`List ta expire hoye geche. ${prefix}pending diye abar list dao.`], "⏳"));
    }

    const thread = threads[parsed.n - 1];
    if (!thread) {
      return message.reply(simpleBox("Pending", [{ text: `${parsed.n} number e kono thread nai (mot ${threads.length} ta). List er number diye reply dao.`, raw: true }], "❌"));
    }

    const accept = parsed.action === "approve";
    try {
      await performAction(api, thread, accept);
    } catch (err) {
      return message.reply(errorLine(err)); // list stays active so the admin can retry
    }

    listCache.delete(String(owner));
    clearListReply(event.threadID, owner, Reply.messageID);
    await message.reply(confirmationLine(thread, accept));

    // Refresh: send the remaining list with a fresh onReply, or say none remain.
    try {
      const remaining = await fetchPendingThreads(api);
      cacheList(owner, remaining);
      if (!remaining.length) {
        return message.reply(simpleBox("Pending", ["Ar kono pending request nai. ✅"], "📥"));
      }
      const sent = await message.reply(formatList(remaining, prefix));
      registerListReply(sent, event, remaining);
    } catch (err) {
      return message.reply(errorLine(err));
    }
  },

  // Exported for tests
  _test: {
    classifyError, threadName, participantCount, formatList,
    cacheList, getCachedList, fetchPendingThreads, listCache,
    parseReplyAction, registerListReply, clearListReply, activeLists
  }
};
