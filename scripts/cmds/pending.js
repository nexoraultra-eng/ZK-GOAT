// ============================================
//  PENDING.JS — message-request (pending folder) manager
//  Author : ZK Zihad
//  Place  : scripts/cmds/pending.js
//
//  Bot admin only (role 2, same as guard).
//    {p}pending             → list pending/other-folder threads
//    {p}pending approve <n> → move thread #n to inbox
//    {p}pending reject <n>  → move thread #n back to other/spam
//
//  Uses api.getThreadList(limit, null, ["PENDING","OTHER"]) and
//  api.handleMessageRequest(threadID, accept). Both exist on the
//  legacy fb-chat-api and on fca-nx (normalised by zkEngine).
//  The last list is cached per sender (5 min TTL) so the number
//  in approve/reject resolves to the thread the admin saw.
// ============================================

const LIST_LIMIT = 10;
const CACHE_TTL_MS = 5 * 60 * 1000;

// senderID -> { at: number, threads: [{ threadID, name, count, folder }] }
const listCache = new Map();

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
  return `❌ Kaj ta holo na [${cls}]. ${hints[cls] || hints.unknown}`;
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
    return "📥 Pending folder faka — kono message request nai. ✅";
  }
  const lines = [
    `📥 Pending message requests (${threads.length})`,
    "━━━━━━━━━━━━━━━━━━━━"
  ];
  threads.forEach((t, i) => {
    lines.push(`${i + 1}. ${t.name} — ${t.count} jon [${t.folder}]`);
  });
  lines.push(
    "━━━━━━━━━━━━━━━━━━━━",
    `✅ Approve: ${prefix}pending approve <number>`,
    `🚫 Reject: ${prefix}pending reject <number>`,
    "⏳ List ta 5 minute valid — erpor abar /pending dao."
  );
  return lines.join("\n");
}

async function resolveThread(api, senderID, indexArg) {
  const n = parseInt(indexArg, 10);
  if (!Number.isInteger(n) || n < 1) return { error: "❌ Sothik number dao. Example: /pending approve 1" };
  let threads = getCachedList(senderID);
  if (!threads) {
    threads = await fetchPendingThreads(api);
    cacheList(senderID, threads);
  }
  const thread = threads[n - 1];
  if (!thread) {
    return { error: `❌ ${n} number e kono thread nai (mot ${threads.length} ta). /pending diye list ta abar dekho.` };
  }
  return { thread };
}

module.exports = {
  config: {
    name: "pending",
    aliases: ["pend"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Manage pending message requests (bot admin only): list, approve or reject threads waiting in the pending/other folder"
    },
    shortDescription: "Pending message requests (admin)",
    longDescription:
      "List threads waiting in the pending/other folder and approve (move to inbox) or reject them by number. Bot admin only.",
    category: "owner",
    guide: {
      en:
        "{pn} — pending thread list\n" +
        "{pn} approve <number> — thread ta inbox e nao\n" +
        "{pn} reject <number> — thread ta reject koro"
    }
  },

  onStart: async function ({ event, args, message, api }) {
    const prefix = global.GoatBot?.config?.prefix || "/";
    const sub = (args[0] || "").toLowerCase();

    try {
      if (sub === "approve" || sub === "accept") {
        const { thread, error } = await resolveThread(api, event.senderID, args[1]);
        if (error) return message.reply(error);
        if (typeof api.handleMessageRequest !== "function") {
          return message.reply("❌ Ei engine e message request handle korar API nai.");
        }
        await callApi(api.handleMessageRequest, api, [thread.threadID, true]);
        listCache.delete(String(event.senderID));
        return message.reply(`✅ Approved: "${thread.name}" ekhon inbox e ache. Bot ekhon oi thread e reply dite parbe.`);
      }

      if (sub === "reject" || sub === "decline") {
        const { thread, error } = await resolveThread(api, event.senderID, args[1]);
        if (error) return message.reply(error);
        if (typeof api.handleMessageRequest !== "function") {
          return message.reply("❌ Ei engine e message request handle korar API nai.");
        }
        await callApi(api.handleMessageRequest, api, [thread.threadID, false]);
        listCache.delete(String(event.senderID));
        return message.reply(`🚫 Rejected: "${thread.name}" pending theke soriye deya hoyeche.`);
      }

      if (sub && sub !== "list") {
        return message.reply(
          "❓ Usage:\n" +
          `${prefix}pending — list dekho\n` +
          `${prefix}pending approve <number>\n` +
          `${prefix}pending reject <number>`
        );
      }

      const threads = await fetchPendingThreads(api);
      cacheList(event.senderID, threads);
      return message.reply(formatList(threads, prefix));
    } catch (err) {
      return message.reply(errorLine(err));
    }
  },

  // Exported for tests
  _test: { classifyError, threadName, participantCount, formatList, cacheList, getCachedList, fetchPendingThreads, listCache }
};
