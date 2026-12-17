"use strict";

/**
 * ZK Bot — mbasic credential login (by ZK Zihad, v2.3.3)
 *
 * Replaces the old obfuscated loginMbasic module. Live failure on
 * Render (v2.3.2): it POSTed to "https://mbasic.facebook.comundefined"
 * because the login form's action was undefined and string-concatenated
 * onto the host, so the credential fallback died with ENOTFOUND before
 * ever reaching Facebook — and the raw request-promise error (with the
 * email/password form) was dumped into the logs.
 *
 * This rewrite is plain, auditable code on global fetch:
 *   - GET the mbasic login page, parse the real form (action + hidden
 *     inputs), resolve the action with `new URL(action, base)` and
 *     fall back to the regular login endpoint when the action is
 *     missing or invalid — the POST URL is always a valid https
 *     facebook.com URL
 *   - manual redirect handling with a small cookie jar
 *   - outcome classification: success (c_user cookie → appstate),
 *     checkpoint, two-factor (approvals_code; TOTP secret supported),
 *     wrong-password, unknown
 *   - errors are thrown as plain Error objects with a name and a safe
 *     message only — never request options, forms, or credentials
 *
 * Interface (unchanged for login.js):
 *   loginMbasic({ email, pass, twoFactorSecretOrCode, userAgent, proxy })
 *   → Promise<appstate items { name, value, domain, path, hostOnly,
 *     creation, lastAccessed }>
 */

const cheerio = require("cheerio");

const DEFAULT_BASE = "https://mbasic.facebook.com";
const FALLBACK_LOGIN_PATH = "/login/device-based/regular/login/";
const REQUEST_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 8;
const MAX_ROUNDS = 5;

const DEFAULT_UA = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36";

/* ------------------------------------------------------------------ */
/* Cookie jar                                                          */
/* ------------------------------------------------------------------ */

function createJar() {
	const cookies = new Map(); // `${domain}|${path}|${name}` → cookie

	function keyOf(c) { return `${c.domain}|${c.path}|${c.name}`; }

	function set(cookie) {
		if (!cookie || !cookie.name) return;
		if (cookie.value === "" || cookie.value === undefined) {
			// empty value = deletion marker from the server
			cookies.delete(keyOf(cookie));
			return;
		}
		cookies.set(keyOf(cookie), cookie);
	}

	function setFromHeaders(headers, requestUrl) {
		if (!headers) return;
		let raw = [];
		if (typeof headers.getSetCookie === "function") {
			try { raw = headers.getSetCookie() || []; } catch { raw = []; }
		}
		if (!raw.length) {
			const single = typeof headers.get === "function" ? headers.get("set-cookie") : null;
			if (single) raw = splitSetCookieHeader(single);
		}
		for (const line of raw) {
			const parsed = parseSetCookie(line, requestUrl);
			if (parsed) set(parsed);
		}
	}

	function headerFor(url) {
		let host = "";
		try { host = new URL(url).hostname; } catch { return ""; }
		const pairs = [];
		for (const c of cookies.values()) {
			if (host === c.domain || host.endsWith("." + c.domain) || c.domain.endsWith(host))
				pairs.push(`${c.name}=${c.value}`);
		}
		return pairs.join("; ");
	}

	function get(name) {
		for (const c of cookies.values())
			if (c.name === name) return c;
		return null;
	}

	function has(name) { return Boolean(get(name)); }

	function toAppState() {
		const now = new Date().toISOString();
		return [...cookies.values()]
			.filter((c) => c.domain === "facebook.com" || c.domain.endsWith(".facebook.com"))
			.map((c) => ({
				name: c.name,
				value: c.value,
				domain: c.domain,
				path: c.path || "/",
				hostOnly: Boolean(c.hostOnly),
				creation: now,
				lastAccessed: now
			}));
	}

	return { set, setFromHeaders, headerFor, get, has, toAppState };
}

function splitSetCookieHeader(header) {
	// Split a combined set-cookie header without breaking Expires dates.
	return header.split(/,(?=\s*[^;,=\s]+=[^;,]*)/).map((s) => s.trim()).filter(Boolean);
}

function parseSetCookie(line, requestUrl) {
	if (typeof line !== "string" || !line.includes("=")) return null;
	const parts = line.split(";").map((p) => p.trim());
	const first = parts.shift();
	const eq = first.indexOf("=");
	if (eq <= 0) return null;
	const name = first.slice(0, eq).trim();
	const value = first.slice(eq + 1).trim();
	let domain = "";
	let path = "/";
	let hostOnly = true;
	try { domain = new URL(requestUrl).hostname; } catch { /* keep empty */ }
	for (const part of parts) {
		const i = part.indexOf("=");
		const k = (i === -1 ? part : part.slice(0, i)).trim().toLowerCase();
		const v = i === -1 ? "" : part.slice(i + 1).trim();
		if (k === "domain" && v) { domain = v.replace(/^\./, ""); hostOnly = false; }
		else if (k === "path" && v) path = v;
	}
	if (!domain) return null;
	return { name, value, domain, path, hostOnly };
}

/* ------------------------------------------------------------------ */
/* Form parsing + URL resolution                                       */
/* ------------------------------------------------------------------ */

/**
 * Resolve a form action against the page URL. Returns a valid https
 * facebook.com URL, or the regular-login fallback when the action is
 * missing/invalid/off-host. Never returns "...undefined".
 */
function resolveLoginAction(action, pageUrl, baseUrl = DEFAULT_BASE) {
	const fallback = new URL(FALLBACK_LOGIN_PATH, baseUrl).toString();
	if (!action || typeof action !== "string" || !action.trim())
		return fallback;
	try {
		const resolved = new URL(action.trim(), pageUrl || baseUrl);
		if (resolved.protocol !== "https:") return fallback;
		if (resolved.hostname !== "facebook.com" && !resolved.hostname.endsWith(".facebook.com"))
			return fallback;
		return resolved.toString();
	}
	catch {
		return fallback;
	}
}

function readForm($, $form) {
	const fields = {};
	$form.find("input").each((_, el) => {
		const name = $(el).attr("name");
		if (!name) return;
		const type = ($(el).attr("type") || "text").toLowerCase();
		if (type === "submit" || type === "button" || type === "image") return;
		if ((type === "checkbox" || type === "radio") && !$(el).attr("checked")) return;
		fields[name] = $(el).attr("value") || "";
	});
	const submitNames = [];
	$form.find("input[type='submit'], button[type='submit'], button:not([type])").each((_, el) => {
		const name = $(el).attr("name");
		if (name) submitNames.push({ name, value: $(el).attr("value") || $(el).text().trim() || "" });
	});
	return {
		action: $form.attr("action") || "",
		method: ($form.attr("method") || "get").toLowerCase(),
		fields,
		submitNames
	};
}

/** Find the login form (the one with a password/email input). */
function parseLoginForm(html, pageUrl, baseUrl = DEFAULT_BASE) {
	const $ = cheerio.load(html || "");
	let $form = $("form").filter((_, el) =>
		$(el).find("input[name='pass'], input[name='email'], input[type='password']").length > 0
	).first();
	if (!$form.length) $form = $("form#login_form").first();
	if (!$form.length) return null;
	const form = readForm($, $form);
	return {
		action: resolveLoginAction(form.action, pageUrl, baseUrl),
		rawAction: form.action,
		fields: form.fields,
		submitNames: form.submitNames,
		hasPassField: Object.prototype.hasOwnProperty.call(form.fields, "pass")
			|| $form.find("input[type='password']").length > 0
	};
}

/** Find a checkpoint/2FA continuation form by a marker input/button. */
function parseContinuationForm(html, pageUrl, baseUrl = DEFAULT_BASE) {
	const $ = cheerio.load(html || "");
	let found = null;
	$("form").each((_, el) => {
		if (found) return;
		const form = readForm($, $(el));
		const names = [...Object.keys(form.fields), ...form.submitNames.map((s) => s.name)];
		const isApprovals = names.includes("approvals_code");
		const isThisWasMe = form.submitNames.some((s) => /this was me/i.test(s.name));
		const isContinue = names.includes("name_action_selected")
			|| form.submitNames.some((s) => /submit\[continue\]/i.test(s.name));
		if (isApprovals || isThisWasMe || isContinue) {
			found = {
				kind: isApprovals ? "approvals" : (isThisWasMe ? "this-was-me" : "continue"),
				action: resolveLoginAction(form.action, pageUrl, baseUrl),
				fields: form.fields,
				submitNames: form.submitNames
			};
		}
	});
	return found;
}

/* ------------------------------------------------------------------ */
/* Outcome classification                                              */
/* ------------------------------------------------------------------ */

function classifyLoginResult({ finalUrl = "", html = "", hasCUser = false } = {}) {
	const url = String(finalUrl).toLowerCase();
	const body = String(html).toLowerCase();
	const isCheckpointUrl = /\/checkpoint(\/|\?|$)/.test(url) || url.includes("checkpoint");
	const checkpointMarkers = isCheckpointUrl
		|| body.includes("confirm your identity")
		|| body.includes("security check")
		|| body.includes("unusual activity")
		|| body.includes("account has been locked")
		|| body.includes("we need to confirm");
	const twoFactorMarkers = body.includes("approvals_code")
		|| body.includes("enter login code")
		|| body.includes("login approval needed")
		|| body.includes("two-factor")
		|| body.includes("enter the code");
	const wrongPasswordMarkers = body.includes("incorrect password")
		|| body.includes("password you entered is incorrect")
		|| body.includes("invalid username or password")
		|| body.includes("wrong password")
		|| body.includes("you used an old password")
		|| body.includes("ars=facebook_login_pw_error");

	if (hasCUser && !checkpointMarkers && !twoFactorMarkers) return "success";
	if (twoFactorMarkers) return "two-factor";
	if (checkpointMarkers) return "checkpoint";
	if (wrongPasswordMarkers) return "wrong-password";
	if (hasCUser) return "success";
	return "unknown";
}

function safeLocation(url) {
	try {
		const u = new URL(url);
		return `${u.hostname}${u.pathname}`;
	}
	catch {
		return "facebook.com";
	}
}

function loginError(name, message) {
	const err = new Error(message);
	err.name = name;
	return err;
}

function deriveTwoFactorCode(secretOrCode) {
	if (!secretOrCode || typeof secretOrCode !== "string") return null;
	const raw = secretOrCode.trim();
	if (!raw) return null;
	if (/^\d{6,8}$/.test(raw)) return raw;
	try {
		const toptp = require("totp-generator");
		const normalized = raw.normalize("NFD").toLowerCase()
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/đ/g, "d").replace(/Đ/g, "D")
			.replace(/\(|\)|,/g, "")
			.replace(/ /g, "");
		const code = toptp(normalized);
		return typeof code === "string" && code ? code : null;
	}
	catch {
		return null;
	}
}

/* ------------------------------------------------------------------ */
/* Login flow                                                          */
/* ------------------------------------------------------------------ */

async function loginMbasic(options = {}) {
	const {
		email,
		pass,
		twoFactorSecretOrCode,
		userAgent,
		proxy,
		_fetch,
		_baseUrl
	} = options;

	if (!email || !pass)
		throw loginError("LOGIN_FAILED", "mbasic credential login requires email and password");
	if (proxy)
		throw loginError("NETWORK_ERROR", "proxy is configured but the mbasic fetch login does not support proxies; the m.facebook.com login path already ran with the proxy");

	const fetchImpl = typeof _fetch === "function" ? _fetch : globalThis.fetch;
	if (typeof fetchImpl !== "function")
		throw loginError("NETWORK_ERROR", "fetch is not available in this Node runtime");

	const base = _baseUrl || DEFAULT_BASE;
	const jar = createJar();
	const ua = userAgent || DEFAULT_UA;

	async function request(url, { method = "GET", body = null, referer = null } = {}) {
		let currentUrl = url;
		let currentMethod = method;
		let currentBody = body;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const headers = {
				"user-agent": ua,
				"accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
				"accept-language": "en-US,en;q=0.9",
				"upgrade-insecure-requests": "1"
			};
			const cookieHeader = jar.headerFor(currentUrl);
			if (cookieHeader) headers.cookie = cookieHeader;
			if (referer) headers.referer = referer;
			if (currentMethod === "POST") {
				headers["content-type"] = "application/x-www-form-urlencoded";
				headers.origin = new URL(currentUrl).origin;
			}

			let res;
			try {
				res = await fetchImpl(currentUrl, {
					method: currentMethod,
					headers,
					body: currentMethod === "POST" ? currentBody : undefined,
					redirect: "manual",
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
				});
			}
			catch (err) {
				const code = err && (err.code || (err.cause && err.cause.code) || err.name) || "NETWORK";
				throw loginError("NETWORK_ERROR", `mbasic login request failed (${String(code).slice(0, 40)})`);
			}

			jar.setFromHeaders(res.headers, currentUrl);
			const status = res.status;
			const location = typeof res.headers.get === "function" ? res.headers.get("location") : null;

			if (status >= 300 && status < 400 && location) {
				let next;
				try { next = new URL(location, currentUrl).toString(); }
				catch { throw loginError("NETWORK_ERROR", "mbasic login received an invalid redirect"); }
				referer = currentUrl;
				currentUrl = next;
				if (status === 303 || ((status === 301 || status === 302) && currentMethod === "POST")) {
					currentMethod = "GET";
					currentBody = null;
				}
				continue;
			}

			let text = "";
			try { text = await res.text(); } catch { text = ""; }
			return { status, url: currentUrl, html: text };
		}
		throw loginError("NETWORK_ERROR", "mbasic login exceeded the redirect limit");
	}

	function formBody(fields) {
		const params = new URLSearchParams();
		for (const [k, v] of Object.entries(fields)) params.set(k, v ?? "");
		return params.toString();
	}

	// 1) Load the login page and parse the real form.
	const loginPageUrl = new URL("/login/", base).toString();
	const page = await request(loginPageUrl);
	const form = parseLoginForm(page.html, page.url, base);
	if (!form) {
		const cls = classifyLoginResult({ finalUrl: page.url, html: page.html, hasCUser: jar.has("c_user") });
		if (cls === "checkpoint")
			throw loginError("CHECKPOINT", "Facebook checkpoint detected before login — open the Facebook app on the bot account and clear it, then redeploy");
		throw loginError("LOGIN_FAILED", `mbasic login form not found at ${safeLocation(page.url)}`);
	}

	// 2) Submit credentials with every hidden field the form carried.
	const fields = { ...form.fields, email, pass };
	const loginSubmit = form.submitNames.find((s) => /login/i.test(s.name)) || form.submitNames[0];
	if (loginSubmit) fields[loginSubmit.name] = loginSubmit.value || "Log In";
	let result = await request(form.action, {
		method: "POST",
		body: formBody(fields),
		referer: page.url
	});

	// 3) Walk checkpoint / 2FA / continue pages until success or a
	//    definitive failure. Bounded rounds, no hot loop.
	for (let round = 0; round < MAX_ROUNDS; round++) {
		const cls = classifyLoginResult({ finalUrl: result.url, html: result.html, hasCUser: jar.has("c_user") });

		if (cls === "success")
			return jar.toAppState();
		if (cls === "wrong-password")
			throw loginError("WRONG_ACCOUNT", "Facebook rejected the email/password (wrong or old password)");

		const continuation = parseContinuationForm(result.html, result.url, base);

		if (cls === "two-factor" || (continuation && continuation.kind === "approvals")) {
			const code = deriveTwoFactorCode(twoFactorSecretOrCode);
			if (!code)
				throw loginError("2FA_CODE_REQUIRED", "Facebook requires a two-factor login code — approve the login in the Facebook app or configure a 2FA secret, then redeploy");
			if (!continuation)
				throw loginError("2FA_CODE_REQUIRED", "Facebook requires a two-factor login code but no code form was found — approve the login in the Facebook app, then redeploy");
			const nextFields = { ...continuation.fields, approvals_code: code };
			const submit = continuation.submitNames.find((s) => /submit code/i.test(s.name)) || continuation.submitNames[0];
			if (submit) nextFields[submit.name] = submit.value || "";
			result = await request(continuation.action, {
				method: "POST",
				body: formBody(nextFields),
				referer: result.url
			});
			continue;
		}

		if (continuation && continuation.kind === "this-was-me") {
			const nextFields = { ...continuation.fields };
			const submit = continuation.submitNames.find((s) => /this was me/i.test(s.name));
			if (submit) nextFields[submit.name] = submit.value || "";
			result = await request(continuation.action, {
				method: "POST",
				body: formBody(nextFields),
				referer: result.url
			});
			continue;
		}

		if (continuation && continuation.kind === "continue") {
			const nextFields = { ...continuation.fields };
			if (Object.prototype.hasOwnProperty.call(nextFields, "name_action_selected"))
				nextFields.name_action_selected = "save_device";
			const submit = continuation.submitNames.find((s) => /continue/i.test(s.name)) || continuation.submitNames[0];
			if (submit) nextFields[submit.name] = submit.value || "";
			result = await request(continuation.action, {
				method: "POST",
				body: formBody(nextFields),
				referer: result.url
			});
			continue;
		}

		if (cls === "checkpoint")
			throw loginError("CHECKPOINT", "Facebook checkpoint detected during credential login — open the Facebook app on the bot account, approve the login ('This was me') / clear the checkpoint, then redeploy");

		// Unknown page: if we somehow hold c_user, accept the session;
		// otherwise fail with the safe location only.
		if (jar.has("c_user"))
			return jar.toAppState();
		throw loginError("LOGIN_FAILED", `mbasic credential login did not complete (ended at ${safeLocation(result.url)})`);
	}

	if (jar.has("c_user"))
		return jar.toAppState();
	throw loginError("LOGIN_FAILED", `mbasic credential login did not complete after ${MAX_ROUNDS} steps (ended at ${safeLocation(result.url)})`);
}

module.exports = loginMbasic;
module.exports._test = {
	createJar,
	parseSetCookie,
	resolveLoginAction,
	parseLoginForm,
	parseContinuationForm,
	classifyLoginResult,
	deriveTwoFactorCode,
	FALLBACK_LOGIN_PATH
};
