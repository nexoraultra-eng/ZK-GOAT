"use strict";

/**
 * Bump — ZK Bot (by ZK Zihad)
 * Kono purono message e reply diye _bump dile shei message
 * ta chat er niche (sobcheye recent jaygay) chole ashe —
 * Messenger er Bump feature er motoi.
 *
 *   _bump            → reply kora message bump
 *   _bump <text>     → bump er sathe nijer text
 *
 * Age api.bumpMessage (Lightspeed wire bump) try hoy; seta
 * na hole message ta quote/reply hishebe abar pathano hoy,
 * jate dekhte bump er motoi lage (niche chole ashe).
 *
 * Usage: message e reply diye _bump [text]
 */

const { zkBox, errorBox } = require("./assets/zkBox.js");

const COOLDOWN_MS = 5 * 1000;
const MEDIA_TYPES = ["photo", "png", "animated_image", "video", "audio", "file"];

// Per-user cooldown timestamps (in-memory; restart hole reset hoy, ok).
const cooldowns = new Map();

function checkCooldown(senderID, now) {
  const last = Number(cooldowns.get(String(senderID))) || 0;
  if (last <= 0) return 0;
  const waitMs = last + COOLDOWN_MS - now;
  return waitMs > 0 ? waitMs : 0;
}

function markCooldown(senderID, now) {
  cooldowns.set(String(senderID), now);
}

function classifyError(err) {
  if (err?.zkErrorClass) return err.zkErrorClass;
  const text = String(err?.message || err || "").toLowerCase();
  if (text.includes("checkpoint") || text.includes("login_blocked")) return "checkpoint";
  if (text.includes("not logged") || text.includes("session")) return "auth";
  if (text.includes("rate") || text.includes("too many")) return "rate-limit";
  if (text.includes("network") || text.includes("timeout") || text.includes("econn")) return "network";
  return "unknown";
}

function errorHint(cls) {
  switch (cls) {
    case "checkpoint":
      return "Facebook checkpoint diyecche — admin ke app e approve korte bolo.";
    case "auth":
      return "Bot er session problem — ektu pore abar try koro.";
    case "rate-limit":
      return "Facebook rate limit diyecche — kichukkhon pore try koro.";
    case "network":
      return "Network problem — ektu pore abar try koro.";
    default:
      return "Ektu pore abar try koro.";
  }
}

// Promise/callback dual call (same pattern as pending.js).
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
        result.then(data => done(null, data), err => done(err));
    } catch (err) {
      done(err);
    }
  });
}

function usageBox() {
  return zkBox({
    title: "Bump",
    icon: "⬆️",
    sections: [
      {
        lines: [
          "Je message ta bump korte chao, shetay reply diye _bump dao — message ta chat er niche chole ashbe.",
          { label: "_bump", value: "reply kora message bump" },
          { label: "_bump <text>", value: "bump er sathe nijer text" }
        ]
      }
    ]
  });
}

/**
 * Fallback bump: original message ta quote/reply hishebe
 * abar pathano hoy — chat er niche chole ashe, dekhte
 * bump er motoi. Text + media/sticker joto ta para jay.
 */
async function fallbackBump(ctx, bumpText, deps = {}) {
  const { event, api } = ctx;
  const reply = event.messageReply || {};
  const originalBody = String(reply.body || "").trim();
  const attachments = Array.isArray(reply.attachments) ? reply.attachments : [];
  const media = attachments.filter(att => MEDIA_TYPES.includes(att?.type));
  const sticker = attachments.find(att => att?.type === "sticker" && (att.stickerID || att.stickerId));

  const body = bumpText || originalBody;
  const form = {};
  if (body) form.body = body;

  if (sticker && media.length === 0) {
    form.sticker = sticker.stickerID || sticker.stickerId;
  } else if (media.length > 0) {
    const getStreams = deps.getStreamsFromAttachment || global.utils?.getStreamsFromAttachment;
    try {
      if (typeof getStreams !== "function") throw new Error("attachment helper unavailable");
      const streams = await getStreams(media);
      const list = Array.isArray(streams) ? streams.filter(Boolean) : streams ? [streams] : [];
      if (list.length === 0) throw new Error("no attachment streams");
      form.attachment = list.length === 1 ? list[0] : list;
    } catch (_) {
      if (!form.body) form.body = "(bump: attachment ta abar pathano jayni)";
    }
  }

  if (!form.body && !form.attachment && !form.sticker) form.body = "⬆️ Bump";
  return callApi(api.sendMessage, api, [form, event.threadID, reply.messageID]);
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, api } = ctx;
  const now = deps.now ?? Date.now();
  const senderID = String(event.senderID);

  try {
    const reply = event.messageReply;
    if (!reply || !reply.messageID)
      return message.reply(usageBox());

    const waitMs = checkCooldown(senderID, now);
    if (waitMs > 0) {
      return message.reply(
        zkBox({
          title: "Bump Cooldown",
          icon: "⏳",
          sections: [{ lines: [`Aro ${Math.max(1, Math.ceil(waitMs / 1000))}s wait koro, tarpor abar bump korte parbe.`] }]
        })
      );
    }

    const bumpText = args.join(" ").trim();
    markCooldown(senderID, now);

    // 1) Wire bump (Lightspeed) — engine surface thakle.
    // Original sender + timestamp jay MessageKey-style
    // reference hishebe (native bump wire er jonno lage).
    let bumped = false;
    let via = "fallback";
    if (api && typeof api.bumpMessage === "function") {
      try {
        const result = await callApi(api.bumpMessage, api, [
          reply.messageID,
          event.threadID,
          bumpText,
          {
            originalSenderID: reply.senderID,
            originalTimestampMs: reply.timestamp
          }
        ]);
        bumped = Boolean(result && (result.messageID || result.ok));
        if (bumped) via = result.via || "wire";
      } catch (_) {
        bumped = false;
      }
    }

    // 2) Fallback: quote re-send (dekhte bump er motoi).
    if (!bumped) {
      const sent = await fallbackBump(ctx, bumpText, deps);
      bumped = Boolean(sent && (sent.messageID || sent.threadID));
    }

    if (!bumped)
      return message.reply(errorBox("Bump", `Bump kora jayni. ${errorHint("unknown")}`));

    // Bump nijei niche dekha jay — extra confirmation message
    // na diye sudhu reaction.
    if (api && typeof api.setMessageReaction === "function" && event.messageID) {
      try { await callApi(api.setMessageReaction, api, ["⬆️", event.messageID]); } catch (_) { /* cosmetic */ }
    }
    return { bumped: true, via };
  } catch (err) {
    return message.reply(errorBox("Bump", `Bump kora jayni. ${errorHint(classifyError(err))}`));
  }
}

module.exports = {
  config: {
    name: "bump",
    aliases: ["b"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    shortDescription: "Reply kora message chat er niche bump kore",
    longDescription:
      "Reply to any message with _bump to bring it back to the bottom of the chat (Messenger Bump). _bump <text> adds your own text. Uses the Lightspeed wire bump when available and falls back to a quote re-send that looks the same.",
    category: "box chat",
    guide: {
      en: "{pn} [text] — reply to a message first"
    }
  },

  onStart: async (ctx) => run(ctx),

  _test: { run, fallbackBump, usageBox, checkCooldown, markCooldown, classifyError, COOLDOWN_MS }
};
