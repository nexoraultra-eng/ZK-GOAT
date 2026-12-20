"use strict";

// v2.9.75. Ohio live 2026-12-20 13:45-13:48 +06:
// TikTok works (bing results, collage, send ok) but the
// Sasuke list showed ONLY the collage — titles not
// visible with it. Sing Jala 2: searchMs=39482 round=3
// (arithmetic max 25000), resolveMs=22408 vs budget
// 6000, ytdlp FAIL ms=33290 vs perResolverMs=8000,
// resolveMs=33295 vs 12000. Two sing flows overlapped
// (blackhole retry + new call).

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const gate = require("../scripts/cmds/assets/zkMediaGate.js");
const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const tiktok = require("../scripts/cmds/tiktok.js");

const hang = () => new Promise(() => {});
const tick = () => new Promise((r) => setImmediate(r));

async function captureLogs(fn) {
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(" ")); };
  try {
    const value = await fn();
    return { value, lines };
  } finally {
    console.log = originalLog;
  }
}

test("constants: v2.9.75 caps", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(zkMedia.SEARCH_TOTAL_CAP_MS, 26000);
});

// ---------- search whole wall cap ----------

test("search: total wall cap holds with hanging non-abortable sources", async () => {
  const startedAt = Date.now();
  const { lines } = await captureLogs(async () => {
    await assert.rejects(
      zkMedia.searchYouTube("jala 2 song", 6, {
        // Round caps/delays alone would allow ~25s; the
        // explicit total wall cap must shrink them.
        searchTotalCapMs: 700,
        searchCapMs: 5000,
        searchRound2CapMs: 5000,
        searchRound2DelayMs: 5000,
        searchRound3CapMs: 5000,
        searchRound3DelayMs: 5000,
        pipedSearch: hang,
        innertubeSearch: hang,
        invidiousSearch: hang,
        pipedSearchOnlySearch: hang,
        scrapeSearch: hang
      }),
      /failed/i
    );
  });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed <= 700 + 500 + 900, `search settled inside total cap+grace (elapsed=${elapsed}ms)`);
  assert.ok(
    lines.some((l) => /search round=\d+ hard-settle|search source=\w+ FAIL/.test(l)),
    lines.join("\n")
  );
});

test("search: default total arithmetic stays ≤26000 with small caps", async () => {
  const startedAt = Date.now();
  await captureLogs(async () => {
    await assert.rejects(
      zkMedia.searchYouTube("jala 2 song", 6, {
        searchCapMs: 200,
        searchRound2CapMs: 200,
        searchRound2DelayMs: 30,
        searchRound3CapMs: 200,
        searchRound3DelayMs: 30,
        pipedSearch: hang,
        innertubeSearch: hang,
        invidiousSearch: hang,
        pipedSearchOnlySearch: hang,
        scrapeSearch: hang
      }),
      /failed/i
    );
  });
  const elapsed = Date.now() - startedAt;
  // 200+30+200+30+200 + settle grace 500 = 1160 max.
  assert.ok(elapsed <= 1160 + 900, `elapsed=${elapsed}ms`);
});

// ---------- resolve hard settle ----------

test("video resolve: hanging yt-dlp settles at per-resolver cap, round at budget+500", async () => {
  const lines = [];
  const startedAt = Date.now();
  const result = await zkMedia.resolveFastCandidates("dQw4w9WgXcQ", {
    log: (line) => lines.push(line),
    disableInstanceDiscovery: true,
    instanceHealth: new Map(),
    pipedInstances: ["https://piped.example"],
    invidiousInstances: ["https://inv.example"],
    cobaltInstances: ["https://cobalt.example"],
    fetchJson: hang,
    innertubeResolve: hang,
    resolveApi: hang,
    ytDlpDump: hang,
    ytdlImpl: { getInfo: hang },
    fastResolveDeadlineMs: 400,
    perResolverTimeoutMs: 250,
    ytDlpResolveTimeoutMs: 250,
    ytDlpResolveDelayMs: 0
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.candidates.length, 0);
  assert.ok(result.resolveMs <= 400 + 500 + 600, `resolveMs=${result.resolveMs}`);
  assert.ok(elapsed < 2500, `elapsed=${elapsed}ms`);
  const ytdlpFail = lines.find((l) => /resolver round=1 ytdlp FAIL/.test(l));
  if (ytdlpFail) {
    const ms = Number(ytdlpFail.match(/ms=(\d+)/)[1]);
    assert.ok(ms <= 250 + 250 + 700, `ytdlp ms=${ms} respects per-resolver cap+250`);
  }
});

test("sing resolve: hanging resolvers settle at budget+500, FAIL ms bounded", async () => {
  const startedAt = Date.now();
  const { lines } = await captureLogs(async () => {
    await assert.rejects(
      zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
        disableRound2: true,
        singResolveDeadlineMs: 400,
        singPerResolverTimeoutMs: 300,
        singResolvers: [
          { id: "ytdlp", label: "YouTube (yt-dlp)", run: hang },
          { id: "piped", label: "Piped server", run: hang }
        ]
      }),
      (err) => Array.isArray(err.singFailures) && err.singFailures.length >= 1
    );
  });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed <= 400 + 500 + 900, `elapsed=${elapsed}ms`);
  const budgetLine = lines.find((l) => /resolve budget round=1/.test(l));
  assert.ok(budgetLine, lines.join("\n"));
  const resolveMs = Number(budgetLine.match(/resolveMs=(\d+)/)[1]);
  assert.ok(resolveMs <= 400 + 900, `resolveMs=${resolveMs}`);
});

// ---------- yt-dlp child kill clock ----------

test("yt-dlp dump: hanging child is SIGKILLed at the cap and settles immediately", async () => {
  const kills = [];
  const fakeChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = undefined; // fake: kill() path, no process group
    child.kill = (sig) => { kills.push(sig); return true; };
    return child;
  };
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.ytDlpDump("dQw4w9WgXcQ", {
      ytDlpSpawn: () => fakeChild(),
      ytDlpDumpTimeoutMs: 200
    }),
    /timeout/i
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed <= 200 + 900, `elapsed=${elapsed}ms`);
  // The child's own kill clock fires at the same cap;
  // give it a tick after the outer settle.
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(kills.includes("SIGKILL"), `child killed, kills=${kills.join(",")}`);
});

// ---------- gate holds during blackhole retry ----------

test("gate: sing blackhole retry holds the user slot — new sing gets busy reply", async () => {
  gate.resetMediaGate();
  const replies1 = [];
  const replies2 = [];
  let fetchCalls = 0;
  const deps = {
    log: () => {},
    react: async () => {},
    searchYouTube: async () => [
      { id: "abc12345678", title: "Jala 2", time: "3:00", channel: "C", thumbnail: "" }
    ],
    singBlackholeRetryDelayMs: 500,
    fetchAndSend: async () => {
      fetchCalls++;
      if (fetchCalls === 1) {
        const err = new Error("All sing resolve sources failed");
        err.failures = [{ source: "piped", label: "Piped server", reason: "network timeout" }];
        throw err;
      }
      return { messageID: "song1" };
    }
  };
  const ctx1 = {
    type: "audio",
    args: ["jala", "2", "song"],
    message: { reply: async (form) => { replies1.push(form); return { messageID: "m1" }; } },
    event: { threadID: "t1", senderID: "u1", messageID: "e1" },
    commandName: "sing",
    api: { setMessageReaction: async () => {} }
  };
  const first = zkMedia.handleRequest(ctx1, deps);
  // Wait until the first attempt failed and the retry
  // pause is running, then a NEW sing from the same user.
  for (let i = 0; i < 50 && fetchCalls < 1; i++) await tick();
  await new Promise((r) => setTimeout(r, 60));
  const ctx2 = {
    ...ctx1,
    args: ["other", "song"],
    message: { reply: async (form) => { replies2.push(form); return { messageID: "m2" }; } },
    event: { threadID: "t1", senderID: "u1", messageID: "e2" }
  };
  await zkMedia.handleRequest(ctx2, deps);
  assert.ok(
    replies2.some((f) => String(f).includes("Wait, previous request is running.")),
    `busy reply during retry, replies2=${JSON.stringify(replies2)}`
  );
  assert.equal(fetchCalls, 1, "second sing never started a parallel flow");
  await first;
  assert.equal(fetchCalls, 2, "retry ran after the pause");
  gate.resetMediaGate();
});

// ---------- TikTok list: titles + collage together ----------

test("tiktok list: one combined message, titles log counts real titles", async () => {
  const registry = new Map();
  const sentForms = [];
  const ctx = {
    message: {
      reply: async (form) => {
        sentForms.push(form);
        return { messageID: `m${sentForms.length}` };
      }
    },
    event: { senderID: "u1", threadID: "t1" },
    commandName: "tiktok"
  };
  const session = {
    keyword: "sasuke",
    page: 1,
    videos: [
      tiktok._test.normalizeSearchVideo({
        id: "7719713247040982294",
        title: "Sasuke Uchiha Edit #sasuke",
        author: { unique_id: "youngsensitiveeditor" },
        cover: "https://ts1.mm.bing.net/th?id=OVF.ABC"
      }),
      tiktok._test.normalizeSearchVideo({
        id: "7713260850936581398",
        title: "#anime #edit",
        author: { unique_id: "youce16s" },
        cover: "https://ts4.mm.bing.net/th?id=OVP.DEF"
      })
    ],
    hasMore: false,
    cursor: null
  };
  const logs = [];
  await tiktok._test.sendSearchList(ctx, session, {
    log: (l) => logs.push(l),
    onReplyRegistry: registry,
    buildCollage: async () => ({ buffer: Buffer.from("jpg"), drawn: 2 }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (h) => (h.toLowerCase() === "content-type" ? "image/jpeg" : null) },
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
      text: async () => ""
    })
  });
  assert.equal(sentForms.length, 1, "titles + collage in ONE message");
  assert.ok(sentForms[0].attachment, "collage attached");
  assert.ok(String(sentForms[0].body).includes("1. Sasuke Uchiha Edit"), sentForms[0].body);
  assert.ok(String(sentForms[0].body).includes("2. @youce16s"), sentForms[0].body);
  assert.ok(!String(sentForms[0].body).includes("TikTok video"), sentForms[0].body);
  assert.ok(
    logs.some((l) => l.includes("list titles=2/2 preview=collage mode=combined")),
    logs.join("\n")
  );
});

test("tiktok list: combined refusal splits titles first, collage after", async () => {
  const registry = new Map();
  const sentForms = [];
  const ctx = {
    message: {
      reply: async (form) => {
        if (form && typeof form === "object" && form.body && form.attachment) {
          throw new Error("combined send refused");
        }
        sentForms.push(form);
        return { messageID: `m${sentForms.length}` };
      }
    },
    event: { senderID: "u1", threadID: "t1" },
    commandName: "tiktok"
  };
  const session = {
    keyword: "sasuke",
    page: 1,
    videos: [
      tiktok._test.normalizeSearchVideo({
        id: "7719713247040982294",
        title: "Sasuke Uchiha Edit",
        author: { unique_id: "youngsensitiveeditor" },
        cover: "https://ts1.mm.bing.net/th?id=OVF.ABC"
      })
    ],
    hasMore: false,
    cursor: null
  };
  const logs = [];
  await tiktok._test.sendSearchList(ctx, session, {
    log: (l) => logs.push(l),
    onReplyRegistry: registry,
    buildCollage: async () => ({ buffer: Buffer.from("jpg"), drawn: 1 }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (h) => (h.toLowerCase() === "content-type" ? "image/jpeg" : null) },
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
      text: async () => ""
    })
  });
  assert.equal(sentForms.length, 2);
  assert.equal(typeof sentForms[0], "string", "titles first");
  assert.ok(sentForms[0].includes("1. Sasuke Uchiha Edit"), sentForms[0]);
  assert.ok(sentForms[1].attachment && !sentForms[1].body, "collage after, no extra text");
  assert.ok(
    logs.some((l) => l.includes("list titles=1/1 preview=collage mode=split")),
    logs.join("\n")
  );
  assert.equal(registry.size, 2, "reply session on both split messages");
});
