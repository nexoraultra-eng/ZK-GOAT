"use strict";

/**
 * v3.2.3 session-continuation budget fix tests (by ZK Zihad).
 * Live bug (2026-12-22 00:37 +06, instance hnrf7): the warm
 * session restored from the mirror (enc=aes-256-gcm, session
 * file valid, cookie keys present), then "[ZK LoginGuard]
 * Login budget exhausted (1 full login per 6h; 1 in window)
 * — deferring login by 317 minutes." The bot sat offline
 * holding a living session: the budget treated the
 * continuation as a full login because the cookie pre-check
 * returned "unknown", and every warm boot had been recorded
 * as a full login in the mirrored history.
 *
 * Fix contract pinned here:
 *   1. warm session + budget exhausted -> continuation
 *      attempted immediately, no deferral (probe "unknown"
 *      included — inconclusive never defers a living
 *      session);
 *   2. warm session auth-refused + budget exhausted ->
 *      deferral (the refusal is recorded and returns the
 *      cookie to the budget gate, across restarts via the
 *      mirrored history);
 *   3. no warm session + budget exhausted -> deferral;
 *   4. a successful continuation records no budget entry —
 *      the persisted/mirrored history is unchanged, and
 *      continuation entries never count even if present.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const budget = require(path.join(ROOT, "bot/login/zkLoginBudget.js"));
const store = require(path.join(ROOT, "bot/login/zkSessionStore.js"));
const remote = require(path.join(ROOT, "bot/login/zkRemoteSession.js"));

const HOUR = 60 * 60 * 1000;
const FP = "a".repeat(64);
const FP_OTHER = "b".repeat(64);
const NOW = 1700000000000;
// The live shape: one full login 43 minutes ago (the 317
// minutes of deferral = 360 - 43).
const EXHAUSTED = [{ at: NOW - 43 * 60000, kind: "boot", fingerprint: FP }];

function gate(history, input) {
	// Mirror of the login.js gate: continuation decision
	// first, then the budget with the continuation flag.
	const decision = budget.evaluateWarmSessionContinuation({
		history,
		fingerprint: FP,
		nowMs: NOW,
		...input
	});
	const verdict = budget.evaluateLoginBudget(history, {
		nowMs: NOW,
		fingerprint: FP,
		sessionContinuation: decision.continuation
	});
	return { decision, verdict };
}

// ---------- 1. warm session + exhausted budget: attempt now ----------

test("v3.2.3: warm session + budget exhausted -> continuation attempts immediately (probe unknown)", () => {
	// Sanity: without the continuation the budget really is
	// exhausted with the live 317-minute wait.
	const cold = budget.evaluateLoginBudget(EXHAUSTED, { nowMs: NOW, fingerprint: FP });
	assert.equal(cold.allowed, false);
	assert.equal(cold.waitMs, 1397 * 60000); // v3.4.6: 24h cold-login budget

	for (const probeStatus of ["unknown", "valid"]) {
		for (const source of ["session", "backup"]) {
			const { decision, verdict } = gate(EXHAUSTED, { source, probeStatus });
			assert.equal(decision.continuation, true, `${source}/${probeStatus} continues`);
			assert.equal(verdict.allowed, true, "no deferral for a living session");
			assert.equal(verdict.reason, "session-continuation");
			assert.equal(verdict.waitMs, 0);
		}
	}
});

test("v3.2.3: mirrored history cannot defer a continuation (restore round-trip)", () => {
	// The exact live path: history mirrored to the private
	// repo, restored on the next deploy, session file valid
	// — the continuation still proceeds at once.
	const sessionObject = {
		savedAt: NOW - 60000,
		appState: [{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }],
		loginHistory: EXHAUSTED
	};
	const envelope = remote.encodeRemoteSession(sessionObject, "test-key");
	const decoded = remote.decodeRemoteSession(envelope, "test-key");
	assert.ok(decoded, "mirror envelope decodes");
	const parsed = store.parseSessionFile(JSON.stringify(decoded));
	assert.ok(parsed, "restored session structurally valid");
	const { verdict } = gate(parsed.loginHistory, { source: "session", probeStatus: "unknown" });
	assert.equal(verdict.allowed, true);
	assert.equal(verdict.waitMs, 0);
});

// ---------- 2. warm session auth-refused + exhausted: deferral ----------

test("v3.2.3: warm session auth-refused + budget exhausted -> deferral", () => {
	const refused = [
		...EXHAUSTED,
		{ at: NOW - 60000, kind: budget.SESSION_REFUSED_KIND, fingerprint: FP }
	];
	const { decision, verdict } = gate(refused, { source: "session", probeStatus: "unknown" });
	assert.equal(decision.continuation, false, "recorded refusal ends the bypass");
	assert.equal(decision.reason, "session-refused");
	assert.equal(verdict.allowed, false, "budget gate defers the refused cookie");
	assert.equal(verdict.reason, "budget-exhausted");
	assert.ok(verdict.waitMs > 0);

	// The refusal survives restarts through the mirrored
	// history (hasSessionRefusal is fingerprint-scoped and
	// window-scoped).
	assert.equal(budget.hasSessionRefusal(refused, FP, { nowMs: NOW }), true);
	assert.equal(budget.hasSessionRefusal(refused, FP_OTHER, { nowMs: NOW }), false, "a fresh cookie is not refused");
	assert.equal(
		budget.hasSessionRefusal(refused, FP, { nowMs: NOW + 24 * HOUR }),
		false,
		"the refusal ages out with the budget window"
	);
	// After the window the continuation opens again.
	const later = budget.evaluateWarmSessionContinuation({
		source: "session", probeStatus: "unknown",
		history: refused, fingerprint: FP, nowMs: NOW + 24 * HOUR
	});
	assert.equal(later.continuation, true);

	// In-process refusal flag (same process, pre-persist).
	const flagged = gate(EXHAUSTED, { source: "session", probeStatus: "unknown", continuationRefused: true });
	assert.equal(flagged.decision.continuation, false);
	assert.equal(flagged.verdict.allowed, false);

	// Conclusively refused probes are not continuations.
	for (const probeStatus of ["logged-out", "checkpoint"]) {
		const probeRefused = gate(EXHAUSTED, { source: "session", probeStatus });
		assert.equal(probeRefused.decision.continuation, false, probeStatus);
		assert.equal(probeRefused.verdict.allowed, false, probeStatus);
	}
});

test("v3.2.3: refusal classes are auth/checkpoint only (network keeps the continuation open)", () => {
	assert.equal(budget.isSessionRefusalClass("auth"), true);
	assert.equal(budget.isSessionRefusalClass("checkpoint"), true);
	for (const cls of ["network", "unknown", "rate-limit", undefined, null])
		assert.equal(budget.isSessionRefusalClass(cls), false, String(cls));
});

// ---------- 3. no warm session + exhausted: deferral ----------

test("v3.2.3: no warm session + budget exhausted -> deferral (cold logins stay gated)", () => {
	for (const source of ["account", "credential-refresh", "none"]) {
		const { decision, verdict } = gate(EXHAUSTED, { source, probeStatus: "unknown" });
		assert.equal(decision.continuation, false, source);
		assert.equal(decision.reason, "no-warm-session", source);
		assert.equal(verdict.allowed, false, source);
		assert.equal(verdict.waitMs, 1397 * 60000, source);
	}
	// Cold path unchanged when the budget has room.
	const open = gate([], { source: "account", probeStatus: "unknown" });
	assert.equal(open.verdict.allowed, true);
	assert.equal(open.verdict.reason, "within-budget");
	// Fresh cookie still bypasses the cold gate.
	const fresh = budget.evaluateLoginBudget(EXHAUSTED, { nowMs: NOW, fingerprint: FP_OTHER });
	assert.equal(fresh.reason, "fresh-cookie");
	// Credential budget stays separate: the exhausted boot
	// history leaves the credential remedy open.
	const cred = budget.evaluateLoginBudget(EXHAUSTED, { nowMs: NOW, fingerprint: FP, kinds: ["credential"] });
	assert.equal(cred.allowed, true);
});

// ---------- 4. successful continuation: history unchanged ----------

test("v3.2.3: successful continuation records no budget entry (history unchanged)", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v323-"));
	const sessionFile = path.join(dir, "account.session.json");
	try {
		store.persistAppState({
			sessionFile,
			accountFile: path.join(dir, "account.txt"),
			backupFile: path.join(dir, "latest.json"),
			appState: [{ key: "c_user", value: "1000" }, { key: "xs", value: "x" }],
			nowMs: NOW - HOUR
		});
		const before = store.recordLoginAttempt({ sessionFile, kind: "boot", nowMs: NOW - 43 * 60000, fingerprint: FP });
		assert.equal(before.loginHistory.length, 1);
		const historyBefore = store.getLoginHistory({ sessionFile, nowMs: NOW });
		const fileBefore = fs.readFileSync(sessionFile, "utf8");

		// The continuation "records" through the store guard:
		// nothing is appended, nothing is rewritten.
		const rec = store.recordLoginAttempt({
			sessionFile,
			kind: budget.SESSION_CONTINUATION_KIND,
			nowMs: NOW,
			fingerprint: FP
		});
		assert.equal(rec.recorded, false);
		assert.deepEqual(rec.loginHistory, historyBefore, "budget history unchanged by a continuation");
		assert.equal(rec.lastBudgetWindow, 1, "the one real full login still counts");
		assert.equal(fs.readFileSync(sessionFile, "utf8"), fileBefore, "session file untouched");

		// And the budget view is identical before/after.
		const after = store.getLoginHistory({ sessionFile, nowMs: NOW });
		assert.deepEqual(after, historyBefore);
		assert.equal(
			budget.evaluateLoginBudget(after, { nowMs: NOW, fingerprint: FP }).countInWindow,
			1
		);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("v3.2.3: continuation entries never count, even if a mirrored history carries them", () => {
	const withContinuations = [
		{ at: NOW - 60000, kind: budget.SESSION_CONTINUATION_KIND, fingerprint: FP },
		{ at: NOW - 30000, kind: budget.SESSION_CONTINUATION_KIND, fingerprint: FP }
	];
	const verdict = budget.evaluateLoginBudget(withContinuations, { nowMs: NOW, fingerprint: FP });
	assert.equal(verdict.allowed, true, "continuations alone never exhaust the budget");
	assert.equal(verdict.countInWindow, 0);
	// A refused continuation DOES count, like a full login.
	const refusedOnly = [{ at: NOW - 60000, kind: budget.SESSION_REFUSED_KIND, fingerprint: FP }];
	const refusedVerdict = budget.evaluateLoginBudget(refusedOnly, { nowMs: NOW, fingerprint: FP });
	assert.equal(refusedVerdict.allowed, false);
	assert.equal(refusedVerdict.countInWindow, 1);
});

// ---------- login.js wiring pins ----------

test("v3.2.3: login.js gates cold logins only; refusal recorded; continuation unrecorded", () => {
	const src = fs.readFileSync(path.join(ROOT, "bot/login/login.js"), "utf8");
	assert.match(src, /evaluateWarmSessionContinuation\(\{/, "continuation decision at the gate");
	assert.match(src, /sessionContinuation: currentAttemptIsSessionContinuation/, "budget receives the continuation flag");
	assert.match(src, /Warm session continuation \(source=/, "continuation is logged");
	assert.match(src, /if \(currentAttemptIsSessionContinuation\) \{\s*\n\s*log\.info\("LOGIN FACEBOOK", "\[ZK LoginGuard\] Session continuation — no full-login budget entry recorded/, "continuation records nothing");
	assert.match(src, /noteSessionContinuationRefused\(loginErrorClass, error\)/, "login refusal hooked");
	assert.match(src, /noteSessionContinuationRefused\(verifyClass, verifyErr\)/, "messaging refusal hooked");
	assert.match(src, /kind: zkLoginBudget\.SESSION_REFUSED_KIND/, "refusal recorded as session-refused");
	// Recovery/credential logins are full logins, never continuations.
	assert.match(src, /const continuation = \(!pendingLoginKind && !loginWithEmail\)/, "relogin/credential excluded from the bypass");
	// Recovery seeding ignores continuations.
	assert.match(src, /filter\(entry => !zkLoginBudget\.isSessionContinuationKind\(entry\.kind\)\)/);
	// The old probe-valid-only bypass is gone.
	assert.ok(!/probeStatus === "valid"/.test(src), "probe-valid-only gate removed");
});

// ---------- version pins ----------

test("v3.2.3: version pins (LOADED expect 362)", () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
	assert.equal(pkg.version, "3.4.7");
	const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
	assert.match(readme, /Bot-v3.4.7/);
	const changelog = fs.readFileSync(path.join(ROOT, "docs/CHANGELOG.md"), "utf8");
	assert.match(changelog, /## v3\.2\.3/);
	const cmdFiles = fs.readdirSync(path.join(ROOT, "scripts/cmds")).filter(f => f.endsWith(".js"));
	assert.equal(cmdFiles.length, 362, "LOADED expect 362");
});
