"use strict";

/**
 * FCA ZK login-path tests (v2.8.4): checkpoint classification must
 * not false-positive on bare "checkpoint" substrings inside
 * logged-in script data (live v2.8.3: markers=loggedIn+checkpoint,
 * dtsgFound=no on a session the former nx engine logged in with), fb_dtsg is
 * extracted before the verdict, page fetches use the
 * browser-navigation header profile, surfaces are tried
 * least-challenging first, and the full exported cookie set is
 * sent on login fetches.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const { classifyHomepage, loginWithAppState, tokenSurfaces, MOBILE_UA } = require("../fb-chat-api/fca-zk/login");
const { createSession } = require("../fb-chat-api/fca-zk/session");
const { createHttpClient } = require("../fb-chat-api/fca-zk/http");

const FULL_APP_STATE = [
	{ key: "c_user", value: "111", domain: "facebook.com", path: "/" },
	{ key: "xs", value: "SECRET_XS_VALUE", domain: "facebook.com", path: "/" },
	{ key: "datr", value: "datr-val", domain: "facebook.com", path: "/" },
	{ key: "fr", value: "fr-val", domain: "facebook.com", path: "/" },
	{ key: "sb", value: "sb-val", domain: "facebook.com", path: "/" },
	{ key: "dbln", value: "dbln-val", domain: "facebook.com", path: "/" },
	{ key: "presence", value: "presence-val", domain: "facebook.com", path: "/" },
	{ key: "wd", value: "1280x720", domain: "facebook.com", path: "/" },
	{ key: "dpr", value: "1", domain: "facebook.com", path: "/" },
	{ key: "fbl_st", value: "fbl-val", domain: "facebook.com", path: "/" },
	{ key: "wl_cbv", value: "wl-val", domain: "facebook.com", path: "/" }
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

// A logged-in www page whose script data mentions "checkpoint"
// (module names / URLs) — the v2.8.3 false-positive shape.
const LOGGED_IN_WITH_CHECKPOINT_SUBSTRING = page(
	`<script>["DTSGInitData",[],{"token":"dtsg-token"}]</script>` +
	`<script>{"USER_ID":"111","checkpoint":"/checkpoint/block/","suspicious":"x"}</script>` +
	`<script>CurrentUserInitialData</script><div>Notifications</div><a href="/logout">Log out</a>`
);
const REAL_CHECKPOINT_PAGE = page(
	`<div>Security Check — confirm your identity to continue</div><form action="/checkpoint/block/"><input name="checkpoint"></form>`,
	"Checkpoint"
);
const LOGIN_PAGE = page(
	`<form id="login_form" action="/login/device-based/regular/login/"><input name="email"><input name="pass"></form>`,
	"Log in to Facebook"
);
const BARE_PAGE = page(`<div>hello</div>`);

function makeFetch(routes) {
	const calls = [];
	const fetchImpl = async (url, opts = {}) => {
		const u = String(url);
		calls.push({ url: u, method: opts.method || "GET", headers: opts.headers || {} });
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

function ok(body) {
	return { status: 200, headers: headers(), text: async () => body };
}

function jarWith(state) {
	return createSession({ appState: state }).jar;
}

// ---------------- classification ----------------

test("classify: logged-in page with bare checkpoint substring is ok, not checkpoint", () => {
	const jar = jarWith(FULL_APP_STATE);
	assert.equal(
		classifyHomepage(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING, 200, "https://www.facebook.com/", jar),
		"ok"
	);
});

test("classify: real checkpoint page still classifies checkpoint", () => {
	const jar = jarWith(FULL_APP_STATE);
	assert.equal(
		classifyHomepage(REAL_CHECKPOINT_PAGE, 200, "https://www.facebook.com/", jar),
		"checkpoint"
	);
});

test("classify: /checkpoint/ final URL is checkpoint even with a token present", () => {
	const jar = jarWith(FULL_APP_STATE);
	assert.equal(
		classifyHomepage(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING, 200, "https://www.facebook.com/checkpoint/block/", jar),
		"checkpoint"
	);
});

test("classify: login form is auth", () => {
	const jar = jarWith(FULL_APP_STATE);
	assert.equal(classifyHomepage(LOGIN_PAGE, 200, "https://www.facebook.com/", jar), "auth");
});

test("classify: weak checkpoint substring without token or identity payload is checkpoint", () => {
	const jar = jarWith(FULL_APP_STATE);
	const weak = page(`<div>checkpoint</div>`);
	assert.equal(classifyHomepage(weak, 200, "https://www.facebook.com/", jar), "checkpoint");
});

// ---------------- surface order ----------------

test("surfaces: least-challenging first (me, messages, home, mobile) with mobile UA", () => {
	const surfaces = tokenSurfaces({});
	assert.deepEqual(surfaces.map((s) => s.name), ["me", "messages", "home", "mobile"]);
	assert.equal(surfaces[3].userAgent, MOBILE_UA);
});

// ---------------- login flow ----------------

test("login: extracts fb_dtsg from logged-in page despite checkpoint substring", async () => {
	const { fetchImpl, calls } = makeFetch({ "facebook.com": ok(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING) });
	const session = await loginWithAppState(FULL_APP_STATE, {}, { fetchImpl });
	assert.equal(session.fbDtsg, "dtsg-token");
	assert.equal(session.dtsgMissing, false);
	// first surface tried is /me
	assert.ok(calls[0].url.includes("/me"), `first call was ${calls[0].url}`);
});

test("login: full exported cookie set is sent on login fetches", async () => {
	const { fetchImpl, calls } = makeFetch({ "facebook.com": ok(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING) });
	await loginWithAppState(FULL_APP_STATE, {}, { fetchImpl });
	const cookie = calls[0].headers.Cookie || calls[0].headers.cookie || "";
	for (const key of ["c_user", "xs", "datr", "fr", "sb", "dbln", "presence", "wd", "dpr", "fbl_st", "wl_cbv"]) {
		assert.ok(cookie.includes(`${key}=`), `cookie header missing ${key}`);
	}
});

test("login: page fetches use browser-navigation header shape", async () => {
	const { fetchImpl, calls } = makeFetch({ "facebook.com": ok(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING) });
	await loginWithAppState(FULL_APP_STATE, {}, { fetchImpl });
	const h = calls[0].headers;
	assert.match(h.Accept || "", /text\/html/);
	assert.equal(h["sec-fetch-mode"], "navigate");
	assert.equal(h["sec-fetch-dest"], "document");
	assert.equal(h["Upgrade-Insecure-Requests"], "1");
	assert.equal(h["Content-Type"], undefined);
	assert.equal(h.Origin, undefined);
});

test("login: checkpoint on one surface does not hide tokens on the next", async () => {
	const { fetchImpl } = makeFetch({
		"/messages/": ok(LOGGED_IN_WITH_CHECKPOINT_SUBSTRING),
		"facebook.com/me": (u) => (new URL(u).pathname === "/me" ? ok(REAL_CHECKPOINT_PAGE) : null)
	});
	const session = await loginWithAppState(FULL_APP_STATE, {}, { fetchImpl });
	assert.equal(session.fbDtsg, "dtsg-token");
});

test("login: checkpoint on every surface still throws checkpoint", async () => {
	const { fetchImpl } = makeFetch({ "facebook.com": ok(REAL_CHECKPOINT_PAGE) });
	await assert.rejects(
		loginWithAppState(FULL_APP_STATE, {}, { fetchImpl }),
		(err) => err.zkErrorClass === "checkpoint"
	);
});

test("login: login form on first surface throws auth", async () => {
	const { fetchImpl } = makeFetch({ "facebook.com": ok(LOGIN_PAGE) });
	await assert.rejects(
		loginWithAppState(FULL_APP_STATE, {}, { fetchImpl }),
		(err) => err.zkErrorClass === "auth"
	);
});

// ---------------- http profiles ----------------

test("http: default POST keeps legacy form shape; navigation GET does not", async () => {
	const session = createSession({ appState: FULL_APP_STATE });
	const seen = [];
	const fetchImpl = async (url, opts = {}) => {
		seen.push({ url: String(url), headers: opts.headers || {} });
		return { status: 200, headers: headers(), text: async () => "{}" };
	};
	const http = createHttpClient(session, { fetchImpl });
	await http.postForm("https://www.facebook.com/api/graphql/", { a: "1" });
	await http.get("https://www.facebook.com/", { profile: "navigation" });
	await http.get("https://www.facebook.com/ajax/dtsg/?__a=1", { profile: "xhr" });
	assert.equal(seen[0].headers["Content-Type"], "application/x-www-form-urlencoded");
	assert.equal(seen[0].headers.Origin, "https://www.facebook.com");
	assert.equal(seen[1].headers["Content-Type"], undefined);
	assert.equal(seen[1].headers["sec-fetch-mode"], "navigate");
	assert.equal(seen[2].headers["sec-fetch-mode"], "cors");
	assert.equal(seen[2].headers.Accept, "*/*");
});
