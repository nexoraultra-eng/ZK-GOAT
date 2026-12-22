"use strict";

/**
 * zkCommandCompat.js — store-command compatibility layer
 * Author : ZK Zihad
 *
 * GoatStore files come from many GoatBot/Mirai forks and
 * versions, so one installed file may use any of:
 *   module.exports = { config, onStart }      (current)
 *   exports.config = {...}; exports.onStart   (split)
 *   { config, run } / handleReply / handleReaction /
 *   handleEvent                               (older/Mirai)
 *   config fields at the top level, no config object
 *   guide/description as a string or { en }
 *   role as "1", { onStart: 1 } or hasPermission
 *   countDown / cooldown / cooldowns, category missing
 *   or commandCategory, author or credits,
 *   aliases as a string, mixed-case name/aliases
 *
 * normalizeCommand() rewrites a loaded module IN MEMORY
 * (the author's file on disk is never edited) into the
 * one shape the handler, help and loaders expect, so an
 * installed command works immediately after hot-load and
 * again after a restart. It is shared by the boot loader
 * (bot/login/loadScripts.js), the hot loader
 * (scripts/cmds/cmd.js loadScripts/unloadScripts) and
 * the GoatStore install scan.
 *
 * Dependency helpers live here too: missing npm packages
 * are installed with execFile (never a shell), bounded
 * by package count + timeout, --ignore-scripts so a
 * package's install script cannot run arbitrary code at
 * install time (the command itself is admin-installed
 * code; its dependencies' lifecycle scripts are not).
 */

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { builtinModules } = require("node:module");

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// npm package name (scoped or not). Anything else — git
// URLs, file paths, shell metacharacters, version specs
// smuggled into a require() — is refused, never installed.
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
// Session-stealing / phone-home FCA packages (see
// MEMORY do-not-install list). A store command must
// never pull one in as a "dependency".
const BLOCKED_PACKAGES = new Set([
  "neokex-fca",
  "tahakhan-fca",
  "@trhieustudio/fca-unofficial"
]);
const MAX_PACKAGES = 6;
const NPM_TIMEOUT_MS = 90 * 1000;
const HOOKS = ["onLoad", "onChat", "onFirstChat", "onEvent", "onAnyEvent", "onReply", "onReaction"];

function isValidPackageName(name) {
  return typeof name === "string" && name.length <= 214 && PACKAGE_RE.test(name);
}

function packageRoot(id) {
  const text = String(id || "");
  return text.startsWith("@") ? text.split("/").slice(0, 2).join("/") : text.split("/")[0];
}

// Every bare require("...") in the file, reduced to its
// package root. Relative/absolute/node:/builtin requires
// are not packages. Invalid specifiers are returned
// separately so the scan can refuse them by name.
function requiredPackages(code) {
  const packages = new Set();
  const invalid = new Set();
  const re = /require\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  let m;
  while ((m = re.exec(String(code || ""))) !== null) {
    const id = m[1].trim();
    if (!id || id.startsWith(".") || id.startsWith("/") || id.startsWith("node:")) continue;
    if (id.includes("${")) continue; // template literal, not a static package
    const root = packageRoot(id);
    if (builtinModules.includes(root)) continue;
    if (isValidPackageName(root)) packages.add(root);
    else invalid.add(id.slice(0, 60));
  }
  return { packages: [...packages], invalid: [...invalid] };
}

// Mirai/older-Goat files declare config.dependencies:
// { "package-name": "version" } (or an array of names).
function declaredDependencies(config) {
  const deps = config && config.dependencies;
  const names = Array.isArray(deps)
    ? deps.map((d) => String(d))
    : deps && typeof deps === "object"
      ? Object.keys(deps)
      : [];
  const packages = [];
  const invalid = [];
  for (const name of names) {
    const root = packageRoot(String(name).trim());
    if (!root || builtinModules.includes(root)) continue;
    if (isValidPackageName(root)) packages.push(root);
    else invalid.push(String(name).slice(0, 60));
  }
  return { packages, invalid };
}

function packagePresent(name, rootDir) {
  try {
    return fs.existsSync(path.join(rootDir, "node_modules", ...name.split("/"), "package.json"));
  } catch {
    return false;
  }
}

// Packages that still need installing: not in
// node_modules and not already a declared bot
// dependency (package.json deps are installed by the
// host's own npm install; a pruned node_modules is the
// boot loader's job, and it passes declared=[]).
function missingPackages(packages, { rootDir, declared = new Set() } = {}) {
  const root = rootDir || process.cwd();
  return [...new Set(packages || [])].filter(
    (name) => isValidPackageName(name) && !declared.has(name) && !packagePresent(name, root)
  );
}

function defaultNpmExec(args, { cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    execFile(
      npm,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const tail = String(stderr || stdout || err.message || err).trim().split("\n").slice(-3).join(" ");
          const wrapped = new Error(`npm install failed: ${tail.slice(0, 200)}`);
          wrapped.code = err.killed ? "ZK_NPM_TIMEOUT" : "ZK_NPM_FAILED";
          return reject(wrapped);
        }
        resolve(stdout);
      }
    );
  });
}

/**
 * Install missing packages, bounded. Returns
 * { installed, alreadyPresent }. Throws (bounded,
 * named) on too many packages, a blocked/invalid name,
 * npm failure or timeout — callers turn that into a
 * ❌ + rollback, never a crash or a hung bot.
 */
async function ensurePackages(packages, opts = {}) {
  const rootDir = opts.rootDir || process.cwd();
  const wanted = [...new Set(packages || [])];
  for (const name of wanted) {
    if (!isValidPackageName(name)) {
      const err = new Error(`invalid package name "${String(name).slice(0, 60)}"`);
      err.code = "ZK_NPM_INVALID";
      throw err;
    }
    if (BLOCKED_PACKAGES.has(name)) {
      const err = new Error(`package "${name}" is blocked (session-stealing FCA)`);
      err.code = "ZK_NPM_BLOCKED";
      throw err;
    }
  }
  const missing = missingPackages(wanted, { rootDir, declared: opts.declared || new Set() });
  if (!missing.length) return { installed: [], alreadyPresent: wanted };
  const max = opts.maxPackages ?? MAX_PACKAGES;
  if (missing.length > max) {
    const err = new Error(`too many missing packages (${missing.length} > ${max}): ${missing.join(", ")}`);
    err.code = "ZK_NPM_TOO_MANY";
    throw err;
  }
  const args = [
    "install",
    "--no-save",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--loglevel=error",
    ...missing
  ];
  const execImpl = opts.npmExecImpl || defaultNpmExec;
  await execImpl(args, { cwd: rootDir, timeoutMs: opts.timeoutMs ?? NPM_TIMEOUT_MS });
  const stillMissing = missing.filter((name) => !packagePresent(name, rootDir));
  if (stillMissing.length && opts.verify !== false) {
    const err = new Error(`npm install did not provide: ${stillMissing.join(", ")}`);
    err.code = "ZK_NPM_FAILED";
    throw err;
  }
  return { installed: missing, alreadyPresent: wanted.filter((n) => !missing.includes(n)) };
}

// ————————————————— config normalization —————————————————

function toText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const inner = value.en ?? value.body ?? value.vi ?? "";
    if (typeof inner === "string") return inner;
    if (inner && typeof inner === "object") return toText(inner);
    return "";
  }
  return String(value);
}

function normalizeAliases(raw, ownName) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,\s]+/)
      : raw != null
        ? [raw]
        : [];
  const out = [];
  for (const item of list) {
    const alias = String(item || "").trim().toLowerCase().replace(/^\//, "");
    if (!alias || alias === ownName || !NAME_RE.test(alias) || out.includes(alias)) continue;
    out.push(alias);
  }
  return out;
}

function clampRole(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(2, Math.max(0, Math.floor(n)));
}

function normalizeRole(config) {
  const raw = config.role ?? config.hasPermission ?? config.hasPermssion ?? config.permission;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const role = {};
    for (const key of ["onStart", "onChat", "onReply", "onReaction", "onEvent", "onAnyEvent", "onFirstChat"]) {
      if (raw[key] !== undefined) role[key] = clampRole(raw[key]);
    }
    if (role.onStart === undefined) role.onStart = 0;
    return role;
  }
  return clampRole(raw);
}

function normalizeCountDown(config) {
  const raw = config.countDown ?? config.cooldowns ?? config.cooldown ?? config.countdown;
  const n = Number(raw);
  if (raw === undefined || raw === null || !Number.isFinite(n) || n < 0) return 1;
  return Math.min(3600, n);
}

// Context superset for adapted run/handle* handlers:
// older forks destructure { Users, Threads, Currencies,
// Models, getText, permission } instead of the GoatBot
// { usersData, threadsData, getLang, role } shape.
function adaptContext(ctx) {
  if (!ctx || typeof ctx !== "object") return ctx;
  const { usersData, threadsData } = ctx;
  const users = ctx.Users || {
    getData: async (id) => (usersData ? usersData.get(id) : null),
    setData: async (id, data) => (usersData ? usersData.set(id, data) : null),
    createData: async (id) => (usersData ? usersData.create(id) : null),
    getNameUser: async (id) => {
      try {
        const data = usersData ? await usersData.get(id) : null;
        return (data && data.name) || "Unknown";
      } catch {
        return "Unknown";
      }
    },
    getAll: async () => (global.db && global.db.allUserData) || []
  };
  const threads = ctx.Threads || {
    getData: async (id) => (threadsData ? threadsData.get(id) : null),
    setData: async (id, data) => (threadsData ? threadsData.set(id, data) : null),
    createData: async (id) => (threadsData ? threadsData.create(id) : null),
    getAll: async () => (global.db && global.db.allThreadData) || []
  };
  const currencies = ctx.Currencies || {
    getData: async (id) => {
      const data = usersData ? await usersData.get(id) : null;
      return { money: Number(data && data.money) || 0, exp: Number(data && data.exp) || 0 };
    },
    setData: async (id, data) => (usersData ? usersData.set(id, data) : null),
    increaseMoney: async (id, amount) => {
      if (!usersData) return null;
      const data = await usersData.get(id);
      return usersData.set(id, { money: (Number(data && data.money) || 0) + Number(amount || 0) });
    },
    decreaseMoney: async (id, amount) => {
      if (!usersData) return null;
      const data = await usersData.get(id);
      return usersData.set(id, { money: Math.max(0, (Number(data && data.money) || 0) - Number(amount || 0)) });
    }
  };
  return {
    ...ctx,
    Users: users,
    Threads: threads,
    Currencies: currencies,
    Models: ctx.Models || {
      User: ctx.userModel,
      Thread: ctx.threadModel,
      Dashboard: ctx.dashBoardModel,
      Global: ctx.globalModel
    },
    getText: ctx.getText || ctx.getLang,
    permission: ctx.permission ?? ctx.role ?? 0,
    handleReply: ctx.Reply,
    handleReaction: ctx.Reaction
  };
}

function adaptHandler(fn) {
  return async function adaptedHandler(ctx) {
    return fn.call(this, adaptContext(ctx));
  };
}

/**
 * Normalize a loaded command/event module in place.
 * opts: { fallbackName, lenient, kind }
 *  - lenient (store-installed files): a non-function
 *    hook is dropped instead of rejecting the command.
 *  - strict (built-ins at boot): a non-function hook
 *    throws, as before, so a broken built-in is loud.
 * Returns { name, aliases, adapted, droppedHooks }.
 * Throws only when there is no usable name or no
 * handler at all — shapes no adapter can rescue.
 */
// Older forks read global.config.PREFIX / global.data /
// global.client.handleReply at module top level. Provide
// inert-but-shaped defaults so such a file loads instead
// of throwing before registration. Existing values are
// never overwritten.
function ensureLegacyGlobals() {
  try {
    if (!global.config || typeof global.config !== "object") {
      const cfg = (global.GoatBot && global.GoatBot.config) || {};
      global.config = {
        PREFIX: cfg.prefix || "_",
        BOTNAME: cfg.nickNameBot || cfg.botName || "ZK Bot",
        adminBot: cfg.adminBot || [],
        language: cfg.language || "en"
      };
    }
    if (!global.data || typeof global.data !== "object") {
      global.data = { allUserID: [], allThreadID: [], userName: new Map(), threadInfo: new Map() };
    }
    if (global.client && typeof global.client === "object") {
      if (!Array.isArray(global.client.handleReply)) global.client.handleReply = [];
      if (!Array.isArray(global.client.handleReaction)) global.client.handleReaction = [];
      if (!Array.isArray(global.client.handleEvent)) global.client.handleEvent = [];
    }
  } catch (_) { /* shims are best effort */ }
}

function normalizeCommand(command, opts = {}) {
  ensureLegacyGlobals();
  if (!command || (typeof command !== "object" && typeof command !== "function")) {
    throw new Error("command module must export an object");
  }
  const adapted = [];
  // Config at the top level (no config object), or a
  // config that is missing fields the top level carries.
  if (!command.config || typeof command.config !== "object") {
    const top = {};
    for (const key of ["name", "aliases", "author", "credits", "version", "category",
      "commandCategory", "role", "hasPermission", "countDown", "cooldowns",
      "description", "shortDescription", "guide", "usages", "dependencies",
      "envConfig", "envGlobal"]) {
      if (command[key] !== undefined) top[key] = command[key];
    }
    command.config = top;
    adapted.push("top-level-config");
  }
  const config = command.config;

  const rawName = String(config.name || opts.fallbackName || "").trim().toLowerCase().replace(/\.js$/, "");
  if (!rawName) throw new Error("name of command undefined");
  if (!NAME_RE.test(rawName)) throw new Error(`invalid command name "${config.name}"`);
  config.name = rawName;

  config.aliases = normalizeAliases(config.aliases ?? config.alias, rawName);
  config.author = String(config.author || config.credits || "Unknown");
  config.version = String(config.version || "1.0");
  const category = toText(config.category ?? config.commandCategory).trim().toLowerCase();
  config.category = category || "utility";
  config.role = normalizeRole(config);
  config.countDown = normalizeCountDown(config);

  const description = toText(config.description) || toText(config.shortDescription) || toText(config.longDescription);
  config.description = { en: description };
  if (config.shortDescription !== undefined && typeof config.shortDescription !== "string")
    config.shortDescription = toText(config.shortDescription);
  if (config.longDescription !== undefined && typeof config.longDescription !== "string")
    config.longDescription = toText(config.longDescription);
  const guide = toText(config.guide) || toText(config.usages) || toText(config.usage);
  config.guide = { en: guide || "{pn}" };

  // Handler aliases from older forks.
  if (typeof command.onStart !== "function" && typeof command.run === "function") {
    command.onStart = adaptHandler(command.run);
    adapted.push("run->onStart");
  }
  if (typeof command.onReply !== "function" && typeof command.handleReply === "function") {
    command.onReply = adaptHandler(command.handleReply);
    adapted.push("handleReply->onReply");
  }
  if (typeof command.onReaction !== "function" && typeof command.handleReaction === "function") {
    command.onReaction = adaptHandler(command.handleReaction);
    adapted.push("handleReaction->onReaction");
  }
  if (typeof command.onChat !== "function" && typeof command.handleEvent === "function") {
    command.onChat = adaptHandler(command.handleEvent);
    adapted.push("handleEvent->onChat");
  }

  const droppedHooks = [];
  for (const hook of HOOKS) {
    if (command[hook] !== undefined && command[hook] !== null && typeof command[hook] !== "function") {
      if (!opts.lenient) throw new Error(`The value of "${hook}" must be function`);
      delete command[hook];
      droppedHooks.push(hook);
    }
  }

  const hasHandler = ["onStart", "onChat", "onEvent", "onAnyEvent", "onFirstChat"]
    .some((hook) => typeof command[hook] === "function");
  if (!hasHandler) throw new Error("onStart of command undefined (no onStart/run handler)");
  // Event files and onChat-only commands still need an
  // onStart for the handler's event dispatch; a no-op
  // keeps them loadable without inventing behaviour.
  if (typeof command.onStart !== "function") {
    command.onStart = async () => {};
    adapted.push("noop-onStart");
  }

  return { name: rawName, aliases: config.aliases, adapted, droppedHooks };
}

// Purge every registration for a command name from the
// live registries: map entry, aliases it owns, hook
// lists, file-path index and pending reply/reaction
// flows. Used by uninstall so a removed command cannot
// linger (or error) in memory. Returns true when
// anything was registered.
function unregisterCommand(name, kind = "command", goatBot = global.GoatBot, opts = {}) {
  if (!goatBot || !name) return false;
  const commandName = String(name).toLowerCase();
  let found = false;
  const setMap = kind === "event" ? "eventCommands" : "commands";
  if (goatBot[setMap] && typeof goatBot[setMap].delete === "function")
    found = goatBot[setMap].delete(commandName) || found;
  if (goatBot.aliases && typeof goatBot.aliases.forEach === "function") {
    for (const [alias, owner] of [...goatBot.aliases.entries()]) {
      if (String(owner).toLowerCase() === commandName) {
        goatBot.aliases.delete(alias);
        found = true;
      }
    }
  }
  for (const list of ["onChat", "onEvent", "onAnyEvent"]) {
    if (Array.isArray(goatBot[list])) {
      const before = goatBot[list].length;
      goatBot[list] = goatBot[list].filter((item) => String(item).toLowerCase() !== commandName);
      found = found || goatBot[list].length !== before;
    }
  }
  if (Array.isArray(goatBot.onFirstChat)) {
    const before = goatBot.onFirstChat.length;
    goatBot.onFirstChat = goatBot.onFirstChat.filter(
      (item) => !item || String(item.commandName).toLowerCase() !== commandName
    );
    found = found || goatBot.onFirstChat.length !== before;
  }
  for (const key of ["commandFilesPath", "eventCommandsFilesPath"]) {
    if (Array.isArray(goatBot[key])) {
      const before = goatBot[key].length;
      goatBot[key] = goatBot[key].filter(
        (item) => !(item && Array.isArray(item.commandName) &&
          String(item.commandName[0]).toLowerCase() === commandName)
      );
      found = found || goatBot[key].length !== before;
    }
  }
  // Reload/reinstall of the same command preserves its
  // pending reply/reaction flows (they dispatch by name
  // to the new module); uninstall purges them.
  for (const key of opts.preservePending ? [] : ["onReply", "onReaction"]) {
    const registry = goatBot[key];
    if (registry && typeof registry.forEach === "function") {
      for (const [id, entry] of [...registry.entries()]) {
        if (entry && String(entry.commandName).toLowerCase() === commandName) {
          registry.delete(id);
          found = true;
        }
      }
    }
  }
  return found;
}

module.exports = {
  NAME_RE,
  PACKAGE_RE,
  BLOCKED_PACKAGES,
  MAX_PACKAGES,
  NPM_TIMEOUT_MS,
  HOOKS,
  isValidPackageName,
  requiredPackages,
  declaredDependencies,
  packagePresent,
  missingPackages,
  ensurePackages,
  normalizeAliases,
  normalizeRole,
  normalizeCountDown,
  normalizeCommand,
  adaptContext,
  ensureLegacyGlobals,
  unregisterCommand
};
