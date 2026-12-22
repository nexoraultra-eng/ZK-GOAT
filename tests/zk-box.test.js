"use strict";

/**
 * ZK Bot v2.8.5 — tree-box design tests.
 *
 * Covers: zkBox formatter (tree frame matching help.js:
 * ┌───── TITLE ⬤ / ├───── SECTION ⬡ / │ lines /
 * └──────────⬤, sections, footer, status icons, no
 * wrapping), help list/details behaviour, and author
 * fields on the original ZK command files.
 *
 * Run: node --test tests/zk-box.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const { zkBox, simpleBox, errorBox, wrapLine, displayWidth } = require(
  path.join(FORK, "scripts/cmds/assets/zkBox.js")
);

// ---------- zkBox formatter ----------

test("zkBox: tree frame has title, sections and footer", () => {
  const out = zkBox({
    title: "ZK Bot Uptime",
    icon: "⏱️",
    sections: [
      { heading: "Runtime", lines: ["Running for: 0d 0h 10m 13s"] },
      { heading: "System", lines: [{ label: "Node", value: "v20.20.2" }] }
    ]
  });
  const lines = out.split("\n");
  assert.equal(lines[0], "┌───── ZK Bot Uptime ⬤");
  assert.equal(lines[lines.length - 1], "└──────────⬤");
  assert.match(out, /├───── RUNTIME ⬡/);
  assert.match(out, /├───── SYSTEM ⬡/);
  assert.match(out, /│ Running for: 0d 0h 10m 13s/);
  assert.match(out, /│ Node: v20\.20\.2/);
  assert.doesNotMatch(out, /ZK Bot • by ZK Zihad/); // no footer line by default
  assert.match(out, /└──────────⬤$/);
  // every row belongs to the tree frame
  for (const line of lines) {
    assert.ok(/^[┌├│└]/.test(line), `unframed row: ${line}`);
  }
});

test("zkBox: first heading opens the box when there is no title", () => {
  const out = zkBox({ sections: [{ heading: "Info", lines: ["hello"] }] });
  assert.match(out, /^┌───── INFO ⬤\n│ hello/);
  const bare = zkBox({ sections: [{ lines: ["hello"] }] });
  assert.match(bare, /^┌───── ZK Bot ⬤\n│ hello/);
});

test("zkBox: long lines stay whole (no wrapping or padding)", () => {
  const long = "word ".repeat(30).trim();
  const out = simpleBox("Long", [long]);
  assert.ok(out.includes(`│ ${long}`), "long line must stay on one row");
  const url = "https://example.com/some/very/long/path/that/exceeds/the/box/width/entirely";
  assert.ok(simpleBox("Link", [`Link: ${url}`]).includes(url), "URL must not be split");
  // wrapLine/displayWidth remain available for compatibility
  assert.ok(wrapLine(long).length > 1);
  assert.ok(displayWidth("⏱️") >= 1);
});

test("zkBox: multi-line entries and raw lines keep their text", () => {
  const out = zkBox({
    title: "T",
    sections: [{ lines: ["one\ntwo", { text: "Reply with a number to approve", raw: true }, ""] }]
  });
  assert.match(out, /│ one\n│ two/);
  assert.match(out, /│ Reply with a number to approve/);
  assert.match(out, /\n│\n/); // blank entry renders as a bare frame row
});

test("zkBox: status icons prefix the first line, decorative icons do not clutter the header", () => {
  const err = errorBox("Oops", "something broke");
  assert.match(err, /^┌───── Oops ⬤\n│ ❌ something broke/);
  const warn = simpleBox("Pending", ["Only admins can do this."], "⚠️");
  assert.match(warn, /│ ⚠️ Only admins can do this\./);
  const plain = simpleBox("Hi", ["one", "two"], "👋");
  assert.match(plain, /^┌───── Hi ⬤\n│ one\n│ two/);
});

test("zkBox: empty lines and missing sections are safe", () => {
  const out = zkBox({ title: "T", sections: [{ lines: ["", "hello", ""] }, null, { lines: [] }] });
  assert.match(out, /│ hello/);
  assert.match(out, /└──────────⬤$/);
});

test("zkBox: footer can be customised or removed", () => {
  const custom = zkBox({ title: "T", sections: [{ lines: ["x"] }], footer: "custom foot" });
  assert.match(custom, /│ » custom foot/);
  const none = zkBox({ title: "T", sections: [{ lines: ["x"] }], footer: "" });
  assert.doesNotMatch(none, /by ZK Zihad/);
  assert.doesNotMatch(none, /├─────────⬡/);
});

// ---------- help: tree-box list + details ----------

function loadHelp(commands, aliases = new Map()) {
  global.utils = { getPrefix: () => "_" };
  global.GoatBot = { commands, aliases };
  const helpPath = path.join(FORK, "scripts/cmds/help.js");
  delete require.cache[require.resolve(helpPath)];
  return require(helpPath);
}

function fakeHelpCommands() {
  const mk = (name, category, extra = {}) => ({
    config: {
      name,
      category,
      author: "ZK Zihad",
      version: "1.0",
      countDown: 3,
      role: 0,
      description: { en: `${name} description` },
      guide: { en: "{pn} — usage" },
      aliases: [],
      ...extra
    }
  });
  return new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["guard", mk("guard", "owner", { role: 2 })],
    ["namaz", mk("namaz", "info")]
  ]);
}

async function runHelp(help, args, role) {
  const replies = [];
  // v3.4.2: bare list is two pages (_help + _help2), one
  // message each; join both pages for assertions.
  const bodies = args.length ? ["_help"] : ["_help", "_help2"];
  for (const body of bodies) {
    await help.onStart({
      message: { reply: async (payload) => { replies.push(payload); return { messageID: "h1" }; } },
      args,
      event: { threadID: "123", body },
      role
    });
  }
  assert.equal(replies.length, bodies.length);
  return replies.join("\n");
}

test("help: list is one box per category, full list for every role", async () => {
  const help = loadHelp(fakeHelpCommands());
  // v2.9.40: members see the FULL list too, admin commands
  // included (execution role checks still apply when run).
  const text = await runHelp(help, [], 0);
  assert.match(text, /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: \d+\n╰─◇\n\n╭─『 INFO 』\n│ namaz • ping\n╰─◇/);
  assert.match(text, /╭─『 MEDIA 』\n│ sing\n╰─◇/);
  assert.match(text, /╭─『 OWNER 』\n│ guard\n╰─◇/); // role-2 command visible to role 0
  assert.match(text, /Prefix: _ • Commands: 4\n/);

  const adminText = await runHelp(help, [], 2);
  assert.equal(adminText, text); // identical full list for admins
});

test("help: list covers every real command file name", async () => {
  if (!global.utils) global.utils = {};
  const cmdsDir = path.join(FORK, "scripts/cmds");
  const commands = new Map();
  for (const file of fs.readdirSync(cmdsDir)) {
    if (!file.endsWith(".js")) continue;
    let mod;
    try {
      mod = require(path.join(cmdsDir, file));
    } catch (_) {
      continue;
    }
    if (!mod?.config?.name) continue;
    commands.set(String(mod.config.name).toLowerCase(), mod);
  }
  assert.ok(commands.size >= 70, `expected most commands to load, got ${commands.size}`);

  const help = loadHelp(commands);
  const text = await runHelp(help, [], 2);
  for (const name of commands.keys()) {
    assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, "m"), `help list missing ${name}`);
  }
  assert.match(text, new RegExp(`Prefix: _ • Commands: ${commands.size}\\n`));
});

test("help: command details use the emoji box", async () => {
  const help = loadHelp(fakeHelpCommands(), new Map([["p", "ping"]]));
  const text = await runHelp(help, ["ping"], 0);
  assert.equal(text, [
    "╭─「 ping 」",
    "│ 📌 Name: ping",
    "│ 📝 About: ping description",
    "│ 🔤 Aliases: —",
    "│ ✒️ Author: ZK Zihad",
    "│ 🔢 Version: 1.0",
    "│ ✍️ Usage: _ping — usage",
    "│ 👤 Role: Everyone",
    "│ ⏱️ Cooldown: 3s",
    "╰─ Category: info"
  ].join("\n"));

  const viaAlias = await runHelp(help, ["p"], 0);
  assert.match(viaAlias, /│ 📌 Name: ping/);

  const missing = await runHelp(help, ["zzz"], 0);
  assert.match(missing, /❌ Command "zzz" not found\./);
});

// ---------- author fields on original ZK files ----------

const ORIGINALS = [
  "help", "sing", "video", "ping",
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

// ---------- custom commands reply in the tree-box style ----------

test("uptime: reference-design report uses the tree box (runtime, system, bot)", () => {
  const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
  const GB = 1024 ** 3;
  const text = uptime._test.buildUptimeReport({ timestamp: Date.now() - 120 }, Date.now(), {
    uptimeSec: 613,
    cpuModel: "AMD EPYC 9D25 126-Core Processor",
    cpuCores: 4,
    usedMem: 2.5 * GB,
    totalMem: 8.0 * GB,
    platform: "linux",
    arch: "x64",
    nodeVersion: "v20.20.2",
    commands: 85,
    users: 42,
    threads: 17
  });
  assert.match(text, /^┌───── ⏱️ UPTIME ⬤/);
  assert.match(text, /│ Running: 0d 0h 10m 13s/);
  assert.match(text, /│ Days: 0 \| Hours: 0/);
  assert.match(text, /│ Minutes: 10 \| Seconds: 13/);
  assert.match(text, /├───── 💻 SYSTEM ⬡/);
  assert.match(text, /│ CPU: AMD EPYC 9D25 126-Core Processor \(4 cores\)/);
  assert.match(text, /│ RAM: 2\.5 GB \/ 8\.0 GB \(31\.3%\)/);
  assert.match(text, /│ Platform: linux x64/);
  assert.match(text, /│ Node: v20\.20\.2/);
  assert.match(text, /│ 🤖 Bot: ZK Bot💀/);
  assert.match(text, /│ 🧩 Commands: 85/);
  assert.match(text, /│ 👥 Users: 42/);
  assert.match(text, /│ 💬 Threads: 17/);
  assert.doesNotMatch(text, /Running for:/);
  assert.doesNotMatch(text, /Latency:/);
  assert.doesNotMatch(text, /ZK Bot • by ZK Zihad/);
  assert.match(text, /└──────────⬤$/);
  // every row belongs to the tree frame
  for (const line of text.split("\n")) {
    assert.ok(/^[┌├│└]/.test(line), `unframed row: ${line}`);
  }
});

test("pending: list uses the tree box and keeps reply-approve hint", () => {
  const pending = require(path.join(FORK, "scripts/cmds/pending.js"));
  const text = pending._test.formatList(
    [{ threadID: "1", name: "Family Group", count: 5, folder: "PENDING" }],
    "_"
  );
  assert.match(text, /^┌───── Pending message requests \(1\) ⬤/);
  assert.match(text, /│ 1\. Family Group — 5 members \[PENDING\]/);
  assert.match(text, /│ 💬 Reply with a number to approve \(to reject: reject <number>\)/);
  assert.match(text, /└──────────⬤$/);
});
