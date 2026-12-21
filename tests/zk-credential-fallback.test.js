"use strict";

/**
 * ZK Bot v2.3.2 — credential-login fallback mock tests.
 *
 * Simulates the live v2.3.1 failure (cookie login OK, Facebook
 * refuses the session for messaging [auth], no login alert to
 * approve) with mocked credential attempts — no real Facebook
 * connection and no real credentials.
 *
 * Run: node --test tests/zk-credential-fallback.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const FORK = path.join(__dirname, "..");
const { createCredentialFallback, hasCredentials } = require(path.join(FORK, "bot/login/zkCredentialFallback.js"));

const FAKE_APPSTATE = [
	{ key: "c_user", value: "100000000000001" },
	{ key: "xs", value: "fake-xs-value" },
	{ key: "datr", value: "fake-datr-value" }
];

function makeFallback(overrides = {}) {
	const logs = [];
	const fallback = createCredentialFallback({
		log: (line) => logs.push(line),
		classify: overrides.classify || ((err) => (err && err.zkClass) || "unknown"),
		isCheckpoint: overrides.isCheckpoint || ((err) => Boolean(err && err.checkpoint)),
		timeoutMs: overrides.timeoutMs || 5000,
		attemptCredentialLogin: overrides.attemptCredentialLogin || (async () => FAKE_APPSTATE)
	});
	return { fallback, logs };
}

// --- hasCredentials ---------------------------------------------------

test("hasCredentials: both set -> true", () => {
	assert.equal(hasCredentials({ email: "bot@example.com", password: "secret" }), true);
});

test("hasCredentials: only one set -> false", () => {
	assert.equal(hasCredentials({ email: "bot@example.com", password: "" }), false);
	assert.equal(hasCredentials({ email: "", password: "secret" }), false);
	assert.equal(hasCredentials({ email: "  ", password: "secret" }), false);
});

test("hasCredentials: none / missing account -> false", () => {
	assert.equal(hasCredentials({}), false);
	assert.equal(hasCredentials(null), false);
	assert.equal(hasCredentials(undefined), false);
});

// --- maybeFallback gating ----------------------------------------------

test("fallback does not trigger on network/unknown classes", async () => {
	let calls = 0;
	const { fallback } = makeFallback({
		attemptCredentialLogin: async () => { calls++; return FAKE_APPSTATE; }
	});
	for (const cls of ["network", "unknown", "rate-limit", "validation"]) {
		const r = await fallback.maybeFallback(cls);
		assert.equal(r.attempted, false, cls);
	}
	assert.equal(calls, 0);
});

test("fallback triggers on auth and returns fresh appState", async () => {
	const { fallback, logs } = makeFallback();
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, true);
	assert.equal(r.success, true);
	assert.deepEqual(r.appState, FAKE_APPSTATE);
	assert.ok(logs.some(l => l.includes("trying credential")));
	// no secret values in logs
	assert.ok(!logs.join("\n").includes("fake-xs-value"));
});

test("fallback never triggers on checkpoint class (v3.0.0)", async () => {
	const { fallback } = makeFallback();
	const r = await fallback.maybeFallback("checkpoint");
	assert.equal(r.attempted, false, "password login against a checkpointed account deepens the block");
	assert.equal(r.reason, "checkpoint-never");
	assert.equal(r.success, false);
});

test("at most one credential attempt per recovery cycle", async () => {
	let calls = 0;
	const { fallback } = makeFallback({
		attemptCredentialLogin: async () => { calls++; return FAKE_APPSTATE; }
	});
	const first = await fallback.maybeFallback("auth");
	const second = await fallback.maybeFallback("auth");
	assert.equal(first.attempted, true);
	assert.equal(second.attempted, false);
	assert.equal(second.reason, "already-attempted");
	assert.equal(calls, 1);
	// next cycle (recovery re-login / healthy) allows one more attempt
	fallback.resetCycle();
	const third = await fallback.maybeFallback("auth");
	assert.equal(third.attempted, true);
	assert.equal(calls, 2);
});

test("checkpoint/2FA on credential login falls back with clear log, no hot loop", async () => {
	let calls = 0;
	const { fallback, logs } = makeFallback({
		attemptCredentialLogin: async () => {
			calls++;
			const err = new Error("checkpoint required");
			err.checkpoint = true;
			throw err;
		}
	});
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, true);
	assert.equal(r.success, false);
	assert.ok(logs.some(l => l.includes("Checkpoint/2FA detected on credential login")));
	assert.ok(logs.some(l => l.includes("cookie path will keep retrying")));
	// second signal in the same cycle must not retry the password login
	const again = await fallback.maybeFallback("checkpoint");
	assert.equal(again.attempted, false);
	assert.equal(calls, 1);
});

test("generic credential failure logs class only and falls back", async () => {
	const { fallback, logs } = makeFallback({
		attemptCredentialLogin: async () => {
			const err = new Error("bad password for bot@example.com");
			err.zkClass = "auth";
			throw err;
		}
	});
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.success, false);
	assert.equal(r.errorClass, "auth");
	assert.ok(logs.some(l => l.includes("Credential login failed [auth]")));
	// error message (which may echo the email) is never logged
	assert.ok(!logs.join("\n").includes("bot@example.com"));
});

test("empty fbstate from credential login is a failure, not a success", async () => {
	const { fallback } = makeFallback({ attemptCredentialLogin: async () => [] });
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, true);
	assert.equal(r.success, false);
});

test("credential attempt is time-boxed (hang -> checkpoint-style fallback)", async () => {
	const { fallback, logs } = makeFallback({
		timeoutMs: 50,
		attemptCredentialLogin: () => new Promise(() => {}) // never resolves
	});
	const r = await fallback.maybeFallback("auth");
	assert.equal(r.attempted, true);
	assert.equal(r.success, false);
	assert.ok(logs.some(l => l.includes("Checkpoint/2FA detected")));
});

// --- zkEnv env mapping ---------------------------------------------------

function runZkEnv(envExtra) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-env-test-"));
	fs.copyFileSync(path.join(FORK, "zkEnv.js"), path.join(dir, "zkEnv.js"));
	fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
		prefix: "_",
		adminBot: ["61572117462630"],
		facebookAccount: { userAgent: "test-ua", email: "", password: "" }
	}, null, 2));
	const env = { ...process.env, ...envExtra };
	delete env.FB_COOKIE;
	delete env.FB_APPSTATE;
	delete env.NODE_ENV;
	const res = spawnSync(process.execPath, ["-e", "require('./zkEnv.js')"], {
		cwd: dir, env, encoding: "utf8", timeout: 30000
	});
	const config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
	fs.rmSync(dir, { recursive: true, force: true });
	return { stdout: res.stdout || "", config };
}

test("zkEnv: FB_EMAIL+FB_PASSWORD both set -> written to runtime config, values not logged", () => {
	const { stdout, config } = runZkEnv({ FB_EMAIL: "bot@example.com", FB_PASSWORD: "test-password-not-real" });
	assert.equal(config.facebookAccount.email, "bot@example.com");
	assert.equal(config.facebookAccount.password, "test-password-not-real");
	assert.ok(stdout.includes("credential login fallback enabled"));
	assert.ok(!stdout.includes("test-password-not-real"));
	assert.ok(!stdout.includes("bot@example.com"));
	// untouched user settings survive
	assert.equal(config.prefix, "_");
	assert.deepEqual(config.adminBot, ["61572117462630"]);
});

test("zkEnv: only FB_EMAIL set -> warning, credentials ignored", () => {
	const { stdout, config } = runZkEnv({ FB_EMAIL: "bot@example.com", FB_PASSWORD: "" });
	assert.equal(config.facebookAccount.email, "");
	assert.equal(config.facebookAccount.password, "");
	assert.ok(stdout.includes("must both be set"));
});

test("zkEnv: neither set -> config credentials stay empty, no fallback log", () => {
	const { stdout, config } = runZkEnv({ FB_EMAIL: "", FB_PASSWORD: "" });
	assert.equal(config.facebookAccount.email, "");
	assert.equal(config.facebookAccount.password, "");
	assert.ok(!stdout.includes("credential login fallback enabled"));
});

// --- login.js wiring (static) -------------------------------------------

test("login.js wires the fallback into verification + recovery paths", () => {
	const src = fs.readFileSync(path.join(FORK, "bot/login/login.js"), "utf8");
	assert.ok(src.includes("zkCredentialFallback.js"));
	assert.ok(src.includes("tryCredentialFallback(verifyClass)"));
	assert.ok(src.includes("getCredentialFallback().resetCycle()"));
	// v2.4.0: fresh fbstate persists via the atomic session store
	// (filterKeysAppState is applied inside persistFbstate).
	assert.ok(src.includes("persistFbstate(result.appState)"));
	// credentials are never logged
	assert.ok(!/log\.(info|warn|err|error)\([^)]*facebookAccount\.password/.test(src));
});
