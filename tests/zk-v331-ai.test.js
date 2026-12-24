"use strict";

/**
 * ZK Bot v3.4.0 — _flux / _aiimage / _aichat
 * (user order 2026-12-22 09:23 +06). Pollinations image
 * API (Flux model / default model), chat via the _gpt
 * ladder or "-m <model>" Pollinations text model.
 * APIs mocked; failure ❌ only, empty prompt = usage.
 * Run: node --test tests/zk-v331-ai.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

global.GoatBot = {
  config: { prefix: "_", nickNameBot: "ZK Bot💀", language: "en", adminBot: ["61591196174982"] },
  onReply: new Map()
};
global.utils = { getPrefix: () => "_" };
global.client = { dirConfig: "/tmp/zk-test-config.json" };

const flux = require("../scripts/cmds/flux.js");
const aiimage = require("../scripts/cmds/imagine.js"); // _aiimage alias, merged
const aichat = require("../scripts/cmds/aichat.js");
const zkAi = require("../scripts/cmds/assets/zkAi.js");

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(4096, 7)
]);

let msgSeq = 0;
function makeCtx(args = []) {
  const replies = [];
  const reactions = [];
  const ctx = {
    role: 0,
    args,
    event: {
      threadID: "4752447851652499",
      senderID: "999",
      messageID: "req1",
      isGroup: true,
      body: "",
      mentions: {}
    },
    message: {
      reply: async (msg) => {
        replies.push(msg);
        return { messageID: `m${++msgSeq}` };
      },
      reaction: async (emoji) => { reactions.push(emoji); },
      unsend: async () => {}
    }
  };
  ctx._replies = replies;
  ctx._reactions = reactions;
  return ctx;
}

function resetDeps() {
  flux._test.setDeps({});
  aichat._test.setDeps({});
}

test("flux: success sends attachment, model=flux in URL", async () => {
  resetDeps();
  let url = "";
  flux._test.setDeps({
    httpGetBuffer: async (u) => { url = u; return JPEG; }
  });
  const ctx = makeCtx(["a", "sigma", "boy"]);
  await flux.onStart(ctx);
  assert.ok(url.startsWith("https://image.pollinations.ai/prompt/a%20sigma%20boy"));
  assert.ok(url.includes("model=flux"), "Flux model requested");
  const sent = ctx._replies.find((r) => r && typeof r === "object");
  assert.ok(sent, "image reply sent");
  assert.ok(sent.attachment, "attachment present");
  assert.match(sent.body, /🎨 a sigma boy/);
  assert.deepEqual(ctx._reactions, []);
  resetDeps();
});

test("imagine (aiimage alias): keyless Pollinations success", async () => {
  resetDeps();
  let url = "";
  aiimage._test.setAskFree(async () => null);
  aiimage._test.setHttp({ get: async (u) => { url = u; return { status: 200, headers: { "content-type": "image/jpeg" }, data: JPEG }; }, post: async () => { throw new Error("no"); } });
  const ctx = makeCtx(["red", "car"]);
  await aiimage.onStart(ctx);
  assert.ok(url.includes("image.pollinations.ai/prompt/"));
  assert.ok(ctx._replies.some((r) => r && r.attachment));
  aiimage._test.setHttp(null);
  resetDeps();
});

test("image failure / invalid bytes: ❌ only, no attachment", async () => {
  resetDeps();
  flux._test.setDeps({
    httpGetBuffer: async () => { throw new Error("down"); }
  });
  let ctx = makeCtx(["cat"]);
  await flux.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.ok(!ctx._replies.some((r) => r && r.attachment));

  aiimage._test.setAskFree(async () => null);
  aiimage._test.setHttp({ get: async () => ({ status: 500, headers: {}, data: Buffer.from("err") }), post: async () => { throw new Error("no"); } });
  ctx = makeCtx(["cat"]);
  await aiimage.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"], "provider failure = ❌ only");
  aiimage._test.setHttp(null);
  assert.ok(!ctx._replies.some((r) => r && r.attachment));
  resetDeps();
});

test("empty prompt: usage, no API call", async () => {
  resetDeps();
  let called = false;
  flux._test.setDeps({ httpGetBuffer: async () => { called = true; return JPEG; } });
  aiimage._test.setHttp({ get: async () => { called = true; }, post: async () => { called = true; } });
  let ctx = makeCtx([]);
  await flux.onStart(ctx);
  assert.match(String(ctx._replies[0]), /Usage: _flux <prompt>/);
  ctx = makeCtx([]);
  await aiimage.onStart(ctx);
  assert.match(String(ctx._replies[0]), /কী ছবি চাও/);
  aiimage._test.setHttp(null);
  assert.equal(called, false);
  resetDeps();
});

test("aichat: default reuses gpt ladder, answer replied", async () => {
  resetDeps();
  let seen = null;
  aichat._test.setDeps({
    chatCompletion: async (messages) => {
      seen = messages;
      return "Hello from AI";
    }
  });
  const ctx = makeCtx(["hello", "there"]);
  await aichat.onStart(ctx);
  assert.equal(seen.at(-1).content, "hello there");
  assert.match(String(ctx._replies.at(-1)), /🤖 Hello from AI/);
  resetDeps();
});

test("aichat -m <model>: that model is requested", async () => {
  resetDeps();
  let body = null;
  aichat._test.setDeps({
    httpPostJson: async (url, payload) => {
      assert.equal(url, "https://text.pollinations.ai/openai");
      body = payload;
      return { choices: [{ message: { content: "Mistral answer" } }] };
    }
  });
  const ctx = makeCtx(["-m", "mistral", "hi"]);
  await aichat.onStart(ctx);
  assert.equal(body.model, "mistral");
  assert.equal(body.messages[0].content, "hi");
  assert.match(String(ctx._replies.at(-1)), /Mistral answer/);
  resetDeps();
});

test("aichat: failure ❌, empty usage, bad model ❌", async () => {
  resetDeps();
  aichat._test.setDeps({
    chatCompletion: async () => { throw new Error("busy"); }
  });
  let ctx = makeCtx(["hello"]);
  await aichat.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  assert.equal(ctx._replies.length, 0, "no error text");

  ctx = makeCtx([]);
  await aichat.onStart(ctx);
  assert.match(String(ctx._replies[0]), /Usage: _aichat/);

  ctx = makeCtx(["-m", "bad model!", "hi"]);
  await aichat.onStart(ctx);
  assert.deepEqual(ctx._reactions, ["❌"]);
  resetDeps();
});

test("zkAi: image URL + magic/size checks", () => {
  assert.ok(zkAi.imageUrl("a b", "flux").includes("model=flux"));
  assert.ok(!zkAi.imageUrl("a b", null).includes("model="));
  assert.equal(zkAi.isImageBuffer(JPEG), true);
  assert.equal(zkAi.isImageBuffer(Buffer.alloc(2000)), false);
  assert.equal(zkAi.isImageBuffer(Buffer.from([0xff, 0xd8])), false, "too small");
  const huge = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(zkAi.MAX_IMAGE_BYTES)]);
  assert.equal(zkAi.isImageBuffer(huge), false, "over size cap");
});

test("v3.4.0 AI: configs + LOADED 362", () => {
  for (const [cmd, name] of [[flux, "flux"], [aiimage, "imagine"], [aichat, "aichat"]]) {
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.author, name === "imagine" ? "Zihad" : "ZK Zihad");
    assert.equal(cmd.config.role, 0);
    assert.ok(cmd.config.category && cmd.config.description.en);
  }
  const cmdFiles = fs.readdirSync(path.join(FORK, "scripts/cmds"))
    .filter((f) => f.endsWith(".js"));
  assert.equal(cmdFiles.length, 362, "LOADED expect 362");
});
