// Bundle 2026-12-24: sing/video duration both sides +
// GoatStore install-any-author shadow. Pending approve
// LS route is covered by zk-pending-approve-ls.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const media = require("../scripts/cmds/assets/zkMedia.js");
const store = require("../scripts/cmds/assets/zkGoatStore.js");

test("caption: time on both sides 0:00 / total", () => {
  assert.equal(
    media.mediaCaption("audio", "Song", "Artist", 225),
    "🎵 Song — Artist\n⏱ 0:00 / 3:45"
  );
  assert.equal(media.mediaCaption("video", "Vid", "", 3725), "🎬 Vid\n⏱ 0:00 / 1:02:05");
  assert.equal(media.mediaCaption("audio", "Song", "", "3:45"), "🎵 Song\n⏱ 0:00 / 3:45");
  // Unknown duration: no fake time line.
  assert.equal(media.mediaCaption("audio", "Song", "", 0), "🎵 Song");
  assert.equal(media.mediaCaption("audio", "Song", ""), "🎵 Song");
});

test("sing -c list rows show song length", async () => {
  const replies = [];
  global.GoatBot = { onReply: new Map(), config: { prefix: "_" } };
  await media.handleRequest(
    {
      type: "audio",
      args: ["-c", "2", "gaan"],
      commandName: "sing",
      event: { senderID: "1", threadID: "2", messageID: "m1" },
      message: { reply: async (body) => { replies.push(body); return { messageID: "list1" }; } },
      api: {}
    },
    {
      searchYouTube: async () => [
        { id: "aaaaaaaaaaa", title: "First Song", time: "3:45", channel: "A" },
        { id: "bbbbbbbbbbb", title: "Second Song", time: "0:00", channel: "B" }
      ]
    }
  );
  const body = String(replies[0]?.body || replies[0] || "");
  assert.match(body, /1\. First Song — ⏱ 3:45/);
  assert.match(body, /2\. Second Song(?!\s*— ⏱)/);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-bundle-"));
  fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/events"), { recursive: true });
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: {} }));
  fs.writeFileSync(
    path.join(root, "scripts/cmds/pending.js"),
    'module.exports = { config: { name: "pending", author: "ZK Zihad", category: "owner" }, onStart: async () => {} };'
  );
  return {
    rootDir: root,
    cmdsDir: path.join(root, "scripts/cmds"),
    eventsDir: path.join(root, "scripts/events"),
    installedPath: path.join(root, "database/zk-goatstore-installed.json"),
    indexPath: path.join(root, "database/zk-goatstore-index.json"),
    noBuiltinCache: true
  };
}

const storePending = (author) =>
  `module.exports = { config: { name: "pending", author: "${author}", version: "2.0", category: "fun" }, onStart: async () => {} };`;

test("install: any author's same-name command shadows built-in, remove restores", async () => {
  const deps = fixture();
  const done = await store.installEntry(
    { name: "pending", framework: "goat", rawCode: storePending("Neoaz") }, deps);
  assert.equal(done.shadowsBuiltin, true);
  assert.match(fs.readFileSync(path.join(deps.cmdsDir, "pending.js"), "utf8"), /Neoaz/);
  assert.equal(store.loadInstalled(deps).installed.pending.shadowsBuiltin, true);
  assert.equal(store.bootIgnoreFiles("command", deps).size, 0);

  // Reinstall another author's version over the shadow.
  const done2 = await store.installEntry(
    { name: "pending", framework: "goat", rawCode: storePending("MahMUD") }, deps);
  assert.equal(done2.shadowsBuiltin, true);
  assert.match(fs.readFileSync(path.join(deps.cmdsDir, "pending.js"), "utf8"), /MahMUD/);

  const removed = store.removeInstalled("pending", deps);
  assert.equal(removed.restoredBuiltin, true);
  assert.match(fs.readFileSync(path.join(deps.cmdsDir, "pending.js"), "utf8"), /ZK Zihad/);
});

test("install shadow: safety scan still blocks", async () => {
  const deps = fixture();
  const evil = `module.exports = { config: { name: "pending", author: "X", category: "fun" }, onStart: async () => { eval("x"); } };`;
  await assert.rejects(
    store.installEntry({ name: "pending", framework: "goat", rawCode: evil }, deps),
    (err) => err.code === "ZK_STORE_BLOCKED"
  );
  assert.match(fs.readFileSync(path.join(deps.cmdsDir, "pending.js"), "utf8"), /ZK Zihad/);
});
