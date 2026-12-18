"use strict";

/**
 * ZK FCA fb_dtsg round-2 tests (v2.7.3): extraction patterns with
 * names, multi-surface token hunt, fail-fast login (no shallow OK),
 * GraphQL form completeness, for(;;); stripping, and non-JSON body
 * forensics/classification.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const { extractFbDtsg, extractFbDtsgWithPattern, classifyHomepage, loginWithAppState } = require("../fb-chat-api/zk-fca/login");
const { buildCommonForm, computeJazoest, parseFacebookJson, createHttpClient } = require("../fb-chat-api/zk-fca/http");
const { createGraphql, bodyForensics, htmlFailureClass } = require("../fb-chat-api/zk-fca/graphql");
const { createSession } = require("../fb-chat-api/zk-fca/session");

const APP_STATE = [
	{ key: "c_user", value: "111", domain: "facebook.com", path: "/" },
	{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
	{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" }
];

function headers(map = {}) {
	const m = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		get: (n) => m.get(String(n).toLowerCase()) || null,
		getSetCookie: () => map["set-cookie"] || []
	};
}

function page(body, title = "Facebook") {
	return `<html><head><title>${title}</title></head><body>${body}</body></html>`;
}

const TOKEN_PAGE = page(
	`<script>["DTSGInitData",[],{"token":"dtsg-token"}]</script>` +
	`<script>["LSD",[],{"token":"lsd-token"}]</script>` +
	`<script>{"__spin_r":12345,"__spin_t":1700000000}</script><div>Log out</div>`
);
const MARKERS_NO_TOKEN_PAGE = page(`<div>Log out</div><div>Notifications</div>`);
const BARE_PAGE = page(`<div>hello</div>`);
const LOGIN_PAGE = page(
	`<form id="login_form" action="/login/device-based/regular/login/"><input name="email"><input name="pass"></form>`,
	"Log in to Facebook"
);
const CHECKPOINT_PAGE = page(`<div>Security Check — confirm your identity to continue</div>`, "Checkpoint");

function makeFetch(routes) {
	const calls = [];
	const fetchImpl = async (url, opts = {}) => {
		const u = String(url);
		calls.push({ url: u, method: opts.method || "GET", headers: opts.headers || {}, body: typeof opts.body === "string" ? opts.body : "" });
		for (const [needle, handler] of Object.entries(routes)) {
			if (u.includes(needle)) {
				const out = typeof handler === "function" ? await handler(u, opts) : handler;
				if (out) return out;
			}
		}
		return { status: 200, headers: headers(), text: async () => BARE_PAGE };
	};
	return { fetchImpl, calls };
}

function ok(body, hdrs) {
	return { status: 200, headers: headers(hdrs || {}), text: async () => body };
}

// ---------------- extraction ----------------

test("dtsg: extraction patterns report their names", () => {
	assert.deepEqual(
		extractFbDtsgWithPattern(`["DTSGInitData",[],{"token":"abc"}]`),
		{ token: "abc", pattern: "dtsg-init-anchored" }
	);
	assert.equal(extractFbDtsgWithPattern(`["DTSGInitialData",[],{"token":"def"}]`).pattern, "dtsg-initial-anchored");
	assert.equal(extractFbDtsgWithPattern(`x DTSGInitData y {"token" : "ghi"}`).token, "ghi");
	assert.equal(extractFbDtsgWithPattern(`DTSGInitData \\"token\\":\\"esc1\\"`).token, "esc1");
	assert.equal(extractFbDtsgWithPattern(`<input name="fb_dtsg" value="jkl">`).pattern, "input-name-first");
	assert.equal(extractFbDtsgWithPattern(`<input value="mno" name="fb_dtsg">`).pattern, "input-value-first");
	assert.equal(extractFbDtsgWithPattern(`"fb_dtsg":"pqr"`).pattern, "fb_dtsg-json");
	assert.equal(extractFbDtsg(`{"dtsg":{"token":"stu"}}`), "stu");
	assert.deepEqual(extractFbDtsgWithPattern(`<div>nothing</div>`), { token: null, pattern: null });
});

// ---------------- classification ----------------

test("dtsg: classifyHomepage has no shallow hasCUser ok", () => {
	const session = createSession({ appState: APP_STATE });
	// c_user present but page has neither markers nor token → unknown, not ok
	assert.equal(classifyHomepage(BARE_PAGE, 200, "https://www.facebook.com/", session.jar), "unknown");
	assert.equal(classifyHomepage(TOKEN_PAGE, 200, "https://www.facebook.com/", session.jar), "ok");
	// ZK v2.8.4: weak markers ("Log out"/"Notifications") without a
	// token or identity payload no longer prove ok — the hunt moves
	// to the next surface instead of declaring a tokenless session.
	assert.equal(classifyHomepage(MARKERS_NO_TOKEN_PAGE, 200, "https://www.facebook.com/", session.jar), "unknown");
	assert.equal(classifyHomepage(LOGIN_PAGE, 200, "https://www.facebook.com/login", session.jar), "auth");
	assert.equal(classifyHomepage(CHECKPOINT_PAGE, 200, "https://www.facebook.com/checkpoint/", session.jar), "checkpoint");
});

// ---------------- login hunt ----------------

test("dtsg: login fails auth when no dtsg and no session markers anywhere", async () => {
	const { fetchImpl, calls } = makeFetch({});
	await assert.rejects(
		loginWithAppState({ appState: APP_STATE }, {}, { fetchImpl }),
		(e) => e.zkErrorClass === "auth" && e.zkReason === "dtsg_and_markers_absent" && !String(e.message).includes("SECRET_XS_VALUE")
	);
	// every surface was tried, including /ajax/dtsg/
	assert.ok(calls.some((c) => c.url.includes("/messages")));
	assert.ok(calls.some((c) => c.url.includes("/me")));
	assert.ok(calls.some((c) => c.url.includes("m.facebook.com")));
	assert.ok(calls.some((c) => c.url.includes("/ajax/dtsg/")));
	// ZK v2.8.4: www token surfaces go out with a desktop UA; the
	// mobile surface gets a mobile UA (a desktop UA on
	// m.facebook.com is a shape no real browser sends)
	assert.ok(calls.filter((c) => c.url.includes("www.facebook.com")).every((c) => /Windows NT/.test(c.headers["User-Agent"] || "")));
	assert.ok(calls.filter((c) => c.url.includes("m.facebook.com")).every((c) => /Android/.test(c.headers["User-Agent"] || "")));
});

test("dtsg: login fails unknown when markers exist but no token anywhere", async () => {
	const { fetchImpl } = makeFetch({
		"facebook.com": () => ok(MARKERS_NO_TOKEN_PAGE),
		"/ajax/dtsg/": () => ok(`for(;;);{"payload":{}}`)
	});
	await assert.rejects(
		loginWithAppState({ appState: APP_STATE }, {}, { fetchImpl }),
		(e) => e.zkErrorClass === "unknown" && e.zkReason === "dtsg_not_found"
	);
});

test("dtsg: login succeeds via /me surface and records the pattern", async () => {
	const lines = [];
	const { fetchImpl } = makeFetch({
		"/messages": () => ok(MARKERS_NO_TOKEN_PAGE),
		"/me": () => ok(TOKEN_PAGE),
		"facebook.com/": () => ok(MARKERS_NO_TOKEN_PAGE)
	});
	const session = await loginWithAppState({ appState: APP_STATE }, {}, { fetchImpl, log: (l) => lines.push(l) });
	assert.equal(session.fbDtsg, "dtsg-token");
	assert.equal(session.dtsgPattern, "dtsg-init-anchored");
	assert.equal(session.lsd, "lsd-token");
	assert.equal(session.dtsgMissing, false);
	assert.ok(lines.some((l) => l.includes("surface=me") && l.includes("dtsgFound=yes") && l.includes("pattern=dtsg-init-anchored")));
	assert.ok(lines.some((l) => l.includes("login ok")));
	assert.ok(!lines.join(" ").includes("dtsg-token"));
});

test("dtsg: /ajax/dtsg/ JSON supplies the token as last resort", async () => {
	const { fetchImpl } = makeFetch({
		"/ajax/dtsg/": () => ok(`for(;;);{"__ar":1,"payload":{"token":"ajax-token"}}`),
		"facebook.com": () => ok(MARKERS_NO_TOKEN_PAGE)
	});
	const session = await loginWithAppState({ appState: APP_STATE }, {}, { fetchImpl });
	assert.equal(session.fbDtsg, "ajax-token");
	assert.equal(session.dtsgPattern, "ajax-json");
});

test("dtsg: checkpoint surface fails login as checkpoint", async () => {
	const { fetchImpl } = makeFetch({ "facebook.com": () => ok(CHECKPOINT_PAGE) });
	await assert.rejects(
		loginWithAppState({ appState: APP_STATE }, {}, { fetchImpl }),
		(e) => e.zkErrorClass === "checkpoint"
	);
});

// ---------------- http form ----------------

test("dtsg: jazoest is 2 + sum of char codes", () => {
	assert.equal(computeJazoest("abc"), "2294"); // 97+98+99
	assert.equal(computeJazoest(""), "");
});

test("dtsg: common form carries legacy field set", () => {
	const session = createSession({ appState: APP_STATE });
	session.fbDtsg = "dtsg-token";
	session.lsd = "lsd-token";
	const form = buildCommonForm(session);
	assert.equal(form.__user, "111");
	assert.equal(form.__a, "1");
	assert.equal(form.__req, "1");
	assert.equal(form.fb_dtsg, "dtsg-token");
	assert.equal(form.jazoest, computeJazoest("dtsg-token"));
	assert.equal(form.lsd, "lsd-token");
	assert.equal(form.__rev, undefined); // only when a revision is known
	session.spinR = "12345";
	session.spinT = "1700000000";
	const form2 = buildCommonForm(session);
	assert.equal(form2.__rev, "12345");
	assert.equal(form2.__spin_r, "12345");
	assert.equal(form2.__spin_t, "1700000000");
	assert.equal(form2.__req, "2");
});

test("dtsg: parseFacebookJson strips for(;;); variants", () => {
	assert.deepEqual(parseFacebookJson(`for(;;);{"a":1}`), { a: 1 });
	assert.deepEqual(parseFacebookJson(`  for ( ; ; ) ; {"a":2}`), { a: 2 });
	assert.deepEqual(parseFacebookJson(`for(;;);for(;;);{"a":3}`), { a: 3 });
});

// ---------------- graphql forensics ----------------

test("dtsg: body forensics classify login vs checkpoint HTML", () => {
	const res = { headers: headers({ "content-type": "text/html; charset=utf-8" }) };
	const loginF = bodyForensics(LOGIN_PAGE, res);
	assert.equal(loginF.contentType, "text/html");
	assert.equal(loginF.loginForm, true);
	assert.equal(loginF.checkpoint, false);
	assert.equal(loginF.bodyLength, LOGIN_PAGE.length);
	assert.match(loginF.title, /Log in to Facebook/);
	assert.equal(htmlFailureClass(LOGIN_PAGE, 200), "auth");

	const cpF = bodyForensics(CHECKPOINT_PAGE, res);
	assert.equal(cpF.checkpoint, true);
	assert.equal(htmlFailureClass(CHECKPOINT_PAGE, 200), "checkpoint");

	const tokenF = bodyForensics(TOKEN_PAGE, res);
	assert.equal(tokenF.dtsgPresent, true);
});

test("dtsg: getSeqID non-JSON HTML carries forensics and classifies auth", async () => {
	const session = createSession({ appState: APP_STATE });
	session.fbDtsg = "dtsg-token";
	const lines = [];
	const { fetchImpl } = makeFetch({
		"/api/graphqlbatch/": () => ok(LOGIN_PAGE, { "content-type": "text/html" }),
		"/api/graphql/": () => ok(LOGIN_PAGE, { "content-type": "text/html" })
	});
	const http = createHttpClient(session, { fetchImpl });
	const gql = createGraphql(session, http, { log: (l) => lines.push(l) });
	await assert.rejects(gql.getSeqID(), (e) => {
		assert.equal(e.zkErrorClass, "auth");
		assert.equal(e.zkDiag.forensics.loginForm, true);
		assert.equal(e.zkDiag.forensics.contentType, "text/html");
		assert.ok(e.zkDiag.forensics.bodyLength > 0);
		return true;
	});
	assert.ok(lines.some((l) => l.includes("loginForm=yes") && l.includes("ct=text/html")));
});

test("dtsg: getSeqID refreshes fb_dtsg first when the session holds none", async () => {
	const session = createSession({ appState: APP_STATE });
	assert.equal(session.fbDtsg, null);
	const seq = JSON.stringify({
		data: { viewer: { message_threads: { sync_sequence_id: "777" } } }
	});
	const { fetchImpl, calls } = makeFetch({
		"/api/graphqlbatch/": () => ok(`{"o0":${seq}}\r\n{"successful_results":1,"error_results":0}`),
		"facebook.com": () => ok(TOKEN_PAGE)
	});
	const http = createHttpClient(session, { fetchImpl });
	const gql = createGraphql(session, http, {});
	assert.equal(await gql.getSeqID(), "777");
	assert.equal(session.fbDtsg, "dtsg-token");
	const batch = calls.find((c) => c.url.includes("/api/graphqlbatch/"));
	const params = new URLSearchParams(batch.body);
	assert.equal(params.get("fb_dtsg"), "dtsg-token");
	assert.equal(params.get("jazoest"), computeJazoest("dtsg-token"));
	assert.equal(params.get("__user"), "111");
	assert.equal(params.get("__a"), "1");
	assert.equal(params.get("lsd"), "lsd-token");
	assert.equal(batch.headers.Origin, "https://www.facebook.com");
	assert.equal(batch.headers["X-FB-Friendly-Name"], "LSPlatformGraphQLLightspeedRequestQuery");
});
