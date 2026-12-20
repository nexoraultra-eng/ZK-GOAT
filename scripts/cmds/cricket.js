var axios = require("axios");

// ===== সেটিং =====
var CRICAPI_KEY = "81470bec-9bd4-4c2c-9efa-5c25abad40af"; // ঐচ্ছিক: cricapi.com এর ফ্রি key (ESPN ফেইল করলে ব্যাকআপ)
// =================

var VER = "8.0";
var UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
var H = {
  headers: {
    "User-Agent": UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: "https://www.espncricinfo.com/",
    Origin: "https://www.espncricinfo.com"
  },
  timeout: 15000
};
var ESPN_URL = "https://hs-consumer-api.espncricinfo.com/v1/pages/matches/current?lang=en&latest=true";

function mapEspn(data) {
  var list = (data && (data.matches || (data.content && data.content.matches))) || [];
  return list.map(function (m) {
    return {
      id: String(m.objectId || m.id || m.slug),
      src: "espn",
      sid: (m.series && (m.series.objectId || m.series.id)) || null,
      series: (m.series && (m.series.longName || m.series.name)) || "",
      format: m.format || "",
      state: String(m.state || "").toUpperCase(),
      status: m.statusText || m.status || "",
      time: Date.parse(m.startTime || m.startDate || "") || null,
      venue: (m.ground && m.ground.name) || "",
      teams: (m.teams || []).map(function (t) {
        return {
          name: (t.team && (t.team.longName || t.team.name)) || "?",
          score: t.score || "",
          info: t.scoreInfo || ""
        };
      })
    };
  });
}

async function fromEspn() {
  var r = await axios.get(ESPN_URL, H);
  return mapEspn(r.data);
}

// ESPN সরাসরি 403 দিলে পাবলিক প্রক্সি দিয়ে চেষ্টা
async function fromEspnProxy() {
  var r = await axios.get("https://api.allorigins.win/raw?url=" + encodeURIComponent(ESPN_URL), { timeout: 20000 });
  var d = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
  return mapEspn(d);
}

// ===== Cricbuzz: পুরো বিশ্বের লাইভ + আসন্ন + শেষ ম্যাচ =====
var CB_BASE = "https://www.cricbuzz.com/cricket-match/";
var CB_PAGES = ["live-scores", "live-scores/upcoming-matches", "live-scores/recent-matches"];

function cbState(status, hasScore) {
  if (/\bwon\b|\bcomplete\b|\bdrawn\b|\btied\b|no result|abandon|cancelled/i.test(status)) return "POST";
  if (/starts?\b.*\b(at|in)\b|yet to begin|preview|upcoming|scheduled|^today|^tomorrow/i.test(status)) return "PRE";
  if (hasScore || /opt to|need|trail|lead|stumps|lunch|tea\b|innings break|rain|delay|toss|session|day \d/i.test(status)) return "LIVE";
  return "PRE";
}

function braceEnd(str, i) {
  var d = 0, inS = false, esc = false;
  for (var k = i; k < str.length; k++) {
    var ch = str[k];
    if (inS) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inS = false; continue; }
    if (ch === '"') { inS = true; continue; }
    if (ch === "{") d++;
    else if (ch === "}") { d--; if (d === 0) return k; }
  }
  return -1;
}

function cbInn(sc) {
  if (!sc) return { score: "", info: "" };
  var parts = [], lastO = "";
  Object.keys(sc).filter(function (k) { return /^inngs/i.test(k); }).sort().forEach(function (k) {
    var x = sc[k];
    if (!x) return;
    parts.push(num(x.runs) + (x.wickets !== undefined && Number(x.wickets) < 10 ? "/" + x.wickets : "") + (x.isDeclared ? " d" : ""));
    lastO = x.overs;
  });
  return { score: parts.join(" & "), info: lastO !== "" && lastO !== undefined ? lastO + " ov" : "" };
}

function cbMap(mi, ms) {
  var t1 = mi.team1 || {}, t2 = mi.team2 || {};
  var s1 = cbInn(ms && ms.team1Score), s2 = cbInn(ms && ms.team2Score);
  var st = String(mi.state || "").toLowerCase();
  var state = /abandon|no result|cancel|complete/.test(st) ? "POST" : /upcoming|preview|scheduled/.test(st) ? "PRE" : "LIVE";
  var v = mi.venueInfo || {};
  return {
    src: "cricbuzz", id: String(mi.matchId),
    series: (mi.seriesName || "") + (mi.matchDesc ? ", " + mi.matchDesc : ""),
    format: mi.matchFormat || "", state: state, status: mi.status || mi.stateTitle || "",
    time: Number(mi.startDate) || null,
    venue: [v.ground, v.city].filter(Boolean).join(", "),
    teams: [
      { name: t1.teamName || t1.teamSName || "?", score: s1.score, info: s1.info },
      { name: t2.teamName || t2.teamSName || "?", score: s2.score, info: s2.info }
    ]
  };
}

// পেজের ভেতরের JSON (matchInfo + matchScore) বের করা
function cbFromJson(html) {
  var src = html.replace(/\\"/g, '"');
  var out = [], seen = {}, key = '"matchInfo":{', pos = 0;
  while ((pos = src.indexOf(key, pos)) >= 0) {
    var st = pos + key.length - 1, en = braceEnd(src, st);
    if (en < 0) { pos += key.length; continue; }
    var mi = null, ms = null;
    try { mi = JSON.parse(src.slice(st, en + 1)); } catch (e) {}
    var tag = ',"matchScore":';
    if (mi && src.substr(en + 1, tag.length) === tag) {
      var s2 = en + 1 + tag.length, e2 = braceEnd(src, s2);
      if (e2 > 0) { try { ms = JSON.parse(src.slice(s2, e2 + 1)); } catch (e) {} }
    }
    pos = en;
    if (!mi || !mi.matchId || seen[mi.matchId]) continue;
    seen[mi.matchId] = 1;
    out.push(cbMap(mi, ms));
  }
  return out;
}

// JSON না পেলে: পেজের লেখা লাইন ধরে (সিরিজ → ম্যাচ → দুই টিম + স্কোর → স্ট্যাটাস)
function cbFromText(html) {
  var ids = [], im, re = /\/live-cricket-scores\/(\d+)\//g;
  while ((im = re.exec(html))) if (ids.indexOf(im[1]) < 0) ids.push(im[1]);
  var txt = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?(?:div|p|li|a|span|h\d|section|article|tr|td|br)[^>]*>/gi, "\n").replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ");
  var L = txt.split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
  var isSc = function (x) { return /^\d[\d\s\-\/&().d]*$/.test(x); };
  var isHead = function (x) { return /^[A-Z0-9 .&'’:\-–\/]{6,}$/.test(x) && /[A-Z]{3}/.test(x) && x.indexOf(" • ") < 0; };
  var out = [], series = "";
  for (var i = 0; i < L.length; i++) {
    var ln = L[i];
    if (isHead(ln)) { series = ln; continue; }
    if (ln.indexOf(" • ") < 0) continue;
    var j = i + 1, t1 = L[j++], s1 = "", t2, s2 = "", status = "";
    if (L[j] && isSc(L[j])) s1 = L[j++];
    t2 = L[j++];
    if (L[j] && isSc(L[j])) s2 = L[j++];
    if (L[j] && L[j].indexOf(" • ") < 0 && !isHead(L[j])) status = L[j];
    if (!t1 || !t2) continue;
    var ov = function (sc) { var m = /\(([\d.]+)\)\s*$/.exec(sc); return m ? m[1] + " ov" : ""; };
    out.push({
      src: "cricbuzz", id: "", series: (series ? series + ", " : "") + ln.split(" • ")[0],
      format: "", state: cbState(status, !!(s1 || s2)), status: status, time: null, venue: ln.split(" • ")[1] || "",
      teams: [
        { name: t1, score: s1.replace(/\s*\([\d.]+\)\s*$/, "").replace(/-(\d+)/g, "/$1"), info: ov(s1) },
        { name: t2, score: s2.replace(/\s*\([\d.]+\)\s*$/, "").replace(/-(\d+)/g, "/$1"), info: ov(s2) }
      ]
    });
    i = j - 1;
  }
  if (ids.length === out.length) out.forEach(function (m, k) { m.id = ids[k]; });
  else out.forEach(function (m, k) { m.id = "t" + k + m.teams[0].name.replace(/\W/g, "") + m.teams[1].name.replace(/\W/g, ""); });
  return out;
}

// সবশেষ ভরসা: শুধু ম্যাচের নাম
function cbFromTitles(html) {
  var out = [], seen = {}, m, re = /<a\s([^>]*)>([\s\S]*?)<\/a>/g;
  while ((m = re.exec(html))) {
    var idm = /href="\/live-cricket-scores\/(\d+)\//.exec(m[1]);
    if (!idm || seen[idm[1]]) continue;
    var lines = m[2].replace(/<[^>]+>/g, "|").split("|").map(function (x) { return x.replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim(); }).filter(Boolean);
    if (!lines.length) continue;
    seen[idm[1]] = 1;
    var tm = /title="([^"]*)"/.exec(m[1]);
    var txt = lines.join(" ") + " " + (tm ? tm[1] : "");
    out.push({ src: "cricbuzz", id: idm[1], series: tm ? tm[1] : "", format: "", state: cbState(txt, false), status: "", venue: "", teams: [], raw: lines.join("\n") });
  }
  return out;
}

async function fromCricbuzz() {
  var lastErr = null;
  var pages = await Promise.all(CB_PAGES.map(function (p) {
    return axios.get(CB_BASE + p, { headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" }, timeout: 20000 })
      .then(function (r) { return String(r.data); })
      .catch(function (e) { lastErr = e; return null; });
  }));
  if (!pages.some(Boolean)) throw lastErr || new Error("Cricbuzz পেজ আসেনি");
  var all = [], seen = {};
  pages.forEach(function (html) {
    if (!html) return;
    var list = cbFromJson(html);
    if (!list.length) list = cbFromText(html);
    if (!list.length) list = cbFromTitles(html);
    list.forEach(function (m) {
      var k = m.id || m.series;
      if (seen[k]) return;
      seen[k] = 1;
      all.push(m);
    });
  });
  return all;
}

async function fromCricApi() {
  if (!CRICAPI_KEY) throw new Error("no key");
  var r = await axios.get("https://api.cricapi.com/v1/currentMatches?apikey=" + CRICAPI_KEY + "&offset=0", H);
  return ((r.data && r.data.data) || []).map(function (m) {
    return {
      id: String(m.id),
      src: "cricapi",
      series: m.name || "",
      format: m.matchType || "",
      state: m.matchEnded ? "POST" : m.matchStarted ? "LIVE" : "PRE",
      status: m.status || "",
      time: Date.parse(m.dateTimeGMT ? (/Z|\+/.test(m.dateTimeGMT) ? m.dateTimeGMT : m.dateTimeGMT + "Z") : "") || null,
      venue: m.venue || "",
      teams: (m.teams || []).map(function (n) {
        var s = (m.score || []).find(function (x) { return String(x.inning || "").toLowerCase().indexOf(n.toLowerCase()) >= 0; });
        return { name: n, score: s ? s.r + "/" + s.w : "", info: s ? s.o + " ov" : "" };
      })
    };
  });
}

async function getMatches(opts) {
  var errs = [];
  var fns = [fromCricbuzz, fromEspn, fromEspnProxy].concat(CRICAPI_KEY ? [fromCricApi] : []);
  if (opts && opts.poll) {
    fns = [fromCricbuzz, fromEspn, fromEspnProxy];
    // CricAPI ফ্রি কোটা বাঁচাতে ২০ মিনিটে একবার
    if (CRICAPI_KEY && Date.now() - (global.__cricApiTs || 0) > 1200000) fns.push(async function fromCricApiPoll() { global.__cricApiTs = Date.now(); return fromCricApi(); });
  }
  for (var i = 0; i < fns.length; i++) {
    try {
      var l = await fns[i]();
      if (opts && opts.poll && l.length && l.every(function (m) { return !(m.teams || []).length; })) {
        errs.push(fns[i].name + ": স্কোর নেই");
        continue;
      }
      if (l.length) return { list: l, errs: errs, src: fns[i].name };
      errs.push(fns[i].name + ": empty");
    } catch (e) {
      errs.push(fns[i].name + ": " + ((e.response && e.response.status) || e.message));
    }
  }
  return { list: [], errs: errs };
}

var fs = require("fs");
var path = require("path");
var LIVE_FILE = path.join(__dirname, "cricket_live.json");
var POLL_SEC = 120; // কত সেকেন্ড পরপর স্কোর চেক করবে
var lastSig = {};

function loadLive() { try { return JSON.parse(fs.readFileSync(LIVE_FILE, "utf8")); } catch (e) { return {}; } }
function saveLive(d) { try { fs.writeFileSync(LIVE_FILE, JSON.stringify(d)); } catch (e) {} }
function matchSig(m) {
  return m.state + "|" + (m.raw || m.teams.map(function (t) { return t.score + t.info; }).join(",")) + "|" + m.status;
}
function matchText(m) { return (m.series + " " + (m.raw || "") + " " + m.teams.map(function (t) { return t.name; }).join(" ")).toLowerCase(); }

async function canToggle(event, threadsData) {
  var admins = ((global.GoatBot && global.GoatBot.config && global.GoatBot.config.adminBot) || []).map(String);
  if (admins.indexOf(String(event.senderID)) >= 0) return true;
  try {
    var t = await threadsData.get(event.threadID);
    return (t.adminIDs || []).map(String).indexOf(String(event.senderID)) >= 0;
  } catch (e) { return false; }
}

function matchName(m) {
  var n = (m.teams || []).map(function (t) { return t.name; }).filter(Boolean).join(" vs ");
  return n || String(m.series || "Match").split(",")[0];
}

async function pollOnce(api) {
  var subs = loadLive();
  var ids = Object.keys(subs);
  if (!ids.length) return;
  var r = await getMatches({ poll: true });
  if (!r.list.length) return r;
  var dirty = false;
  for (var i = 0; i < ids.length; i++) {
    var tid = ids[i];
    var sub = subs[tid] || {};
    var follow = sub.matches || [];
    var fids = follow.map(function (x) { return String(x.id); });
    var filt = String(sub.filter || "").toLowerCase();
    if (!fids.length && !filt) continue; // কিছু ফলো করা নেই → কোনো আপডেট নয়
    var isMine = function (m) { return fids.indexOf(String(m.id)) >= 0 || (filt && matchText(m).indexOf(filt) >= 0); };

    var ms = r.list.filter(function (m) { return (m.state === "LIVE" || m.state === "POST") && isMine(m); }).slice(0, 5);
    for (var j = 0; j < ms.length; j++) {
      var m = ms[j];
      var followed = fids.indexOf(String(m.id)) >= 0;
      var key = tid + "|" + m.id;
      var sg = matchSig(m);
      if (lastSig[key] === sg) continue;
      var first = lastSig[key] === undefined;
      lastSig[key] = sg;
      if (m.state === "POST" && first && !followed) continue; // পুরনো শেষ ম্যাচ আবার পাঠাবে না
      try {
        if (m.state === "POST") {
          await api.sendMessage("ম্যাচ শেষ\n\n" + block(m, false), tid);
        } else {
          var lt = await liveText(m, false, true);
          if (lt) await api.sendMessage("লাইভ আপডেট\n\n" + lt, tid);
        }
      } catch (e) {}
      if (m.state === "POST" && followed) { // শেষ হলে ফলো নিজে থেকে বন্ধ
        sub.matches = (sub.matches || []).filter(function (x) { return String(x.id) !== String(m.id); });
        dirty = true;
      }
    }
    var soon = r.list.filter(function (m) {
      var d = m.time ? m.time - Date.now() : -1;
      return m.state === "PRE" && d > 0 && d < 30 * 60000 && isMine(m);
    }).slice(0, 5);
    for (var k = 0; k < soon.length; k++) {
      var pk = tid + "|" + soon[k].id + "|pre";
      if (lastSig[pk]) continue;
      lastSig[pk] = 1;
      try { await api.sendMessage("শীঘ্রই শুরু হচ্ছে\n\n" + block(soon[k], false), tid); } catch (e) {}
    }
  }
  if (dirty) {
    var cur = loadLive(); // মাঝখানে অন্য পরিবর্তন হলে মুছে না ফেলতে
    ids.forEach(function (t) { if (cur[t] && subs[t]) cur[t].matches = subs[t].matches; });
    saveLive(cur);
  }
  return r;
}

var CB_H = { headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", Referer: "https://www.cricbuzz.com/" }, timeout: 15000 };
var ESPN_MATCH = "https://hs-consumer-api.espncricinfo.com/v1/pages/match/";

function pname(p) {
  if (!p) return "?";
  var q = p.player || p;
  return q.battingName || q.longName || q.name || q.fullName || q.shortName || "?";
}
function num(x) { return x === undefined || x === null ? "" : x; }

// ===== Cricbuzz ম্যাচ-পেজ থেকে ব্যাটার/বোলার (API কাজ না করলে) =====
function cbObj(src, key) {
  var i = src.indexOf(key);
  if (i < 0) return null;
  var st = i + key.length - 1, en = braceEnd(src, st);
  if (en < 0) return null;
  try { return JSON.parse(src.slice(st, en + 1)); } catch (e) { return null; }
}

function cbTextLines(html) {
  var txt = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?(?:div|p|li|a|span|h\d|section|article|tr|td|th|br|b|strong)[^>]*>/gi, "\n").replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ");
  return txt.split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
}

// স্ক্রিনে দেখা টেবিল (Batter R B 4s 6s SR / Bowler O M R W ECO) লাইন ধরে পড়া
function cbTextDetail(html) {
  var L = cbTextLines(html);
  var isNum = function (x) { return /^\d+(\.\d+)?$/.test(x); };
  var iB = L.indexOf("Batter");
  if (iB < 0) return null;
  var j = iB + 1, bats = [], bowls = [];
  while (["R", "B", "4s", "6s", "SR"].indexOf(L[j]) >= 0) j++;
  while (j < L.length && L[j] !== "Bowler") {
    var name = L[j], star = /\*$/.test(name);
    if (L[j + 1] === "*") { star = true; j++; }
    var cells = L.slice(j + 1, j + 6);
    if (cells.length < 5 || !cells.every(isNum)) break;
    bats.push({ name: name.replace(/\s*\*$/, ""), star: star, c: cells });
    j += 6;
  }
  var iO = L.indexOf("Bowler", j);
  if (iO >= 0) {
    j = iO + 1;
    while (["O", "M", "R", "W", "ECO"].indexOf(L[j]) >= 0) j++;
    while (j < L.length) {
      var bn = L[j], bstar = /\*$/.test(bn);
      if (L[j + 1] === "*") { bstar = true; j++; }
      var bc = L.slice(j + 1, j + 6);
      if (bc.length < 5 || !bc.every(isNum)) break;
      bowls.push({ name: bn.replace(/\s*\*$/, ""), star: bstar, c: bc });
      j += 6;
    }
  }
  if (!bats.length && !bowls.length) return null;
  var find = function (re) {
    for (var k = 0; k < L.length; k++) {
      var m = re.exec(L[k]);
      if (m && m[1]) return m[1].trim();
      if (m && L[k + 1]) return L[k + 1].trim();
    }
    return "";
  };
  var mi = { _text: true };
  var si = bats.findIndex(function (x) { return x.star; });
  if (si < 0) { mi._noStar = true; si = 0; }
  var b1 = bats[si], b2 = bats.filter(function (x, k) { return k !== si; })[0];
  var mkb = function (x) { return x ? { batName: x.name, batRuns: x.c[0], batBalls: x.c[1], batFours: x.c[2], batSixes: x.c[3], batStrikeRate: Number(x.c[4]) } : null; };
  mi.batsmanStriker = mkb(b1);
  mi.batsmanNonStriker = mkb(b2);
  var wi = bowls.findIndex(function (x) { return x.star; });
  if (wi < 0) { mi._noStarBowl = true; wi = bowls.length - 1; }
  var w1 = bowls[wi], w2 = bowls.filter(function (x, k) { return k !== wi; })[0];
  var mkw = function (x) { return x ? { bowlName: x.name, bowlOvs: x.c[0], bowlMaidens: x.c[1], bowlRuns: x.c[2], bowlWkts: x.c[3], bowlEcon: Number(x.c[4]) } : null; };
  mi.bowlerStriker = mkw(w1);
  mi.bowlerNonStriker = mkw(w2);
  mi.currentRunRate = find(/^CRR\s*([\d.]+)?$/);
  mi.requiredRunRate = find(/^RRR\s*([\d.]+)?$/);
  mi.target = find(/^(?:TAR|Target)\s*(\d+)?$/);
  mi.partnerShip = find(/^P'?SHIP\s*(.+)?$/);
  return mi;
}

async function cbPageMini(id) {
  var r = await axios.get("https://www.cricbuzz.com/live-cricket-scores/" + id, { headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" }, timeout: 20000 });
  var html = String(r.data), src = html.replace(/\\"/g, '"');
  var mi = cbObj(src, '"miniscore":{');
  if (mi) {
    var fchk = { bats: [], bowls: [] };
    deepCollect(mi, "", fchk, 0);
    if (!fchk.bats.length && !fchk.bowls.length) {
      var tt = cbTextDetail(html);
      if (tt) ["batsmanStriker", "batsmanNonStriker", "bowlerStriker", "bowlerNonStriker", "_noStar", "_noStarBowl"].forEach(function (k) { if (tt[k] !== undefined) mi[k] = tt[k]; });
    }
    return { mi: mi, raw: mi, mh: cbObj(src, '"matchHeader":{') || {}, msd: mi.matchScoreDetails || cbObj(src, '"matchScoreDetails":{') || {} };
  }
  mi = {};
  ["batsmanStriker", "batsmanNonStriker", "bowlerStriker", "bowlerNonStriker"].forEach(function (k) {
    var o = cbObj(src, '"' + k + '":{');
    if (o) mi[k] = o;
  });
  if (mi.batsmanStriker || mi.bowlerStriker) {
    var g = function (re) { var m = re.exec(src); return m ? m[1] : ""; };
    mi.currentRunRate = g(/"currentRunRate":([\d.]+)/);
    mi.requiredRunRate = g(/"requiredRunRate":([\d.]+)/);
    mi.target = g(/"target":(\d+)/);
    mi.overs = g(/"overs":([\d.]+)/);
    mi.partnerShip = cbObj(src, '"partnerShip":{') || g(/"partnerShip":"([^"]*)"/);
    mi.lastWicket = g(/"lastWicket":"([^"]*)"/);
    return { mi: mi, mh: cbObj(src, '"matchHeader":{') || {}, msd: cbObj(src, '"matchScoreDetails":{') || {} };
  }
  var t = cbTextDetail(html);
  if (t) return { mi: t, mh: {}, msd: {} };
  throw new Error("পেজে ব্যাটার/বোলার টেবিল পাওয়া যায়নি");
}

function cbAllObj(src, key) {
  var out = [], pos = 0;
  while ((pos = src.indexOf(key, pos)) >= 0) {
    var st = pos + key.length - 1, en = braceEnd(src, st);
    if (en < 0) { pos += key.length; continue; }
    try { out.push(JSON.parse(src.slice(st, en + 1))); } catch (e) {}
    pos = en;
  }
  return out;
}

// স্কোরকার্ড পেজ: যারা ক্রিজে (batting) আর শেষ দুই বোলার
async function cbScoreMini(id) {
  var r = await axios.get("https://www.cricbuzz.com/live-cricket-scorecard/" + id, { headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" }, timeout: 20000 });
  var src = String(r.data).replace(/\\"/g, '"');
  var bats = cbAllObj(src, '"batTeamDetails":{'), bowls = cbAllObj(src, '"bowlTeamDetails":{');
  if (!bats.length) throw new Error("স্কোরকার্ড পেজে ডাটা নেই");
  var idx = bats.length - 1;
  for (var i = bats.length - 1; i >= 0; i--) {
    var vals = Object.keys(bats[i].batsmenData || {}).map(function (k) { return bats[i].batsmenData[k]; });
    if (vals.some(function (x) { return /batting/i.test(x.outDesc || ""); })) { idx = i; break; }
  }
  var bd = bats[idx].batsmenData || {};
  var all = Object.keys(bd).map(function (k) { return bd[k]; });
  var cur = all.filter(function (x) { return /batting/i.test(x.outDesc || ""); });
  if (!cur.length) cur = all.filter(function (x) { return /not out/i.test(x.outDesc || ""); });
  var wd = (bowls[idx] && bowls[idx].bowlersData) || {};
  var wl = Object.keys(wd).sort(function (a, b) { return parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, "")); }).map(function (k) { return wd[k]; });
  var mkb = function (x) { return x ? { batName: x.batName, batRuns: x.runs, batBalls: x.balls, batFours: x.fours, batSixes: x.sixes, batStrikeRate: x.strikeRate } : null; };
  var mkw = function (x) { return x ? { bowlName: x.bowlName, bowlOvs: x.overs, bowlMaidens: x.maidens, bowlRuns: x.runs, bowlWkts: x.wickets, bowlEcon: x.economy } : null; };
  var mi = { _noStar: true, _noStarBowl: true };
  mi.batsmanStriker = mkb(cur[0]);
  mi.batsmanNonStriker = mkb(cur[1]);
  mi.bowlerStriker = mkw(wl[wl.length - 1]);
  mi.bowlerNonStriker = mkw(wl[wl.length - 2]);
  if (!mi.batsmanStriker && !mi.bowlerStriker) throw new Error("স্কোরকার্ডে ক্রিজে কেউ নেই");
  return { mi: mi, mh: {}, msd: {} };
}

function deepCollect(node, key, out, depth) {
  if (!node || typeof node !== "object" || depth > 9) return;
  if (!Array.isArray(node)) {
    if (node.batName !== undefined && node.batRuns !== undefined) out.bats.push({ o: node, key: key });
    else if (node.bowlName !== undefined && (node.bowlOvs !== undefined || node.bowlWkts !== undefined)) out.bowls.push({ o: node, key: key });
  }
  Object.keys(node).forEach(function (k) { deepCollect(node[k], k, out, depth + 1); });
}

function pick(o, keys) {
  for (var i = 0; i < keys.length; i++) {
    var v = o[keys[i]];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return "";
}
function readBat(o) {
  if (!o || typeof o !== "object") return null;
  var name = pick(o, ["batName", "batsmanName", "name", "playerName", "fullName", "nickName"]);
  if (!name) return null;
  return { name: name, r: num(pick(o, ["batRuns", "runs", "r"])), b: num(pick(o, ["batBalls", "balls", "b"])), f: num(pick(o, ["batFours", "fours", "4s"])), s: num(pick(o, ["batSixes", "sixes", "6s"])), sr: num(pick(o, ["batStrikeRate", "strikeRate", "sr"])) };
}
function readBowl(o) {
  if (!o || typeof o !== "object") return null;
  var name = pick(o, ["bowlName", "bowlerName", "name", "playerName", "fullName", "nickName"]);
  if (!name) return null;
  return { name: name, o: num(pick(o, ["bowlOvs", "overs", "o"])), m: num(pick(o, ["bowlMaidens", "maidens", "m"])), r: num(pick(o, ["bowlRuns", "runs", "conceded", "r"])), w: num(pick(o, ["bowlWkts", "wickets", "w"])), eco: num(pick(o, ["bowlEcon", "economy", "eco"])) };
}

function cbApply(out, got) {
  var mi = got.mi, mh = got.mh || {}, msd = got.msd || {};
  [[mi.batsmanStriker, true], [mi.batsmanNonStriker, false]].forEach(function (p) {
    var b = readBat(p[0]);
    if (b) { b.on = p[1] && !mi._noStar; out.bats.push(b); }
  });
  [[mi.bowlerStriker, true], [mi.bowlerNonStriker, false]].forEach(function (p) {
    var b = readBowl(p[0]);
    if (b) { b.on = p[1] && !mi._noStarBowl; out.bowls.push(b); }
  });
  var ps = mi.partnerShip;
  if (ps) out.ps = typeof ps === "object" ? num(ps.runs) + " (" + num(ps.balls) + ")" : String(ps);
  if (mi.lastWicket) out.lw = String(mi.lastWicket);
  if (!out.bats.length || !out.bowls.length) {
    var f = { bats: [], bowls: [] };
    deepCollect(got.raw || mi, "", f, 0);
    var seenN = {};
    if (!out.bats.length) {
      f.bats.forEach(function (x) {
        var b = x.o;
        if (out.bats.length >= 2 || seenN[b.batName]) return;
        seenN[b.batName] = 1;
        out.bats.push({ name: b.batName, r: num(b.batRuns), b: num(b.batBalls), f: num(b.batFours), s: num(b.batSixes), sr: num(b.batStrikeRate), on: /striker/i.test(x.key) && !/non/i.test(x.key) && !mi._noStar });
      });
    }
    if (!out.bowls.length) {
      f.bowls.forEach(function (x) {
        var b = x.o;
        if (out.bowls.length >= 2 || seenN["B" + b.bowlName]) return;
        seenN["B" + b.bowlName] = 1;
        out.bowls.push({ name: b.bowlName, o: num(b.bowlOvs), m: num(b.bowlMaidens), r: num(b.bowlRuns), w: num(b.bowlWkts), eco: num(b.bowlEcon), on: /striker/i.test(x.key) && !/non/i.test(x.key) && !mi._noStarBowl });
      });
    }
  }
  var isl = msd.inningsScoreList || mi.inningsScoreList || [];
  var last = isl[isl.length - 1] || {};
  var t1 = mh.team1 && (mh.team1.shortName || mh.team1.name);
  var t2 = mh.team2 && (mh.team2.shortName || mh.team2.name);
  var cnt = isl.filter(function (x) { return x.batTeamName === last.batTeamName; }).length;
  var hasHead = mh.team1 || msd.customStatus || last.batTeamName;
  if (hasHead) {
    out.head = {
      title: (t1 && t2 ? t1 + " vs " + t2 : "") + (mh.matchDescription ? ", " + mh.matchDescription : ""),
      series: mh.seriesName || "",
      status: msd.customStatus || mh.status || mi.status || "",
      team: last.batTeamName || (mi.batTeam && mi.batTeam.teamName) || "",
      inn: /test/i.test(mh.matchFormat || msd.matchFormat || "") && cnt ? ord(cnt) + " inn" : "",
      score: last.score !== undefined ? last.score + "-" + num(last.wickets) : (mi.batTeam ? mi.batTeam.teamScore + "-" + mi.batTeam.teamWkts : ""),
      overs: last.overs !== undefined ? last.overs : num(mi.overs),
      crr: num(mi.currentRunRate), target: num(mi.target), rrr: num(mi.requiredRunRate)
    };
  } else {
    out.cbx = { crr: num(mi.currentRunRate), target: num(mi.target), rrr: num(mi.requiredRunRate) };
  }
}

// ব্যাটার, বোলার, পার্টনারশিপ, শেষ ওভারের বল — লাইভ ম্যাচের বিস্তারিত
async function fetchDetail(m) {
  var out = { bats: [], bowls: [], balls: [], over: "", ps: "", lw: "", extra: "" };
  if (m.src === "espn" && m.sid) {
    try {
      var r = await axios.get(ESPN_MATCH + "home?lang=en&seriesId=" + m.sid + "&matchId=" + m.id, H);
      var c = (r.data && r.data.content) || {};
      var lp = c.livePerformance || {};
      (lp.batsmen || []).forEach(function (b) {
        out.bats.push({ name: pname(b), pid: b.player && (b.player.objectId || b.player.id), r: num(b.runs), b: num(b.balls), f: num(b.fours), s: num(b.sixes), sr: num(b.strikerate || b.strikeRate), on: !!(b.isStriker || b.onStrike || b.isOnStrike || b.striker) });
      });
      (lp.bowlers || []).forEach(function (b) {
        out.bowls.push({ name: pname(b), pid: b.player && (b.player.objectId || b.player.id), o: num(b.overs), m: num(b.maidens), r: num(b.conceded), w: num(b.wickets), eco: num(b.economy || b.economyRate), on: !!(b.isCurrent || b.isBowling || b.onStrike) });
      });
      var p = lp.partnership || c.partnership;
      if (p && p.runs !== undefined) out.ps = p.runs + (p.balls !== undefined ? " (" + p.balls + ")" : "");
      var lw = lp.lastWicket || c.lastWicket;
      if (lw) out.lw = typeof lw === "string" ? lw : (lw.text || lw.description || "");
      var bc = (c.recentBallCommentary && c.recentBallCommentary.ballComments) || [];
      if (bc.length) {
        var ov = bc[0].over !== undefined ? bc[0].over : Math.floor(bc[0].oversActual || 0);
        var cur = [];
        for (var i = 0; i < bc.length; i++) {
          var x = bc[i];
          var xo = x.over !== undefined ? x.over : Math.floor(x.oversActual || 0);
          if (xo !== ov) break;
          cur.unshift(x.isWicket ? "W" : x.isSix ? "6" : x.isFour ? "4" : x.wides ? "wd" : x.noballs ? "nb" : String(x.totalRuns !== undefined ? x.totalRuns : x.runs !== undefined ? x.runs : "•"));
        }
        out.balls = cur;
        out.over = ov;
        var sp = bc[0].batsmanPlayerId, bp = bc[0].bowlerPlayerId;
        out.bats.forEach(function (x) { if (sp && String(x.pid) === String(sp)) x.on = true; });
        out.bowls.forEach(function (x) { if (bp && String(x.pid) === String(bp)) x.on = true; });
      }
    } catch (e) { out.err = "ESPN: " + ((e.response && e.response.status) || e.message); }
  } else if (m.src === "cricbuzz" && /^\d+$/.test(String(m.id))) {
    var got = null, why = [];
    if (Date.now() - (global.__cbApiBad || 0) > 600000) { // API ফেল করলে ১০ মিনিট আর চেষ্টা করবে না (দ্রুত উত্তরের জন্য)
      try {
        var rc = await axios.get("https://www.cricbuzz.com/api/cricket-match/commentary/" + m.id, CB_H);
        if (rc.data && typeof rc.data === "object" && rc.data.miniscore) {
          got = { mi: rc.data.miniscore, raw: rc.data, mh: rc.data.matchHeader || {}, msd: rc.data.miniscore.matchScoreDetails || rc.data.matchScoreDetails || {} };
        } else { why.push("API: JSON নয়"); global.__cbApiBad = Date.now(); }
      } catch (e) { why.push("API: " + ((e.response && e.response.status) || e.message)); global.__cbApiBad = Date.now(); }
    }
    if (!got) {
      try { got = await cbPageMini(m.id); } catch (e) { why.push("পেজ: " + ((e.response && e.response.status) || e.message)); }
    }
    if (got) cbApply(out, got);
    if (got && !out.bats.length && !out.bowls.length) {
      try { cbApply(out, await cbPageMini(m.id)); } catch (e) { why.push("পেজ: " + ((e.response && e.response.status) || e.message)); }
    }
    if (!out.bats.length && !out.bowls.length) {
      try { cbApply(out, await cbScoreMini(m.id)); } catch (e) { why.push("স্কোরকার্ড: " + ((e.response && e.response.status) || e.message)); }
    }
    if (!out.bats.length && !out.bowls.length) {
      out.err = "Cricbuzz: " + (why.join(" | ") || "ডাটায় ব্যাটার/বোলার নেই") + (got ? " | batsmanStriker=" + JSON.stringify(got.mi.batsmanStriker === undefined ? null : got.mi.batsmanStriker).slice(0, 200) : "");
    }
  } else if (m.src === "cricapi" && CRICAPI_KEY) {
    try {
      var r2 = await axios.get("https://api.cricapi.com/v1/match_scorecard?apikey=" + CRICAPI_KEY + "&id=" + m.id, H);
      var sc = (r2.data && r2.data.data && r2.data.data.scorecard) || [];
      var inn = sc[sc.length - 1];
      if (inn) {
        (inn.batting || []).filter(function (b) { return /not out|batting/i.test(b.dismissal || b["dismissal-text"] || ""); }).forEach(function (b) {
          out.bats.push({ name: pname(b.batsman), r: num(b.r), b: num(b.b), f: num(b["4s"]), s: num(b["6s"]), sr: num(b.sr) });
        });
        (inn.bowling || []).slice(-2).forEach(function (b) {
          out.bowls.push({ name: pname(b.bowler), o: num(b.o), m: num(b.m), r: num(b.r), w: num(b.w), eco: num(b.eco) });
        });
      }
    } catch (e) { out.err = "CricAPI: " + ((e.response && e.response.status) || e.message); }
  }
  return out;
}

function f2(x) { return typeof x === "number" ? x.toFixed(2) : x; }
function ord(n) { return n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th"); }

function headFromMatch(m) {
  var tm = m.teams || [], cur = null;
  for (var i = tm.length - 1; i >= 0; i--) if (tm[i].score) { cur = tm[i]; break; }
  var om = /(\d+(?:\.\d)?)\s*(?:\/\s*\d+(?:\.\d)?)?\s*ov/i.exec((cur && cur.info) || "");
  return {
    title: tm.map(function (t) { return t.name; }).join(" vs ") || m.series,
    series: m.series, status: m.status,
    team: cur ? cur.name : "", inn: "", score: cur ? String(cur.score).replace("/", "-") : "",
    overs: om ? om[1] : "", crr: cur ? runRate(cur) : "", target: "", rrr: ""
  };
}

// চলতি ওভারে অসম্পূর্ণ ওভার (যেমন 3.4) যে বোলারের, সে-ই এখন বল করছে
function markBowler(d) {
  if (d.bowls.some(function (x) { return x.on; })) return;
  var c = d.bowls.filter(function (x) { var f = String(x.o).split(".")[1]; return f && f !== "0"; });
  if (c.length === 1) c[0].on = true;
}

function bowlingTeam(h) {
  var p = String(h.title || "").split(/\s+vs\.?\s+/i);
  if (p.length < 2 || !h.team) return "";
  var a = p[0].trim(), b = p[1].split(",")[0].trim(), t = String(h.team).toLowerCase();
  var hit = function (x) { x = x.toLowerCase(); return x.indexOf(t) >= 0 || t.indexOf(x) >= 0; };
  if (hit(b) && !hit(a)) return a;
  if (hit(a) && !hit(b)) return b;
  return "";
}

// Cricbuzz লাইভ পেজের মতো কার্ড
function fmtCard(h, d) {
  var title = h.title || "Live Match", series = h.series || "";
  var t;
  if (series && series.toLowerCase().indexOf(title.toLowerCase()) === 0) t = series;
  else t = title + (series && series !== title ? "\n" + series : "");
  if (h.status) t += "\n" + h.status;
  if (h.team) t += "\n\n" + h.team + " — ব্যাটিং" + (h.inn ? " (" + h.inn + ")" : "");
  if (h.score) t += "\n" + h.score + (h.overs !== "" && h.overs !== undefined ? " (" + h.overs + ")" : "");
  var r = [];
  if (h.crr) r.push("CRR " + h.crr);
  if (h.rrr) r.push("RRR " + h.rrr);
  if (h.target) r.push("TAR " + h.target);
  if (r.length) t += "\n" + r.join("  ");
  if (d.ps) t += "\nP'SHIP " + d.ps;
  if (d.bats.length) {
    var anyOn = d.bats.some(function (x) { return x.on; });
    t += "\n\nব্যাটার (এখন ক্রিজে):\n" + d.bats.map(function (b) {
      var tag = b.on ? " (স্ট্রাইকে)" : anyOn ? " (নন-স্ট্রাইকে)" : "";
      return b.name + tag + " — " + b.r + " (" + b.b + "), 4s " + b.f + ", 6s " + b.s + ", SR " + f2(b.sr);
    }).join("\n");
  }
  if (d.bowls.length) {
    var bt = bowlingTeam(h);
    t += "\n\nবোলার" + (bt ? " (" + bt + " — বোলিং)" : "") + ":\n" + d.bowls.map(function (b) {
      return b.name + (b.on ? " (এখন বল করছে)" : "") + " — " + b.o + "-" + b.m + "-" + b.r + "-" + b.w + ", ECO " + f2(b.eco);
    }).join("\n");
  }
  return t;
}

async function liveText(m, withVenue, strict) {
  if (m.state !== "LIVE") return block(m, withVenue);
  var d = await fetchDetail(m);
  markBowler(d);
  if (d.bats.length || d.bowls.length || (d.head && (d.head.score || d.head.title))) {
    var hd = d.head || headFromMatch(m);
    if (d.cbx) { hd.crr = d.cbx.crr || hd.crr; hd.target = d.cbx.target || hd.target; hd.rrr = d.cbx.rrr || hd.rrr; }
    var card = fmtCard(hd, d);
    if (!d.bats.length && !d.bowls.length) card += "\n\nব্যাটার/বোলারের তথ্য পাওয়া যায়নি" + (d.err ? " (" + d.err + ")" : "");
    return card;
  }
  if (strict && !(m.teams || []).some(function (t) { return t.score; })) return "";
  return block(m, withVenue) + "\n\nব্যাটার/বোলারের তথ্য আনা যায়নি (" + (d.err || "সোর্স: " + m.src) + ")";
}

function runRate(team) {
  var rm = /^(\d+)/.exec(String(team.score || "").split("&").pop().trim());
  var om = /(\d+(?:\.\d)?)\s*(?:\/\s*\d+(?:\.\d)?)?\s*ov/i.exec(String(team.info || ""));
  if (!rm || !om) return "";
  var o = parseFloat(om[1]);
  var balls = Math.floor(o) * 6 + Math.round((o % 1) * 10);
  return balls > 0 ? (Number(rm[1]) / (balls / 6)).toFixed(2) : "";
}

var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtTime(ms) {
  var d = new Date(ms + 6 * 3600000); // বাংলাদেশ সময় (UTC+6)
  var h = d.getUTCHours();
  var mi = ("0" + d.getUTCMinutes()).slice(-2);
  return d.getUTCDate() + " " + MON[d.getUTCMonth()] + ", " + (h % 12 || 12) + ":" + mi + " " + (h >= 12 ? "PM" : "AM") + " (BD)";
}
function countdown(ms) {
  var mins = Math.floor((ms - Date.now()) / 60000);
  if (mins <= 0) return "শুরু হচ্ছে";
  if (mins < 60) return "আর " + mins + " মিনিট";
  var h = Math.floor(mins / 60);
  if (h < 24) return "আর " + h + " ঘণ্টা " + (mins % 60) + " মিনিট";
  return "আর " + Math.floor(h / 24) + " দিন";
}

function rawRows(raw) {
  var L = String(raw).split("\n").filter(Boolean);
  var status = "";
  if (L.length > 3) status = L.pop();
  var rows = [], row = [];
  var isSc = function (x) { return /^\(?\d/.test(x); };
  L.forEach(function (tk) {
    if (!isSc(tk) && row.some(isSc)) { rows.push(row); row = []; }
    row.push(tk);
  });
  if (row.length) rows.push(row);
  return rows.map(function (r) { return r.join(" "); }).join("\n") + (status ? "\n" + status : "");
}

function block(m, detail) {
  const icon = m.state === "LIVE" ? "LIVE" : m.state === "POST" ? "শেষ" : "আসন্ন";
  let t = `${icon}${m.format ? " • " + m.format : ""}\n`;
  if (m.series) t += `${m.series}\n`;
  if (m.time && (m.state === "PRE" || detail)) t += `${fmtTime(m.time)}${m.state === "PRE" ? " • " + countdown(m.time) : ""}\n`;
  if (m.raw) t += rawRows(m.raw) + "\n";
  for (const x of m.teams) t += `${x.name}  ${x.score}${x.info ? " (" + x.info + ")" : ""}${detail && runRate(x) ? "  RR " + runRate(x) : ""}\n`;
  if (m.status) t += `${m.status}\n`;
  if (detail && m.venue) t += `${m.venue}\n`;
  return t.trim();
}

var MODES = { live: "live", now: "live", upcoming: "next", next: "next", fixture: "next", fixtures: "next", schedule: "next", result: "result", results: "result", recent: "result", all: "all" };
var PS = 8; // এক পেজে কয়টা ম্যাচ

function byTime(asc) {
  return function (a, b) {
    var x = a.time || (asc ? 9e15 : 0), y = b.time || (asc ? 9e15 : 0);
    return asc ? x - y : y - x;
  };
}

function pickMatches(list, mode, filt) {
  var f = filt ? list.filter(function (m) { return matchText(m).indexOf(filt) >= 0; }) : list;
  var live = f.filter(function (m) { return m.state === "LIVE"; });
  var pre = f.filter(function (m) { return m.state === "PRE"; }).sort(byTime(true));
  var post = f.filter(function (m) { return m.state === "POST"; }).sort(byTime(false));
  if (mode === "next") return { items: pre, head: "আসন্ন ম্যাচ (বাংলাদেশ সময়)" };
  if (mode === "result") return { items: post, head: "সাম্প্রতিক ফলাফল" };
  if (mode === "all" || filt) return { items: live.concat(pre, post), head: "ক্রিকেট ম্যাচ" };
  if (live.length) return { items: live, head: "এখন লাইভ ম্যাচ" };
  return { items: pre, head: "এখন কোনো লাইভ ম্যাচ নেই\nআসন্ন ম্যাচ (বাংলাদেশ সময়)" };
}

function sendPage(message, commandName, items, page, head) {
  var from = page * PS, slice = items.slice(from, from + PS);
  var text = head + " [" + (from + 1) + "-" + (from + slice.length) + " / " + items.length + "]\n\n" +
    slice.map(function (m, i) { return (i + 1) + ". " + block(m); }).join("\n\n");
  text += "\n\nনম্বর (যেমন 2) → লাইভ কার্ড\nf2 → ওই ম্যাচের অটো আপডেট চালু (বন্ধ: u2)";
  if (from + PS < items.length) text += "\nmore লিখলে পরের পেজ (" + (items.length - from - PS) + "টি বাকি)";
  message.reply(text, function (err, info) {
    if (err) return;
    global.GoatBot.onReply.set(info.messageID, { commandName: commandName, messageID: info.messageID, ids: items.map(function (m) { return m.id; }), page: page, head: head });
  });
}

module.exports = {
  config: {
    name: "cricket",
    aliases: ["cric", "score"],
    version: VER,
    author: "Zihad",
    countDown: 5,
    role: 0,
    category: "sports",
    shortDescription: { en: "Live cricket score" },
    guide: { en: "{pn} | {pn} next [team] | {pn} result [team] | {pn} all | {pn} <team> | {pn} live on [team] | {pn} live off | {pn} test" }
  },

  onLoad: function ({ api }) {
    if (global.__cricTimer) clearInterval(global.__cricTimer);
    global.__cricTimer = setInterval(function () { pollOnce(api).catch(function () {}); }, POLL_SEC * 1000);
  },

  onStart: async function ({ message, args, event, commandName, api, threadsData }) {
    const q = args.join(" ").trim().toLowerCase();

    if (args[0] && args[0].toLowerCase() === "live") {
      const sub = (args[1] || "").toLowerCase();
      const subs = loadLive();
      const NO = "শুধু গ্রুপ অ্যাডমিন বা বট অ্যাডমিন লাইভ আপডেট চালু/বন্ধ করতে পারবে।";
      if (sub === "on") {
        if (!(await canToggle(event, threadsData))) return message.reply(NO);
        const filter = args.slice(2).join(" ").trim();
        if (filter) { // স্পষ্ট ফিল্টার দিলে (যেমন bangladesh) শুধু সেই টিমের ম্যাচ
          const cur0 = subs[event.threadID] || {};
          subs[event.threadID] = { matches: cur0.matches || [], filter: filter };
          saveLive(subs);
          await message.reply("লাইভ আপডেট চালু (" + filter + ")\nপ্রতি " + (POLL_SEC / 60) + " মিনিটে চেক করবে, স্কোর বদলালে জানাবে।");
          const pr = await pollOnce(api).catch(function () { return null; });
          if (pr && !pr.list.length) return message.reply("এখন স্কোরসহ কোনো সোর্স কাজ করছে না, তাই আপডেট আসবে না।");
          return;
        }
        // কিছু না লিখলে: সব ম্যাচ নয় — লিস্ট দেখিয়ে বেছে নিতে বলবে
        await message.reply("সব ম্যাচের আপডেট দেওয়া হয় না। নিচের লিস্টে যে ম্যাচের আপডেট চাও, তার নম্বরসহ f লিখে রিপ্লাই দাও (যেমন f2)।");
        args = [];
      } else if (sub === "off") {
        if (!(await canToggle(event, threadsData))) return message.reply(NO);
        const cur = subs[event.threadID];
        const n = parseInt(args[2]);
        if (n && cur && cur.matches && cur.matches[n - 1]) {
          const gone = cur.matches.splice(n - 1, 1)[0];
          saveLive(subs);
          return message.reply("ফলো বন্ধ: " + gone.name);
        }
        delete subs[event.threadID];
        saveLive(subs);
        return message.reply("সব লাইভ আপডেট বন্ধ।");
      } else {
        const cur = subs[event.threadID] || {};
        const fl = cur.matches || [];
        if (!fl.length && !cur.filter) {
          return message.reply("কোনো ম্যাচ ফলো করা নেই।\n\nলাইভ ম্যাচের লিস্ট থেকে f1, f2... লিখে রিপ্লাই দিলে ওই ম্যাচের আপডেট আসবে।\ncricket → লাইভ লিস্ট\ncricket next → আসন্ন ম্যাচ");
        }
        return message.reply(
          "ফলো করা ম্যাচ:\n" + (fl.length ? fl.map(function (x, i) { return (i + 1) + ". " + x.name; }).join("\n") : "(নেই)") +
          (cur.filter ? "\nফিল্টার: " + cur.filter : "") +
          "\n\ncricket live off 1 → ১ নম্বর বন্ধ\ncricket live off → সব বন্ধ"
        );
      }
    }

    if (args[0] && args[0].toLowerCase() === "debug") {
      const rr = await getMatches({ freeFirst: !CRICAPI_KEY });
      const mm = rr.list.find(function (x) { return x.state === "LIVE" && x.id; }) || rr.list[0];
      if (!mm) return message.reply("কোনো ম্যাচ পাওয়া যায়নি");
      const info = ["সোর্স: " + mm.src + " | id: " + mm.id];
      if (mm.src === "cricbuzz") {
        try {
          const a1 = await axios.get("https://www.cricbuzz.com/api/cricket-match/commentary/" + mm.id, CB_H);
          info.push("API: " + (typeof a1.data === "object" ? "JSON keys=" + Object.keys(a1.data).join(",") : "ওয়েবপেজ " + String(a1.data).length + " অক্ষর"));
        } catch (e) { info.push("API error: " + ((e.response && e.response.status) || e.message)); }
        try {
          const p = await axios.get("https://www.cricbuzz.com/live-cricket-scores/" + mm.id, { headers: { "User-Agent": UA, Accept: "text/html" }, timeout: 20000 });
          const h = String(p.data), sc = h.replace(/\\"/g, '"');
          info.push("পেজ: " + h.length + " অক্ষর | miniscore:" + (sc.indexOf('"miniscore"') >= 0) + " | batsmanStriker:" + (sc.indexOf('"batsmanStriker"') >= 0) + " | 'Batter' লেখা:" + (cbTextLines(h).indexOf("Batter") >= 0));
          const tl = cbTextLines(h), k = tl.indexOf("Batter");
          if (k >= 0) info.push("লাইন: " + tl.slice(k, k + 14).join(" / "));
          else info.push("শুরুর লাইন: " + tl.slice(0, 25).join(" / ").slice(0, 500));
        } catch (e) { info.push("পেজ error: " + ((e.response && e.response.status) || e.message)); }
      } else {
        try {
          const x = await axios.get(ESPN_MATCH + "home?lang=en&seriesId=" + mm.sid + "&matchId=" + mm.id, H);
          info.push("livePerformance: " + JSON.stringify((x.data && x.data.content && x.data.content.livePerformance) || {}).slice(0, 1000));
        } catch (e) { info.push("debug error: " + ((e.response && e.response.status) || e.message)); }
      }
      return message.reply(info.join("\n"));
    }

    if (q === "test") {
      const r = await getMatches();
      const cnt = function (st) { return r.list.filter(function (m) { return m.state === st; }).length; };
      return message.reply(`cricket.js v${VER}\nম্যাচ পাওয়া গেছে: ${r.list.length} (লাইভ ${cnt("LIVE")} • আসন্ন ${cnt("PRE")} • শেষ ${cnt("POST")})\nসোর্স: ${r.src || "কোনোটাই না"}\n${r.errs.join("\n") || "কোনো error নেই"}`);
    }

    const mode = MODES[(args[0] || "").toLowerCase()];
    const filt = (mode ? args.slice(1) : args).join(" ").trim().toLowerCase();

    const wait = await message.reply("স্কোর আনা হচ্ছে...");
    const { list, errs } = await getMatches({ freeFirst: !CRICAPI_KEY });
    try { await message.unsend(wait.messageID); } catch (e) {}

    if (!list.length) return message.reply(`এখন স্কোর পাওয়া যাচ্ছে না।\n${errs.join("\n")}`);

    const pk = pickMatches(list, mode, filt);
    if (!pk.items.length) return message.reply("কোনো ম্যাচ পাওয়া যায়নি।");
    sendPage(message, commandName, pk.items, 0, pk.head);
  },

  onReply: async function ({ message, event, Reply, commandName, api, threadsData }) {
    const body = String(event.body || "").trim().toLowerCase();
    const { list } = await getMatches({ freeFirst: !CRICAPI_KEY }); // নতুন করে আনে, তাই সবসময় লাইভ
    const byId = {};
    list.forEach(function (m) { byId[m.id] = m; });

    // f2 = ২ নম্বর ম্যাচের অটো আপডেট চালু, u2 = বন্ধ
    const fm = /^(?:f|follow|ফলো)\s*(\d+)$/i.exec(body);
    const um = /^(?:u|unf|unfollow)\s*(\d+)$/i.exec(body);
    if (fm || um) {
      if (!(await canToggle(event, threadsData))) return message.reply("শুধু গ্রুপ অ্যাডমিন বা বট অ্যাডমিন লাইভ আপডেট চালু/বন্ধ করতে পারবে।");
      const pos = parseInt((fm || um)[1]);
      const mm = byId[Reply.ids[Reply.page * PS + pos - 1]];
      if (!pos || pos > PS || !mm) return message.reply("এই নম্বরের ম্যাচ পাওয়া যায়নি।");
      const subs = loadLive();
      const sb = subs[event.threadID] || { matches: [], filter: "" };
      sb.matches = sb.matches || [];
      const had = sb.matches.some(function (x) { return String(x.id) === String(mm.id); });
      if (um) {
        sb.matches = sb.matches.filter(function (x) { return String(x.id) !== String(mm.id); });
        subs[event.threadID] = sb;
        saveLive(subs);
        return message.reply("ফলো বন্ধ: " + matchName(mm));
      }
      if (had) return message.reply("এই ম্যাচ আগে থেকেই ফলো করা আছে: " + matchName(mm));
      if (sb.matches.length >= 5) return message.reply("একসাথে সর্বোচ্চ ৫টা ম্যাচ ফলো করা যায়। আগে cricket live off <নম্বর> দিয়ে একটা বন্ধ করো।");
      sb.matches.push({ id: String(mm.id), name: matchName(mm) });
      subs[event.threadID] = sb;
      saveLive(subs);
      delete lastSig[event.threadID + "|" + mm.id];
      await message.reply("ফলো শুরু: " + matchName(mm) + "\n" + (mm.state === "PRE" ? "শুরু হওয়ার ৩০ মিনিট আগে জানাব, তারপর স্কোর বদলালে আপডেট দেব।" : "প্রতি " + (POLL_SEC / 60) + " মিনিটে চেক করবে, স্কোর বদলালে জানাবে।") + "\nবন্ধ: u" + pos + " লিখে রিপ্লাই দাও বা cricket live off");
      pollOnce(api).catch(function () {});
      return;
    }

    if (["more", "next", "আরো", "পরের"].indexOf(body) >= 0) {
      const items = Reply.ids.map(function (id) { return byId[id]; }).filter(Boolean);
      if ((Reply.page + 1) * PS >= items.length) return message.reply("আর কোনো ম্যাচ নেই।");
      return sendPage(message, commandName, items, Reply.page + 1, Reply.head);
    }

    const n = parseInt(body);
    if (!n || n < 1 || n > PS) return;
    const m = byId[Reply.ids[Reply.page * PS + n - 1]];
    if (!m) return message.reply("ম্যাচের তথ্য পাওয়া যায়নি।");
    try {
      message.reply(await liveText(m, true));
    } catch (e) {
      message.reply("বিস্তারিত আনা যায়নি: " + ((e.response && e.response.status) || e.message));
    }
  }
};
