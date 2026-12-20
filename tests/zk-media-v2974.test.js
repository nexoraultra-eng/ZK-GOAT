"use strict";

// v2.9.74. Ohio live 2026-12-20 13:07-13:22 +06 +
// user screenshots: repeated _sing ran 4 concurrent
// jobs (songs bunched late, last failed; uploadMs up
// to 27089 for 2.1MB); TikTok Bing list rows all read
// "TikTok video" with no preview picture, and the
// number-reply video never arrived despite a download
// winner log.

const test = require("node:test");
const assert = require("node:assert/strict");

const gate = require("../scripts/cmds/assets/zkMediaGate.js");
const zkMedia = require("../scripts/cmds/assets/zkMedia.js");
const tiktok = require("../scripts/cmds/tiktok.js");

const tick = () => new Promise((r) => setImmediate(r));

function meta(over = {}) {
  return {
    threadID: "t1",
    senderID: "u1",
    command: "sing",
    query: "brodyaga funk",
    message: { reply: async () => ({ messageID: "m" }) },
    event: { threadID: "t1", senderID: "u1", messageID: "e1" },
    api: { setMessageReaction: async () => {} },
    ...over
  };
}

test("constants: v2.9.74 caps", () => {
  assert.equal(require("../package.json").version, "2.9.85"); // v2.9.85 spec change: version bump (ZK FCA MQTT CONNECT gateway-shape fix)
  assert.equal(gate.MEDIA_QUEUE_WAIT_MS, 60000);
  assert.equal(gate.BUSY_TEXT, "Wait, previous request is running.");
  assert.equal(zkMedia.SING_TARGET_BITRATE_KBPS, 64);
  assert.equal(zkMedia.SING_SOFT_MAX_BYTES, 4 * 1024 * 1024);
});

// ---------- gate: dedupe ----------

test("gate: duplicate request while running is skipped with ⏳, no second job", async () => {
  gate.resetMediaGate();
  const logs = [];
  const reactions = [];
  let release;
  const blocker = new Promise((r) => { release = r; });
  let runs = 0;
  const deps = { log: (l) => logs.push(l), react: async (e) => reactions.push(e) };
  const first = gate.runMediaJob(meta(), async () => { runs++; await blocker; return "song"; }, deps);
  await tick();
  // Same thread+user+command, query differs only by case/spacing.
  const dup = await gate.runMediaJob(meta({ query: "  Brodyaga   Funk " }), async () => { runs++; }, deps);
  assert.equal(dup.status, "dedupe");
  assert.equal(runs, 1, "second job never ran");
  assert.deepEqual(reactions, ["⏳"]);
  assert.ok(logs.some((l) => l.includes("[ZK Media] dedupe skip command=sing")), logs.join("\n"));
  release();
  assert.deepEqual(await first, { status: "ran", result: "song" });
  // After completion the same request runs again.
  const again = await gate.runMediaJob(meta(), async () => "song2", deps);
  assert.deepEqual(again, { status: "ran", result: "song2" });
});

// ---------- gate: per-user busy ----------

test("gate: different request from busy user gets ONE plain busy reply", async () => {
  gate.resetMediaGate();
  const logs = [];
  const replies = [];
  let release;
  const blocker = new Promise((r) => { release = r; });
  const deps = { log: (l) => logs.push(l) };
  const first = gate.runMediaJob(meta(), async () => { await blocker; }, deps);
  await tick();
  const busyMeta = meta({
    command: "tiktok",
    query: "https://www.tiktok.com/@a/video/7300000000000000001",
    message: { reply: async (body) => { replies.push(body); return { messageID: "b" }; } }
  });
  let ran = false;
  const busy = await gate.runMediaJob(busyMeta, async () => { ran = true; }, deps);
  assert.equal(busy.status, "busy");
  assert.equal(ran, false);
  assert.deepEqual(replies, ["Wait, previous request is running."]);
  assert.ok(logs.some((l) => l.includes("[ZK Media] busy reply command=tiktok")), logs.join("\n"));
  release();
  await first;
});

// ---------- gate: global queue + 60s drop ----------

test("gate: other users queue FIFO; waiter older than 60s dropped silently", async () => {
  gate.resetMediaGate();
  const logs = [];
  let now = 1000000;
  const deps = { log: (l) => logs.push(l), now: () => now };
  let release;
  const blocker = new Promise((r) => { release = r; });
  const order = [];
  const first = gate.runMediaJob(meta(), async () => { await blocker; order.push("first"); }, deps);
  await tick();
  let staleRan = false;
  const stale = gate.runMediaJob(
    meta({ senderID: "u2", query: "other song" }),
    async () => { staleRan = true; },
    deps
  );
  const fresh = gate.runMediaJob(
    meta({ senderID: "u3", query: "third song" }),
    async () => { order.push("fresh"); return "ok"; },
    deps
  );
  await tick();
  now += 61000; // both waiters now >60s old... fresh enqueued same time
  release();
  assert.equal((await first).status, "ran");
  assert.equal((await stale).status, "dropped");
  assert.equal(staleRan, false, "stale waiter never ran");
  // Fresh waiter was enqueued at the same fake time, so
  // it is also past the cap and drops too — the queue
  // drains instead of landing minutes-late songs.
  assert.equal((await fresh).status, "dropped");
  assert.deepEqual(order, ["first"]);
  assert.ok(logs.some((l) => l.includes("queue drop command=sing")), logs.join("\n"));
});

test("gate: queued waiter inside 60s runs after the active job", async () => {
  gate.resetMediaGate();
  let now = 5000;
  const deps = { log: () => {}, now: () => now };
  let release;
  const blocker = new Promise((r) => { release = r; });
  const order = [];
  const first = gate.runMediaJob(meta(), async () => { await blocker; order.push(1); }, deps);
  await tick();
  const second = gate.runMediaJob(
    meta({ senderID: "u2", query: "other" }),
    async () => { order.push(2); return "two"; },
    deps
  );
  await tick();
  now += 30000;
  release();
  await first;
  assert.deepEqual(await second, { status: "ran", result: "two" });
  assert.deepEqual(order, [1, 2]);
});

// ---------- sing bitrate/size preference ----------

test("rankSingCandidates: <=64kbps and <=4MB preferred when alternatives exist", () => {
  const ranked = zkMedia.rankSingCandidates([
    { url: "u128", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" },
    { url: "u64", bitrate: 64000, format: "audio/mp4", urlKind: "proxy" },
    { url: "u48", bitrate: 48000, format: "audio/webm", urlKind: "proxy" }
  ], 240);
  assert.equal(ranked[0].url, "u64");
  // Long song: 128kbps = 9.6MB (over 4MB cap), 48kbps
  // = 3.6MB (under) — the under-cap pick leads.
  const long = zkMedia.rankSingCandidates([
    { url: "big", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" },
    { url: "small", bitrate: 48000, format: "audio/webm", urlKind: "proxy" }
  ], 600);
  assert.equal(long[0].url, "small");
  assert.ok(long[0].estBytes <= zkMedia.SING_SOFT_MAX_BYTES);
  // No alternative: an over-cap candidate still ranks.
  const only = zkMedia.rankSingCandidates([
    { url: "big", bitrate: 128000, format: "audio/mp4", urlKind: "proxy" }
  ], 600);
  assert.equal(only[0].url, "big");
});

// ---------- TikTok Bing mmeta parse ----------

function bingBlock({ mid, user, id, title, thumb }) {
  const mmeta = JSON.stringify({
    mid,
    murl: `https://www.tiktok.com/@${user}/video/${id}`,
    pgurl: `https://www.tiktok.com/@${user}/video/${id}`,
    turl: thumb,
    md5: "x"
  }).replace(/"/g, "&quot;").replace(/&/g, "&amp;").replace(/&amp;quot;/g, "&quot;");
  const vrhm = JSON.stringify({
    mid,
    murl: `https://www.tiktok.com/@${user}/video/${id}`,
    vt: title
  }).replace(/"/g, "&quot;");
  return `<div class="mc_vtvc" mmeta="${mmeta}"><a aria-label="${title} · Duration: 23 seconds · uploaded by ${user}"></a></div><div class="vrhdata" vrhm="${vrhm}"></div>`;
}

const BING_MMETA_HTML = `<html><body>
${bingBlock({
  mid: "AAA",
  user: "youngsensitiveeditor",
  id: "7719713247040982294",
  title: "Sasuke Uchiha Edit #sasuke #anime",
  thumb: "https://ts1.mm.bing.net/th?id=OVF.ABC&pid=15.1&W=160&H=160"
})}
${bingBlock({
  mid: "BBB",
  user: "youce16s",
  id: "7713260850936581398",
  title: "Naruto clip highlights",
  thumb: "https://ts4.mm.bing.net/th?id=OVP.DEF&pid=15.1&W=89&H=160"
})}
<div class="mc_vtvc" mmeta="{&quot;mid&quot;:&quot;CCC&quot;,&quot;murl&quot;:&quot;https://www.youtube.com/watch?v=abc&quot;,&quot;turl&quot;:&quot;https://ts1.mm.bing.net/th?id=OVF.X&amp;pid=15.1&amp;W=89&amp;H=160&quot;}"></div>
</body></html>`;

test("tiktok bing mmeta: titles, usernames, portrait thumbs parsed", () => {
  const results = tiktok._test.parseBingTikTokResults(BING_MMETA_HTML);
  assert.equal(results.length, 2, "youtube block ignored");
  assert.equal(results[0].id, "7719713247040982294");
  assert.equal(results[0].author.unique_id, "youngsensitiveeditor");
  assert.equal(tiktok._test.displayTitle(results[0]), "Sasuke Uchiha Edit");
  assert.ok(results[0].cover.includes("W=360"), results[0].cover);
  assert.ok(results[0].cover.includes("H=640"), results[0].cover);
  assert.equal(tiktok._test.displayTitle(results[1]), "Naruto clip highlights");
});

test("tiktok displayTitle: @username fallback, never generic when known", () => {
  assert.equal(
    tiktok._test.displayTitle({ title: "#sasuke @edit", author: { unique_id: "abc" } }),
    "@abc"
  );
  assert.equal(
    tiktok._test.displayTitle({ title: "", author: { unique_id: "" } }),
    "TikTok video"
  );
  // Bing private-use separators are stripped.
  assert.equal(
    tiktok._test.cleanTikTokTitle("SasukeUchihaEdit"),
    "Sasuke Uchiha Edit"
  );
  const list = tiktok._test.formatSearchResults("sasuke", [
    { title: "", author: { unique_id: "abc" } },
    { title: "Real Title #tag", author: { unique_id: "def" } }
  ]);
  assert.ok(list.includes("1. @abc"), list);
  assert.ok(list.includes("2. Real Title"), list);
  assert.ok(!list.includes("TikTok video"), list);
});

// ---------- TikTok preview attach + fallback ----------

test("tiktok list: preview collage attached with list; text-only fallback on image failure", async () => {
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
    videos: tiktok._test.parseBingTikTokResults(BING_MMETA_HTML)
      .map(tiktok._test.normalizeSearchVideo),
    hasMore: false,
    cursor: null
  };
  const logs = [];
  await tiktok._test.sendSearchList(ctx, session, {
    log: (l) => logs.push(l),
    onReplyRegistry: registry,
    // Collage seam: pretend one preview file was built.
    buildCollage: async () => ({ buffer: Buffer.from("jpg"), drawn: 2 }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (h) => (h.toLowerCase() === "content-type" ? "image/jpeg" : null) },
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
      text: async () => ""
    })
  });
  assert.equal(sentForms.length, 1);
  assert.ok(sentForms[0].attachment, "preview picture attached with the list");
  assert.ok(String(sentForms[0].body).includes("Sasuke Uchiha Edit"));
  // v2.9.75 spec change: log is "list titles=n/m preview=… mode=…"
  assert.ok(logs.some((l) => l.includes("preview=collage")), logs.join("\n"));
  assert.equal(registry.size, 1);

  // Image failure everywhere -> text-only list still sends.
  sentForms.length = 0;
  logs.length = 0;
  await tiktok._test.sendSearchList(ctx, session, {
    log: (l) => logs.push(l),
    onReplyRegistry: registry,
    fetchImpl: async () => { throw new Error("thumb down"); }
  });
  assert.equal(sentForms.length, 1);
  assert.equal(typeof sentForms[0], "string", "text-only fallback");
  assert.ok(logs.some((l) => l.includes("preview=none")), logs.join("\n"));
});

// ---------- TikTok send verify + retry ----------

test("tiktok send: failure retries once after 2s, logs send ok/fail", async () => {
  const logs = [];
  const sleeps = [];
  let attempts = 0;
  const sent = await tiktok._test.sendTikTokVideo(
    { reply: async () => ({ messageID: "x" }) },
    "caption",
    "/tmp/does-not-matter.mp4",
    {
      log: (l) => logs.push(l),
      sleep: async (ms) => sleeps.push(ms),
      sendVideo: async () => {
        attempts++;
        if (attempts === 1) throw new Error("upload reset");
        return { messageID: "v1" };
      }
    }
  );
  assert.equal(sent.messageID, "v1");
  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [2000]);
  assert.ok(logs.some((l) => l.includes("[ZK TikTok] send fail")), logs.join("\n"));
  assert.ok(logs.some((l) => l.includes("[ZK TikTok] send ok retry=1")), logs.join("\n"));
});

test("tiktok send: second failure throws after exactly one retry", async () => {
  let attempts = 0;
  await assert.rejects(
    tiktok._test.sendTikTokVideo(
      { reply: async () => ({}) },
      "caption",
      "/tmp/x.mp4",
      {
        log: () => {},
        sleep: async () => {},
        sendVideo: async () => { attempts++; throw new Error("still down"); }
      }
    ),
    /still down/
  );
  assert.equal(attempts, 2);
});
