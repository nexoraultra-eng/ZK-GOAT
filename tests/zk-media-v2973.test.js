"use strict";

// v2.9.73. Ohio live 2026-12-20 12:37 +06:
// sing search round2 sources ms=24012 vs 5000 cap and
// ENOTFOUND at 24009ms (hanging dns.lookup + instance
// walks outliving the round deadline); TikTok paths
// ZK_CLOUDFLARE 117ms / ZK_HTTP 262ms / ZK_HTTP 127ms
// (tikwm fast-refuses the Ohio IP; VM calls succeed).
// Fixes: system DNS 2s cap inside the race, one round
// abort signal threaded through every nested walk,
// round-3 blackhole ride-out (8s pause), sing full
// retry after 8s (search from cache), TikTok challenge
// fresh-socket retry + Bing videos fallback.

const test = require("node:test");
const assert = require("node:assert/strict");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const zkWeb = require("../scripts/cmds/assets/zkWeb.js");
const tiktok = require("../scripts/cmds/tiktok.js");

const hang = () => new Promise(() => {});
const timeoutErr = () => Object.assign(new Error("network timeout"), { code: "ZK_TIMEOUT" });

function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.map(String).join(" "));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((value) => ({ value, lines }));
}

test("constants: v2.9.73 caps", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.SEARCH_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND3_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND3_DELAY_MS, 8000);
  assert.equal(zkMedia.SEARCH_TOTAL_CAP_MS, 26000); // v2.9.75 spec change: wall cap incl settle grace
  assert.equal(zkMedia.SING_BLACKHOLE_RETRY_DELAY_MS, 8000);
  assert.equal(zkWeb.SYSTEM_DNS_CAP_MS, 2000);
  assert.equal(tiktok._test.TIKWM_RETRY_PAUSE_MS, 3000);
});

test("DNS: hanging system lookup settles as failure at its cap, not 24s", async () => {
  const startedAt = Date.now();
  const { addresses } = await zkWeb.resolveHostAddresses("hang.example", {
    systemLookup: () => hang(),
    fetchImpl: async () => { throw new Error("doh down"); },
    dohTimeoutMs: 100,
    systemDnsCapMs: 150
  });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(addresses, []);
  assert.ok(elapsed < 1000, `race settled at caps, took ${elapsed}ms`);
});

test("DNS: DoH rescue still wins when the system lookup hangs", async () => {
  const { addresses, mode } = await zkWeb.resolveHostAddresses("rescue.example", {
    systemLookup: () => hang(),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ Status: 0, Answer: [{ type: 1, data: "203.0.113.7" }] })
    }),
    dohTimeoutMs: 1000,
    systemDnsCapMs: 5000
  });
  assert.equal(mode, "doh");
  assert.deepEqual(addresses, [{ address: "203.0.113.7", family: 4 }]);
  zkWeb.clearDohCache();
});

test("search: hanging instance walks settle at the round cap (FAIL ms bounded)", async () => {
  const { lines } = await captureLogs(async () => {
    await assert.rejects(
      zkMedia.searchYouTube("saiyara", 6, {
        searchCapMs: 300,
        searchRound2CapMs: 300,
        searchRound2DelayMs: 50,
        searchRound3CapMs: 300,
        searchRound3DelayMs: 50,
        pipedInstances: ["https://piped.example"],
        invidiousInstances: ["https://inv.example"],
        // Hanging transport that honors abort like the
        // real fetchJson does (signal-linked controller).
        fetchJson: (url, opts = {}) => new Promise((_, reject) => {
          if (opts.signal?.aborted) return reject(timeoutErr());
          opts.signal?.addEventListener("abort", () => reject(timeoutErr()), { once: true });
        }),
        scrapeSearch: hang
      }),
      /failed/i
    );
  });
  const instanceFails = lines.filter((l) => /search source=(piped|invidious) instance=.* FAIL ms=\d+/.test(l));
  assert.ok(instanceFails.length >= 2, `instance FAIL lines present:\n${lines.join("\n")}`);
  for (const line of instanceFails) {
    const ms = Number((line.match(/ms=(\d+)/) || [])[1]);
    assert.ok(ms <= 800, `instance walk settled at cap+slack, ms=${ms}: ${line}`);
  }
  const sourceFails = lines.filter((l) => /search source=\w+ FAIL round=\d+ ms=\d+/.test(l));
  assert.ok(sourceFails.length >= 3, `source FAIL lines present:\n${lines.join("\n")}`);
  for (const line of sourceFails) {
    const ms = Number((line.match(/ms=(\d+)/) || [])[1]);
    assert.ok(ms <= 800, `source settled at cap+slack, ms=${ms}: ${line}`);
  }
});

test("search round 3: blackhole ride-out wins after two all-timeout rounds", async () => {
  let pipedCalls = 0;
  const { value, lines } = await captureLogs(() => zkMedia.searchYouTube("saiyara", 6, {
    searchCapMs: 300,
    searchRound2CapMs: 300,
    searchRound2DelayMs: 30,
    searchRound3CapMs: 300,
    searchRound3DelayMs: 30,
    pipedSearch: async () => {
      pipedCalls++;
      if (pipedCalls < 3) throw timeoutErr();
      return [{ id: "abc12345678", title: "Saiyaara", time: "3:00", channel: "C", thumbnail: "" }];
    },
    innertubeSearch: async () => { throw timeoutErr(); },
    invidiousSearch: async () => { throw timeoutErr(); },
    pipedSearchOnlySearch: async () => { throw timeoutErr(); },
    scrapeSearch: async () => { throw timeoutErr(); }
  }));
  assert.equal(value[0].id, "abc12345678");
  assert.equal(pipedCalls, 3, "piped ran in all three rounds");
  assert.ok(lines.some((l) => /search round=2 all-network-timeout — flushing DNS cache, round 3 after 30ms/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /search winner=piped searchMs=\d+ results=1 round=3/.test(l)), lines.join("\n"));
});

test("search cache: repeat query answers from cache without re-racing", async () => {
  zkMedia.clearSearchCache();
  let calls = 0;
  const deps = {
    useSearchCache: true,
    pipedSearch: async () => {
      calls++;
      return [{ id: "abc12345678", title: "Saiyaara", time: "3:00", channel: "C", thumbnail: "" }];
    },
    innertubeSearch: async () => { throw timeoutErr(); },
    invidiousSearch: async () => { throw timeoutErr(); },
    pipedSearchOnlySearch: async () => { throw timeoutErr(); },
    scrapeSearch: async () => { throw timeoutErr(); }
  };
  const first = await zkMedia.searchYouTube("Saiyaara  Song", 6, deps);
  const { value: second, lines } = await captureLogs(() => zkMedia.searchYouTube("saiyaara song", 6, deps));
  assert.equal(calls, 1, "second search never re-raced the sources");
  assert.deepEqual(second, first);
  assert.ok(lines.some((l) => /search winner=cache searchMs=0 results=1/.test(l)), lines.join("\n"));
  zkMedia.clearSearchCache();
});

test("sing: all-timeout resolve gets one full retry after the pause", async () => {
  let attempts = 0;
  let researched = 0;
  const { value, lines } = await captureLogs(() => zkMedia.singFetchWithBlackholeRetry(
    { type: "audio", videoId: "old12345678", title: "Saiyaara" },
    {
      singBlackholeRetryDelayMs: 30,
      fetchAndSend: async (args) => {
        attempts++;
        if (attempts === 1) {
          throw Object.assign(new Error("All download sources failed"), {
            failures: [{ label: "Piped server", reason: "network timeout" }]
          });
        }
        return { sent: true, videoId: args.videoId };
      }
    },
    async () => {
      researched++;
      return { id: "new12345678", title: "Saiyaara", channel: "C", durationSeconds: 200 };
    }
  ));
  assert.equal(attempts, 2);
  assert.equal(researched, 1, "retry re-picked from the cached search");
  assert.equal(value.videoId, "new12345678");
  assert.ok(lines.some((l) => /\[ZK Sing\] resolve all-network-timeout — full retry after 30ms \(search from cache\)/.test(l)), lines.join("\n"));
});

test("sing: non-timeout failure does not retry", async () => {
  let attempts = 0;
  await assert.rejects(
    zkMedia.singFetchWithBlackholeRetry(
      { type: "audio", videoId: "abc12345678" },
      {
        singBlackholeRetryDelayMs: 10,
        fetchAndSend: async () => {
          attempts++;
          throw new Error("YouTube blocked it as a bot");
        }
      }
    ),
    /bot/
  );
  assert.equal(attempts, 1);
});

// ---------- TikTok ----------

const BING_HTML = `
<html><body>
<a href="https://www.tiktok.com/@ironfan/video/7300000000000000001">Iron Man edit</a>
<a href="https://www.tiktok.com/@marvel/video/7300000000000000002">Suit up</a>
<a href="https://www.tiktok.com/@ironfan/video/7300000000000000001">dup</a>
<a href="https://www.tiktok.com/@x/video/12345">too short</a>
<a href="https://www.tiktok.com/@y/video/7300000000000000003">Third</a>
</body></html>`;

test("tiktok bing: ids parsed unique in document order, 15-20 digits only", () => {
  assert.deepEqual(
    tiktok._test.parseBingTikTokIds(BING_HTML),
    ["7300000000000000001", "7300000000000000002", "7300000000000000003"]
  );
  assert.deepEqual(tiktok._test.parseBingTikTokIds("<html>none</html>"), []);
});

function ttResponse({ status = 200, json, text } = {}) {
  const body = text ?? JSON.stringify(json ?? {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => body,
    json: async () => JSON.parse(body)
  };
}

test("tiktok bing fallback: bare links build the session, no tikwm calls (v2.9.74)", async () => {
  // v2.9.74 spec change: titles/usernames/thumbs come
  // from Bing mmeta/vrhm blocks; tikwm video-info (which
  // fails from Ohio) is no longer called per video.
  // Markup without mmeta falls back to @username/id
  // href pairs — rows show "@username", never generic.
  const calls = [];
  const sleeps = [];
  const session = await tiktok._test.searchViaBing("iron man", {
    sleep: async (ms) => sleeps.push(ms),
    fetchImpl: async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("bing.com")) return ttResponse({ text: BING_HTML });
      throw new Error(`unexpected ${u}`);
    }
  });
  assert.equal(session.bing, true);
  assert.equal(session.videos.length, 3);
  assert.equal(session.videos[0].id, "7300000000000000001");
  assert.equal(session.videos[0].author.unique_id, "ironfan");
  assert.equal(tiktok._test.displayTitle(session.videos[0]), "@ironfan");
  assert.equal(calls.length, 1, "only the Bing fetch");
  assert.ok(calls[0].includes("bing.com/videos/search"), "Bing fetched once, first");
  assert.ok(calls[0].includes(encodeURIComponent("site:tiktok.com/video iron man")), "v2.9.76 spec change: site: query puts real TikTok first");
  assert.deepEqual(sleeps, [], "no tikwm pacing sleeps");
});

test("tiktok challenge retry: ZK_HTTP once, then fresh-socket success", async () => {
  const calls = [];
  const logs = [];
  let searchCalls = 0;
  const session = await tiktok._test.searchViaChallengeWithRetry("iron man", {
    log: (l) => logs.push(l),
    sleep: async () => {},
    tikwmRetryPauseMs: 25,
    fetchImpl: async (url, options = {}) => {
      const u = String(url);
      calls.push({ url: u, dispatcher: options.dispatcher });
      if (u.includes("/challenge/search")) {
        searchCalls++;
        if (searchCalls === 1) return ttResponse({ status: 502, text: "Bad Gateway" });
        return ttResponse({
          json: { code: 0, data: { challenge_list: [{ id: "13037", cha_name: "ironman", view_count: 99 }] } }
        });
      }
      if (u.includes("/challenge/posts")) {
        return ttResponse({
          json: { code: 0, data: { videos: [{ video_id: "7300000000000000001", title: "Iron Man #edit", author: "ironfan" }], cursor: "0", hasMore: false } }
        });
      }
      throw new Error(`unexpected ${u}`);
    }
  });
  assert.equal(session.videos.length, 1);
  // 1 blocked attempt + the retry's two keyword variants.
  // v2.9.76 spec change: the fresh-socket retry now
  // lives inside tikwmCall (per host), so the blocked
  // first variant retries in place and the second
  // variant stays on the fresh dispatcher (sticky).
  assert.equal(searchCalls, 3, "blocked attempt + fresh retry + second variant");
  const searchAttempts = calls.filter((c) => c.url.includes("/challenge/search"));
  assert.equal(searchAttempts[0].dispatcher, undefined, "first attempt on the pooled socket");
  assert.ok(searchAttempts[1].dispatcher, "retry rides a fresh dispatcher");
  assert.ok(searchAttempts[2].dispatcher, "retry variants stay on the fresh dispatcher");
  assert.ok(!logs.some((l) => l.includes("retry=1")), "v2.9.76: in-call retry recovered, outer retry never fires");
});

test("tiktok: tikwm blocked on every path falls through to Bing", async () => {
  const logs = [];
  const session = await tiktok._test.searchSession("iron man", {
    log: (l) => logs.push(l),
    sleep: async () => {},
    tikwmRetryPauseMs: 10,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("bing.com")) return ttResponse({ text: BING_HTML });
      if (u.includes("tikwm.com/api/?url=") || u.includes("tikwm.com/api?url=")) {
        const id = decodeURIComponent(u).match(/video\/(\d+)/)[1];
        return ttResponse({ json: { code: 0, data: { id, title: "From Bing #x", author: { unique_id: "a" }, play: "https://cdn.example/p.mp4" } } });
      }
      if (u.includes("tikwm.com")) return ttResponse({ status: 403, text: "<html><title>Just a moment...</title>Cloudflare</html>" });
      throw new Error(`unexpected ${u}`);
    }
  });
  assert.equal(session.bing, true);
  assert.equal(session.videos.length, 3);
  assert.ok(logs.some((l) => /search path=challenge .*FAIL reason=ZK_CLOUDFLARE/.test(l)), logs.join("\n"));
  assert.ok(logs.some((l) => /search path=bing ms=\d+ results=3/.test(l)), logs.join("\n"));
});
