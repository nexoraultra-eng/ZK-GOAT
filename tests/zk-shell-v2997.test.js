"use strict";

// v2.9.97 ZK shell command (original, author ZK
// Zihad): role-2 gate, protected-file refusal,
// secret redaction, 30s timeout kill, 3500-char
// cap, Running... -> edit-in-place delivery.

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");

const shell = require("../scripts/cmds/shell");
const { runShell, redactOutput, isBlockedCommand, formatResult, runningByUser } = shell._test;

function makeCtx({ args = [], role = 2, editFails = false } = {}) {
  const replies = [];
  const edits = [];
  const ctx = {
    args,
    role,
    event: { senderID: "admin-1", threadID: "t1", messageID: "m1" },
    message: {
      reply: async (text) => {
        replies.push(String(text));
        return { messageID: `reply-${replies.length}` };
      }
    },
    api: {
      editMessage: async (text, messageID) => {
        if (editFails) throw new Error("edit unsupported");
        edits.push({ text: String(text), messageID });
        return true;
      }
    }
  };
  return { ctx, replies, edits };
}

test("config: ZK Zihad shell, role 2, owner category, sh/exec/run aliases", () => {
  assert.equal(shell.config.name, "shell");
  assert.equal(shell.config.author, "ZK Zihad");
  assert.equal(shell.config.role, 2);
  assert.equal(shell.config.category, "owner");
  assert.deepEqual(shell.config.aliases, ["sh", "exec", "run"]);
});

test("role gate: role below 2 runs nothing and replies nothing", async () => {
  const { ctx, replies, edits } = makeCtx({ args: ["echo", "hi"], role: 0 });
  await shell.onStart(ctx);
  assert.equal(replies.length, 0);
  assert.equal(edits.length, 0);
});

test("no command -> usage reply", async () => {
  const { ctx, replies } = makeCtx({ args: [] });
  await shell.onStart(ctx);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Give a command/);
});

test("blocked commands are refused before anything runs", async () => {
  for (const cmd of [
    ["cat", "account.txt"],
    ["cat", ".env"],
    ["cat", "account.session.json"],
    ["cat", "session.json"],
    ["env"],
    ["printenv"],
    ["cat", "/proc/self/environ"]
  ]) {
    const { ctx, replies, edits } = makeCtx({ args: cmd });
    await shell.onStart(ctx);
    assert.equal(replies.length, 1, cmd.join(" "));
    assert.match(replies[0], /blocked/, cmd.join(" "));
    assert.equal(edits.length, 0, cmd.join(" "));
  }
});

test("isBlockedCommand leaves normal admin commands alone", () => {
  assert.equal(isBlockedCommand("npm list | grep fca"), null);
  assert.equal(isBlockedCommand("cat config.json"), null);
  assert.equal(isBlockedCommand("echo environment"), null);
  assert.equal(isBlockedCommand("grep env package.json"), null);
  assert.equal(isBlockedCommand("ls scripts/cmds"), null);
  assert.equal(isBlockedCommand("cat account.txt"), "protected-file");
  assert.equal(isBlockedCommand("env | sort"), "env-dump");
});

test("redactOutput hides home path and secret-looking values", () => {
  const home = os.homedir();
  const raw = [
    `cwd is ${home}/bot`,
    "FB_PASSWORD=hunter2secret",
    "cookie: c_user=100012345; xs=abcDEF123; datr=xyz",
    "Authorization: Bearer abcdef1234567890",
    "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart",
    "normal line stays"
  ].join("\n");
  const out = redactOutput(raw);
  assert.ok(!out.includes(home), "home path redacted");
  assert.ok(out.includes("~/bot"));
  assert.ok(!out.includes("hunter2secret"));
  assert.ok(out.includes("FB_PASSWORD=[hidden]"));
  assert.ok(!out.includes("100012345"));
  assert.ok(!out.includes("abcDEF123"));
  assert.ok(!out.includes("abcdef1234567890"));
  assert.ok(!out.includes("eyJhbGciOiJIUzI1NiJ9"));
  assert.ok(out.includes("normal line stays"));
});

test("formatResult caps the body at 3500 chars with a truncation note", () => {
  const result = {
    output: "x".repeat(20000),
    exitCode: 0,
    timedOut: false,
    overflowed: false,
    spawnError: null,
    durationMs: 1200
  };
  const text = formatResult("yes", result, { empty: "(no output)" });
  assert.ok(text.length <= 3500, `length ${text.length}`);
  assert.match(text, /output truncated/);
  assert.match(text, /\[exit 0 · 1\.2s\]$/);
});

test("formatResult redacts secrets in the echoed command header too", () => {
  const result = {
    output: "TOKEN=abc123secret",
    exitCode: 0,
    timedOut: false,
    overflowed: false,
    spawnError: null,
    durationMs: 10
  };
  const text = formatResult("echo TOKEN=abc123secret", result, { empty: "(no output)" });
  assert.ok(!text.includes("abc123secret"));
});

test("runShell captures output and exit code", async () => {
  const result = await runShell("printf 'hello-shell\\n'; exit 3");
  assert.equal(result.exitCode, 3);
  assert.match(result.output, /hello-shell/);
  assert.equal(result.timedOut, false);
});

test("runShell kills a command that passes the timeout", async () => {
  const started = Date.now();
  const result = await runShell("sleep 10", { timeoutMs: 250 });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 4000, "returned soon after the kill");
});

test("edit path: Running... reply is edited with the output", async () => {
  const { ctx, replies, edits } = makeCtx({ args: ["printf", "'zk-shell-ok\\n'"] });
  const how = await shell.onStart(ctx);
  assert.equal(how, "edited");
  assert.deepEqual(replies, ["Running..."]);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].messageID, "reply-1");
  assert.match(edits[0].text, /zk-shell-ok/);
  assert.match(edits[0].text, /\[exit 0 · /);
});

test("edit failure falls back to a fresh reply with the output", async () => {
  const { ctx, replies, edits } = makeCtx({ args: ["printf", "'fallback-ok\\n'"], editFails: true });
  const how = await shell.onStart(ctx);
  assert.equal(how, "replied");
  assert.equal(edits.length, 0);
  assert.equal(replies.length, 2);
  assert.match(replies[1], /fallback-ok/);
});

test("busy user gets the wait message instead of a second job", async () => {
  runningByUser.set("admin-1", true);
  try {
    const { ctx, replies } = makeCtx({ args: ["echo", "hi"] });
    await shell.onStart(ctx);
    assert.equal(replies.length, 1);
    assert.match(replies[0], /still running/);
  } finally {
    runningByUser.delete("admin-1");
  }
});
