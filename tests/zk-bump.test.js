"use strict";

/**
 * ZK Bot v2.7.1 — bump (forward) command mock tests.
 *
 * Covers: reply forward to a threadID, default admin
 * forward, _bump all cap + delay + admin-only gate,
 * no-reply usage, attachment forward + fallback note,
 * sticker forward, per-user cooldowns, error boxes.
 * No real Facebook connection.
 *
 * Run: node --test tests/zk-bump.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = global.GoatBot || {
  config: { prefix: "_", adminBot: ["111"], credentials: { gmailAccount: {} } },
  configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
  commands: new Map(),
  aliases: new Map()
};
global.utils = global.utils || {};

const bump = require(path.join(FORK, "scripts/cmds/bump.js"));
const { _test } = bump;

function makeCtx({ args = [], reply = null, senderID = "222", threadID = "999", apiOverrides = {} } = {}) {
  const sent = [];
  const replies = [];
  const api = {
    sendMessage: async (form, tid) => {
      sent.push({ form, threadID: String(tid) });
      return { messageID: `mid.${sent.length}` };
    },
    getThreadList: async () =>
      Array.from({ length: 30 }, (_, i) => ({ threadID: String(1000 + i), name: `Thread ${i}` })),
    ...apiOverrides
  };
  const ctx = {
    args,
    api,
    event: {
      senderID,
      threadID,
      messageID: "mid.cmd",
      messageReply: reply
    },
    message: {
      reply: async body => {
        replies.push(body);
        return { messageID: "mid.reply" };
      }
    },
    usersData: {
      getName: async id => (String(id) === "111" ? "ZK Zihad" : "Test User")
    },
    threadsData: {
      get: async () => ({ threadName: "Target Group" })
    }
  };
  return { ctx, sent, replies };
}

const deps = (extra = {}) => ({
  adminBot: ["111"],
  sleep: async () => {},
  getStreamsFromAttachment: async atts => atts.map((_, i) => ({ stream: i })),
  ...extra
});

test.beforeEach(() => _test.cooldowns.clear());

test("config: bump forward command by ZK Zihad", () => {
  assert.equal(bump.config.name, "bump");
  assert.deepEqual(bump.config.aliases, ["forward", "fwd"]);
  assert.equal(bump.config.author, "ZK Zihad");
  assert.equal(bump.config.role, 0);
  assert.equal(bump.config.category, "utility");
});

test("no reply → usage box, nothing sent", async () => {
  const { ctx, sent, replies } = makeCtx({ reply: null });
  await _test.run(ctx, deps());
  assert.equal(sent.length, 0);
  assert.match(replies[0], /Bump \(Forward\)/);
  assert.match(replies[0], /reply diye _bump dao/);
});

test("reply forward to explicit threadID preserves text + forwarded-by line", async () => {
  const { ctx, sent, replies } = makeCtx({
    args: ["55555"],
    reply: { body: "Hello sobai!", attachments: [], senderID: "333" }
  });
  await _test.run(ctx, deps({ now: 1000 }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].threadID, "55555");
  assert.match(sent[0].form.body, /↪️ Forwarded by Test User/);
  assert.match(sent[0].form.body, /Hello sobai!/);
  assert.match(replies[0], /Forward hoyeche → Target Group/);
});

test("no target → forwards to first admin inbox", async () => {
  const { ctx, sent, replies } = makeCtx({
    reply: { body: "admin ke pathao", attachments: [], senderID: "333" }
  });
  await _test.run(ctx, deps({ now: 2000 }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].threadID, "111");
  assert.match(replies[0], /admin \(ZK/);
});

test("attachment forward re-sends streams; failure falls back to text + note", async () => {
  const reply = {
    body: "photo ta dekho",
    attachments: [{ type: "photo", url: "https://example.com/a.jpg" }],
    senderID: "333"
  };
  const ok = makeCtx({ args: ["55555"], reply });
  await _test.run(ok.ctx, deps({ now: 3000 }));
  assert.ok(ok.sent[0].form.attachment, "attachment stream attached");

  _test.cooldowns.clear();
  const bad = makeCtx({ args: ["55555"], reply });
  await _test.run(
    bad.ctx,
    deps({
      now: 4000,
      getStreamsFromAttachment: async () => {
        throw new Error("download failed");
      }
    })
  );
  assert.equal(bad.sent[0].form.attachment, undefined);
  assert.match(bad.sent[0].form.body, /attachment forward kora jayni/);
});

test("sticker forward uses sticker form", async () => {
  const { ctx, sent } = makeCtx({
    args: ["55555"],
    reply: { body: "", attachments: [{ type: "sticker", stickerID: "369239263222822" }], senderID: "333" }
  });
  await _test.run(ctx, deps({ now: 5000 }));
  assert.equal(sent[0].form.sticker, "369239263222822");
});

test("_bump all: admin-only, capped at 20, excludes source thread, delays between sends", async () => {
  const reply = { body: "sobai ke", attachments: [], senderID: "111" };

  const nonAdmin = makeCtx({ args: ["all"], reply, senderID: "222" });
  await _test.run(nonAdmin.ctx, deps({ now: 6000 }));
  assert.equal(nonAdmin.sent.length, 0);
  assert.match(nonAdmin.replies[0], /sudhu bot admin/);

  const sleeps = [];
  const admin = makeCtx({ args: ["all"], reply, senderID: "111", threadID: "1005" });
  await _test.run(
    admin.ctx,
    deps({ now: 7000, sleep: async ms => sleeps.push(ms) })
  );
  assert.equal(admin.sent.length, _test.ALL_CAP);
  assert.ok(!admin.sent.some(s => s.threadID === "1005"), "source thread excluded");
  assert.equal(sleeps.length, _test.ALL_CAP - 1);
  assert.ok(sleeps.every(ms => ms === _test.ALL_DELAY_MS));
  assert.match(admin.replies[0], /20 ta thread e forward hoyeche/);
});

test("cooldowns: single 30s, all 5min, per user", async () => {
  const reply = { body: "hi", attachments: [], senderID: "333" };
  const first = makeCtx({ args: ["55555"], reply });
  await _test.run(first.ctx, deps({ now: 10000 }));
  assert.equal(first.sent.length, 1);

  const second = makeCtx({ args: ["55555"], reply });
  await _test.run(second.ctx, deps({ now: 10000 + 5000 }));
  assert.equal(second.sent.length, 0);
  assert.match(second.replies[0], /Bump Cooldown/);
  assert.match(second.replies[0], /25s/);

  const third = makeCtx({ args: ["55555"], reply });
  await _test.run(third.ctx, deps({ now: 10000 + _test.SINGLE_COOLDOWN_MS + 1 }));
  assert.equal(third.sent.length, 1);

  // Different user is not blocked by another user's cooldown.
  const other = makeCtx({ args: ["55555"], reply, senderID: "444" });
  await _test.run(other.ctx, deps({ now: 10000 + 5000 }));
  assert.equal(other.sent.length, 1);
});

test("send failure → classified friendly error box", async () => {
  const { ctx, replies } = makeCtx({
    args: ["55555"],
    reply: { body: "hi", attachments: [], senderID: "333" },
    apiOverrides: {
      sendMessage: async () => {
        const err = new Error("checkpoint required");
        err.zkErrorClass = "checkpoint";
        throw err;
      }
    }
  });
  await _test.run(ctx, deps({ now: 20000 }));
  assert.match(replies[0], /Forward kora jayni/);
  assert.match(replies[0], /checkpoint/);
});

test("classifyError + formatWait helpers", () => {
  assert.equal(_test.classifyError(new Error("login_blocked")), "checkpoint");
  assert.equal(_test.classifyError(new Error("socket timeout")), "network");
  assert.equal(_test.classifyError(new Error("weird")), "unknown");
  assert.equal(_test.formatWait(5000), "5s");
  assert.equal(_test.formatWait(65000), "1m 5s");
  assert.equal(_test.formatWait(60000), "1m");
});
