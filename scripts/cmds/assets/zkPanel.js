"use strict";

/**
 * zkPanel.js — reply-number admin panel engine (ZK Bot)
 * Author : ZK Zihad
 *
 * Original menu system for _settings / _config: the command
 * sends a numbered menu, the admin replies to that message
 * with a number, and follow-up questions work the same way
 * (reply with the answer). One active panel per admin+thread;
 * a panel expires after 5 minutes.
 *
 * Gates: the handler already enforces role 2 + whitelist on
 * onStart and onReply; this engine additionally requires the
 * reply to come from the admin who opened the panel, so a
 * member replying to the menu message gets silence.
 *
 * Failures: an item that throws is logged by the handler and
 * answered with a single ❌ reaction (v3.2.2 rule) — items
 * must never fake success; a failed action throws or reacts.
 */

const PANEL_TTL_MS = 5 * 60 * 1000;

// `${commandName}:${threadID}:${authorID}` -> messageID
const activePanels = new Map();

function replyStore(deps) {
  if (deps && deps.store) return deps.store;
  return global.GoatBot && global.GoatBot.onReply;
}

function nowMs(deps) {
  return deps && typeof deps.now === "function" ? deps.now() : Date.now();
}

// Registrations are keyed by String(messageID): send acks
// can be numeric while reply targets arrive as strings.
// Delete also drops a stale non-string duplicate key left
// by an older registration of the same message.
function deleteRegistration(store, messageID) {
  if (!store || messageID == null || typeof store.delete !== "function") return;
  store.delete(String(messageID));
  if (typeof messageID !== "string") store.delete(messageID);
  else if (/^\d+$/.test(messageID) && Number.isSafeInteger(Number(messageID)))
    store.delete(Number(messageID));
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
      if (result && typeof result.then === "function")
        result.then((data) => done(null, data), (err) => done(err));
    } catch (err) {
      done(err);
    }
  });
}

function createPanel({ name, title, items }, deps = {}) {
  function menuText() {
    const lines = [`🛠 ${title}`, ""];
    items.forEach((item, i) => lines.push(`[${i + 1}] ${item.label}`));
    lines.push("", "Reply to this message with a number.");
    return lines.join("\n");
  }

  function register(ctx, sent, state) {
    const store = replyStore(deps);
    if (!sent || sent.messageID == null || sent.messageID === "" || !store) return;
    const messageID = String(sent.messageID);
    const key = `${name}:${ctx.event.threadID}:${ctx.event.senderID}`;
    const previous = activePanels.get(key);
    if (previous && String(previous) !== messageID) deleteRegistration(store, previous);
    deleteRegistration(store, sent.messageID);
    store.set(messageID, {
      commandName: name,
      messageID,
      author: ctx.event.senderID,
      threadID: ctx.event.threadID,
      at: nowMs(deps),
      ...state
    });
    activePanels.set(key, messageID);
  }

  function helpers(ctx, tracker) {
    return {
      // Plain reply (no follow-up expected).
      reply: (text) => ctx.message.reply(text),
      // Ask a question; the admin's reply runs onAnswer(body, ctx, h).
      prompt: async (text, onAnswer, data) => {
        const sent = await ctx.message.reply(text);
        register(ctx, sent, { step: "prompt", onAnswer, data });
        return sent;
      },
      // Re-send the menu (after an item finishes).
      menu: async () => {
        const sent = await ctx.message.reply(menuText());
        register(ctx, sent, { step: "menu" });
        return sent;
      },
      // Failure signal only: one ❌ reaction, no error text.
      fail: async () => {
        if (tracker) tracker.failed = true;
        try {
          if (ctx.message && typeof ctx.message.reaction === "function")
            await ctx.message.reaction("❌", ctx.event.messageID);
        } catch (_) { /* reaction is best-effort */ }
      },
      callApi
    };
  }

  async function onStart(ctx) {
    if (!(Number(ctx.role) >= 2)) return; // handler gates too; belt and braces
    const sent = await ctx.message.reply(menuText());
    register(ctx, sent, { step: "menu" });
    return sent;
  }

  async function onReply(ctx) {
    const Reply = ctx.Reply || {};
    if (Reply._zkConsumed) return;
    // Only the admin who opened the panel may drive it.
    if (String(ctx.event.senderID) !== String(Reply.author)) return;
    if (!(Number(ctx.role) >= 2)) return;
    const store = replyStore(deps);
    if (Reply.at && nowMs(deps) - Reply.at > PANEL_TTL_MS) {
      deleteRegistration(store, Reply.messageID);
      return ctx.message.reply("⏳ Panel expired. Open it again.");
    }

    const tracker = { failed: false };
    const h = helpers(ctx, tracker);
    const body = String(ctx.event.body || "").trim();

    let run = null;
    if (Reply.step === "prompt" && typeof Reply.onAnswer === "function") {
      if (!body) return;
      run = () => Reply.onAnswer(body, ctx, h, Reply.data);
    } else {
      // Menu step: a bare number selects an item; anything
      // else is unrelated chat on the menu message and
      // stays silent without consuming the menu. An
      // out-of-range number fails but keeps the menu armed.
      const match = body.match(/^(\d{1,2})$/);
      if (!match) return;
      const item = items[parseInt(match[1], 10) - 1];
      if (!item) return h.fail();
      run = () => item.run(ctx, h);
    }

    // Consume on the first valid answer, before running
    // it, so a double reply cannot run the action twice.
    // Restore the registration only when the action fails
    // (throws or signals h.fail()) and no follow-up
    // prompt/menu superseded it, so the admin can retry.
    const key = `${name}:${Reply.threadID || ctx.event.threadID}:${Reply.author}`;
    const activeBefore = activePanels.get(key);
    Reply._zkConsumed = true;
    deleteRegistration(store, Reply.messageID);
    if (activeBefore === String(Reply.messageID)) activePanels.delete(key);
    const restore = () => {
      if (!store || Reply.messageID == null) return;
      const activeNow = activePanels.get(key);
      // A follow-up prompt/menu registered during the run
      // supersedes this step; never resurrect it.
      if (activeNow && activeNow !== activeBefore) return;
      Reply._zkConsumed = false;
      store.set(String(Reply.messageID), Reply);
      if (!activeNow) activePanels.set(key, String(Reply.messageID));
    };
    try {
      const result = await run();
      if (tracker.failed) restore();
      return result;
    } catch (err) {
      restore();
      throw err;
    }
  }

  return { name, title, items, menuText, onStart, onReply, helpers };
}

module.exports = { createPanel, callApi, PANEL_TTL_MS, activePanels };
