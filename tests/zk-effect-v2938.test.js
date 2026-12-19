"use strict";

// v2.9.38: _effect text-effects command returns.
// Pins: catalog order (verified power-ups 1-4 first),
// name/number/alias resolution, list + reply-number ->
// "Send the text" -> next-message session flow (60s,
// author-locked, deduped across onChat/onReply), direct
// sends carrying effect name + ids for both engines,
// fetch-back verification with plain-text fallback, and
// auth failures never falling back.
//
// Run: node --test tests/zk-effect-v2938.test.js

const test = require("node:test");
const assert = require("node:assert/strict");

const effectCmd = require("../scripts/cmds/effect");
const T = effectCmd._test;

let replyStore;
function freshGlobals() {
  replyStore = new Map();
  global.GoatBot = { onReply: replyStore, config: { prefix: "_" } };
  T.pendingText.clear();
  T.processedMessages.clear();
}

function mockMessage(captured) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    }
  };
}

function mockApi(overrides = {}) {
  const reactions = [];
  const api = {
    zkEngine: "nx",
    getCurrentUserID: () => "bot1",
    setMessageReaction: async (emoji, messageID) => {
      reactions.push({ emoji, messageID });
    },
    ...overrides
  };
  return { api, reactions };
}

const baseEvent = (overrides = {}) => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  isGroup: true,
  timestamp: Date.now(),
  ...overrides
});

function effectForms(captured) {
  return captured.filter(
    (f) => f && typeof f === "object" && (f.effect || f.text_effect_id)
  );
}

// ---------- config + catalog ----------

test("config: effect command surface", () => {
  freshGlobals();
  assert.equal(effectCmd.config.name, "effect");
  assert.deepEqual(effectCmd.config.aliases, ["fx", "texteffect"]);
  assert.equal(effectCmd.config.author, "ZK Zihad");
  assert.equal(effectCmd.config.countDown, 3);
  assert.equal(effectCmd.config.role, 0);
});

test("catalog: verified power-ups first, ids 1-4", () => {
  const list = T.effectList();
  assert.equal(list.length, 10);
  assert.deepEqual(
    list.slice(0, 4).map((e) => [e.name, e.id, e.verified]),
    [
      ["love", "1", true],
      ["gift_wrap", "2", true],
      ["celebration", "3", true],
      ["fire", "4", true]
    ]
  );
  assert.equal(list[0].display, "love");
  assert.equal(list[1].display, "giftwrap");
  assert.equal(list[4].name, "magic");
  assert.equal(list[4].verified, false);
  assert.equal(list[4].fallbackId, "3");
});

test("resolveChoice: numbers, names, aliases, ids, unknown", () => {
  assert.equal(T.resolveChoice("1").name, "love");
  assert.equal(T.resolveChoice("2").name, "gift_wrap");
  assert.equal(T.resolveChoice("10").name, "anti_valentines");
  assert.equal(T.resolveChoice("love").name, "love");
  assert.equal(T.resolveChoice("giftwrap").name, "gift_wrap");
  assert.equal(T.resolveChoice("gift-wrap").name, "gift_wrap");
  assert.equal(T.resolveChoice("confetti").name, "celebration");
  assert.equal(T.resolveChoice("sparkles").name, "magic");
  assert.equal(T.resolveChoice("flame").name, "fire");
  assert.equal(T.resolveChoice("hearts").name, "love");
  assert.equal(T.resolveChoice("nope"), null);
  assert.equal(T.resolveChoice("99"), null);
  assert.equal(T.resolveChoice(""), null);
});

test("parseEffectArgs: list / prompt / send / invalid", () => {
  assert.deepEqual(T.parseEffectArgs([]), { mode: "list" });
  const prompt = T.parseEffectArgs(["love"]);
  assert.equal(prompt.mode, "prompt");
  assert.equal(prompt.effect.name, "love");
  const send = T.parseEffectArgs(["fire", "hello", "world"]);
  assert.equal(send.mode, "send");
  assert.equal(send.effect.name, "fire");
  assert.equal(send.text, "hello world");
  const byNumber = T.parseEffectArgs(["3", "yay"]);
  assert.equal(byNumber.effect.name, "celebration");
  assert.equal(byNumber.text, "yay");
  const invalid = T.parseEffectArgs(["banana", "hi"]);
  assert.equal(invalid.mode, "invalid");
  assert.equal(invalid.requested, "banana");
});

test("listBox: numbered effects + direct hint, tree box", () => {
  const box = T.listBox(T.effectList());
  assert.match(box, /┌───── Text Effects ⬤/);
  assert.match(box, /1\. ❤️ love — Hearts \/ Love/);
  assert.match(box, /2\. 🎁 giftwrap — Gift Wrap/);
  assert.match(box, /4\. 🔥 fire — Fire/);
  assert.match(box, /Reply with a number, then send the text\./);
  assert.match(box, /Direct: _effect love hello/);
});

// ---------- onStart: list ----------

test("onStart _effect: sends list and registers choose reply", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onStart({
    args: [],
    message: mockMessage(captured),
    event: baseEvent(),
    api
  });
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /1\. ❤️ love/);
  const reg = replyStore.get("sent-1");
  assert.ok(reg, "list reply registered");
  assert.equal(reg.commandName, "effect");
  assert.equal(reg.stage, "choose");
  assert.equal(reg.author, "u1");
});

// ---------- onStart: direct sends ----------

test("onStart direct: each verified effect carries name + ids, verified visible", async () => {
  freshGlobals();
  for (const [name, id] of [
    ["love", "1"],
    ["giftwrap", "2"],
    ["celebration", "3"],
    ["fire", "4"]
  ]) {
    const captured = [];
    const { api, reactions } = mockApi({
      getThreadHistory: async () => [
        { messageID: "sent-1", body: "hello", attachments: [] }
      ]
    });
    await effectCmd.onStart({
      args: [name, "hello"],
      message: mockMessage(captured),
      event: baseEvent({ messageID: `e-${name}` }),
      api
    });
    const forms = effectForms(captured);
    assert.equal(forms.length, 1, name);
    assert.equal(forms[0].body, "hello", name);
    assert.equal(forms[0].text_effect_id, id, name);
    assert.deepEqual(forms[0].text_effect_ids, [id], name);
    assert.ok(forms[0].effect, `${name}: effect name present for nx routing`);
    assert.ok(
      reactions.some((r) => r.emoji === "✅"),
      `${name}: success reaction`
    );
    assert.equal(captured.length, 1, `${name}: no fallback messages`);
  }
});

test("onStart direct magic: candidate id 5 rides along", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi(); // no history API -> ack trusted
  await effectCmd.onStart({
    args: ["magic", "sparkle time"],
    message: mockMessage(captured),
    event: baseEvent(),
    api
  });
  const forms = effectForms(captured);
  assert.equal(forms.length, 1);
  assert.equal(forms[0].effect, "magic");
  assert.equal(forms[0].text_effect_id, "5");
  assert.equal(captured.length, 1, "unavailable verify trusts the ack");
});

test("onStart invalid effect: unknown box, nothing sent with effect", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onStart({
    args: ["banana", "hi"],
    message: mockMessage(captured),
    event: baseEvent(),
    api
  });
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /Unknown effect "banana"/);
  assert.equal(effectForms(captured).length, 0);
});

test("onStart _effect love (no text): prompts and starts session", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onStart({
    args: ["love"],
    message: mockMessage(captured),
    event: baseEvent(),
    api
  });
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /Send the text for ❤️ love/);
  const session = T.pendingText.get(T.sessionKey("t1", "u1"));
  assert.ok(session, "pending session created");
  assert.equal(session.effectName, "love");
  assert.ok(session.expiresAt - session.at <= T.TEXT_TTL_MS);
  const reg = replyStore.get("sent-1");
  assert.equal(reg.stage, "text");
  assert.equal(reg.sessionId, session.id);
});

// ---------- reply-number flow ----------

test("reply-number flow: choose -> prompt -> next message gets effect", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi({
    getThreadHistory: async () => [
      { messageID: "sent-2", body: "Hlw", attachments: [] }
    ]
  });
  const message = mockMessage(captured);
  await effectCmd.onStart({ args: [], message, event: baseEvent(), api });
  const listReg = replyStore.get("sent-1");

  await effectCmd.onReply({
    event: baseEvent({ messageID: "e2", body: "4" }),
    message,
    Reply: listReg,
    api
  });
  assert.match(String(captured[1]), /Send the text for 🔥 fire/);
  const session = T.pendingText.get(T.sessionKey("t1", "u1"));
  assert.equal(session.effectName, "fire");

  const handler = await effectCmd.onChat({
    event: baseEvent({ messageID: "e3", body: "Hlw" }),
    message,
    api,
    isUserCallCommand: false
  });
  assert.equal(typeof handler, "function");
  await handler();
  const forms = effectForms(captured);
  assert.equal(forms.length, 1);
  assert.equal(forms[0].body, "Hlw");
  assert.equal(forms[0].effect, "fire");
  assert.equal(forms[0].text_effect_id, "4");
  assert.equal(T.pendingText.size, 0, "session consumed");
});

test("onReply choose: invalid replies get Invalid choice, no session", async () => {
  freshGlobals();
  for (const body of ["99", "hello", "0"]) {
    const captured = [];
    const { api } = mockApi();
    await effectCmd.onReply({
      event: baseEvent({ messageID: `e-${body}`, body }),
      message: mockMessage(captured),
      Reply: { stage: "choose", author: "u1", at: Date.now() },
      api
    });
    assert.equal(captured.length, 1, body);
    assert.match(String(captured[0]), /Invalid choice/, body);
    assert.equal(T.pendingText.size, 0, body);
  }
});

test("onReply choose: effect name reply also works", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onReply({
    event: baseEvent({ body: "giftwrap" }),
    message: mockMessage(captured),
    Reply: { stage: "choose", author: "u1", at: Date.now() },
    api
  });
  assert.match(String(captured[0]), /Send the text for 🎁 giftwrap/);
  assert.equal(T.pendingText.get(T.sessionKey("t1", "u1")).effectName, "gift_wrap");
});

test("onReply choose: expired list answers expired", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onReply({
    event: baseEvent({ body: "1" }),
    message: mockMessage(captured),
    Reply: { stage: "choose", author: "u1", at: Date.now() - T.LIST_TTL_MS - 1000 },
    api
  });
  assert.match(String(captured[0]), /This list has expired/);
  assert.equal(T.pendingText.size, 0);
});

test("author lock: another user's reply is ignored silently", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onReply({
    event: baseEvent({ senderID: "u2", body: "1" }),
    message: mockMessage(captured),
    Reply: { stage: "choose", author: "u1", at: Date.now() },
    api
  });
  assert.equal(captured.length, 0);
  assert.equal(T.pendingText.size, 0);
});

// ---------- onChat session behavior ----------

test("onChat: other user's message does not consume the session", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  T.startTextSession(baseEvent(), T.resolveChoice("love"));
  const handler = await effectCmd.onChat({
    event: baseEvent({ senderID: "u2", messageID: "e9", body: "hi" }),
    message: mockMessage(captured),
    api,
    isUserCallCommand: false
  });
  assert.equal(handler, undefined);
  assert.equal(captured.length, 0);
  assert.equal(T.pendingText.size, 1, "session still pending for its author");
});

test("onChat: expired session drops silently, nothing sent", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  const session = T.startTextSession(baseEvent(), T.resolveChoice("love"));
  session.expiresAt = Date.now() - 1000;
  const handler = await effectCmd.onChat({
    event: baseEvent({ messageID: "e10", body: "too late" }),
    message: mockMessage(captured),
    api,
    isUserCallCommand: false
  });
  assert.equal(handler, undefined);
  assert.equal(captured.length, 0);
  assert.equal(T.pendingText.size, 0, "stale session removed");
});

test("onChat: a fresh command call abandons the session", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  T.startTextSession(baseEvent(), T.resolveChoice("fire"));
  const handler = await effectCmd.onChat({
    event: baseEvent({ messageID: "e11", body: "_help" }),
    message: mockMessage(captured),
    api,
    isUserCallCommand: true
  });
  assert.equal(handler, undefined);
  assert.equal(captured.length, 0);
  assert.equal(T.pendingText.size, 0);
});

test("onChat: cancel stops the session", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  T.startTextSession(baseEvent(), T.resolveChoice("love"));
  const handler = await effectCmd.onChat({
    event: baseEvent({ messageID: "e12", body: "cancel" }),
    message: mockMessage(captured),
    api,
    isUserCallCommand: false
  });
  await handler();
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /Cancelled/);
  assert.equal(effectForms(captured).length, 0);
  assert.equal(T.pendingText.size, 0);
});

test("dedupe: onChat consumption blocks the onReply text path", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi({
    getThreadHistory: async () => [
      { messageID: "sent-2", body: "hey", attachments: [] }
    ]
  });
  const message = mockMessage(captured);
  await effectCmd.onStart({ args: ["celebration"], message, event: baseEvent(), api });
  const promptReg = replyStore.get("sent-1");

  const textEvent = baseEvent({ messageID: "e20", body: "hey" });
  const handler = await effectCmd.onChat({
    event: textEvent,
    message,
    api,
    isUserCallCommand: false
  });
  await handler();
  assert.equal(effectForms(captured).length, 1);

  // Same message now reaches onReply (handler fires both).
  await effectCmd.onReply({ event: textEvent, message, Reply: promptReg, api });
  assert.equal(effectForms(captured).length, 1, "no double send");
});

test("onReply text stage: replying to the prompt sends the effect", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi({
    getThreadHistory: async () => [
      { messageID: "sent-2", body: "yo", attachments: [] }
    ]
  });
  const message = mockMessage(captured);
  await effectCmd.onStart({ args: ["love"], message, event: baseEvent(), api });
  const promptReg = replyStore.get("sent-1");
  await effectCmd.onReply({
    event: baseEvent({ messageID: "e21", body: "yo" }),
    message,
    Reply: promptReg,
    api
  });
  const forms = effectForms(captured);
  assert.equal(forms.length, 1);
  assert.equal(forms[0].body, "yo");
  assert.equal(forms[0].effect, "love");
});

test("onReply text stage: expired session answers expired", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  const message = mockMessage(captured);
  await effectCmd.onStart({ args: ["love"], message, event: baseEvent(), api });
  const promptReg = replyStore.get("sent-1");
  const session = T.pendingText.get(T.sessionKey("t1", "u1"));
  session.expiresAt = Date.now() - 1000;
  await effectCmd.onReply({
    event: baseEvent({ messageID: "e22", body: "late" }),
    message,
    Reply: promptReg,
    api
  });
  assert.match(String(captured[1]), /Effect session expired/);
  assert.equal(effectForms(captured).length, 0);
});

// ---------- verify + fallback ----------

test("verifyTextVisible: visible / absent / unavailable verdicts", async () => {
  const { api: okApi } = mockApi({
    getThreadHistory: async () => [{ messageID: "m1", body: "hi" }]
  });
  assert.equal(await T.verifyTextVisible(okApi, "t1", "m1", "hi", { gapMs: 0 }), true);

  const { api: emptyApi } = mockApi({ getThreadHistory: async () => [] });
  assert.equal(
    await T.verifyTextVisible(emptyApi, "t1", "m1", "hi", { gapMs: 0 }),
    false
  );

  const { api: noApi } = mockApi();
  assert.equal(await T.verifyTextVisible(noApi, "t1", "m1", "hi", { gapMs: 0 }), null);

  const { api: errApi } = mockApi({
    getThreadHistory: async () => {
      throw new Error("history down");
    }
  });
  assert.equal(await T.verifyTextVisible(errApi, "t1", "m1", "hi", { gapMs: 0 }), null);
});

test("confirmed-invisible send falls back to plain text + error line", async () => {
  freshGlobals();
  const captured = [];
  const { api, reactions } = mockApi({ getThreadHistory: async () => [] });
  const result = await T.sendEffectText(
    {
      api,
      message: mockMessage(captured),
      event: baseEvent(),
      effect: T.resolveChoice("love"),
      text: "Hlw"
    },
    { verifyTextVisible: async () => false }
  );
  assert.equal(result.via, "plain-fallback");
  assert.equal(captured.length, 3);
  assert.equal(effectForms(captured).length, 1, "effect attempted first");
  assert.equal(captured[1], "Hlw", "plain text resent");
  assert.match(String(captured[2]), /Effect did not show — sent as plain text/);
  assert.ok(reactions.some((r) => r.emoji === "❌"));
});

test("effect send throws (network class): plain fallback + error line", async () => {
  freshGlobals();
  const captured = [];
  let calls = 0;
  const message = {
    reply: async (form) => {
      calls += 1;
      if (calls === 1) throw new Error("socket hang up");
      captured.push(form);
      return { messageID: `sent-${calls}`, threadID: "t1" };
    }
  };
  const { api } = mockApi();
  const result = await T.sendEffectText({
    api,
    message,
    event: baseEvent(),
    effect: T.resolveChoice("fire"),
    text: "hot"
  });
  assert.equal(result.via, "plain-fallback");
  assert.equal(captured[0], "hot");
  assert.match(String(captured[1]), /Effect did not show/);
});

test("auth failure never falls back: session error box only", async () => {
  freshGlobals();
  const captured = [];
  const message = {
    reply: async (form) => {
      if (form && typeof form === "object" && form.effect) {
        const err = new Error("session expired");
        err.zkErrorClass = "auth";
        throw err;
      }
      captured.push(form);
      return { messageID: "sent-x", threadID: "t1" };
    }
  };
  const { api, reactions } = mockApi();
  const result = await T.sendEffectText({
    api,
    message,
    event: baseEvent(),
    effect: T.resolveChoice("love"),
    text: "hi"
  });
  assert.equal(result.via, "error");
  assert.equal(captured.length, 1, "only the error box, no plain resend");
  assert.match(String(captured[0]), /Bot session problem/);
  assert.ok(reactions.some((r) => r.emoji === "❌"));
});

test("rate-limit failure answers the busy line, no fallback", async () => {
  freshGlobals();
  const captured = [];
  const message = {
    reply: async (form) => {
      if (form && typeof form === "object" && form.effect) {
        const err = new Error("throttled");
        err.zkErrorClass = "rate-limit";
        throw err;
      }
      captured.push(form);
      return { messageID: "sent-x", threadID: "t1" };
    }
  };
  const { api } = mockApi();
  const result = await T.sendEffectText({
    api,
    message,
    event: baseEvent(),
    effect: T.resolveChoice("love"),
    text: "hi"
  });
  assert.equal(result.via, "error");
  assert.match(String(captured[0]), /rate limiting/);
});

test("overlong text is rejected with a clear line", async () => {
  freshGlobals();
  const captured = [];
  const { api } = mockApi();
  await effectCmd.onStart({
    args: ["love", "x".repeat(T.MAX_TEXT_LEN + 1)],
    message: mockMessage(captured),
    event: baseEvent(),
    api
  });
  assert.equal(effectForms(captured).length, 0);
  assert.match(String(captured[0]), /Text too long/);
});
