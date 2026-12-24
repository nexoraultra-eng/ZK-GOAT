const assert = require("assert");

// _agent (author Zihad, pasted 2026-12-24): env wiring only, no secrets.
delete process.env.GEMINI_API_KEY;
delete process.env.GROQ_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.ZK_AGENT_GH_TOKEN;
global.GoatBot = { config: { adminBot: ["61591196174982"] }, onReply: new Map() };
const agent = require("../scripts/cmds/agent.js");

assert.equal(agent.config.name, "agent");
assert.deepEqual(agent.config.aliases, ["ag"]);
assert.equal(agent.config.author, "Zihad");
assert.equal(agent.config.role, 2);
assert.equal(agent._test.TOOLS.length, 16);
assert.deepEqual(agent._test.CFG.DEFAULT_OWNERS, ["61591196174982"]);
assert.ok(agent._test.CFG.OWNERS.includes("61591196174982"));
assert.equal(agent._test.CFG.GH_OWNER, "ventronai");
assert.equal(agent._test.CFG.GH_REPO, "zk-bot");
assert.equal(agent._test.CFG.GH_BRANCH, "main");
assert.equal(agent._test.CFG.GH_TOKEN, "");
assert.equal(agent._test.CFG.GEMINI_KEY, "");
assert.equal(agent._test.CFG.GROQ_KEY, "");
assert.equal(agent._test.CFG.OPENROUTER_KEY, "");

async function run(senderID, args = ["hello"]) {
  let out = null;
  await agent.onStart({
    api: {}, args,
    event: { senderID, threadID: "t1", body: args.join(" ") },
    message: { reply: async (t) => { out = t; return { messageID: "m1" }; } }
  });
  return out;
}

(async () => {
  // Non-owner blocked.
  assert.match(await run("999"), /Only the bot owner/);
  // Owner + no AI key -> free Pollinations fallback chat (mocked HTTP).
  const freeList = await agent._test.providers();
  assert.equal(freeList.length, 1);
  assert.equal(freeList[0].free, true);
  assert.equal(freeList[0].url, "https://text.pollinations.ai");
  let seen = null;
  agent._test.setHttpPost(async (url, body, opts) => {
    seen = { url, body, opts };
    return { data: { choices: [{ message: { role: "assistant", content: "free hello" } }] } };
  });
  assert.equal(await run("61591196174982"), "free hello");
  assert.equal(seen.url, "https://text.pollinations.ai/openai");
  assert.equal(seen.body.tools, undefined); // free chat: no tool calling
  assert.ok(!seen.opts.headers?.Authorization);
  assert.match(seen.body.messages[0].content, /free chat fallback/);
  // Env key wires a keyed provider first, free fallback stays last.
  process.env.GEMINI_API_KEY = "test-only";
  const list = await agent._test.providers();
  assert.equal(list.length, 2);
  assert.equal(list[0].model, "gemini-flash-latest");
  assert.equal(list[1].free, true);
  delete process.env.GEMINI_API_KEY;

  const ctx = { event: { threadID: "t1" }, api: { removeUserFromGroup: async () => {} }, message: { reply: async () => {} } };
  // Safety: self-edit blocked, web-after-write blocked, owner removal blocked.
  await assert.rejects(agent._test.runTool("write_file", { name: "agent.js", code: "1" }, ctx), /cannot edit itself/);
  await assert.rejects(agent._test.runTool("write_file", { name: "x.js", code: "1" }, { ...ctx, usedWeb: true }), /after reading the web/);
  await assert.rejects(agent._test.runTool("remove_member", { userID: "61591196174982" }, ctx), /Cannot remove an owner/);
  // list_files sees itself; safeFile rejects traversal.
  assert.ok((await agent._test.runTool("list_files", {}, ctx)).includes("agent.js"));
  assert.throws(() => agent._test.safeFile("../agent.js"), /Invalid file name/);
  console.log("zk-agent: all pass");
})().catch((e) => { console.error(e); process.exit(1); });
