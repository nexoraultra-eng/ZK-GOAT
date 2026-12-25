"use strict";

// ZK Bot _uid — by Zihad
// Reply / mention / plain -> only the uid number.
// Lightspeed reply events can carry an empty senderID, so
// fall back to api.getMessage(threadID, replyId).

module.exports = {
	config: {
		name: "uid",
		aliases: ["id"],
		version: "4.0",
		author: "Zihad",
		countDown: 5,
		role: 0,
		shortDescription: { en: "Show Facebook UID" },
		longDescription: { en: "Reply or mention someone to see their UID; plain shows your own" },
		category: "info",
		guide: { en: "{pn} | reply {pn} | {pn} @mention" }
	},

	onStart: async function ({ api, event, message }) {
		const reply = event.messageReply || null;
		const replyId = (reply && reply.messageID) || event.replyToMessageId || "";
		if (reply || replyId) {
			let senderID = reply && reply.senderID ? String(reply.senderID) : "";
			if (!senderID && replyId && api && typeof api.getMessage === "function") {
				try {
					const found = await api.getMessage(event.threadID, replyId);
					if (found && found.senderID) senderID = String(found.senderID);
				} catch (e) { /* honest fail below */ }
			}
			if (senderID) return message.reply(senderID);
			return message.reply("❌ UID not found");
		}
		const mentionIds = Object.keys(event.mentions || {}).filter(Boolean).map(String);
		if (mentionIds.length)
			return message.reply(mentionIds.join("\n"));
		return message.reply(String(event.senderID));
	}
};
