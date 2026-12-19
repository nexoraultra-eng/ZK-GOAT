"use strict";

// v2.9.60: ZK Zihad's own news.js added (author Zihad, v4.0).
// He sent the file at 16:55 +06: "eita news file add koro r
// simple design koro" — add this news file, simple design.
// His code/logic stays as-is (BD newspaper RSS feeds, Google
// News categories, full-text reader, 5-minute auto news,
// Bengali texts); only render() is simplified to a tree-box:
//   ╭─「 📰 <title> 」
//   │ 1. <headline>
//   │ 📰 <source> • <ago>
//   ╰─ Page <p>/<total> • reply number = full news • "next" = next page
// Full-news head/foot and list/auto texts are his, unchanged.
// AUTO_FILE (news_auto.json beside the command) lives on
// Render's ephemeral disk, so auto subscriptions reset on
// redeploy — noted in the CHANGELOG.
//
// Run: node --test tests/zk-news-v2960.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const axios = require("axios");

const FORK = path.join(__dirname, "..");
const NEWS_PATH = path.join(FORK, "scripts/cmds/news.js");
const AUTO_FILE = path.join(FORK, "scripts/cmds/news_auto.json");
const source = fs.readFileSync(NEWS_PATH, "utf8");
const newsCmd = require(NEWS_PATH);

const ADMIN_ID = "999";
global.GoatBot = {
  config: { adminBot: [ADMIN_ID] },
  onReply: new Map()
};

const realAxiosGet = axios.get;
let feedXml = "";
let feedError = null;
axios.get = async () => {
  if (feedError) throw feedError;
  return { data: feedXml };
};

test.after(() => {
  axios.get = realAxiosGet;
  try { fs.unlinkSync(AUTO_FILE); } catch (_) {}
  if (global.__newsAutoTimer) {
    clearInterval(global.__newsAutoTimer);
    delete global.__newsAutoTimer;
  }
});

function fakeMessage() {
  const replies = [];
  const unsent = [];
  let n = 0;
  return {
    replies,
    unsent,
    reply(body, cb) {
      replies.push(body);
      const info = { messageID: `m${++n}` };
      if (typeof cb === "function") cb(null, info);
      return Promise.resolve(info);
    },
    unsend(id) {
      unsent.push(id);
      return Promise.resolve();
    }
  };
}

function rssItem({ title, link, minutesAgo = 5, full = "", desc = "" }) {
  const d = new Date(Date.now() - minutesAgo * 60000).toUTCString();
  return `<item><title>${title}</title><link>${link}</link>` +
    `<pubDate>${d}</pubDate><description>${desc}</description>` +
    (full ? `<content:encoded><![CDATA[${full}]]></content:encoded>` : "") +
    `</item>`;
}

function rssFeed(items) {
  return `<?xml version="1.0"?><rss><channel>${items.join("")}</channel></rss>`;
}

const para = (ch, n) => ch.repeat(n);

test("config is his: name news, version 4.0, author Zihad, role 0, category info", () => {
  assert.equal(newsCmd.config.name, "news");
  assert.equal(newsCmd.config.version, "4.0");
  assert.equal(newsCmd.config.author, "Zihad");
  assert.equal(newsCmd.config.countDown, 5);
  assert.equal(newsCmd.config.role, 0);
  assert.equal(newsCmd.config.category, "info");
  assert.equal(newsCmd.config.shortDescription.en, "Bangladesh news, full text in chat");
});

test("aliases are his: khobor, songbad, সংবাদ, খবর", () => {
  assert.deepEqual(newsCmd.config.aliases, ["khobor", "songbad", "সংবাদ", "খবর"]);
});

test("his sources stay: 13 papers, 9 Google categories, reader + auto system", () => {
  for (const k of ["alo", "kaler", "jugantor", "pratidin", "samakal", "ittefaq", "jaijai", "amader", "mzamin", "jamuna", "bbc", "dstar", "tribune"])
    assert.match(source, new RegExp(`\\b${k}:\\s*\\[`), `paper ${k} must exist`);
  for (const k of ["google", "desh", "world", "business", "tech", "sports", "ent", "health", "science"])
    assert.match(source, new RegExp(`\\b${k}:\\s*\\[`), `category ${k} must exist`);
  assert.match(source, /https:\/\/www\.prothomalo\.com\/feed/);
  assert.match(source, /news\.google\.com\/rss/);
  for (const fn of ["fetchRss", "getAllPapers", "resolveGoogle", "readArticle", "getFullText", "splitText", "render"])
    assert.match(source, new RegExp(`function ${fn}\\b|async function ${fn}\\b`), `${fn} must exist`);
  assert.match(source, /const AUTO_EVERY = 5 \* 60 \* 1000/);
  assert.match(source, /news_auto\.json/);
});

test("render is the simple tree-box; his old list glyphs are gone", () => {
  assert.match(source, /`╭─「 📰 \$\{title\} 」`/);
  assert.match(source, /`│ \$\{start \+ i \+ 1\}\. \$\{n\.title\}`/);
  assert.match(source, /`│ 📰 \$\{n\.source\}\$\{n\.time \? " • " \+ ago\(n\.time\) : ""\}`/);
  assert.match(source, /`╰─ Page \$\{p\}\/\$\{total\} • reply number = full news • "next" = next page`/);
  assert.doesNotMatch(source, /╭───/);
  assert.doesNotMatch(source, /↩️/);
  assert.doesNotMatch(source, /╰── পেজ/);
});

test("list: simple box with numbered headlines, source + ago, page footer", async () => {
  feedError = null;
  feedXml = rssFeed([
    rssItem({ title: "বন্যায় ক্ষতিগ্রস্ত এলাকা", link: "https://example.com/1", minutesAgo: 5 }),
    rssItem({ title: "ক্রিকেটে বাংলাদেশের জয়", link: "https://example.com/2", minutesAgo: 90 })
  ]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });
  const lines = m.replies[0].split("\n");
  assert.equal(lines[0], "╭─「 📰 প্রথম আলো 」");
  assert.equal(lines[1], "│ 1. বন্যায় ক্ষতিগ্রস্ত এলাকা");
  assert.equal(lines[2], "│ 📰 প্রথম আলো • 5 মিনিট আগে");
  assert.equal(lines[3], "│ 2. ক্রিকেটে বাংলাদেশের জয়");
  assert.equal(lines[4], "│ 📰 প্রথম আলো • 1 ঘণ্টা আগে");
  assert.equal(lines[5], "╰─ Page 1/1 • reply number = full news • \"next\" = next page");
  // Reply session registered for number/next handling.
  const session = global.GoatBot.onReply.get("m1");
  assert.equal(session.commandName, "news");
  assert.equal(session.news.length, 2);
  assert.equal(session.page, 1);
});

test("dedupe: same headline twice shows once", async () => {
  feedError = null;
  feedXml = rssFeed([
    rssItem({ title: "একই খবর দুইবার এসেছে এখানে", link: "https://example.com/a" }),
    rssItem({ title: "একই খবর দুইবার এসেছে এখানে", link: "https://example.com/b" }),
    rssItem({ title: "আলাদা আরেকটি খবর", link: "https://example.com/c" })
  ]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["bbc"], event: { senderID: "111", threadID: "t1" } });
  assert.equal(global.GoatBot.onReply.get("m1").news.length, 2);
  assert.match(m.replies[0], /│ 2\. আলাদা আরেকটি খবর/);
  assert.doesNotMatch(m.replies[0], /│ 3\./);
});

test("paging: reply next shows page 2, last page answers no more", async () => {
  feedError = null;
  feedXml = rssFeed(Array.from({ length: 12 }, (_, i) =>
    rssItem({ title: `খবর নম্বর ${i + 1} শিরোনাম`, link: `https://example.com/${i + 1}` })));
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });
  assert.match(m.replies[0], /╰─ Page 1\/2 •/);

  const m2 = fakeMessage();
  await newsCmd.onReply({
    message: m2, event: { body: "next", senderID: "111", threadID: "t1" },
    Reply: global.GoatBot.onReply.get("m1")
  });
  assert.match(m2.replies[0], /│ 11\. খবর নম্বর 11 শিরোনাম/);
  assert.match(m2.replies[0], /│ 12\. খবর নম্বর 12 শিরোনাম/);
  assert.match(m2.replies[0], /╰─ Page 2\/2 •/);

  const m3 = fakeMessage();
  await newsCmd.onReply({
    message: m3, event: { body: "next", senderID: "111", threadID: "t1" },
    Reply: global.GoatBot.onReply.get("m1")
  });
  assert.equal(m3.replies[0], "📭 আর খবর নেই।");
});

test("full news: reply number sends his head/body/foot and unsends the wait message", async () => {
  feedError = null;
  const full = `<p>${para("ক", 400)}</p>`;
  feedXml = rssFeed([rssItem({ title: "পূর্ণ খবরের শিরোনাম", link: "https://example.com/full", minutesAgo: 2, full })]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });

  const m2 = fakeMessage();
  await newsCmd.onReply({
    message: m2, event: { body: "1", senderID: "111", threadID: "t1" },
    Reply: global.GoatBot.onReply.get("m1")
  });
  assert.equal(m2.replies[0], "⏳ পুরো খবর আনা হচ্ছে...");
  assert.equal(m2.replies.length, 2);
  assert.match(m2.replies[1], /^📰 পূর্ণ খবরের শিরোনাম\n\n/);
  assert.match(m2.replies[1], /ক{400}/);
  assert.match(m2.replies[1], /\n\n🗞 প্রথম আলো • 2 মিনিট আগে$/);
  assert.deepEqual(m2.unsent, ["m1"]);
});

test("splitText via full news: long story splits into parts, capped at 6", async () => {
  feedError = null;
  const longFull = Array.from({ length: 20 }, () => `<p>${para("খ", 900)}</p>`).join("");
  feedXml = rssFeed([rssItem({ title: "লম্বা খবর", link: "https://example.com/long", full: longFull })]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });

  const m2 = fakeMessage();
  await newsCmd.onReply({
    message: m2, event: { body: "1", senderID: "111", threadID: "t1" },
    Reply: global.GoatBot.onReply.get("m1")
  });
  const parts = m2.replies.slice(1);
  assert.ok(parts.length > 1, `expected split parts, got ${parts.length}`);
  assert.ok(parts.length <= 6, `expected at most 6 parts, got ${parts.length}`);
  for (const p of parts.slice(0, -1))
    assert.ok(p.length <= 3000 + 20, `part too long: ${p.length}`);
  assert.match(parts[0], /\(1\/\d\)$/);
  assert.match(parts[parts.length - 1], /\n\n🗞 প্রথম আলো • 5 মিনিট আগে$/);
});

test("bad reply number asks for a valid number", async () => {
  feedError = null;
  feedXml = rssFeed([rssItem({ title: "একটি খবর", link: "https://example.com/1" })]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });
  const m2 = fakeMessage();
  await newsCmd.onReply({
    message: m2, event: { body: "9", senderID: "111", threadID: "t1" },
    Reply: global.GoatBot.onReply.get("m1")
  });
  assert.equal(m2.replies[0], "⚠️ 1 থেকে 1 এর মধ্যে নম্বর দাও, অথবা \"next\" লেখো।");
});

test("empty feed and fetch failure keep his error texts", async () => {
  feedError = null;
  feedXml = rssFeed([]);
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["alo"], event: { senderID: "111", threadID: "t1" } });
  assert.equal(m.replies[0], "❌ কোনো খবর পাওয়া যায়নি। অন্য সোর্স বা শব্দ দিয়ে চেষ্টা করো।");

  feedError = new Error("network down");
  const m2 = fakeMessage();
  await newsCmd.onStart({ message: m2, args: ["alo"], event: { senderID: "111", threadID: "t1" } });
  assert.equal(m2.replies[0], "❌ এই সোর্স থেকে খবর আনা যায়নি। `news` লিখে সব পত্রিকার খবর দেখো।");
  feedError = null;
});

test("list option shows his categories and papers", async () => {
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["list"], event: { senderID: "111", threadID: "t1" } });
  assert.match(m.replies[0], /^📚 ক্যাটাগরি:/);
  assert.match(m.replies[0], /• news desh → দেশ/);
  assert.match(m.replies[0], /• news alo → প্রথম আলো/);
  assert.match(m.replies[0], /• news auto on\/off/);
});

test("auto gate: only bot admins toggle auto news", async () => {
  try { fs.unlinkSync(AUTO_FILE); } catch (_) {}
  const m = fakeMessage();
  await newsCmd.onStart({ message: m, args: ["auto", "on"], event: { senderID: "111", threadID: "t1" } });
  assert.equal(m.replies[0], "⛔ শুধু বটের অ্যাডমিন অটো নিউজ চালু/বন্ধ করতে পারবে।");
  assert.equal(fs.existsSync(AUTO_FILE), false);

  const m2 = fakeMessage();
  await newsCmd.onStart({ message: m2, args: ["auto", "on"], event: { senderID: ADMIN_ID, threadID: "t1" } });
  assert.match(m2.replies[0], /^✅ অটো নিউজ চালু!/);
  assert.deepEqual(JSON.parse(fs.readFileSync(AUTO_FILE, "utf8")).threads, ["t1"]);

  const m3 = fakeMessage();
  await newsCmd.onStart({ message: m3, args: ["auto", "off"], event: { senderID: ADMIN_ID, threadID: "t1" } });
  assert.equal(m3.replies[0], "🛑 অটো নিউজ বন্ধ করা হলো।");
  assert.deepEqual(JSON.parse(fs.readFileSync(AUTO_FILE, "utf8")).threads, []);
});

test("onLoad arms the auto timer once (guarded)", () => {
  delete global.__newsAutoTimer;
  newsCmd.onLoad({ api: { sendMessage() {} } });
  const timer = global.__newsAutoTimer;
  assert.ok(timer, "timer must be armed");
  newsCmd.onLoad({ api: { sendMessage() {} } });
  assert.equal(global.__newsAutoTimer, timer, "second onLoad must not arm another timer");
  clearInterval(timer);
  delete global.__newsAutoTimer;
});
