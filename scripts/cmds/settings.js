"use strict";

/**
 * Settings panel — ZK Bot (by ZK Zihad)
 * Bot-admin only (role 2). _settings opens a numbered menu;
 * reply with a number, then reply with the answer when asked.
 *
 * Every item runs on the bot's real systems (prefix, config,
 * admin list, bans, announcement pacing, GoatStore catalog) —
 * no dead items. Auto-restart is shown OFF and stays off:
 * it was removed at the owner's order and this panel cannot
 * re-enable it.
 */

const fs = require("fs");
const { createPanel } = require("./assets/zkPanel.js");
const { groupInfoText } = require("./assets/zkGroupInfo.js");

const deps = {
  writeConfig(config) {
    fs.writeFileSync(global.client.dirConfig, JSON.stringify(config, null, 2));
  },
  findUid(link) {
    return global.utils.findUid(link);
  },
  async catalogTotal() {
    const store = require("./assets/zkGoatStore.js");
    const entries = await store.getIndex({});
    return Array.isArray(entries) ? entries.length : 0;
  },
  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },
  version() {
    return require("../../package.json").version;
  }
};

function config() {
  return global.GoatBot.config;
}

function threadPrefix(ctx) {
  try {
    return global.utils.getPrefix(ctx.event.threadID) || config().prefix || "_";
  } catch (_) {
    return config().prefix || "_";
  }
}

async function nameOf(ctx, uid) {
  try {
    return (await ctx.usersData.getName(uid)) || "Facebook user";
  } catch (_) {
    return "Facebook user";
  }
}

const items = [
  {
    label: "Prefix",
    async run(ctx, h) {
      const head = `Global prefix: ${config().prefix || "_"}\nGroup prefix: ${threadPrefix(ctx)}`;
      return h.prompt(
        `${head}\n\nReply with the new group prefix,\n<new> -g for global (bot admin),\nor "reset" for the default.`,
        async (body, c, hh) => {
          const parts = body.trim().split(/\s+/);
          const value = parts[0];
          if (!value || value.length > 5) return hh.fail();
          if (value.toLowerCase() === "reset") {
            await c.threadsData.set(c.event.threadID, null, "data.prefix");
            return hh.reply(`✅ Group prefix reset to ${config().prefix || "_"}.`);
          }
          if (parts[1] === "-g") {
            config().prefix = value;
            deps.writeConfig(config());
            return hh.reply(`✅ Global prefix: ${value}`);
          }
          await c.threadsData.set(c.event.threadID, value, "data.prefix");
          return hh.reply(`✅ Group prefix: ${value}`);
        }
      );
    }
  },
  {
    label: "Bot name",
    async run(ctx, h) {
      return h.prompt(
        `Bot name: ${config().nickNameBot || "ZK Bot"}\n\nReply with the new bot name.`,
        async (body, c, hh) => {
          const name = body.trim().slice(0, 60);
          if (!name) return hh.fail();
          config().nickNameBot = name;
          deps.writeConfig(config());
          return hh.reply(`✅ Bot name: ${name}`);
        }
      );
    }
  },
  {
    label: "Admin list",
    async run(ctx, h) {
      const admins = (config().adminBot || []).map(String);
      const lines = [];
      for (const uid of admins) lines.push(`• ${await nameOf(ctx, uid)} (${uid})`);
      return h.prompt(
        `Bot admins:\n${lines.join("\n") || "• none"}\n\nReply "add <uid>" or "remove <uid>".`,
        async (body, c, hh) => {
          const match = body.trim().match(/^(add|remove)\s+(\d{5,})$/i);
          if (!match) return hh.fail();
          const action = match[1].toLowerCase();
          const uid = match[2];
          const list = (config().adminBot = (config().adminBot || []).map(String));
          if (action === "add") {
            if (list.includes(uid)) return hh.reply("⚠️ Already a bot admin.");
            list.push(uid);
            deps.writeConfig(config());
            return hh.reply(`✅ Admin added: ${await nameOf(c, uid)} (${uid})`);
          }
          if (!list.includes(uid)) return hh.reply("⚠️ Not a bot admin.");
          if (uid === String(c.event.senderID)) return hh.reply("⚠️ You cannot remove yourself.");
          if (list.length <= 1) return hh.reply("⚠️ Cannot remove the last bot admin.");
          config().adminBot = list.filter((id) => id !== uid);
          deps.writeConfig(config());
          return hh.reply(`✅ Admin removed: ${uid}`);
        }
      );
    }
  },
  {
    label: "Language",
    async run(ctx, h) {
      const current = config().language || "en";
      return h.prompt(
        `Language: ${current}\nAvailable: en\n\nReply "en" to set English for this group and globally.`,
        async (body, c, hh) => {
          if (body.trim().toLowerCase() !== "en") return hh.fail();
          config().language = "en";
          deps.writeConfig(config());
          await c.threadsData.set(c.event.threadID, "en", "data.lang");
          return hh.reply("✅ Language: en");
        }
      );
    }
  },
  {
    label: "Auto-restart",
    async run(ctx, h) {
      // Removed at the owner's order (v3.2.4); this item only
      // reports the state and can never turn it back on.
      return h.reply("Auto-restart: OFF\nIt stays off. Use _restart when you want a restart.");
    }
  },
  {
    label: "Check updates",
    async run(ctx, h) {
      const total = await deps.catalogTotal();
      return h.reply(`ZK Bot v${deps.version()}\nGoatStore commands: ${total}`);
    }
  },
  {
    label: "Banned users list",
    async run(ctx, h) {
      const all = await ctx.usersData.getAll();
      const banned = (all || []).filter((u) => u && u.banned && u.banned.status === true);
      if (!banned.length) return h.reply("No banned users. ✅");
      const lines = banned.map((u, i) => `${i + 1}. ${u.name || "Facebook user"} (${u.userID})`);
      return h.prompt(
        `Banned users (${banned.length}):\n${lines.join("\n")}\n\nReply with a number to unban.`,
        async (body, c, hh) => {
          // Strict number only: "1abc" must not unban row 1.
          const text = body.trim();
          if (!/^\d+$/.test(text)) return hh.fail();
          const target = banned[parseInt(text, 10) - 1];
          if (!target) return hh.fail();
          await c.usersData.set(target.userID, { banned: {} });
          return hh.reply(`✅ Unbanned: ${target.name || target.userID}`);
        }
      );
    }
  },
  {
    label: "Banned groups list",
    async run(ctx, h) {
      const all = await ctx.threadsData.getAll();
      const banned = (all || []).filter((t) => t && t.banned && t.banned.status === true);
      if (!banned.length) return h.reply("No banned groups. ✅");
      const lines = banned.map((t, i) => `${i + 1}. ${t.threadName || "Unnamed group"} (${t.threadID})`);
      return h.prompt(
        `Banned groups (${banned.length}):\n${lines.join("\n")}\n\nReply with a number to unban.`,
        async (body, c, hh) => {
          const text = body.trim();
          if (!/^\d+$/.test(text)) return hh.fail();
          const target = banned[parseInt(text, 10) - 1];
          if (!target) return hh.fail();
          await c.threadsData.set(target.threadID, { banned: {} });
          return hh.reply(`✅ Unbanned group: ${target.threadName || target.threadID}`);
        }
      );
    }
  },
  {
    label: "Send announcement to all groups",
    async run(ctx, h) {
      return h.prompt("Reply with the announcement text.", async (body, c, hh) => {
        const text = body.trim();
        if (!text) return hh.fail();
        const all = await c.threadsData.getAll();
        const botID = String(c.api.getCurrentUserID());
        const groups = (all || []).filter(
          (t) => t && t.isGroup && Array.isArray(t.members)
            && t.members.some((m) => String(m.userID) === botID && m.inGroup)
        );
        if (!groups.length) return hh.reply("⚠️ No groups found.");
        return hh.prompt(
          `Send to ${groups.length} group(s)?\n\n${text}\n\nReply "yes" to send, anything else to cancel.`,
          async (answer, cc, hhh) => {
            if (answer.trim().toLowerCase() !== "yes")
              return hhh.reply("Cancelled.");
            let sent = 0;
            let failed = 0;
            for (const group of groups) {
              try {
                await hhh.callApi(cc.api.sendMessage, cc.api, [text, group.threadID]);
                sent++;
              } catch (_) {
                failed++;
              }
              // Pacing-safe: one group at a time, human gap.
              await deps.sleep(2100);
            }
            return hhh.reply(`✅ Announcement sent to ${sent} group(s)${failed ? `, ${failed} failed` : ""}.`);
          }
        );
      });
    }
  },
  {
    label: "Find UID by username",
    async run(ctx, h) {
      return h.prompt("Reply with a username or profile link.", async (body, c, hh) => {
        const input = body.trim().replace(/^@/, "");
        if (!input) return hh.fail();
        const link = /^https?:\/\//i.test(input) || /facebook\.com/i.test(input)
          ? input
          : `https://www.facebook.com/${input}`;
        try {
          const uid = await deps.findUid(link);
          return hh.reply(`UID: ${uid}`);
        } catch (_) {
          return hh.fail();
        }
      });
    }
  },
  {
    label: "Find group ID by name",
    async run(ctx, h) {
      return h.prompt("Reply with part of the group name.", async (body, c, hh) => {
        const query = body.trim().toLowerCase();
        if (!query) return hh.fail();
        const all = await c.threadsData.getAll();
        const found = (all || [])
          .filter((t) => t && t.isGroup && String(t.threadName || "").toLowerCase().includes(query))
          .slice(0, 10);
        if (!found.length) return hh.reply("⚠️ No group found with that name.");
        return hh.reply(found.map((t) => `• ${t.threadName}\n  ID: ${t.threadID}`).join("\n"));
      });
    }
  },
  {
    label: "Change group emoji",
    async run(ctx, h) {
      if (!ctx.event.isGroup) return h.reply("⚠️ Use this in a group.");
      return h.prompt("Reply with the new group emoji.", async (body, c, hh) => {
        const emoji = body.trim().split(/\s+/)[0];
        if (!emoji) return hh.fail();
        await hh.callApi(c.api.changeThreadEmoji, c.api, [emoji, c.event.threadID]);
        return hh.reply(`✅ Group emoji: ${emoji}`);
      });
    }
  },
  {
    label: "Change group name",
    async run(ctx, h) {
      if (!ctx.event.isGroup) return h.reply("⚠️ Use this in a group.");
      return h.prompt("Reply with the new group name.", async (body, c, hh) => {
        const name = body.trim().slice(0, 100);
        if (!name) return hh.fail();
        await hh.callApi(c.api.setTitle, c.api, [name, c.event.threadID]);
        return hh.reply(`✅ Group name: ${name}`);
      });
    }
  },
  {
    label: "View group info",
    async run(ctx, h) {
      if (!ctx.event.isGroup) return h.reply("⚠️ Use this in a group.");
      return h.reply(await groupInfoText(ctx, ctx.event.threadID));
    }
  }
];

const panel = createPanel({ name: "settings", title: "ZK Bot Settings", items });

module.exports = {
  config: {
    name: "settings",
    aliases: ["setting"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Bot settings panel (bot admin only): prefix, bot name, admins, language, bans, announcement, group tools"
    },
    shortDescription: "Settings panel (bot admin only)",
    longDescription:
      "Numbered settings panel for the bot admin: prefix, bot name, admin list, language, auto-restart state, updates, banned users/groups, announcement to all groups, find UID/group ID, group emoji/name/info. Reply with a number to select.",
    category: "config",
    guide: {
      en: "{pn} — open the settings panel, reply with a number"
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
