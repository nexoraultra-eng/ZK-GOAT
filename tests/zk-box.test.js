"use strict";

/**
 * ZK Bot v2.6.0 — simple box design tests.
 *
 * Covers: zkBox formatter (frame, wrapping, sections, footer,
 * long-token safety), help single-list output (all command
 * names present, details, search), and author fields on the
 * original ZK command files.
 *
 * Run: node --test tests/zk-box.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const { zkBox, simpleBox, errorBox, wrapLine, displayWidth, WIDTH } = require(
  path.join(FORK, "scripts/cmds/assets/zkBox.js")
);
const help = require(path.join(FORK, "scripts/cmds/help.js"));

// ---------- zkBox formatter ----------

test("zkBox: frame has title, sections and footer", () => {
  const out = zkBox({
    title: "ZK Bot Uptime",
    icon: "⏱️",
    sections: [
      { heading: "Runtime", lines: ["Running for: 0d 0h 10m 13s"] },
      { heading: "System", lines: [{ label: "Node", value: "v20.20.2" }] }
    ]
  });
  const lines = out.split("\n");
  assert.match(lines[0], /^╔═+╗$/);
  assert.match(lines[lines.length - 1], /^╚═+╝$/);
  assert.match(out, /⏱️ ZK Bot Uptime/);
  assert.match(out, /── Runtime ──/);
  assert.match(out, /Running for: 0d 0h 10m 13s/);
  assert.match(out, /Node: v20\.20\.2/);
  assert.match(out, /ZK Bot • by ZK Zihad/);
  // every content row is framed
  for (const line of lines.slice(1, -1)) {
    assert.ok(line.startsWith("║") || line.startsWith("╠"), `unframed row: ${line}`);
  }
});

test("zkBox: long lines wrap to the box width", () => {
  const long = "word ".repeat(30).trim();
  const wrapped = wrapLine(long);
  assert.ok(wrapped.length > 1);
  for (const line of wrapped) {
    assert.ok(displayWidth(line) <= WIDTH, `line too wide: "${line}" (${displayWidth(line)})`);
  }
  assert.equal(wrapped.join(" "), long);
});

test("zkBox: very long single tokens (URLs) stay intact", () => {
  const url = "https://example.com/some/very/long/path/that/exceeds/the/box/width/entirely";
  const wrapped = wrapLine(`Link: ${url}`);
  assert.ok(wrapped.some((l) => l.includes(url)), "URL must not be split");
});

test("zkBox: empty lines and missing sections are safe", () => {
  const out = zkBox({ title: "T", sections: [{ lines: ["", "hello", ""] }, null, { lines: [] }] });
  assert.match(out, /hello/);
  const simple = simpleBox("Hi", ["one", "two"], "👋");
  assert.match(simple, /👋 Hi/);
  assert.match(simple, /one/);
  const err = errorBox("Oops", "something broke");
  assert.match(err, /❌ Oops/);
  assert.match(err, /something broke/);
});

test("zkBox: footer can be customised or removed", () => {
  const custom = zkBox({ title: "T", sections: [{ lines: ["x"] }], footer: "custom foot" });
  assert.match(custom, /custom foot/);
  const none = zkBox({ title: "T", sections: [{ lines: ["x"] }], footer: "" });
  assert.doesNotMatch(none, /by ZK Zihad/);
});

// ---------- help: one simple list ----------

function fakeCommands() {
  const mk = (name, category, extra = {}) => ({
    config: {
      name,
      category,
      author: "ZK Zihad",
      shortDescription: `${name} description`,
      guide: { en: "{pn} — usage" },
      ...extra
    }
  });
  return [
    { cmd: mk("ping", "info"), config: mk("ping", "info").config, name: "ping", category: "info" },
    { cmd: mk("sing", "media"), config: mk("sing", "media").config, name: "sing", category: "media" },
    { cmd: mk("guard", "owner", { role: 2 }), config: mk("guard", "owner", { role: 2 }).config, name: "guard", category: "owner" },
    { cmd: mk("namaz", "info"), config: mk("namaz", "info").config, name: "namaz", category: "info" }
  ];
}

test("help: full list is one box with every command name", () => {
  const commands = fakeCommands();
  const messages = help._test.formatFullList(commands, "_", 0);
  assert.equal(messages.length, 1);
  const text = messages[0];
  assert.match(text, /ZK Bot Commands/);
  assert.match(text, /Total commands: 4/);
  for (const name of ["ping", "sing", "guard", "namaz"]) {
    assert.match(text, new RegExp(`_${name}( 🔒)? — ${name} description`));
  }
  assert.match(text, /INFO \(2\)/);
  assert.match(text, /MEDIA \(1\)/);
  assert.match(text, /OWNER \(1\)/);
  assert.match(text, /_guard 🔒/); // role-2 lock mark for role-0 user
  assert.match(text, /ZK Bot • by ZK Zihad/);
});

test("help: full list covers every real command file name", () => {
  // Load every command config the way the bot loader sees them
  // (name + category only; skip files that fail to parse).
  // Several upstream commands destructure global.utils at
  // require time, so stub it the way the bot runtime provides.
  if (!global.utils) {
    global.utils = new Proxy({}, { get: () => () => {} });
  }
  const cmdsDir = path.join(FORK, "scripts/cmds");
  const items = [];
  for (const file of fs.readdirSync(cmdsDir)) {
    if (!file.endsWith(".js")) continue;
    let mod;
    try {
      mod = require(path.join(cmdsDir, file));
    } catch (_) {
      continue;
    }
    const config = mod?.config;
    if (!config?.name || !config?.category) continue;
    const category = String(config.category).toLowerCase().trim();
    if (config.hideFromHelp === true || category === "hidden") continue;
    items.push({ cmd: mod, config, name: String(config.name).toLowerCase(), category });
  }
  assert.ok(items.length >= 70, `expected most commands to load, got ${items.length}`);

  const messages = help._test.formatFullList(items, "_", 2);
  const joined = messages.join("\n");
  for (const item of items) {
    assert.ok(joined.includes(`_${item.name}`), `help list missing _${item.name}`);
  }
  assert.ok(messages.length <= 2, `help list should be 1-2 messages, got ${messages.length}`);
});

test("help: command details use the simple box", () => {
  const item = fakeCommands()[0];
  const text = help._test.formatCommandDetails(item, "_", 0);
  assert.match(text, /Command: _ping/);
  assert.match(text, /Description: ping description/);
  assert.match(text, /Category: info/);
  assert.match(text, /Author: ZK Zihad/);
  assert.match(text, /Usage/);
});

test("help: search returns a simple filtered box", () => {
  const commands = fakeCommands();
  const text = help._test.formatSearchResults([commands[1]], "_", 0, "sin");
  assert.match(text, /Search: "sin" \(1\)/);
  assert.match(text, /_sing/);
  const none = help._test.formatSearchResults([], "_", 0, "zzz");
  assert.match(none.replace(/║/g, " ").replace(/\s+/g, " "), /kono command pawa gelo na/);
});

// ---------- author fields on original ZK files ----------

const ORIGINALS = [
  "help", "sing", "video", "ping", "botinfo", "effect", "sticker",
  "guard", "namaz", "quran", "lyrics", "songinfo", "uptime", "pending"
];

test("authors: every original ZK command config says ZK Zihad", () => {
  for (const name of ORIGINALS) {
    const mod = require(path.join(FORK, "scripts/cmds", `${name}.js`));
    assert.equal(mod.config.author, "ZK Zihad", `${name}.js author`);
  }
});

test("authors: ZK asset headers credit ZK Zihad", () => {
  for (const file of ["zkBox.js", "zkFca.js", "zkMedia.js"]) {
    const text = fs.readFileSync(path.join(FORK, "scripts/cmds/assets", file), "utf8");
    assert.match(text.slice(0, 600), /ZK Zihad/, `${file} header`);
  }
});

test("authors: upstream NTKhang files keep their credit", () => {
  // Read the files as text: several upstream commands touch
  // global.utils at require time and cannot load standalone.
  for (const name of ["kick", "ban", "rank", "uid", "thread"]) {
    const text = fs.readFileSync(path.join(FORK, "scripts/cmds", `${name}.js`), "utf8");
    assert.match(text, /author:\s*["']NTKhang["']/, `${name}.js should keep NTKhang`);
  }
});

// ---------- custom commands reply in the box style ----------

test("uptime: report uses the box and keeps key facts", () => {
  const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
  const text = uptime._test.buildUptimeReport({ timestamp: Date.now() - 120 }, Date.now(), {
    commands: 85, users: 3, threads: 2
  });
  assert.match(text, /ZK Bot Uptime/);
  assert.match(text, /Running for: /);
  assert.match(text, /CPU: /);
  assert.match(text, /RAM: /);
  assert.match(text, /Platform: /);
  assert.match(text, /Node: v/);
  assert.match(text, /Commands: 85/);
  assert.match(text, /Users: 3/);
  assert.match(text, /Threads: 2/);
  assert.match(text, /╔/);
});

test("pending: list uses the box and keeps reply-approve hint", () => {
  const pending = require(path.join(FORK, "scripts/cmds/pending.js"));
  const text = pending._test.formatList(
    [{ threadID: "1", name: "Family Group", count: 5, folder: "PENDING" }],
    "_"
  );
  assert.match(text, /Pending message requests \(1\)/);
  assert.match(text, /1\. Family Group — 5 jon \[PENDING\]/);
  assert.match(text, /Reply diye number dao — approve hoye jabe \(reject korte: reject <number>\)/);
  assert.match(text, /╔/);
});
