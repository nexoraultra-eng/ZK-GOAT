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
const net = require("net");

// ---------- IPv4 + DoH egress (v2.9.67, v2.9.68) ----------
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
//
// v2.9.68: the 19:37–19:39 +06 live logs showed many
// ENOTFOUNDs — Render SG's system resolver itself is
// failing. Media lookups now resolve A records over
// Cloudflare DNS-over-HTTPS first (the 1.1.1.1 IP-literal
// endpoint needs no DNS at all; cloudflare-dns.com is the
// second endpoint), hard-capped at 1.5s with a 5-minute
// cache, and fall back to the system resolver whenever
// DoH fails or returns no A record. TCP connect gets a
// 3s undici connectTimeout so dead hosts fail fast.
const DOH_TIMEOUT_MS = 1500;
// v2.9.73: the system side of the DNS race gets its own
// hard cap. Ohio 2026-12-20 12:37: a hanging dns.lookup
// settled ENOTFOUND only after 24009ms — the race waited
// for BOTH paths to settle, so one hung glibc lookup
// stalled every search source for 24s against a 5s cap.
// A system lookup that has not answered in 2s settles
// as a failure; DoH (1.5s cap) usually wins first.
const SYSTEM_DNS_CAP_MS = 2000;
const DOH_CACHE_TTL_MS = 5 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 3000;
const DOH_ENDPOINTS = [
  "https://1.1.1.1/dns-query",
  "https://cloudflare-dns.com/dns-query"
];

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

function dohEnabled() {
  return !/^(0|false|off)$/i.test(String(process.env.ZK_DOH || ""));
}

function parseDohJson(data) {
  if (!data || typeof data !== "object" || Number(data.Status) !== 0) return [];
  const answers = Array.isArray(data.Answer) ? data.Answer : [];
  const addresses = [];
  const seen = new Set();
  for (const answer of answers) {
    if (Number(answer?.type) !== 1) continue; // A records only
    const address = String(answer?.data || "").trim();
    if (net.isIP(address) !== 4 || seen.has(address)) continue;
    seen.add(address);
    addresses.push({ address, family: 4 });
  }
  return addresses;
}

const dohCache = new Map(); // host -> { expiresAt, addresses }
const dohInflight = new Map(); // host -> Promise<addresses>

// v2.9.69: DNS race. Ohio 2026-12-19 23:19 evidence: every
// media resolver timed out at once while the sources were
// alive — a host-side connect/DNS stall, not dead sources.
// DoH-first alone still serializes behind a stalled DoH
// path, so lookups now RACE Cloudflare DoH (1.5s cap)
// against the system resolver: first non-empty answer
// wins, the winner is cached for 5 minutes, and the
// winning mode (doh|system|cache) is remembered per host
// so resolver FAIL logs can name which DNS path served
// (or stalled) the request. An all-network-timeout round
// failure clears these caches before round 2.
const dnsCache = new Map(); // host -> { expiresAt, addresses }
const dnsModeByHost = new Map(); // host -> doh|system|cache

function clearDohCache() {
  dohCache.clear();
  dohInflight.clear();
  dnsCache.clear();
  dnsModeByHost.clear();
}

function normalizeDnsHost(hostname) {
  return String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
}

function getDnsMode(hostname) {
  return dnsModeByHost.get(normalizeDnsHost(hostname)) || "system";
}

function defaultSystemLookupAddresses(hostname) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { family: 4, all: true }, (err, addresses) => {
      // v2.9.70: surface the error instead of flattening it
      // to an empty answer — the race below must tell a
      // system ENOTFOUND apart from "no A record" so it
      // waits for a pending DoH rescue instead of failing.
      if (err) return reject(err);
      if (!Array.isArray(addresses)) return resolve([]);
      resolve(addresses
        .filter((a) => a && net.isIP(a.address) === 4)
        .map((a) => ({ address: a.address, family: 4 })));
    });
  });
}

function withDnsCap(promise, ms) {
  let timer = null;
  const cap = new Promise((resolve) => {
    // v2.9.73: ref'd — a DNS cap must fire even when the
    // loop is otherwise quiet; an unref'd timer loses to
    // a hung lookup and the race outlives its budget.
    timer = setTimeout(() => resolve([]), ms);
  });
  return Promise.race([Promise.resolve(promise).catch(() => []), cap])
    .finally(() => clearTimeout(timer));
}

// v2.9.73: settle the system lookup as a failure at the
// cap instead of waiting out glibc's ~20s+ resolver
// timeout (Ohio: ENOTFOUND after 24009ms).
function capSystemLookup(promise, ms) {
  let timer = null;
  const cap = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      addresses: [],
      err: Object.assign(new Error(`DNS lookup timed out after ${ms}ms`), { code: "ZK_DNS_TIMEOUT" })
    }), ms);
  });
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer));
}

// Race DoH against the system resolver. Returns
// { addresses, mode } — mode names the winning path.
async function resolveHostAddresses(hostname, opts = {}) {
  const host = normalizeDnsHost(hostname);
  if (!host || net.isIP(host)) return { addresses: [], mode: "system" };
  const now = Date.now();
  const cached = dnsCache.get(host);
  if (cached && cached.expiresAt > now) {
    dnsModeByHost.set(host, "cache");
    return { addresses: cached.addresses, mode: "cache" };
  }
  if (cached) dnsCache.delete(host);
  const dohTimeoutMs = opts.dohTimeoutMs ?? DOH_TIMEOUT_MS;
  const systemDnsCapMs = opts.systemDnsCapMs ?? SYSTEM_DNS_CAP_MS;
  const systemLookup = opts.systemLookup || defaultSystemLookupAddresses;
  const dohPromise = (dohEnabled() || opts.fetchImpl)
    ? withDnsCap(dohLookupAddresses(host, opts.fetchImpl || globalThis.fetch), dohTimeoutMs)
    : Promise.resolve([]);
  // v2.9.70: Ohio round-2 evidence — refreshed instances
  // failed ENOTFOUND with dnsMode=system while DoH could
  // have answered. A system lookup that ERRORS (or returns
  // empty) must never settle the race as failed while DoH
  // is still pending inside its cap: the lookup fails only
  // when BOTH paths settled empty/errored (the DoH cap
  // expiry counts as its settle). A DoH rescue records
  // dnsMode=doh via the winner below.
  // v2.9.73: the system side settles as a failure at its
  // own 2s cap — "both settled" can no longer mean
  // waiting out a hung glibc lookup (Ohio 12:37:
  // ENOTFOUND at 24009ms inside a 5000ms search cap).
  const systemPromise = capSystemLookup(
    Promise.resolve()
      .then(() => systemLookup(host))
      .then((addresses) => ({ addresses: Array.isArray(addresses) ? addresses : [], err: null }))
      .catch((err) => ({ addresses: [], err })),
    systemDnsCapMs
  );
  const winner = await new Promise((resolve) => {
    let dohSettled = false;
    let systemSettled = false;
    let done = false;
    const finish = (addresses, mode) => {
      if (done) return;
      done = true;
      clearTimeout(raceCapTimer);
      resolve({ addresses, mode });
    };
    // Belt and braces: the whole race settles empty at
    // max(doh, system) cap + slack even if a path's own
    // settle bookkeeping ever misses.
    const raceCapTimer = setTimeout(
      () => finish([], "system"),
      Math.max(dohTimeoutMs, systemDnsCapMs) + 250
    );
    const maybeFail = () => {
      if (dohSettled && systemSettled) finish([], "system");
    };
    dohPromise.then((a) => {
      dohSettled = true;
      if (a && a.length) finish(a, "doh");
      else maybeFail();
    }, () => {
      dohSettled = true;
      maybeFail();
    });
    systemPromise.then(({ addresses }) => {
      systemSettled = true;
      if (addresses && addresses.length) finish(addresses, "system");
      else maybeFail();
    });
  });
  if (winner.addresses.length) {
    dnsCache.set(host, { expiresAt: Date.now() + DOH_CACHE_TTL_MS, addresses: winner.addresses });
    dnsModeByHost.set(host, winner.mode);
  }
  return winner;
}

async function fetchDohEndpoint(endpoint, hostname, timeoutMs, fetchImpl) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof timer.unref === "function") timer.unref();
  try {
    const res = await Promise.race([
      fetchImpl(`${endpoint}?name=${encodeURIComponent(hostname)}&type=A`, {
        headers: { Accept: "application/dns-json" },
        signal: controller?.signal
      }),
      new Promise((_, reject) => {
        const cap = setTimeout(() => reject(new Error("DoH timeout")), timeoutMs);
        if (typeof cap.unref === "function") cap.unref();
      })
    ]);
    if (!res || res.ok === false) throw new Error(`DoH HTTP ${res?.status || "?"}`);
    const data = typeof res.json === "function" ? await res.json() : JSON.parse(await res.text());
    return parseDohJson(data);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function dohLookupAddresses(hostname, fetchImpl = globalThis.fetch) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || net.isIP(host) || typeof fetchImpl !== "function") return [];
  const now = Date.now();
  const cached = dohCache.get(host);
  if (cached && cached.expiresAt > now) return cached.addresses;
  if (cached) dohCache.delete(host);
  if (dohInflight.has(host)) return dohInflight.get(host);

  const run = (async () => {
    const startedAt = Date.now();
    for (let i = 0; i < DOH_ENDPOINTS.length; i++) {
      const remaining = DOH_TIMEOUT_MS - (Date.now() - startedAt);
      if (remaining <= 0) break;
      // The IP-literal endpoint gets the first slice; the
      // named endpoint keeps whatever is left of the cap.
      const slice = i === 0 ? Math.min(1000, remaining) : remaining;
      try {
        const addresses = await fetchDohEndpoint(DOH_ENDPOINTS[i], host, slice, fetchImpl);
        if (addresses.length) {
          dohCache.set(host, { expiresAt: Date.now() + DOH_CACHE_TTL_MS, addresses });
          return addresses;
        }
      } catch (_) {
        // Try the next endpoint, then the system resolver.
      }
    }
    return [];
  })();
  dohInflight.set(host, run);
  try {
    return await run;
  } finally {
    dohInflight.delete(host);
  }
}

// dns.lookup-compatible lookup: DoH races the system
// resolver (v2.9.69), first answer wins, winner cached
// 5 minutes. IP literals and IPv6-family requests go
// straight to the system lookup.
function dohLookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  const opts = options || {};
  if (net.isIP(String(hostname || "")) || opts.family === 6) {
    return ipv4Lookup(hostname, opts, callback);
  }
  resolveHostAddresses(hostname)
    .then(({ addresses }) => {
      // v2.9.73: an empty race means BOTH capped paths
      // failed — fail the lookup fast (ENOTFOUND) so the
      // connect attempt dies inside its budget instead
      // of re-entering an uncapped system lookup that
      // can hang ~24s (the Ohio 12:37 search leak).
      if (!addresses.length) {
        return callback(Object.assign(
          new Error(`getaddrinfo ENOTFOUND ${normalizeDnsHost(hostname)}`),
          { code: "ENOTFOUND", hostname: normalizeDnsHost(hostname) }
        ));
      }
      if (opts.all) return callback(null, addresses.map((a) => ({ ...a })));
      return callback(null, addresses[0].address, 4);
    })
    .catch((err) => callback(err instanceof Error ? err : Object.assign(
      new Error(`getaddrinfo ENOTFOUND ${normalizeDnsHost(hostname)}`),
      { code: "ENOTFOUND", hostname: normalizeDnsHost(hostname) }
    )));
}

const ipv4HttpsAgent = new https.Agent({ keepAlive: true, family: 4, lookup: dohLookup });
const ipv4HttpAgent = new http.Agent({ keepAlive: true, family: 4, lookup: dohLookup });

function ipv4DispatcherOptions() {
  return {
    connectTimeout: CONNECT_TIMEOUT_MS,
    connect: { family: 4, lookup: dohLookup }
  };
}

let ipv4DispatcherCache; // undefined = untried, null = undici unavailable
function getIpv4Dispatcher() {
  if (ipv4DispatcherCache !== undefined) return ipv4DispatcherCache;
  try {
    const { Agent } = require("undici");
    ipv4DispatcherCache = new Agent(ipv4DispatcherOptions());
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
    return new Agent({ ...ipv4DispatcherOptions(), connections: 1 });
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

// v2.9.77: parallel chunked download. Ohio evidence
// 2026-12-20 15:00: single-connection throughput
// collapses intermittently (1.4MB sing downloadMs=18292
// on one run, 994ms on the next). Four parallel Range
// chunks ride out a per-connection collapse. A 1-byte
// Range probe decides: 206 + total >1MB -> 4 parallel
// chunks written at offsets, byte-verified, one retry
// per chunk; 200 (Range ignored) -> the probe response
// itself streams sequentially, so no byte is fetched
// twice; probe HTTP refusals (400/403/416) fall back to
// one plain GET.
const PARALLEL_CHUNKS = 4;
const PARALLEL_MIN_BYTES = 1024 * 1024;

function parseContentRangeTotal(res) {
  const range = headerGet(res.headers, "content-range") || "";
  const total = Number(String(range).split("/")[1] || 0);
  return Number.isFinite(total) ? total : 0;
}

async function downloadParallelChunks(url, filePath, total, ctx) {
  const { maxBytes, deadlineAt, fetchImpl, label, headers, rest, chunkCount } = ctx;
  const chunkSize = Math.ceil(total / chunkCount);
  const ranges = [];
  for (let start = 0; start < total; start += chunkSize) {
    ranges.push({ start, end: Math.min(total - 1, start + chunkSize - 1) });
  }
  const handle = await require("fs").promises.open(filePath, "w");
  let written = 0;
  const fetchChunk = async ({ start, end }) => {
    let lastErr;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) throw makeError(`${label} timed out`, "ZK_TIMEOUT");
      try {
        const res = await fetchWithTimeout(url, {
          ...rest,
          headers: { "User-Agent": BROWSER_UA, ...headers, Range: `bytes=${start}-${end}` },
          redirect: "follow",
          ...(attempt > 1 && !fetchImpl ? { dispatcher: freshIpv4Dispatcher() } : {})
        }, remainingMs, fetchImpl);
        if (res.status === 200) {
          const err = makeError(`${label}: server ignored Range request`, "ZK_NO_RANGE");
          throw err;
        }
        await assertOk(res, label);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length !== end - start + 1) {
          throw makeError(`${label} chunk size mismatch`, "ZK_BAD_RESPONSE");
        }
        return buf;
      } catch (err) {
        lastErr = err;
        if (err.code === "ZK_NO_RANGE" || attempt === 2) throw err;
      }
    }
    throw lastErr;
  };
  try {
    await handle.truncate(total);
    await Promise.all(ranges.map(async (range) => {
      const buf = await fetchChunk(range);
      await handle.write(buf, 0, buf.length, range.start);
      written += buf.length;
      if (written > maxBytes) throw tooLargeError(written, maxBytes);
    }));
    if (written !== total) throw makeError(`${label} downloaded file is incomplete`, "ZK_BAD_RESPONSE");
  } finally {
    await handle.close().catch(() => {});
  }
  return { size: written, chunks: ranges.length };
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
    parallelChunks = PARALLEL_CHUNKS,
    parallelMinBytes = PARALLEL_MIN_BYTES,
    knownSize = 0,
    ...rest
  } = options;
  const startedAt = Date.now();
  const deadlineAt = startedAt + timeoutMs;

  // v2.9.77 Range probe (skipped when the caller opts
  // out or the known size is already ≤1MB).
  let probeRes = null;
  let probeTotal = 0;
  if (parallelChunks > 1 && !(knownSize > 0 && knownSize <= parallelMinBytes)) {
    try {
      probeRes = await fetchWithTimeout(url, {
        ...rest,
        headers: { "User-Agent": BROWSER_UA, ...headers, Range: "bytes=0-0" },
        redirect: "follow",
        headerTimeoutMs: Math.min(4000, timeoutMs)
      }, timeoutMs, fetchImpl);
    } catch (err) {
      // A probe that cannot even connect leaves the plain
      // GET to produce the real error (or succeed).
      if (deadlineAt - Date.now() <= 250) throw err;
      probeRes = null;
    }
    if (probeRes && probeRes.status === 206) {
      probeTotal = parseContentRangeTotal(probeRes);
      if (probeRes.body && typeof probeRes.body.cancel === "function") probeRes.body.cancel().catch(() => {});
      if (probeTotal && probeTotal > maxBytes) throw tooLargeError(probeTotal, maxBytes);
      if (probeTotal > parallelMinBytes) {
        const contentType = headerGet(probeRes.headers, "content-type") || "";
        const finalUrl = probeRes.url || url;
        const chosenExt = safeExt(ext || extensionFromContentType(contentType) || extensionFromUrl(finalUrl), ".bin");
        await fs.ensureDir(TMP_DIR);
        const filePath = path.join(
          TMP_DIR,
          `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${chosenExt}`
        );
        try {
          const { size, chunks } = await downloadParallelChunks(url, filePath, probeTotal, {
            maxBytes, deadlineAt, fetchImpl, label, headers, rest,
            chunkCount: parallelChunks
          });
          return { path: filePath, size, contentType, finalUrl, chunks, downloadMs: Date.now() - startedAt };
        } catch (err) {
          await fs.remove(filePath).catch(() => {});
          if (err.code !== "ZK_NO_RANGE") throw err;
          // Range ignored mid-flight: sequential below.
          probeRes = null;
        }
      } else {
        // Small file: one plain GET below.
        probeRes = null;
      }
    } else if (probeRes && ![200].includes(probeRes.status)) {
      // 400/403/416 on a Range probe does not prove the
      // plain GET fails (some CDNs refuse Range only).
      if ([400, 403, 416].includes(probeRes.status)) {
        if (probeRes.body && typeof probeRes.body.cancel === "function") probeRes.body.cancel().catch(() => {});
        probeRes = null;
      } else {
        await assertOk(probeRes, label);
      }
    }
  }

  const res = probeRes || await fetchWithTimeout(url, {
    ...rest,
    headers: { "User-Agent": BROWSER_UA, ...headers },
    redirect: "follow"
  }, Math.max(1, deadlineAt - Date.now()), fetchImpl);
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

  return { path: filePath, size, contentType, finalUrl, chunks: 1, downloadMs: Date.now() - startedAt };
}

// v2.9.41: streaming download for fast audio sends. The
// response body is handed to the caller as a Node stream
// the moment headers land, so the Messenger upload starts
// while the bytes are still downloading (no temp-file
// round trip). The stream carries filename/contentType
// properties: the former nx engine keys the upload media type off them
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

// v2.9.77 warm keep-alive: Ohio's egress blackholes
// intermittently and cold DNS/TLS adds seconds to the
// first media call after idle. A lightweight GET every
// 45s to the two hottest media hosts keeps DNS + TLS +
// the shared IPv4 dispatcher warm. Failures only are
// logged ([ZK Warm] fail host=…); the timer is unref'd
// so it never holds the process open.
const WARM_TARGETS = [
  "https://pipedapi.cmf.sh/",
  "https://tikwm.com/"
];
const WARM_INTERVAL_MS = 45000;
const WARM_TIMEOUT_MS = 2000;
let warmTimer = null;

async function warmTick(deps = {}) {
  const targets = deps.targets || WARM_TARGETS;
  const log = deps.log || ((line) => console.log(line));
  await Promise.all(targets.map(async (target) => {
    const host = (() => { try { return new URL(target).hostname; } catch (_) { return target; } })();
    try {
      const res = await fetchWithTimeout(target, {
        method: "GET",
        headers: { "User-Agent": BROWSER_UA },
        redirect: "follow"
      }, deps.timeoutMs ?? WARM_TIMEOUT_MS, deps.fetchImpl);
      if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {});
    } catch (err) {
      try { log(`[ZK Warm] fail host=${host} reason=${String((err && (err.code || err.message)) || err).slice(0, 60)}`); } catch (_) {}
    }
  }));
}

function startWarmKeepAlive(deps = {}) {
  if (warmTimer) return warmTimer;
  const setIntervalImpl = deps.setIntervalImpl || setInterval;
  const tick = () => { warmTick(deps).catch(() => {}); };
  tick();
  warmTimer = setIntervalImpl(tick, deps.intervalMs ?? WARM_INTERVAL_MS);
  if (warmTimer && typeof warmTimer.unref === "function") warmTimer.unref();
  return {
    stop() {
      const clearImpl = deps.clearIntervalImpl || clearInterval;
      clearImpl(warmTimer);
      warmTimer = null;
    }
  };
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
  dohLookup,
  dohLookupAddresses,
  resolveHostAddresses,
  getDnsMode,
  clearDohCache,
  clearDnsCache: clearDohCache,
  DOH_TIMEOUT_MS,
  SYSTEM_DNS_CAP_MS,
  DOH_CACHE_TTL_MS,
  DOH_ENDPOINTS,
  CONNECT_TIMEOUT_MS,
  ipv4DispatcherOptions,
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
  downloadParallelChunks,
  startWarmKeepAlive,
  warmTick,
  WARM_TARGETS,
  WARM_INTERVAL_MS,
  PARALLEL_CHUNKS,
  PARALLEL_MIN_BYTES,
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
  _test: { buildUrl, isCloudflareText, headerGet, contentLengthOf, tooLargeError, assertNonEmptyDeclared, parseDohJson, dohCache, dnsCache, dnsModeByHost }
};
