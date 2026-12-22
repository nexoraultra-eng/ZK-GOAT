"use strict";

/**
 * Config panel — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2). _config opens a numbered menu;
 * reply with a number, then reply with the answer when asked.
 *
 * Only items FCA ZK can really do are listed — every item
 * runs end to end (nickname wire, thread folders, send).
 * Account actions the engine has no API for (bio, block,
 * friends, posts, logout) are not shown at all.
 */

const { createPanel } = require("./assets/zkPanel.js");

const deps = {
  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
};

const NICKNAME_GROUP_CAP = 50;

function threadLabel(thread) {
  const name = thread && (thread.name || thread.threadName);
  if (name && String(name).trim()) return String(name).trim();
  const participants = thread && Array.isArray(thread.participants) ? thread.participants : [];
  const names = participants.map((p) => p && p.name).filter(Boolean);
  return names.length ? names.slice(0, 3).join(", ") : "Unnamed thread";
}

async function threadList(ctx, h, tags, limit = 50) {
  const list = await h.callApi(ctx.api.getThreadList, ctx.api, [limit, null, tags]);
  return (Array.isArray(list) ? list : []).filter((t) => t && t.threadID != null);
}

const items = [
  {
    label: "Edit bot nicknames (all groups)",
    async run(ctx, h) {
      return h.prompt("Reply with the bot nickname for all groups.", async (body, c, hh) => {
        const nickname = body.trim().slice(0, 60);
        if (!nickname) return hh.fail();
        const botID = String(c.api.getCurrentUserID());
        const threads = await threadList(c, hh, ["INBOX"], 100);
        const groups = threads.filter((t) => t.isGroup).slice(0, NICKNAME_GROUP_CAP);
        if (!groups.length) return hh.reply("⚠️ No groups found.");
        let done = 0;
        let failed = 0;
        for (const group of groups) {
          try {
            await hh.callApi(c.api.changeNickname, c.api, [nickname, group.threadID, botID]);
            done++;
          } catch (_) {
            failed++;
          }
          await deps.sleep(1000); // pacing-safe, one group at a time
        }
        return hh.reply(`✅ Nickname "${nickname}" set in ${done} group(s)${failed ? `, ${failed} failed` : ""}.`);
      });
    }
  },
  {
    label: "View pending messages",
    async run(ctx, h) {
      const threads = (await threadList(ctx, h, ["PENDING", "OTHER"])).slice(0, 10);
      if (!threads.length) return h.reply("Pending folder is empty. ✅");
      const lines = threads.map((t, i) => `${i + 1}. ${threadLabel(t)}`);
      return h.prompt(
        `Pending (${threads.length}):\n${lines.join("\n")}\n\nReply with a number to approve, or "reject <number>".`,
        async (body, c, hh) => {
          const match = body.trim().toLowerCase().match(/^(reject\s+)?(\d{1,2})$/);
          if (!match) return hh.fail();
          const target = threads[parseInt(match[2], 10) - 1];
          if (!target) return hh.fail();
          const accept = !match[1];
          await hh.callApi(c.api.handleMessageRequest, c.api, [target.threadID, accept]);
          return hh.reply(accept
            ? `✅ Approved: ${threadLabel(target)}`
            : `🚫 Rejected: ${threadLabel(target)}`);
        }
      );
    }
  },
  {
    label: "View unread messages",
    async run(ctx, h) {
      const threads = await threadList(ctx, h, ["INBOX"]);
      const unread = threads.filter((t) => Number(t.unreadCount) > 0).slice(0, 15);
      if (!unread.length) return h.reply("No unread messages. ✅");
      const lines = unread.map((t, i) => `${i + 1}. ${threadLabel(t)} — ${t.unreadCount} unread`);
      return h.reply(`Unread (${unread.length}):\n${lines.join("\n")}`);
    }
  },
  {
    label: "Send a message by ID",
    async run(ctx, h) {
      return h.prompt("Reply like this:\n<uid> | <message>", async (body, c, hh) => {
        const match = body.match(/^\s*(\d{5,})\s*\|\s*([\s\S]+)$/);
        if (!match) return hh.fail();
        const text = match[2].trim();
        if (!text) return hh.fail();
        await hh.callApi(c.api.sendMessage, c.api, [text, match[1]]);
        return hh.reply(`✅ Message sent to ${match[1]}.`);
      });
    }
  }
];

const panel = createPanel({ name: "config", title: "ZK Bot Config", items });

module.exports = {
  config: {
    name: "config",
    aliases: ["cfg"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Bot config panel (bot admin only): bot nicknames, pending/unread threads, send message by ID"
    },
    shortDescription: "Config panel (bot admin only)",
    longDescription:
      "Numbered config panel for the bot admin: set the bot nickname in all groups, view and approve/reject pending message requests, view unread threads, send a message by user ID. Reply with a number to select.",
    category: "config",
    guide: {
      en: "{pn} — open the config panel, reply with a number"
    }
  },

  onStart: panel.onStart,
  onReply: panel.onReply,

  _test: {
    panel,
    items,
    setDeps(patch) { Object.assign(deps, patch); },
    deps
  }
};
