const assert = require("assert");
global.utils = { findUid: async () => "999" };
const uid = require("../scripts/cmds/uid.js");
const run = async (event, api) => {
  let out = null;
  await uid.onStart({ api: api || {}, message: { reply: (t) => { out = t; } },
    event, args: [], getLang: (k) => uid.langs.en[k] });
  return out;
};
(async () => {
  assert.strictEqual(await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m1", senderID: "42" } }), "42");
  assert.strictEqual(await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m2", senderID: "" } },
    { getMessage: async () => ({ senderID: "77" }) }), "77");
  assert.strictEqual(await run({ senderID: "1", threadID: "t", replyToMessageId: "m3" },
    { getMessage: async () => null }), "UID not found");
  assert.strictEqual(await run({ senderID: "1", threadID: "t", mentions: { "55": "@Rahim" } }), "Rahim: 55");
  assert.strictEqual(await run({ senderID: "123", threadID: "t" }), "123");
  console.log("uid reply/tag/plain OK");
})();
