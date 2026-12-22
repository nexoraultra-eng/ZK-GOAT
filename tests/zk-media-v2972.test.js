"use strict";

// v2.9.72. Ohio live 2026-12-20 11:58-12:07 +06:
// sing searchMs=24758, resolvers ms~30004 vs 12000
// budget, video probeMs=53405 (~17s wall), 19.9MB
// sendMs=27751, store tiktok.js shadowed built-in.
// Fixes: probe phase 4000ms wall cap + piped-proxy
// probe skip, size discipline (<=15MB, never 720p
// when <=480p exists), search 5000+2000+5000 cap,
// legacy shared deadline, piped-first sing opens,
// GoatStore built-in install guard + boot ignore +
// react edits same message, TikTok path logging.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("stream");

const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const store = require("../scripts/cmds/assets/zkGoatStore.js");
const goatCmd = require("../scripts/cmds/goatstore.js");
const tiktok = require("../scripts/cmds/tiktok.js");

const FTYP = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MB = 1048576;
const hang = () => new Promise(() => {});
const tmpDest = (ext = "mp4") =>
  path.join(os.tmpdir(), `zk-v2972-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);

test("constants: v2.9.72 caps", () => {
  assert.equal(require("../package.json").version, "3.4.5"); // v2.9.92 spec change: version bump (attachment delivery)
  assert.equal(zkMedia.FAST_PROBE_PHASE_CAP_MS, 4000);
  assert.equal(zkMedia.SEARCH_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND2_SOURCE_CAP_MS, 5000);
  assert.equal(zkMedia.SEARCH_ROUND2_DELAY_MS, 2000);
  // v2.9.73 spec change: round 3 ride-out makes the
  // worst-case total 5000+2000+5000+8000+5000=25000.
  assert.equal(zkMedia.SEARCH_TOTAL_CAP_MS, 26000); // v2.9.75 spec change: wall cap incl settle grace
});

function fastDeps(candidates, over = {}) {
  return {
    log: () => {},
    fastResolveCandidates: async () => ({
      candidates, failures: [], resolveMs: 1, resolveBudgetMs: 6000, abortedResolvers: 0, round: 1
    }),
    validateFile: async () => {},
    ffprobeImpl: async () => null,
    downloadRangeParallel: async (url, d) => { fs.writeFileSync(d, FTYP); },
    ...over
  };
}
const mkCand = (id, over = {}) => ({
  id, source: "cobalt", label: "Cobalt", kind: "single", height: 480,
  url: `https://cdn.example/${id}`, probeUrl: `https://cdn.example/${id}`,
  urlKind: "direct", estBytes: 5 * MB, format: "video/mp4", title: "V", ...over
});

test("probe phase settles at cap even when probes hang; probeMs is wall time", async () => {
  const dest = tmpDest();
  const candidates = [mkCand("a"), mkCand("b"), mkCand("c")];
  const startedAt = Date.now();
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps(candidates, {
      fastProbePhaseCapMs: 300,
      probeCandidate: hang
    }));
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1500, `settled near cap, took ${elapsed}ms`);
    assert.ok(result.probeMs <= 600, `probeMs wall ${result.probeMs}`);
    assert.equal(result.source, "cobalt");
  } finally { fs.rmSync(dest, { force: true }); }
});

test("piped-proxy candidates skip probing entirely", async () => {
  const dest = tmpDest();
  const logs = [];
  let probed = 0;
  const candidates = [mkCand("p1", { source: "piped", urlKind: "proxy", url: "https://pipedproxy.example/v", probeUrl: "https://pipedproxy.example/v" })];
  try {
    const result = await zkMedia.downloadFastVideo("dQw4w9WgXcQ", dest, fastDeps(candidates, {
      log: (l) => logs.push(l),
      probeCandidate: async (c) => { probed++; return c; }
    }));
    assert.equal(probed, 0);
    assert.ok(logs.some((l) => /probe skip source=piped .*reason=piped-proxy/.test(l)));
    assert.equal(result.source, "piped");
  } finally { fs.rmSync(dest, { force: true }); }
});

test("size discipline: <=15MB preferred, never 720p with <=480p, smallest <=480p when all big", () => {
  const big480 = mkCand("big480", { estBytes: 20 * MB });
  const small480 = mkCand("small480", { estBytes: 10 * MB });
  const small720 = mkCand("small720", { height: 720, estBytes: 8 * MB });
  assert.deepEqual(
    zkMedia.applySizeDiscipline([big480, small720, small480]).map((c) => c.id),
    ["small480"]
  );
  const big360 = mkCand("big360", { height: 360, estBytes: 18 * MB });
  const big720 = mkCand("big720", { height: 720, estBytes: 16 * MB });
  assert.deepEqual(
    zkMedia.applySizeDiscipline([big720, big480, big360]).map((c) => c.id),
    ["big360", "big480"],
    "all >15MB: smallest <=480p first, 720p dropped"
  );
  const ranked = zkMedia.rankFastCandidates([
    { ...small720, probe: { ok: true, mbps: 9 } },
    { ...small480, probe: { ok: true, mbps: 1 } }
  ]);
  assert.equal(ranked[0].id, "small480");
});

test("search total cap: hanging sources settle round1+pause+round2 inside budget", async () => {
  const timeoutErr = () => Object.assign(new Error("network timeout"), { code: "ZK_TIMEOUT" });
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.searchYouTube("saiyara", 6, {
      searchCapMs: 200,
      searchRound2CapMs: 200,
      searchRound2DelayMs: 100,
      // v2.9.73 spec change: round 3 ride-out runs too.
      searchRound3CapMs: 200,
      searchRound3DelayMs: 100,
      pipedSearch: hang,
      innertubeSearch: async () => { throw timeoutErr(); },
      invidiousSearch: hang,
      pipedSearchOnlySearch: async () => { throw timeoutErr(); },
      scrapeSearch: hang
    }),
    /failed/i
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 750 && elapsed < 2000, `three capped rounds + pauses, took ${elapsed}ms`);
});

test("legacy deadline: hanging racers abort at legacy budget + 500", async () => {
  const dest = tmpDest("mp3");
  const startedAt = Date.now();
  await assert.rejects(
    zkMedia.downloadWithSources({ videoId: "dQw4w9WgXcQ", type: "audio", dest, allowVideoBackup: false }, {
      legacyBudgetMs: 400,
      fallbackBudgetMs: 400,
      pipedDownload: hang,
      invidiousDownload: hang,
      innertubeDownload: hang,
      ytdlpDownload: hang,
      cobaltDownload: hang,
      apiDownload: hang,
      ytdlDownload: hang
    })
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 2000, `legacy settled near budget, took ${elapsed}ms`);
  fs.rmSync(dest, { force: true });
});

test("sing: invidious candidates reject, piped retried in round 2 and wins", async () => {
  const pipedRounds = [];
  const resolvers = [
    {
      id: "piped", label: "Piped server",
      run: async (videoId, deps) => {
        pipedRounds.push(deps.singRound);
        if (deps.singRound === 1) throw Object.assign(new Error("network timeout"), { code: "ZK_TIMEOUT" });
        return { title: "Song", durationSeconds: 200, candidates: [{ url: "https://pipedproxy.example/a", urlKind: "proxy", bitrateKbps: 128 }] };
      }
    },
    {
      id: "invidious", label: "Invidious server",
      run: async () => ({
        title: "Song", durationSeconds: 200,
        candidates: [{ url: "https://gv.example/a", urlKind: "direct", bitrateKbps: 128 }]
      })
    }
  ];
  const result = await zkMedia.resolveSingAudio("dQw4w9WgXcQ", {
    singResolvers: resolvers,
    singResolveDeadlineMs: 2000,
    round2SingResolveDeadlineMs: 2000,
    allTimeoutRetryDelayMs: 10,
    fetchStreamImpl: async (url) => {
      if (/gv\.example/.test(url)) throw new Error("HTTP 403");
      const stream = Readable.from([Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)])]);
      stream.filename = "zk-sing.m4a";
      return { stream };
    }
  });
  assert.deepEqual(pipedRounds, [1, 2], "piped retried in round 2 before legacy");
  assert.equal(result.source, "piped");
  if (result.stream) result.stream.destroy();
  if (result.tee?.path) fs.rmSync(result.tee.path, { force: true });
});

test("sing candidate order: piped proxy first, invidious direct last", () => {
  const ranked = zkMedia.rankSingCandidates([
    { url: "https://gv.example/direct", urlKind: "direct", bitrateKbps: 128 },
    { url: "https://pipedproxy.example/proxy", urlKind: "proxy", bitrateKbps: 128 }
  ], 200, "invidious");
  assert.equal(ranked[0].urlKind, "proxy");
  assert.equal(ranked[1].urlKind, "direct");
});

// ---------- GoatStore guard ----------

function storeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v2972-store-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: {} }));
  fs.writeFileSync(path.join(root, "scripts/cmds/tiktok.js"),
    'module.exports = { config: { name: "tiktok", aliases: ["tt"] }, onStart: async () => {} };');
  fs.writeFileSync(path.join(root, "scripts/cmds/help.js"),
    'module.exports = { config: { name: "help", aliases: [] }, onStart: async () => {} };');
  return {
    rootDir: root,
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    indexPath: path.join(root, "database/zk-goatstore-index.json")
  };
}
const cmdCode = (name, aliases = []) =>
  `module.exports = { config: { name: "${name}", aliases: ${JSON.stringify(aliases)}, author: "X", version: "1.0", category: "fun" }, onStart: async () => {} };`;

test("install guard: entry/config name collisions refused, alias collision dropped", async () => {
  const deps = storeFixture();
  await assert.rejects(
    store.installEntry({ name: "tiktok", framework: "goat", rawCode: cmdCode("tiktok") }, deps),
    (err) => err.code === "ZK_STORE_BUILTIN"
  );
  await assert.rejects(
    store.installEntry({ name: "gs_123", framework: "goat", rawCode: cmdCode("tiktok") }, deps),
    (err) => err.code === "ZK_STORE_BUILTIN",
    "gs_ file carrying config.name=tiktok refused"
  );
  // v3.4.5: an alias collision no longer refuses the
  // whole install — the alias is dropped and the
  // command installs/works by name.
  const done = await store.installEntry(
    { name: "newcmd", framework: "goat", rawCode: cmdCode("newcmd", ["tt"]) }, deps);
  assert.equal(done.name, "newcmd");
  assert.deepEqual(done.droppedAliases, ["tt"]);
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "gs_123.js")), false);
  assert.equal(fs.existsSync(path.join(deps.cmdsDir, "newcmd.js")), true);
});

test("boot ignore: registry entry colliding with built-in is ignored, clean one loads", () => {
  const deps = storeFixture();
  fs.writeFileSync(path.join(deps.cmdsDir, "gs_9.js"), cmdCode("tiktok"));
  fs.writeFileSync(path.join(deps.cmdsDir, "fresh.js"), cmdCode("fresh"));
  fs.writeFileSync(deps.installedPath, JSON.stringify({
    version: 1,
    installed: {
      tiktok: { name: "gs_9", kind: "command" },
      fresh: { name: "fresh", kind: "command" }
    }
  }));
  const ignore = store.bootIgnoreFiles("command", deps);
  assert.equal(ignore.has("gs_9.js"), true);
  assert.equal(ignore.has("fresh.js"), false);
});

// ---------- GoatStore react edit ----------

function reactFixture(total = 25) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v2972-react-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: {} }));
  const indexPath = path.join(root, "database/zk-goatstore-index.json");
  fs.writeFileSync(indexPath, JSON.stringify({ version: 1, entries: [] }));
  const all = Array.from({ length: total }, (_, i) => ({
    id: 100 + i + 1, name: `cmd${String(i + 1).padStart(2, "0")}`, author: "T",
    version: "1.0", category: "fun", description: "", aliases: [],
    framework: "goat", kind: "command", likes: 1, views: 2, installs: 0,
    uploadDate: "2026-11-21T10:00:00.000Z"
  }));
  return {
    rootDir: root, indexPath,
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    cmdsDir: path.join(root, "scripts/cmds"),
    storeApiBase: "https://store.example",
    apiState: { times: [], chain: Promise.resolve(), blockedUntil: 0 },
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      if (u.pathname === "/miraistore/search") {
        const limit = Number(u.searchParams.get("limit")) || 10;
        const offset = Number(u.searchParams.get("offset")) || 0;
        return { ok: true, status: 200, text: async () => JSON.stringify({ commands: all.slice(offset, offset + limit), total }) };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    }
  };
}

test("react edits same message to next page; second react edits to page 3", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map() };
  goatCmd._test.reactPagingState.clear();
  goatCmd._test.sessions.clear();
  const clock = { now: Date.now() };
  const logs = [];
  const deps = { ...reactFixture(25), now: () => clock.now, log: (l) => logs.push(l) };
  const replies = [];
  const edits = [];
  const ctx = {
    args: ["music"], role: 0,
    event: { threadID: "t1", senderID: "u1", body: "" },
    message: { reply: async (text) => { replies.push(String(text)); return { messageID: `m${replies.length}` }; } },
    api: { editMessage: async (text, id) => { edits.push({ text: String(text), id }); } }
  };
  await goatCmd._test.run(ctx, deps);
  assert.equal(replies.length, 1);
  const react = () => goatCmd._test.onReactionRun({
    event: { threadID: "t1", senderID: "bot1", userID: "u1", reaction: "❤️", messageID: "m1" },
    message: ctx.message, role: 0, api: ctx.api,
    Reaction: global.GoatBot.onReaction.get("m1")
  }, deps);
  await react();
  assert.equal(replies.length, 1, "no fresh message sent");
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, "m1");
  assert.match(edits[0].text, /Page 2\/3/);
  assert.equal(global.GoatBot.onReaction.get("m1").page, 2, "handler re-armed in place");
  clock.now += 3000;
  await react();
  assert.equal(edits.length, 2);
  assert.equal(edits[1].id, "m1");
  assert.match(edits[1].text, /Page 3\/3/);
  assert.equal(global.GoatBot.onReaction.has("m1"), false, "last page disarms");
  assert.ok(logs.some((l) => /\[ZK GoatStore\] react page=2 edit=ok/.test(l)));
  assert.ok(logs.some((l) => /\[ZK GoatStore\] react page=3 edit=ok/.test(l)));
});

test("react edit failure falls back to send + unsend, logged", async () => {
  global.GoatBot = { onReply: new Map(), onReaction: new Map() };
  goatCmd._test.reactPagingState.clear();
  goatCmd._test.sessions.clear();
  const logs = [];
  const deps = { ...reactFixture(12), log: (l) => logs.push(l) };
  const replies = [];
  const unsent = [];
  const ctx = {
    args: ["music"], role: 0,
    event: { threadID: "t1", senderID: "u1", body: "" },
    message: { reply: async (text) => { replies.push(String(text)); return { messageID: `m${replies.length}` }; } },
    api: {
      editMessage: async () => { throw new Error("edit refused"); },
      unsendMessage: async (id) => { unsent.push(id); }
    }
  };
  await goatCmd._test.run(ctx, deps);
  await goatCmd._test.onReactionRun({
    event: { threadID: "t1", senderID: "bot1", userID: "u1", reaction: "❤️", messageID: "m1" },
    message: ctx.message, role: 0, api: ctx.api,
    Reaction: global.GoatBot.onReaction.get("m1")
  }, deps);
  assert.equal(replies.length, 2, "fallback sent a fresh page");
  assert.match(replies[1], /Page 2\/2/);
  assert.deepEqual(unsent, ["m1"]);
  assert.ok(logs.some((l) => /react page=2 edit=fail .*fallback=send-unsend/.test(l)));
});

// ---------- TikTok logging ----------

test("tiktok search logs per path; download logs winner source", async () => {
  const logs = [];
  const deps = {
    log: (l) => logs.push(l),
    sleep: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      const json = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body });
      if (u.includes("/feed/search")) return json({ code: -1, msg: "cloudflare" });
      if (u.includes("/challenge/search")) {
        return json({ code: 0, data: { challenge_list: [{ id: "c1", cha_name: "ironman", view_count: 99 }] } });
      }
      if (u.includes("/challenge/posts")) {
        return json({ code: 0, data: { videos: [{ id: "v1", title: "Iron Man #edit", author: { unique_id: "x" } }], cursor: "0", hasMore: false } });
      }
      throw new Error(`unexpected ${u}`);
    }
  };
  const session = await tiktok._test.searchSession("iron man", deps);
  assert.equal(session.videos.length, 1);
  // v2.9.73 spec change: challenge path leads now, so
  // feed is never reached when challenge answers.
  assert.ok(logs.some((l) => /\[ZK TikTok\] search path=challenge-posts ms=\d+ results=1/.test(l)), logs.join("\n"));
  assert.ok(logs.some((l) => /\[ZK TikTok\] search path=challenge ms=\d+ results=1/.test(l)), logs.join("\n"));
  assert.equal(logs.some((l) => /search path=feed/.test(l)), false, logs.join("\n"));

  const dlLogs = [];
  const replies = [];
  await tiktok._test.runDownload("https://www.tiktok.com/@x/video/123", {
    message: { reply: async (form) => { replies.push(form); return { messageID: "m1" }; } }
  }, {
    log: (l) => dlLogs.push(l),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("lovetik")) throw new Error("lovetik down");
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ code: 0, data: { id: "123", title: "T", author: { unique_id: "x" }, play: "https://cdn.example/v.mp4", size: 999999999 } }),
        json: async () => ({})
      };
    }
  });
  assert.ok(dlLogs.some((l) => /download source=lovetik .*FAIL/.test(l)), dlLogs.join("\n"));
  assert.ok(dlLogs.some((l) => /download winner source=tikwm ms=\d+/.test(l)), dlLogs.join("\n"));
});
