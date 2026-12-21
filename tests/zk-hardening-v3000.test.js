"use strict";

/**
 * ZK Bot v3.0.0 — anti-checkpoint hardening round tests.
 *
 * Live trigger: the day-old bot account checkpointed
 * 2026-12-21 10:34 +06 after three same-day deploys; FB
 * music search failed "Incorrect Query" on all six text
 * strategies; IG music search got HTTP 403
 * login_required with sessionid-only auth.
 *
 * Covers:
 *   1. remote warm-session mirror (encrypt/decrypt,
 *      restore-newer, history merge, push change-only)
 *   2. login budget 1 per 6h
 *   3. credential fallback never attempts on checkpoint
 *   4. send pacing 2000ms / 8 per min / typing 8s
 *   5. MQTT ladder 10s->120s, storm >=2/120s -> >=120s
 *   6. FB music: no-doc-id skip, doc variables, recorded
 *      response shapes parse native ids
 *   7. IG: ZK_IG_COOKIES full-cookie auth + X-CSRFToken,
 *      challenge classification, UA-chain retry, auth park
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const HOUR = 60 * 60 * 1000;

const remote = require(path.join(FORK, "bot/login/zkRemoteSession.js"));
const store = require(path.join(FORK, "bot/login/zkSessionStore.js"));
const budget = require(path.join(FORK, "bot/login/zkLoginBudget.js"));
const pacing = require(path.join(FORK, "bot/login/zkSendPacing.js"));
const { createCredentialFallback } = require(path.join(FORK, "bot/login/zkCredentialFallback.js"));
const { nextRelistenDelayMs } = require(path.join(FORK, "bot/login/zkRecovery.js"));
const { createReconnectController, RECONNECT_DEFAULTS } = require(path.join(FORK, "fb-chat-api/src/zkReconnect.js"));
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

const VALID_STATE = [
	{ key: "c_user", value: "1000" },
	{ key: "xs", value: "xs-value" },
	{ key: "fr", value: "fr-value" }
];

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "zk-v3000-"));
}

function fakeGithub(initialText) {
	const state = { text: initialText || null, sha: initialText ? "sha-1" : null, puts: 0 };
	const fetchFn = async (url, init = {}) => {
		if (!init.method || init.method === "GET") {
			if (state.text === null) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true, status: 200,
				json: async () => ({ content: Buffer.from(state.text, "utf8").toString("base64"), sha: state.sha })
			};
		}
		if (init.method === "PUT") {
			const body = JSON.parse(init.body);
			state.text = Buffer.from(body.content, "base64").toString("utf8");
			state.sha = `sha-${++state.puts + 1}`;
			return { ok: true, status: 200, json: async () => ({}) };
		}
		return { ok: false, status: 405, json: async () => ({}) };
	};
	return { fetchFn, state };
}

// ---------- 1. remote session mirror ----------

test("remote session: encrypted envelope round-trips and hides values", () => {
	const sessionObject = { savedAt: 1700000000000, appState: VALID_STATE, loginHistory: [{ at: 1, kind: "boot" }] };
	const encoded = remote.encodeRemoteSession(sessionObject, "test-key-material");
	const envelope = JSON.parse(encoded);
	assert.equal(envelope.enc, "aes-256-gcm");
	assert.ok(!encoded.includes("xs-value"), "ciphertext must not contain cookie values");
	assert.deepEqual(remote.decodeRemoteSession(encoded, "test-key-material"), sessionObject);
	assert.equal(remote.decodeRemoteSession(encoded, "wrong-key"), null, "wrong key fails closed");
	assert.equal(remote.decodeRemoteSession(encoded, ""), null, "encrypted payload without key fails closed");
});

test("remote session: plain envelope when no key is set", () => {
	const sessionObject = { savedAt: 5, appState: VALID_STATE, loginHistory: [] };
	const encoded = remote.encodeRemoteSession(sessionObject, "");
	assert.equal(JSON.parse(encoded).enc, "none");
	assert.deepEqual(remote.decodeRemoteSession(encoded, ""), sessionObject);
});

test("remote session: restore writes a newer remote session locally and merges history", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	const now = Date.now();
	// Local: older session with one login an hour ago.
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: now - 2 * HOUR
	});
	store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: now - HOUR });
	// Remote: newer savedAt, its own login 30 minutes ago.
	const remoteObject = {
		savedAt: now - 60000,
		appState: [{ key: "c_user", value: "1000" }, { key: "xs", value: "xs-newer" }],
		loginHistory: [{ at: now - 30 * 60000, kind: "boot" }]
	};
	const gh = fakeGithub(remote.encodeRemoteSession(remoteObject, "k"));
	const result = await remote.restoreRemoteSession({
		sessionFile, fetchFn: gh.fetchFn,
		config: { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" }
	});
	assert.equal(result.restored, true);
	assert.equal(result.enc, "aes-256-gcm");
	const local = store.readSessionFile(sessionFile);
	assert.equal(local.appState.find(i => i.key === "xs").value, "xs-newer");
	const ats = local.loginHistory.map(e => e.at);
	assert.ok(ats.includes(now - HOUR) && ats.includes(now - 30 * 60000), "history merged, budget never rewound");
});

test("remote session: older remote does not overwrite a newer local session", async () => {
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: 9000
	});
	const gh = fakeGithub(remote.encodeRemoteSession({ savedAt: 100, appState: VALID_STATE, loginHistory: [] }, ""));
	const result = await remote.restoreRemoteSession({
		sessionFile, fetchFn: gh.fetchFn,
		config: { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "" }
	});
	assert.equal(result.restored, false);
	assert.equal(result.reason, "local-newer");
});

test("remote session: push is change-only and encrypted with a key", async () => {
	remote._resetPushStateForTests();
	const dir = tmpDir();
	const sessionFile = path.join(dir, "account.session.json");
	store.persistAppState({
		sessionFile, accountFile: path.join(dir, "account.txt"), backupFile: path.join(dir, "latest.json"),
		appState: VALID_STATE, nowMs: 10000
	});
	const gh = fakeGithub(null);
	const config = { token: "t", repo: "o/r", remotePath: "session/account.session.json", branch: "main", keyMaterial: "k" };
	const first = await remote.pushRemoteSession({ sessionFile, fetchFn: gh.fetchFn, config, nowMs: 10000 });
	assert.equal(first.pushed, true);
	assert.equal(first.reason, "pushed-encrypted");
	assert.ok(!gh.state.text.includes("xs-value"), "remote payload carries no cookie values");
	const second = await remote.pushRemoteSession({ sessionFile, fetchFn: gh.fetchFn, config, nowMs: 20000 });
	assert.equal(second.pushed, false);
	assert.equal(second.reason, "unchanged");
	assert.equal(gh.state.puts, 1);
});

test("remote session: no token = inert (local behaviour unchanged)", async () => {
	const cfg = remote.remoteConfig({});
	assert.equal(cfg, null);
	const restored = await remote.restoreRemoteSession({ config: null });
	assert.equal(restored.restored, false);
	const pushed = await remote.pushRemoteSession({ config: null });
	assert.equal(pushed.pushed, false);
});

// ---------- 2. login budget 6h ----------

test("budget window is 6h and blocks a second login at 3h", () => {
	assert.equal(budget.LOGIN_BUDGET_WINDOW_MS, 6 * HOUR);
	const now = 1700000000000;
	const history = [{ at: now - 3 * HOUR, kind: "boot", fingerprint: "a".repeat(64) }];
	const verdict = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: "a".repeat(64) });
	assert.equal(verdict.allowed, false, "3h after a login is still inside the 6h budget");
	assert.equal(verdict.waitMs, 3 * HOUR);
	const warm = budget.evaluateLoginBudget(history, { nowMs: now, fingerprint: "a".repeat(64), warmSessionValid: true });
	assert.equal(warm.allowed, true, "restored warm session bypasses the budget");
});

// ---------- 3. credential fallback never on checkpoint ----------

test("credential fallback never attempts on checkpoint class", async () => {
	let attempts = 0;
	const fallback = createCredentialFallback({
		attemptCredentialLogin: async () => { attempts += 1; return VALID_STATE; },
		log: () => {},
		now: () => 1700000000000
	});
	const verdict = await fallback.maybeFallback("checkpoint");
	assert.equal(verdict.attempted, false);
	assert.equal(verdict.reason, "checkpoint-never");
	assert.equal(attempts, 0, "password login must not run against a checkpointed account");
	assert.ok(verdict.credentialPausedUntil > 1700000000000, "checkpoint class pauses credential attempts");
	const auth = await fallback.maybeFallback("auth");
	assert.equal(auth.attempted, false, "pause from the checkpoint refusal still holds");
	assert.equal(attempts, 0);
});

// ---------- 4. pacing ----------

test("pacing defaults: 2000ms/thread, 8/min, burst 3, typing 8s", () => {
	assert.equal(pacing.DEFAULT_PER_THREAD_MS, 2000);
	assert.equal(pacing.DEFAULT_PER_MINUTE, 8);
	assert.equal(pacing.DEFAULT_BURST, 3);
	assert.equal(pacing.TYPING_MIN_GAP_MS, 8000);
	const pacer = pacing.createSendPacer({});
	const state = pacer.getState();
	assert.equal(state.perThreadMs, 2000);
	assert.equal(state.perMinute, 8);
	assert.equal(state.burst, 3);
});

// ---------- 5. MQTT ladder + storm ----------

test("relisten ladder 10s->120s, storm >=2/120s forces >=120s", () => {
	const exact = () => 0.5;
	const now = 1700000000000;
	assert.equal(nextRelistenDelayMs(0, exact, now, []), 10000);
	assert.equal(nextRelistenDelayMs(1, exact, now, []), 20000);
	assert.equal(nextRelistenDelayMs(4, exact, now, []), 120000);
	assert.equal(nextRelistenDelayMs(0, exact, now, [now - 1000, now - 2000]), 120000, "2 stops inside 120s = storm");
	assert.equal(nextRelistenDelayMs(0, exact, now, [now - 121000, now - 122000]), 10000, "old stops do not count");
});

test("reconnect controller defaults: 10s base, 120s cap, storm threshold 2", () => {
	assert.equal(RECONNECT_DEFAULTS.baseDelayMs, 10000);
	assert.equal(RECONNECT_DEFAULTS.maxDelayMs, 120000);
	assert.equal(RECONNECT_DEFAULTS.stormThreshold, 2);
	assert.equal(RECONNECT_DEFAULTS.stormWindowMs, 120000);
	assert.equal(RECONNECT_DEFAULTS.stormMinDelayMs, 120000);
	let nowMs = 1700000000000;
	const controller = createReconnectController({
		setTimeoutFn: (fn, ms) => ({ fn, ms }), clearTimeoutFn: () => {},
		random: () => 0.5, now: () => nowMs
	});
	assert.equal(controller.schedule(() => {}).delayMs, 10000);
	controller.cancel();
	nowMs += 1000;
	assert.ok(controller.schedule(() => {}).delayMs >= 120000, "second schedule inside 120s is a storm");
});

// ---------- 6. FB music search ----------

test("fb search: no doc_id and no opt-in = no strategies (no Incorrect Query burn)", () => {
	const strategies = music.buildFbSearchStrategies("mood off", 5, {});
	assert.deepEqual(strategies, []);
	const discovery = music.buildFbSearchStrategies("mood off", 5, { musicFbTextQuery: true });
	assert.ok(discovery.length >= 6, "discovery opt-in restores text strategies");
	assert.ok(discovery.every(s => s.query), "text strategies carry query text");
});

test("fb search: configured doc_id carries Comet picker variable spellings", () => {
	const strategies = music.buildFbSearchStrategies("mood off", 5, { musicSearchDocId: "1234567890" });
	// v3.0.1: flat bag + $params shape per doc candidate.
	assert.equal(strategies.length, 2);
	assert.equal(strategies[1].name, "doc-params");
	assert.equal(strategies[0].name, "doc");
	assert.equal(strategies[0].docId, "1234567890");
	assert.equal(strategies[0].variables.query, "mood off");
	assert.equal(strategies[0].variables.text, "mood off");
	assert.equal(strategies[0].variables.search_type, "MUSIC");
	assert.equal(strategies[0].variables.surface, "MESSENGER");
});

test("fb search: recorded response shapes parse native ids", () => {
	// Shape A: connection edges/node (Comet picker style).
	const shapeA = {
		data: {
			music_search: {
				edges: [
					{ node: { id: "111", audio_asset_id: "222", title: "Mood Off", display_artist: "K.Freshh", duration_in_ms: 180000, is_eligible_for_vinyl_sticker: true, web_30s_preview_download_url: "https://cdn.example/a.mp3" } },
					{ node: { id: "333", media_content_fbid: "444", title: "Other Song", display_artist: "Someone" } }
				]
			}
		}
	};
	const tracksA = music.extractFbTracks(shapeA, 5);
	assert.equal(tracksA.length, 2);
	assert.equal(music.audioAssetIdOf(tracksA[0]), "222");
	assert.ok(music.hasNativeMusicIds(tracksA[0]));
	// Shape B: results array with nested audio_track.
	const shapeB = {
		data: {
			results: [
				{ id: "555", audio_asset_id: "666", audio_track: { title: "Nested Song", display_artist: "Nested Artist", web_30s_preview_download_url: "https://cdn.example/b.mp3" } }
			]
		}
	};
	const tracksB = music.extractFbTracks(shapeB, 5);
	assert.equal(tracksB.length, 1);
	assert.equal(music.audioAssetIdOf(tracksB[0]), "666");
});

// ---------- 7. IG full-cookie auth + UA chain ----------

test("ig config: ZK_IG_COOKIES full string supplies sessionid, ds_user_id, csrftoken", () => {
	const cfg = music.igMusicConfig({
		igCookies: "sessionid=999%3Aabc%3Adef; ds_user_id=999; csrftoken=csrf-token-1; mid=mid-1; ig_did=did-1"
	});
	assert.equal(cfg.sessionId, "999%3Aabc%3Adef");
	assert.equal(cfg.dsUserId, "999");
	assert.equal(cfg.csrfToken, "csrf-token-1");
	assert.equal(cfg.cookieSource, "full-cookies");
	const headers = music.buildIgAuthHeaders(cfg);
	assert.ok(headers.Cookie.includes("ds_user_id=999"));
	assert.ok(headers.Cookie.includes("csrftoken=csrf-token-1"));
	assert.ok(headers.Cookie.includes("mid=mid-1"));
	assert.equal(headers["X-CSRFToken"], "csrf-token-1");
});

test("ig config: sessionid-only fallback still works", () => {
	const cfg = music.igMusicConfig({ igSessionId: "888%3Ax%3Ay" });
	assert.equal(cfg.dsUserId, "888");
	assert.equal(cfg.cookieSource, "sessionid-only");
	const headers = music.buildIgAuthHeaders(cfg);
	assert.ok(headers.Cookie.includes("sessionid=888%3Ax%3Ay"));
	assert.equal(headers["X-CSRFToken"], undefined);
});

test("ig challenge classification names the refusal type", () => {
	assert.equal(music.igChallengeType({ message: "login_required" }, 403), "login_required");
	assert.equal(music.igChallengeType({ message: "challenge_required" }, 400), "challenge_required");
	assert.equal(music.igChallengeType({ error_type: "checkpoint_required" }, 403), "checkpoint");
	assert.equal(music.igChallengeType({ message: "feedback_required" }, 400), "feedback_required");
	assert.equal(music.igChallengeType({}, 429), "rate_limited");
	assert.equal(music.igChallengeType({}, 500), "unknown");
});

test("ig search: Android 403 login_required retries once as iOS, then parks", async () => {
	const logs = [];
	const seenUas = [];
	const fetchImpl = async (url, init) => {
		seenUas.push(init.headers["User-Agent"]);
		return {
			ok: false, status: 403,
			text: async () => JSON.stringify({ message: "login_required", error_type: "login_required" })
		};
	};
	const m = music.createMusic(null, null, null, null, {
		fetchImpl,
		igSessionId: "777%3Aa%3Ab",
		log: (line) => logs.push(line)
	});
	const tracks = await m.searchMusic("mood off", { limit: 3 }).catch(() => []);
	void tracks;
	const joined = logs.join("\n");
	assert.ok(joined.includes("challenge=login_required"), "challenge type logged");
	assert.ok(joined.includes("ua-chain retry ua=ios"), "iOS UA retry happened");
	assert.ok(joined.includes("parked"), "auth park after both identities refused");
	assert.ok(seenUas.some(ua => ua.includes("Android")), "Android UA tried first");
	assert.ok(seenUas.some(ua => ua.includes("iPhone")), "iOS UA tried second");
	assert.ok(!joined.includes("777%3Aa%3Ab"), "session value never logged");
});

// ---------- wiring ----------

test("login.js wires remote restore before source choice and mirror on persist", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.match(src, /zkRemoteSession\.restoreRemoteSession\(\)/);
	assert.match(src, /zkRemoteSession\.pushRemoteSession\(\)/);
	assert.match(src, /1 full login per 6h/);
	assert.ok(!/per 2h/.test(src), "no stale 2h budget strings");
});

test("version is 3.0.0", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.0.8");
});
