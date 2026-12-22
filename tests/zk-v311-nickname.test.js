"use strict";

// v3.1.1 — bot nickname on group join (ZK Zihad,
// 2026-12-21 18:25 +06: welcome message arrived but the
// "ZK Bot💀" nickname never appeared).
//
// Root causes pinned here:
// 1. welcome.js fired api.changeNickname without await /
//    catch / log, so every failure was silent.
// 2. FCA ZK changeNickname posted to the invented
//    /messaging/set_thread_nickname/ + thread_fbid shape
//    instead of the legacy Mercury wire
//    (save_thread_nickname + thread_or_other_fbid), and a
//    200 with a non-JSON body counted as success.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const FORK = path.join(__dirname, "..");
const { createActions } = require("../fb-chat-api/fca-zk/actions");
const zkErrors = require("../fb-chat-api/src/zkErrors");

test("v3.1.1 version", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.2.9");
});

// ---------------- welcome handler ----------------

function loadWelcome(nickNameBot) {
  global.utils = {
    getTime: () => "12",
    drive: {},
    getPrefix: () => "_"
  };
  global.temp = {};
  global.GoatBot = { config: { nickNameBot } };
  const full = require.resolve("../scripts/events/welcome.js");
  delete require.cache[full];
  return require(full);
}

function getLangOf(welcome) {
  return (key, ...args) => {
    let text = (welcome.langs.en && welcome.langs.en[key]) || key;
    args.forEach((a, i) => { text = text.replace(`%${i + 1}`, a); });
    return text;
  };
}

function botJoinEvent() {
  return {
    logMessageType: "log:subscribe",
    threadID: "999",
    logMessageData: {
      addedParticipants: [{ userFbId: "111", fullName: "ZK Bot" }]
    }
  };
}

function captureLogs(t) {
  const logs = [];
  t.mock.method(console, "log", (...args) => {
    logs.push(args.map(String).join(" "));
  });
  return logs;
}

async function runBotJoin(t, { nickNameBot = "ZK Bot💀", changeNickname, send } = {}) {
  const welcome = loadWelcome(nickNameBot);
  const logs = captureLogs(t);
  const order = [];
  const sent = [];
  const nickCalls = [];
  const handler = await welcome.onStart({
    threadsData: { get: async () => ({ settings: {}, data: {} }) },
    message: {
      send: async (form) => {
        order.push("send");
        sent.push(form);
        if (send) return send(form);
        return { messageID: "m1" };
      }
    },
    event: botJoinEvent(),
    api: {
      getCurrentUserID: () => "111",
      changeNickname: async (nick, threadID, userID) => {
        order.push("nickname");
        nickCalls.push({ nick, threadID, userID });
        if (changeNickname) return changeNickname(nick, threadID, userID, nickCalls.length);
        return undefined;
      }
    },
    getLang: getLangOf(welcome)
  });
  assert.equal(typeof handler, "function");
  return { handler, logs, order, sent, nickCalls };
}

test("welcome: bot join sends welcome, sets nickname, logs ok=yes", async (t) => {
  const { handler, logs, order, sent, nickCalls } = await runBotJoin(t);
  const result = await handler();
  assert.deepEqual(result, { messageID: "m1" });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Thank you for inviting me/);
  assert.deepEqual(order, ["send", "nickname"]);
  assert.deepEqual(nickCalls, [{ nick: "ZK Bot💀", threadID: "999", userID: "111" }]);
  assert.ok(
    logs.some((l) => l === "[ZK Welcome] nickname set thread=999 ok=yes attempt=1"),
    `expected ok=yes log, got: ${logs.join(" | ")}`
  );
});

test("welcome: nickname failure logs fbCode, retries after 3s, then ok=yes", async (t) => {
  const err = new Error(
    "Trying to change user nickname of a thread that doesn't exist. Have at least one message in the thread before trying to change the user nickname."
  );
  err.code = 1357031;
  const { handler, logs, nickCalls } = await runBotJoin(t, {
    changeNickname: async (nick, threadID, userID, callNo) => {
      if (callNo === 1) throw err;
      return undefined;
    }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = handler();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(nickCalls.length, 1, "retry must wait for the 3s delay");
  t.mock.timers.tick(3000);
  await pending;
  assert.equal(nickCalls.length, 2);
  assert.ok(
    logs.some((l) => /\[ZK Welcome\] nickname set thread=999 ok=no attempt=1 error=.*fbCode=1357031/.test(l)),
    `expected ok=no attempt=1 log with fbCode, got: ${logs.join(" | ")}`
  );
  assert.ok(
    logs.some((l) => l === "[ZK Welcome] nickname set thread=999 ok=yes attempt=2"),
    `expected ok=yes attempt=2 log, got: ${logs.join(" | ")}`
  );
});

test("welcome: nickname fails twice — logged, welcome still sent, handler resolves", async (t) => {
  const { handler, logs, sent, nickCalls } = await runBotJoin(t, {
    changeNickname: async () => {
      const err = new Error("Trying to change nickname of user isn't in thread");
      err.code = 1545014;
      throw err;
    }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = handler();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(3000);
  await pending; // must not throw
  assert.equal(sent.length, 1);
  assert.equal(nickCalls.length, 2);
  assert.ok(
    logs.some((l) => /ok=no attempt=2 error=.*fbCode=1545014/.test(l)),
    `expected ok=no attempt=2 log, got: ${logs.join(" | ")}`
  );
});

test("welcome: no nickNameBot configured — nickname untouched", async (t) => {
  const { handler, logs, sent, nickCalls } = await runBotJoin(t, { nickNameBot: null });
  await handler();
  assert.equal(sent.length, 1);
  assert.equal(nickCalls.length, 0);
  assert.equal(logs.filter((l) => l.includes("nickname set")).length, 0);
});

test("welcome: welcome send failure still attempts nickname, then send error propagates", async (t) => {
  const sendErr = new Error("send failed");
  const { handler, logs, nickCalls } = await runBotJoin(t, {
    send: async () => { throw sendErr; }
  });
  await assert.rejects(handler(), /send failed/);
  assert.equal(nickCalls.length, 1);
  assert.ok(logs.some((l) => l.includes("ok=yes attempt=1")));
});

// ---------------- FCA ZK changeNickname ----------------

function jsonRes(obj, status = 200) {
  return { status, body: JSON.stringify(obj) };
}

function makeActions(handler) {
  const calls = [];
  const http = {
    buildCommonForm: () => ({}),
    postForm: async (url, form) => {
      calls.push({ url, form });
      return handler(url, form, calls);
    }
  };
  const session = { getCurrentUserID: () => "111", userID: "111" };
  return { actions: createActions(session, http, null, null), calls };
}

test("fca-zk changeNickname: legacy save_thread_nickname wire is primary", async () => {
  const { actions, calls } = makeActions(async () => jsonRes({ payload: {} }));
  await actions.changeNickname("ZK Bot💀", "999", "111");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/messaging\/save_thread_nickname\/\?source=thread_settings&dpr=1$/);
  assert.equal(calls[0].form.thread_or_other_fbid, "999");
  assert.equal(calls[0].form.participant_id, "111");
  assert.equal(calls[0].form.nickname, "ZK Bot💀");
});

test("fca-zk changeNickname: fb error on primary falls back to set_thread_nickname", async () => {
  const { actions, calls } = makeActions(async (url) => {
    if (url.includes("save_thread_nickname")) return jsonRes({ error: 1545014 });
    return jsonRes({ payload: {} });
  });
  await actions.changeNickname("Bee", "999", "222");
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/messaging\/set_thread_nickname\/$/);
  assert.equal(calls[1].form.thread_fbid, "999");
  assert.equal(calls[1].form.participant_id, "222");
  assert.equal(calls[1].form.nickname, "Bee");
});

test("fca-zk changeNickname: non-JSON 200 on primary is failure, fallback runs", async () => {
  const { actions, calls } = makeActions(async (url) => {
    if (url.includes("save_thread_nickname"))
      return { status: 200, body: "<html><head><title>Facebook</title></head></html>" };
    return jsonRes({ payload: {} });
  });
  await actions.changeNickname("Bee", "999", "222");
  assert.equal(calls.length, 2);
});

test("fca-zk changeNickname: both routes fail — error carries fb text, fbCode and HTTP path", async () => {
  const { actions } = makeActions(async (url) => {
    if (url.includes("save_thread_nickname")) return jsonRes({ error: 1357031 });
    return { status: 500, body: "oops" };
  });
  await assert.rejects(
    actions.changeNickname("Bee", "999", "222"),
    (err) => {
      assert.match(err.message, /changeNickname failed:/);
      assert.match(err.message, /doesn't exist/);
      assert.match(err.message, /fbCode=1357031/);
      assert.match(err.message, /fallback set_thread_nickname: HTTP 500 from Facebook endpoint \/messaging\/set_thread_nickname\//);
      assert.equal(err.code, 1357031);
      return true;
    }
  );
});

test("fca-zk changeNickname: auth verdict never falls back", async () => {
  const { actions, calls } = makeActions(async () => jsonRes({ error: 1357004 }));
  try {
    await assert.rejects(
      actions.changeNickname("Bee", "999", "222"),
      (err) => {
        assert.equal(err.zkErrorClass, "auth");
        assert.equal(err.code, 1357004);
        return true;
      }
    );
    assert.equal(calls.length, 1, "no fallback request after an auth verdict");
  } finally {
    zkErrors.setSessionState("live");
  }
});
