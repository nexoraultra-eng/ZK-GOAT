const { getTime, drive } = global.utils;
if (!global.temp.welcomeEvent)
	global.temp.welcomeEvent = {};

// ZK v3.1.1: the bot nickname set on group join used to be
// fire-and-forget — a failed changeNickname vanished with
// no log, so joins showed the welcome message but no
// nickname (live 2026-12-21 18:25 +06). Now the call is
// awaited, logged, and retried once after 3s. Only the
// Facebook error text is logged, never form values.
const NICKNAME_RETRY_DELAY_MS = 3000;

function nicknameErrorText(err) {
	if (!err) return "unknown error";
	const raw = err.message ? String(err.message) : String(err);
	const code = err.code != null ? err.code : err.error;
	const text = raw.replace(/\s+/g, " ").slice(0, 200);
	return code != null && code !== "" ? `${text} (fbCode=${code})` : text;
}

async function setBotNickname(api, nickNameBot, threadID) {
	const botID = api.getCurrentUserID();
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			await api.changeNickname(nickNameBot, threadID, botID);
			console.log(`[ZK Welcome] nickname set thread=${threadID} ok=yes attempt=${attempt}`);
			return true;
		}
		catch (err) {
			console.log(`[ZK Welcome] nickname set thread=${threadID} ok=no attempt=${attempt} error=${nicknameErrorText(err)}`);
			if (attempt === 1)
				await new Promise((resolve) => setTimeout(resolve, NICKNAME_RETRY_DELAY_MS));
		}
	}
	return false;
}

module.exports = {
	config: {
		name: "welcome",
		version: "1.8",
		author: "NTKhang",
		category: "events"
	},

	langs: {
		vi: {
			session1: "sáng",
			session2: "trưa",
			session3: "chiều",
			session4: "tối",
			welcomeMessage: "Cảm ơn bạn đã mời tôi vào nhóm!\nPrefix bot: %1\nĐể xem danh sách lệnh hãy nhập: %1help",
			multiple1: "bạn",
			multiple2: "các bạn",
			defaultWelcomeMessage: "Xin chào {userName}.\nChào mừng bạn đến với {boxName}.\nChúc bạn có buổi {session} vui vẻ!"
		},
		en: {
			session1: "morning",
			session2: "noon",
			session3: "afternoon",
			session4: "evening",
			welcomeMessage: "Thank you for inviting me to the group!\nBot prefix: %1\nTo view the list of commands, please enter: %1help",
			multiple1: "you",
			multiple2: "you guys",
			defaultWelcomeMessage: `Hello {userName}.\nWelcome {multiple} to the chat group: {boxName}\nHave a nice {session} 😊`
		}
	},

	onStart: async ({ threadsData, message, event, api, getLang }) => {
		if (event.logMessageType == "log:subscribe")
			return async function () {
				const hours = getTime("HH");
				const { threadID } = event;
				const { nickNameBot } = global.GoatBot.config;
				const prefix = global.utils.getPrefix(threadID);
				const dataAddedParticipants = event.logMessageData.addedParticipants;
				// if new member is bot
				if (dataAddedParticipants.some((item) => item.userFbId == api.getCurrentUserID())) {
					// Welcome first: a thread with no message
					// yet rejects nickname changes (fbCode
					// 1357031), and the welcome is that first
					// message. A failed welcome send still
					// gets its nickname attempt before the
					// send error propagates.
					let welcomeResult;
					let welcomeError;
					try {
						welcomeResult = await message.send(getLang("welcomeMessage", prefix));
					}
					catch (err) {
						welcomeError = err;
					}
					if (nickNameBot)
						await setBotNickname(api, nickNameBot, threadID);
					if (welcomeError)
						throw welcomeError;
					return welcomeResult;
				}
				// if new member:
				if (!global.temp.welcomeEvent[threadID])
					global.temp.welcomeEvent[threadID] = {
						joinTimeout: null,
						dataAddedParticipants: []
					};

				// push new member to array
				global.temp.welcomeEvent[threadID].dataAddedParticipants.push(...dataAddedParticipants);
				// if timeout is set, clear it
				clearTimeout(global.temp.welcomeEvent[threadID].joinTimeout);

				// set new timeout
				global.temp.welcomeEvent[threadID].joinTimeout = setTimeout(async function () {
					const threadData = await threadsData.get(threadID);
					if (threadData.settings.sendWelcomeMessage == false)
						return;
					const dataAddedParticipants = global.temp.welcomeEvent[threadID].dataAddedParticipants;
					const dataBanned = threadData.data.banned_ban || [];
					const threadName = threadData.threadName;
					const userName = [],
						mentions = [];
					let multiple = false;

					if (dataAddedParticipants.length > 1)
						multiple = true;

					for (const user of dataAddedParticipants) {
						if (dataBanned.some((item) => item.id == user.userFbId))
							continue;
						userName.push(user.fullName);
						mentions.push({
							tag: user.fullName,
							id: user.userFbId
						});
					}
					// {userName}:   name of new member
					// {multiple}:
					// {boxName}:    name of group
					// {threadName}: name of group
					// {session}:    session of day
					if (userName.length == 0) return;
					let { welcomeMessage = getLang("defaultWelcomeMessage") } =
						threadData.data;
					const form = {
						mentions: welcomeMessage.match(/\{userNameTag\}/g) ? mentions : null
					};
					welcomeMessage = welcomeMessage
						.replace(/\{userName\}|\{userNameTag\}/g, userName.join(", "))
						.replace(/\{boxName\}|\{threadName\}/g, threadName)
						.replace(
							/\{multiple\}/g,
							multiple ? getLang("multiple2") : getLang("multiple1")
						)
						.replace(
							/\{session\}/g,
							hours <= 10
								? getLang("session1")
								: hours <= 12
									? getLang("session2")
									: hours <= 18
										? getLang("session3")
										: getLang("session4")
						);

					form.body = welcomeMessage;

					if (threadData.data.welcomeAttachment) {
						const files = threadData.data.welcomeAttachment;
						const attachments = files.reduce((acc, file) => {
							acc.push(drive.getFile(file, "stream"));
							return acc;
						}, []);
						form.attachment = (await Promise.allSettled(attachments))
							.filter(({ status }) => status == "fulfilled")
							.map(({ value }) => value);
					}
					message.send(form);
					delete global.temp.welcomeEvent[threadID];
				}, 1500);
			};
	}
};
