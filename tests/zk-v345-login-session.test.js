"use strict";
/**
 * ZK Bot v3.4.5 batch C — login/session surgical fixes.
 * Listen-path checkpoint quiet + session-refused record,
 * registry reset on relogin, cookie '=' split, no secrets
 * written back to config.json, fresh-cookie reset, quiet
 * null-fingerprint, budget fresh-cookie window rule,
 * loginRetryTimer latest-reason, mirror timeout/mutex/
 * trailing/savedAt/accountHash, instance-lock heartbeat,
 * persister api slot, bounded send pacing + effect pacer,
 * startBot single-flight + watcher-once.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(FORK, p), "utf8");
const loginSrc = read("bot/login/login.js");
const budget = require(path.join(FORK, "bot/login/zkLoginBudget.js"));
const quiet = require(path.join(FORK, "bot/login/zkCheckpointQuiet.js"));
const remote = require(path.join(FORK, "bot/login/zkRemoteSession.js"));
const lock = require(path.join(FORK, "bot/login/zkInstanceLock.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const { createSendPacer, createTypingThrottler } = require(path.join(FORK, "bot/login/zkSendPacing.js"));
const { sendEffectReply, resetEffectRotation } = require(path.join(FORK, "scripts/cmds/assets/zkEffectReply.js"));

const VALID_STATE = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "xs-value" },
	{ key: "fr", value: "fr-value" }
];
const CFG = { token: "t", repo: "o/session-private", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "zk-v345c-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeGithubRepo() {
	const files = new Map();
	const state = { puts: 0, gets: 0, inFlight: 0, maxInFlight: 0 };
	const fetchFn = async (url, init = {}) => {
		state.inFlight += 1;
		state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
		try {
			await sleep(5);
			const match = String(url).match(/\/contents\/(.+?)(?:\?|$)/);
			const filePath = match ? decodeURIComponent(match[1]) : "";
			if (!init.method || init.method === "GET") {
				state.gets += 1;
				const entry = files.get(filePath);
				if (!entry)
					return { ok: false, status: 404, json: async () => ({}) };
				return {
					ok: true, status: 200,
					json: async () => ({ content: Buffer.from(entry.text, "utf8").toString("base64"), sha: entry.sha })
				};
			}
			const body = JSON.parse(init.body);
			const entry = files.get(filePath);
			if (entry && body.sha !== entry.sha)
				return { ok: false, status: 409, json: async () => ({}) };
			files.set(filePath, {
				text: Buffer.from(body.content, "base64").toString("utf8"),
				sha: `sha-${++state.puts}`
			});
			return { ok: true, status: 200, json: async () => ({}) };
		} finally {
			state.inFlight -= 1;
		}
	};
	return { fetchFn, files, state };
}

// ---------- login.js source pins ----------

test("login: listen-path checkpoint enters quiet + records session-refused in setSessionDeadStatus", () => {
	const body = loginSrc.slice(loginSrc.indexOf("function setSessionDeadStatus"), loginSrc.indexOf("function writeConfigWithoutSecrets"));
	assert.match(body, /errorClass === "checkpoint" \|\| errorClass === "auth"/);
	assert.match(body, /SESSION_REFUSED_KIND/);
	assert.match(body, /hasSessionRefusal/, "record is deduped per fingerprint/window");
	assert.match(body, /enterCheckpointQuiet\(\)/);
});

test("login: relogin resets onFirstChat/onAnyEvent/commandFilesPath registries", () => {
	for (const name of ["onFirstChat", "onAnyEvent", "commandFilesPath", "eventCommandsFilesPath"])
		assert.match(loginSrc, new RegExp(`global\\.GoatBot\\.${name} = \\[\\];`), name);
});

test("login: cookie-string splits on first '=' only; missing account.txt statSync guarded", () => {
	assert.match(loginSrc, /const eqIndex = i\.indexOf\('='\);/);
	assert.doesNotMatch(loginSrc, /const \[key, value\] = i\.split\('='\);/);
	assert.match(loginSrc, /try \{ return fs\.statSync\(dirAccount\)\.mtimeMs; \} catch/);
	assert.doesNotMatch(loginSrc, /^let latestChangeContentAccount = fs\.statSync/m);
});

test("login: secrets are never written back to config.json", () => {
	assert.doesNotMatch(loginSrc, /writeFileSync\(global\.client\.dirConfig, JSON\.stringify\(global\.GoatBot\.config/);
	assert.equal((loginSrc.match(/writeConfigWithoutSecrets\(\);/g) || []).length, 4, "all four config writes go through the sanitizer");
	const helper = loginSrc.slice(loginSrc.indexOf("function writeConfigWithoutSecrets"), loginSrc.indexOf("// Legacy/global entry point"));
	assert.match(helper, /"email", "password", "2FASecret"/);
	assert.match(helper, /onDisk\[key\]/, "on-disk values preserved, in-memory secrets never serialized");
});

test("login: currentBootFreshCookie reset at top of getAppStateToLogin", () => {
	const body = loginSrc.slice(loginSrc.indexOf("async function getAppStateToLogin"));
	assert.match(body.slice(0, 600), /currentBootFreshCookie = false;/);
});

test("login: loginRetryTimer always clear+reschedule with latest reason", () => {
	assert.doesNotMatch(loginSrc, /if \(!loginRetryTimer\)/);
	assert.match(loginSrc, /function scheduleLoginRetry\(delayMs, onFire\) \{\s*\n\s*if \(loginRetryTimer\) \{\s*\n\s*clearTimeout\(loginRetryTimer\);/);
	assert.equal((loginSrc.match(/scheduleLoginRetry\(/g) || []).length, 4, "helper + unavailable/quiet/budget sites");
});

test("login: session persister uses a mutable api slot", () => {
	assert.match(loginSrc, /let sessionPersisterApi = null;/);
	assert.match(loginSrc, /if \(api\)\s*\n\s*sessionPersisterApi = api;/);
	assert.match(loginSrc, /const liveApi = sessionPersisterApi;/);
	assert.match(loginSrc, /scheduleSessionPersist\(sessionPersisterApi\);/, "timer reschedules from the slot, not a stale closure");
});

test("login: startBot single-flight guard; account watcher armed once", () => {
	assert.match(loginSrc, /let startBotInFlight = null;/);
	assert.match(loginSrc, /if \(startBotInFlight\)\s*\n\s*return startBotInFlight;/);
	assert.match(loginSrc, /async function startBotOnce\(loginWithEmail\)/);
	assert.match(loginSrc, /autoReloginWhenChangeAccount && !accountWatcherArmed/);
	assert.match(loginSrc, /accountWatcherArmed = true;/);
});

// ---------- quiet / budget units ----------

test("quiet: null fingerprint keeps quiet, different fingerprint clears, expired clears", () => {
	const fp = "a".repeat(64);
	const state = { enteredAtMs: 0, untilMs: 10 * 3600000, reason: "checkpoint", fingerprint: fp };
	assert.equal(quiet.evaluateQuietState(state, null, 3600000).action, "quiet");
	assert.equal(quiet.evaluateQuietState(state, undefined, 3600000).action, "quiet");
	assert.equal(quiet.evaluateQuietState(state, fp, 3600000).action, "quiet");
	assert.deepEqual(quiet.evaluateQuietState(state, "b".repeat(64), 3600000), { action: "clear", reason: "fresh-cookie" });
	assert.deepEqual(quiet.evaluateQuietState(state, null, 10 * 3600000), { action: "clear", reason: "expired" });
});

test("budget: fresh-cookie bypass only for a fingerprint never attempted in window", () => {
	const now = 1700000000000;
	const fpA = "a".repeat(64);
	const fpB = "b".repeat(64);
	const history = [{ at: now - 60000, kind: "boot", fingerprint: fpA }];
	// Same fingerprint re-supplied (hash-flagged fresh) — no bypass.
	const same = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: fpA, freshCookie: true });
	assert.equal(same.allowed, false);
	assert.equal(same.reason, "budget-exhausted");
	// Never-attempted fingerprint — bypass, flag or not.
	assert.equal(budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: fpB, freshCookie: true }).reason, "fresh-cookie");
	assert.equal(budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: fpB }).reason, "fresh-cookie");
	// A/B/A alternation: A was attempted in window even though B was last.
	const alternating = [
		{ at: now - 120000, kind: "boot", fingerprint: fpA },
		{ at: now - 60000, kind: "boot", fingerprint: fpB }
	];
	assert.equal(budget.evaluateLoginBudget(alternating, { nowMs: now, fingerprint: fpA }).allowed, false);
	// No fingerprint proves nothing — no bypass.
	assert.equal(budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: null, freshCookie: true }).allowed, false);
	// Attempt aged out of the window — fresh again.
	const old = [{ at: now - 7 * 3600000, kind: "boot", fingerprint: fpA }];
	assert.equal(budget.evaluateLoginBudget(old, { nowMs: now, fingerprint: fpA, freshCookie: true }).reason, "fresh-cookie");
});

// ---------- mirror ----------

test("mirror: fetch is time-boxed with an AbortController signal", async () => {
	let sawSignal = false;
	const hangingFetch = (url, init = {}) => new Promise((_, reject) => {
		sawSignal = Boolean(init.signal);
		init.signal.addEventListener("abort", () => reject(new Error("aborted")));
	});
	const result = await remote.restoreRemoteSession({
		config: { ...CFG, fetchTimeoutMs: 20 }, fetchFn: hangingFetch,
		sessionFile: path.join(tmpDir(), "account.session.json")
	});
	assert.equal(sawSignal, true);
	assert.equal(result.restored, false);
	assert.match(result.reason, /^error:/);
});

test("mirror: pushes are serialized (no concurrent GitHub round-trips)", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: Date.now()
	});
	const gh = fakeGithubRepo();
	const opts = { sessionFile, quietFile: path.join(dir, "q.json"), fetchFn: gh.fetchFn, config: CFG, force: true };
	const [a, b] = await Promise.all([remote.pushRemoteSession(opts), remote.pushRemoteSession(opts)]);
	assert.equal(a.pushed, true);
	assert.equal(b.pushed, true);
	assert.equal(gh.state.maxInFlight, 1, "push mutex serializes GET-sha/PUT pairs");
	fs.rmSync(dir, { recursive: true, force: true });
});

test("mirror: throttled push schedules a trailing push that delivers the newest state", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "q.json");
	const realNow = Date.now();
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: realNow - 120000
	});
	const gh = fakeGithubRepo();
	const first = await remote.pushRemoteSession({
		sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: realNow - 120000
	});
	assert.equal(first.pushed, true);
	// Session rotates inside the 60s gap (injected clock):
	// the push is throttled but a trailing push is armed.
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE.map((i) => i.key === "xs" ? { ...i, value: "xs-rotated" } : i),
		nowMs: realNow - 60100
	});
	const throttled = await remote.pushRemoteSession({
		sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: realNow - 60100
	});
	assert.equal(throttled.pushed, false);
	assert.equal(throttled.reason, "throttled");
	assert.equal(throttled.trailingScheduled, true);
	const putsBefore = gh.state.puts;
	for (let i = 0; i < 40 && gh.state.puts === putsBefore; i++)
		await sleep(50);
	assert.ok(gh.state.puts > putsBefore, "trailing push fired after the gap");
	const payload = remote.decodeRemoteSession(gh.files.get(CFG.remotePath).text, "k");
	assert.equal(payload.appState.find((i) => i.key === "xs").value, "xs-rotated", "trailing push mirrored the newest session");
	remote._resetPushStateForTests();
	fs.rmSync(dir, { recursive: true, force: true });
});

test("mirror restore: missing savedAt rejected, future savedAt clamped, accountHash from winning side", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const quietFile = path.join(dir, "q.json");
	const now = Date.now();
	const localHash = "1".repeat(64);
	const remoteHash = "2".repeat(64);
	// Local session (older) carrying the local hash.
	fs.writeFileSync(sessionFile, store.serializeSessionFile(VALID_STATE, [], now - 3600000, { accountHash: localHash }));

	const gh = fakeGithubRepo();
	const seedRemote = (payload) => {
		gh.files.set(CFG.remotePath, { text: remote.encodeRemoteSession(payload, "k"), sha: "sha-seed" });
	};

	// Missing savedAt: rejected, local file untouched.
	seedRemote({ appState: VALID_STATE, loginHistory: [], accountHash: remoteHash });
	let result = await remote.restoreRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now });
	assert.equal(result.restored, false);
	assert.equal(result.reason, "remote-invalid-savedAt");

	// Future savedAt: clamped to now, remote wins, remote hash wins.
	seedRemote({ savedAt: now + 10 * 365 * 24 * 3600000, appState: VALID_STATE, loginHistory: [], accountHash: remoteHash });
	result = await remote.restoreRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now });
	assert.equal(result.restored, true);
	assert.equal(result.savedAtMs, now, "future savedAt clamped to now");
	assert.equal(result.accountHash, remoteHash, "winning (remote) side hash");
	assert.equal(store.readSessionFile(sessionFile).savedAtMs, now);
	assert.equal(store.readSessionFile(sessionFile).accountHash, remoteHash);

	// Local newer: local hash wins, losing remote hash ignored.
	seedRemote({ savedAt: now - 7200000, appState: VALID_STATE, loginHistory: [], accountHash: "3".repeat(64) });
	result = await remote.restoreRemoteSession({ sessionFile, quietFile, fetchFn: gh.fetchFn, config: CFG, nowMs: now });
	assert.equal(result.restored, false);
	assert.equal(result.reason, "local-newer");
	assert.equal(result.accountHash, remoteHash, "winning (local) side hash, not the losing remote one");
	fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- instance lock ----------

test("lock: heartbeat 30s / fresh window 180s; heartbeat ticks are single-flight", async () => {
	assert.equal(lock.HEARTBEAT_MS, 30000);
	assert.equal(lock.LOCK_FRESH_MS, 180000);
	assert.equal(lock.lockIsFresh({ instanceId: "x", heartbeatAtMs: 0 }, 179999), true);
	assert.equal(lock.lockIsFresh({ instanceId: "x", heartbeatAtMs: 0 }, 180000), false);

	let tick = null;
	let fetches = 0;
	let releaseFetch;
	const hangingFetch = () => {
		fetches += 1;
		return new Promise((resolve) => { releaseFetch = resolve; });
	};
	const stop = lock.startLockHeartbeat({
		config: CFG, instanceId: "me", fetchFn: hangingFetch,
		setIntervalFn: (fn) => { tick = fn; return { unref() {} }; },
		clearIntervalFn: () => {}
	});
	tick();
	tick();
	tick();
	assert.equal(fetches, 1, "overlapping ticks skip while a heartbeat is in flight");
	releaseFetch({ ok: false, status: 404, json: async () => ({}) });
	await sleep(10);
	// After the in-flight heartbeat settles (PUT starts), a
	// new tick may run again.
	releaseFetch({ ok: true, status: 200, json: async () => ({}) });
	await sleep(10);
	tick();
	assert.ok(fetches >= 2, "ticks resume after the previous heartbeat settles");
	stop();
});

// ---------- send pacing ----------

test("pacing: stale non-command drops after TTL, command reply still waits for its token", async () => {
	const pacer = createSendPacer({ perThreadMs: 0, perMinute: 600, burst: 1, queueTtlMs: 50 });
	assert.deepEqual(await pacer.acquire("t1"), { dropped: false });
	const stale = pacer.acquire("t2"); // token in ~100ms, TTL 50ms
	const command = pacer.acquire("t3", { command: true });
	assert.deepEqual(await stale, { dropped: true, reason: "stale" });
	assert.deepEqual(await command, { dropped: false });
});

test("pacing: queue cap drops excess non-command immediately", async () => {
	const pacer = createSendPacer({ perThreadMs: 0, perMinute: 60, burst: 1, queueTtlMs: 30, maxQueue: 2 });
	const p1 = pacer.acquire("a");
	const p2 = pacer.acquire("b");
	const p3 = pacer.acquire("c");
	assert.deepEqual(await p3, { dropped: true, reason: "queue-full" });
	assert.deepEqual(await p1, { dropped: false });
	assert.deepEqual(await p2, { dropped: true, reason: "stale" });
	assert.equal(pacer.getState().pendingAcquires, 0);
});

test("pacing: idle thread maps are pruned (send + typing)", async () => {
	let t = 1000000;
	const pacer = createSendPacer({ perThreadMs: 1000, perMinute: 6000, burst: 50, now: () => t });
	for (let i = 0; i < 20; i++)
		await pacer.acquire(`thread-${i}`);
	assert.equal(pacer.getState().threadsTracked, 20);
	t += 2000; // past the per-thread gap: all idle
	assert.equal(pacer.getState().threadsTracked, 0);

	const typing = createTypingThrottler({ minGapMs: 8000, now: () => t });
	for (let i = 0; i < 20; i++)
		assert.equal(typing.tryAcquire(`thread-${i}`), true);
	assert.equal(typing.getState().threadsTracked, 20);
	t += 9000;
	assert.equal(typing.getState().threadsTracked, 0);
});

test("effect reply: acquires the send pacer on the native path; dropped verdict skips the send", async () => {
	resetEffectRotation();
	const acquired = [];
	let nativeCalls = 0;
	const api = {
		__zkSendPacer: () => ({
			acquire: async (threadID) => { acquired.push(threadID); return { dropped: false }; }
		}),
		zkNative: {
			sendTextEffect: async () => { nativeCalls += 1; return { messageID: "m1", verified: true }; }
		}
	};
	const event = { threadID: "t1", messageID: "m0" };
	const message = { reply: async () => { throw new Error("plain fallback must not run"); } };
	const result = await sendEffectReply({ api, event, message }, "hello");
	assert.equal(result.messageID, "m1");
	assert.deepEqual(acquired, ["t1"], "native effect send drew from the pacer");
	assert.equal(nativeCalls, 1);

	const droppingApi = {
		__zkSendPacer: () => ({ acquire: async () => ({ dropped: true, reason: "stale" }) }),
		zkNative: { sendTextEffect: async () => { nativeCalls += 1; return { messageID: "m2" }; } }
	};
	assert.equal(await sendEffectReply({ api: droppingApi, event, message }, "hello"), null);
	assert.equal(nativeCalls, 1, "dropped verdict: no native send, no plain fallback burst");
});
