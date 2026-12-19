"use strict";

// ============================================
//  EFFECT.JS — Messenger text effects
//  Author : ZK Zihad
//  Place  : scripts/cmds/effect.js
//
//  Sends a message with a native Messenger text
//  effect (love, giftwrap, celebration, fire —
//  the captured power-up ids 1-4 — plus magic and
//  seasonal candidates that degrade to a verified
//  effect when Facebook rejects them).
//
//  _effect lists the effects; reply with a number,
//  then send the text — the next message from the
//  same user in the same chat gets the effect
//  (60-second, author-locked session).
//  _effect <name> <text> sends directly.
//
//  Sends ride the engine's native text-effect path
//  (api.sendMessage effect fields, normalized by
//  zkEngine on nx/zk/legacy) and are fetch-back
//  verified against thread history where the
//  engine supports it; a confirmed-invisible send
//  falls back to plain text plus a short error
//  line, so the command never ends silent.
// ============================================

const { simpleBox } = require("./assets/zkBox.js");
const {
  EFFECT_CATALOG,
  resolveEffect,
  classifyError,
  fireReaction,
  typingDelay
} = require("./assets/zkFca.js");

const LIST_TTL_MS = 5 * 60 * 1000;
const TEXT_TTL_MS = 60 * 1000;
const MAX_TEXT_LEN = 1000;
const VERIFY_TIMEOUT_MS = 6000;
const VERIFY_ATTEMPTS = 2;
const VERIFY_GAP_MS = 1200;

const INVALID_CHOICE_TEXT = "Invalid choice";
const SEND_TEXT_PROMPT = "Send the text";
const EXPIRED_LIST_TEXT = "This list has expired — send _effect again.";
const EXPIRED_TEXT_TEXT = "Effect session expired — send _effect again.";
const FALLBACK_LINE = "Effect did not show — sent as plain text.";

// User-facing display names (canonical catalog name
// stays the wire name; gift_wrap reads as giftwrap).
const DISPLAY_NAMES = {
  gift_wrap: "giftwrap",
  nom_nom_dash: "nomnom",
  new_years: "newyears",
  valentines_day: "valentines",
  anti_valentines: "antivalentines"
};

// Extra spellings users actually type (the catalog
// resolver already covers hearts/gift/confetti/...).
const EXTRA_ALIASES = {
  giftwrap: "gift_wrap",
  gift_wrap: "gift_wrap",
  wrapped: "gift_wrap",
  nomnomdash: "nom_nom_dash",
  newyears: "new_years",
  valentines: "valentines_day",
  antivalentines: "anti_valentines"
};

function effectList() {
  return EFFECT_CATALOG.map((entry, i) => ({
    number: i + 1,
    name: entry.name,
    display: DISPLAY_NAMES[entry.name] || entry.name,
    id: entry.id || entry.fallbackId,
    fallbackId: entry.fallbackId,
    kind: entry.kind,
    verified: entry.verified,
    emoji: entry.emoji,
    label: entry.label
  }));
}

function normalizeKey(value) {
  return String(value == null ? "" : value)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

// Resolve a typed name/alias/number to a list entry.
function resolveChoice(raw, effects) {
  const list = effects || effectList();
  if (raw == null) return null;
  const key = normalizeKey(raw);
  if (!key) return null;
  if (/^\d+$/.test(key)) {
    const byNumber = list[Number(key) - 1];
    if (byNumber) return byNumber;
    const byId = list.find((e) => String(e.id) === key);
    if (byId) return byId;
    return null;
  }
  const direct =
    list.find((e) => e.name === key || e.display === key) || null;
  if (direct) return direct;
  const extra = EXTRA_ALIASES[key] || EXTRA_ALIASES[key.replace(/_/g, "")];
  if (extra) return list.find((e) => e.name === extra) || null;
  try {
    const resolved = resolveEffect(raw);
    if (resolved) return list.find((e) => e.name === resolved.name) || null;
  } catch (_) {
    /* resolver is best-effort */
  }
  return null;
}

function listBox(effects) {
  const lines = effects.map(
    (e) => `${e.number}. ${e.emoji} ${e.display} — ${e.label}`
  );
  lines.push("Reply with a number, then send the text.");
  lines.push("Direct: _effect love hello");
  return simpleBox("Text Effects", lines, "✨");
}

function promptBox(effect) {
  return simpleBox("Text Effects", [
    `${SEND_TEXT_PROMPT} for ${effect.emoji} ${effect.display}.`,
    "Your next message in this chat gets the effect (60s).",
    "Send cancel to stop."
  ], "✨");
}

function unknownBox(requested, effects) {
  return simpleBox("Text Effects", [
    `Unknown effect "${requested}".`,
    `Use: ${effects.map((e) => e.display).join(", ")}`,
    "Or send _effect to see the list."
  ], "❌");
}

// args: [] -> list; ["love", "hello", ...] -> direct send;
// ["2", "hi"] -> direct by number; ["love"] -> prompt.
function parseEffectArgs(args, effects) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  if (!list.length) return { mode: "list" };
  const effect = resolveChoice(list[0], effects);
  if (!effect) return { mode: "invalid", requested: list[0] };
  const text = list.slice(1).join(" ").trim();
  if (!text) return { mode: "prompt", effect };
  return { mode: "send", effect, text };
}

function elog(line) {
  try {
    console.log(`[ZK Effect] ${line}`);
  } catch (_) {
    /* logging must never break a send */
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() =>
    clearTimeout(timer)
  );
}

function errorTextFor(err) {
  const classified = classifyError(err || {});
  const cls = (err && err.zkErrorClass) || classified.class;
  if (cls === "auth" || cls === "checkpoint")
    return "Bot session problem. Try again later.";
  if (cls === "rate-limit")
    return "Facebook is rate limiting right now. Try again in a few minutes.";
  if (cls === "validation" && err && err.message) return String(err.message);
  return "Could not send the effect. Try again in a bit.";
}

function fallbackHelps(err) {
  const classified = classifyError(err || {});
  const cls = (err && err.zkErrorClass) || classified.class;
  return cls !== "auth" && cls !== "checkpoint" && cls !== "rate-limit";
}

// ---------- fetch-back verification ----------

// getThreadHistory is promise-style through the engine
// adapters; tolerate callback-style engines too.
async function callHistory(api, threadID) {
  const fn = api.getThreadHistory;
  const direct = fn.call(api, String(threadID), 15, null);
  if (direct && typeof direct.then === "function") return direct;
  if (Array.isArray(direct)) return direct;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, history) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(history);
    };
    try {
      const maybe = fn.call(api, String(threadID), 15, null, done);
      if (maybe && typeof maybe.then === "function")
        maybe.then((h) => done(null, h), done);
    } catch (err) {
      done(err);
    }
  });
}

// true = our message is in the thread, false = confirmed
// absent after retries, null = verification unavailable
// (no history API / fetch failed — trust the send ack).
async function verifyTextVisible(api, threadID, messageID, expectedBody, opts = {}) {
  if (!api || typeof api.getThreadHistory !== "function" || !messageID)
    return null;
  const attempts = opts.attempts || VERIFY_ATTEMPTS;
  const gapMs = opts.gapMs != null ? opts.gapMs : VERIFY_GAP_MS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0 && gapMs > 0)
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    let history;
    try {
      history = await withTimeout(
        callHistory(api, threadID),
        VERIFY_TIMEOUT_MS,
        "Effect verify"
      );
    } catch (err) {
      elog(
        `verify unavailable reason=${String((err && err.message) || err).slice(0, 80)}`
      );
      return null;
    }
    if (!Array.isArray(history)) return null;
    const mine = history.find(
      (m) => m && String(m.messageID) === String(messageID)
    );
    if (mine) {
      const bodyOk =
        !expectedBody ||
        mine.body == null ||
        String(mine.body).trim() === String(expectedBody).trim();
      elog(`verify=visible messageID=${messageID} bodyMatch=${bodyOk ? "yes" : "no"}`);
      return true;
    }
    elog(`verify=not-visible attempt=${attempt + 1} messageID=${messageID}`);
  }
  return false;
}

// ---------- send path ----------

async function sendEffectText({ api, message, event, effect, text }, deps = {}) {
  const verify = deps.verifyTextVisible || verifyTextVisible;
  fireReaction(message, api, event, "⏳");
  if (api && event && event.threadID)
    await typingDelay(api, event.threadID, String(text || "").length);

  const form = {
    body: text,
    effect: effect.name,
    text_effect_id: effect.id,
    text_effect_ids: [effect.id]
  };

  let result;
  try {
    result = await message.reply(form);
  } catch (err) {
    elog(
      `send FAIL effect=${effect.name} reason=${String((err && err.message) || err).slice(0, 80)}`
    );
    if (!fallbackHelps(err)) {
      fireReaction(message, api, event, "❌");
      await message
        .reply(simpleBox("Text Effects", [errorTextFor(err)], "❌"))
        .catch(() => {});
      return { via: "error" };
    }
    return sendPlainFallback({ api, message, event, effect, text });
  }

  const messageID = result && result.messageID;
  const verdict = await verify(api, event.threadID, messageID, text);
  if (verdict === false) {
    elog(`send invisible effect=${effect.name} messageID=${messageID || "none"}`);
    return sendPlainFallback({ api, message, event, effect, text });
  }
  elog(
    `send ok effect=${effect.name} id=${effect.id} verify=${verdict === true ? "visible" : "unavailable"} messageID=${messageID || "none"}`
  );
  fireReaction(message, api, event, "✅");
  return { via: "effect", verified: verdict === true, messageID };
}

async function sendPlainFallback({ api, message, event, effect, text }) {
  try {
    await message.reply(text);
  } catch (plainErr) {
    elog(
      `plain fallback FAIL effect=${effect.name} reason=${String((plainErr && plainErr.message) || plainErr).slice(0, 80)}`
    );
    fireReaction(message, api, event, "❌");
    await message
      .reply(simpleBox("Text Effects", [errorTextFor(plainErr)], "❌"))
      .catch(() => {});
    return { via: "error" };
  }
  elog(`send via=plain-fallback effect=${effect.name}`);
  fireReaction(message, api, event, "❌");
  await message
    .reply(simpleBox("Text Effects", [FALLBACK_LINE], "❌"))
    .catch(() => {});
  return { via: "plain-fallback" };
}

// ---------- pending-text sessions ----------

// Keyed by `${threadID}:${senderID}` — author-locked by
// construction: another user's message can never match.
const pendingText = new Map();
const processedMessages = new Map(); // messageID -> ts (onChat/onReply dedupe)
let sessionSeq = 0;

function sessionKey(threadID, senderID) {
  return `${String(threadID || "")}:${String(senderID || "")}`;
}

function pruneProcessed(now) {
  if (processedMessages.size <= 200) return;
  for (const [id, ts] of processedMessages) {
    if (now - ts >= 60 * 1000) processedMessages.delete(id);
  }
}

function markProcessed(messageID, now = Date.now()) {
  if (!messageID) return false;
  const id = String(messageID);
  if (processedMessages.has(id)) return true;
  processedMessages.set(id, now);
  pruneProcessed(now);
  return false;
}

function startTextSession(event, effect, now = Date.now()) {
  sessionSeq += 1;
  const session = {
    id: sessionSeq,
    effectName: effect.name,
    author: String(event.senderID || ""),
    threadID: String(event.threadID || ""),
    at: now,
    expiresAt: now + TEXT_TTL_MS
  };
  pendingText.set(sessionKey(session.threadID, session.author), session);
  return session;
}

// Atomically take the pending session for this author.
// Returns { session } on a live hit, { expired: true }
// when a stale session was dropped, or {} for no session.
function takeTextSession(event, now = Date.now()) {
  const key = sessionKey(event.threadID, event.senderID);
  const session = pendingText.get(key);
  if (!session) return {};
  pendingText.delete(key);
  if (now > session.expiresAt) return { expired: true, session };
  return { session };
}

function registerReply(messageID, data) {
  const store = global.GoatBot && global.GoatBot.onReply;
  if (!messageID || !store) return;
  store.set(messageID, { commandName: "effect", messageID, ...data });
}

async function promptForText({ message, event, effect }) {
  const session = startTextSession(event, effect);
  const sent = await message.reply(promptBox(effect));
  registerReply(sent && sent.messageID, {
    stage: "text",
    sessionId: session.id,
    effectName: effect.name,
    author: event.senderID,
    threadID: event.threadID,
    at: session.at,
    expiresAt: session.expiresAt
  });
  return session;
}

async function consumeText({ api, message, event, effect, text }) {
  const body = String(text || "").trim();
  if (!body) return;
  if (body.toLowerCase() === "cancel") {
    await message.reply(simpleBox("Text Effects", ["Cancelled."], "⭕")).catch(() => {});
    return;
  }
  if (body.length > MAX_TEXT_LEN) {
    await message
      .reply(
        simpleBox(
          "Text Effects",
          [`Text too long (max ${MAX_TEXT_LEN} characters). Send _effect again.`],
          "❌"
        )
      )
      .catch(() => {});
    return;
  }
  await sendEffectText({ api, message, event, effect, text: body });
}

function botIDOf(api) {
  try {
    return api && typeof api.getCurrentUserID === "function"
      ? String(api.getCurrentUserID() || "")
      : "";
  } catch (_) {
    return "";
  }
}

module.exports = {
  config: {
    name: "effect",
    aliases: ["fx", "texteffect"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Send a message with a Messenger text effect"
    },
    shortDescription: "Messenger text effects",
    longDescription:
      "Send a message with a native Messenger text effect (love, giftwrap, celebration, fire, magic and seasonal effects). _effect lists the effects; reply with a number, then send the text. Or send directly: _effect love hello.",
    category: "fun",
    guide: {
      en: "{pn} — list effects (reply with a number, then send the text)\n{pn} <effect> <text> — send text with an effect\nEffects: love, giftwrap, celebration, fire, magic, halloween, nomnom, newyears, valentines, antivalentines"
    }
  },

  langs: {
    en: {
      invalidChoice: INVALID_CHOICE_TEXT,
      sendText: SEND_TEXT_PROMPT
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const effects = effectList();
    const parsed = parseEffectArgs(args, effects);
    if (parsed.mode === "list") {
      const sent = await message.reply(listBox(effects));
      registerReply(sent && sent.messageID, {
        stage: "choose",
        author: event.senderID,
        threadID: event.threadID,
        at: Date.now()
      });
      return;
    }
    if (parsed.mode === "invalid") {
      return message.reply(unknownBox(parsed.requested, effects));
    }
    if (parsed.mode === "prompt") {
      await promptForText({ message, event, effect: parsed.effect });
      return;
    }
    await consumeText({
      api,
      message,
      event,
      effect: parsed.effect,
      text: parsed.text
    });
  },

  onReply: async function ({ event, message, Reply, api }) {
    if (!Reply) return;
    // Author-locked: only the user who started the flow
    // can drive it; everyone else is ignored silently.
    if (Reply.author != null && String(event.senderID) !== String(Reply.author))
      return;
    const effects = effectList();

    if (Reply.stage === "text") {
      // The plain-message path (onChat) may have already
      // consumed this session — the session id decides.
      const key = sessionKey(event.threadID, event.senderID);
      const live = pendingText.get(key);
      if (!live || live.id !== Reply.sessionId) return;
      if (markProcessed(event.messageID)) return;
      const taken = takeTextSession(event);
      if (taken.expired) {
        return message.reply(simpleBox("Text Effects", [EXPIRED_TEXT_TEXT], "⏳"));
      }
      const effect = resolveChoice(Reply.effectName, effects);
      if (!effect) return;
      await consumeText({ api, message, event, effect, text: event.body });
      return;
    }

    // stage "choose": number (or effect name) reply.
    const at = Reply.at || 0;
    if (at && Date.now() - at > LIST_TTL_MS) {
      return message.reply(simpleBox("Text Effects", [EXPIRED_LIST_TEXT], "⏳"));
    }
    const choice = resolveChoice(String(event.body || "").trim(), effects);
    if (!choice) {
      return message.reply(simpleBox("Text Effects", [INVALID_CHOICE_TEXT], "❌"));
    }
    await promptForText({ message, event, effect: choice });
  },

  onChat: async function ({ event, message, api, isUserCallCommand }) {
    if (!event || !event.body) return;
    const botID = botIDOf(api);
    if (botID && String(event.senderID) === botID) return;
    const key = sessionKey(event.threadID, event.senderID);
    if (!pendingText.has(key)) return;
    // A fresh command call abandons the pending session
    // instead of becoming effect text.
    if (isUserCallCommand) {
      pendingText.delete(key);
      return;
    }
    if (markProcessed(event.messageID)) return;
    const taken = takeTextSession(event);
    if (!taken.session || taken.expired) return; // expired: stay silent, it is just chat now
    const effect = resolveChoice(taken.session.effectName, effectList());
    if (!effect) return;
    const text = event.body;
    return async () => {
      await consumeText({ api, message, event, effect, text });
    };
  },

  // Exported for tests
  _test: {
    effectList,
    resolveChoice,
    parseEffectArgs,
    listBox,
    promptBox,
    unknownBox,
    errorTextFor,
    fallbackHelps,
    verifyTextVisible,
    sendEffectText,
    sendPlainFallback,
    startTextSession,
    takeTextSession,
    sessionKey,
    pendingText,
    processedMessages,
    markProcessed,
    registerReply,
    LIST_TTL_MS,
    TEXT_TTL_MS,
    MAX_TEXT_LEN,
    INVALID_CHOICE_TEXT,
    SEND_TEXT_PROMPT,
    EXPIRED_LIST_TEXT,
    EXPIRED_TEXT_TEXT,
    FALLBACK_LINE
  }
};
