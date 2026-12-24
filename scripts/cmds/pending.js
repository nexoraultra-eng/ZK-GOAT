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
//  legacy fb-chat-api and on the former nx engine (normalised by zkEngine).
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

// `${threadID}:${ownerID}` -> { messageID, threads, at, owner }
// v3.4.5: the entry itself (not just the onReply store) is
// the source of truth, so a plain number in the same thread
// approves even when reply metadata is missing/mismatched
// (live 2026-12-22 19:21: reply number did nothing — the
// ack messageID key never matched the reply target).
const activeLists = new Map();

// Event ids already handled by onChat/onReply for one list
// action — handlerAction fires both for the same event.
const processedEvents = new Set();

// threadIDs approved/rejected this session -> handledAt.
// Live 2026-12-24: approve acked, then the refresh list
// showed the same group again — getThreadList rides a
// 10-minute engine cache, so the "fresh" fetch returned
// the pre-approve copy. Handled ids are filtered from
// every list for 30 min; the engine cache is also
// invalidated before each fetch (below) so a genuinely
// still-pending thread is logged, not silently hidden
// forever.
const HANDLED_TTL_MS = 30 * 60 * 1000;
const handledThreads = new Map();

function markHandled(threadID) {
  handledThreads.set(String(threadID), Date.now());
  for (const [id, at] of handledThreads) {
    if (Date.now() - at > HANDLED_TTL_MS) handledThreads.delete(id);
  }
}

function isHandled(threadID) {
  const at = handledThreads.get(String(threadID));
  if (!at) return false;
  if (Date.now() - at > HANDLED_TTL_MS) {
    handledThreads.delete(String(threadID));
    return false;
  }
  return true;
}
// List messageIDs already claimed — onReply fallback must
// not re-execute a list onChat just consumed.
const claimedListIDs = new Set();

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
    auth: "Possible Facebook session problem — check with /guard.",
    checkpoint: "Facebook checkpoint — log in to the bot account and verify.",
    network: "Network problem — try again in a bit.",
    "rate-limit": "Facebook rate limit — try again later.",
    unknown: "Try again; if it keeps happening, restart the bot."
  };
  return simpleBox("Pending", [`Failed [${cls}]. ${hints[cls] || hints.unknown}`], "❌");
}

// Server-side error log (chat reply stays simple). Live
// 2026-12-23: approve failed [unknown] with nothing in the
// Render logs, so the cause was invisible. Log class, FB
// error code and a scrubbed message — never secrets.
function logPendingError(err, action, threadID) {
  const cls = classifyError(err);
  const code = (err && (err.code || err.errorCode)) || "";
  let msg = String((err && (err.error || err.message)) || err || "");
  msg = msg
    .replace(/[A-Za-z0-9_\-]{32,}/g, "<redacted>")
    .replace(/\s+/g, " ")
    .slice(0, 300);
  console.error(
    `[ZK Pending] ${action || "action"} failed class=${cls}` +
    (code ? ` code=${code}` : "") +
    (threadID ? ` thread=${threadID}` : "") +
    ` msg=${msg}`
  );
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
  // Bypass the engine's 10-min thread-list cache: pending
  // must reflect approve/reject immediately.
  if (typeof api.invalidateThreadListCache === "function") {
    try { api.invalidateThreadListCache(); } catch (_) {}
  }
  const threads = await callApi(api.getThreadList, api, [50, null, ["PENDING", "OTHER"]]);
  const list = Array.isArray(threads) ? threads : [];
  for (const t of list) {
    if (t && t.threadID != null && isHandled(t.threadID)) {
      console.error(`[ZK Pending] handled thread still in pending fetch thread=${t.threadID} (filtered)`);
    }
  }
  return list
    .filter((t) => t && t.threadID != null && !isHandled(t.threadID))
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
    return simpleBox("Pending", ["Pending folder is empty — no message requests. ✅"], "📥");
  }
  return zkBox({
    title: `Pending message requests (${threads.length})`,
    icon: "📥",
    sections: [
      {
        lines: threads.map((t, i) => `${i + 1}. ${t.name} — ${t.count} members [${t.folder}]`)
      },
      {
        lines: [
          { text: "💬 Reply with a number to approve (to reject: reject <number>)", raw: true },
          { text: `✅ Direct: ${prefix}pending approve <number>`, raw: true },
          { text: `🚫 Direct: ${prefix}pending reject <number>`, raw: true },
          "⏳ This list is valid for 5 minutes — run /pending again after that."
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
  if (!sent?.messageID) return;
  // v3.4.5: always a string key — ack ids can be numeric
  // while the incoming reply target is always a string.
  const messageID = String(sent.messageID);
  const key = activeKey(event.threadID, event.senderID);
  const previous = activeLists.get(key);
  if (store && previous && previous.messageID !== messageID) store.delete(previous.messageID);
  const entry = {
    messageID,
    threads,
    at: Date.now(),
    owner: String(event.senderID)
  };
  activeLists.set(key, entry);
  if (store) {
    store.set(messageID, {
      commandName: "pending",
      messageID,
      author: event.senderID,
      threadID: event.threadID,
      threads,
      at: entry.at
    });
  }
}

function clearListReply(threadID, ownerID, messageID) {
  const store = global.GoatBot?.onReply;
  const key = activeKey(threadID, ownerID);
  const active = activeLists.get(key);
  if (store) {
    if (messageID) store.delete(String(messageID));
    if (active && active.messageID !== String(messageID)) store.delete(active.messageID);
  }
  activeLists.delete(key);
}

// Synchronously claim the active list for thread+admin.
// First caller (onChat plain number or onReply) wins; the
// second sees no entry and stays silent — no double approve.
// Returns { entry } | { expired: true } | null.
function claimActiveList(threadID, ownerID) {
  const key = activeKey(threadID, ownerID);
  const entry = activeLists.get(key);
  if (!entry) return null;
  activeLists.delete(key);
  claimedListIDs.add(entry.messageID);
  if (claimedListIDs.size > 200) claimedListIDs.clear();
  const store = global.GoatBot?.onReply;
  if (store) store.delete(entry.messageID);
  if (entry.at && Date.now() - entry.at > CACHE_TTL_MS) return { expired: true };
  return { entry };
}

function restoreActiveList(threadID, ownerID, entry) {
  if (!entry) return;
  activeLists.set(activeKey(threadID, ownerID), entry);
  const store = global.GoatBot?.onReply;
  if (store) {
    store.set(entry.messageID, {
      commandName: "pending",
      messageID: entry.messageID,
      author: ownerID,
      threadID,
      threads: entry.threads,
      at: entry.at
    });
  }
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

async function stillPending(api, threadID) {
  // Force-fresh: the 1/min invalidate rate-limit made verify
  // read the pre-approve cached list, so moved=false always
  // (live 2026-12-24 19:21, 4 attempts). Verify must bypass.
  if (typeof api.invalidateThreadListCache === "function") {
    try { api.invalidateThreadListCache(true); } catch (_) {}
  }
  const threads = await callApi(api.getThreadList, api, [50, null, ["PENDING", "OTHER"]]);
  const list = Array.isArray(threads) ? threads : [];
  return list.some((t) => t && String(t.threadID) === String(threadID));
}

async function performAction(api, thread, accept) {
  if (!api || typeof api.handleMessageRequest !== "function") {
    const err = new Error("handleMessageRequest unavailable");
    err.zkErrorClass = "unknown";
    throw err;
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const verify = async (via) => {
    await wait(1500); // server move is not instant
    let moved = false;
    try { moved = !(await stillPending(api, thread.threadID)); } catch (_) { moved = false; }
    console.error(`[ZK Pending] verify thread=${thread.threadID} accept=${accept} moved=${moved} via=${via}`);
    return moved;
  };
  await callApi(api.handleMessageRequest, api, [thread.threadID, accept]);
  let moved = await verify("ls");
  if (!moved) {
    await callApi((tid, acc, cb) => api.handleMessageRequest(tid, acc, cb, { forceMercury: true }), api, [thread.threadID, accept]);
    moved = await verify("mercury");
  }
  if (!moved) {
    // Last try LS again (correct queue/payload now); some
    // group requests need the folder move first.
    await callApi(api.handleMessageRequest, api, [thread.threadID, accept]);
    moved = await verify("ls2");
  }
  if (!moved) {
    const err = new Error("thread still in pending after accept");
    err.zkErrorClass = "unknown";
    throw err;
  }
}

// Neoaz fork system (user order 2026-12-24): after approve,
// the bot must speak in the target GC itself — Approved +
// prefix + help — and set its group nickname. Without this
// the admin saw "Approved" but the other GC stayed silent,
// so it looked unapproved. Non-fatal: log, never fake.
async function notifyApproved(api, thread, prefix) {
  const p = prefix || global.GoatBot?.config?.prefix || "_";
  const nick = global.GoatBot?.config?.nickNameBot || "ZK Bot💀";
  if (typeof api.sendMessage === "function") {
    try {
      await callApi(api.sendMessage, api, [
        `• Group Approved ✅\n• Prefix: ${p}\n• Type ${p}help to see all available commands.`,
        thread.threadID
      ]);
      console.error(`[ZK Pending] approved message sent thread=${thread.threadID}`);
    } catch (err) {
      logPendingError(err, "notify-approved", thread.threadID);
    }
  }
  if (typeof api.changeNickname === "function" && typeof api.getCurrentUserID === "function") {
    try {
      await callApi(api.changeNickname, api, [nick, thread.threadID, api.getCurrentUserID()]);
    } catch (err) {
      logPendingError(err, "nickname", thread.threadID);
    }
  }
}

function confirmationLine(thread, accept) {
  return accept
    ? simpleBox("Pending", [`Approved: "${thread.name}" is now in the inbox. The bot can now reply in that thread.`], "✅")
    : simpleBox("Pending", [`Rejected: "${thread.name}" has been removed from pending.`], "🚫");
}

async function resolveThread(api, senderID, indexArg) {
  const n = parseInt(indexArg, 10);
  if (!Number.isInteger(n) || n < 1) return { error: simpleBox("Pending", ["Enter a valid number. Example: /pending approve 1"], "❌") };
  let threads = getCachedList(senderID);
  if (!threads) {
    threads = await fetchPendingThreads(api);
    cacheList(senderID, threads);
  }
  const thread = threads[n - 1];
  if (!thread) {
    return { error: simpleBox("Pending", [{ text: `No thread at number ${n} (total ${threads.length}). Run /pending to see the list again.`, raw: true }], "❌") };
  }
  return { thread };
}

module.exports = {
  config: {
    name: "pending",
    aliases: ["pend"],
    version: "1.4",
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
        "Reply to the list with a number to approve (to reject: reject <number>)\n" +
        "{pn} approve <number> — move the thread to the inbox\n" +
        "{pn} reject <number> — reject the thread"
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
          return message.reply(simpleBox("Pending", ["This engine has no API to handle message requests."], "❌"));
        }
        await performAction(api, thread, accept);
        markHandled(thread.threadID);
        if (accept) await notifyApproved(api, thread, prefix);
        listCache.delete(String(event.senderID));
        clearListReply(event.threadID, event.senderID);
        return message.reply(confirmationLine(thread, accept));
      }

      if (sub && sub !== "list") {
        return message.reply(simpleBox("Usage:", [
          `${prefix}pending — show the list`,
          `${prefix}pending approve <number>`,
          `${prefix}pending reject <number>`
        ], "❓"));
      }

      await sendList({ event, message, api, prefix });
      return;
    } catch (err) {
      logPendingError(err, sub || "list", event.threadID);
      return message.reply(errorLine(err));
    }
  },

  // Shared approve/reject execution for onReply + onChat.
  // `entry` was already claimed synchronously by the caller.
  _executeListAction: async function ({ event, message, api, parsed, entry }) {
    const prefix = global.GoatBot?.config?.prefix || "/";
    const owner = entry.owner || event.senderID;
    const threads = Array.isArray(entry.threads) && entry.threads.length
      ? entry.threads
      : getCachedList(owner);
    if (!threads || !threads.length) {
      return message.reply(simpleBox("Pending", [`This list has expired. Run ${prefix}pending to get a new list.`], "⏳"));
    }
    const thread = threads[parsed.n - 1];
    if (!thread) {
      restoreActiveList(event.threadID, owner, entry);
      return message.reply(simpleBox("Pending", [{ text: `No thread at number ${parsed.n} (total ${threads.length}). Reply with a number from the list.`, raw: true }], "❌"));
    }
    const accept = parsed.action === "approve";
    try {
      await performAction(api, thread, accept);
    } catch (err) {
      logPendingError(err, parsed.action, thread.threadID);
      restoreActiveList(event.threadID, owner, entry); // retry stays possible
      return message.reply(errorLine(err));
    }
    markHandled(thread.threadID);
    if (accept) await notifyApproved(api, thread, prefix);
    listCache.delete(String(owner));
    // Edit the old list in place so the stale list (with
    // the approved group still on it) does not stay in chat.
    if (entry.messageID && typeof api.editMessage === "function") {
      try {
        await callApi(api.editMessage, api, [
          accept ? `✅ Approved: ${thread.name}` : `🚫 Rejected: ${thread.name}`,
          entry.messageID
        ]);
      } catch (_) { /* edit is cosmetic; confirmation follows */ }
    }
    await message.reply(confirmationLine(thread, accept));
    // Refresh: send the remaining list with a fresh registration.
    try {
      const remaining = await fetchPendingThreads(api);
      cacheList(owner, remaining);
      if (!remaining.length) {
        return message.reply(simpleBox("Pending", ["No more pending requests. ✅"], "📥"));
      }
      const sent = await message.reply(formatList(remaining, prefix));
      registerListReply(sent, event, remaining);
    } catch (err) {
      logPendingError(err, "refresh", event.threadID);
      return message.reply(errorLine(err));
    }
  },

  onReply: async function ({ event, message, Reply, api }) {
    const prefix = global.GoatBot?.config?.prefix || "/";
    const parsed = parseReplyAction(event.body);
    if (!parsed) return; // unrelated chat on the list message — stay silent
    const owner = Reply.author;
    if (String(event.senderID) !== String(owner)) {
      return message.reply(simpleBox("Pending", ["Only an admin can approve — the admin who opened the list must reply."], "⚠️"));
    }
    // Claim synchronously: if onChat already took this list
    // for the same event, stay silent (no double approve).
    const claim = claimActiveList(event.threadID, owner);
    if (claim && claim.expired) {
      return message.reply(simpleBox("Pending", [`This list has expired. Run ${prefix}pending to get a new list.`], "⏳"));
    }
    if (claim && claim.entry) {
      return this._executeListAction({ event, message, api, parsed, entry: claim.entry });
    }
    // No active entry: either onChat already handled this
    // event, or the entry was lost while the onReply
    // registration survived. Dedupe by event id, then fall
    // back to the Reply payload once.
    if (Reply.messageID && claimedListIDs.has(String(Reply.messageID))) return;
    const eventKey = event.messageID ? String(event.messageID) : null;
    if (eventKey && processedEvents.has(eventKey)) return;
    if (Reply.at && Date.now() - Reply.at > CACHE_TTL_MS) {
      return message.reply(simpleBox("Pending", [`This list has expired. Run ${prefix}pending to get a new list.`], "⏳"));
    }
    if (eventKey) {
      processedEvents.add(eventKey);
      if (processedEvents.size > 200) processedEvents.clear();
    }
    return this._executeListAction({
      event, message, api, parsed,
      entry: { messageID: String(Reply.messageID || ""), threads: Reply.threads, at: Reply.at, owner: String(owner) }
    });
  },

  // v3.4.5 plain-number fallback: admin sends just "1" (or
  // "reject 2") in the same thread within 5 minutes of the
  // list — approve even if reply metadata never arrives.
  // Handler gates onChat at role 2; the active-list key
  // additionally binds thread + the admin who opened it.
  onChat: async function ({ event, message, api, role }) {
    const parsed = parseReplyAction(event.body);
    if (!parsed) return;
    if (role != null && Number(role) < 2) return;
    const claim = claimActiveList(event.threadID, event.senderID);
    if (!claim) return; // no active list here — normal chat
    if (event.messageID) {
      processedEvents.add(String(event.messageID));
      if (processedEvents.size > 200) processedEvents.clear();
    }
    if (claim.expired) {
      const prefix = global.GoatBot?.config?.prefix || "/";
      return message.reply(simpleBox("Pending", [`This list has expired. Run ${prefix}pending to get a new list.`], "⏳"));
    }
    return this._executeListAction({ event, message, api, parsed, entry: claim.entry });
  },

  // Exported for tests
  _test: {
    classifyError, logPendingError, threadName, participantCount, formatList,
    cacheList, getCachedList, fetchPendingThreads, listCache,
    parseReplyAction, registerListReply, clearListReply, activeLists, claimActiveList,
    markHandled, isHandled, handledThreads, performAction, stillPending, notifyApproved
  }
};
