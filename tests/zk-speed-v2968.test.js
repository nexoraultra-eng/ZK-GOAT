"use strict";

// v2.9.68 sing/video round 5. Live logs 19:37–19:39 +06
// after v2.9.67: many hosts ENOTFOUND (Render SG system
// DNS failing), cmf/darkness intermittent timeouts,
// darkness API ok but direct download timeout. Fixes:
// DoH-based DNS (Cloudflare, 1.1.1.1 IP-literal primary,
// 1.5s cap, 5-min cache, system fallback) wired into the
// IPv4 agents/dispatcher lookup; one whole-download
// retry after 3s when every failure is network-class
// (raised totals sing 45s / video 60s, logged retry=1);
// 3s undici connectTimeout; ENOTFOUND instances park for
// 10 minutes instead of 5.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const dns = require("dns");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);

function mediaMessage(events) {
  return {
    reply: async (form) => {
      events.push(form);
      return { messageID: `m${events.length}` };
    },
    reaction: async () => {},
    unsend: async () => {}
  };
}

function networkAggregate() {
  const err = new Error("All download sources failed");
  err.failures = [
    { source: "piped", label: "Piped server", reason: "network problem (ENOTFOUND)" },
    { source: "invidious", label: "Invidious server", reason: "network timeout (ETIMEDOUT)" },
    { source: "innertube", label: "YouTube server", reason: "network timeout" }
  ];
  return err;
}

test("constants: raised retry totals, 3s delay, DoH caps, 30-min DNS cooldown", () => {
  assert.equal(zkMedia.SING_TOTAL_BUDGET_MS, 30000);
  assert.equal(zkMedia.VIDEO_TOTAL_BUDGET_MS, 45000);
  assert.equal(zkMedia.SING_RETRY_TOTAL_BUDGET_MS, 45000);
  assert.equal(zkMedia.VIDEO_RETRY_TOTAL_BUDGET_MS, 60000);
  assert.equal(zkMedia.MEDIA_RETRY_DELAY_MS, 3000);
  assert.equal(zkMedia.INSTANCE_FAIL_COOLDOWN_MS, 5 * 60 * 1000);
  // v2.9.70: ENOTFOUND cooldown raised 10 -> 30 minutes.
  assert.equal(zkMedia.INSTANCE_DNS_FAIL_COOLDOWN_MS, 30 * 60 * 1000);
  assert.equal(zkWeb.DOH_TIMEOUT_MS, 1500);
  assert.equal(zkWeb.DOH_CACHE_TTL_MS, 5 * 60 * 1000);
  assert.equal(zkWeb.CONNECT_TIMEOUT_MS, 3000);
  assert.equal(zkWeb.DOH_ENDPOINTS[0], "https://1.1.1.1/dns-query");
  assert.equal(zkWeb.DOH_ENDPOINTS[1], "https://cloudflare-dns.com/dns-query");
});

// ---------- DoH lookup ----------

test("parseDohJson: A records only, deduped, non-zero status rejected", () => {
  const parsed = zkWeb._test.parseDohJson({
    Status: 0,
    Answer: [
      { type: 5, data: "target.example." },
      { type: 1, data: "203.0.113.9" },
      { type: 1, data: "203.0.113.9" },
      { type: 1, data: "not-an-ip" },
      { type: 28, data: "2001:db8::1" },
      { type: 1, data: "203.0.113.10" }
    ]
  });
  assert.deepEqual(parsed, [
    { address: "203.0.113.9", family: 4 },
    { address: "203.0.113.10", family: 4 }
  ]);
  assert.deepEqual(zkWeb._test.parseDohJson({ Status: 3, Answer: [{ type: 1, data: "203.0.113.9" }] }), []);
  assert.deepEqual(zkWeb._test.parseDohJson(null), []);
});

test("dohLookup: 1.1.1.1 primary, dns-json Accept, 5-min cache", async () => {
  zkWeb.clearDohCache();
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      json: async () => ({ Status: 0, Answer: [{ type: 1, data: "203.0.113.9" }] })
    };
  };
  try {
    const first = await new Promise((resolve, reject) => {
      zkWeb.dohLookup("pipedapi.cmf.sh", {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
    });
    assert.deepEqual(first, { address: "203.0.113.9", family: 4 });
    assert.match(calls[0].url, /^https:\/\/1\.1\.1\.1\/dns-query\?name=pipedapi\.cmf\.sh&type=A$/);
    assert.equal(calls[0].opts.headers.Accept, "application/dns-json");

    const all = await new Promise((resolve, reject) => {
      zkWeb.dohLookup("pipedapi.cmf.sh", { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)));
    });
    assert.deepEqual(all, [{ address: "203.0.113.9", family: 4 }]);
    assert.equal(calls.length, 1, "second lookup served from cache");
  } finally {
    globalThis.fetch = realFetch;
    zkWeb.clearDohCache();
  }
});

test("dohLookup: DoH failure falls back to the system IPv4 lookup", async () => {
  zkWeb.clearDohCache();
  const realFetch = globalThis.fetch;
  const realLookup = dns.lookup;
  globalThis.fetch = async () => { throw new Error("DoH down"); };
  // v2.9.73 spec change: the race's system side calls
  // dns.lookup with all:true (and a 2s cap), so the stub
  // honors the real all:true contract.
  dns.lookup = (hostname, options, callback) => {
    if (typeof options === "function") { callback = options; options = {}; }
    if (options.all) return callback(null, [{ address: "203.0.113.7", family: 4 }]);
    return callback(null, "203.0.113.7", 4);
  };
  try {
    const result = await new Promise((resolve, reject) => {
      zkWeb.dohLookup("invidious.darkness.services", {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
    });
    assert.deepEqual(result, { address: "203.0.113.7", family: 4 });
  } finally {
    globalThis.fetch = realFetch;
    dns.lookup = realLookup;
    zkWeb.clearDohCache();
  }
});

test("dohLookup: hanging DoH settles at the 1.5s cap, then system fallback", async () => {
  zkWeb.clearDohCache();
  const realFetch = globalThis.fetch;
  const realLookup = dns.lookup;
  globalThis.fetch = () => new Promise(() => {}); // ignores abort
  // v2.9.73 spec change: system side of the race uses
  // all:true and wins immediately when it answers; the
  // lookup no longer waits out the DoH cap first.
  dns.lookup = (hostname, options, callback) => {
    if (typeof options === "function") { callback = options; options = {}; }
    if (options.all) return callback(null, [{ address: "203.0.113.8", family: 4 }]);
    return callback(null, "203.0.113.8", 4);
  };
  try {
    const startedAt = Date.now();
    const result = await new Promise((resolve, reject) => {
      zkWeb.dohLookup("slow.example", {}, (err, address) => (err ? reject(err) : resolve(address)));
    });
    const elapsed = Date.now() - startedAt;
    assert.equal(result, "203.0.113.8");
    assert.ok(elapsed < 2600, `hanging DoH never stalls the lookup (${elapsed}ms)`);
  } finally {
    globalThis.fetch = realFetch;
    dns.lookup = realLookup;
    zkWeb.clearDohCache();
  }
});

test("connect timeout wiring: dispatcher options + agents use DoH lookup", () => {
  const opts = zkWeb.ipv4DispatcherOptions();
  assert.equal(opts.connectTimeout, 3000);
  assert.equal(opts.connect.family, 4);
  assert.equal(opts.connect.lookup, zkWeb.dohLookup);
  assert.equal(zkWeb.ipv4HttpsAgent.options.lookup, zkWeb.dohLookup);
  assert.equal(zkWeb.ipv4HttpAgent.options.lookup, zkWeb.dohLookup);
  assert.equal(zkWeb.ipv4HttpsAgent.options.family, 4);
});

// ---------- ENOTFOUND cooldown ----------

test("ENOTFOUND parks an instance for 30 minutes; generic failure 5", () => {
  const health = new Map();
  const now = 1000000;
  const deps = { instanceHealth: health, now: () => now };
  const dnsErr = new Error("fetch failed");
  dnsErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND dead.example"), { code: "ENOTFOUND" });
  zkMedia.recordInstanceResult("piped", "https://dead.example", false, 100, deps, dnsErr);
  const dead = health.get("piped:https://dead.example");
  assert.equal(dead.failUntil, now + 30 * 60 * 1000);
  assert.equal(dead.lastErrorCode, "ENOTFOUND");

  zkMedia.recordInstanceResult("piped", "https://slow.example", false, 100, deps, new Error("network timeout"));
  assert.equal(health.get("piped:https://slow.example").failUntil, now + 5 * 60 * 1000);

  // The ENOTFOUND host is excluded while a healthy host exists.
  const ordered = zkMedia.orderInstances(
    "piped",
    ["https://dead.example", "https://good.example"],
    { instanceHealth: health, now: () => now + 1000 }
  );
  assert.deepEqual(ordered, ["https://good.example"]);
});

// ---------- network-class classification ----------

test("isAllNetworkClassFailure: all-network true, mixed/format/bot false", () => {
  assert.equal(zkMedia.isAllNetworkClassFailure(networkAggregate()), true);

  const mixed = networkAggregate();
  mixed.failures.push({ source: "api", label: "Song server (MP3 API)", reason: "No suitable format found" });
  assert.equal(zkMedia.isAllNetworkClassFailure(mixed), false);

  const dnsErr = new Error("fetch failed");
  dnsErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND x"), { code: "ENOTFOUND" });
  assert.equal(zkMedia.isAllNetworkClassFailure(dnsErr), true);
  assert.equal(zkMedia.isAllNetworkClassFailure(new Error("YouTube blocked it as a bot")), false);
  assert.equal(zkMedia.isAllNetworkClassFailure(new Error("Downloaded file is empty")), false);
  assert.equal(zkMedia.isAllNetworkClassFailure(null), false);
});

// ---------- whole-download retry ----------

test("fetchAndSend video: all-network failure retries once (retry=1) and wins", async () => {
  const events = [];
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  let calls = 0;
  try {
    const result = await zkMedia.fetchAndSend(
      { type: "video", videoId: "abc12345678", title: "Match", message: mediaMessage(events), event: { messageID: "u1" } },
      {
        mediaRetryDelayMs: 10,
        allTimeoutDownloadPauseMs: 10,
        videoTotalBudgetMs: 5000,
        videoRetryTotalBudgetMs: 10000,
        downloadWithSources: async ({ dest }) => {
          calls++;
          if (calls === 1) throw networkAggregate();
          fs.writeFileSync(dest, FTYP);
          return { title: "Match", sendPath: dest, audioAsVideo: false, source: "piped", timing: { totalMs: 5, raceMs: 5 } };
        }
      }
    );
    assert.equal(result.source, "piped");
  } finally {
    console.log = original;
  }
  assert.equal(calls, 2, "exactly one retry");
  assert.equal(events.length, 1, "one video message sent");
  assert.ok(lines.some((l) => /retry=1/.test(l)), "retry=1 logged");
});

test("fetchAndSend sing: all-network failure retries once inside the raised total", async () => {
  const events = [];
  let calls = 0;
  const budgets = [];
  const result = await zkMedia.fetchAndSend(
    { type: "audio", videoId: "abc12345678", title: "Gaan", message: mediaMessage(events), event: { messageID: "u1" }, searchMs: 0 },
    {
      mediaRetryDelayMs: 10,
      // v2.9.70: all-timeout failures pause 5s by default;
      // the test budget needs the short test pause.
      allTimeoutDownloadPauseMs: 10,
      singTotalBudgetMs: 2000,
      singRetryTotalBudgetMs: 6000,
      downloadWithSources: async ({ dest }, deps) => {
        calls++;
        budgets.push(deps.totalDeadlineAt - Date.now());
        if (calls === 1) throw networkAggregate();
        fs.writeFileSync(dest, MP3);
        return { title: "Gaan", sendPath: dest, audioAsVideo: false, source: "piped", timing: { totalMs: 5, raceMs: 5 } };
      }
    }
  );
  assert.equal(result.source, "piped");
  assert.equal(calls, 2);
  assert.ok(budgets[0] <= 2000 && budgets[0] > 1000, `first attempt budget ${budgets[0]}`);
  assert.ok(budgets[1] > 4000 && budgets[1] <= 6000, `retry attempt raised budget ${budgets[1]}`);
  assert.equal(events.length, 1);
});

test("fetchAndSend: mixed failures never retry; second network failure stops", async () => {
  let mixedCalls = 0;
  await assert.rejects(
    zkMedia.fetchAndSend(
      { type: "video", videoId: "abc12345678", title: "Match", message: mediaMessage([]), event: { messageID: "u1" } },
      {
        mediaRetryDelayMs: 1,
        downloadWithSources: async () => {
          mixedCalls++;
          const err = networkAggregate();
          err.failures.push({ source: "api", label: "Video server (MP4 API)", reason: "No suitable format found" });
          throw err;
        }
      }
    )
  );
  assert.equal(mixedCalls, 1, "mixed failure: no retry");

  let netCalls = 0;
  await assert.rejects(
    zkMedia.fetchAndSend(
      { type: "video", videoId: "abc12345678", title: "Match", message: mediaMessage([]), event: { messageID: "u1" } },
      {
        mediaRetryDelayMs: 1,
        allTimeoutDownloadPauseMs: 1,
        downloadWithSources: async () => {
          netCalls++;
          throw networkAggregate();
        }
      }
    )
  );
  assert.equal(netCalls, 2, "all-network failure retries exactly once, then stops");
});

test("fetchAndSend: a send failure after a good download never retries", async () => {
  let calls = 0;
  const message = {
    reply: async () => { throw new Error("fetch failed"); },
    reaction: async () => {},
    unsend: async () => {}
  };
  await assert.rejects(
    zkMedia.fetchAndSend(
      { type: "video", videoId: "abc12345678", title: "Match", message, event: { messageID: "u1" } },
      {
        mediaRetryDelayMs: 1,
        downloadWithSources: async ({ dest }) => {
          calls++;
          fs.writeFileSync(dest, FTYP);
          return { title: "Match", sendPath: dest, audioAsVideo: false, source: "piped", timing: { totalMs: 5, raceMs: 5 } };
        }
      }
    )
  );
  assert.equal(calls, 1, "download succeeded: no re-download on send failure");
});
