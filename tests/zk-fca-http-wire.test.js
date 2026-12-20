"use strict";

/**
 * FCA ZK HTTP wire-format tests (v2.8.1).
 *
 * Live root cause: undici fetch forcibly sends
 * `sec-fetch-mode: cors` (and forbids Host), and Facebook's edge
 * answers that shape with HTTP 400 "Error" — even with a session
 * the former nx engine logs in with. The legacy `request`-based transport sends
 * no sec-fetch-mode. These tests pin the Node-transport wire shape
 * to the proven legacy one.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const zlib = require("node:zlib");

const { createSession } = require("../fb-chat-api/fca-zk/session");
const { createHttpClient } = require("../fb-chat-api/fca-zk/http");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function fakeAppState(domain) {
	return [
		{ key: "c_user", value: "61590000000000", domain, path: "/", hostOnly: false },
		{ key: "xs", value: "44%3Aabcdef%3A2%3A1700000000%3A-1%3A12345%3A%3AAcXyZ", domain, path: "/", hostOnly: false },
		{ key: "datr", value: "abcDEF123_-xyz", domain, path: "/", hostOnly: false },
		{ key: "sb", value: "sbvalue123", domain, path: "/", hostOnly: false },
		{ key: "fr", value: "0abc.def.ghi", domain, path: "/", hostOnly: false },
		{ key: "dbln", value: "%7B%2261590000000000%22%3A%22tok%22%7D", domain, path: "/login/device-based/", hostOnly: false }
	];
}

function startEcho(handler) {
	return new Promise((resolve) => {
		const seen = [];
		const server = http.createServer((req, res) => {
			let body = "";
			req.on("data", (c) => { body += c; });
			req.on("end", () => {
				seen.push({ method: req.method, url: req.url, headers: req.headers, body });
				handler(req, res, body);
			});
		});
		server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port }));
	});
}

test("cookie header byte-equals the legacy tough-cookie jar for the same appstate", () => {
	const utils = require("../fb-chat-api/utils");
	const jar = utils.getJar();
	const appState = fakeAppState("facebook.com");
	for (const c of appState) {
		jar.setCookie(`${c.key}=${c.value}; expires=undefined; domain=${c.domain}; path=${c.path};`, `http://${c.domain}`);
	}
	const legacy = jar.getCookieString("https://www.facebook.com/");
	const session = createSession({ appState });
	const zk = session.jar.headerFor("https://www.facebook.com/");
	assert.equal(zk, legacy);
	assert.ok(zk.includes("c_user=") && zk.includes("xs=") && zk.includes("datr=") && zk.includes("sb=") && zk.includes("fr="));
	assert.ok(!zk.includes("dbln="), "path-scoped dbln stays off / like legacy");
});

test("jar domain matching covers www and m hosts for domain cookies", () => {
	const session = createSession({ appState: fakeAppState("facebook.com") });
	for (const url of ["https://www.facebook.com/", "https://m.facebook.com/", "https://facebook.com/"]) {
		const header = session.jar.headerFor(url);
		assert.ok(header.includes("c_user="), `${url} carries c_user`);
		assert.ok(header.includes("xs="), `${url} carries xs`);
	}
	const hostOnly = createSession({
		appState: [{ key: "c_user", value: "1", domain: "www.facebook.com", path: "/", hostOnly: true }]
	});
	assert.ok(hostOnly.jar.headerFor("https://www.facebook.com/").includes("c_user="));
	assert.equal(hostOnly.jar.headerFor("https://m.facebook.com/"), "");
});

test("wire shape: legacy headers, no sec-fetch-mode, full cookie jar", async () => {
	const { server, seen, port } = await startEcho((req, res) => {
		res.writeHead(200, { "content-type": "text/html" });
		res.end("<html><title>ok</title></html>");
	});
	try {
		const session = createSession({ appState: fakeAppState("127.0.0.1"), options: { userAgent: UA } });
		const client = createHttpClient(session, {});
		const res = await client.get(`http://127.0.0.1:${port}/`);
		assert.equal(res.status, 200);
		assert.equal(seen.length, 1);
		const h = seen[0].headers;
		assert.equal(h["sec-fetch-mode"], undefined, "no forced sec-fetch-mode (the undici 400 trigger)");
		assert.equal(h["sec-fetch-site"], "same-origin");
		assert.equal(h.referer, "https://www.facebook.com/");
		assert.equal(h.origin, "https://www.facebook.com");
		assert.equal(h.host, `127.0.0.1:${port}`);
		assert.equal(h.connection, "keep-alive");
		assert.equal(h["content-type"], "application/x-www-form-urlencoded");
		assert.equal(h["accept-encoding"], "gzip, deflate");
		assert.equal(h["user-agent"], UA);
		assert.equal(h.accept, undefined, "legacy sends no Accept");
		assert.equal(h["accept-language"], "en-US,en;q=0.9", "v2.9.28: consistent en-US fingerprint header");
		assert.ok(h.cookie.includes("c_user=61590000000000"));
		assert.ok(h.cookie.includes("xs=44%3Aabcdef"), "xs sent verbatim, not re-encoded");
		assert.ok(!h.cookie.includes("dbln="));
	} finally {
		server.close();
	}
});

test("gzip responses decompress and redirects capture cookies per hop", async () => {
	const { server, seen, port } = await startEcho((req, res) => {
		if (req.url === "/redir") {
			res.writeHead(302, { location: "/final", "set-cookie": "sb=refreshed; Domain=127.0.0.1; Path=/" });
			res.end("");
			return;
		}
		res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
		res.end(zlib.gzipSync("<html><title>final</title></html>"));
	});
	try {
		const session = createSession({ appState: fakeAppState("127.0.0.1"), options: { userAgent: UA } });
		const client = createHttpClient(session, {});
		const res = await client.get(`http://127.0.0.1:${port}/redir`);
		assert.equal(res.status, 200);
		assert.ok(res.text.includes("final"));
		assert.equal(seen.length, 2);
		assert.ok(seen[1].headers.cookie.includes("sb=refreshed"), "Set-Cookie from hop 1 rides hop 2");
	} finally {
		server.close();
	}
});

test("HTTP 400 diagnostics log host/path + cookie key names + header names, never values", async () => {
	const { server, port } = await startEcho((req, res) => {
		res.writeHead(400, { "content-type": "text/html" });
		res.end("<html><title>Error</title></html>");
	});
	try {
		const lines = [];
		const session = createSession({ appState: fakeAppState("127.0.0.1"), options: { userAgent: UA } });
		const client = createHttpClient(session, { log: (line) => lines.push(line) });
		const res = await client.get(`http://127.0.0.1:${port}/some/path`);
		assert.equal(res.status, 400);
		const diag = lines.find((l) => l.includes("http 400"));
		assert.ok(diag, "400 diagnostic emitted");
		assert.ok(diag.includes("path=/some/path"));
		assert.ok(diag.includes("cookieKeys=") && diag.includes("c_user") && diag.includes("xs"));
		assert.ok(diag.includes("headerNames=") && diag.includes("sec-fetch-site"));
		assert.ok(!diag.includes("61590000000000"), "no cookie values in diagnostics");
		assert.ok(!diag.includes("44%3Aabcdef"), "no xs value in diagnostics");
	} finally {
		server.close();
	}
});

test("multipart POST serialises fields and files with a boundary", async () => {
	const { server, seen, port } = await startEcho((req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end('{"ok":true}');
	});
	try {
		const session = createSession({ appState: fakeAppState("127.0.0.1"), options: { userAgent: UA } });
		const client = createHttpClient(session, {});
		const res = await client.postMultipart(`http://127.0.0.1:${port}/upload`, {
			__user: "61590000000000",
			upload: { buffer: Buffer.from("hello-file"), filename: "a.txt", contentType: "text/plain" }
		});
		assert.equal(res.status, 200);
		assert.match(seen[0].headers["content-type"], /multipart\/form-data; boundary=/);
		assert.ok(seen[0].body.includes('name="__user"'));
		assert.ok(seen[0].body.includes('filename="a.txt"'));
		assert.ok(seen[0].body.includes("hello-file"));
	} finally {
		server.close();
	}
});

test("form POST sends urlencoded body with legacy headers", async () => {
	const { server, seen, port } = await startEcho((req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end('{"ok":true}');
	});
	try {
		const session = createSession({ appState: fakeAppState("127.0.0.1"), options: { userAgent: UA } });
		session.fbDtsg = "TESTTOKEN";
		const client = createHttpClient(session, {});
		const res = await client.postForm(`http://127.0.0.1:${port}/api/graphqlbatch/`, client.buildCommonForm({ queries: "x" }));
		assert.equal(res.status, 200);
		assert.equal(seen[0].headers["content-type"], "application/x-www-form-urlencoded");
		assert.ok(seen[0].body.includes("__user=61590000000000"));
		assert.ok(seen[0].body.includes("fb_dtsg=TESTTOKEN"));
		assert.ok(Number(seen[0].headers["content-length"]) > 0);
	} finally {
		server.close();
	}
});
