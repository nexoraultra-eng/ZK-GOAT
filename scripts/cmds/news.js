const axios = require("axios");
const fs = require("fs");
const path = require("path");

/* ================= সেটিংস ================= */
const UA_MOBILE = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 12; SM-A525F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
  "Accept-Language": "bn,en;q=0.8",
  "Cache-Control": "no-cache",
  Pragma: "no-cache"
};
const UA_DESKTOP = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  "Accept-Language": "bn,en;q=0.8",
  "Cache-Control": "no-cache",
  Pragma: "no-cache"
};

const G = (p) => `https://news.google.com/rss${p}${p.includes("?") ? "&" : "?"}hl=bn&gl=BD&ceid=BD:bn`;

const PAPERS = {
  alo:      ["প্রথম আলো",        "https://www.prothomalo.com/feed"],
  kaler:    ["কালের কণ্ঠ",       "https://www.kalerkantho.com/rss.xml"],
  jugantor: ["যুগান্তর",          "https://www.jugantor.com/feed/rss.xml"],
  pratidin: ["বাংলাদেশ প্রতিদিন", "https://www.bd-pratidin.com/rss.xml"],
  samakal:  ["সমকাল",            "https://samakal.com/rss.xml"],
  ittefaq:  ["ইত্তেফাক",          "https://www.ittefaq.com.bd/rss/rss.xml"],
  jaijai:   ["যায়যায়দিন",        "https://www.jaijaidinbd.com/rss/rss.xml"],
  amader:   ["আমাদের সময়",       "https://www.dainikamadershomoy.com/rss.xml"],
  mzamin:   ["মানবজমিন",         "https://mzamin.com/rss.xml"],
  jamuna:   ["যমুনা টিভি",        "https://jamuna.tv/feed"],
  bbc:      ["বিবিসি বাংলা",      "https://feeds.bbci.co.uk/bengali/rss.xml"],
  dstar:    ["The Daily Star",   "https://www.thedailystar.net/rss.xml"],
  tribune:  ["Dhaka Tribune",    "https://www.dhakatribune.com/feed"]
};

const CATS = {
  google:   ["Google সর্বশেষ", G("")],
  desh:     ["দেশ",         G("/headlines/section/topic/NATION")],
  world:    ["বিশ্ব",        G("/headlines/section/topic/WORLD")],
  business: ["অর্থনীতি",    G("/headlines/section/topic/BUSINESS")],
  tech:     ["প্রযুক্তি",     G("/headlines/section/topic/TECHNOLOGY")],
  sports:   ["খেলা",        G("/headlines/section/topic/SPORTS")],
  ent:      ["বিনোদন",      G("/headlines/section/topic/ENTERTAINMENT")],
  health:   ["স্বাস্থ্য",     G("/headlines/section/topic/HEALTH")],
  science:  ["বিজ্ঞান",      G("/headlines/section/topic/SCIENCE")]
};

const PER_PAGE = 10;          // এক পেজে কয়টা শিরোনাম
const PART_SIZE = 3000;       // এক মেসেজে সর্বোচ্চ অক্ষর
const MAX_PARTS = 6;          // একটা খবর সর্বোচ্চ কয়টা মেসেজে
const AUTO_EVERY = 5 * 60 * 1000;   // অটো নিউজ কত সময় পরপর
const AUTO_FILE = path.join(__dirname, "news_auto.json");

/* ================= টেক্সট পরিষ্কার ================= */
const clean = (s = "") =>
  String(s)
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();

const oneLine = (s) => clean(s).replace(/\s+/g, " ");

// HTML থেকে লেখা, অনুচ্ছেদ ঠিক রেখে
const htmlToText = (s = "") =>
  clean(String(s).replace(/&lt;\/p&gt;|<\/p>|&lt;br\s*\/?&gt;|<br\s*\/?>|<\/div>/gi, "¶¶"))
    .replace(/\s*¶¶\s*/g, "\n\n").replace(/\n{3,}/g, "\n\n").trim();

const tag = (b, t) => {
  const m = b.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i"));
  return m ? m[1] : "";
};

const BAD_LINE = /^(ছবি|সূত্র|আরও পড়ুন|আরো পড়ুন|পড়ুন|সম্পর্কিত|আরও খবর|শেয়ার|Advertisement|Copyright|©|Follow|Share|Read more|Related)/i;

/* ================= RSS আনা ================= */
async function fetchRss(url, srcName, limit = 40) {
  const res = await axios.get(url, {
    timeout: 15000, headers: UA_MOBILE, responseType: "text", params: { _t: Date.now() }
  });
  const parts = String(res.data).split(/<(?:item|entry)[\s>]/i).slice(1, limit + 1);
  return parts.map(b => {
    let title = oneLine(tag(b, "title"));
    let source = oneLine(tag(b, "source")) || srcName || "";
    if (!srcName && !oneLine(tag(b, "source"))) {
      const i = title.lastIndexOf(" - ");
      if (i > 0) { source = title.slice(i + 3); title = title.slice(0, i); }
    } else if (source && title.endsWith(" - " + source)) {
      title = title.slice(0, -(source.length + 3));
    }
    let desc = oneLine(tag(b, "description") || tag(b, "summary"));
    if (!desc || desc.startsWith(title.slice(0, 25))) desc = "";
    // অনেক পত্রিকার ফিডেই পুরো লেখা থাকে
    let full = htmlToText(tag(b, "content:encoded") || tag(b, "content"));
    if (full.length < 300) full = "";
    const link = oneLine(tag(b, "link")) || ((b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || "");
    const d = new Date(oneLine(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated")));
    return { title, source, desc, full, link, time: isNaN(d) ? 0 : d.getTime() };
  }).filter(x => x.title && x.link);
}

const dedupe = (arr) => {
  const seen = new Set();
  return arr.filter(n => {
    const k = n.title.slice(0, 40);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

async function getAllPapers() {
  const out = await Promise.allSettled(
    Object.values(PAPERS).map(([n, u]) => fetchRss(u, n, 15))
  );
  const all = out.filter(r => r.status === "fulfilled").flatMap(r => r.value);
  return dedupe(all.sort((a, b) => b.time - a.time));
}

function ago(t) {
  if (!t) return "";
  const m = Math.max(0, Math.floor((Date.now() - t) / 60000));
  if (m < 1) return "এইমাত্র";
  if (m < 60) return `${m} মিনিট আগে`;
  if (m < 1440) return `${Math.floor(m / 60)} ঘণ্টা আগে`;
  return `${Math.floor(m / 1440)} দিন আগে`;
}

/* ================= Google News লিংক → আসল লিংক ================= */
async function resolveGoogle(link) {
  try {
    const id = link.split("/articles/")[1].split("?")[0];
    const page = await axios.get(`https://news.google.com/rss/articles/${id}`, { headers: UA_MOBILE, timeout: 15000 });
    const sg = String(page.data).match(/data-n-a-sg="([^"]+)"/);
    const ts = String(page.data).match(/data-n-a-ts="([^"]+)"/);
    if (!sg || !ts) return link;
    const inner = `["garturlreq",[["X","X",["X","X"],null,null,1,1,"US:en",null,1,null,null,null,null,null,0,1],"X","X",1,[1,1,1],1,1,null,0,0,null,0],"${id}",${ts[1]},"${sg[1]}"]`;
    const req = JSON.stringify([[["Fbv4je", inner, null, "generic"]]]);
    const r = await axios.post(
      "https://news.google.com/_/DotsSplashUi/data/batchexecute",
      "f.req=" + encodeURIComponent(req),
      { headers: { ...UA_MOBILE, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, timeout: 15000 }
    );
    const chunk = String(r.data).split("\n\n")[1];
    const arr = JSON.parse(JSON.parse(chunk)[0][2]);
    return arr[1] || link;
  } catch (e) { return link; }
}

/* ================= পুরো খবর বের করার ৪টা উপায় ================= */
function fromJsonLd(html) {
  let best = "";
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    if (typeof o.articleBody === "string" && o.articleBody.length > best.length) best = o.articleBody;
    for (const v of Object.values(o)) walk(v);
  };
  const blocks = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) { try { walk(JSON.parse(b[1].trim())); } catch (e) {} }
  if (!best) {
    const m = html.match(/"articleBody"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m) { try { best = JSON.parse('"' + m[1] + '"'); } catch (e) {} }
  }
  return best ? htmlToText(best) : "";
}

function fromNextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return "";
  let best = "";
  const walk = (o, k) => {
    if (typeof o === "string") {
      if (o.length > best.length && o.length > 400 && /body|content|text|article|story|description/i.test(k || "")) best = o;
      return;
    }
    if (o && typeof o === "object") for (const [kk, v] of Object.entries(o)) walk(v, kk);
  };
  try { walk(JSON.parse(m[1])); } catch (e) {}
  return best ? htmlToText(best) : "";
}

function fromParagraphs(html) {
  const body = html.replace(/<(script|style|nav|footer|header|aside|form|noscript|svg)[\s\S]*?<\/\1>/gi, "");
  const art = body.match(/<article[\s\S]*?<\/article>/i);
  const src = art && art[0].length > 500 ? art[0] : body;
  const ps = [...src.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(m => oneLine(m[1]))
    .filter(p => p.length > 40 && !BAD_LINE.test(p));
  return [...new Set(ps)].join("\n\n");
}

function fromOg(html) {
  const og = html.match(/property=["']og:description["'][^>]*content=["']([^"']+)/i)
          || html.match(/content=["']([^"']+)["'][^>]*property=["']og:description["']/i);
  return og ? oneLine(og[1]) : "";
}

async function readArticle(url) {
  if (!url) return "";
  try {
    if (url.includes("news.google.com")) url = await resolveGoogle(url);
    if (url.includes("news.google.com")) return "";
  } catch (e) { return ""; }

  let longest = "";
  for (const headers of [UA_MOBILE, UA_DESKTOP]) {
    try {
      const res = await axios.get(url, { timeout: 20000, maxRedirects: 5, headers, responseType: "text" });
      const html = String(res.data);
      const cands = [fromJsonLd(html), fromParagraphs(html), fromNextData(html), fromOg(html)];
      const good = cands.find(t => t && t.length >= 300);
      if (good) return good.trim();
      for (const t of cands) if (t && t.length > longest.length) longest = t;
    } catch (e) {}
  }
  return longest.trim();
}

// ফিডে পুরো লেখা থাকলে সেটাই, নাহলে পেজ থেকে
async function getFullText(item) {
  if (item.full && item.full.length >= 300) return item.full;
  let t = "";
  try { t = await readArticle(item.link); } catch (e) {}
  if (!t || t.length < 80) t = item.desc || t || "";
  return t;
}

function splitText(text, size = PART_SIZE, maxParts = MAX_PARTS) {
  const parts = [];
  let cur = "";
  const paras = text.split(/\n\n/).flatMap(p =>
    p.length > size ? p.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) : [p]
  );
  for (const para of paras) {
    if (cur && (cur + "\n\n" + para).length > size) {
      parts.push(cur);
      cur = para;
      if (parts.length >= maxParts) { cur = ""; break; }
    } else cur = cur ? cur + "\n\n" + para : para;
  }
  if (cur && parts.length < maxParts) parts.push(cur);
  return parts;
}

// Simple tree-box list (ZK Zihad asked for a simple design)
function render(title, news, page) {
  const total = Math.max(1, Math.ceil(news.length / PER_PAGE));
  const p = Math.min(Math.max(page, 1), total);
  const start = (p - 1) * PER_PAGE;
  const lines = [`╭─「 📰 ${title} 」`];
  news.slice(start, start + PER_PAGE).forEach((n, i) => {
    lines.push(`│ ${start + i + 1}. ${n.title}`);
    lines.push(`│ 📰 ${n.source}${n.time ? " • " + ago(n.time) : ""}`);
  });
  lines.push(`╰─ Page ${p}/${total} • reply number = full news • "next" = next page`);
  return lines.join("\n");
}

/* ================= অটো নিউজ ================= */
const loadAuto = () => { try { return JSON.parse(fs.readFileSync(AUTO_FILE, "utf8")); } catch (e) { return { threads: [] }; } };
const saveAuto = (d) => { try { fs.writeFileSync(AUTO_FILE, JSON.stringify(d)); } catch (e) {} };

/* ================= কমান্ড ================= */
module.exports = {
  config: {
    name: "news",
    aliases: ["khobor", "songbad", "সংবাদ", "খবর"],
    version: "4.0",
    author: "Zihad",
    countDown: 5,
    role: 0,
    shortDescription: { en: "Bangladesh news, full text in chat" },
    longDescription: { en: "Latest news from all BD newspapers, read the full story inside the message" },
    category: "info",
    guide: {
      en:
        "{pn} → সব পত্রিকার সর্বশেষ খবর\n" +
        "{pn} desh | world | business | tech | sports | ent | health | science\n" +
        "{pn} alo | kaler | jugantor | pratidin | samakal | ittefaq | bbc | dstar\n" +
        "{pn} search <শব্দ>\n" +
        "{pn} auto on | off → নতুন খবর বট নিজে দেবে (অ্যাডমিন)\n" +
        "{pn} list → সব অপশন"
    }
  },

  onLoad: function ({ api }) {
    if (global.__newsAutoTimer) return;
    const seen = new Set();
    let first = true;
    global.__newsAutoTimer = setInterval(async () => {
      try {
        const auto = loadAuto();
        if (!auto.threads.length) return;
        const news = await getAllPapers();
        const fresh = news.filter(n => !seen.has(n.title.slice(0, 40)));
        news.forEach(n => seen.add(n.title.slice(0, 40)));
        if (first) { first = false; return; }      // প্রথমবার শুধু মনে রাখবে
        for (const n of fresh.slice(0, 3)) {
          const text = await getFullText(n);
          const short = text.length > 1200 ? text.slice(0, 1200).replace(/\s+\S*$/, "") + "…" : text;
          const msg = `🔔 নতুন খবর\n\n📰 ${n.title}\n\n${short}\n\n🗞 ${n.source} • ${ago(n.time)}`;
          for (const tid of auto.threads) api.sendMessage(msg, tid);
        }
      } catch (e) {}
    }, AUTO_EVERY);
  },

  onStart: async function ({ message, args, event }) {
    const a0 = (args[0] || "top").toLowerCase();

    if (a0 === "list") {
      return message.reply(
        "📚 ক্যাটাগরি:\n" + Object.entries(CATS).map(([k, v]) => `• news ${k} → ${v[0]}`).join("\n") +
        "\n\n🗞 পত্রিকা:\n" + Object.entries(PAPERS).map(([k, v]) => `• news ${k} → ${v[0]}`).join("\n") +
        "\n\n• news → সব পত্রিকার সর্বশেষ\n• news search <শব্দ>\n• news auto on/off"
      );
    }

    if (a0 === "auto") {
      const admins = ((global.GoatBot && global.GoatBot.config && global.GoatBot.config.adminBot) || []).map(String);
      if (!admins.includes(String(event.senderID))) return message.reply("⛔ শুধু বটের অ্যাডমিন অটো নিউজ চালু/বন্ধ করতে পারবে।");
      const auto = loadAuto();
      const on = (args[1] || "").toLowerCase();
      if (on === "on") {
        if (!auto.threads.includes(event.threadID)) auto.threads.push(event.threadID);
        saveAuto(auto);
        return message.reply("✅ অটো নিউজ চালু! প্রতি ৫ মিনিটে নতুন খবর এলে এই গ্রুপে লেখাসহ আসবে।");
      }
      if (on === "off") {
        auto.threads = auto.threads.filter(t => t !== event.threadID);
        saveAuto(auto);
        return message.reply("🛑 অটো নিউজ বন্ধ করা হলো।");
      }
      return message.reply("লেখো: news auto on  অথবা  news auto off");
    }

    try {
      let title, news;
      if (a0 === "top" || a0 === "all") {
        title = "সর্বশেষ খবর";
        news = await getAllPapers();
      } else if (a0 === "search" || a0 === "খুঁজো") {
        const q = args.slice(1).join(" ").trim();
        if (!q) return message.reply("🔎 লেখো: news search বন্যা");
        title = `🔎 ${q}`;
        news = await fetchRss(G(`/search?q=${encodeURIComponent(q)}`), "", 40);
      } else if (CATS[a0]) {
        title = CATS[a0][0];
        news = await fetchRss(CATS[a0][1], "", 40);
      } else if (PAPERS[a0]) {
        title = PAPERS[a0][0];
        news = await fetchRss(PAPERS[a0][1], PAPERS[a0][0], 40);
      } else {
        const q = args.join(" ");
        title = `🔎 ${q}`;
        news = await fetchRss(G(`/search?q=${encodeURIComponent(q)}`), "", 40);
      }

      news = dedupe(news);
      if (!news.length) return message.reply("❌ কোনো খবর পাওয়া যায়নি। অন্য সোর্স বা শব্দ দিয়ে চেষ্টা করো।");

      message.reply(render(title, news, 1), (err, info) => {
        if (err || !info) return;
        global.GoatBot.onReply.set(info.messageID, {
          commandName: "news", messageID: info.messageID,
          author: event.senderID, title, news, page: 1
        });
      });
    } catch (e) {
      message.reply("❌ এই সোর্স থেকে খবর আনা যায়নি। `news` লিখে সব পত্রিকার খবর দেখো।");
    }
  },

  onReply: async function ({ message, event, Reply }) {
    const body = (event.body || "").trim().toLowerCase();

    if (["next", "n", "more", "পরের"].includes(body)) {
      const total = Math.ceil(Reply.news.length / PER_PAGE);
      if (Reply.page >= total) return message.reply("📭 আর খবর নেই।");
      const page = Reply.page + 1;
      return message.reply(render(Reply.title, Reply.news, page), (err, info) => {
        if (err || !info) return;
        global.GoatBot.onReply.set(info.messageID, { ...Reply, messageID: info.messageID, page });
      });
    }

    const n = parseInt(body);
    const item = Reply.news[n - 1];
    if (!item) return message.reply(`⚠️ 1 থেকে ${Reply.news.length} এর মধ্যে নম্বর দাও, অথবা "next" লেখো।`);

    // "আনা হচ্ছে" মেসেজ — শেষে মুছে ফেলা হবে
    const wait = await message.reply("⏳ পুরো খবর আনা হচ্ছে...");
    const removeWait = async () => {
      try { if (wait && wait.messageID) await message.unsend(wait.messageID); } catch (e) {}
    };

    const text = await getFullText(item);
    const head = `📰 ${item.title}\n\n`;
    const foot = `\n\n🗞 ${item.source}${item.time ? " • " + ago(item.time) : ""}`;

    if (!text) {
      await removeWait();
      return message.reply(head + "⚠️ এই খবরের লেখা এখন আনা যায়নি। অন্য খবর বেছে নাও।" + foot);
    }

    const parts = splitText(text);
    for (let i = 0; i < parts.length; i++) {
      const tail = i === parts.length - 1 ? foot : `\n\n(${i + 1}/${parts.length})`;
      await message.reply((i === 0 ? head : "") + parts[i] + tail);
    }

    await removeWait();
  }
};
