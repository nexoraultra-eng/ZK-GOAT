const assert = require("assert");

// _meta: user-pasted file (author Zihad), keys env-only, keyless Pollinations.
delete process.env.GROQ_API_KEY;
delete process.env.OPENROUTER_API_KEY;
global.GoatBot = { onReply: new Map() };
const meta = require("../scripts/cmds/meta.js");

assert.equal(meta.config.name, "meta");
assert.equal(meta.config.author, "Zihad");
assert.deepEqual(meta.config.aliases, ["metaai"]);
assert.equal(meta._test.KEYS.groq, "");
assert.equal(meta._test.KEYS.openrouter, "");

const calls = [];
meta._test.setHttp({
  get: async (url) => {
    calls.push(["GET", url]);
    if (url.includes("news.google.com"))
      return { data: "<item><title>Headline A</title><pubDate>Thu, 24 Dec 2026</pubDate></item>" };
    if (url.includes("image.pollinations.ai"))
      return { data: Buffer.from("jpg") };
    throw new Error("unexpected GET " + url);
  },
  post: async (url, body) => {
    calls.push(["POST", url, body.model]);
    return { data: { choices: [{ message: { content: "hello answer" } }] } };
  }
});

function fakeApi(sent, reactions) {
  return {
    sendMessage: (t, threadID, cb) => {
      sent.push(t);
      if (t && t.attachment) { t.attachment.resume(); t.attachment.on("end", () => cb && cb(null, { messageID: "r" + sent.length })); }
      else if (cb) cb(null, { messageID: "r" + sent.length });
    },
    setMessageReaction: (e) => reactions.push(e)
  };
}

(async () => {
  // keyless ask -> Pollinations, no auth
  const ans = await meta._test.ask([{ role: "user", content: "hi" }]);
  assert.equal(ans, "hello answer");
  assert.ok(calls.some(c => c[1] === "https://text.pollinations.ai/openai"));

  // photo without key -> honest error
  await assert.rejects(
    () => meta._test.ask([{ role: "user", content: "x" }], { image: true }),
    /key is needed to read pictures/);

  // news RSS parse
  const n = await meta._test.news("cricket");
  assert.match(n, /Headline A/);

  // run: chat + memory + reset
  const sent = [], reactions = [];
  const api = fakeApi(sent, reactions);
  const event = { threadID: "t1", messageID: "m1", senderID: "u1" };
  await meta._test.run(api, event, "hello", "meta");
  assert.equal(sent[sent.length - 1], "hello answer");
  assert.equal(meta._test.memory.get("t1_u1").length, 2);
  await meta._test.run(api, event, "reset", "meta");
  assert.match(sent[sent.length - 1], /cleared/);
  assert.equal(meta._test.memory.has("t1_u1"), false);

  // empty input -> help
  await meta._test.run(api, event, "", "meta");
  assert.match(sent[sent.length - 1], /Meta AI/);

  // imagine -> image attachment sent
  await meta._test.run(api, event, "imagine a cat", "meta");
  assert.ok(calls.some(c => String(c[1]).includes("image.pollinations.ai")));
  assert.ok(sent.some(s => s && s.body === "🎨" && s.attachment));

  console.log("zk-meta ok");
})().catch(e => { console.error(e); process.exit(1); });
