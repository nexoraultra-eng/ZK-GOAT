// ============================================
//  EFFECT.JS — Messenger send effects
//  Author : ZK Zihad
//  v2.9.7: text + seasonal effects only (avatar effects
//  removed — simple + fast), reaction feedback (⏳ → ✅/❌).
// ============================================

const {
  EFFECT_LIST,
  resolveEffect,
  sendWithEffect,
  withReactionFeedback
} = require("./assets/zkFca.js");
const { zkBox, simpleBox } = require("./assets/zkBox.js");

const EFFECT_NAMES = EFFECT_LIST.map((e) => e.name);

function effectListBox(note) {
  const byKind = (kind) => EFFECT_LIST.filter((e) => e.kind === kind);
  const line = (e) => `${e.emoji} ${e.name} — ${e.label}`;
  const sections = [
    { heading: "Text effects", lines: byKind("text").map(line) },
    { heading: "Seasonal effects", lines: byKind("seasonal").map(line) },
    {
      lines: [
        "Usage: _effect <effect> <message>",
        "Example: _effect confetti Happy Birthday! 🎂"
      ]
    }
  ];
  if (note) sections.unshift({ lines: [note] });
  return zkBox({
    title: "Messenger Send Effects",
    icon: "✨",
    sections
  });
}

module.exports = {
  config: {
    name: "effect",
    aliases: ["fx", "sendeffect"],
    version: "2.1",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Send a message with a Messenger text effect"
    },
    category: "fun",
    guide: {
      en: "{pn} <effect> <message>\n"
        + "Effects: love ❤️ | gift_wrap 🎁 | fire 🔥 | celebration 🎉 | magic ✨\n"
        + "Seasonal: halloween 🎃 | nom_nom_dash 🍬 | new_years 🎆 | valentines_day 💝 | anti_valentines 💔\n"
        + "Example:\n"
        + "  {pn} confetti Happy Birthday!\n"
        + "  {pn} list — show all effects"
    }
  },

  onStart: async function ({ args, message, event, api }) {
    const effectName = (args[0] || "").toLowerCase();

    if (!effectName || effectName === "list" || effectName === "help") {
      return message.reply(effectListBox());
    }

    // v2.9.7: avatar effects removed — answer with the
    // text-effect list plus a short note.
    if (effectName.startsWith("avatar_")) {
      return message.reply(effectListBox("Avatar effects ekhon nai (removed) — niche text effects gula use koro."));
    }

    const resolved = resolveEffect(effectName);
    if (!resolved) {
      return message.reply(simpleBox("Send Effects", [
        `"${effectName}" name e kono effect nai.`,
        `Available: ${EFFECT_NAMES.join(", ")}`,
        "List dekhte: _effect list"
      ], "❌"));
    }

    const body = args.slice(1).join(" ").trim();
    if (!body) {
      return message.reply(simpleBox("Send Effects", [
        `${resolved.emoji} ${resolved.label} effect diye message pathate likho:`,
        `_effect ${resolved.name} <tomar message>`
      ], "✨"));
    }

    // Reaction feedback (⏳ → ✅/❌) around the send; the user
    // must always get a reply — if the effect send and its
    // plain fallback both fail, send the text plain over HTTP
    // as a last resort.
    await withReactionFeedback({ message, api, event }, async () => {
      try {
        await sendWithEffect({ api, message, event, body, effect: resolved.name });
      } catch (err) {
        const plainBody = body ? `${resolved.emoji} ${body}` : resolved.emoji;
        try {
          if (api && typeof api.zkSendHttp === "function")
            await api.zkSendHttp({ body: plainBody }, event.threadID, event.messageID);
          else
            await message.reply(plainBody);
        } catch (_) {
          await message.reply(plainBody);
        }
      }
    });
  },

  // Exported for tests
  _test: { effectListBox, EFFECT_NAMES }
};
