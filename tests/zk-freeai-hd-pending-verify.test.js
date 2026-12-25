"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const FORK = path.join(__dirname, "..");
const free = require(path.join(FORK, "scripts/cmds/assets/zkFreeAI.js"));
const pfp = require(path.join(FORK, "scripts/cmds/pfp.js"));
const cover = require(path.join(FORK, "scripts/cmds/cover.js"));
const pending = require(path.join(FORK, "scripts/cmds/pending.js"));

test("free chain: 402/503 provider falls to next", async () => {
  free._test.clearCache();
  const providers = [
    { name: "a", run: async () => { const e = new Error("x"); e.response = { status: 402 }; throw e; } },
    { name: "b", run: async () => { const e = new Error("x"); e.response = { status: 503 }; throw e; } },
    { name: "c", run: async () => "hello free" }
  ];
  assert.equal(await free.askFree([{ role: "user", content: "hi" }], { providers, sleep: async () => {} }), "hello free");
});
test("hd url upgrade pfp/cover", () => {
  assert.match(pfp._test.graphPictureUrls("123")[0], /width=1080&height=1080/);
  assert.match(pfp._test.hdUrl("https://scontent.xx.fbcdn.net/v/t39.30808-1/abc.jpg?stp=dst-jpg_s200x200&_nc_cat=1"), /s1080x1080/);
  assert.match(cover._test.hdUrl("https://scontent.xx.fbcdn.net/x.jpg?stp=dst-jpg_p720x720", 2048), /p2048x2048/);
});
test("pending verify: still OTHER -> mercury fallback -> verified", async () => {
  let calls = 0;
  const api = {
    getThreadList: (l, ts, tags, cb) => cb(null, calls >= 2 ? [] : [{ threadID: "777", folder: "OTHER" }]),
    invalidateThreadListCache: () => {},
    handleMessageRequest: (tid, accept, cb, opts) => { calls++; if (calls === 2) assert.equal(opts.forceMercury, true); cb(null); }
  };
  await pending._test.performAction(api, { threadID: "777", name: "GC" }, true);
  assert.equal(calls, 2);
});
test("pending verify: never moves -> throws, no fake approved", async () => {
  const api = {
    getThreadList: (l, ts, tags, cb) => cb(null, [{ threadID: "777", folder: "OTHER" }]),
    handleMessageRequest: (tid, accept, cb) => cb(null)
  };
  await assert.rejects(pending._test.performAction(api, { threadID: "777", name: "GC" }, true), /still in pending/);
});
