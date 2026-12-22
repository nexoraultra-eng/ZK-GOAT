/**
 * ZK Bot v2.9.66 — help list ZK BOT header.
 *
 * ZK Zihad (2026-12-19 19:02 +06): "Help file er upore
 * ZK BOT koi?" — the help list must open with a ZK BOT
 * header carrying the thread prefix and the command
 * total; the old end "Total commands:" line is removed
 * so the count is not duplicated.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const FORK = path.join(__dirname, "..");

function mk(name, category) {
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 3,
      role: 0,
      description: { en: `${name} description` },
      category,
      guide: { en: `{pn} — usage` }
    }
  };
}

function loadHelp(commands, prefix = "_") {
  global.utils = { getPrefix: () => prefix };
  global.GoatBot = { commands, aliases: new Map() };
  const p = path.join(FORK, "scripts/cmds/help.js");
  delete require.cache[require.resolve(p)];
  return require(p);
}

async function runHelp(help, args = [], role = 0, body = "_help") {
  const replies = [];
  const message = {
    reply: async (text) => { replies.push(text); return { messageID: `m${replies.length}` }; }
  };
  await help.onStart({ message, args, event: { threadID: "t1", body }, role });
  return replies;
}

function fakeCommands() {
  return new Map([
    ["ping", mk("ping", "info")],
    ["sing", mk("sing", "media")],
    ["guard", mk("guard", "owner")]
  ]);
}

test("header: exact ZK BOT box with prefix and total", () => {
  const help = loadHelp(fakeCommands());
  assert.equal(
    help._test.formatHelpHeader("!", 87),
    "╭─「 ZK BOT 」\n│ Prefix: ! • Commands: 87\n╰─◇"
  );
});

test("list: header is the first lines, thread prefix used, no end total", async () => {
  const help = loadHelp(fakeCommands(), "!");
  const replies = await runHelp(help, [], 0, "!help");
  assert.equal(replies.length, 1);
  const text = replies[0];
  assert.ok(text.startsWith("╭─「 ZK BOT 」\n│ Prefix: ! • Commands: 3\n╰─◇\n\n╭─『 INFO 』"), text);
  assert.doesNotMatch(text, /Total commands:/);
  // v3.4.2: page 1 footer points at help2; OWNER is page 2
  assert.match(text, /Page 1\/2 — type !help2$/);
  const page2 = (await runHelp(help, [], 0, "!help2"))[0];
  assert.match(page2, /╭─『 OWNER 』\n│ guard\n╰─◇\n\nPage 2\/2 — type !help$/);
});

test("list: header on both pages, one message per page (v3.4.2)", async () => {
  const commands = new Map();
  for (let c = 0; c < 20; c++) {
    for (let i = 0; i < 8; i++) {
      const name = `cmd${c}x${i}`;
      commands.set(name, mk(name, `cat${String(c).padStart(2, "0")}`));
    }
  }
  const help = loadHelp(commands);
  const replies = [
    ...(await runHelp(help)),
    ...(await runHelp(help, [], 0, "_help2"))
  ];
  assert.equal(replies.length, 2);
  assert.match(replies[0], /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: 160\n╰─◇/);
  assert.match(replies[1], /^╭─「 ZK BOT 」\n│ Prefix: _ • Commands: 160\n╰─◇/);
  assert.match(replies[0], /Page 1\/2 — type _help2$/);
  assert.match(replies[1], /Page 2\/2 — type _help$/);
  for (const reply of replies)
    assert.ok(reply.length <= help._test.MAX_HELP_MESSAGE_CHARS);
});

test("details: _help <command> unchanged, no ZK BOT header", async () => {
  const help = loadHelp(fakeCommands());
  const replies = await runHelp(help, ["sing"]);
  assert.equal(replies.length, 1);
  assert.ok(replies[0].startsWith("╭─「 sing 」"), replies[0]);
  assert.doesNotMatch(replies[0], /ZK BOT/);
});
