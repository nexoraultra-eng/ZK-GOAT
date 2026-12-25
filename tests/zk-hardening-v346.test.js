"use strict";
const assert = require("assert");
const quiet = require("../bot/login/zkCheckpointQuiet");
const budget = require("../bot/login/zkLoginBudget");
const token = require("../fb-chat-api/fca-zk/tokenRefresh");
const info = require("../fb-chat-api/fca-zk/info");
assert.strictEqual(quiet.DEFAULT_QUIET_HOURS, 72);
assert.strictEqual(budget.LOGIN_BUDGET_WINDOW_MS, 24 * 3600 * 1000);
assert.strictEqual(token.DEFAULT_TOKEN_REFRESH_MS, 24 * 3600 * 1000);
assert.strictEqual(token.AUTH_REFRESH_MIN_GAP_MS, 2 * 60 * 60 * 1000);
assert.strictEqual(info.INFO_CACHE_TTL_MS, 6 * 60 * 60 * 1000);
assert.strictEqual(info.THREAD_LIST_REFRESH_MS, 60 * 60 * 1000);
assert.strictEqual(info.THREAD_LIST_INVALIDATE_MIN_GAP_MS, 5 * 60 * 1000);
// fresh cookie still ends quiet
const st = { enteredAtMs: 0, untilMs: Date.now() + 48 * 3600 * 1000, reason: "checkpoint", fingerprint: "a".repeat(64) };
assert.strictEqual(quiet.evaluateQuietState(st, "b".repeat(64)).action, "clear");
// invalidate rate limit
let now = 1000000;
const api = info.createInfo({}, {}, {}, { now: () => now });
assert.strictEqual(api.invalidateThreadListCache(), true);
assert.strictEqual(api.invalidateThreadListCache(), false);
now += 301000;
assert.strictEqual(api.invalidateThreadListCache(), true);
console.log("zk-hardening-v346 ok");
