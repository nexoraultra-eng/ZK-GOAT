"use strict";

/**
 * zkPackGroup.js — group / economy / anime / islamic / misc pack
 * Author : ZK Zihad
 *
 * 30 original commands. Simple minimal English replies
 * (simpleBox from ./zkBox.js). Missing/invalid args = usage
 * reply. Real failures throw; the wrapper onStart turns a
 * throw into a ❌ reaction only — never fake success.
 *
 * APIs (all free, NO keys, 8s timeout, deps.fetch injectable):
 *   animequote  https://api.animechan.io/v1/quotes/random
 *   animepic /
 *   waifu/neko  https://nekos.best/api/v2/<category>
 *               (waifu.pics fallback; live check
 *               2026-12-22: waifu.pics closes the socket,
 *               nekos.best answers with a real UA)
 *   tts         https://translate.google.com/translate_tts
 *   shortenurl  https://is.gd/create.php (fallback tinyurl.com)
 *   expandurl   HEAD/GET redirect follow (no service)
 *   barcodegen  https://bwipjs-api.metafloor.com (Code 128)
 * hadith/dua/islamicquote are small local lists; hijridate
 * uses Intl islamic calendar. No env keys needed.
 *
 * State:
 *   money/bank/inventory persist in usersData (money field +
 *     data.zkBank / data.zkInventory), same get/set pattern
 *     as balance.js/daily.js.
 *   group rules persist in threadsData data.rules (the same
 *     store rules.js uses, as an array of rule lines).
 *   cooldowns + tasbih counts are in-memory only and reset
 *     on restart.
 */

const fs = require("fs");
const path = require("path");
const { simpleBox } = require("./zkBox.js");

const TIMEOUT_MS = 8000;
const MAX_MENTIONS = 100;

const APIS = {
  animequote: "https://api.animechan.io/v1/quotes/random (free, no key)",
  waifuPics: "https://nekos.best/api/v2/<category>, fallback https://api.waifu.pics/sfw/<category> (free, no key)",
  tts: "https://translate.google.com/translate_tts (free, no key)",
  shortenurl: "https://is.gd/create.php, fallback https://tinyurl.com/api-create.php (free, no key)",
  expandurl: "direct HEAD/GET redirect follow (no service, no key)",
  barcodegen: "https://bwipjs-api.metafloor.com/?bcid=code128 (free, no key)",
  keys: "none"
};

// In-memory state (reset on restart): cooldowns + tasbih.
const cooldowns = new Map(); // `${cmd}:${uid}` -> last ms
const tasbihCounts = new Map(); // uid -> count
function resetState() {
  cooldowns.clear();
  tasbihCounts.clear();
}

// ---------- helpers ----------

function nowMs(deps) {
  const v = deps && typeof deps.now === "function" ? deps.now() : Date.now();
  const ms = v instanceof Date ? v.getTime() : Number(v);
  return Number.isFinite(ms) ? ms : Date.now();
}
function rand(deps) {
  const r = deps && typeof deps.random === "function" ? deps.random() : Math.random();
  return Math.min(0.999999, Math.max(0, Number(r) || 0));
}
function pick(deps, list) {
  return list[Math.floor(rand(deps) * list.length)];
}
function args(ctx) {
  return Array.isArray(ctx.args) ? ctx.args.map(String) : [];
}
function text(ctx) {
  return args(ctx).join(" ").trim();
}
function usage(ctx, line) {
  return ctx.message.reply(simpleBox("Usage", [line]));
}
function reply(ctx, title, lines) {
  return ctx.message.reply(simpleBox(title, Array.isArray(lines) ? lines : [lines]));
}
function money(n) {
  return `$${Math.floor(Number(n) || 0).toLocaleString("en-US")}`;
}
function parseAmount(raw) {
  if (raw == null) return null;
  const n = Number(String(raw).replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}
function isGroup(ctx) {
  return !ctx.event || ctx.event.isGroup !== false;
}
async function requireGroup(ctx, title) {
  if (isGroup(ctx)) return true;
  await reply(ctx, title, "Use this in a group.");
  return false;
}

// fetch with 8s timeout; deps.fetch injectable for tests.
async function doFetch(deps, url, opts = {}) {
  const fetchFn = (deps && deps.fetch) || globalThis.fetch;
  if (typeof fetchFn !== "function") throw new Error("fetch unavailable");
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) { try { controller.abort(); } catch (_) { /* noop */ } }
      reject(new Error("request timed out"));
    }, TIMEOUT_MS);
    if (timer.unref) timer.unref();
  });
  try {
    const res = await Promise.race([
      fetchFn(url, { ...opts, signal: controller ? controller.signal : undefined }),
      timeout
    ]);
    if (!res) throw new Error("empty response");
    return res;
  } finally {
    clearTimeout(timer);
  }
}
function ensureOk(res) {
  const status = Number(res.status) || 0;
  if (res.ok === false || status >= 400) throw new Error(`HTTP ${status || "error"}`);
  return res;
}
async function fetchJson(deps, url, opts) {
  const res = ensureOk(await doFetch(deps, url, opts));
  if (typeof res.json === "function") return res.json();
  return JSON.parse(await res.text());
}
async function fetchText(deps, url, opts) {
  const res = ensureOk(await doFetch(deps, url, opts));
  return String(await res.text()).trim();
}
async function fetchBuffer(deps, url, opts) {
  const res = ensureOk(await doFetch(deps, url, opts));
  if (typeof res.arrayBuffer === "function") return Buffer.from(await res.arrayBuffer());
  if (Buffer.isBuffer(res.body)) return res.body;
  throw new Error("no binary body");
}

function imageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 100) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.toString("ascii", 0, 3) === "GIF") return "gif";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}
function isMp3(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 100) return false;
  if (buf.toString("ascii", 0, 3) === "ID3") return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0; // MPEG frame sync
}

// Same attachment mechanism as zkAi.js: tmp file + read stream,
// removed after the reply resolves.
async function sendAttachment(ctx, buffer, ext, body) {
  const dir = path.join(__dirname, "..", "tmp");
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir,
    `zkgroup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`);
  try {
    fs.writeFileSync(tmpPath, buffer);
    const stream = fs.createReadStream(tmpPath);
    stream.on("error", () => { /* send failure surfaces via reply */ });
    return await ctx.message.reply({ body, attachment: stream });
  } finally {
    try { fs.unlinkSync(tmpPath); } catch (_) { /* already gone */ }
  }
}

// ---------- usersData (balance.js / daily.js pattern) ----------

async function getUser(ctx, uid) {
  const u = await ctx.usersData.get(uid);
  const user = u && typeof u === "object" ? u : {};
  return {
    raw: user,
    name: user.name || null,
    money: Math.floor(Number(user.money) || 0),
    exp: user.exp,
    data: user.data && typeof user.data === "object" ? user.data : {}
  };
}
async function saveUser(ctx, uid, user) {
  await ctx.usersData.set(uid, { money: user.money, exp: user.exp, data: user.data });
}
function bankOf(user) {
  return Math.floor(Number(user.data.zkBank) || 0);
}
function inventoryOf(user) {
  const inv = user.data.zkInventory;
  return inv && typeof inv === "object" && !Array.isArray(inv) ? inv : {};
}

function cooldownLeft(cmd, uid, waitMs, deps) {
  const key = `${cmd}:${uid}`;
  const last = cooldowns.get(key) || 0;
  if (!last) return 0;
  const left = waitMs - (nowMs(deps) - last);
  return left > 0 ? left : 0;
}
function stampCooldown(cmd, uid, deps) {
  cooldowns.set(`${cmd}:${uid}`, nowMs(deps));
}
function waitText(ms) {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.ceil(s / 60)}m`;
}

// ---------- group ----------

// api.getThreadInfo primary (participantIDs, adminIDs as ids or
// {id} objects, userInfo [{id,name}]); threadsData fallback.
async function threadInfo(ctx) {
  const threadID = ctx.event.threadID;
  let info = null;
  if (ctx.api && typeof ctx.api.getThreadInfo === "function")
    info = await ctx.api.getThreadInfo(threadID);
  else if (ctx.threadsData && typeof ctx.threadsData.get === "function") {
    const t = await ctx.threadsData.get(threadID);
    if (t) {
      info = {
        threadName: t.threadName,
        participantIDs: (t.members || []).filter((m) => m && m.inGroup).map((m) => String(m.userID)),
        adminIDs: t.adminIDs || [],
        userInfo: (t.members || []).map((m) => ({ id: String(m.userID), name: m.name }))
      };
    }
  }
  if (!info || typeof info !== "object") throw new Error("thread info unavailable");
  const participants = (Array.isArray(info.participantIDs) ? info.participantIDs : [])
    .map(String).filter(Boolean);
  const admins = (Array.isArray(info.adminIDs) ? info.adminIDs : [])
    .map((a) => String(a && typeof a === "object" ? a.id : a)).filter(Boolean);
  const names = {};
  for (const u of Array.isArray(info.userInfo) ? info.userInfo : [])
    if (u && u.id != null && u.name) names[String(u.id)] = String(u.name);
  return { threadName: info.threadName || null, participants, admins, names };
}

async function sendMentions(ctx, ids, names, header) {
  const botID = ctx.api && typeof ctx.api.getCurrentUserID === "function"
    ? String(ctx.api.getCurrentUserID()) : null;
  const list = [...new Set(ids.map(String))].filter((id) => id !== botID);
  if (!list.length) throw new Error("nobody to mention");
  const shown = list.slice(0, MAX_MENTIONS);
  const mentions = [];
  const lines = [];
  for (const id of shown) {
    const tag = `@${names[id] || "Member"}`;
    mentions.push({ id, tag });
    lines.push(tag);
  }
  let body = `${header}\n${lines.join("\n")}`;
  if (list.length > shown.length)
    body += `\n(first ${shown.length} of ${list.length} tagged)`;
  return ctx.message.reply({ body, mentions });
}

async function runTagall(ctx) {
  if (!(await requireGroup(ctx, "Tag All"))) return;
  const info = await threadInfo(ctx);
  const header = text(ctx) || "📢 Everyone";
  return sendMentions(ctx, info.participants, info.names, header);
}

async function runMentionadmins(ctx) {
  if (!(await requireGroup(ctx, "Mention Admins"))) return;
  const info = await threadInfo(ctx);
  if (!info.admins.length) return reply(ctx, "Mention Admins", "No group admins found.");
  const header = text(ctx) || "👑 Admins";
  return sendMentions(ctx, info.admins, info.names, header);
}

async function runMembercount(ctx) {
  if (!(await requireGroup(ctx, "Members"))) return;
  const info = await threadInfo(ctx);
  const count = info.participants.length || Object.keys(info.names).length;
  if (!count) throw new Error("member count unavailable");
  const lines = [`👥 Members: ${count}`];
  if (info.threadName) lines.unshift(`Group: ${info.threadName}`);
  return reply(ctx, "Members", lines);
}

async function runAdmincount(ctx) {
  if (!(await requireGroup(ctx, "Admins"))) return;
  const info = await threadInfo(ctx);
  const lines = [`👑 Admins: ${info.admins.length}`];
  for (const id of info.admins.slice(0, 20))
    lines.push(`• ${info.names[id] || id}`);
  return reply(ctx, "Admins", lines);
}

async function readRules(ctx) {
  const rules = await ctx.threadsData.get(ctx.event.threadID, "data.rules", []);
  if (Array.isArray(rules)) return rules.map(String).filter(Boolean);
  if (typeof rules === "string" && rules.trim()) return [rules.trim()];
  return [];
}

async function runGrouprules(ctx) {
  if (!(await requireGroup(ctx, "Group Rules"))) return;
  const rules = await readRules(ctx);
  if (!rules.length)
    return reply(ctx, "Group Rules", "No rules set yet. Admin: _setgrouprules <rule1>; <rule2>");
  return reply(ctx, "Group Rules", rules.map((r, i) => `${i + 1}. ${r}`));
}

async function runSetgrouprules(ctx) {
  if (!(await requireGroup(ctx, "Group Rules"))) return;
  if (Number(ctx.role) < 1)
    return reply(ctx, "Group Rules", "Only group admins can set rules.");
  const input = text(ctx);
  if (!input) return usage(ctx, "_setgrouprules <rule1>; <rule2>; ...");
  const rules = input.split(/[;\n]/).map((s) => s.trim().slice(0, 200)).filter(Boolean).slice(0, 20);
  if (!rules.length) return usage(ctx, "_setgrouprules <rule1>; <rule2>; ...");
  await ctx.threadsData.set(ctx.event.threadID, rules, "data.rules");
  return reply(ctx, "Group Rules", [`✅ Saved ${rules.length} rule(s).`,
    ...rules.map((r, i) => `${i + 1}. ${r}`)]);
}

// ---------- economy ----------

const JOBS = [
  "delivered food", "fixed a phone", "sold tea", "drove a rickshaw",
  "cleaned a shop", "helped a farmer", "repaired a bike", "tutored a student"
];

async function runWork(ctx, deps) {
  const uid = ctx.event.senderID;
  const left = cooldownLeft("work", uid, 30 * 60 * 1000, deps);
  if (left) return reply(ctx, "Work", `⏳ Rest a bit. Work again in ${waitText(left)}.`);
  const earn = 50 + Math.floor(rand(deps) * 151); // 50-200
  const user = await getUser(ctx, uid);
  user.money += earn;
  await saveUser(ctx, uid, user);
  stampCooldown("work", uid, deps);
  return reply(ctx, "Work", [`You ${pick(deps, JOBS)} and earned ${money(earn)}.`,
    `Balance: ${money(user.money)}`]);
}

async function runBeg(ctx, deps) {
  const uid = ctx.event.senderID;
  const left = cooldownLeft("beg", uid, 10 * 60 * 1000, deps);
  if (left) return reply(ctx, "Beg", `⏳ Wait ${waitText(left)} before begging again.`);
  const earn = 5 + Math.floor(rand(deps) * 46); // 5-50
  const user = await getUser(ctx, uid);
  user.money += earn;
  await saveUser(ctx, uid, user);
  stampCooldown("beg", uid, deps);
  return reply(ctx, "Beg", [`Someone gave you ${money(earn)}.`,
    `Balance: ${money(user.money)}`]);
}

async function runGamble(ctx, deps) {
  const amount = parseAmount(args(ctx)[0]);
  if (!amount || amount > 10000) return usage(ctx, "_gamble <amount 1-10000>");
  const uid = ctx.event.senderID;
  const user = await getUser(ctx, uid);
  if (amount > user.money)
    return reply(ctx, "Gamble", `Not enough money. Balance: ${money(user.money)}`);
  const win = rand(deps) < 0.45;
  user.money += win ? amount : -amount;
  await saveUser(ctx, uid, user);
  return reply(ctx, "Gamble", [win ? `🎉 You won ${money(amount)}!` : `💸 You lost ${money(amount)}.`,
    `Balance: ${money(user.money)}`]);
}

async function runBank(ctx) {
  const user = await getUser(ctx, ctx.event.senderID);
  const bank = bankOf(user);
  return reply(ctx, "Bank", [`👛 Wallet: ${money(user.money)}`,
    `🏦 Bank: ${money(bank)}`, `Total: ${money(user.money + bank)}`]);
}

async function moveBank(ctx, dir) {
  const title = dir > 0 ? "Deposit" : "Withdraw";
  const raw = (args(ctx)[0] || "").toLowerCase();
  if (!raw) return usage(ctx, dir > 0 ? "_deposit <amount|all>" : "_withdraw <amount|all>");
  const uid = ctx.event.senderID;
  const user = await getUser(ctx, uid);
  const bank = bankOf(user);
  const available = dir > 0 ? user.money : bank;
  const amount = raw === "all" ? available : parseAmount(raw);
  if (!amount) return usage(ctx, dir > 0 ? "_deposit <amount|all>" : "_withdraw <amount|all>");
  if (amount > available)
    return reply(ctx, title, dir > 0
      ? `Not enough in wallet. Wallet: ${money(user.money)}`
      : `Not enough in bank. Bank: ${money(bank)}`);
  user.money += dir > 0 ? -amount : amount;
  user.data.zkBank = bank + (dir > 0 ? amount : -amount);
  await saveUser(ctx, uid, user);
  return reply(ctx, title, [`✅ ${dir > 0 ? "Deposited" : "Withdrew"} ${money(amount)}.`,
    `👛 Wallet: ${money(user.money)}`, `🏦 Bank: ${money(user.data.zkBank)}`]);
}

async function runTransfermoney(ctx) {
  const list = args(ctx);
  const mentions = ctx.event.mentions && typeof ctx.event.mentions === "object"
    ? Object.keys(ctx.event.mentions) : [];
  let target = mentions[0] || null;
  let amount = null;
  for (const a of list) {
    const n = parseAmount(a);
    if (!target && /^\d{5,}$/.test(a)) target = a;
    else if (n && String(n) === a.replace(/[$,]/g, "")) amount = n;
  }
  if (!target || !amount || amount > 100000)
    return usage(ctx, "_transfermoney @user <amount>");
  const uid = String(ctx.event.senderID);
  if (String(target) === uid)
    return reply(ctx, "Transfer", "You cannot transfer money to yourself.");
  const sender = await getUser(ctx, uid);
  if (amount > sender.money)
    return reply(ctx, "Transfer", `Not enough money. Balance: ${money(sender.money)}`);
  const receiver = await getUser(ctx, target);
  sender.money -= amount;
  receiver.money += amount;
  await saveUser(ctx, uid, sender);
  await saveUser(ctx, target, receiver);
  const name = receiver.name
    || (mentions[0] && String(ctx.event.mentions[target]).replace("@", ""))
    || target;
  return reply(ctx, "Transfer", [`✅ Sent ${money(amount)} to ${name}.`,
    `Balance: ${money(sender.money)}`]);
}

async function runRichest(ctx) {
  if (!ctx.usersData || typeof ctx.usersData.getAll !== "function")
    throw new Error("usersData.getAll unavailable");
  const all = await ctx.usersData.getAll();
  const rows = (Array.isArray(all) ? all : [])
    .filter((u) => u && u.userID != null)
    .map((u) => ({
      name: u.name || String(u.userID),
      total: Math.floor(Number(u.money) || 0)
        + Math.floor(Number(u.data && u.data.zkBank) || 0)
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);
  if (!rows.length) return reply(ctx, "Richest", "No users yet.");
  return reply(ctx, "Richest", rows.map((r, i) => `${i + 1}. ${r.name} — ${money(r.total)}`));
}

// ---------- shop ----------

const SHOP_ITEMS = [
  { id: "apple", name: "Apple", price: 20 },
  { id: "bread", name: "Bread", price: 30 },
  { id: "coffee", name: "Coffee", price: 50 },
  { id: "notebook", name: "Notebook", price: 80 },
  { id: "headphones", name: "Headphones", price: 300 },
  { id: "bicycle", name: "Bicycle", price: 800 },
  { id: "laptop", name: "Laptop", price: 2500 },
  { id: "goldenwatch", name: "Golden Watch", price: 5000 }
];
function findItem(raw) {
  if (!raw) return null;
  const q = String(raw).toLowerCase().replace(/\s+/g, "");
  const byIndex = /^\d+$/.test(q) ? SHOP_ITEMS[Number(q) - 1] : null;
  return byIndex || SHOP_ITEMS.find((i) => i.id === q
    || i.name.toLowerCase().replace(/\s+/g, "") === q) || null;
}
function sellPrice(item) {
  return Math.floor(item.price * 0.6);
}

async function runShop(ctx) {
  return reply(ctx, "Shop", [
    ...SHOP_ITEMS.map((i, n) => `${n + 1}. ${i.name} — ${money(i.price)}`),
    "Buy: _buyitem <number|name> [qty]"
  ]);
}

function parseItemQty(ctx, cmd) {
  const list = args(ctx);
  if (!list.length) return null;
  let qty = 1;
  let itemWords = list;
  const last = list[list.length - 1];
  if (list.length > 1 && /^\d+$/.test(last)) {
    qty = Number(last);
    itemWords = list.slice(0, -1);
  }
  const item = findItem(itemWords.join(" "));
  if (!item || qty < 1 || qty > 100) return { error: `_${cmd} <number|name> [qty 1-100]` };
  return { item, qty };
}

async function runBuyitem(ctx) {
  const parsed = parseItemQty(ctx, "buyitem");
  if (!parsed || parsed.error) return usage(ctx, (parsed && parsed.error) || "_buyitem <number|name> [qty]");
  const { item, qty } = parsed;
  const cost = item.price * qty;
  const uid = ctx.event.senderID;
  const user = await getUser(ctx, uid);
  if (cost > user.money)
    return reply(ctx, "Shop", `Not enough money. Need ${money(cost)}, balance ${money(user.money)}.`);
  user.money -= cost;
  const inv = inventoryOf(user);
  inv[item.id] = (Math.floor(Number(inv[item.id]) || 0)) + qty;
  user.data.zkInventory = inv;
  await saveUser(ctx, uid, user);
  return reply(ctx, "Shop", [`✅ Bought ${item.name} x${qty} for ${money(cost)}.`,
    `Balance: ${money(user.money)}`]);
}

async function runInventory(ctx) {
  const user = await getUser(ctx, ctx.event.senderID);
  const inv = inventoryOf(user);
  const lines = SHOP_ITEMS
    .filter((i) => Number(inv[i.id]) > 0)
    .map((i) => `• ${i.name} x${Math.floor(Number(inv[i.id]))}`);
  if (!lines.length) return reply(ctx, "Inventory", "Empty. See _shop.");
  return reply(ctx, "Inventory", lines);
}

async function runSellitem(ctx) {
  const parsed = parseItemQty(ctx, "sellitem");
  if (!parsed || parsed.error) return usage(ctx, (parsed && parsed.error) || "_sellitem <number|name> [qty]");
  const { item, qty } = parsed;
  const uid = ctx.event.senderID;
  const user = await getUser(ctx, uid);
  const inv = inventoryOf(user);
  const have = Math.floor(Number(inv[item.id]) || 0);
  if (have < qty)
    return reply(ctx, "Shop", `You have ${have} x ${item.name}.`);
  const gain = sellPrice(item) * qty;
  inv[item.id] = have - qty;
  if (!inv[item.id]) delete inv[item.id];
  user.data.zkInventory = inv;
  user.money += gain;
  await saveUser(ctx, uid, user);
  return reply(ctx, "Shop", [`✅ Sold ${item.name} x${qty} for ${money(gain)}.`,
    `Balance: ${money(user.money)}`]);
}

// ---------- anime ----------

async function runAnimequote(ctx, deps) {
  const data = await fetchJson(deps, "https://api.animechan.io/v1/quotes/random");
  const d = data && data.data && typeof data.data === "object" ? data.data : data;
  const quote = d && (d.content || d.quote);
  if (!quote || !String(quote).trim()) throw new Error("bad anime quote response");
  const character = (d.character && (d.character.name || d.character)) || "Unknown";
  const anime = (d.anime && (d.anime.name || d.anime)) || "Unknown anime";
  return reply(ctx, "Anime Quote", [`"${String(quote).trim()}"`, `— ${character} (${anime})`]);
}

const ANIME_CATEGORIES = ["waifu", "neko", "shinobu", "megumin", "awoo", "hug", "pat", "smile", "wave", "wink"];
// nekos.best has no shinobu/megumin/awoo route; map those
// categories to its closest picture route. waifu.pics
// (fallback) keeps the original category names.
const NEKOS_BEST_CATEGORY = { shinobu: "kitsune", megumin: "waifu", awoo: "kitsune" };
const ANIME_UA = { "User-Agent": "ZKBot/3.4.5 (Messenger bot; by ZK Zihad)" };

async function fetchAnimeImageUrl(deps, category) {
  const routes = [
    {
      url: `https://nekos.best/api/v2/${NEKOS_BEST_CATEGORY[category] || category}`,
      pick: (data) => data && data.results && data.results[0] && data.results[0].url
    },
    {
      url: `https://api.waifu.pics/sfw/${category}`,
      pick: (data) => data && data.url
    }
  ];
  let lastErr;
  for (const route of routes) {
    try {
      const data = await fetchJson(deps, route.url, { headers: ANIME_UA });
      const url = route.pick(data);
      if (!url || !/^https:\/\//.test(String(url)))
        throw new Error("bad image response");
      return String(url);
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error("bad image response");
}

async function runWaifuPics(ctx, deps, category, title) {
  const url = await fetchAnimeImageUrl(deps, category);
  const buffer = await fetchBuffer(deps, url, { headers: ANIME_UA });
  const ext = imageExt(buffer);
  if (!ext) throw new Error("invalid image bytes");
  return sendAttachment(ctx, buffer, ext, title);
}
async function runAnimepic(ctx, deps) {
  const cat = (args(ctx)[0] || "shinobu").toLowerCase();
  if (!ANIME_CATEGORIES.includes(cat))
    return usage(ctx, `_animepic [${ANIME_CATEGORIES.join("|")}]`);
  return runWaifuPics(ctx, deps, cat, `🌸 Anime (${cat})`);
}

// ---------- islamic (local lists, no fabricated attribution) ----------

const HADITHS = [
  { text: "Actions are but by intentions, and every person shall have only that which he intended.", source: "Sahih al-Bukhari 1" },
  { text: "None of you truly believes until he loves for his brother what he loves for himself.", source: "Sahih al-Bukhari 13" },
  { text: "Make things easy and do not make them difficult; give glad tidings and do not repel people.", source: "Sahih al-Bukhari 69" },
  { text: "The best among you are those who learn the Qur'an and teach it.", source: "Sahih al-Bukhari 5027" },
  { text: "Purity is half of faith, and Alhamdulillah fills the scale.", source: "Sahih Muslim 223" },
  { text: "The most beloved deeds to Allah are those done most consistently, even if small.", source: "Sahih al-Bukhari 6464" }
];
const DUAS = [
  "O Allah, grant us good in this world and good in the Hereafter, and shield us from the punishment of the Fire. (Qur'an 2:201)",
  "O Allah, forgive me, have mercy on me, guide me, and provide for me.",
  "O Allah, I ask You for beneficial knowledge, pure provision, and accepted deeds.",
  "O Allah, help me to remember You, thank You, and worship You well.",
  "O Allah, grant my parents mercy, health, and a long life in Your obedience.",
  "O Allah, make the Qur'an the spring of my heart and the light of my chest."
];
const ISLAMIC_REMINDERS = [
  "Patience and prayer bring strength in hard times.",
  "A small good deed done every day is better than a big one done once.",
  "Speak good words, or stay silent.",
  "Gratitude turns what you have into enough.",
  "Cleanliness, honesty, and kindness are part of faith in daily life.",
  "Do not delay a good deed you can do today."
];

function localPick(ctx, deps, list, title, cmd, format) {
  const raw = args(ctx)[0];
  if (raw != null) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > list.length)
      return usage(ctx, `_${cmd} [1-${list.length}]`);
    return reply(ctx, title, format(list[n - 1]));
  }
  return reply(ctx, title, format(pick(deps, list)));
}
async function runHadith(ctx, deps) {
  return localPick(ctx, deps, HADITHS, "Hadith", "hadith", (h) => [`"${h.text}"`, `— ${h.source}`]);
}
async function runDua(ctx, deps) {
  return localPick(ctx, deps, DUAS, "Dua", "dua", (d) => [`🤲 ${d}`]);
}
async function runIslamicquote(ctx, deps) {
  return localPick(ctx, deps, ISLAMIC_REMINDERS, "Islamic Reminder", "islamicquote", (q) => [`🌙 ${q}`]);
}

const TASBIH_PHRASES = ["SubhanAllah", "Alhamdulillah", "Allahu Akbar"];
async function runTasbih(ctx) {
  const uid = String(ctx.event.senderID);
  const raw = (args(ctx)[0] || "").toLowerCase();
  if (raw === "reset") {
    tasbihCounts.set(uid, 0);
    return reply(ctx, "Tasbih", "🔄 Counter reset to 0.");
  }
  let add = 1;
  if (raw === "show") add = 0;
  else if (raw) {
    add = Number(raw);
    if (!Number.isInteger(add) || add < 1 || add > 1000)
      return usage(ctx, "_tasbih [count|show|reset]");
  }
  const count = (tasbihCounts.get(uid) || 0) + add;
  tasbihCounts.set(uid, count);
  const phrase = count > 0
    ? TASBIH_PHRASES[Math.floor((count - 1) / 33) % 3]
    : TASBIH_PHRASES[0];
  return reply(ctx, "Tasbih", [`📿 ${phrase}`, `Count: ${count}`]);
}

async function runZakatcalc(ctx) {
  const wealth = parseAmount(args(ctx)[0]);
  if (!wealth) return usage(ctx, "_zakatcalc <wealth> [nisab]");
  const nisab = args(ctx)[1] != null ? parseAmount(args(ctx)[1]) : null;
  if (args(ctx)[1] != null && !nisab) return usage(ctx, "_zakatcalc <wealth> [nisab]");
  if (nisab && wealth < nisab)
    return reply(ctx, "Zakat", [`Wealth: ${money(wealth)}`, `Nisab: ${money(nisab)}`,
      "Below nisab — no zakat due."]);
  const zakat = Math.round(wealth * 0.025);
  const lines = [`Wealth: ${money(wealth)}`];
  if (nisab) lines.push(`Nisab: ${money(nisab)}`);
  lines.push(`Zakat (2.5%): ${money(zakat)}`);
  if (!nisab) lines.push("Due only if wealth is at or above nisab.");
  return reply(ctx, "Zakat", lines);
}

async function runHijridate(ctx, deps) {
  const date = new Date(nowMs(deps));
  if (Number.isNaN(date.getTime())) throw new Error("bad date");
  const hijri = new Intl.DateTimeFormat("en-u-ca-islamic", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka"
  }).format(date);
  const gregorian = new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka"
  }).format(date);
  return reply(ctx, "Hijri Date", [`🌙 ${hijri}`, `📅 ${gregorian}`]);
}

// ---------- misc ----------

async function runTts(ctx, deps) {
  const list = args(ctx);
  let lang = "en";
  if (list[0] === "-l" || list[0] === "--lang") {
    lang = list[1] || "";
    list.splice(0, 2);
  }
  const input = list.join(" ").trim();
  if (!input || !/^[a-z]{2}(-[A-Za-z]{2})?$/.test(lang))
    return usage(ctx, "_tts [-l en] <text, max 200 chars>");
  if (input.length > 200)
    return reply(ctx, "TTS", "Text too long. Max 200 characters.");
  const url = "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob"
    + `&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(input)}`;
  const buffer = await fetchBuffer(deps, url, {
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  if (!isMp3(buffer)) throw new Error("invalid audio response");
  return sendAttachment(ctx, buffer, "mp3", `🔊 ${input.slice(0, 100)}`);
}

function validHttpUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch (_) {
    return null;
  }
}

async function runShortenurl(ctx, deps) {
  const target = validHttpUrl(args(ctx)[0]);
  if (!target) return usage(ctx, "_shortenurl <https://example.com/...>");
  const encoded = encodeURIComponent(target.href);
  const endpoints = [
    `https://is.gd/create.php?format=simple&url=${encoded}`,
    `https://tinyurl.com/api-create.php?url=${encoded}`
  ];
  let lastErr = null;
  for (const endpoint of endpoints) {
    try {
      const out = await fetchText(deps, endpoint);
      if (/^https?:\/\/\S+$/.test(out))
        return reply(ctx, "Short URL", [`🔗 ${out}`]);
      lastErr = new Error("bad shortener response");
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("shortener failed");
}

function headerValue(res, name) {
  const h = res && res.headers;
  if (!h) return null;
  if (typeof h.get === "function") return h.get(name);
  return h[name] || h[name.toLowerCase()] || null;
}

async function runExpandurl(ctx, deps) {
  const start = validHttpUrl(args(ctx)[0]);
  if (!start) return usage(ctx, "_expandurl <short-url>");
  let current = start.href;
  let redirected = false;
  for (let hop = 0; hop <= 5; hop++) {
    let res = await doFetch(deps, current, { method: "HEAD", redirect: "manual" });
    if (res.status === 405 || res.status === 501)
      res = await doFetch(deps, current, { method: "GET", redirect: "manual" });
    const location = headerValue(res, "location");
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href;
      redirected = true;
      continue;
    }
    // Once a redirect was followed, the destination IS the
    // answer — even if that page itself 404s (live check
    // 2026-12-22: is.gd -> example.com/long/path = 404).
    if (res.status >= 400 && !redirected) throw new Error(`HTTP ${res.status}`);
    return reply(ctx, "Expanded URL", [`🔗 ${current}`]);
  }
  throw new Error("too many redirects");
}

async function runBarcodegen(ctx, deps) {
  const input = text(ctx);
  if (!input || input.length > 80 || !/^[\x20-\x7e]+$/.test(input))
    return usage(ctx, "_barcodegen <text, max 80 ASCII chars>");
  const url = "https://bwipjs-api.metafloor.com/?bcid=code128&scale=3&includetext=true"
    + `&text=${encodeURIComponent(input)}`;
  const buffer = await fetchBuffer(deps, url);
  const ext = imageExt(buffer);
  if (!ext) throw new Error("invalid barcode image");
  return sendAttachment(ctx, buffer, ext, `🏷️ ${input}`);
}

// ---------- registry ----------

const registry = {
  tagall: { category: "box chat", countDown: 30, role: 0, description: "Tag all group members", guide: "{pn} [message] — tag everyone", run: runTagall },
  mentionadmins: { category: "box chat", countDown: 10, role: 0, description: "Mention group admins", guide: "{pn} [message] — mention admins", run: runMentionadmins },
  membercount: { category: "box chat", countDown: 5, role: 0, description: "Show group member count", guide: "{pn} — member count", run: runMembercount },
  admincount: { category: "box chat", countDown: 5, role: 0, description: "Show group admin count and list", guide: "{pn} — admin count", run: runAdmincount },
  grouprules: { category: "box chat", countDown: 5, role: 0, description: "Show group rules", guide: "{pn} — show rules", run: runGrouprules },
  setgrouprules: { category: "box chat", countDown: 5, role: 1, description: "Set group rules (admins only)", guide: "{pn} <rule1>; <rule2> — set rules", run: runSetgrouprules },
  work: { category: "economy", countDown: 5, role: 0, description: "Work and earn money", guide: "{pn} — earn $50-200 (30m cooldown)", run: runWork },
  beg: { category: "economy", countDown: 5, role: 0, description: "Beg for a little money", guide: "{pn} — earn $5-50 (10m cooldown)", run: runBeg },
  gamble: { category: "economy", countDown: 5, role: 0, description: "Gamble your money", guide: "{pn} <amount> — 45% win double", run: runGamble },
  bank: { category: "economy", countDown: 5, role: 0, description: "Show wallet and bank money", guide: "{pn} — bank balance", run: runBank },
  deposit: { category: "economy", countDown: 5, role: 0, description: "Deposit money to bank", guide: "{pn} <amount|all>", run: (ctx) => moveBank(ctx, 1) },
  withdraw: { category: "economy", countDown: 5, role: 0, description: "Withdraw money from bank", guide: "{pn} <amount|all>", run: (ctx) => moveBank(ctx, -1) },
  transfermoney: { category: "economy", countDown: 5, role: 0, description: "Transfer money to a user", guide: "{pn} @user <amount>", run: runTransfermoney },
  richest: { category: "economy", countDown: 10, role: 0, description: "Top 10 richest users", guide: "{pn} — richest list", run: runRichest },
  shop: { category: "economy", countDown: 5, role: 0, description: "Show shop items", guide: "{pn} — item list", run: runShop },
  buyitem: { category: "economy", countDown: 5, role: 0, description: "Buy a shop item", guide: "{pn} <number|name> [qty]", run: runBuyitem },
  inventory: { category: "economy", countDown: 5, role: 0, description: "Show your items", guide: "{pn} — your inventory", run: runInventory },
  sellitem: { category: "economy", countDown: 5, role: 0, description: "Sell an item back (60%)", guide: "{pn} <number|name> [qty]", run: runSellitem },
  animequote: { category: "anime", countDown: 5, role: 0, description: "Random anime quote", guide: "{pn} — anime quote", run: runAnimequote },
  animepic: { category: "anime", countDown: 5, role: 0, description: "Random anime picture", guide: "{pn} [category] — anime picture", run: runAnimepic },
  waifu: { category: "anime", countDown: 5, role: 0, description: "Random waifu picture", guide: "{pn} — waifu picture", run: (ctx, deps) => runWaifuPics(ctx, deps, "waifu", "🌸 Waifu") },
  neko: { category: "anime", countDown: 5, role: 0, description: "Random neko picture", guide: "{pn} — neko picture", run: (ctx, deps) => runWaifuPics(ctx, deps, "neko", "🐱 Neko") },
  hadith: { category: "islamic", countDown: 5, role: 0, description: "A short hadith with source", guide: "{pn} [number] — hadith", run: runHadith },
  dua: { category: "islamic", countDown: 5, role: 0, description: "A short dua", guide: "{pn} [number] — dua", run: runDua },
  islamicquote: { category: "islamic", countDown: 5, role: 0, description: "A short Islamic reminder", guide: "{pn} [number] — reminder", run: runIslamicquote },
  tasbih: { category: "islamic", countDown: 2, role: 0, description: "Tasbih counter", guide: "{pn} [count|show|reset]", run: runTasbih },
  zakatcalc: { category: "islamic", countDown: 5, role: 0, description: "Calculate zakat (2.5%)", guide: "{pn} <wealth> [nisab]", run: runZakatcalc },
  hijridate: { category: "islamic", countDown: 5, role: 0, description: "Today's Hijri date", guide: "{pn} — Hijri date", run: runHijridate },
  tts: { category: "utility", countDown: 5, role: 0, description: "Text to speech audio", guide: "{pn} [-l en] <text, max 200 chars>", run: runTts },
  shortenurl: { category: "utility", countDown: 5, role: 0, description: "Shorten a URL", guide: "{pn} <url>", run: runShortenurl },
  expandurl: { category: "utility", countDown: 5, role: 0, description: "Expand a short URL", guide: "{pn} <short-url>", run: runExpandurl },
  barcodegen: { category: "utility", countDown: 5, role: 0, description: "Make a Code 128 barcode", guide: "{pn} <text>", run: runBarcodegen }
};

const names = Object.keys(registry);

function command(name) {
  const entry = registry[name];
  if (!entry) throw new Error(`unknown zkPackGroup command: ${name}`);
  const run = (ctx, deps) => entry.run(ctx, deps || {});
  async function onStart(ctx) {
    try {
      return await run(ctx, {});
    } catch (_) {
      try {
        if (ctx.message && typeof ctx.message.reaction === "function")
          await ctx.message.reaction("❌", ctx.event && ctx.event.messageID);
      } catch (_) { /* reaction is best-effort */ }
      return undefined;
    }
  }
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: entry.countDown,
      role: entry.role,
      description: { en: entry.description },
      shortDescription: entry.description,
      category: entry.category,
      guide: { en: entry.guide }
    },
    onStart,
    _test: { run }
  };
}

module.exports = {
  command,
  registry,
  names,
  APIS,
  _test: { registry, names, APIS, resetState, SHOP_ITEMS, HADITHS, DUAS }
};
