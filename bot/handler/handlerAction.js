const createFuncMessage = global.utils.message;
const handlerCheckDB = require("./handlerCheckData.js");

module.exports = (api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData) => {
	const handlerEvents = require(process.env.NODE_ENV == 'development' ? "./handlerEvents.dev.js" : "./handlerEvents.js")(api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData);

	// v3.4.5 batch A: every sub-handler is async — a rejection
	// must be caught here, never surface as an unhandled
	// rejection that can take the listener down.
	function runHandler(name, fn) {
		try {
			const result = typeof fn === "function" ? fn() : undefined;
			if (result && typeof result.catch === "function")
				result.catch((err) => {
					try { global.utils.log.err("HANDLER", `An error occurred in ${name}`, err); } catch (_) { /* log only */ }
				});
		} catch (err) {
			try { global.utils.log.err("HANDLER", `An error occurred in ${name}`, err); } catch (_) { /* log only */ }
		}
	}

	return async function (event) {
		// Check if the bot is in the inbox and anti inbox is enabled
		if (
			global.GoatBot.config.antiInbox == true &&
			(event.senderID == event.threadID || event.userID == event.senderID || event.isGroup == false) &&
			(event.senderID || event.userID || event.isGroup == false)
		)
			return;

		const message = createFuncMessage(api, event);

		try {
			await handlerCheckDB(usersData, threadsData, event);
		} catch (err) {
			try { global.utils.log.err("HANDLER", "An error occurred in handlerCheckData", err); } catch (_) { /* log only */ }
		}
		let handlerChat;
		try {
			handlerChat = await handlerEvents(event, message);
		} catch (err) {
			try { global.utils.log.err("HANDLER", "An error occurred in handlerEvents", err); } catch (_) { /* log only */ }
			return;
		}
		if (!handlerChat)
			return;

		const {
			onAnyEvent, onFirstChat, onStart, onChat,
			onReply, onEvent, handlerEvent, onReaction,
			typ, presence, read_receipt,
			replyOwnsMessage
		} = handlerChat;


		runHandler("onAnyEvent", onAnyEvent);
		switch (event.type) {
			case "message":
			case "message_reply":
				// v3.4.5 batch A: a reply to a registered
				// list/flow with a prefixed body is owned by
				// onReply — onChat/onStart must not double-run
				// on the same message. (handlerEvents also
				// guards this; sequencing here keeps dispatch
				// correct even if a handler is called directly.)
				runHandler("onFirstChat", onFirstChat);
				if (!replyOwnsMessage) {
					runHandler("onChat", onChat);
					runHandler("onStart", onStart);
				}
				runHandler("onReply", onReply);
				break;
			case "message_unsend":
				// v3.4.5 batch A: an unsend is not a new
				// message — never dispatch it to
				// onChat/onStart/onReply (a deleted command
				// must not run). onAnyEvent above still sees it.
				break;
			case "event":
				runHandler("handlerEvent", handlerEvent);
				runHandler("onEvent", onEvent);
				break;
			case "message_reaction":
				runHandler("onReaction", onReaction);
				break;
			case "typ":
				runHandler("typ", typ);
				break;
			case "presence":
				runHandler("presence", presence);
				break;
			case "read_receipt":
				runHandler("read_receipt", read_receipt);
				break;
			// case "friend_request_received":
			// { /* code block */ }
			// break;

			// case "friend_request_cancel"
			// { /* code block */ }
			// break;
			default:
				break;
		}
	};
};
