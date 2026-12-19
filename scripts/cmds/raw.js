"use strict";

/**
 * RAW — ZK Bot (by ZK Zihad)
 * Raw link maker, from ZK Zihad's own raw.js:
 *   _raw <command>        raw link of a bot command file
 *   reply + _raw          raw link of the replied code
 *                         or .js file attachment
 *   _raw <code...>        raw link of the typed code
 * Bot files use the self-hosted /raw/<path> link;
 * replied/typed code uploads via Vercel (env) →
 * bpa.st → paste.rs → dpaste, verified then cached.
 * Bot admin only (role 2) — raw links expose source.
 */

const { errorBox } = require("./assets/zkBox.js");
const rawStore = require("./assets/zkRawStore.js");

const MAX_CONTENT_BYTES = 512 * 1024;

function formatRawBox(result) {
  return [
    "╭─「 Raw 」",
    `│ 📄 File: ${result.name}`,
    `╰─ ${result.url}`
  ].join("\n");
}

const USAGE = [
  "Usage:",
  "_raw <command>",
  "Reply to code/file with _raw, or _raw <code>"
].join("\n");

// Typed code after the command token, preserving
// newlines when the raw message body is available.
function extractTypedText(ctx) {
  const body = ctx && ctx.event && typeof ctx.event.body === "string" ? ctx.event.body : "";
  if (body) {
    const m = body.match(/^\s*(\S+)\s+([\s\S]+)$/);
    if (m && /(raw|rw|rawlink)$/i.test(m[1].replace(/^[^\w]+/, ""))) {
      return m[2];
    }
  }
  return (ctx.args || []).join(" ");
}

function findFileAttachment(reply) {
  const attachments = (reply && reply.attachments) || [];
  return attachments.find((a) => {
    if (!a) return false;
    const url = a.url || a.fileUrl || a.downloadUrl;
    if (!url) return false;
    const name = String(a.filename || a.name || a.fileName || "");
    return a.type === "file" || /\.(js|txt|md|json)$/i.test(name);
  }) || null;
}

async function fetchAttachmentText(url, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("No fetch available");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10000);
  let res;
  try {
    res = await fetchImpl(url, { method: "GET", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!res || (typeof res.ok === "boolean" && !res.ok)) {
    throw new Error(`attachment fetch answered HTTP ${res ? res.status : "?"}`);
  }
  const text = typeof res.text === "function" ? await res.text() : "";
  if (Buffer.byteLength(text, "utf8") > MAX_CONTENT_BYTES) {
    const err = new Error("Attachment is too large to share (max 512KB).");
    err.code = "ZK_RAW_TOO_LARGE";
    throw err;
  }
  return text;
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, role } = ctx;
  // Raw links expose bot source code — bot admin only
  // (role 2), matching config.role; this gate also
  // covers direct calls.
  if (!(Number(role) >= 2)) {
    return message.reply(errorBox("Raw", "Bot admin only."));
  }

  const joined = args.join(" ").trim();
  let code = null;
  let title = "Code";

  try {
    // 1) Bot command file by name/path.
    if (joined && rawStore.resolveFile(joined, deps)) {
      const result = await rawStore.getRawLink(joined, deps);
      return message.reply(formatRawBox(result));
    }

    // 2) Replied message: .js file attachment first,
    //    then the replied code text.
    const reply = event && event.messageReply;
    if (reply) {
      const file = findFileAttachment(reply);
      if (file) {
        code = await fetchAttachmentText(file.url || file.fileUrl || file.downloadUrl, deps);
        title = String(file.filename || file.name || file.fileName || "File");
      } else if (typeof reply.body === "string" && reply.body.trim()) {
        code = reply.body;
        title = "Reply Code";
      }
    }

    // 3) Typed code. A single word that is not a
    //    command file reads as a file name.
    if (code === null && args.length) {
      const text = extractTypedText(ctx);
      const looksLikeName = args.length === 1 && /^[\w.-]+$/.test(args[0]);
      if (looksLikeName) {
        const name = String(args[0]).replace(/\.js$/i, "");
        return message.reply(`❌ ${name}.js not found.`);
      }
      code = text;
      title = "Text Code";
    }

    if (code === null || !String(code).trim()) {
      return message.reply(USAGE);
    }

    const result = await rawStore.getContentRawLink(code, title, deps);
    return message.reply(formatRawBox(result));
  } catch (err) {
    const text = err && err.code === "ZK_RAW_BLOCKED"
      ? "❌ That cannot be shared."
      : err && err.code === "ZK_RAW_TOO_LARGE"
        ? "❌ Too large to share."
        : "❌ Upload failed. Try again.";
    return message.reply(text);
  }
}

module.exports = {
  config: {
    name: "raw",
    aliases: ["rw", "rawlink"],
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Make a raw link for a command file, replied code/file, or typed code (bot admin only)"
    },
    shortDescription: "Raw link maker (admin)",
    longDescription:
      "Makes a raw (plain-text) link: _raw <command> for a bot command file (self-hosted), reply to code or a .js file with _raw, or _raw <code> for typed code (uploads via Vercel/bpa.st/paste.rs/dpaste, verified and cached). Bot admin only.",
    category: "utility",
    guide: {
      en: "{pn} <command> — raw link for a command file\nReply to code or a .js file with {pn}\n{pn} <code> — raw link for typed code"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { run, formatRawBox, extractTypedText, findFileAttachment, fetchAttachmentText, USAGE }
};
