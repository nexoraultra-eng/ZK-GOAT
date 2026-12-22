const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const cheerio = require("cheerio");
const { client } = global;

const { configCommands } = global.GoatBot;
const { log, loading, removeHomeDir } = global.utils;

function getDomain(url) {
	const regex = /^(?:https?:\/\/)?(?:[^@\n]+@)?(?:www\.)?([^:/\n]+)/im;
	const match = url.match(regex);
	return match ? match[1] : null;
}

// ZK Bot v2.2: fetch-first code download (axios fallback for old Node).
// API re-verify (2026-12-18): the fetch path now carries the same
// 30s deadline the axios fallback always had.
async function fetchCodeText(url) {
	if (typeof fetch === "function") {
		const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout
			? AbortSignal.timeout(30000)
			: undefined;
		const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36" }, signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	}
	const res = await axios.get(url, { timeout: 30000 });
	return String(res.data);
}

function isURL(str) {
	try {
		new URL(str);
		return true;
	}
	catch (e) {
		return false;
	}
}

module.exports = {
	config: {
		name: "cmd",
		version: "1.17",
		author: "NTKhang",
		countDown: 5,
		role: 2,
		description: {
			vi: "Quản lý các tệp lệnh của bạn",
			en: "Manage your command files"
		},
		category: "owner",
		guide: {
			vi: "   {pn} load <tên file lệnh>"
				+ "\n   {pn} loadAll"
				+ "\n   {pn} install <url> <tên file lệnh>: Tải xuống và cài đặt một tệp lệnh từ một url, url là đường dẫn đến tệp lệnh (raw)"
				+ "\n   {pn} install <tên file lệnh> <code>: Tải xuống và cài đặt một tệp lệnh từ một code, code là mã của lệnh",
			en: "   {pn} load <command file name>"
				+ "\n   {pn} loadAll"
				+ "\n   {pn} install <url> <command file name>: Download and install a command file from a url, url is the path to the file (raw)"
				+ "\n   {pn} install <command file name> <code>: Download and install a command file from a code, code is the code of the command"
		}
	},

	langs: {
		vi: {
			missingFileName: "⚠️ | Vui lòng nhập vào tên lệnh bạn muốn reload",
			loaded: "✅ | Đã load command \"%1\" thành công",
			loadedError: "❌ | Load command \"%1\" thất bại với lỗi\n%2: %3",
			loadedSuccess: "✅ | Đã load thành công (%1) command",
			loadedFail: "❌ | Load thất bại (%1) command\n%2",
			openConsoleToSeeError: "👀 | Hãy mở console để xem chi tiết lỗi",
			missingCommandNameUnload: "⚠️ | Vui lòng nhập vào tên lệnh bạn muốn unload",
			unloaded: "✅ | Đã unload command \"%1\" thành công",
			unloadedError: "❌ | Unload command \"%1\" thất bại với lỗi\n%2: %3",
			missingUrlCodeOrFileName: "⚠️ | Vui lòng nhập vào url hoặc code và tên file lệnh bạn muốn cài đặt",
			missingUrlOrCode: "⚠️ | Vui lòng nhập vào url hoặc code của tệp lệnh bạn muốn cài đặt",
			missingFileNameInstall: "⚠️ | Vui lòng nhập vào tên file để lưu lệnh (đuôi .js)",
			invalidUrl: "⚠️ | Vui lòng nhập vào url hợp lệ",
			invalidUrlOrCode: "⚠️ | Không thể lấy được mã lệnh",
			alreadExist: "⚠️ | File lệnh đã tồn tại, bạn có chắc chắn muốn ghi đè lên file lệnh cũ không?\nThả cảm xúc bất kì vào tin nhắn này để tiếp tục",
			installed: "✅ | Đã cài đặt command \"%1\" thành công, file lệnh được lưu tại %2",
			installedError: "❌ | Cài đặt command \"%1\" thất bại với lỗi\n%2: %3",
			missingFile: "⚠️ | Không tìm thấy tệp lệnh \"%1\"",
			invalidFileName: "⚠️ | Tên tệp lệnh không hợp lệ",
			unloadedFile: "✅ | Đã unload lệnh \"%1\""
		},
		en: {
			missingFileName: "⚠️ | Please enter the command name you want to reload",
			loaded: "✅ | Loaded command \"%1\" successfully",
			loadedError: "❌ | Failed to load command \"%1\" with error\n%2: %3",
			loadedSuccess: "✅ | Loaded successfully (%1) command",
			loadedFail: "❌ | Failed to load (%1) command\n%2",
			openConsoleToSeeError: "👀 | Open console to see error details",
			missingCommandNameUnload: "⚠️ | Please enter the command name you want to unload",
			unloaded: "✅ | Unloaded command \"%1\" successfully",
			unloadedError: "❌ | Failed to unload command \"%1\" with error\n%2: %3",
			missingUrlCodeOrFileName: "⚠️ | Please enter the url or code and command file name you want to install",
			missingUrlOrCode: "⚠️ | Please enter the url or code of the command file you want to install",
			missingFileNameInstall: "⚠️ | Please enter the file name to save the command (with .js extension)",
			invalidUrl: "⚠️ | Please enter a valid url",
			invalidUrlOrCode: "⚠️ | Unable to get command code",
			alreadExist: "⚠️ | The command file already exists, are you sure you want to overwrite the old command file?\nReact to this message to continue",
			installed: "✅ | Installed command \"%1\" successfully, the command file is saved at %2",
			installedError: "❌ | Failed to install command \"%1\" with error\n%2: %3",
			missingFile: "⚠️ | Command file \"%1\" not found",
			invalidFileName: "⚠️ | Invalid command file name",
			unloadedFile: "✅ | Unloaded command \"%1\""
		}
	},

	onStart: async ({ args, message, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, event, commandName, getLang }) => {
		const { unloadScripts, loadScripts } = global.utils;
		if (
			args[0] == "load"
			&& args.length == 2
		) {
			if (!args[1])
				return message.reply(getLang("missingFileName"));
			const infoLoad = loadScripts("cmds", args[1], log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang);
			if (infoLoad.status == "success")
				message.reply(getLang("loaded", infoLoad.name));
			else {
				message.reply(
					getLang("loadedError", infoLoad.name, infoLoad.error.name, infoLoad.error.message)
					+ "\n" + infoLoad.error.stack
				);
				console.log(infoLoad.errorWithThoutRemoveHomeDir);
			}
		}
		else if (
			(args[0] || "").toLowerCase() == "loadall"
			|| (args[0] == "load" && args.length > 2)
		) {
			const fileNeedToLoad = args[0].toLowerCase() == "loadall" ?
				fs.readdirSync(__dirname)
					.filter(file =>
						file.endsWith(".js") &&
						!file.endsWith(".eg.js") &&
						(process.env.NODE_ENV == "development" ? true : !file.endsWith(".dev.js")) &&
						!configCommands.commandUnload?.includes(file)
					)
					.map(item => item = item.split(".")[0]) :
				args.slice(1);
			const arraySucces = [];
			const arrayFail = [];

			for (const fileName of fileNeedToLoad) {
				const infoLoad = loadScripts("cmds", fileName, log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang);
				if (infoLoad.status == "success")
					arraySucces.push(fileName);
				else
					arrayFail.push(` ❗ ${fileName} => ${infoLoad.error.name}: ${infoLoad.error.message}`);
			}

			let msg = "";
			if (arraySucces.length > 0)
				msg += getLang("loadedSuccess", arraySucces.length);
			if (arrayFail.length > 0) {
				msg += (msg ? "\n" : "") + getLang("loadedFail", arrayFail.length, arrayFail.join("\n"));
				msg += "\n" + getLang("openConsoleToSeeError");
			}

			message.reply(msg);
		}
		else if (args[0] == "unload") {
			if (!args[1])
				return message.reply(getLang("missingCommandNameUnload"));
			const infoUnload = unloadScripts("cmds", args[1], configCommands, getLang);
			infoUnload.status == "success" ?
				message.reply(getLang("unloaded", infoUnload.name)) :
				message.reply(getLang("unloadedError", infoUnload.name, infoUnload.error.name, infoUnload.error.message));
		}
		else if (args[0] == "install") {
			let url = args[1];
			let fileName = args[2];
			let rawCode;

			if (!url || !fileName)
				return message.reply(getLang("missingUrlCodeOrFileName"));

			if (
				url.endsWith(".js")
				&& !isURL(url)
			) {
				const tmp = fileName;
				fileName = url;
				url = tmp;
			}

			if (url.match(/(https?:\/\/(?:www\.|(?!www)))/)) {
				global.utils.log.dev("install", "url", url);
				if (!fileName || !fileName.endsWith(".js"))
					return message.reply(getLang("missingFileNameInstall"));

				const domain = getDomain(url);
				if (!domain)
					return message.reply(getLang("invalidUrl"));

				if (domain == "pastebin.com") {
					const regex = /https:\/\/pastebin\.com\/(?!raw\/)(.*)/;
					if (url.match(regex))
						url = url.replace(regex, "https://pastebin.com/raw/$1");
					if (url.endsWith("/"))
						url = url.slice(0, -1);
				}
				else if (domain == "github.com") {
					const regex = /https:\/\/github\.com\/(.*)\/blob\/(.*)/;
					if (url.match(regex))
						url = url.replace(regex, "https://raw.githubusercontent.com/$1/$2");
				}

				try {
					rawCode = await fetchCodeText(url);
				} catch (err) {
					return message.reply(getLang("invalidUrlOrCode") + ` (${err.message || err})`);
				}

				if (domain == "savetext.net") {
					const $ = cheerio.load(rawCode);
					rawCode = $("#content").text();
				}
			}
			else {
				global.utils.log.dev("install", "code", args.slice(1).join(" "));
				if (args[args.length - 1].endsWith(".js")) {
					fileName = args[args.length - 1];
					rawCode = event.body.slice(event.body.indexOf('install') + 7, event.body.indexOf(fileName) - 1);
				}
				else if (args[1].endsWith(".js")) {
					fileName = args[1];
					rawCode = event.body.slice(event.body.indexOf(fileName) + fileName.length + 1);
				}
				else
					return message.reply(getLang("missingFileNameInstall"));
			}

			if (!rawCode)
				return message.reply(getLang("invalidUrlOrCode"));

			if (fs.existsSync(path.join(__dirname, fileName)))
				return message.reply(getLang("alreadExist"), (err, info) => {
					global.GoatBot.onReaction.set(info.messageID, {
						commandName,
						messageID: info.messageID,
						type: "install",
						author: event.senderID,
						data: {
							fileName,
							rawCode
						}
					});
				});
			else {
				const infoLoad = await loadScriptsWithPackages(["cmds", fileName, log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang, rawCode]);
				infoLoad.status == "success" ?
					message.reply(getLang("installed", infoLoad.name, path.join(__dirname, fileName).replace(process.cwd(), ""))) :
					message.reply(getLang("installedError", infoLoad.name, infoLoad.error.name, infoLoad.error.message));
			}
		}
		else
			message.SyntaxError();
	},

	onReaction: async function ({ Reaction, message, event, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang }) {
		const { loadScripts } = global.utils;
		const { author, data: { fileName, rawCode } } = Reaction;
		if (event.userID != author)
			return;
		const infoLoad = await loadScriptsWithPackages(["cmds", fileName, log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang, rawCode]);
		infoLoad.status == "success" ?
			message.reply(getLang("installed", infoLoad.name, path.join(__dirname, fileName).replace(process.cwd(), ""))) :
			message.reply(getLang("installedError", infoLoad.name, infoLoad.error.name, infoLoad.error.message));
	}
};

// Hot loader (shared by _cmd load/install, _event and
// GoatStore install). v3.4.5 install fix: registration
// is transactional and shape-normalized via
// zkCommandCompat — mixed-case names/aliases, string
// aliases, missing category, run/handle* handlers,
// role/countDown variants all register in the one shape
// the handler looks up. A failed load mutates nothing:
// the previous registration (if any) keeps working.
// Missing npm packages are NOT installed here (sync
// shell npm froze the bot and was injectable via the
// package name); callers ensure them bounded/async
// first (GoatStore install, _cmd install below).
const compat = require("./assets/zkCommandCompat.js");

// Load, installing a missing npm package (bounded,
// shell-free) only when the require actually fails —
// optional try/catch requires never force an install.
async function loadScriptsWithPackages(args) {
	let infoLoad = loadScripts(...args);
	const tried = new Set();
	while (infoLoad.status != "success" && infoLoad.error) {
		const match = /missing package "([^"]+)"/.exec(infoLoad.error.message || "") ||
			/Cannot find module '([^']+)'/.exec(infoLoad.error.message || "");
		if (!match)
			break;
		const spec = match[1];
		const root = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
		if (spec.startsWith(".") || spec.startsWith("/") || !compat.isValidPackageName(root) ||
			tried.has(root) || tried.size >= compat.MAX_PACKAGES)
			break;
		tried.add(root);
		let declared = new Set();
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
			declared = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})]);
		} catch (_) { /* install what is missing */ }
		try {
			await compat.ensurePackages([root], { rootDir: process.cwd(), declared });
		} catch (_) {
			break; // loader error already names the package
		}
		infoLoad = loadScripts(...args);
	}
	return infoLoad;
}

function saveConfigCommands(configCommands) {
	// Best effort only: a config write failure must never
	// fail a load that already registered (that left the
	// command in memory, the file deleted by the store,
	// and no registry row — installed but broken).
	try {
		const dir = global.client && global.client.dirConfigCommands;
		if (dir)
			fs.writeFileSync(dir, JSON.stringify(configCommands, null, 2));
	} catch (_) { /* config persistence is not registration */ }
}

function loadScripts(folder, fileName, log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang, rawCode, opts = {}) {
	const { GoatBot } = global;
	const setMap = folder == "cmds" ? "commands" : "eventCommands";
	const typeEnvCommand = folder == "cmds" ? "envCommands" : "envEvents";
	const commandType = folder == "cmds" ? "command" : "event command";
	const filesPathKey = folder == "cmds" ? "commandFilesPath" : "eventCommandsFilesPath";
	if (!Array.isArray(GoatBot[filesPathKey]))
		GoatBot[filesPathKey] = [];
	for (const list of ["onChat", "onFirstChat", "onEvent", "onAnyEvent"])
		if (!Array.isArray(GoatBot[list]))
			GoatBot[list] = [];
	if (!GoatBot.aliases)
		GoatBot.aliases = new Map();
	if (!GoatBot[setMap])
		GoatBot[setMap] = new Map();

	// Basename only: a fileName must never escape scripts/.
	fileName = path.basename(String(fileName || "")).replace(/\.js$/i, "");
	let pathCommand = path.normalize(process.cwd() + `/scripts/${folder}/${fileName}.js`);
	if (process.env.NODE_ENV == "development") {
		const devPath = path.normalize(process.cwd() + `/scripts/${folder}/${fileName}.dev.js`);
		if (fs.existsSync(devPath))
			pathCommand = devPath;
	}

	try {
		if (!fileName)
			throw new Error("missing file name");
		if (rawCode)
			fs.writeFileSync(pathCommand, rawCode);
		if (!fs.existsSync(pathCommand))
			throw new Error(`file "${fileName}.js" not found`);

		// Previous registration for THIS file (by location),
		// whatever name it used — a renamed reinstall must
		// not leave the old name/aliases/hooks behind.
		let previousName = null;
		let previousCommand = null;
		for (const [key, value] of GoatBot[setMap].entries()) {
			if (value && value.location && path.normalize(value.location) == pathCommand) {
				previousName = key;
				previousCommand = value;
				break;
			}
		}
		const previousCache = (() => {
			try { return require.cache[require.resolve(pathCommand)]; } catch (_) { return undefined; }
		})();

		let command;
		compat.ensureLegacyGlobals();
		try {
			delete require.cache[require.resolve(pathCommand)];
			command = require(pathCommand);
		} catch (err) {
			// Restore the old module in cache so the still-
			// registered previous command stays consistent.
			try {
				if (previousCache)
					require.cache[require.resolve(pathCommand)] = previousCache;
			} catch (_) { /* cache restore is best effort */ }
			if (err && err.code == "MODULE_NOT_FOUND") {
				const missing = /Cannot find module '([^']+)'/.exec(err.message || "");
				throw new Error(missing
					? `missing package "${missing[1]}" — install it via _goatstore install or npm`
					: err.message);
			}
			throw err;
		}
		command.location = pathCommand;

		// Normalize BEFORE any registry mutation.
		const normalized = compat.normalizeCommand(command, {
			fallbackName: opts.fallbackName || fileName,
			lenient: true,
			kind: folder == "cmds" ? "command" : "event"
		});
		const scriptName = normalized.name;
		const configCommand = command.config;

		// Duplicate name owned by a DIFFERENT file: refuse,
		// mutate nothing (never shadow a built-in).
		const existing = GoatBot[setMap].get(scriptName);
		if (existing && existing !== previousCommand &&
			(!existing.location || path.normalize(existing.location) != pathCommand))
			throw new Error(`${commandType} name "${scriptName}" is already exist in command "${removeHomeDir(existing.location || "")}"`);

		// Alias collisions drop the alias, not the command.
		const keptAliases = [];
		const droppedAliases = [];
		for (const alias of normalized.aliases) {
			if (Array.isArray(opts.droppedAliases) && opts.droppedAliases.includes(alias)) {
				droppedAliases.push(alias);
				continue;
			}
			const owner = GoatBot.aliases.get(alias);
			if (owner !== undefined && String(owner).toLowerCase() != scriptName &&
				String(owner).toLowerCase() != String(previousName || "").toLowerCase())
				droppedAliases.push(alias);
			else
				keptAliases.push(alias);
		}
		configCommand.aliases = keptAliases;

		// onLoad before registration (boot loader order).
		// Sync throw = load failure, nothing mutated.
		// Async rejection is logged, never an unhandled
		// rejection that can crash the bot.
		if (command.onLoad) {
			const loaded = command.onLoad({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData });
			if (loaded && typeof loaded.catch == "function")
				loaded.catch(err => {
					try { log.err("LOAD", `onLoad of ${commandType} "${scriptName}" failed`, err); } catch (_) { /* log only */ }
				});
		}

		// envGlobal / envConfig (validated, then applied).
		const { envGlobal, envConfig } = configCommand;
		if (envGlobal && (typeof envGlobal != "object" || Array.isArray(envGlobal)))
			throw new Error("envGlobal must be an object");
		if (envConfig && (typeof envConfig != "object" || Array.isArray(envConfig)))
			throw new Error("envConfig must be an object");
		if (configCommands) {
			if (!configCommands.envGlobal)
				configCommands.envGlobal = {};
			if (envGlobal)
				for (const key in envGlobal)
					configCommands.envGlobal[key] = envGlobal[key];
			if (envConfig) {
				if (!configCommands[typeEnvCommand])
					configCommands[typeEnvCommand] = {};
				configCommands[typeEnvCommand][scriptName] = {
					...(configCommands[typeEnvCommand][scriptName] || {}),
					...envConfig
				};
			}
		}

		// ——— commit: replace previous registration ——— //
		const firstChatThreads = (() => {
			const entry = GoatBot.onFirstChat.find(item => item && item.commandName == (previousName || scriptName));
			return entry ? entry.threadIDsChattedFirstTime : [];
		})();
		if (previousName)
			compat.unregisterCommand(previousName, folder == "cmds" ? "command" : "event", GoatBot, { preservePending: previousName == scriptName });
		if (scriptName != previousName)
			compat.unregisterCommand(scriptName, folder == "cmds" ? "command" : "event", GoatBot, { preservePending: true });

		GoatBot[setMap].set(scriptName, command);
		for (const alias of keptAliases)
			GoatBot.aliases.set(alias, scriptName);
		if (command.onChat && !GoatBot.onChat.includes(scriptName))
			GoatBot.onChat.push(scriptName);
		if (command.onFirstChat && !GoatBot.onFirstChat.some(item => item && item.commandName == scriptName))
			GoatBot.onFirstChat.push({ commandName: scriptName, threadIDsChattedFirstTime: firstChatThreads || [] });
		if (command.onEvent && !GoatBot.onEvent.includes(scriptName))
			GoatBot.onEvent.push(scriptName);
		if (command.onAnyEvent && !GoatBot.onAnyEvent.includes(scriptName))
			GoatBot.onAnyEvent.push(scriptName);
		GoatBot[filesPathKey] = GoatBot[filesPathKey].filter(item => !item || item.filePath != pathCommand);
		GoatBot[filesPathKey].push({
			filePath: pathCommand,
			commandName: [scriptName, ...keptAliases]
		});

		if (configCommands) {
			const keyUnloadCommand = folder == "cmds" ? "commandUnload" : "commandEventUnload";
			if (Array.isArray(configCommands[keyUnloadCommand]))
				configCommands[keyUnloadCommand] = configCommands[keyUnloadCommand]
					.filter(file => String(file).toLowerCase() != `${fileName}.js`.toLowerCase());
			saveConfigCommands(configCommands);
		}

		return {
			status: "success",
			name: fileName,
			commandName: scriptName,
			aliases: keptAliases,
			droppedAliases,
			adapted: normalized.adapted,
			command
		};
	} catch (err) {
		const error = err instanceof Error ? err : new Error(String(err));
		const errorWithThoutRemoveHomeDir = new Error(error.message);
		errorWithThoutRemoveHomeDir.name = error.name;
		errorWithThoutRemoveHomeDir.stack = error.stack;
		try { error.stack = removeHomeDir(error.stack || ""); } catch (_) { /* keep stack */ }
		return {
			status: "failed",
			name: fileName,
			error,
			errorWithThoutRemoveHomeDir
		};
	}
}

function unloadScripts(folder, fileName, configCommands, getLang) {
	const { GoatBot } = global;
	const setMap = folder == "cmds" ? "commands" : "eventCommands";
	fileName = path.basename(String(fileName || "")).replace(/\.js$/i, "");
	const pathCommand = path.normalize(`${process.cwd()}/scripts/${folder}/${fileName}.js`);

	// Find the registration by location first, then by
	// name — unloading must work even when the file is
	// missing or broken (requiring it to learn its name
	// was why removed commands lingered in memory).
	let commandName = null;
	if (GoatBot[setMap]) {
		for (const [key, value] of GoatBot[setMap].entries()) {
			if (value && value.location && path.normalize(value.location) == pathCommand) {
				commandName = key;
				break;
			}
		}
		if (!commandName && GoatBot[setMap].has(fileName.toLowerCase()))
			commandName = fileName.toLowerCase();
	}
	if (!commandName && fs.existsSync(pathCommand)) {
		try {
			const command = require(pathCommand);
			commandName = command && command.config && command.config.name
				? String(command.config.name).toLowerCase()
				: fileName.toLowerCase();
		} catch (_) {
			commandName = fileName.toLowerCase();
		}
	}
	if (!commandName) {
		const err = new Error(typeof getLang == "function" ? getLang("missingFile", `${fileName}.js`) : `File "${fileName}.js" not found`);
		err.name = "FileNotFound";
		throw err;
	}

	compat.unregisterCommand(commandName, folder == "cmds" ? "command" : "event", GoatBot);
	try { delete require.cache[require.resolve(pathCommand)]; } catch (_) { /* not cached */ }
	try { log.master("UNLOADED", typeof getLang == "function" ? getLang("unloaded", commandName) : `Unloaded ${commandName}`); } catch (_) { /* log only */ }

	if (configCommands) {
		const keyUnload = folder == "cmds" ? "commandUnload" : "commandEventUnload";
		if (!Array.isArray(configCommands[keyUnload]))
			configCommands[keyUnload] = [];
		if (!configCommands[keyUnload].includes(`${fileName}.js`))
			configCommands[keyUnload].push(`${fileName}.js`);
		saveConfigCommands(configCommands);
	}
	return {
		status: "success",
		name: fileName,
		commandName
	};
}

global.utils.loadScripts = loadScripts;
global.utils.unloadScripts = unloadScripts;
