"use strict";

/**
 * ZK Bot v3.4.3 — fresh-cookie boot + angry-react unsend.
 *
 * Live bug 2026-12-22 11:04 +06: operator pushed a fresh
 * account.txt cookie, but boot reused the warm session file
 * ("newer than account.txt" — mirror restore rewrites it at
 * boot), the session was refused and login deferred 349 min.
 * Fix: account.txt content hash tracked in session/mirror
 * meta; changed content wins over warm session and ends
 * budget deferral + checkpoint quiet. Refused warm session
 * + different account cookie also wins (migration boot).
 *
 * Angry: live admin 😡 arrived with admin id in senderID
 * and skip-role fired. Admin proof now accepted from either
 * id field; bot ownership by bot UID string (either field)
 * or sent-message registry; member 😡 does nothing.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const budget = require(path.join(FORK, "bot/login/zkLoginBudget.js"));
const angry = require(path.join(FORK, "bot/handler/zkAngryUnsend.js"));

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-v343-"));
}
const WARM = [
	{ key: "c_user", value: "61597770214321" },
	{ key: "xs", value: "warm-xs" },
	{ key: "fr", value: "warm-fr" }
];
const FRESH = [
	{ key: "c_user", value: "61597770214321" },
	{ key: "xs", value: "fresh-xs" },
	{ key: "fr", value: "fresh-fr" }
];
function writeJson(file, data) {
	fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
function setMtime(file, ms) {
	const d = new Date(ms);
	fs.utimesSync(file, d, d);
}
function setup({ account = FRESH, sessionMeta = {}, history = [] } = {}) {
	const dir = tmpDir();
	const accountFile = path.join(dir, "account.txt");
	const sessionFile = path.join(dir, "account.session.json");
	const backupFile = path.join(dir, "latest.json");
	writeJson(accountFile, account);
	writeJson(sessionFile, { savedAt: 5000, appState: WARM, loginHistory: history, ...sessionMeta });
	// Live shape: session file mtime NEWER than account.txt.
	setMtime(accountFile, 1000);
	setMtime(sessionFile, 9000);
	return { dir, accountFile, sessionFile, backupFile };
}

// ---------- fresh cookie by content hash ----------

test("changed account.txt hash wins over newer warm session", () => {
	const oldHash = store.accountTextHash(JSON.stringify(WARM, null, 2));
	const files = setup({ sessionMeta: { accountHash: oldHash } });
	const choice = store.chooseAppStateSource(files);
	assert.equal(choice.source, "account");
	assert.equal(choice.freshCookie, true);
	assert.equal(choice.accountChanged, true);
});

test("unchanged account.txt hash keeps warm session (normal deploy)", () => {
	const sameHash = store.accountTextHash(JSON.stringify(FRESH, null, 2));
	const files = setup({ sessionMeta: { accountHash: sameHash } });
	const choice = store.chooseAppStateSource(files);
	assert.equal(choice.source, "session");
	assert.notEqual(choice.freshCookie, true);
});

test("bot-persisted account.txt does not read as operator change", () => {
	const persistedHash = store.accountTextHash(JSON.stringify(FRESH, null, 2));
	const files = setup({
		sessionMeta: {
			accountHash: store.accountTextHash("operator-old"),
			persistedAccountHash: persistedHash
		}
	});
	const choice = store.chooseAppStateSource(files);
	assert.equal(choice.source, "session");
});

test("stored hash from mirror meta (option) detects change", () => {
	const files = setup();
	const choice = store.chooseAppStateSource({
		...files,
		storedAccountHash: store.accountTextHash("previous-repo-cookie")
	});
	assert.equal(choice.source, "account");
	assert.equal(choice.freshCookie, true);
});

test("refused warm session + different account cookie wins (no stored hash)", () => {
	const now = Date.now();
	const files = setup({
		history: [{ at: now - 60000, kind: "session-refused", fingerprint: store.appStateFingerprint(WARM) }]
	});
	const choice = store.chooseAppStateSource({ ...files, nowMs: now });
	assert.equal(choice.source, "account");
	assert.equal(choice.freshCookie, true);
});

test("quiet warm session + different account cookie wins", () => {
	const now = Date.now();
	const files = setup();
	const choice = store.chooseAppStateSource({
		...files,
		nowMs: now,
		quietState: { untilMs: now + 3600000, fingerprint: store.appStateFingerprint(WARM) }
	});
	assert.equal(choice.source, "account");
	assert.equal(choice.freshCookie, true);
});

test("healthy warm session + stale different repo cookie still wins", () => {
	const files = setup();
	const choice = store.chooseAppStateSource(files);
	assert.equal(choice.source, "session");
});

test("refused warm session + SAME account cookie does not fake fresh", () => {
	const now = Date.now();
	const files = setup({
		account: WARM,
		history: [{ at: now - 60000, kind: "session-refused", fingerprint: store.appStateFingerprint(WARM) }]
	});
	const choice = store.chooseAppStateSource({ ...files, nowMs: now });
	assert.notEqual(choice.freshCookie, true);
});

test("noteAccountHash records boot hash, persist preserves it", () => {
	const files = setup();
	const hash = store.accountTextHash("boot-seen");
	assert.equal(store.noteAccountHash({ sessionFile: files.sessionFile, accountHash: hash }).recorded, true);
	assert.equal(store.readSessionFile(files.sessionFile).accountHash, hash);
	const res = store.persistAppState({
		accountFile: files.accountFile,
		sessionFile: files.sessionFile,
		backupFile: files.backupFile,
		appState: FRESH,
		accountHash: hash
	});
	assert.equal(res.sessionWritten, true);
	const after = store.readSessionFile(files.sessionFile);
	assert.equal(after.accountHash, hash, "boot-seen hash preserved across persist");
	assert.ok(after.persistedAccountHash, "bot-written hash tracked separately");
	// Next boot with bot-written account.txt: no false change.
	const choice = store.chooseAppStateSource(files);
	assert.notEqual(choice.accountChanged, true);
});

test("fresh cookie bypasses login budget deferral", () => {
	const now = Date.now();
	const history = [{ at: now - 60000, kind: "boot", fingerprint: "a".repeat(64) }];
	const deferred = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: "a".repeat(64) });
	assert.equal(deferred.allowed, false);
	// v3.4.5: bypass only for a fingerprint never attempted
	// in the window (A/B/A alternation cannot mint bypasses).
	const fresh = budget.evaluateLoginBudget(history, {
		nowMs: now, fingerprint: "b".repeat(64), freshCookie: true
	});
	assert.equal(fresh.allowed, true);
	assert.equal(fresh.reason, "fresh-cookie");
});

test("login.js wires fresh cookie into quiet + budget + hash mirror", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /storedAccountHash:/);
	assert.match(src, /currentBootFreshCookie\s*\?\s*\{ action: "clear", reason: "fresh-cookie" \}/);
	assert.match(src, /freshCookie: currentBootFreshCookie/);
	assert.match(src, /noteAccountHash/);
	const remote = fs.readFileSync(path.join(FORK, "bot/login/zkRemoteSession.js"), "utf8");
	assert.match(remote, /accountHash/);
});

// ---------- angry-react unsend ----------

const BOT = "61597770214321";
const ADMIN = "61591196174982";
const MEMBER = "61578640776510";

function mockApi() {
	const calls = [];
	return {
		calls,
		__zkUnsendThreadAware: true,
		unsendMessage: async (messageID, threadID) => { calls.push([messageID, threadID]); },
		getCurrentUserID: () => BOT
	};
}
function angryEvent(over = {}) {
	return {
		type: "message_reaction",
		reaction: "\u{1F621}",
		messageID: "mid.1",
		threadID: "thread.1",
		userID: ADMIN,
		senderID: BOT,
		...over
	};
}

test("admin angry on bot message unsends (normal field order)", async () => {
	angry._test.reset();
	const api = mockApi();
	const ok = await angry.handleAngryUnsend({
		event: angryEvent(), role: 2, roles: { [ADMIN]: 2, [BOT]: 0 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, true);
	assert.deepEqual(api.calls, [["mid.1", "thread.1"]]);
});

test("admin angry unsends when admin id is in senderID (live shape)", async () => {
	angry._test.reset();
	angry.noteBotMessage("mid.2");
	const api = mockApi();
	const ok = await angry.handleAngryUnsend({
		event: angryEvent({ messageID: "mid.2", userID: MEMBER, senderID: ADMIN }),
		role: 0, roles: { [MEMBER]: 0, [ADMIN]: 2 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, true);
	assert.equal(api.calls.length, 1);
});

test("bot UID in userID field proves ownership", async () => {
	angry._test.reset();
	const api = mockApi();
	const ok = await angry.handleAngryUnsend({
		event: angryEvent({ messageID: "mid.3", userID: BOT, senderID: ADMIN }),
		role: 0, roles: { [BOT]: 0, [ADMIN]: 1 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, true);
});

test("member angry on bot message does nothing", async () => {
	angry._test.reset();
	angry.noteBotMessage("mid.4");
	const api = mockApi();
	const ok = await angry.handleAngryUnsend({
		event: angryEvent({ messageID: "mid.4", userID: MEMBER, senderID: BOT }),
		role: 0, roles: { [MEMBER]: 0, [BOT]: 0 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, false);
	assert.equal(api.calls.length, 0);
});

test("admin angry on member message does not unsend", async () => {
	angry._test.reset();
	const api = mockApi();
	const ok = await angry.handleAngryUnsend({
		event: angryEvent({ messageID: "mid.5", userID: ADMIN, senderID: MEMBER }),
		role: 2, roles: { [ADMIN]: 2, [MEMBER]: 0 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, false);
	assert.equal(api.calls.length, 0);
});

test("registry proves ownership for api.sendMessage sends (trackApi)", async () => {
	angry._test.reset();
	const api = mockApi();
	api.sendMessage = async () => ({ messageID: "mid.6" });
	angry.trackApi(api);
	await api.sendMessage("hi", "thread.1");
	const ok = await angry.handleAngryUnsend({
		event: angryEvent({ messageID: "mid.6", userID: ADMIN, senderID: MEMBER }),
		role: 2, roles: { [ADMIN]: 2, [MEMBER]: 0 },
		api, botID: BOT, log: () => {}
	});
	assert.equal(ok, true);
});

test("version pin 3.4.5", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.4.5");
});
