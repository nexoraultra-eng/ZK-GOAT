"use strict";

/**
 * zkWeb.js — ZK Bot web/API helpers
 * Author : ZK Zihad
 *
 * Small shared helpers for ZK Bot's web commands: timed
 * fetch calls, JSON/text/buffer reads with size limits,
 * temp-file downloads, attachment sending with cleanup,
 * and plain error wording. Every helper accepts an
 * optional fetchImpl so tests can run without network.
 */

const fs = require("fs-extra");
const path = require("path");
const dns = require("dns");
const http = require("http");
const https = require("https");

// ---------- IPv4 egress (v2.9.67) ----------
// Live Singapore failures ("network problem" mass fetch
// failures) match Happy-Eyeballs/AAAA stalls: the host
// resolves AAAA first and the IPv6 connect hangs until a
// long timeout. VM evidence (2026-12-19) could not prove
// the SG IPv6 hypothesis, but forcing IPv4 on every media
// request removes that stall class defensively. Fetch
// paths get an undici Agent with connect family 4; axios
// paths get shared keep-alive agents with a family-4 DNS
// lookup (falling back to the default lookup only when a
// host has no A record at all).
function ipv4Lookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  const opts = { ...(options || {}), family: 4 };
  dns.lookup(hostname, opts, (err, address, family) => {
    if (err) return dns.lookup(hostname, options || {}, callback);
    return callback(null, address, family);
  });
}

const ipv4HttpsAgent = new https.Agent({ keepAlive: true, family: 4, lookup: ipv4Lookup });
const ipv4HttpAgent = new http.Agent({ keepAlive: true, family: 4, lookup: ipv4Lookup });

let ipv4DispatcherCache; // undefined = untried, null = undici unavailable
function getIpv4Dispatcher() {
  if (ipv4DispatcherCache !== undefined) return ipv4DispatcherCache;
  try {
    const { Agent } = require("undici");
    ipv4DispatcherCache = new Agent({ connect: { family: 4 } });
  } catch (_) {
    ipv4DispatcherCache = null;
  }
  return ipv4DispatcherCache;
}

// A brand-new single-connection dispatcher: a stall retry
// on this can never reuse the pooled socket that just
// stalled (v2.9.67 fresh-connection retry).
function freshIpv4Dispatcher() {
  try {
    const { Agent } = require("undici");
    return new Agent({ connect: { family: 4 }, connections: 1 });
  } catch (_) {
    return null;
  }
}

const APP_UA = "ZKBot/2.7 (https://github.com/ventronai/zk-bot)";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const LIMITS = {
  image: 25 * 1024 * 1024,
  video: 83 * 1024 * 1024,
  audio: 26 * 1024 * 1024,
  file: 25 * 1024 * 1024
};

const TMP_DIR = path.join(__dirname, "..", "tmp");

function getFetch(fetchImpl) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== "function") throw new Error("fetch is not available in this Node version");
  return fn;
}

function headerGet(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

function makeError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function isCloudflareText(text) {
  return /just a moment|attention required|cloudflare/i.test(String(text || ""));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 30000, fetchImpl) {
  const fetchFn = getFetch(fetchImpl);
  const { headerTimeoutMs, signal: callerSignal, dispatcher: optDispatcher, ...fetchOptions } = options;
  // v2.9.67: IPv4 dispatcher on real fetches. An injected
  // fetchImpl owns its own transport (tests), so the
  // dispatcher is only added for the global fetch or when
  // the caller passes one explicitly (fresh-connection
  // retry).
  const dispatcher = optDispatcher || (fetchImpl ? undefined : getIpv4Dispatcher());
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  if (timer && typeof timer.unref === "function") timer.unref();
  // v2.9.48: combine the caller's signal with our timeout —
  // the old `options.signal || controller.signal` silently
  // disabled the timeout whenever a caller passed a signal.
  // headerTimeoutMs separately bounds connect+headers: the
  // header timer clears the moment headers land, the body
  // timer above stays armed for the whole read.
  let headerTimer = null;
  if (controller && callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", () => controller.abort(callerSignal.reason), { once: true });
  }
  if (controller && headerTimeoutMs) {
    headerTimer = setTimeout(() => controller.abort(), headerTimeoutMs);
    if (typeof headerTimer.unref === "function") headerTimer.unref();
  }

  try {
    const res = await fetchFn(url, {
      ...fetchOptions,
      ...(dispatcher ? { dispatcher } : {}),
      signal: controller?.signal
    });
    if (headerTimer) clearTimeout(headerTimer);
    return res;
  } catch (err) {
    if (headerTimer) clearTimeout(headerTimer);
    throw asTimeoutError(err, timeoutMs);
  }
  // NOTE: the timer is intentionally NOT cleared here. It
  // must stay armed while the caller reads the response
  // body — clearing it at headers let a stalled/trickling
  // body hang forever (Pinterest video 30-minute hang,
  // v2.9.15). The timer is unref'd and aborting a completed
  // request is a harmless no-op.
}

function asTimeoutError(err, timeoutMs) {
  if (err?.name === "AbortError" || err?.code === 20)
    return makeError(`Request timed out after ${Math.round(timeoutMs / 1000)}s`, "ZK_TIMEOUT");
  return err;
}

function buildUrl(url, params) {
  if (!params || !Object.keys(params).length) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${new URLSearchParams(params).toString()}`;
}

async function readResponseText(res) {
  if (typeof res.text === "function") return await res.text();
  if (typeof res.arrayBuffer === "function") return Buffer.from(await res.arrayBuffer()).toString("utf8");
  return "";
}

async function assertOk(res, label = "API") {
  if (res.ok) return;
  let text = "";
  try {
    text = await readResponseText(res);
  } catch (_) {}
  if (isCloudflareText(text)) {
    throw makeError(`${label} blocked by Cloudflare (HTTP ${res.status})`, "ZK_CLOUDFLARE", {
      status: res.status
    });
  }
  const snippet = cleanText(text).slice(0, 160);
  throw makeError(snippet ? `${label} HTTP ${res.status}: ${snippet}` : `${label} HTTP ${res.status}`, "ZK_HTTP", {
    status: res.status
  });
}

async function fetchJson(url, options = {}) {
  const { params, timeoutMs = 30000, fetchImpl, label = "API", headers = {}, ...rest } = options;
  const res = await fetchWithTimeout(buildUrl(url, params), {
    ...rest,
    headers: { "User-Agent": APP_UA, Accept: "application/json", ...headers }
  }, timeoutMs, fetchImpl);
  await assertOk(res, label);
  let text;
  try {
    text = await readResponseText(res);
  } catch (err) {
    throw asTimeoutError(err, timeoutMs);
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    if (isCloudflareText(text)) throw makeError(`${label} blocked by Cloudflare`, "ZK_CLOUDFLARE");
    throw makeError(`${label} did not return valid JSON`, "ZK_BAD_JSON");
  }
}

async function fetchText(url, options = {}) {
  const { params, timeoutMs = 30000, fetchImpl, label = "Website", headers = {}, ...rest } = options;
  const res = await fetchWithTimeout(buildUrl(url, params), {
    ...rest,
    headers: { "User-Agent": BROWSER_UA, ...headers }
  }, timeoutMs, fetchImpl);
  await assertOk(res, label);
  try {
    return await readResponseText(res);
  } catch (err) {
    throw asTimeoutError(err, timeoutMs);
  }
}

function contentLengthOf(res) {
  const raw = headerGet(res.headers, "content-length");
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// v2.9.67: a 200 with Content-Length: 0 is a dead tunnel
// (live evidence: Cobalt liubquanti tunnel answered 200
// with 0 bytes) — reject at headers instead of streaming
// an empty body into the send path.
function assertNonEmptyDeclared(res, label = "Download") {
  const raw = headerGet(res.headers, "content-length");
  if (raw !== null && raw !== undefined && String(raw).trim() === "0") {
    throw makeError(`${label} returned an empty file`, "ZK_EMPTY");
  }
}

function tooLargeError(size, maxBytes) {
  return makeError(
    `File is larger than Messenger's limit (${formatBytes(size)} > ${formatBytes(maxBytes)})`,
    "ZK_TOO_LARGE",
    { size, maxBytes }
  );
}

async function fetchBuffer(url, options = {}) {
  const {
    maxBytes = LIMITS.file,
    timeoutMs = 60000,
    fetchImpl,
    label = "Download",
    headers = {},
    ...rest
  } = options;
  const res = await fetchWithTimeout(url, {
    ...rest,
    headers: { "User-Agent": BROWSER_UA, ...headers },
    redirect: "follow"
  }, timeoutMs, fetchImpl);
  await assertOk(res, label);
  assertNonEmptyDeclared(res, label);

  const declared = contentLengthOf(res);
  if (declared && declared > maxBytes) throw tooLargeError(declared, maxBytes);

  let buffer;
  try {
    if (typeof res.arrayBuffer === "function") {
      buffer = Buffer.from(await res.arrayBuffer());
    } else if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
      const chunks = [];
      let total = 0;
      for await (const chunk of res.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) throw tooLargeError(total, maxBytes);
        chunks.push(buf);
      }
      buffer = Buffer.concat(chunks);
    } else {
      throw makeError(`${label} response body could not be read`, "ZK_BAD_RESPONSE");
    }
  } catch (err) {
    throw asTimeoutError(err, timeoutMs);
  }

  if (buffer.length > maxBytes) throw tooLargeError(buffer.length, maxBytes);
  return {
    buffer,
    size: buffer.length,
    contentType: headerGet(res.headers, "content-type") || "",
    finalUrl: res.url || url
  };
}

function extensionFromContentType(contentType = "") {
  const ct = String(contentType).toLowerCase();
  if (ct.includes("image/png")) return ".png";
  if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return ".jpg";
  if (ct.includes("image/gif")) return ".gif";
  if (ct.includes("image/webp")) return ".webp";
  if (ct.includes("video/mp4")) return ".mp4";
  if (ct.includes("video/webm")) return ".webm";
  if (ct.includes("audio/mpeg")) return ".mp3";
  if (ct.includes("audio/mp4")) return ".m4a";
  return "";
}

function extensionFromUrl(url = "") {
  try {
    const pathname = new URL(url).pathname;
    const ext = path.extname(pathname).toLowerCase();
    return /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : "";
  } catch (_) {
    return "";
  }
}

function safeExt(ext, fallback = ".bin") {
  const clean = String(ext || "").toLowerCase();
  return /^\.[a-z0-9]{2,5}$/.test(clean) ? clean : fallback;
}

async function writeBufferToTemp(buffer, { prefix = "zkweb", ext = ".bin" } = {}) {
  await fs.ensureDir(TMP_DIR);
  const filePath = path.join(
    TMP_DIR,
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt(ext)}`
  );
  await fs.writeFile(filePath, buffer);
  return filePath;
}

async function downloadToTemp(url, options = {}) {
  const {
    maxBytes = LIMITS.file,
    timeoutMs = 120000,
    fetchImpl,
    label = "Download",
    prefix = "zkweb",
    ext,
    headers = {},
    ...rest
  } = options;

  const res = await fetchWithTimeout(url, {
    ...rest,
    headers: { "User-Agent": BROWSER_UA, ...headers },
    redirect: "follow"
  }, timeoutMs, fetchImpl);
  await assertOk(res, label);
  assertNonEmptyDeclared(res, label);

  const declared = contentLengthOf(res);
  if (declared && declared > maxBytes) throw tooLargeError(declared, maxBytes);

  const contentType = headerGet(res.headers, "content-type") || "";
  const finalUrl = res.url || url;
  const chosenExt = safeExt(ext || extensionFromContentType(contentType) || extensionFromUrl(finalUrl), ".bin");

  await fs.ensureDir(TMP_DIR);
  const filePath = path.join(
    TMP_DIR,
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${chosenExt}`
  );

  let size = 0;
  const writeStream = fs.createWriteStream(filePath);
  const writeChunk = (chunk) =>
    new Promise((resolve, reject) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        writeStream.destroy();
        reject(tooLargeError(size, maxBytes));
        return;
      }
      if (!writeStream.write(buf)) writeStream.once("drain", resolve);
      else resolve();
    });

  try {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) await writeChunk(value);
      }
    } else if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
      for await (const chunk of res.body) await writeChunk(chunk);
    } else if (typeof res.arrayBuffer === "function") {
      await writeChunk(Buffer.from(await res.arrayBuffer()));
    } else {
      throw makeError(`${label} response body could not be read`, "ZK_BAD_RESPONSE");
    }
    await new Promise((resolve, reject) => {
      writeStream.end(resolve);
      writeStream.once("error", reject);
    });
  } catch (err) {
    writeStream.destroy();
    await fs.remove(filePath).catch(() => {});
    throw asTimeoutError(err, timeoutMs);
  }

  return { path: filePath, size, contentType, finalUrl };
}

// v2.9.41: streaming download for fast audio sends. The
// response body is handed to the caller as a Node stream
// the moment headers land, so the Messenger upload starts
// while the bytes are still downloading (no temp-file
// round trip). The stream carries filename/contentType
// properties: fca-nx keys the upload media type off them
// (a bare stream would upload as a generic file), and ZK
// FCA's attachmentToFile reads the same properties. A
// byte-counting transform enforces the size cap while
// streaming. fetchWithTimeout's timer stays armed for
// the whole stream lifetime, so timeoutMs bounds headers
// + body together.
async function fetchStream(url, options = {}) {
  const {
    maxBytes = LIMITS.audio,
    timeoutMs = 10000,
    headerTimeoutMs,
    signal,
    fetchImpl,
    label = "Stream download",
    headers = {},
    filenamePrefix = "zk-stream",
    fallbackExt = ".m4a",
    fallbackContentType = "audio/mp4",
    ...rest
  } = options;

  const res = await fetchWithTimeout(url, {
    ...rest,
    headerTimeoutMs,
    signal,
    headers: { "User-Agent": BROWSER_UA, ...headers },
    redirect: "follow"
  }, timeoutMs, fetchImpl);
  await assertOk(res, label);
  assertNonEmptyDeclared(res, label);

  const declared = contentLengthOf(res);
  if (declared && declared > maxBytes) throw tooLargeError(declared, maxBytes);

  const contentType = headerGet(res.headers, "content-type") || "";
  const finalUrl = res.url || url;
  const { Readable, Transform } = require("stream");
  let source;
  if (res.body && typeof res.body.getReader === "function") {
    source = Readable.fromWeb(res.body);
  } else if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
    source = Readable.from(res.body);
  } else if (typeof res.arrayBuffer === "function") {
    source = Readable.from([Buffer.from(await res.arrayBuffer())]);
  } else {
    throw makeError(`${label} response body could not be read`, "ZK_BAD_RESPONSE");
  }

  let size = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) {
        callback(tooLargeError(size, maxBytes));
        return;
      }
      callback(null, chunk);
    }
  });
  const stream = source.pipe(counter);
  const ext = safeExt(extensionFromContentType(contentType) || extensionFromUrl(finalUrl), fallbackExt);
  stream.filename = `${filenamePrefix}${ext}`;
  stream.contentType = contentType || fallbackContentType;
  return { stream, contentType: stream.contentType, filename: stream.filename, finalUrl };
}

async function cleanupFiles(files, delayMs = 2000) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  const remove = async () => {
    await Promise.all(list.map((file) => fs.remove(file).catch(() => {})));
  };
  if (!delayMs) return remove();
  const timer = setTimeout(remove, delayMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

async function sendWithAttachments(message, body, files, { cleanupDelayMs = 2000 } = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (!list.length) return message.reply(body);
  const attachment = list.length === 1 ? fs.createReadStream(list[0]) : list.map((f) => fs.createReadStream(f));
  try {
    return await message.reply({ body, attachment });
  } finally {
    await cleanupFiles(list, cleanupDelayMs);
  }
}

async function fetchImageToTemp(url, options = {}) {
  const result = await fetchBuffer(url, {
    maxBytes: LIMITS.image,
    timeoutMs: 60000,
    label: options.label || "Image download",
    ...options
  });
  const ct = String(result.contentType || "").toLowerCase();
  const ext = extensionFromContentType(ct) || extensionFromUrl(result.finalUrl) || ".jpg";
  if (ct && !ct.startsWith("image/") && ![".jpg", ".jpeg", ".png", ".gif", ".webp"].includes(ext)) {
    throw makeError("Downloaded file is not an image", "ZK_NOT_IMAGE");
  }
  const filePath = await writeBufferToTemp(result.buffer, { prefix: options.prefix || "zkimage", ext });
  return { ...result, path: filePath };
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text, max = 350) {
  const clean = cleanText(text);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trim()}…`;
}

function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? "0");
  return new Intl.NumberFormat("en-US").format(n);
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function pickRandom(items, random = Math.random) {
  if (!Array.isArray(items) || !items.length) return null;
  const idx = Math.min(items.length - 1, Math.floor(random() * items.length));
  return items[idx];
}

function safeErrorMessage(err, fallback = "Could not complete the task") {
  if (!err) return fallback;
  if (err.code === "ZK_CLOUDFLARE") return "This service is blocking bot requests right now, try again later";
  if (err.code === "ZK_TIMEOUT") return "Server took too long to respond, try again";
  if (err.code === "ZK_TOO_LARGE") return err.message;
  if (err.code === "ZK_NOT_IMAGE") return err.message;
  const message = cleanText(err.message || err);
  return message ? `${fallback}: ${message.slice(0, 220)}` : fallback;
}

module.exports = {
  APP_UA,
  BROWSER_UA,
  LIMITS,
  TMP_DIR,
  ipv4Lookup,
  ipv4HttpsAgent,
  ipv4HttpAgent,
  getIpv4Dispatcher,
  freshIpv4Dispatcher,
  fetchWithTimeout,
  fetchJson,
  fetchText,
  fetchBuffer,
  fetchStream,
  downloadToTemp,
  writeBufferToTemp,
  fetchImageToTemp,
  sendWithAttachments,
  cleanupFiles,
  cleanText,
  truncate,
  formatNumber,
  formatBytes,
  pickRandom,
  safeErrorMessage,
  extensionFromContentType,
  extensionFromUrl,
  _test: { buildUrl, isCloudflareText, headerGet, contentLengthOf, tooLargeError, assertNonEmptyDeclared }
};
