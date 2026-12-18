"use strict";

/**
 * Bump (Forward) — ZK Bot (by ZK Zihad)
 * Kono message e reply diye _bump dile shei message ta
 * forward hoye jabe:
 *   _bump            → bot admin er inbox e
 *   _bump <threadID> → oi thread/group e
 *   _bump all        → bot er sob thread e (admin only, max 20)
 *
 * Text, photo/video/audio/file attachment ar sticker
 * forward hoy. Attachment na gele text + note jay.
 *
 * Usage: message e reply diye _bump [threadID | all]
 */

const { zkBox, errorBox } = require("./assets/zkBox.js");

const SINGLE_COOLDOWN_MS = 30 * 1000; // 30s per user
const ALL_COOLDOWN_MS = 5 * 60 * 1000; // 5 min per user
const ALL_CAP = 20;
const ALL_DELAY_MS = 800;
const MEDIA_TYPES = ["photo", "png", "animated_image", "video", "audio", "file"];

// Per-user cooldown timestamps (in-memory; restart hole reset hoy, ok).
const cooldowns = new Map();

function getAdminBot(deps = {}) {
  if (Array.isArray(deps.adminBot)) return deps.adminBot.map(String);
  const list = global.GoatBot?.config?.adminBot;
  return Array.isArray(list) ? list.map(String) : [];
}

function checkCooldown(senderID, kind, now) {
  const entry = cooldowns.get(String(senderID)) || {};
  const limit = kind === "all" ? ALL_COOLDOWN_MS : SINGLE_COOLDOWN_MS;
  const last = Number(entry[kind]) || 0;
  if (last <= 0) return 0;
  const waitMs = last + limit - now;
  return waitMs > 0 ? waitMs : 0;
}

function markCooldown(senderID, kind, now) {
  const key = String(senderID);
  const entry = cooldowns.get(key) || {};
  entry[kind] = now;
  cooldowns.set(key, entry);
}

function formatWait(ms) {
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds}s`;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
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

function sleep(ms, deps = {}) {
  if (typeof deps.sleep === "function") return deps.sleep(ms);
  return new Promise(resolve => setTimeout(resolve, ms));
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

async function sendTo(api, form, threadID) {
  return callApi(api.sendMessage, api, [form, threadID]);
}

async function buildForwardForm(ctx, deps = {}) {
  const { event, usersData } = ctx;
  const reply = event.messageReply || {};
  const senderName =
    deps.senderName ||
    (usersData?.getName ? await usersData.getName(event.senderID).catch(() => null) : null) ||
    "Unknown";

  const originalBody = String(reply.body || "").trim();
  const attachments = Array.isArray(reply.attachments) ? reply.attachments : [];
  const media = attachments.filter(att => MEDIA_TYPES.includes(att?.type));
  const sticker = attachments.find(att => att?.type === "sticker" && (att.stickerID || att.stickerId));

  let body = `↪️ Forwarded by ${senderName}`;
  if (originalBody) body += `\n\n${originalBody}`;

  const form = { body };
  let attachmentNote = "";

  if (sticker && media.length === 0) {
    form.sticker = sticker.stickerID || sticker.stickerId;
    return { form, attachmentNote, kind: "sticker" };
  }

  if (media.length > 0) {
    const getStreams =
      deps.getStreamsFromAttachment || global.utils?.getStreamsFromAttachment;
    try {
      if (typeof getStreams !== "function") throw new Error("attachment helper unavailable");
      const streams = await getStreams(media);
      const list = Array.isArray(streams) ? streams.filter(Boolean) : streams ? [streams] : [];
      if (list.length === 0) throw new Error("no attachment streams");
      form.attachment = list.length === 1 ? list[0] : list;
    } catch (_) {
      attachmentNote = "(attachment forward kora jayni — sudhu text gelo)";
      form.body += `\n\n${attachmentNote}`;
    }
  }

  return { form, attachmentNote, kind: form.attachment ? "media" : "text" };
}

async function forwardToThread(ctx, form, threadID) {
  const { api } = ctx;
  try {
    await sendTo(api, form, threadID);
    return { ok: true };
  } catch (err) {
    // Sticker form may be unsupported on some engines: retry as text.
    if (form.sticker) {
      try {
        await sendTo(api, { body: `${form.body}\n\n(sticker forward kora jayni)` }, threadID);
        return { ok: true, degraded: true };
      } catch (err2) {
        return { ok: false, errorClass: classifyError(err2) };
      }
    }
    return { ok: false, errorClass: classifyError(err) };
  }
}

async function describeTarget(ctx, threadID, isAdminTarget) {
  const { threadsData, usersData } = ctx;
  try {
    if (isAdminTarget && usersData?.getName) {
      const name = await usersData.getName(threadID);
      if (name) return `admin (${name})`;
    }
    if (threadsData?.get) {
      const thread = await threadsData.get(threadID);
      if (thread?.threadName) return thread.threadName;
    }
  } catch (_) { /* name is cosmetic */ }
  return `thread ${threadID}`;
}

function usageBox() {
  return zkBox({
    title: "Bump (Forward)",
    icon: "↪️",
    sections: [
      {
        lines: [
          "Je message ta forward korte chao, shetay reply diye _bump dao.",
          { label: "_bump", value: "admin er inbox e forward" },
          { label: "_bump <threadID>", value: "oi thread e forward" },
          { label: "_bump all", value: "sob thread e forward (admin only)" }
        ]
      }
    ]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, api } = ctx;
  const now = deps.now ?? Date.now();
  const senderID = String(event.senderID);

  try {
    if (!event.messageReply || (!event.messageReply.body && !(event.messageReply.attachments?.length > 0)))
      return message.reply(usageBox());

    const target = String(args[0] || "").trim().toLowerCase();
    const isAll = target === "all";
    const kind = isAll ? "all" : "single";

    if (isAll && !getAdminBot(deps).includes(senderID)) {
      return message.reply(
        errorBox("Bump", "_bump all sudhu bot admin use korte parbe. Ekta thread e pathate _bump <threadID> dao.")
      );
    }

    const waitMs = checkCooldown(senderID, kind, now);
    if (waitMs > 0) {
      return message.reply(
        zkBox({
          title: "Bump Cooldown",
          icon: "⏳",
          sections: [{ lines: [`Aro ${formatWait(waitMs)} wait koro, tarpor abar bump korte parbe.`] }]
        })
      );
    }

    const { form } = await buildForwardForm(ctx, deps);

    if (isAll) {
      if (!api || typeof api.getThreadList !== "function")
        return message.reply(errorBox("Bump", "Thread list pawa jacche na. Ektu pore abar try koro."));

      const threads = await callApi(api.getThreadList, api, [100, null, ["INBOX"]]);
      const targets = (Array.isArray(threads) ? threads : [])
        .map(t => String(t?.threadID || ""))
        .filter(id => id && id !== String(event.threadID))
        .slice(0, ALL_CAP);

      if (targets.length === 0)
        return message.reply(errorBox("Bump", "Forward korar moto onno kono thread pawa jayni."));

      markCooldown(senderID, "all", now);
      let sent = 0;
      let failed = 0;
      for (let i = 0; i < targets.length; i++) {
        const result = await forwardToThread(ctx, form, targets[i]);
        if (result.ok) sent++;
        else failed++;
        if (i < targets.length - 1) await sleep(ALL_DELAY_MS, deps);
      }

      return message.reply(
        zkBox({
          title: "Bump (Forward)",
          icon: "↪️",
          sections: [
            {
              lines: [
                `✅ ${sent} ta thread e forward hoyeche.`,
                ...(failed ? [`❌ ${failed} ta thread e jayni.`] : []),
                { label: "Total target", value: String(targets.length) }
              ]
            }
          ]
        })
      );
    }

    let targetID;
    let isAdminTarget = false;
    if (/^\d{5,}$/.test(target)) {
      targetID = target;
    } else {
      const admins = getAdminBot(deps);
      if (admins.length === 0)
        return message.reply(errorBox("Bump", "Bot er kono admin set kora nai, tai default forward hobe na. _bump <threadID> dao."));
      targetID = admins[0];
      isAdminTarget = true;
    }

    markCooldown(senderID, "single", now);
    const result = await forwardToThread(ctx, form, targetID);
    if (!result.ok) {
      return message.reply(
        errorBox("Bump", `Forward kora jayni. ${errorHint(result.errorClass)}`)
      );
    }

    const targetName = await describeTarget(ctx, targetID, isAdminTarget);
    return message.reply(
      zkBox({
        title: "Bump (Forward)",
        icon: "↪️",
        sections: [
          {
            lines: [
              `✅ Forward hoyeche → ${targetName}`,
              ...(result.degraded ? ["(sticker ta jayni, text geche)"] : [])
            ]
          }
        ]
      })
    );
  } catch (err) {
    return message.reply(errorBox("Bump", `Forward kora jayni. ${errorHint(classifyError(err))}`));
  }
}

module.exports = {
  config: {
    name: "bump",
    aliases: ["forward", "fwd"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Forward a replied message to admin, a thread, or all threads"
    },
    shortDescription: "Forward a message (reply diye use koro)",
    longDescription:
      "Reply to any message with _bump to forward it: no target sends it to the bot admin's inbox, _bump <threadID> sends it to that thread, and _bump all (bot admin only) sends it to up to 20 threads. Text, attachments and stickers are preserved where possible.",
    category: "utility",
    guide: {
      en: "Message e reply diye:\n{pn} — admin er inbox e forward\n{pn} <threadID> — oi thread e forward\n{pn} all — sob thread e forward (admin only)"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: {
    SINGLE_COOLDOWN_MS,
    ALL_COOLDOWN_MS,
    ALL_CAP,
    ALL_DELAY_MS,
    cooldowns,
    checkCooldown,
    markCooldown,
    formatWait,
    classifyError,
    buildForwardForm,
    forwardToThread,
    usageBox,
    run
  }
};
