const { findUid } = global.utils;
const regExCheckURL = /^(http|https):\/\/[^ "]+$/;

// ZK 2026-12-24: _uid by reply / tag / mention / plain.
// Lightspeed reply events can carry only the replied message
// id (messageReply.senderID === ""), so fall back to
// api.getMessage(threadID, replyId). Prepared after bundle
// e75f4ce pushed; ships next approved deploy.
module.exports = {
	config: {
		name: "uid",
		version: "1.4",
		author: "NTKhang",
		countDown: 5,
		role: 0,
		description: { en: "View facebook user id of user" },
		category: "info",
		guide: {
			en: "   {pn}: your uid"
				+ "\n   {pn} @tag: uid of tagged people"
				+ "\n   Reply to a message with {pn}: uid of that sender"
				+ "\n   {pn} <profile link>: uid of profile link"
		}
	},
	langs: {
		en: {
			syntaxError: "Tag someone, reply to their message, or leave blank for your own uid",
			notFound: "UID not found"
		}
	},
	onStart: async function ({ api, message, event, args, getLang }) {
		const reply = event.messageReply || null;
		const replyId = (reply && reply.messageID) || event.replyToMessageId || "";
		if (reply || replyId) {
			let senderID = reply && reply.senderID ? String(reply.senderID) : "";
			if (!senderID && replyId && api && typeof api.getMessage === "function") {
				try {
					const found = await api.getMessage(event.threadID, replyId);
					if (found && found.senderID) senderID = String(found.senderID);
				} catch (e) { /* notFound below */ }
			}
			return message.reply(senderID || getLang("notFound"));
		}
		const mentions = event.mentions || {};
		const mentionIds = Object.keys(mentions).filter(Boolean);
		if (mentionIds.length) {
			return message.reply(mentionIds
				.map((id) => `${String(mentions[id] || "").replace(/^@/, "")}: ${id}`)
				.join("\n"));
		}
		if (!args[0])
			return message.reply(String(event.senderID));
		if (args[0].match(regExCheckURL)) {
			let msg = "";
			for (const link of args) {
				try { msg += `${link} => ${await findUid(link)}\n`; }
				catch (e) { msg += `${link} (ERROR) => ${e.message}\n`; }
			}
			return message.reply(msg.trim());
		}
		return message.reply(getLang("syntaxError"));
	}
};
