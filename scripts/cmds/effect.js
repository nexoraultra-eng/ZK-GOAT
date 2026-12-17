const { EFFECT_LIST, resolveEffect, sendWithEffect } = require("./assets/zkFca.js");

module.exports = {
  config: {
    name: "effect",
    aliases: ["fx", "sendeffect"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Send a message with a Messenger send effect (iPhone-style): hearts, gift, fire, confetti or magic sparkles"
    },
    category: "fun",
    guide: {
      en: "{pn} <effect> <message>\n"
        + "Effects: love ❤️ | gift 🎁 | fire 🔥 | confetti 🎉 | magic ✨\n"
        + "Example:\n"
        + "  {pn} confetti Happy Birthday!\n"
        + "  {pn} love I love you\n"
        + "  {pn} list — show all effects"
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const effectName = (args[0] || "").toLowerCase();

    if (!effectName || effectName === "list" || effectName === "help") {
      const list = EFFECT_LIST.map((e) => `${e.emoji} ${e.name} — ${e.label}`).join("\n");
      return message.reply(
        "✨ Messenger Send Effects (ZK Bot)\n"
        + "━━━━━━━━━━━━━━━━━━━━\n"
        + list + "\n\n"
        + "Usage: /effect <effect> <message>\n"
        + "Example: /effect confetti Happy Birthday! 🎂"
      );
    }

    const resolved = resolveEffect(effectName);
    if (!resolved) {
      return message.reply(
        `❌ "${effectName}" name e kono effect nai.\n`
        + "Available: love, gift, fire, confetti, magic\n"
        + "List dekhte: /effect list"
      );
    }

    const body = args.slice(1).join(" ").trim();
    if (!body) {
      return message.reply(`✨ ${resolved.emoji} ${resolved.label} effect diye message pathate likho:\n/effect ${resolved.name} <tomar message>`);
    }

    // v2.3.7: the user must always get a reply — if the effect
    // send and its plain fallback both fail (e.g. MQTT ack
    // timeout), send the text plain over HTTP as a last resort.
    try {
      await sendWithEffect({ api, message, event, body, effect: resolved.name });
    } catch (err) {
      const plainBody = `${resolved.emoji} ${body}`;
      try {
        if (api && typeof api.zkSendHttp === "function")
          await api.zkSendHttp({ body: plainBody }, event.threadID, event.messageID);
        else
          await message.reply(plainBody);
      } catch (_) {
        try { await message.reply(plainBody); } catch (_) { /* nothing else to try */ }
      }
    }
  }
};
