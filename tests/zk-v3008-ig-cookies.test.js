"use strict";

// v3.0.8: ZK_IG_COOKIES accepts the exports a phone
// browser actually produces — Cookie Editor JSON
// (cookies.json, every domain mixed) and Netscape
// cookies.txt — beside the plain header string.
// JSON/Netscape entries filter to instagram.com,
// expired entries drop, survivors rebuild into one
// header. Logs carry auth class + count, never values.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

const FUTURE = Math.floor(Date.now() / 1000) + 86400;
const PAST = Math.floor(Date.now() / 1000) - 86400;

// The user's Cookie Manager list (2026-12-21): 11 IG
// cookies, exported mixed with other domains.
const IG_JSON = [
  { name: "csrftoken", value: "csrf-json-1", domain: ".instagram.com", path: "/", expirationDate: FUTURE },
  { name: "datr", value: "datr-1", domain: ".instagram.com", path: "/" },
  { name: "dpr", value: "2", domain: ".instagram.com", path: "/" },
  { name: "ds_user_id", value: "4242", domain: ".instagram.com", path: "/" },
  { name: "ig_did", value: "did-json-1", domain: ".instagram.com", path: "/" },
  { name: "mid", value: "mid-json-1", domain: ".instagram.com", path: "/" },
  { name: "ps_l", value: "1", domain: ".instagram.com", path: "/" },
  { name: "ps_n", value: "1", domain: ".instagram.com", path: "/" },
  { name: "rur", value: "rur-1", domain: ".instagram.com", path: "/" },
  { name: "sessionid", value: "4242%3Ajsonsession%3Azz", domain: ".instagram.com", path: "/", expirationDate: FUTURE },
  { name: "wd", value: "360x640", domain: ".instagram.com", path: "/" }
];

test("version 3.0.10", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.1.0");
});

test("ig cookies: Cookie Editor JSON array filters to instagram.com and rebuilds the header", () => {
  const mixed = [
    ...IG_JSON,
    { name: "c_user", value: "fb-user-1", domain: ".facebook.com", path: "/" },
    { name: "sessionid", value: "google-session", domain: ".google.com", path: "/" },
    { name: "sessionid", value: "expired-session", domain: ".instagram.com", path: "/", expirationDate: PAST }
  ];
  const parsed = music.parseIgCookies(JSON.stringify(mixed, null, 2));
  assert.equal(parsed.format, "json");
  assert.equal(parsed.count, 11);
  assert.equal(parsed.cookies.sessionid, "4242%3Ajsonsession%3Azz", "expired + foreign sessionid copies dropped");
  assert.equal(parsed.cookies.c_user, undefined, "facebook.com cookie filtered out");

  const cfg = music.igMusicConfig({ igCookies: JSON.stringify(mixed) });
  assert.equal(cfg.sessionId, "4242%3Ajsonsession%3Azz");
  assert.equal(cfg.dsUserId, "4242");
  assert.equal(cfg.csrfToken, "csrf-json-1");
  assert.equal(cfg.cookieSource, "full-cookies");
  assert.equal(cfg.cookieCount, 11);
  assert.equal(cfg.cookieFormat, "json");
  assert.equal(music.igAuthSummary(cfg), "auth=full-cookies count=11 format=json");

  const headers = music.buildIgAuthHeaders(cfg);
  assert.ok(headers.Cookie.startsWith("sessionid=4242%3Ajsonsession%3Azz; ds_user_id=4242; csrftoken=csrf-json-1"));
  assert.ok(headers.Cookie.includes("rur=rur-1"), "whole IG set rides, not just the known five");
  assert.ok(headers.Cookie.includes("datr=datr-1"));
  assert.ok(!headers.Cookie.includes("fb-user-1"), "foreign cookies never ride");
  assert.equal(headers["X-CSRFToken"], "csrf-json-1");
});

test("ig cookies: JSON wrappers — {cookies:[...]}, single object, name->value map", () => {
  const wrapped = music.parseIgCookies(JSON.stringify({ cookies: IG_JSON }));
  assert.equal(wrapped.format, "json");
  assert.equal(wrapped.count, 11);

  const single = music.parseIgCookies(JSON.stringify({ name: "sessionid", value: "777%3Asolo%3Azz", domain: "instagram.com" }));
  assert.equal(single.cookies.sessionid, "777%3Asolo%3Azz");

  const map = music.parseIgCookies(JSON.stringify({ sessionid: "888%3Amap%3Azz", csrftoken: "csrf-map-1" }));
  assert.equal(map.cookies.sessionid, "888%3Amap%3Azz");
  assert.equal(map.cookies.csrftoken, "csrf-map-1");

  // Apex-domain copy wins over a subdomain copy of the same name.
  const dup = music.parseIgCookies(JSON.stringify([
    { name: "sessionid", value: "subdomain-copy", domain: "www.instagram.com" },
    { name: "sessionid", value: "apex-copy", domain: ".instagram.com" }
  ]));
  assert.equal(dup.cookies.sessionid, "apex-copy");
});

test("ig cookies: broken JSON never becomes a session", () => {
  assert.equal(music.igMusicConfig({ igCookies: "[not json at all" }), null);
  const foreignOnly = music.parseIgCookies(JSON.stringify([
    { name: "sessionid", value: "fb-only", domain: ".facebook.com" }
  ]));
  assert.equal(foreignOnly.format, "json");
  assert.equal(foreignOnly.count, 0);
  assert.equal(music.igMusicConfig({ igCookies: JSON.stringify([{ name: "sessionid", value: "fb-only", domain: ".facebook.com" }]) }), null);
});

test("ig cookies: Netscape cookies.txt lines parse, filter and drop expired", () => {
  const netscape = [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t" + FUTURE + "\tsessionid\t555%3Anetscape%3Azz",
    ".instagram.com\tTRUE\t/\tFALSE\t" + FUTURE + "\tds_user_id\t555",
    ".instagram.com\tTRUE\t/\tFALSE\t" + FUTURE + "\tcsrftoken\tcsrf-netscape-1",
    ".instagram.com\tTRUE\t/\tFALSE\t" + PAST + "\tmid\tmid-expired",
    ".facebook.com\tTRUE\t/\tTRUE\t" + FUTURE + "\tc_user\tfb-user-2",
    ""
  ].join("\n");
  const parsed = music.parseIgCookies(netscape);
  assert.equal(parsed.format, "netscape");
  assert.equal(parsed.count, 3);
  assert.equal(parsed.cookies.sessionid, "555%3Anetscape%3Azz");
  assert.equal(parsed.cookies.mid, undefined, "expired entry dropped");
  assert.equal(parsed.cookies.c_user, undefined, "foreign entry filtered");

  const cfg = music.igMusicConfig({ igCookies: netscape });
  assert.equal(cfg.dsUserId, "555");
  assert.equal(cfg.cookieSource, "full-cookies");
  assert.equal(cfg.cookieFormat, "netscape");
  assert.equal(cfg.cookieCount, 3);
});

test("ig cookies: header string still works (Cookie: prefix, newline joins)", () => {
  const parsed = music.parseIgCookies("Cookie: sessionid=999%3Ahead%3Azz; ds_user_id=999\ncsrftoken=csrf-head-1; mid=mid-head-1");
  assert.equal(parsed.format, "header");
  assert.equal(parsed.count, 4);
  assert.equal(parsed.cookies.csrftoken, "csrf-head-1");

  const cfg = music.igMusicConfig({ igCookies: "sessionid=999%3Ahead%3Azz; ds_user_id=999; csrftoken=csrf-head-1" });
  assert.equal(cfg.cookieSource, "full-cookies");
  assert.equal(cfg.cookieCount, 3);
  assert.equal(cfg.cookieFormat, "header");
});

test("ig cookies: sessionid-only stays sessionid-only with count 0", () => {
  const cfg = music.igMusicConfig({ igSessionId: "111%3Aonly%3Azz" });
  assert.equal(cfg.cookieSource, "sessionid-only");
  assert.equal(cfg.cookieCount, 0);
  assert.equal(cfg.cookieFormat, "none");
  assert.equal(music.igAuthSummary(cfg), "auth=sessionid-only count=0 format=none");
  const headers = music.buildIgAuthHeaders(cfg);
  assert.ok(headers.Cookie.includes("sessionid=111%3Aonly%3Azz"));
  assert.ok(headers.Cookie.includes("ds_user_id=111"));
});

test("ig cookies: values are sanitized so nothing breaks out of its header slot", () => {
  const header = music.buildIgCookieHeader({
    sessionid: "abc; injected=1\nSet-Cookie: evil",
    "bad name": "x",
    csrftoken: '"quoted-token"'
  });
  assert.ok(!header.includes("\n"));
  assert.ok(!header.includes("injected=1;") && !header.includes("; injected"), "separator stripped from value");
  assert.ok(!header.includes("bad name"), "invalid cookie name dropped");
  assert.ok(header.includes("csrftoken=quoted-token"), "surrounding quotes stripped");
});

test("ig cookies: parseIgCookieString back-compat returns the map for every format", () => {
  assert.equal(music.parseIgCookieString(JSON.stringify(IG_JSON)).sessionid, "4242%3Ajsonsession%3Azz");
  assert.equal(music.parseIgCookieString("sessionid=1%3Aa%3Ab").sessionid, "1%3Aa%3Ab");
  assert.deepEqual(music.parseIgCookieString(""), {});
});

test("ig search logs auth=full-cookies count=N and never a cookie value", async () => {
  music.igCatalogState.parkedUntil = 0;
  music.igCatalogState.cache.clear();
  const logs = [];
  const fetchImpl = async () => ({
    ok: false,
    status: 403,
    text: async () => JSON.stringify({ message: "login_required", error_type: "login_required" })
  });
  const m = music.createMusic(null, null, null, null, {
    fetchImpl,
    igCookies: JSON.stringify(IG_JSON),
    log: (line) => logs.push(line)
  });
  await m.searchMusic("mood off", { limit: 3 }).catch(() => []);
  const joined = logs.join("\n");
  assert.ok(joined.includes("ig-search auth=full-cookies count=11 format=json"), "auth class + count logged");
  assert.ok(/FAIL http=403 challenge=login_required .*auth=full-cookies count=11 format=json/.test(joined), "failure line carries the count too");
  assert.ok(!joined.includes("4242%3Ajsonsession%3Azz"), "session value never logged");
  assert.ok(!joined.includes("csrf-json-1"), "csrftoken value never logged");
  music.igCatalogState.parkedUntil = 0;
  music.igCatalogState.cache.clear();
});
