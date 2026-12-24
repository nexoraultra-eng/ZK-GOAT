"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
global.GoatBot = { config: { prefix: "_", adminBot: ["61591196174982"] }, onReply: new Map() };
const imagine = require("../scripts/cmds/imagine.js");
const JPEG = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]), Buffer.alloc(4096,7)]);
let seq = 0;
function ctx(args, senderID = "999") {
  const replies = [], reactions = [];
  return { args, event: { threadID: "1", senderID, messageID: "m1", mentions: {} },
    message: { reply: async (m) => { replies.push(m); return { messageID: "r" + (++seq) }; },
      reaction: async (e) => reactions.push(e), unsend: async () => {} },
    _replies: replies, _reactions: reactions };
}
test("config: imagine Zihad v2.5 aliases, env keys empty by default", () => {
  assert.equal(imagine.config.name, "imagine");
  assert.equal(imagine.config.author, "Zihad");
  assert.equal(imagine.config.version, "2.5");
  for (const a of ["aiimg","aipic","draw","aiimage"]) assert.ok(imagine.config.aliases.includes(a), a);
  const src = fs.readFileSync(path.join(__dirname, "../scripts/cmds/imagine.js"), "utf8");
  assert.ok(!/sk-[A-Za-z0-9]|AIza|hf_[A-Za-z0-9]/.test(src), "no secret in code");
  assert.match(src, /process\.env\.GEMINI_API_KEY/);
  assert.match(src, /process\.env\.CLOUDFLARE_API_TOKEN/);
});
test("status: Pollinations on keyless, CF locked", async () => {
  const c = ctx(["status"]); await imagine.onStart(c);
  assert.match(String(c._replies[0]), /Pollinations/);
  assert.match(String(c._replies[0]), /🔒/);
});
test("lock/unlock: admin only", async () => {
  const f = path.join(os.tmpdir(), "zk-imagine-lock-" + Date.now() + ".json");
  imagine._test.setLockFile(f);
  let c = ctx(["unlock"], "999"); await imagine.onStart(c);
  assert.match(String(c._replies[0]), /শুধু বট এডমিন/);
  assert.equal(imagine._test.isCfLocked(), true);
  c = ctx(["unlock"], "61591196174982"); await imagine.onStart(c);
  assert.equal(imagine._test.isCfLocked(), false);
  c = ctx(["lock"], "61591196174982"); await imagine.onStart(c);
  assert.equal(imagine._test.isCfLocked(), true);
  fs.rmSync(f, { force: true });
});
test("style+size: -anime -wide reaches Pollinations URL, zkFreeAI enhance used", async () => {
  let url = "", enhanced = false;
  imagine._test.setAskFree(async () => { enhanced = true; return "a cat, anime style"; });
  imagine._test.setHttp({ get: async (u) => { url = u; return { status: 200, headers: { "content-type": "image/jpeg" }, data: JPEG }; },
    post: async () => { throw new Error("no"); } });
  const c = ctx(["a","cat","-anime","-wide"]); await imagine.onStart(c);
  assert.equal(enhanced, true);
  assert.ok(url.includes("width=1344") && url.includes("height=768"), url);
  assert.ok(c._replies.some(r => r && r.attachment));
  imagine._test.setHttp(null);
});
test("failure: ❌ only, no raw error text", async () => {
  imagine._test.setAskFree(async () => null);
  imagine._test.setHttp({ get: async () => ({ status: 500, headers: {}, data: Buffer.from("secret-error") }),
    post: async () => { throw new Error("secret-error"); } });
  const c = ctx(["cat","-raw"]); await imagine.onStart(c);
  assert.deepEqual(c._reactions, ["❌"]);
  assert.ok(!c._replies.some(r => String(r && r.body || r).includes("secret-error")));
  imagine._test.setHttp(null);
});
test("empty: usage, no call", async () => {
  let called = false;
  imagine._test.setHttp({ get: async () => { called = true; }, post: async () => { called = true; } });
  const c = ctx([]); await imagine.onStart(c);
  assert.match(String(c._replies[0]), /কী ছবি চাও/);
  assert.equal(called, false);
  imagine._test.setHttp(null);
});
test("402 free limit: waits retry-after then succeeds smaller/model fallback", async () => {
  let calls = 0; const urls = [];
  imagine._test.setAskFree(async () => null);
  imagine._test.setHttp({ get: async (u) => { calls++; urls.push(u);
      if (calls === 1) return { status: 500, headers: {}, data: Buffer.from(JSON.stringify({error:{message:"Free limit. Retry after 1s"}})) };
      return { status: 200, headers: { "content-type": "image/jpeg" }, data: JPEG }; },
    post: async () => { throw new Error("no"); } });
  const c = ctx(["cat","-raw","-4k"]); await imagine.onStart(c);
  assert.ok(urls[0].includes("width=3840") && urls[0].includes("model=sana"), urls[0]);
  assert.ok(c._replies.some(r => r && r.attachment));
  imagine._test.setHttp(null);
});
