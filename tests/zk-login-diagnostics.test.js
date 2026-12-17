"use strict";

/**
 * ZK Bot v2.3.4 — credential-login diagnostics + getSeqId probe audit.
 *
 * Live failure addressed (Render, v2.3.3): credential login failed
 * "[unknown]" every cycle with no detail, and the messaging-session
 * probe (getSeqId) reported 1357004 while the cookie session may
 * have been fine — our fb_dtsg extraction missed the current
 * DTSGInitData homepage markup, so GraphQL posts carried an empty
 * fb_dtsg.
 *
 * Run: node --test tests/zk-login-diagnostics.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const diag = require(path.join(FORK, "bot/login/zkLoginDiagnostics.js"));
const loginMbasic = require(path.join(FORK, "bot/login/loginMbasic.js"));
const utils = require(path.join(FORK, "fb-chat-api/utils.js"));
const zkErrors = require(path.join(FORK, "fb-chat-api/src/zkErrors.js"));
const listenMqtt = require(path.join(FORK, "fb-chat-api/src/listenMqtt.js"));

const FAKE_EMAIL = "bot.account@example.com";
const FAKE_PHONE = "+8801712345678";
const FAKE_PASS = "Sup3rSecretPW!42";

/* ---------------- marker collection + classification ---------------- */

test("checkpoint page → checkpoint markers + class, pathname only", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/checkpoint/123456/?next=%2Fhome&token=secretquery",
		html: "<h2>Confirm your identity</h2>",
		status: 200,
		hasCUser: false
	});
	assert.equal(m.path, "/checkpoint/123456/");
	assert.equal(m.checkpoint, true);
	assert.equal(m.cUser, false);
	assert.equal(diag.classifyMarkers(m), "checkpoint");
	const line = diag.formatMarkerLine(m, "mbasic");
	assert.match(line, /status=200 path=\/checkpoint\/123456\/ checkpoint=yes 2fa=no loginError=no saveDevice=no c_user=no/);
	assert.ok(!line.includes("secretquery"), "query string must never be logged");
});

test("2FA page → two-factor class", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/login/checkpoint/",
		html: '<title>Login approval needed</title><input name="approvals_code">',
		status: 200,
		hasCUser: false
	});
	assert.equal(m.twoFactor, true);
	assert.equal(diag.classifyMarkers(m), "two-factor");
});

test("wrong-password page → wrong-password class", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://www.facebook.com/login/",
		html: "The password you entered is incorrect.",
		status: 200,
		hasCUser: false
	});
	assert.equal(m.loginError, true);
	assert.equal(diag.classifyMarkers(m), "wrong-password");
});

test("save-device continuation → saveDevice flag, still classifiable", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/login/checkpoint/",
		html: '<form><input name="name_action_selected" value="save_device">Save device? This was me</form>',
		status: 200,
		hasCUser: true
	});
	assert.equal(m.saveDevice, true);
	// checkpoint path wins over c_user until the continuation completes
	assert.equal(diag.classifyMarkers(m), "checkpoint");
});

test("logged-in home with c_user → success; bare page → unknown", () => {
	const ok = diag.collectMarkers({ finalUrl: "https://mbasic.facebook.com/home.php", html: "Welcome", status: 200, hasCUser: true });
	assert.equal(diag.classifyMarkers(ok), "success");
	const bare = diag.collectMarkers({ finalUrl: "https://mbasic.facebook.com/login/", html: "Log in", status: 200, hasCUser: false });
	assert.equal(diag.classifyMarkers(bare), "unknown");
});

test("identifier type: email vs phone; normalize trims only", () => {
	assert.equal(diag.identifierType(FAKE_EMAIL), "email");
	assert.equal(diag.identifierType(FAKE_PHONE), "phone");
	assert.equal(diag.identifierType("01712 345678"), "phone");
	assert.equal(diag.normalizeIdentifier(`  ${FAKE_PHONE}  `), FAKE_PHONE);
	assert.equal(diag.normalizeIdentifier(` ${FAKE_EMAIL} `), FAKE_EMAIL);
});

/* ---------------- login flows with diagnostics ---------------- */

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
	"xs=fake-xs-value; Domain=.facebook.com; Path=/"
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

const WWW_LOGIN_PAGE = `<!DOCTYPE html><html><body>
<form method="post" action="/login/device-based/regular/login/?login_attempt=1" id="login_form">
<input type="hidden" name="lsd" value="AVwwwLsd">
<input type="hidden" name="jazoest" value="29876">
<input type="hidden" name="encpass" value="">
<input type="text" name="email" value="">
<input type="password" name="pass" value="">
<button type="submit" name="login">Log In</button>
</form></body></html>`;

test("www flow: success posts encpass + hidden fields and emits marker line", async () => {
	const lines = [];
	const { fetchImpl, calls } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && o.method !== "POST", respond: () => fakeResponse({ body: WWW_LOGIN_PAGE }) },
		{
			match: (u, o) => u.includes("/login/device-based/regular/login/") && o.method === "POST",
			respond: () => fakeResponse({ body: "Welcome home", setCookies: SESSION_COOKIES })
		}
	]);
	const appState = await loginMbasic.loginWww({
		email: FAKE_EMAIL,
		pass: FAKE_PASS,
		_fetch: fetchImpl,
		_baseUrl: "https://www.facebook.com",
		onDiagnostic: (line) => lines.push(line)
	});
	assert.ok(appState.some((c) => c.name === "c_user"));
	const post = calls.find((c) => c.method === "POST");
	assert.ok(post.body.includes("encpass=%23PWD_BROWSER"), "www flow fills encpass");
	assert.ok(post.body.includes("lsd=AVwwwLsd"));
	assert.equal(lines.length, 1);
	assert.match(lines[0], /Credential login response \[www\]: status=200 path=\/login\/device-based\/regular\/login\/ checkpoint=no 2fa=no loginError=no saveDevice=no c_user=yes/);
	for (const line of lines) {
		assert.ok(!line.includes(FAKE_PASS) && !line.includes(FAKE_EMAIL), "marker line must not carry credentials");
	}
});

test("mbasic checkpoint failure: CHECKPOINT error carries safe diagnostics", async () => {
	const lines = [];
	const loginPage = `<!DOCTYPE html><html><body>
<form method="post" action="/login/device-based/regular/login/" id="login_form">
<input type="hidden" name="lsd" value="AVfakeLsd">
<input type="text" name="email"><input type="password" name="pass">
<input type="submit" name="login" value="Log In"></form></body></html>`;
	const { fetchImpl } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && o.method !== "POST", respond: () => fakeResponse({ body: loginPage }) },
		{
			match: (u, o) => o.method === "POST",
			respond: () => fakeResponse({
				status: 302,
				location: "https://mbasic.facebook.com/checkpoint/999/?next=home",
				body: ""
			})
		},
		{
			match: (u) => u.includes("/checkpoint/999/"),
			respond: () => fakeResponse({ body: "<h2>Confirm your identity</h2><p>Unusual activity detected</p>" })
		}
	]);
	await assert.rejects(
		loginMbasic({ email: FAKE_PHONE, pass: FAKE_PASS, _fetch: fetchImpl, onDiagnostic: (l) => lines.push(l) }),
		(err) => {
			assert.equal(err.name, "CHECKPOINT");
			assert.equal(err.zkClass, "checkpoint");
			assert.equal(err.zkMarkers.checkpoint, true);
			assert.ok(Array.isArray(err.zkDiagnostics) && err.zkDiagnostics.length === 1);
			const dump = JSON.stringify(err.zkDiagnostics) + err.message;
			assert.ok(!dump.includes(FAKE_PASS) && !dump.includes(FAKE_PHONE), "error diagnostics must not carry credentials");
			return true;
		}
	);
	assert.ok(lines.some((l) => /checkpoint=yes/.test(l) && /path=\/checkpoint\/999\//.test(l)));
});

test("save-device continuation completes to success", async () => {
	const loginPage = `<!DOCTYPE html><html><body>
<form method="post" action="/login/device-based/regular/login/" id="login_form">
<input type="hidden" name="lsd" value="AVfakeLsd">
<input type="text" name="email"><input type="password" name="pass">
<input type="submit" name="login" value="Log In"></form></body></html>`;
	const savePage = `<!DOCTYPE html><html><body>
<form method="post" class="checkpoint" action="/login/checkpoint/">
<input type="hidden" name="name_action_selected" value="">
<button type="submit" name="submit[Continue]">Continue</button>
</form><p>Save device?</p></body></html>`;
	let posts = 0;
	const { fetchImpl } = makeFetch([
		{ match: (u, o) => u.endsWith("/login/") && o.method !== "POST", respond: () => fakeResponse({ body: loginPage }) },
		{
			match: (u) => u.includes("/login/checkpoint/"),
			respond: (u, o) => {
				if (o.method === "POST") return fakeResponse({ body: "Welcome home", setCookies: SESSION_COOKIES });
				return fakeResponse({ body: savePage });
			}
		},
		{
			match: (u, o) => o.method === "POST",
			respond: () => {
				posts++;
				return fakeResponse({ status: 302, location: "https://mbasic.facebook.com/login/checkpoint/", body: "" });
			}
		}
	]);
	const appState = await loginMbasic({ email: FAKE_EMAIL, pass: FAKE_PASS, _fetch: fetchImpl });
	assert.ok(appState.some((c) => c.name === "c_user"));
	assert.equal(posts, 1, "initial credential POST");
	// (the save-device continuation POST is asserted via success above)
});

/* ---------------- fb_dtsg extraction ---------------- */

test("extractFbDtsg handles DTSGInitData / DTSGInitialData / input variants", () => {
	assert.equal(
		utils.extractFbDtsg('<script>["DTSGInitData",[],{"token":"TOK1","async_get_token":"x"}]</script>'),
		"TOK1"
	);
	assert.equal(
		utils.extractFbDtsg('<script>["DTSGInitialData",[],{"token":"TOK2"}]</script>'),
		"TOK2"
	);
	assert.equal(
		utils.extractFbDtsg('<input type="hidden" name="fb_dtsg" value="TOK3">'),
		"TOK3"
	);
	assert.equal(
		utils.extractFbDtsg('<input name="fb_dtsg" value="TOK4">'),
		"TOK4"
	);
	assert.equal(utils.extractFbDtsg("<html>no token here</html>"), "");
	assert.equal(utils.extractFbDtsg(""), "");
	assert.equal(utils.extractFbDtsg(null), "");
});

/* ---------------- getSeqId probe form + classification ---------------- */

test("probe form: current doc_id, av fallback, tags, dtsg/jazoest carried", () => {
	const { buildSeqIdProbeForm, SEQID_DOC_ID } = listenMqtt._zk;
	assert.equal(SEQID_DOC_ID, "3336396659757871");
	const form = buildSeqIdProbeForm({ globalOptions: {}, userID: "100000000000001", fb_dtsg: "TOK", ttstamp: "2123" });
	assert.equal(form.av, "100000000000001");
	assert.equal(form.fb_dtsg, "TOK");
	assert.equal(form.jazoest, "2123");
	const queries = JSON.parse(form.queries);
	assert.equal(queries.o0.doc_id, "3336396659757871");
	assert.deepEqual(queries.o0.query_params.tags, ["INBOX", "PENDING", "OTHER"]);
	assert.equal(queries.o0.query_params.includeSeqID, true);
	const pageForm = buildSeqIdProbeForm({ globalOptions: { pageID: "555" }, userID: "100000000000001" });
	assert.equal(pageForm.av, "555");
	assert.ok(!("fb_dtsg" in pageForm), "no dtsg key when token unknown");
});

test("probe error classification: 1357004 auth, 1357032 network, checkpoint", () => {
	const auth = zkErrors.classifyError([{ error: 1357004, errorSummary: "Sorry, something went wrong", errorDescription: "Please try closing and re-opening your browser window." }]);
	assert.equal(auth.class, "auth");
	assert.equal(auth.code, 1357004);
	const transient = zkErrors.classifyError({ error: 1357032, errorSummary: "Something Went Wrong" });
	assert.equal(transient.class, "network");
	const checkpoint = zkErrors.classifyError({ error: 1357001, message: "checkpoint" });
	assert.equal(checkpoint.class, "checkpoint");
});

test("probeHttpStatus reads status from common error shapes", () => {
	const { probeHttpStatus } = listenMqtt._zk;
	assert.equal(probeHttpStatus({ statusCode: 500 }), 500);
	assert.equal(probeHttpStatus({ response: { status: 403 } }), 403);
	assert.equal(probeHttpStatus(new Error("x")), 0);
	assert.equal(probeHttpStatus(null), 0);
});

/* ---------------- v2.3.5: 400-response forensics ---------------- */

const zkForensics = require(path.join(FORK, "fb-chat-api/src/zkForensics.js"));

test("bare HTTP 400 at /login/ → login-rejected, not checkpoint", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/login/",
		html: "<html><head><title>Log in to Facebook</title></head><body>Log in</body></html>",
		status: 400,
		hasCUser: false
	});
	assert.equal(m.checkpoint, false);
	assert.equal(m.twoFactor, false);
	assert.equal(m.loginError, false);
	assert.equal(m.genericRejection, true);
	assert.equal(m.title, "Log in to Facebook");
	assert.equal(diag.classifyMarkers(m), "login-rejected");
	const line = diag.formatMarkerLine(m, "mbasic");
	assert.match(line, /status=400 path=\/login\/ checkpoint=no 2fa=no loginError=no saveDevice=no c_user=no class=login-rejected/);
	assert.match(line, /title="Log in to Facebook"/);
});

test("400 with confirm-identity markers → checkpoint interstitial", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://www.facebook.com/login/",
		html: "<title>Checkpoint</title><p>Confirm your identity to continue. Was this you?</p>",
		status: 400,
		hasCUser: false
	});
	assert.equal(m.confirmIdentity, true);
	assert.equal(m.suspicious, true);
	assert.equal(diag.classifyMarkers(m), "checkpoint");
});

test("400 with login-approvals markers → two-factor", () => {
	const m = diag.collectMarkers({
		finalUrl: "https://www.facebook.com/login/",
		html: "<title>Login approvals</title><p>Enter the code from your authentication app</p>",
		status: 400,
		hasCUser: false
	});
	assert.equal(m.loginApprovals, true);
	assert.equal(diag.classifyMarkers(m), "two-factor");
});

test("400 missing-field and rate-limit phrases classify distinctly", () => {
	const missing = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/login/",
		html: "<title>Error</title><p>Invalid request: a required field is missing. Please fill in all fields.</p>",
		status: 400,
		hasCUser: false
	});
	assert.equal(missing.missingField, true);
	assert.equal(diag.classifyMarkers(missing), "missing-field");
	const limited = diag.collectMarkers({
		finalUrl: "https://mbasic.facebook.com/login/",
		html: "<title>Temporarily blocked</title><p>Too many attempts. Try again later.</p>",
		status: 400,
		hasCUser: false
	});
	assert.equal(limited.rateLimit, true);
	assert.equal(diag.classifyMarkers(limited), "rate-limit");
	const incorrect = diag.collectMarkers({
		finalUrl: "https://www.facebook.com/login/",
		html: "<title>Log in</title><p>The password you entered is incorrect.</p>",
		status: 400,
		hasCUser: false
	});
	assert.equal(incorrect.incorrect, true);
	assert.equal(diag.classifyMarkers(incorrect), "wrong-password");
});

test("title sanitisation strips tokens, emails, urls and digit runs", () => {
	const title = zkForensics.sanitizeTitle("Checkpoint ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 user@example.com https://x.test/?a=1 12345678901234");
	assert.ok(!title.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
	assert.ok(!title.includes("user@example.com"));
	assert.ok(!title.includes("12345678901234"));
	assert.match(title, /Checkpoint/);
	const m = diag.collectMarkers({
		finalUrl: "https://www.facebook.com/login/?token=secretquery",
		html: "<title>Log in ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</title>",
		status: 400,
		hasCUser: false
	});
	const line = diag.formatMarkerLine(m, "www");
	assert.ok(!line.includes("secretquery"));
	assert.ok(!line.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
});

/* ---------------- v2.3.5: probe forensics ---------------- */

test("homepage forensics: login form vs logged-in markers + dtsg presence", () => {
	const loginPage = zkForensics.collectPageMarkers('<form id="login_form" action="/login/"><input name="email"><input name="pass"></form>');
	assert.equal(loginPage.loginForm, true);
	assert.equal(loginPage.loggedInMarkers, false);
	assert.equal(loginPage.dtsgFound, false);
	const home = zkForensics.collectPageMarkers('<script>["DTSGInitData",[],{"token":"x"}]</script>"USER_ID":"100000000000001" Log Out');
	assert.equal(home.dtsgFound, true);
	assert.equal(home.loggedInMarkers, true);
	const line = zkForensics.formatHomepageLine({ status: 200, finalUrl: "https://www.facebook.com/?ref=secret", html: "<title>Facebook</title>", hasCUser: true });
	assert.match(line, /\[ZK Probe\] homepage status=200 path=\/ loginForm=no checkpoint=no dtsgFound=no loggedInMarkers=yes c_user=yes title="Facebook"/);
	assert.ok(!line.includes("secret"));
});

test("probe error forensics: thrown request reports class/name/message, no body", () => {
	const err = new Error("fetch failed");
	err.code = "ENOTFOUND";
	const summary = zkForensics.summarizeError(err);
	assert.equal(summary.errorClass, "network");
	assert.equal(summary.status, 0);
	const line = zkForensics.formatProbeLine({ phase: "error", error: err, dtsgFound: false });
	assert.match(line, /graphql error status=0 path=\/api\/graphqlbatch\//);
	assert.match(line, /errorClass=network/);
	assert.match(line, /errorMessage="fetch failed"/);
	const httpErr = new Error("Request failed with status code 403");
	httpErr.response = { status: 403 };
	assert.equal(zkForensics.summarizeError(httpErr).status, 403);
});
