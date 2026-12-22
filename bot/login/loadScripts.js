const { readdirSync, readFileSync, writeFileSync, existsSync } = require("fs-extra");
const path = require("path");
// ZK Bot v2.3.3: script-load errors print sanitized (raw error objects
// can embed arbitrary request data).
const { safeErrorMessage } = require("../../logger/zkSanitize.js");
// v3.4.5 install fix: shape normalization + bounded,
// shell-free dependency install shared with the
// GoatStore hot loader (zkCommandCompat).
const compat = require("../../scripts/cmds/assets/zkCommandCompat.js");
const { log, loading, getText, colors, removeHomeDir } = global.utils;
const { GoatBot } = global;
const { configCommands } = GoatBot;
// const spinner = '\\|/-';
const spinner = [
	'⠋', '⠙', '⠹',
	'⠸', '⠼', '⠴',
	'⠦', '⠧', '⠇',
	'⠏'
];
let count = 0;

module.exports = async function (api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, createLine) {
	/* { CHECK ORIGIN CODE } */

	// v3.4.5 batch A: a duplicate/malformed setalias entry is
	// logged and skipped — it must never abort boot (a stale
	// alias row previously killed the whole load). Names and
	// aliases are normalized to lowercase everywhere.
	const aliasesData = await globalData.get('setalias', 'data', []);
	if (Array.isArray(aliasesData)) {
		for (const data of aliasesData) {
			const aliases = data && Array.isArray(data.aliases) ? data.aliases : [];
			const commandName = data && data.commandName ? String(data.commandName).toLowerCase() : "";
			if (!commandName)
				continue;
			for (const rawAlias of aliases) {
				if (!rawAlias)
					continue;
				const alias = String(rawAlias).toLowerCase();
				if (GoatBot.aliases.has(alias)) {
					log.err("SETALIAS", `Alias "${alias}" already exists in command "${GoatBot.aliases.get(alias)}" — skipping duplicate for "${commandName}"`);
					continue;
				}
				GoatBot.aliases.set(alias, commandName);
			}
		}
	}
	const folders = ["cmds", "events"];
	let text, setMap, typeEnvCommand;

	for (const folderModules of folders) {
		const makeColor = folderModules == "cmds" ?
			createLine("LOAD COMMANDS") :
			createLine("LOAD COMMANDS EVENT");
		console.log(colors.hex("#f5ab00")(makeColor));

		if (folderModules == "cmds") {
			text = "command";
			typeEnvCommand = "envCommands";
			setMap = "commands";
		}
		else if (folderModules == "events") {
			text = "event command";
			typeEnvCommand = "envEvents";
			setMap = "eventCommands";
		}

		const fullPathModules = path.normalize(process.cwd() + `/scripts/${folderModules}`);
		// v2.9.72: store-installed files colliding with a
		// built-in name/alias never load at boot.
		let zkBootIgnore = new Set();
		let zkStoreFiles = new Set();
		let zkBuiltinNames = new Set();
		try {
			const storeCore = require("../../scripts/cmds/assets/zkGoatStore.js");
			zkBootIgnore = storeCore.bootIgnoreFiles(folderModules == "cmds" ? "command" : "event", { rootDir: process.cwd() });
			if (typeof storeCore.installedFileNames == "function")
				zkStoreFiles = storeCore.installedFileNames(folderModules == "cmds" ? "command" : "event", { rootDir: process.cwd() });
			if (typeof storeCore.builtinNames == "function")
				zkBuiltinNames = storeCore.builtinNames(folderModules == "cmds" ? "command" : "event", { rootDir: process.cwd() });
		} catch (_) { /* guard must never break boot */ }
		const Files = readdirSync(fullPathModules)
			.filter(file =>
				!zkBootIgnore.has(file.toLowerCase()) &&
				file.endsWith(".js") &&
				!file.endsWith(".eg.js") && // ignore example file (v3.4.1: dot required — beg.js is a real command)
				(process.env.NODE_ENV == "development" ? true : !file.endsWith(".dev.js")) && // ignore dev file in production mode (v3.4.1: dot required — stddev.js is a real command)
				!configCommands[folderModules == "cmds" ? "commandUnload" : "commandEventUnload"]?.includes(file) // ignore unload command
			);

		const commandError = [];
		let commandLoadSuccess = 0;

		for (const file of Files) {
			const pathCommand = path.normalize(fullPathModules + "/" + file);
			// v3.4.5 batch A: per-file registration state so a
			// failure after partial registration (e.g. onLoad
			// throws) rolls back aliases/hooks/map entry —
			// a half-registered command must not linger.
			const registration = {
				commandName: null,
				addedAliases: [],
				addedHooks: [], // { list, entry }
				registeredCommand: false,
				preExistingCommand: false,
				filesPathPrevious: undefined // entry replaced in commandFilesPath, if any
			};
			const rollbackRegistration = () => {
				for (const alias of registration.addedAliases)
					if (GoatBot.aliases.get(alias) === registration.commandName)
						GoatBot.aliases.delete(alias);
				for (const { list, entry } of registration.addedHooks) {
					const arr = GoatBot[list];
					if (Array.isArray(arr)) {
						const idx = arr.indexOf(entry);
						if (idx !== -1)
							arr.splice(idx, 1);
					}
				}
				if (registration.registeredCommand && !registration.preExistingCommand
					&& GoatBot[setMap].get(registration.commandName)?.location === pathCommand)
					GoatBot[setMap].delete(registration.commandName);
				if (registration.filesPathPrevious !== undefined) {
					const filesPathKey = folderModules == "cmds" ? "commandFilesPath" : "eventCommandsFilesPath";
					const arr = global.GoatBot[filesPathKey];
					if (Array.isArray(arr)) {
						const idx = arr.findIndex(e => e && e.filePath === path.normalize(pathCommand));
						if (registration.filesPathPrevious === null) {
							if (idx !== -1) arr.splice(idx, 1);
						}
						else if (idx !== -1)
							arr[idx] = registration.filesPathPrevious;
					}
				}
			};
			try {
				// ————————————————— CHECK PACKAGE ————————————————— //
				// v2.8.9: `let` — envGlobal/envConfig handling below
				// reuses this copy instead of re-reading the file
				// from disk (and only writes back when the content
				// actually changes; boot used to rewrite command
				// files on every start).
				let contentFile = readFileSync(pathCommand, "utf8");

				// —————————————— CHECK CONTENT SCRIPT —————————————— //
				global.temp.contentScripts[folderModules][file] = contentFile;

				// v3.4.5: dependencies install on REQUIRE FAILURE,
				// bounded and shell-free (validated names, count
				// cap, timeout, --ignore-scripts) — not by
				// pre-scanning require() text, which also matched
				// optional try/catch requires (autolink's ffmpeg)
				// and comments, and whose shell `npm install
				// ${name}` was injectable via a crafted require().
				// A failed install fails only this file.
				let command;
				compat.ensureLegacyGlobals();
				const triedPackages = new Set();
				for (;;) {
					try {
						command = require(pathCommand);
						break;
					} catch (err) {
						const missing = err && err.code === "MODULE_NOT_FOUND"
							? /Cannot find module '([^']+)'/.exec(err.message || "")
							: null;
						const spec = missing ? missing[1] : "";
						const root = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
						if (!spec || spec.startsWith(".") || spec.startsWith("/") ||
							!compat.isValidPackageName(root) || triedPackages.has(root) ||
							triedPackages.size >= compat.MAX_PACKAGES)
							throw err;
						triedPackages.add(root);
						const wating = setInterval(() => {
							loading.info('PACKAGE', `${spinner[count % spinner.length]} Installing package ${colors.yellow(root)} for ${text} ${colors.yellow(file)}`);
							count++;
						}, 80);
						try {
							await compat.ensurePackages([root], { rootDir: process.cwd() });
							clearInterval(wating);
							process.stderr.write('\r\x1b[K');
							console.log(`${colors.green('✔')} installed package ${root} successfully`);
						} catch (installErr) {
							clearInterval(wating);
							process.stderr.write('\r\x1b[K');
							console.log(`${colors.red('✖')} installed package ${root} failed`);
							throw new Error(`Can't install package ${root}: ${installErr.message || installErr}`);
						}
						try { delete require.cache[require.resolve(pathCommand)]; } catch (_) { /* retry require below */ }
					}
				}
				command.location = pathCommand;
				// v3.4.5: one normalization for every shape
				// (mixed-case name/aliases, string aliases,
				// missing category, guide/description string,
				// role/countDown variants, run/handle*
				// handlers) — the same the GoatStore hot-load
				// applied, so an installed command that worked
				// after install still works after a restart.
				// Store-installed files are lenient (bad hook
				// dropped, colliding alias dropped below);
				// built-ins stay strict (bad hook / duplicate
				// alias is a loud load error, as before).
				const isStoreFile = zkStoreFiles.has(file.toLowerCase());
				const normalized = compat.normalizeCommand(command, {
					fallbackName: isStoreFile ? file.replace(/\.js$/i, "") : undefined,
					lenient: isStoreFile,
					kind: folderModules == "cmds" ? "command" : "event"
				});
				const configCommand = command.config;
				const commandName = normalized.name;
				registration.commandName = commandName;
				const existingCommand = GoatBot[setMap].get(commandName);
				if (existingCommand && existingCommand.location !== pathCommand)
					throw new Error(`${text} "${commandName}" already exists with file "${removeHomeDir(existingCommand.location || "")}"`);
				// Same file re-registering (relogin / reload) is
				// idempotent, not a duplicate error.
				registration.preExistingCommand = !!existingCommand;
				const { onFirstChat, onChat, onLoad, onEvent, onAnyEvent } = command;
				const { envGlobal, envConfig } = configCommand;
				// ————————————————— CHECK ALIASES —————————————————— //
				const validAliases = [];
				for (const alias of normalized.aliases) {
					// Store alias that belongs to a built-in is
					// dropped regardless of load order — otherwise
					// an early-sorting store file claims it and
					// the built-in is then rejected as duplicate.
					if (isStoreFile && zkBuiltinNames.has(alias)) {
						console.log(`[ZK GoatStore] boot drop alias=${alias} command=${commandName} reason=builtin-alias`);
						continue;
					}
					const aliasOwner = GoatBot.aliases.get(alias);
					if (aliasOwner !== undefined && aliasOwner !== commandName) {
						if (!isStoreFile)
							throw new Error(`alias "${alias}" already exists in ${text} "${aliasOwner}" with file "${removeHomeDir(GoatBot[setMap].get(aliasOwner)?.location || "")}"`);
						// Store file: drop the colliding alias,
						// keep the command working by name.
						console.log(`[ZK GoatStore] boot drop alias=${alias} command=${commandName} reason=alias-collision`);
						continue;
					}
					validAliases.push(alias);
				}
				configCommand.aliases = validAliases;
				for (const alias of validAliases) {
					if (!GoatBot.aliases.has(alias)) {
						GoatBot.aliases.set(alias, commandName);
						registration.addedAliases.push(alias);
					}
				}
				// ——————————————— CHECK ENV GLOBAL ——————————————— //
				if (envGlobal) {
					if (typeof envGlobal != "object" || typeof envGlobal == "object" && Array.isArray(envGlobal))
						throw new Error("the value of \"envGlobal\" must be object");
					for (const i in envGlobal) {
						if (!configCommands.envGlobal[i]) {
							configCommands.envGlobal[i] = envGlobal[i];
						}
						else {
							// v2.8.9: reuse the in-memory copy; write only on change.
							// v3.4.5: string values only — replace() with a
							// numeric env value rewrote the first matching
							// digit run in the file and corrupted it.
							const replaced = typeof envGlobal[i] === "string" && envGlobal[i] && typeof configCommands.envGlobal[i] === "string"
								? contentFile.replace(envGlobal[i], configCommands.envGlobal[i])
								: contentFile;
							if (replaced !== contentFile) {
								contentFile = replaced;
								writeFileSync(pathCommand, contentFile);
								global.temp.contentScripts[folderModules][file] = contentFile;
							}
						}
					}
				}
				// ———————————————— CHECK CONFIG CMD ——————————————— //
				if (envConfig) {
					if (typeof envConfig != "object" || typeof envConfig == "object" && Array.isArray(envConfig))
						throw new Error("The value of \"envConfig\" must be object");
					if (!configCommands[typeEnvCommand])
						configCommands[typeEnvCommand] = {};
					if (!configCommands[typeEnvCommand][commandName])
						configCommands[typeEnvCommand][commandName] = {};
					for (const [key, value] of Object.entries(envConfig)) {
						if (!configCommands[typeEnvCommand][commandName][key])
							configCommands[typeEnvCommand][commandName][key] = value;
						else {
							// v2.8.9: reuse the in-memory copy; write only on change.
							const replaced = typeof value === "string" && value && typeof configCommands[typeEnvCommand][commandName][key] === "string"
								? contentFile.replace(value, configCommands[typeEnvCommand][commandName][key])
								: contentFile;
							if (replaced !== contentFile) {
								contentFile = replaced;
								writeFileSync(pathCommand, contentFile);
								global.temp.contentScripts[folderModules][file] = contentFile;
							}
						}
					}
				}
				// ————————————————— CHECK ONLOAD ————————————————— //
				if (onLoad) {
					if (typeof onLoad != "function")
						throw new Error("The value of \"onLoad\" must be function");
					await onLoad({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData });
				}
				// ——————————————— CHECK RUN ANYTIME ——————————————— //
				// v3.4.5 batch A: registration is idempotent —
				// relogin re-runs the loader without clearing
				// onFirstChat/onAnyEvent (login.js), so hook
				// lists dedupe by normalized command name.
				// onFirstChat keeps its existing entry (and its
				// threadIDsChattedFirstTime) on re-register.
				const pushHookOnce = (list, entry, isFirstChat = false) => {
					if (!Array.isArray(GoatBot[list]))
						GoatBot[list] = [];
					const exists = isFirstChat
						? GoatBot[list].some(item => item && item.commandName === commandName)
						: GoatBot[list].includes(entry);
					if (!exists) {
						GoatBot[list].push(entry);
						registration.addedHooks.push({ list, entry });
					}
				};
				if (onChat)
					pushHookOnce("onChat", commandName);
				// ——————————————— CHECK ONFIRSTCHAT ——————————————— //
				if (onFirstChat)
					pushHookOnce("onFirstChat", { commandName, threadIDsChattedFirstTime: [] }, true);
				// ————————————————— CHECK ONEVENT ————————————————— //
				if (onEvent)
					pushHookOnce("onEvent", commandName);
				// ———————————————— CHECK ONANYEVENT ———————————————— //
				if (onAnyEvent)
					pushHookOnce("onAnyEvent", commandName);
				// —————————————— IMPORT TO GLOBALGOAT —————————————— //
				GoatBot[setMap].set(commandName, command);
				registration.registeredCommand = true;
				commandLoadSuccess++;
				// ————————————————— COMPARE COMMAND (removed in open source) ————————————————— //

				const filesPathKey = folderModules == "cmds" ? "commandFilesPath" : "eventCommandsFilesPath";
				if (!Array.isArray(global.GoatBot[filesPathKey]))
					global.GoatBot[filesPathKey] = [];
				const filesPathEntry = {
					// filePath: pathCommand,
					filePath: path.normalize(pathCommand),
					commandName: [commandName, ...validAliases]
				};
				const filesPathIdx = global.GoatBot[filesPathKey].findIndex(e => e && e.filePath === filesPathEntry.filePath);
				registration.filesPathPrevious = filesPathIdx === -1 ? null : global.GoatBot[filesPathKey][filesPathIdx];
				if (filesPathIdx === -1)
					global.GoatBot[filesPathKey].push(filesPathEntry);
				else
					global.GoatBot[filesPathKey][filesPathIdx] = filesPathEntry;
			}
			catch (error) {
				rollbackRegistration();
				commandError.push({
					name: file,
					error
				});
			}
			// v2.8.9: per-file progress line only on a TTY; hosted
			// logs (Render) get one summary per folder instead of
			// ~100 rewritten progress lines.
			if (process.stdout.isTTY)
				loading.info('LOADED', `${colors.green(`${commandLoadSuccess}`)}${commandError.length ? `, ${colors.red(`${commandError.length}`)}` : ''}`);
		}
		console.log("\r");
		if (!process.stdout.isTTY)
			log.info("LOADED", `${commandLoadSuccess} ${text} loaded${commandError.length ? `, ${commandError.length} failed` : ""} (ZK Bot)`);
		// v3.2.2: background prewarm (GoatStore catalog +
		// uptime stats) so first commands are fast. Never
		// blocks boot.
		if (text === "command" && commandLoadSuccess > 0) {
			try { require("./zkPrewarm.js").prewarm({ log }); } catch (_) { /* best-effort */ }
		}
		if (commandError.length > 0) {
			log.err("LOADED", getText('loadScripts', 'loadScriptsError', colors.yellow(text)));
			for (const item of commandError)
				console.log(` ${colors.red('✖ ' + item.name)}: ${safeErrorMessage(item.error)}`);
		}
	}
};