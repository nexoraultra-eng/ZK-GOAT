"use strict";

/**
 * ZK Bot v2.3.3 — mbasic credential-login + log-redaction tests.
 *
 * Simulates the live v2.3.2 failures with fixture HTML and a fake
 * fetch (no real Facebook connection, no real credentials):
 *   1. POST went to "https://mbasic.facebook.comundefined" because
 *      the form action was undefined and string-concatenated.
 *   2. The raw request-promise error — including the email/password
 *      form — was printed into hosting logs.
 *
 * Run: node --test tests/zk-mbasic-login.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const loginMbasic = require(path.join(FORK, "bot/login/loginMbasic.js"));
const { _test } = loginMbasic;
const sanitize = require(path.join(FORK, "logger/zkSanitize.js"));

const FAKE_EMAIL = "bot.account@example.com";
const FAKE_PASS = "Sup3rSecretPW!42";
const BASE = "https://mbasic.facebook.com";

const LOGIN_PAGE_WITH_ACTION = `<!DOCTYPE html><html><head><title>Log in</title></head><body>
<form method="post" action="/login/device-based/regular/login/?refsrc=deprecated&amp;lwv=100" id="login_form">
<input type="hidden" name="lsd" value="AVfakeLsd">
<input type="hidden" name="jazoest" value="21234">
<input type="hidden" name="m_ts" value="1734000000">
<input type="hidden" name="li" value="fakeLi">
<input type="text" name="email" value="">
<input type="password" name="pass" value="">
<input type="submit" name="login" value="Log In">
</form></body></html>`;

const LOGIN_PAGE_NO_ACTION = `<!DOCTYPE html><html><body>
<form method="post" id="login_form">
<input type="hidden" name="lsd" value="AVfakeLsd">
<input type="text" name="email">
<input type="password" name="pass">
<button type="submit" name="login">Log In</button>
</form></body></html>`;

const CHECKPOINT_PAGE = `<!DOCTYPE html><html><head><title>Checkpoint</title></head><body>
<h2>Confirm your identity</h2><p>We need to confirm it's you before you continue.</p>
</body></html>`;

const WRONG_PASSWORD_PAGE = `<!DOCTYPE html><html><body>
<div>The password you entered is incorrect. <a href="/recover/initiate/?ars=facebook_login_pw_error">Forgot password?</a></div>
</body></html>`;

const TWO_FACTOR_PAGE = `<!DOCTYPE html><html><head><title>Login approval needed</title></head><body>
<form method="post" class="checkpoint" action="/login/checkpoint/">
<input type="hidden" name="fb_dtsg" value="fakeDtsg">
<input type="text" name="approvals_code">
<button type="submit" name="submit[Submit Code]">Submit Code</button>
</form></body></html>`;

const HOME_PAGE = `<!DOCTYPE html><html><body><h1>Welcome</h1><a href="/notifications.php">Notifications</a></body></html>`;

function fakeResponse({ status = 200, body = "", location = null, setCookies = [] } = {}) {
	return {
		status,
		headers: {
			get(name) {
				if (String(name).toLowerCase() === "location") return location;
				return null;
			},
			getSetCookie() { return setCookies; }
		},
		async text() { return body; }
	};
}

const SESSION_COOKIES = [
	"c_user=100000000000001; Domain=.facebook.com; Path=/",
	"xs=fake-xs-value; Domain=.facebook.com; Path=/",
	"datr=fake-datr-value; Domain=.facebook.com; Path=/"
];

function makeFetch(routes) {
	const calls = [];
	const fetchImpl = async (url, opts = {}) => {
		calls.push({ url: String(url), method: opts.method || "GET", body: opts.body || null });
		for (const route of routes) {
			if (route.match(String(url), opts)) return route.respond(String(url), opts);
		}
		return fakeResponse({ status: 404, body: "not found" });
	};
	return { fetchImpl, calls };
}

/* ---------------- URL resolution ---------------- */

test("resolveLoginAction resolves relative actions against the page URL", () => {
	const resolved = _test.resolveLoginAction(
		"/login/device-based/regular/login/?refsrc=deprecated&lwv=100",
		`${BASE}/login/`
	);
	assert.equal(resolved, `${BASE}/login/device-based/regular/login/?refsrc=deprecated&lwv=100`);
});

test("resolveLoginAction never produces ...undefined (missing/invalid/off-host action → fallback)", () => {
	const fallback = `${BASE}${_test.FALLBACK_LOGIN_PATH}`;
	for (const bad of [undefined, null, "", "   ", "javascript:alert(1)", "https://evil.example.com/login", "http://mbasic.facebook.com/login"]) {
		const resolved = _test.resolveLoginAction(bad, `${BASE}/login/`);
		assert.equal(resolved, fallback, `action=${String(bad)}`);
		assert.ok(!resolved.includes("undefined"));
	}
});

test("parseLoginForm extracts hidden fields and resolves the action", () => {
	const form = _test.parseLoginForm(LOGIN_PAGE_WITH_ACTION, `${BASE}/login/`);
	assert.ok(form);
	assert.equal(form.action, `${BASE}/login/device-based/regular/login/?refsrc=deprecated&lwv=100`);
	assert.equal(form.fields.lsd, "AVfakeLsd");
	assert.equal(form.fields.jazoest, "21234");
	assert.equal(form.fields.m_ts, "1734000000");
	assert.equal(form.hasPassField, true);
});

test("parseLoginForm falls back when the form has no action attribute", () => {
	const form = _test.parseLoginForm(LOGIN_PAGE_NO_ACTION, `${BASE}/login/`);
	assert.ok(form);
	assert.equal(form.action, `${BASE}${_test.FALLBACK_LOGIN_PATH}`);
});

/* ---------------- Classification ---------------- */

test("classifyLoginResult: success / checkpoint / two-factor / wrong-password / unknown", () => {
	assert.equal(_test.classifyLoginResult({ finalUrl: `${BASE}/home.php`, html: HOME_PAGE, hasCUser: true }), "success");
	assert.equal(_test.classifyLoginResult({ finalUrl: `${BASE}/checkpoint/123`, html: CHECKPOINT_PAGE, hasCUser: false }), "checkpoint");
	assert.equal(_test.classifyLoginResult({ finalUrl: `${BASE}/login/checkpoint/`, html: TWO_FACTOR_PAGE, hasCUser: false }), "two-factor");
	assert.equal(_test.classifyLoginResult({ finalUrl: `${BASE}/login/`, html: WRONG_PASSWORD_PAGE, hasCUser: false }), "wrong-password");
	assert.equal(_test.classifyLoginResult({ finalUrl: `${BASE}/login/`, html: "<p>hello</p>", hasCUser: false }), "unknown");
});

/* ---------------- Full login flow ---------------- */

test("login succeeds: POSTs hidden fields + credentials to the resolved action, returns appstate", async () => {
	const { fetchImpl, calls } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_WITH_ACTION }) },
		{ match: (u, o) => u.includes("/login/device-based/regular/login/") && o.method === "POST", respond: () => fakeResponse({ status: 302, location: "/home.php", setCookies: SESSION_COOKIES }) },
		{ match: (u) => u.endsWith("/home.php"), respond: () => fakeResponse({ body: HOME_PAGE }) }
	]);
	const appState = await loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE });
	const names = appState.map((c) => c.name);
	assert.ok(names.includes("c_user") && names.includes("xs") && names.includes("datr"));
	const post = calls.find((c) => c.method === "POST");
	assert.ok(post.url.startsWith(`${BASE}/login/device-based/regular/login/`));
	assert.ok(!post.url.includes("undefined"));
	const body = new URLSearchParams(post.body);
	assert.equal(body.get("email"), FAKE_EMAIL);
	assert.equal(body.get("pass"), FAKE_PASS);
	assert.equal(body.get("lsd"), "AVfakeLsd");
	assert.equal(body.get("jazoest"), "21234");
});

test("login with action-less form POSTs to the fallback endpoint (the v2.3.2 bug)", async () => {
	const { fetchImpl, calls } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_NO_ACTION }) },
		{ match: (u, o) => o.method === "POST", respond: () => fakeResponse({ status: 302, location: "/home.php", setCookies: SESSION_COOKIES }) },
		{ match: (u) => u.endsWith("/home.php"), respond: () => fakeResponse({ body: HOME_PAGE }) }
	]);
	await loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE });
	const post = calls.find((c) => c.method === "POST");
	assert.equal(post.url, `${BASE}${_test.FALLBACK_LOGIN_PATH}`);
});

test("checkpoint outcome throws CHECKPOINT with a safe message", async () => {
	const { fetchImpl } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_WITH_ACTION }) },
		{ match: (u, o) => o.method === "POST", respond: () => fakeResponse({ body: CHECKPOINT_PAGE }) }
	]);
	await assert.rejects(
		loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE }),
		(err) => {
			assert.equal(err.name, "CHECKPOINT");
			assert.ok(!err.message.includes(FAKE_PASS));
			assert.ok(!err.message.includes(FAKE_EMAIL));
			return true;
		}
	);
});

test("wrong password throws WRONG_ACCOUNT", async () => {
	const { fetchImpl } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_WITH_ACTION }) },
		{ match: (u, o) => o.method === "POST", respond: () => fakeResponse({ body: WRONG_PASSWORD_PAGE }) }
	]);
	await assert.rejects(
		loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE }),
		(err) => err.name === "WRONG_ACCOUNT"
	);
});

test("two-factor: submits approvals_code, then succeeds", async () => {
	let postCount = 0;
	const { fetchImpl, calls } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_WITH_ACTION }) },
		{
			match: (u, o) => o.method === "POST",
			respond: () => {
				postCount++;
				if (postCount === 1) return fakeResponse({ body: TWO_FACTOR_PAGE });
				return fakeResponse({ status: 302, location: "/home.php", setCookies: SESSION_COOKIES });
			}
		},
		{ match: (u) => u.endsWith("/home.php"), respond: () => fakeResponse({ body: HOME_PAGE }) }
	]);
	const appState = await loginMbasic({
		email: FAKE_EMAIL, pass: FAKE_PASS, twoFactorSecretOrCode: "123456", _fetch: fetchImpl, _baseUrl: BASE
	});
	assert.ok(appState.some((c) => c.name === "c_user"));
	const codePost = calls.filter((c) => c.method === "POST")[1];
	assert.equal(new URLSearchParams(codePost.body).get("approvals_code"), "123456");
});

test("two-factor without a code throws 2FA_CODE_REQUIRED (no hot loop)", async () => {
	const { fetchImpl } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && (o.method || "GET") === "GET", respond: () => fakeResponse({ body: LOGIN_PAGE_WITH_ACTION }) },
		{ match: (u, o) => o.method === "POST", respond: () => fakeResponse({ body: TWO_FACTOR_PAGE }) }
	]);
	await assert.rejects(
		loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE }),
		(err) => err.name === "2FA_CODE_REQUIRED"
	);
});

test("network failure throws NETWORK_ERROR without request data", async () => {
	const fetchImpl = async () => {
		const err = new Error(`getaddrinfo ENOTFOUND mbasic.facebook.com pass=${FAKE_PASS}`);
		err.code = "ENOTFOUND";
		err.options = { form: { email: FAKE_EMAIL, pass: FAKE_PASS } };
		throw err;
	};
	await assert.rejects(
		loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl, _baseUrl: BASE }),
		(err) => {
			assert.equal(err.name, "NETWORK_ERROR");
			assert.ok(!err.message.includes(FAKE_PASS));
			assert.ok(!("options" in err));
			return true;
		}
	);
});

/* ---------------- Redaction ---------------- */

test("redaction: request-promise-style error never leaks email/password", () => {
	sanitize.registerSecrets([FAKE_EMAIL, FAKE_PASS]);
	const err = new Error(`RequestError: getaddrinfo ENOTFOUND mbasic.facebook.comundefined`);
	err.name = "RequestError";
	err.options = {
		url: "https://mbasic.facebook.comundefined",
		form: { email: FAKE_EMAIL, pass: FAKE_PASS, encpass: `#PWD_BROWSER:0:1:${FAKE_PASS}` },
		headers: { cookie: "c_user=100000000000001; xs=fake-xs-value" }
	};
	err.response = { body: `login failed for ${FAKE_EMAIL}` };

	for (const out of [sanitize.sanitizeForLog(err), sanitize.safeErrorMessage(err), sanitize.sanitizeForLog(err.options)]) {
		assert.ok(!out.includes(FAKE_PASS), `password leaked: ${out}`);
		assert.ok(!out.includes(FAKE_EMAIL), `email leaked: ${out}`);
		assert.ok(!out.includes("fake-xs-value"), `cookie leaked: ${out}`);
		assert.ok(!out.includes("100000000000001"), `c_user leaked: ${out}`);
	}
});

test("redaction: credential patterns scrubbed even without registered secrets", () => {
	const out = sanitize.scrubString("POST body: email=x&pass=AnotherSecret99&encpass=#PWD_BROWSER:0:1:AnotherSecret99 xs=abc123; access_token=EAAAAfake");
	assert.ok(!out.includes("AnotherSecret99"));
	assert.ok(!out.includes("abc123"));
	assert.ok(!out.includes("EAAAAfake"));
});

test("redaction: appstate cookie values are redacted in object summaries", () => {
	const out = sanitize.sanitizeForLog([
		{ key: "c_user", value: "100000000000001" },
		{ key: "xs", value: "fake-xs-value" }
	]);
	assert.ok(!out.includes("100000000000001"));
	assert.ok(!out.includes("fake-xs-value"));
});

test("redaction: logger output for a raw error arg contains no secrets", () => {
	const log = require(path.join(FORK, "logger/log.js"));
	log.setSecrets([FAKE_EMAIL, FAKE_PASS]);
	const lines = [];
	const original = console.log;
	console.log = (...args) => lines.push(args.map(String).join(" "));
	try {
		const err = new Error("login failed");
		err.options = { form: { email: FAKE_EMAIL, pass: FAKE_PASS } };
		log.err("LOGIN FACEBOOK", "login error", err);
		log.info("ACCOUNT INFO", `trying ${FAKE_EMAIL} with pass=${FAKE_PASS}`);
	}
	finally {
		console.log = original;
	}
	const joined = lines.join("\n");
	assert.ok(!joined.includes(FAKE_PASS), `password in log output: ${joined}`);
	assert.ok(!joined.includes(FAKE_EMAIL), `email in log output: ${joined}`);
});
