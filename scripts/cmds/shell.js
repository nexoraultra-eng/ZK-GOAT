// ============================================
//  SHELL.JS — run a server command from chat
//  Author : ZK Zihad
//  Bot-admin only (role 2). Runs one shell command
//  on the bot server and shows its output by
//  editing the "Running..." reply in place.
//  Safety built in:
//   - 30s hard timeout, process group is killed
//   - output capped at 3500 chars
//   - home path + secret-looking values redacted
//   - commands that would print the cookie /
//     session / .env files are refused
//   - one running job per user
//  Usage: _shell <command>
// ============================================

"use strict";

const { spawn } = require("child_process");
const os = require("os");

const RUN_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 2_000;
const MAX_BODY_CHARS = 3_500;
const MAX_STORED_BYTES = 256 * 1024;
const TRUNCATED_NOTE = "\n... (output truncated)";

// Files whose contents must never reach chat.
const PROTECTED_FILE_PATTERNS = [
  /\baccount\.txt\b/i,
  /\baccount\.session\.json\b/i,
  /\bsession\.json\b/i,
  /\bfbstate\b/i,
  /(^|[\s/'"=])\.env(\.[\w-]+)?\b/i,
  /\/proc\/[^/\s]+\/environ\b/i
];

// Bare environment dumps would print server secrets
// (FB_PASSWORD lives in the host env), so refuse them.
const ENV_DUMP_PATTERN = /(^|[;&|]\s*)(env|printenv)(\s|$|[;&|])/i;

const SECRET_LINE_PATTERN =
  /([A-Za-z0-9_.-]*(?:cookie|token|password|passwd|secret|auth|session|fb_dtsg|access[_-]?token|api[_-]?key)[A-Za-z0-9_.-]*\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const COOKIE_PAIR_PATTERN = /\b(c_user|xs|datr|sb|fr|presence|wd)=[^;\s]+/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const runningByUser = new Map();

function isBlockedCommand(command) {
  const cmd = String(command || "");
  if (PROTECTED_FILE_PATTERNS.some((re) => re.test(cmd))) return "protected-file";
  if (ENV_DUMP_PATTERN.test(cmd)) return "env-dump";
  return null;
}

function redactOutput(text) {
  let out = String(text == null ? "" : text);
  const home = os.homedir();
  if (home && home.length > 1) out = out.split(home).join("~");
  const cwd = process.cwd();
  if (cwd && cwd.length > 1 && cwd !== home) out = out.split(cwd).join(".");
  out = out.replace(COOKIE_PAIR_PATTERN, "$1=[hidden]");
  out = out.replace(BEARER_PATTERN, "Bearer [hidden]");
  out = out.replace(JWT_PATTERN, "[hidden]");
  out = out.replace(SECRET_LINE_PATTERN, "$1[hidden]");
  return out;
}

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch (_) {
    try { child.kill("SIGTERM"); } catch (_) { /* already gone */ }
  }
  const hardKill = setTimeout(() => {
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch (_) { /* already gone */ }
  }, KILL_GRACE_MS);
  if (typeof hardKill.unref === "function") hardKill.unref();
}

function runShell(command, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || RUN_TIMEOUT_MS;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    let storedBytes = 0;
    let overflowed = false;
    let timedOut = false;
    let settled = false;

    const child = spawn(String(command), {
      shell: true,
      cwd: process.cwd(),
      detached: process.platform !== "win32",
      windowsHide: true
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const onData = (buf) => {
      if (storedBytes >= MAX_STORED_BYTES) { overflowed = true; return; }
      const piece = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
      storedBytes += piece.length;
      chunks.push(piece);
    };
    if (child.stdout) child.stdout.on("data", onData);
    if (child.stderr) child.stderr.on("data", onData);

    const finish = (exitCode, spawnError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        output: Buffer.concat(chunks).toString("utf8"),
        exitCode: typeof exitCode === "number" ? exitCode : null,
        timedOut,
        overflowed,
        spawnError: spawnError ? String(spawnError.message || spawnError) : null,
        durationMs: Date.now() - startedAt
      });
    };

    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code, null));
  });
}

function formatResult(command, result, texts) {
  const seconds = (result.durationMs / 1000).toFixed(1);
  let status;
  if (result.timedOut) status = `timed out after ${Math.round(RUN_TIMEOUT_MS / 1000)}s, killed`;
  else if (result.spawnError) status = `failed to start: ${result.spawnError}`;
  else status = `exit ${result.exitCode === null ? "?" : result.exitCode}`;

  let body = redactOutput(result.output).trim();
  if (!body) body = texts.empty;

  const header = `$ ${redactOutput(String(command).slice(0, 200))}`;
  const footer = `[${status} · ${seconds}s]`;
  let text = `${header}\n${body}\n${footer}`;
  if (result.overflowed || text.length > MAX_BODY_CHARS) {
    const room = MAX_BODY_CHARS - header.length - footer.length - TRUNCATED_NOTE.length - 2;
    text = `${header}\n${body.slice(0, Math.max(0, room))}${TRUNCATED_NOTE}\n${footer}`;
  }
  return text;
}

async function deliver(ctx, placeholder, text) {
  const { api, message } = ctx;
  const placeholderID = placeholder && (placeholder.messageID || placeholder.messageId);
  if (placeholderID && api && typeof api.editMessage === "function") {
    try {
      await api.editMessage(text, placeholderID);
      return "edited";
    } catch (_) {
      /* edit failed — fall through to a fresh reply */
    }
  }
  await message.reply(text);
  return "replied";
}

module.exports = {
  config: {
    name: "shell",
    aliases: ["sh", "exec", "run"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Run a shell command on the bot server (bot admin only)"
    },
    category: "owner",
    guide: {
      en: "{pn} <command>\nExample: {pn} npm list | grep fca"
    }
  },

  langs: {
    en: {
      noCommand: "Give a command to run. Example: _shell npm list | grep fca",
      running: "Running...",
      busy: "Previous command is still running. Wait for it to finish.",
      blocked: "That command is blocked: it would print protected files (cookie/session/.env).",
      empty: "(no output)"
    }
  },

  onStart: async function (ctx) {
    const { args, event, message, role } = ctx;
    const texts = {
      noCommand: "Give a command to run. Example: _shell npm list | grep fca",
      running: "Running...",
      busy: "Previous command is still running. Wait for it to finish.",
      blocked: "That command is blocked: it would print protected files (cookie/session/.env).",
      empty: "(no output)"
    };
    try {
      if (typeof ctx.getLang === "function") {
        for (const key of Object.keys(texts)) {
          const value = ctx.getLang(key);
          if (typeof value === "string" && value) texts[key] = value;
        }
      }
    } catch (_) { /* fall back to built-in texts */ }

    // Defense in depth: config role 2 already gates this
    // command, but never run a shell for a lower role.
    if (typeof role === "number" && role < 2) return;

    const command = (Array.isArray(args) ? args.join(" ") : "").trim();
    if (!command) return message.reply(texts.noCommand);
    if (isBlockedCommand(command)) return message.reply(texts.blocked);

    const userKey = String((event && event.senderID) || "unknown");
    if (runningByUser.has(userKey)) return message.reply(texts.busy);
    runningByUser.set(userKey, true);

    try {
      const placeholder = await message.reply(texts.running);
      const result = await runShell(command);
      const text = formatResult(command, result, texts);
      return await deliver(ctx, placeholder, text);
    } finally {
      runningByUser.delete(userKey);
    }
  },

  _test: {
    runShell,
    redactOutput,
    isBlockedCommand,
    formatResult,
    deliver,
    runningByUser,
    RUN_TIMEOUT_MS,
    MAX_BODY_CHARS
  }
};
