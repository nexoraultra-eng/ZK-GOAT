"use strict";

/**
 * ZK Bot pack F — group/economy/anime/islamic/misc
 * (assets/zkPackGroup.js, 32 enumerated commands).
 * api/usersData/threadsData/fetch mocked; failure throws
 * (wrapper onStart = ❌ only), missing args = usage.
 * Run: node --test tests/zk-v340-packgroup.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pack = require("../scripts/cmds/assets/zkPackGroup.js");
const { registry, names, APIS, resetState } = pack._test;

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(2048, 3)
]);
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(2048, 4)]);

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
function getPath(obj, p, def) {
  let cur = obj;
  for (const k of String(p).split(".")) {
    if (cur == null || typeof cur !== "object") return def;
    cur = cur[k];
  }
  return cur === undefined ? def : clone(cur);
}
function setPath(obj, p, value) {
  const keys = String(p).split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = clone(value);
}

function makeCtx({ args = [], role = 0, money = 1000, mentions = {}, isGroup = true } = {}) {
  resetState();
  const users = new Map([
    ["111", { userID: "111", name: "Sender", money, exp: 7, data: {} }],
    ["222", { userID: "222", name: "Admin A", money: 5000, exp: 0, data: { zkBank: 1000 } }],
    ["333", { userID: "333", name: "Member B", money: 100, exp: 0, data: {} }]
  ]);
  const threads = new Map([
    ["t1", { threadID: "t1", threadName: "Test Group", data: {} }]
  ]);
  const replies = [];
  const reactions = [];
  const ctx = {
    role,
    args,
    event: {
      threadID: "t1", senderID: "111", messageID: "m1",
      isGroup, mentions, participantIDs: ["111", "222", "333"]
    },
    api: {
      getCurrentUserID: () => "999",
      getThreadInfo: async () => ({
        threadName: "Test Group",
        participantIDs: ["111", "222", "333", "999"],
        adminIDs: [{ id: "222" }],
        userInfo: [
          { id: "111", name: "Sender" },
          { id: "222", name: "Admin A" },
          { id: "333", name: "Member B" },
          { id: "999", name: "ZK Bot" }
        ]
      })
    },
    usersData: {
      get: async (id, p, def) => {
        const u = users.get(String(id)) || { userID: String(id), name: null, money: 0, exp: 0, data: {} };
        return p ? getPath(u, p, def) : clone(u);
      },
      set: async (id, value, p) => {
        const u = users.get(String(id)) || { userID: String(id), money: 0, exp: 0, data: {} };
        if (p) setPath(u, p, value);
        else Object.assign(u, clone(value));
        users.set(String(id), u);
      },
      getAll: async () => [...users.values()].map(clone),
      getName: async (id) => (users.get(String(id)) || {}).name || null
    },
    threadsData: {
      get: async (id, p, def) => {
        const t = threads.get(String(id)) || { threadID: String(id), data: {} };
        return p ? getPath(t, p, def) : clone(t);
      },
      set: async (id, value, p) => {
        const t = threads.get(String(id)) || { threadID: String(id), data: {} };
        if (p) setPath(t, p, value);
        else Object.assign(t, clone(value));
        threads.set(String(id), t);
      }
    },
    message: {
      reply: async (msg) => {
        replies.push(msg);
        // Consume attachment like FCA send does, before the
        // pack removes its tmp file.
        if (msg && msg.attachment) {
          let bytes = 0;
          for await (const chunk of msg.attachment) bytes += chunk.length;
          msg._attachmentBytes = bytes;
        }
        return { messageID: "r1" };
      },
      reaction: async (emoji) => { reactions.push(emoji); }
    }
  };
  ctx._users = users;
  ctx._threads = threads;
  ctx._replies = replies;
  ctx._reactions = reactions;
  ctx._body = () => replies.map((r) => (typeof r === "string" ? r : r.body || "")).join("\n");
  return ctx;
}

const run = (name, ctx, deps = {}) => registry[name].run(ctx, deps);
const failFetch = async () => { throw new Error("network down"); };
function jsonRes(data, status = 200) {
  return { ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) };
}
function bufRes(buf, status = 200) {
  return { ok: status < 400, status, arrayBuffer: async () => buf, text: async () => "" };
}
function textRes(text, status = 200) {
  return { ok: status < 400, status, text: async () => text };
}

test("registry: 32 commands, wrappers, config, APIS no keys", () => {
  assert.equal(names.length, 32);
  assert.equal(APIS.keys, "none");
  for (const name of names) {
    const file = path.join(__dirname, "..", "scripts", "cmds", `${name}.js`);
    assert.ok(fs.existsSync(file), `${name}.js exists`);
    const cmd = require(file);
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(typeof cmd.config.countDown, "number");
    assert.equal(typeof cmd.config.role, "number");
    assert.ok(cmd.config.description.en);
    assert.ok(cmd.config.shortDescription);
    assert.ok(cmd.config.category);
    assert.ok(cmd.config.guide.en.includes("{pn}"));
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd._test.run, "function");
  }
  assert.equal(registry.setgrouprules.role, 1);
});

test("wrapper onStart: throw becomes ❌ only", async () => {
  const cmd = require("../scripts/cmds/membercount.js");
  const ctx = makeCtx();
  ctx.api.getThreadInfo = async () => { throw new Error("down"); };
  await cmd.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.deepEqual(ctx._replies, []);
});

// ---------- group ----------

test("tagall: mentions all members except bot, header arg", async () => {
  const ctx = makeCtx({ args: ["hello", "all"] });
  await run("tagall", ctx);
  const sent = ctx._replies[0];
  assert.match(sent.body, /hello all/);
  assert.deepEqual(sent.mentions.map((m) => m.id), ["111", "222", "333"]);
  assert.deepEqual(sent.mentions.map((m) => m.tag), ["@Sender", "@Admin A", "@Member B"]);
  for (const m of sent.mentions) assert.ok(sent.body.includes(m.tag));
});

test("tagall/mentionadmins/membercount/admincount: api failure throws, non-group replies", async () => {
  for (const name of ["tagall", "mentionadmins", "membercount", "admincount"]) {
    const ctx = makeCtx();
    ctx.api.getThreadInfo = async () => { throw new Error("down"); };
    await assert.rejects(run(name, ctx), /down/, name);
    const dm = makeCtx({ isGroup: false });
    await run(name, dm);
    assert.match(dm._body(), /Use this in a group/, name);
  }
});

test("mentionadmins/membercount/admincount: success", async () => {
  let ctx = makeCtx();
  await run("mentionadmins", ctx);
  assert.deepEqual(ctx._replies[0].mentions, [{ id: "222", tag: "@Admin A" }]);

  ctx = makeCtx();
  await run("membercount", ctx);
  assert.match(ctx._body(), /Members: 4/);
  assert.match(ctx._body(), /Test Group/);

  ctx = makeCtx();
  await run("admincount", ctx);
  assert.match(ctx._body(), /Admins: 1/);
  assert.match(ctx._body(), /Admin A/);
});

test("grouprules/setgrouprules: admin set persists to data.rules, member blocked, usage", async () => {
  let ctx = makeCtx();
  await run("grouprules", ctx);
  assert.match(ctx._body(), /No rules set yet/);

  ctx = makeCtx({ args: ["No spam;", "Be kind"], role: 0 });
  await run("setgrouprules", ctx);
  assert.match(ctx._body(), /Only group admins/);
  assert.equal(ctx._threads.get("t1").data.rules, undefined);

  ctx = makeCtx({ args: [], role: 1 });
  await run("setgrouprules", ctx);
  assert.match(ctx._body(), /Usage/);
  assert.match(ctx._body(), /_setgrouprules/);

  ctx = makeCtx({ args: ["No", "spam;", "Be", "kind"], role: 1 });
  await run("setgrouprules", ctx);
  assert.deepEqual(ctx._threads.get("t1").data.rules, ["No spam", "Be kind"]);
  assert.match(ctx._body(), /Saved 2 rule/);

  const read = makeCtx();
  read._threads.set("t1", ctx._threads.get("t1"));
  await run("grouprules", read);
  assert.match(read._body(), /1\. No spam/);
  assert.match(read._body(), /2\. Be kind/);
});

// ---------- economy ----------

test("work/beg: earn, balance changes, cooldown blocks, expiry allows", async () => {
  let now = 1_000_000;
  const deps = { random: () => 0, now: () => now };
  const ctx = makeCtx({ money: 100 });
  await run("work", ctx, deps); // 50 + 0
  assert.equal(ctx._users.get("111").money, 150);
  assert.match(ctx._body(), /earned \$50/);
  await run("work", ctx, deps);
  assert.equal(ctx._users.get("111").money, 150, "cooldown: no double earn");
  assert.match(ctx._body(), /Work again in 30m/);
  now += 31 * 60 * 1000;
  await run("work", ctx, deps);
  assert.equal(ctx._users.get("111").money, 200);

  const begCtx = makeCtx({ money: 0 });
  await run("beg", begCtx, deps); // 5 + 0
  assert.equal(begCtx._users.get("111").money, 5);
  await run("beg", begCtx, deps);
  assert.equal(begCtx._users.get("111").money, 5, "beg cooldown");
});

test("gamble: win/lose balance, usage, insufficient", async () => {
  let ctx = makeCtx({ args: ["100"], money: 500 });
  await run("gamble", ctx, { random: () => 0 }); // win
  assert.equal(ctx._users.get("111").money, 600);
  assert.match(ctx._body(), /won \$100/);

  ctx = makeCtx({ args: ["100"], money: 500 });
  await run("gamble", ctx, { random: () => 0.99 }); // lose
  assert.equal(ctx._users.get("111").money, 400);

  ctx = makeCtx({ args: [], money: 500 });
  await run("gamble", ctx, { random: () => 0 });
  assert.match(ctx._body(), /_gamble <amount/);
  assert.equal(ctx._users.get("111").money, 500);

  ctx = makeCtx({ args: ["9999"], money: 500 });
  await run("gamble", ctx, { random: () => 0 });
  assert.match(ctx._body(), /Not enough money/);
  assert.equal(ctx._users.get("111").money, 500);
});

test("bank/deposit/withdraw: persist zkBank, all, insufficient, usage", async () => {
  const ctx = makeCtx({ money: 1000 });
  await run("bank", ctx);
  assert.match(ctx._body(), /Wallet: \$1,000/);
  assert.match(ctx._body(), /Bank: \$0/);

  ctx.args = ["400"];
  await run("deposit", ctx);
  assert.equal(ctx._users.get("111").money, 600);
  assert.equal(ctx._users.get("111").data.zkBank, 400);

  ctx.args = ["all"];
  await run("withdraw", ctx);
  assert.equal(ctx._users.get("111").money, 1000);
  assert.equal(ctx._users.get("111").data.zkBank, 0);

  ctx.args = ["2000"];
  await run("deposit", ctx);
  assert.match(ctx._body(), /Not enough in wallet/);
  assert.equal(ctx._users.get("111").money, 1000);

  ctx.args = ["10"];
  await run("withdraw", ctx);
  assert.match(ctx._body(), /Not enough in bank/);

  ctx.args = [];
  await run("deposit", ctx);
  assert.match(ctx._body(), /_deposit <amount\|all>/);
});

test("transfermoney: mention + uid forms, self/insufficient/usage", async () => {
  let ctx = makeCtx({ args: ["@Admin", "A", "250"], money: 1000, mentions: { "222": "@Admin A" } });
  await run("transfermoney", ctx);
  assert.equal(ctx._users.get("111").money, 750);
  assert.equal(ctx._users.get("222").money, 5250);
  assert.match(ctx._body(), /Sent \$250 to Admin A/);

  ctx = makeCtx({ args: ["33333", "10"], money: 100 });
  ctx._users.set("33333", { userID: "33333", name: "New", money: 0, exp: 0, data: {} });
  await run("transfermoney", ctx);
  assert.equal(ctx._users.get("111").money, 90);
  assert.equal(ctx._users.get("33333").money, 10);

  ctx = makeCtx({ args: ["@Sender", "10"], money: 100, mentions: { "111": "@Sender" } });
  await run("transfermoney", ctx);
  assert.match(ctx._body(), /yourself/);
  assert.equal(ctx._users.get("111").money, 100);

  ctx = makeCtx({ args: ["@Admin", "9999"], money: 100, mentions: { "222": "@Admin A" } });
  await run("transfermoney", ctx);
  assert.match(ctx._body(), /Not enough money/);
  assert.equal(ctx._users.get("222").money, 5000);

  ctx = makeCtx({ args: [] });
  await run("transfermoney", ctx);
  assert.match(ctx._body(), /_transfermoney @user <amount>/);
});

test("richest: sorted by wallet+bank; empty and missing getAll", async () => {
  const ctx = makeCtx({ money: 1000 });
  await run("richest", ctx);
  const body = ctx._body();
  assert.match(body, /1\. Admin A — \$6,000/); // 5000 + 1000 bank
  assert.match(body, /2\. Sender — \$1,000/);
  assert.match(body, /3\. Member B — \$100/);

  const empty = makeCtx();
  empty.usersData.getAll = async () => [];
  await run("richest", empty);
  assert.match(empty._body(), /No users yet/);

  const broken = makeCtx();
  delete broken.usersData.getAll;
  await assert.rejects(run("richest", broken), /getAll/);
});

test("shop/buyitem/inventory/sellitem: full cycle + failures", async () => {
  const ctx = makeCtx({ money: 1000 });
  await run("shop", ctx);
  assert.match(ctx._body(), /1\. Apple — \$20/);
  assert.match(ctx._body(), /Golden Watch/);

  await run("inventory", ctx);
  assert.match(ctx._body(), /Empty/);

  ctx.args = ["coffee", "2"];
  await run("buyitem", ctx);
  assert.equal(ctx._users.get("111").money, 900);
  assert.deepEqual(ctx._users.get("111").data.zkInventory, { coffee: 2 });

  ctx.args = ["1"]; // Apple by number
  await run("buyitem", ctx);
  assert.equal(ctx._users.get("111").money, 880);

  await run("inventory", ctx);
  assert.match(ctx._body(), /Apple x1/);
  assert.match(ctx._body(), /Coffee x2/);

  ctx.args = ["coffee", "2"]; // sell 2 x $30 (60% of 50)
  await run("sellitem", ctx);
  assert.equal(ctx._users.get("111").money, 940);
  assert.deepEqual(ctx._users.get("111").data.zkInventory, { apple: 1 });

  ctx.args = ["coffee"];
  await run("sellitem", ctx);
  assert.match(ctx._body(), /You have 0 x Coffee/);
  assert.equal(ctx._users.get("111").money, 940);

  ctx.args = ["laptop"];
  await run("buyitem", ctx);
  assert.match(ctx._body(), /Not enough money/);
  assert.equal(ctx._users.get("111").money, 940);

  ctx.args = ["spaceship"];
  await run("buyitem", ctx);
  assert.match(ctx._body(), /_buyitem/);

  ctx.args = [];
  await run("sellitem", ctx);
  assert.match(ctx._body(), /_sellitem/);
});

// ---------- anime ----------

test("animequote: success (v1 + legacy shape), failure throws", async () => {
  let ctx = makeCtx();
  await run("animequote", ctx, {
    fetch: async (url) => {
      assert.equal(url, "https://api.animechan.io/v1/quotes/random");
      return jsonRes({ status: "success", data: {
        content: "Believe it!", anime: { name: "Naruto" }, character: { name: "Naruto Uzumaki" }
      } });
    }
  });
  assert.match(ctx._body(), /Believe it!/);
  assert.match(ctx._body(), /Naruto Uzumaki \(Naruto\)/);

  ctx = makeCtx();
  await run("animequote", ctx, {
    fetch: async () => jsonRes({ anime: "Bleach", character: "Ichigo", quote: "Bankai!" })
  });
  assert.match(ctx._body(), /Bankai!/);

  await assert.rejects(run("animequote", makeCtx(), { fetch: failFetch }), /network down/);
  await assert.rejects(
    run("animequote", makeCtx(), { fetch: async () => jsonRes({ data: {} }) }),
    /bad anime quote/);
});

test("animepic/waifu/neko: image attachment, bad category usage, failure throws", async () => {
  const seen = [];
  const fetchOk = async (url) => {
    seen.push(url);
    if (url.startsWith("https://nekos.best/api/v2/"))
      return jsonRes({ results: [{ url: "https://cdn.example/test.png" }] });
    return bufRes(PNG);
  };
  // nekos.best primary (waifu.pics dead 2026-12-22); shinobu
  // maps to its kitsune route.
  for (const [name, cat] of [["waifu", "waifu"], ["neko", "neko"], ["animepic", "kitsune"]]) {
    const ctx = makeCtx();
    await run(name, ctx, { fetch: fetchOk });
    assert.ok(seen.includes(`https://nekos.best/api/v2/${cat}`), name);
    const sent = ctx._replies[0];
    assert.ok(sent.attachment, `${name} attachment`);
    assert.equal(typeof sent.attachment.pipe, "function");
  }
  const ctx = makeCtx({ args: ["hug"] });
  await run("animepic", ctx, { fetch: fetchOk });
  assert.ok(seen.includes("https://nekos.best/api/v2/hug"));

  // nekos.best down -> waifu.pics fallback shape still works
  const fbCtx = makeCtx();
  await run("waifu", fbCtx, {
    fetch: async (url) => {
      if (url.startsWith("https://nekos.best/")) throw new Error("network down");
      if (url.startsWith("https://api.waifu.pics/"))
        return jsonRes({ url: "https://i.waifu.pics/test.png" });
      return bufRes(PNG);
    }
  });
  assert.ok(fbCtx._replies[0].attachment, "waifu.pics fallback attachment");

  const bad = makeCtx({ args: ["nsfwthing"] });
  await run("animepic", bad, { fetch: fetchOk });
  assert.match(bad._body(), /_animepic \[/);

  await assert.rejects(run("waifu", makeCtx(), { fetch: failFetch }), /network down/);
  await assert.rejects(
    run("neko", makeCtx(), {
      fetch: async (url) => url.startsWith("https://nekos.best/api/v2/")
        ? jsonRes({ results: [{ url: "https://x/y.png" }] })
        : bufRes(Buffer.alloc(2048, 1))
    }),
    /invalid image/);
});

// ---------- islamic ----------

test("hadith/dua/islamicquote: local pick, index, bad index usage", async () => {
  let ctx = makeCtx({ args: ["1"] });
  await run("hadith", ctx, { random: () => 0 });
  assert.match(ctx._body(), /Actions are but by intentions/);
  assert.match(ctx._body(), /Sahih al-Bukhari 1/);

  ctx = makeCtx();
  await run("dua", ctx, { random: () => 0 });
  assert.match(ctx._body(), /grant us good in this world/);

  ctx = makeCtx({ args: ["2"] });
  await run("islamicquote", ctx);
  assert.match(ctx._body(), /small good deed/);

  for (const name of ["hadith", "dua", "islamicquote"]) {
    const bad = makeCtx({ args: ["99"] });
    await run(name, bad);
    assert.match(bad._body(), /Usage/, name);
  }
});

test("tasbih: count, add, show, reset, usage; per-user", async () => {
  const ctx = makeCtx();
  await run("tasbih", ctx);
  assert.match(ctx._body(), /SubhanAllah/);
  assert.match(ctx._body(), /Count: 1/);
  ctx.args = ["32"];
  await run("tasbih", ctx);
  assert.match(ctx._body(), /Count: 33/);
  ctx.args = ["1"];
  await run("tasbih", ctx);
  assert.match(ctx._body(), /Alhamdulillah/);
  assert.match(ctx._body(), /Count: 34/);
  ctx.args = ["show"];
  await run("tasbih", ctx);
  assert.match(ctx._body(), /Count: 34/);
  ctx.args = ["reset"];
  await run("tasbih", ctx);
  assert.match(ctx._body(), /reset to 0/);
  ctx.args = ["abc"];
  await run("tasbih", ctx);
  assert.match(ctx._body(), /_tasbih \[count\|show\|reset\]/);
});

test("zakatcalc: 2.5%, below nisab, no-nisab note, usage", async () => {
  let ctx = makeCtx({ args: ["100000", "50000"] });
  await run("zakatcalc", ctx);
  assert.match(ctx._body(), /Zakat \(2\.5%\): \$2,500/);

  ctx = makeCtx({ args: ["40000", "50000"] });
  await run("zakatcalc", ctx);
  assert.match(ctx._body(), /Below nisab/);

  ctx = makeCtx({ args: ["10000"] });
  await run("zakatcalc", ctx);
  assert.match(ctx._body(), /\$250/);
  assert.match(ctx._body(), /at or above nisab/);

  ctx = makeCtx({ args: [] });
  await run("zakatcalc", ctx);
  assert.match(ctx._body(), /_zakatcalc <wealth> \[nisab\]/);
});

test("hijridate: Intl islamic calendar", async () => {
  const ctx = makeCtx();
  await run("hijridate", ctx, { now: () => Date.UTC(2026, 11, 22, 3, 0) });
  assert.match(ctx._body(), /AH/);
  assert.match(ctx._body(), /22 December 2026/);
});

// ---------- misc ----------

test("tts: audio attachment, lang flag, too long/usage, failure throws", async () => {
  let seenUrl = "";
  const ctx = makeCtx({ args: ["hello", "world"] });
  await run("tts", ctx, {
    fetch: async (url) => { seenUrl = url; return bufRes(MP3); }
  });
  assert.ok(seenUrl.startsWith("https://translate.google.com/translate_tts?"));
  assert.ok(seenUrl.includes("tl=en"));
  assert.ok(seenUrl.includes("q=hello%20world"));
  assert.ok(ctx._replies[0].attachment);

  const bn = makeCtx({ args: ["-l", "bn", "salam"] });
  await run("tts", bn, {
    fetch: async (url) => { seenUrl = url; return bufRes(MP3); }
  });
  assert.ok(seenUrl.includes("tl=bn"));

  const long = makeCtx({ args: ["x".repeat(201)] });
  await run("tts", long, { fetch: failFetch });
  assert.match(long._body(), /Max 200/);

  const empty = makeCtx({ args: [] });
  await run("tts", empty, { fetch: failFetch });
  assert.match(empty._body(), /_tts/);

  await assert.rejects(
    run("tts", makeCtx({ args: ["hi"] }), { fetch: failFetch }), /network down/);
  await assert.rejects(
    run("tts", makeCtx({ args: ["hi"] }), { fetch: async () => bufRes(Buffer.alloc(2048, 1)) }),
    /invalid audio/);
});

test("shortenurl: is.gd success, tinyurl fallback, both fail throws, usage", async () => {
  let ctx = makeCtx({ args: ["https://example.com/very/long"] });
  await run("shortenurl", ctx, {
    fetch: async (url) => {
      assert.ok(url.startsWith("https://is.gd/create.php?format=simple&url="));
      return textRes("https://is.gd/abc123");
    }
  });
  assert.match(ctx._body(), /https:\/\/is\.gd\/abc123/);

  ctx = makeCtx({ args: ["https://example.com/x"] });
  await run("shortenurl", ctx, {
    fetch: async (url) => url.includes("is.gd")
      ? textRes("Error: bad url")
      : textRes("https://tinyurl.com/xyz")
  });
  assert.match(ctx._body(), /tinyurl\.com\/xyz/);

  await assert.rejects(
    run("shortenurl", makeCtx({ args: ["https://example.com"] }), { fetch: failFetch }),
    /network down/);

  const bad = makeCtx({ args: ["not-a-url"] });
  await run("shortenurl", bad, { fetch: failFetch });
  assert.match(bad._body(), /_shortenurl/);
});

test("expandurl: follows redirects, HEAD 405 -> GET, loop throws, usage", async () => {
  const redirect = (loc) => ({
    ok: false, status: 302,
    headers: { get: (n) => (n === "location" ? loc : null) }
  });
  let ctx = makeCtx({ args: ["https://is.gd/abc"] });
  await run("expandurl", ctx, {
    fetch: async (url) => url.includes("is.gd")
      ? redirect("https://example.com/final")
      : { ok: true, status: 200, headers: { get: () => null } }
  });
  assert.match(ctx._body(), /https:\/\/example\.com\/final/);

  ctx = makeCtx({ args: ["https://example.com/direct"] });
  await run("expandurl", ctx, {
    fetch: async (url, opts) => opts.method === "HEAD"
      ? { ok: false, status: 405, headers: { get: () => null } }
      : { ok: true, status: 200, headers: { get: () => null } }
  });
  assert.match(ctx._body(), /example\.com\/direct/);

  // destination page 404s: the expanded URL is still the answer
  ctx = makeCtx({ args: ["https://is.gd/abc"] });
  await run("expandurl", ctx, {
    fetch: async (url) => url.includes("is.gd")
      ? redirect("https://example.com/gone")
      : { ok: false, status: 404, headers: { get: () => null } }
  });
  assert.match(ctx._body(), /https:\/\/example\.com\/gone/);

  await assert.rejects(
    run("expandurl", makeCtx({ args: ["https://loop.example/x"] }), {
      fetch: async () => redirect("https://loop.example/x")
    }), /too many redirects/);
  await assert.rejects(
    run("expandurl", makeCtx({ args: ["https://is.gd/abc"] }), { fetch: failFetch }),
    /network down/);

  const bad = makeCtx({ args: [] });
  await run("expandurl", bad, { fetch: failFetch });
  assert.match(bad._body(), /_expandurl/);
});

test("barcodegen: bwipjs image attachment, usage, failure throws", async () => {
  let seenUrl = "";
  const ctx = makeCtx({ args: ["ZK-BOT-123"] });
  await run("barcodegen", ctx, {
    fetch: async (url) => { seenUrl = url; return bufRes(PNG); }
  });
  assert.ok(seenUrl.startsWith("https://bwipjs-api.metafloor.com/?bcid=code128"));
  assert.ok(seenUrl.includes("text=ZK-BOT-123"));
  assert.ok(ctx._replies[0].attachment);
  assert.match(ctx._replies[0].body, /ZK-BOT-123/);

  const empty = makeCtx({ args: [] });
  await run("barcodegen", empty, { fetch: failFetch });
  assert.match(empty._body(), /_barcodegen/);

  const nonAscii = makeCtx({ args: ["বাংলা"] });
  await run("barcodegen", nonAscii, { fetch: failFetch });
  assert.match(nonAscii._body(), /_barcodegen/);

  await assert.rejects(
    run("barcodegen", makeCtx({ args: ["abc"] }), { fetch: failFetch }), /network down/);
  await assert.rejects(
    run("barcodegen", makeCtx({ args: ["abc"] }),
      { fetch: async () => bufRes(Buffer.alloc(2048, 9)) }),
    /invalid barcode/);
});
