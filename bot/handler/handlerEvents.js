const fs = require("fs-extra");
const nullAndUndefined = [undefined, null];

// v2.9.9 speed rework: pacing context + instant ⏳ for slow
// commands. runWithCommand marks which command is running so
// the reply jitter can skip fast local commands; the ⏳ fires
// the moment a slow command is accepted, before its work
// starts. Both are cosmetic — never let them break dispatch.
let zkAntiSuspend = null;
try {
	zkAntiSuspend = require("../login/zkAntiSuspend.js");
} catch (_) { /* pacing is cosmetic; dispatch must not depend on it */ }

function runCommandPaced(commandName, fn) {
	if (zkAntiSuspend && typeof zkAntiSuspend.runWithCommand === "function")
		return zkAntiSuspend.runWithCommand(commandName, fn);
	return fn();
}


// v3.2.2: command failures degrade to a ❌ reaction only
// (ZK Zihad's rule) — never an error text/stack in chat.
// The full error stays in the server log.
const failureReacted = new Map(); // messageID -> at ms (dedupe: onStart+onChat can both fail on one message)
function fireFailureReaction(message, event) {
	try {
		if (message && typeof message.reaction === "function" && event && event.messageID) {
			const now = Date.now();
			for (const [id, at] of failureReacted) if (now - at > 60000) failureReacted.delete(id);
			if (failureReacted.has(event.messageID)) return;
			failureReacted.set(event.messageID, now);
			const p = message.reaction("❌", event.messageID);
			if (p && typeof p.catch === "function")
				p.catch(() => {});
		}
	} catch (_) { /* cosmetic only */ }
}

// v3.4.5 batch A: sent-message ack ids can be numeric while
// reply/reaction targets arrive as strings (or vice versa).
// Every onReply/onReaction lookup and delete tries the raw
// key, its String form, and its numeric form for digit ids.
function mapKeyVariants(key) {
	if (key == null)
		return [];
	const variants = [key, String(key)];
	if (/^\d+$/.test(String(key)))
		variants.push(Number(key));
	return [...new Set(variants)];
}
function mapGetAny(map, key) {
	if (!map || typeof map.get !== "function")
		return undefined;
	for (const variant of mapKeyVariants(key)) {
		const value = map.get(variant);
		if (value !== undefined)
			return value;
	}
	return undefined;
}
function mapDeleteAny(map, key) {
	if (!map || typeof map.delete !== "function")
		return false;
	let deleted = false;
	for (const variant of mapKeyVariants(key))
		deleted = map.delete(variant) || deleted;
	return deleted;
}

// v3.4.5 install fix: Mirai/older-Goat store commands
// register reply/reaction flows by pushing
// { name, messageID, author, ... } onto
// global.client.handleReply / handleReaction instead of
// the GoatBot maps. Bridge those arrays into the same
// dispatch shape (commandName from name) so an installed
// command's number-reply flow works. Entries are consumed
// on use; the array is capped so a leaky command cannot
// grow it without bound.
function takeLegacyFlow(listName, messageID) {
	try {
		const list = global.client && global.client[listName];
		if (!Array.isArray(list) || messageID == null)
			return undefined;
		if (list.length > 500)
			list.splice(0, list.length - 500);
		const idx = list.findIndex(item => item && String(item.messageID) === String(messageID));
		if (idx === -1)
			return undefined;
		const [entry] = list.splice(idx, 1);
		const commandName = String(entry.commandName || entry.name || "").toLowerCase();
		if (!commandName)
			return undefined;
		return { ...entry, commandName, messageID: String(messageID) };
	} catch (_) {
		return undefined;
	}
}

// v3.4.5 batch A: reaction-driven thread-info refresh is
// capped per thread (see onReaction) so reaction spam in a
// thread with stale adminIDs cannot hammer Facebook.
const REACTION_REFRESH_TTL_MS = 60 * 60 * 1000; // v3.4.7
const reactionRefreshAt = new Map(); // threadID -> last refresh attempt ms

function fireProgressReaction(message, event, commandName) {
	try {
		if (!zkAntiSuspend || !zkAntiSuspend.isSlowCommand(commandName))
			return;
		if (message && typeof message.reaction === "function" && event && event.messageID) {
			const p = message.reaction("⏳", event.messageID);
			if (p && typeof p.catch === "function")
				p.catch(() => {});
		}
	} catch (_) { /* cosmetic only */ }
}

// v2.9.13: whitelist gate + angry-react unsend. Both are
// local modules; if one ever fails to load, dispatch must
// keep working (gate open, no angry unsend) rather than die.
let zkWhitelist = { shouldBlock: () => false };
try {
	zkWhitelist = require("./zkWhitelist.js");
} catch (_) { /* whitelist unavailable -> gate stays open */ }

// v3.1.7: global admin no-prefix mode (bot admins may run
// bare commands everywhere while ON). If the module ever
// fails to load, dispatch keeps prefix-only behaviour.
let zkNoPrefix = { isEnabled: () => false, canUseBare: () => false };
try {
	zkNoPrefix = require("./zkNoPrefix.js");
} catch (_) { /* no-prefix unavailable -> prefix required */ }

let zkAngryUnsend = { trackMessage: () => {}, trackApi: () => {}, handleAngryUnsend: async () => false };
try {
	zkAngryUnsend = require("./zkAngryUnsend.js");
} catch (_) { /* angry unsend unavailable -> reactions flow as before */ }
// const { config } = global.GoatBot;
// const { utils } = global;

function getType(obj) {
	return Object.prototype.toString.call(obj).slice(8, -1);
}

function getRole(threadData, senderID) {
	const adminBot = global.GoatBot.config.adminBot || [];
	if (!senderID)
		return 0;
	const id = String(senderID);
	const adminBox = threadData ? threadData.adminIDs || [] : [];
	const has = (list) => (Array.isArray(list) ? list : []).some((x) => String(x && typeof x === "object" ? x.id : x) === id);
	return has(adminBot) ? 2 : has(adminBox) ? 1 : 0;
}

function getText(type, reason, time, targetID, lang) {
	const utils = global.utils;
	if (type == "userBanned")
		return utils.getText({ lang, head: "handlerEvents" }, "userBanned", reason, time, targetID);
	else if (type == "threadBanned")
		return utils.getText({ lang, head: "handlerEvents" }, "threadBanned", reason, time, targetID);
	else if (type == "onlyAdminBox")
		return utils.getText({ lang, head: "handlerEvents" }, "onlyAdminBox");
	else if (type == "onlyAdminBot")
		return utils.getText({ lang, head: "handlerEvents" }, "onlyAdminBot");
}

function replaceShortcutInLang(text, prefix, commandName) {
	return text
		.replace(/\{(?:p|prefix)\}/g, prefix)
		.replace(/\{(?:n|name)\}/g, commandName)
		.replace(/\{pn\}/g, `${prefix}${commandName}`);
}

function getRoleConfig(utils, command, isGroup, threadData, commandName) {
	let roleConfig;
	if (utils.isNumber(command.config.role)) {
		roleConfig = {
			onStart: command.config.role
		};
	}
	else if (typeof command.config.role == "object" && !Array.isArray(command.config.role)) {
		// v3.4.5 batch A: clone per call — the thread setRole
		// override and the defaults below must never mutate
		// command.config.role (it leaked across threads/calls).
		roleConfig = { ...command.config.role };
		if (!roleConfig.onStart)
			roleConfig.onStart = 0;
	}
	else {
		roleConfig = {
			onStart: 0
		};
	}

	if (isGroup)
		roleConfig.onStart = threadData.data.setRole?.[commandName] ?? roleConfig.onStart;

	for (const key of ["onChat", "onStart", "onReaction", "onReply"]) {
		if (roleConfig[key] == undefined)
			roleConfig[key] = roleConfig.onStart;
	}

	return roleConfig;
	// {
	// 	onChat,
	// 	onStart,
	// 	onReaction,
	// 	onReply
	// }
}

function isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, lang, opts = {}) {
	const config = global.GoatBot.config;
	const { adminBot, hideNotiMessage } = config;
	// v3.4.5 batch A: silent mode for the onChat pre-gate —
	// onChat runs on every message, so a blocked sender must
	// be stopped without a banned/only-admin reply per message
	// (and per onChat command). onStart still notifies.
	const silent = opts && opts.silent === true;
	const notify = (text) => { if (!silent) message.reply(text); };

	// check if user banned
	const infoBannedUser = (userData && userData.banned) || {};
	if (infoBannedUser.status == true) {
		const { reason, date } = infoBannedUser;
		if (hideNotiMessage.userBanned == false)
			notify(getText("userBanned", reason, date, senderID, lang));
		return true;
	}

	// check if only admin bot
	if (
		config.adminOnly.enable == true
		&& !adminBot.includes(senderID)
		&& !config.adminOnly.ignoreCommand.includes(commandName)
	) {
		if (hideNotiMessage.adminOnly == false)
			notify(getText("onlyAdminBot", null, null, null, lang));
		return true;
	}

	// ==========    Check Thread    ========== //
	if (isGroup == true && threadData) {
		const threadDataData = threadData.data || {};
		if (
			threadDataData.onlyAdminBox === true
			&& !(threadData.adminIDs || []).includes(senderID)
			&& !(threadDataData.ignoreCommanToOnlyAdminBox || []).includes(commandName)
		) {
			// check if only admin box
			if (!threadDataData.hideNotiMessageOnlyAdminBox)
				notify(getText("onlyAdminBox", null, null, null, lang));
			return true;
		}

		// check if thread banned
		const infoBannedThread = threadData.banned || {};
		if (infoBannedThread.status == true) {
			const { reason, date } = infoBannedThread;
			if (hideNotiMessage.threadBanned == false)
				notify(getText("threadBanned", reason, date, threadID, lang));
			return true;
		}
	}
	return false;
}


function createGetText2(langCode, pathCustomLang, prefix, command) {
	const commandType = command.config.countDown ? "command" : "command event";
	const commandName = command.config.name;
	let customLang = {};
	let getText2 = () => { };
	if (fs.existsSync(pathCustomLang))
		customLang = require(pathCustomLang)[commandName]?.text || {};
	if (command.langs || customLang || {}) {
		getText2 = function (key, ...args) {
			let lang = command.langs?.[langCode]?.[key] || customLang[key] || "";
			lang = replaceShortcutInLang(lang, prefix, commandName);
			for (let i = args.length - 1; i >= 0; i--)
				lang = lang.replace(new RegExp(`%${i + 1}`, "g"), args[i]);
			return lang || `❌ Can't find text on language "${langCode}" for ${commandType} "${commandName}" with key "${key}"`;
		};
	}
	return getText2;
}

module.exports = function (api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData) {
	return async function (event, message) {

		const { utils, client, GoatBot } = global;
		const { getPrefix, removeHomeDir, log, getTime } = utils;
		const { config, configCommands: { envGlobal, envCommands, envEvents } } = GoatBot;
		const { autoRefreshThreadInfoFirstTime } = config.database;
		let { hideNotiMessage = {} } = config;

		const { body, messageID, threadID, isGroup } = event;

		// Check if has threadID
		if (!threadID)
			return;

		const senderID = event.userID || event.senderID || event.author;

		let threadData = global.db.allThreadData.find(t => t.threadID == threadID);
		let userData = global.db.allUserData.find(u => u.userID == senderID);

		if (!userData && !isNaN(senderID))
			userData = await usersData.create(senderID);

		if (!threadData && !isNaN(threadID)) {
			if (global.temp.createThreadDataError.includes(threadID))
				return;
			threadData = await threadsData.create(threadID);
			global.db.receivedTheFirstMessage[threadID] = true;
		}
		else {
			if (
				autoRefreshThreadInfoFirstTime === true
				&& !global.db.receivedTheFirstMessage[threadID]
			) {
				global.db.receivedTheFirstMessage[threadID] = true;
				// v3.4.4: even when enabled, refresh thread info
				// at most once per 24h per thread (persisted in
				// thread data) — first-message-after-boot refresh
				// was one getThreadInfo Facebook call per active
				// thread on every deploy, and it blocked the reply.
				const lastRefresh = Number(threadData.data?.zkInfoRefreshedAt) || 0;
				if (Date.now() - lastRefresh >= 72 * 60 * 60 * 1000) { // v3.4.7
					const refreshedAt = Date.now();
					threadData.data = { ...(threadData.data || {}), zkInfoRefreshedAt: refreshedAt };
					threadsData.refreshInfo(threadID)
						.then(() => threadsData.set(threadID, { data: { ...(threadData.data || {}), zkInfoRefreshedAt: refreshedAt } }))
						.catch(() => { /* stale info beats a blocked reply */ });
				}
			}
		}

		if (typeof threadData.settings.hideNotiMessage == "object")
			hideNotiMessage = threadData.settings.hideNotiMessage;

		const prefix = getPrefix(threadID);
		// v3.1.7: no-prefix is a GLOBAL admin-only mode, not a
		// per-thread empty prefix. The thread prefix always
		// stays real; bare command words route only for bot
		// admins (role 2) while the mode is ON.
		const isNoPrefix = zkNoPrefix.isEnabled();
		const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const stripCommandPrefix = (bodyText, commandNameText, primaryPrefix) => {
			const candidates = [primaryPrefix];
			if (primaryPrefix === "" && prefix) candidates.push(prefix);
			const names = (Array.isArray(commandNameText) ? commandNameText : [commandNameText]).filter(Boolean);
			for (const candidate of candidates) {
				for (const name of names) {
					const regex = new RegExp(`^${escapeRegExp(candidate)}(\\s+|)${escapeRegExp(name)}`, "i");
					if (regex.test(bodyText)) return bodyText.replace(regex, "").trim();
				}
			}
			return bodyText.replace(new RegExp(`^${escapeRegExp(primaryPrefix)}(\\s+|)${escapeRegExp(names[0] || "")}`, "i"), "").trim();
		};
		const role = getRole(threadData, senderID);

		// Resolve a typed word to a command (name, global
		// alias, or group alias). Shared by the bare-route
		// precompute below and onStart dispatch.
		function resolveCommand(word) {
			if (!word) return null;
			let command = GoatBot.commands.get(word) || GoatBot.commands.get(GoatBot.aliases.get(word));
			if (!command) {
				const aliasesData = threadData.data.aliases || {};
				for (const cmdName in aliasesData) {
					if (aliasesData[cmdName].includes(word)) {
						command = GoatBot.commands.get(cmdName);
						break;
					}
				}
			}
			return command || null;
		}

		// v3.1.7 double-reply guard: handlerAction fires
		// onChat() and onStart() for the same message. When
		// no-prefix routing will dispatch this message as a
		// bare command, the SAME command's onChat bare-word
		// handler (e.g. prefix.js answering "prefix") must
		// not reply a second time. The route is decided
		// once, here, before either handler runs.
		let bareRoute = null; // resolved command name or null
		if (typeof body == "string" && body && prefix && !body.startsWith(prefix) && zkNoPrefix.canUseBare(role)) {
			const firstWord = body.trim().split(/ +/).filter(Boolean)[0]?.toLowerCase();
			const bareCommand = resolveCommand(firstWord);
			if (bareCommand)
				bareRoute = bareCommand.config.name;
		}

		// v3.4.5 batch A: a reply to a registered list/flow
		// (GoatBot.onReply has the target) with a prefixed (or
		// bare-routed) body belongs to onReply alone — onStart
		// and onChat must not also run on the same message
		// (double-run). Plain replies keep the old flow, so
		// number-reply + onChat fallbacks still work.
		const replyTargetID = event.messageReply?.messageID || event.replyToMessageId;
		const hasRegisteredReply = !!replyTargetID && !!mapGetAny(GoatBot.onReply, replyTargetID);
		const replyOwnsMessage = hasRegisteredReply
			&& typeof body == "string" && !!body
			&& (!!bareRoute || (!!prefix && body.startsWith(prefix)));

		const parameters = {
			api, usersData, threadsData, message, event,
			userModel, threadModel, prefix, dashBoardModel,
			globalModel, dashBoardData, globalData, envCommands,
			envEvents, envGlobal, role,
			removeCommandNameFromBody: function removeCommandNameFromBody(body_, prefix_, commandName_) {
				if ([body_, prefix_, commandName_].every(x => nullAndUndefined.includes(x)))
					throw new Error("Please provide body, prefix and commandName to use this function, this function without parameters only support for onStart");
				for (let i = 0; i < arguments.length; i++)
					if (typeof arguments[i] != "string")
						throw new Error(`The parameter "${i + 1}" must be a string, but got "${getType(arguments[i])}"`);

				return stripCommandPrefix(body_, commandName_, prefix_);
			}
		};
		const langCode = threadData.data.lang || config.language || "en";

		// v2.9.13: remember the bot's own sent messageIDs so an
		// admin 😡 reaction can prove bot-ownership even on
		// engines without getMessage (see zkAngryUnsend.js).
		try { zkAngryUnsend.trackMessage(message); if (zkAngryUnsend.trackApi) zkAngryUnsend.trackApi(api); } catch (_) { /* tracking only */ }

		function createMessageSyntaxError(commandName) {
			message.SyntaxError = async function () {
				return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "commandSyntaxError", prefix, commandName));
			};
		}

		/*
			+-----------------------------------------------+
			|							 WHEN CALL COMMAND								|
			+-----------------------------------------------+
		*/
		let isUserCallCommand = false;
		async function onStart() {
			// —————————————— CHECK USE BOT —————————————— //
			if (!body)
				return;
			// v3.4.5 batch A: registered-reply flow owns a
			// prefixed reply body; do not double-run onStart.
			if (replyOwnsMessage)
				return;
			// Prefixed path for everyone; bare path only when
			// the precomputed no-prefix route matched (global
			// mode ON + bot admin + first word is a command).
			let usedPrefix = prefix;
			if (!body.startsWith(prefix)) {
				if (!bareRoute)
					return;
				usedPrefix = "";
			}
			const dateNow = Date.now();
			const args = body.slice(usedPrefix.length).trim().split(/ +/).filter(Boolean);
			if (!args.length)
				return;
			// ————————————  CHECK HAS COMMAND ——————————— //
			let commandName = args.shift().toLowerCase();
			const typedCommandName = commandName;
			let command = resolveCommand(commandName);
			// ————————————— SET COMMAND NAME ————————————— //
			if (command)
				commandName = command.config.name;
			// ————— v2.9.13 WHITELIST GATE ————— //
			// WL on (one global switch): only the bot admin
			// (role >= 2) passes, in every thread; everyone
			// else is silently ignored (no reply, no reaction),
			// so _wl off always works for the bot admin.
			if (zkWhitelist.shouldBlock(role))
				return;
			// ——————— FUNCTION REMOVE COMMAND NAME ———————— //
			function removeCommandNameFromBody(body_, prefix_, commandName_) {
				if (arguments.length) {
					if (typeof body_ != "string")
						throw new Error(`The first argument (body) must be a string, but got "${getType(body_)}"`);
					if (typeof prefix_ != "string")
						throw new Error(`The second argument (prefix) must be a string, but got "${getType(prefix_)}"`);
					if (typeof commandName_ != "string")
						throw new Error(`The third argument (commandName) must be a string, but got "${getType(commandName_)}"`);

					return stripCommandPrefix(body_, commandName_, prefix_);
				}
				else {
					return stripCommandPrefix(body, [typedCommandName, commandName], usedPrefix);
				}
			}
			// —————  CHECK BANNED OR ONLY ADMIN BOX  ————— //
			if (!command) {
				// Bare-routed messages always resolved above, so
				// an unknown command here came through the
				// prefixed path — keep the not-found notice.
				if (usedPrefix === "")
					return;
				if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
					return;
				if (!hideNotiMessage.commandNotFound)
					return await message.reply(
						commandName ?
							utils.getText({ lang: langCode, head: "handlerEvents" }, "commandNotFound", commandName, prefix) :
							utils.getText({ lang: langCode, head: "handlerEvents" }, "commandNotFound2", prefix)
					);
				else
					return true;
			}
			if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
				return;
			// ————————————— CHECK PERMISSION ———————————— //
			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onStart;

			if (needRole > role) {
				if (!hideNotiMessage.needRoleToUseCmd) {
					if (needRole == 1)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdmin", commandName));
					else if (needRole == 2)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdminBot2", commandName));
				}
				else {
					return true;
				}
			}
			// ———————————————— countDown ———————————————— //
			if (!client.countDown[commandName])
				client.countDown[commandName] = {};
			const timestamps = client.countDown[commandName];
			let getCoolDown = command.config.countDown;
			if (!getCoolDown && getCoolDown != 0 || isNaN(getCoolDown))
				getCoolDown = 1;
			const cooldownCommand = getCoolDown * 1000;
			if (timestamps[senderID]) {
				const expirationTime = timestamps[senderID] + cooldownCommand;
				if (dateNow < expirationTime)
					return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "waitingForCommand", ((expirationTime - dateNow) / 1000).toString().slice(0, 3)));
			}
			// ——————————————— RUN COMMAND ——————————————— //
			// v3.4.5 batch A: stamp the cooldown at acceptance,
			// before the command runs — a slow or throwing
			// command must still cool down (stamping after the
			// await let repeats slip through during the run
			// and after every throw).
			timestamps[senderID] = dateNow;
			const time = getTime("DD/MM/YYYY HH:mm:ss");
			isUserCallCommand = true;
			try {
				// analytics command call
				(async () => {
					const analytics = await globalData.get("analytics", "data", {});
					if (!analytics[commandName])
						analytics[commandName] = 0;
					analytics[commandName]++;
					await globalData.set("analytics", analytics, "data");
				})();

				createMessageSyntaxError(commandName);
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				// v2.9.9: ⏳ the instant a slow command is accepted
				// (fire-and-forget — work starts immediately), and
				// mark the pacing context so fast commands skip
				// the reply jitter.
				fireProgressReaction(message, event, commandName);
				await runCommandPaced(commandName, () => command.onStart({
					...parameters,
					args,
					commandName,
					getLang: getText2,
					removeCommandNameFromBody
				}));
				log.info("CALL COMMAND", `${commandName} | ${userData.name} | ${senderID} | ${threadID} | ${args.join(" ")}`);
			}
			catch (err) {
				log.err("CALL COMMAND", `An error occurred when calling the command ${commandName}`, err);
				fireFailureReaction(message, event);
				return;
			}
		}


		/*
		 +------------------------------------------------+
		 |                    ON CHAT                     |
		 +------------------------------------------------+
		*/
		async function onChat() {
			// v2.9.13 whitelist: non-admins get no command
			// handling at all (incl. bare-word triggers like
			// "prefix") while WL is on.
			if (zkWhitelist.shouldBlock(role))
				return;
			// v3.4.5 batch A: registered-reply flow owns a
			// prefixed reply body; do not double-run onChat.
			if (replyOwnsMessage)
				return;
			const allOnChat = GoatBot.onChat || [];
			const args = body ? body.split(/ +/) : [];
			for (const key of allOnChat) {
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;

				// v3.1.7: this message is already dispatched as
				// a bare no-prefix command — its own onChat
				// bare-word handler must not reply twice.
				if (bareRoute && commandName === bareRoute)
					continue;

				// —————————————— CHECK PERMISSION —————————————— //
				const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
				const needRole = roleConfig.onChat;
				if (needRole > role)
					continue;

				// v3.4.5 batch A: banned / only-admin gate
				// BEFORE invoking onChat. Direct-work onChat
				// handlers (work done inline, no returned
				// handler) previously bypassed this check
				// entirely; only returned handlers were gated.
				// Silent: onChat sees every message, so no
				// per-message banned/only-admin reply spam.
				if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, { silent: true }))
					continue;

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				if (getType(command.onChat) == "Function") {
					const defaultOnChat = command.onChat;
					// convert to AsyncFunction
					command.onChat = async function () {
						return defaultOnChat(...arguments);
					};
				}

				command.onChat({
					...parameters,
					isUserCallCommand,
					args,
					commandName,
					getLang: getText2
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
								return;
							try {
								await handler();
								log.info("onChat", `${commandName} | ${userData.name} | ${senderID} | ${threadID} | ${args.join(" ")}`);
							}
							catch (err) {
								log.err("onChat", `An error occurred when calling the command onChat ${commandName}`, err);
								fireFailureReaction(message, event);
							}
						}
					})
					.catch(err => {
						log.err("onChat", `An error occurred when calling the command onChat ${commandName}`, err);
					});
			}
		}


		/*
		 +------------------------------------------------+
		 |                   ON ANY EVENT                 |
		 +------------------------------------------------+
		*/
		async function onAnyEvent() {
			// v3.4.5 batch A: whitelist gate — while WL is on,
			// non-admins trigger no event handlers either.
			// WL off: shouldBlock is false, members unaffected
			// (welcome etc. keep working).
			if (zkWhitelist.shouldBlock(role))
				return;
			const allOnAnyEvent = GoatBot.onAnyEvent || [];
			let args = [];
			if (typeof event.body == "string" && (event.body.startsWith(prefix) || bareRoute))
				args = event.body.split(/ +/);

			for (const key of allOnAnyEvent) {
				if (typeof key !== "string")
					continue;
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, command);

				if (getType(command.onAnyEvent) == "Function") {
					const defaultOnAnyEvent = command.onAnyEvent;
					// convert to AsyncFunction
					command.onAnyEvent = async function () {
						return defaultOnAnyEvent(...arguments);
					};
				}

				command.onAnyEvent({
					...parameters,
					args,
					commandName,
					getLang: getText2
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							try {
								await handler();
								log.info("onAnyEvent", `${commandName} | ${senderID} | ${userData.name} | ${threadID}`);
							}
							catch (err) {
								/* v3.2.2: log-only — onAnyEvent is not user-invoked, no ❌ spam */
								log.err("onAnyEvent", `An error occurred when calling the command onAnyEvent ${commandName}`, err);
							}
						}
					})
					.catch(err => {
						log.err("onAnyEvent", `An error occurred when calling the command onAnyEvent ${commandName}`, err);
					});
			}
		}

		/*
		 +------------------------------------------------+
		 |                  ON FIRST CHAT                 |
		 +------------------------------------------------+
		*/
		async function onFirstChat() {
			if (zkWhitelist.shouldBlock(role))
				return;
			const allOnFirstChat = GoatBot.onFirstChat || [];
			const args = body ? body.split(/ +/) : [];

			for (const itemOnFirstChat of allOnFirstChat) {
				const { commandName, threadIDsChattedFirstTime } = itemOnFirstChat;
				if (threadIDsChattedFirstTime.includes(threadID))
					continue;
				const command = GoatBot.commands.get(commandName);
				if (!command)
					continue;

				itemOnFirstChat.threadIDsChattedFirstTime.push(threadID);
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				if (getType(command.onFirstChat) == "Function") {
					const defaultOnFirstChat = command.onFirstChat;
					// convert to AsyncFunction
					command.onFirstChat = async function () {
						return defaultOnFirstChat(...arguments);
					};
				}

				command.onFirstChat({
					...parameters,
					isUserCallCommand,
					args,
					commandName,
					getLang: getText2
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
								return;
							try {
								await handler();
								log.info("onFirstChat", `${commandName} | ${userData.name} | ${senderID} | ${threadID} | ${args.join(" ")}`);
							}
							catch (err) {
								log.err("onFirstChat", `An error occurred when calling the command onFirstChat ${commandName}`, err);
							}
						}
					})
					.catch(err => {
						log.err("onFirstChat", `An error occurred when calling the command onFirstChat ${commandName}`, err);
					});
			}
		}


		/* 
		 +------------------------------------------------+
		 |                    ON REPLY                    |
		 +------------------------------------------------+
		*/
		async function onReply() {
			// v3.0.1: number-reply routing reads the same
			// normalized reply target — nested
			// messageReply first, flat accessor as fallback,
			// so a spelling miss cannot strand sing/tiktok/
			// ytb number replies.
			if (!replyTargetID)
				return;
			const { onReply } = GoatBot;
			// v3.4.5: ack messageIDs can be numeric while the
			// reply target is a string — try raw + String +
			// numeric key forms.
			const Reply = mapGetAny(onReply, replyTargetID) || takeLegacyFlow("handleReply", replyTargetID);
			if (!Reply)
				return;
			// v2.9.13 whitelist: reply-choose flows are command
			// use too — silently drop non-admin replies.
			if (zkWhitelist.shouldBlock(role))
				return;
			// v3.4.5 batch A: delete the reply TARGET entry
			// (the registered list message, both key types),
			// not this replying message's own id.
			Reply.delete = () => mapDeleteAny(onReply, replyTargetID);
			const commandName = Reply.commandName;
			if (!commandName) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommandName"));
				return log.err("onReply", `Can't find command name to execute this reply!`, Reply);
			}
			const command = GoatBot.commands.get(commandName);
			if (!command) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommand", commandName));
				return log.err("onReply", `Command "${commandName}" not found`, Reply);
			}

			// —————————————— CHECK PERMISSION —————————————— //
			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onReply;
			if (needRole > role) {
				if (!hideNotiMessage.needRoleToUseCmdOnReply) {
					if (needRole == 1)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdminToUseOnReply", commandName));
					else if (needRole == 2)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdminBot2ToUseOnReply", commandName));
				}
				else {
					return true;
				}
			}

			const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
			const time = getTime("DD/MM/YYYY HH:mm:ss");
			try {
				if (!command)
					throw new Error(`Cannot find command with commandName: ${commandName}`);
				const args = body ? body.split(/ +/) : [];
				createMessageSyntaxError(commandName);
				if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
					return;
				// v2.9.9: reply-choose on a download command starts
				// work now — ⏳ immediately, jitter context set.
				fireProgressReaction(message, event, commandName);
				await runCommandPaced(commandName, () => command.onReply({
					...parameters,
					Reply,
					args,
					commandName,
					getLang: getText2
				}));
				log.info("onReply", `${commandName} | ${userData.name} | ${senderID} | ${threadID} | ${args.join(" ")}`);
			}
			catch (err) {
				log.err("onReply", `An error occurred when calling the command onReply ${commandName}`, err);
				fireFailureReaction(message, event);
			}
		}


		/*
		 +------------------------------------------------+
		 |                   ON REACTION                  |
		 +------------------------------------------------+
		*/
		async function onReaction() {
			// v2.9.13: admin 😡 on a bot message -> unsend it.
			// Runs before the registered-reaction flow and is
			// admin-only inside the helper, so it is safe under
			// the whitelist too (admins pass the gate anyway).
			// Reaction events carry the REACTOR in event.userID
			// (event.senderID is the reacted message's author),
			// so the role for everything in this flow is
			// computed from userID — never senderID.
			const reactorID = event.userID || senderID;
			let reactorRole = getRole(threadData, reactorID);
			// v3.4.3: live admin 😡 arrived with the admin id
			// in senderID (skip-role fired). Compute roles for
			// BOTH ids; zkAngryUnsend accepts the admin proof
			// from either field (member 😡 still does nothing).
			let senderRole = getRole(threadData, event.senderID);
			// v3.4.5 batch A: only an angry reaction (admin
			// unsend proof) or a registered reaction flow can
			// need fresh adminIDs — every other reaction (the
			// common case: members reacting with ❤️/👍) must
			// not trigger a Facebook getThreadInfo call. Even
			// then, at most once per thread per TTL window.
			const isAngryReaction = typeof zkAngryUnsend.isAngry === "function"
				? zkAngryUnsend.isAngry(event)
				: (Number(event.reactionID) === 5 || String(event.reaction || "").replace(/\uFE0F/g, "").trim() === "\u{1F621}");
			const registeredReaction = mapGetAny(GoatBot.onReaction, messageID);
			if ((isAngryReaction || registeredReaction)
				&& Math.max(reactorRole, senderRole) < 1
				&& threadsData && typeof threadsData.refreshInfo === "function"
				&& Date.now() - (reactionRefreshAt.get(String(threadID)) || 0) >= REACTION_REFRESH_TTL_MS) {
				// threadData.adminIDs can be stale/empty right
				// after a restart (fresh instance, thread row
				// just created) — refresh once and recompute so
				// a real thread admin is not read as role 0.
				reactionRefreshAt.set(String(threadID), Date.now());
				if (reactionRefreshAt.size > 1000) {
					for (const [tid, at] of reactionRefreshAt)
						if (Date.now() - at >= REACTION_REFRESH_TTL_MS) reactionRefreshAt.delete(tid);
				}
				try {
					const fresh = await threadsData.refreshInfo(threadID);
					if (fresh) {
						threadData = fresh;
						reactorRole = getRole(threadData, reactorID);
						senderRole = getRole(threadData, event.senderID);
					}
				} catch (_) { /* keep the role we have */ }
			}
			try {
				const botID = api && typeof api.getCurrentUserID === "function" ? api.getCurrentUserID() : null;
				const unsent = await zkAngryUnsend.handleAngryUnsend({
					event, role: reactorRole, api, message, botID, log,
					roles: { [String(event.userID || "")]: reactorRole, [String(event.senderID || "")]: senderRole }
				});
				if (unsent)
					return;
			} catch (_) { /* never break reaction dispatch */ }
			// v2.9.13 whitelist: registered reaction flows
			// (e.g. prefix react-to-confirm) are command use.
			if (zkWhitelist.shouldBlock(reactorRole))
				return;
			const { onReaction } = GoatBot;
			// v3.4.5 batch A: raw + String + numeric key forms
			// (ack ids can be numeric, reaction targets string).
			const Reaction = registeredReaction || mapGetAny(onReaction, messageID) || takeLegacyFlow("handleReaction", messageID);
			if (!Reaction)
				return;
			Reaction.delete = () => mapDeleteAny(onReaction, messageID);
			const commandName = Reaction.commandName;
			if (!commandName) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommandName"));
				return log.err("onReaction", `Can't find command name to execute this reaction!`, Reaction);
			}
			const command = GoatBot.commands.get(commandName);
			if (!command) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommand", commandName));
				return log.err("onReaction", `Command "${commandName}" not found`, Reaction);
			}

			// —————————————— CHECK PERMISSION —————————————— //
			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onReaction;
			if (needRole > reactorRole) {
				if (!hideNotiMessage.needRoleToUseCmdOnReaction) {
					if (needRole == 1)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdminToUseOnReaction", commandName));
					else if (needRole == 2)
						return await message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "onlyAdminBot2ToUseOnReaction", commandName));
				}
				else {
					return true;
				}
			}
			// —————————————————————————————————————————————— //

			const time = getTime("DD/MM/YYYY HH:mm:ss");
			try {
				if (!command)
					throw new Error(`Cannot find command with commandName: ${commandName}`);
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const args = [];
				createMessageSyntaxError(commandName);
				if (isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode))
					return;
				await command.onReaction({
					...parameters,
					role: reactorRole,
					Reaction,
					args,
					commandName,
					getLang: getText2
				});
				log.info("onReaction", `${commandName} | ${userData.name} | ${senderID} | ${threadID} | ${event.reaction}`);
			}
			catch (err) {
				log.err("onReaction", `An error occurred when calling the command onReaction ${commandName}`, err);
				fireFailureReaction(message, event);
			}
		}


		/*
		 +------------------------------------------------+
		 |                 EVENT COMMAND                  |
		 +------------------------------------------------+
		*/
		async function handlerEvent() {
			// v3.4.5 batch A: whitelist gate (see onAnyEvent).
			if (zkWhitelist.shouldBlock(role))
				return;
			const { author } = event;
			const allEventCommand = GoatBot.eventCommands.entries();
			for (const [key] of allEventCommand) {
				const getEvent = GoatBot.eventCommands.get(key);
				if (!getEvent)
					continue;
				const commandName = getEvent.config.name;
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, getEvent);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				try {
					const handler = await getEvent.onStart({
						...parameters,
						commandName,
						getLang: getText2
					});
					if (typeof handler == "function") {
						await handler();
						log.info("EVENT COMMAND", `Event: ${commandName} | ${author} | ${userData.name} | ${threadID}`);
					}
				}
				catch (err) {
					log.err("EVENT COMMAND", `An error occurred when calling the command event ${commandName}`, err);
					fireFailureReaction(message, event);
				}
			}
		}


		/*
		 +------------------------------------------------+
		 |                    ON EVENT                    |
		 +------------------------------------------------+
		*/
		async function onEvent() {
			// v3.4.5 batch A: whitelist gate (see onAnyEvent).
			if (zkWhitelist.shouldBlock(role))
				return;
			const allOnEvent = GoatBot.onEvent || [];
			const args = [];
			const { author } = event;
			for (const key of allOnEvent) {
				if (typeof key !== "string")
					continue;
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, command);

				if (getType(command.onEvent) == "Function") {
					const defaultOnEvent = command.onEvent;
					// convert to AsyncFunction
					command.onEvent = async function () {
						return defaultOnEvent(...arguments);
					};
				}

				command.onEvent({
					...parameters,
					args,
					commandName,
					getLang: getText2
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							try {
								await handler();
								log.info("onEvent", `${commandName} | ${author} | ${userData.name} | ${threadID}`);
							}
							catch (err) {
								/* v3.2.2: log-only — group events are not user-invoked commands */
								log.err("onEvent", `An error occurred when calling the command onEvent ${commandName}`, err);
							}
						}
					})
					.catch(err => {
						log.err("onEvent", `An error occurred when calling the command onEvent ${commandName}`, err);
					});
			}
		}

		/*
		 +------------------------------------------------+
		 |                    PRESENCE                    |
		 +------------------------------------------------+
		*/
		async function presence() {
			// Your code here
		}

		/*
		 +------------------------------------------------+
		 |                  READ RECEIPT                  |
		 +------------------------------------------------+
		*/
		async function read_receipt() {
			// Your code here
		}

		/*
		 +------------------------------------------------+
		 |                   		 TYP                    	|
		 +------------------------------------------------+
		*/
		async function typ() {
			// Your code here
		}

		return {
			// v3.4.5 batch A: handlerAction sequences on these
			// (registered reply + prefixed body -> onReply only).
			hasRegisteredReply,
			replyOwnsMessage,
			onAnyEvent,
			onFirstChat,
			onChat,
			onStart,
			onReaction,
			onReply,
			onEvent,
			handlerEvent,
			presence,
			read_receipt,
			typ
		};
	};
};