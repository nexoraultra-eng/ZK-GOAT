"use strict";

/**
 * ZK Bot — credential login flows: mbasic + www (by ZK Zihad)
 *
 * v2.3.3 replaced the old obfuscated loginMbasic module (it POSTed to
 * "https://mbasic.facebook.comundefined" and leaked the credential
 * form into logs). v2.3.4 adds:
 *   - SAFE diagnostics on every login response (status, pathname,
 *     checkpoint/2FA/login-error/save-device/c_user flags — see
 *     zkLoginDiagnostics.js), so a failure is never a bare [unknown]
 *   - a second attempt path through www.facebook.com when the mbasic
 *     flow fails unknown/checkpoint (wired in login.js)
 *
 * Plain, auditable code on global fetch:
 *   - GET the login page, parse the real form (action + hidden
 *     inputs), resolve the action with `new URL(action, base)` and
 *     fall back to the regular login endpoint when the action is
 *     missing or invalid — the POST URL is always a valid https
 *     facebook.com URL
 *   - manual redirect handling with a small cookie jar
 *   - outcome classification: success (c_user cookie → appstate),
 *     checkpoint, two-factor (approvals_code; TOTP secret supported),
 *     wrong-password, unknown
 *   - errors are plain Error objects with a name, a safe message and
 *     zkMarkers/zkFlow/zkClass diagnostics — never request options,
 *     forms, page bodies, or credentials
 *
 * Interfaces (for login.js):
 *   loginMbasic({ email, pass, twoFactorSecretOrCode, userAgent,
 *     proxy, onDiagnostic }) → Promise<appstate items>
 *   loginMbasic.loginWww(same options) → Promise<appstate items>
 * appstate items: { name, value, domain, path, hostOnly, creation,
 * lastAccessed }
 */

const cheerio = require("cheerio");
const {
	collectMarkers,
	classifyMarkers,
	formatMarkerLine
} = require("./zkLoginDiagnostics.js");

const DEFAULT_BASE = "https://mbasic.facebook.com";
const WWW_BASE = "https://www.facebook.com";
const FALLBACK_LOGIN_PATH = "/login/device-based/regular/login/";
const REQUEST_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 8;
const MAX_ROUNDS = 5;

const DEFAULT_UA = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36";
// v2.9.28: canonical desktop fingerprint (zkFingerprint) for the www flow.
// The mbasic flow keeps a mobile UA: mbasic is a mobile surface and a
// desktop UA there is a shape no real browser sends (same rule as ZK FCA).
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FLOWS = {
	mbasic: { name: "mbasic", base: DEFAULT_BASE, loginPath: "/login/", defaultUa: DEFAULT_UA },
	www: { name: "www", base: WWW_BASE, loginPath: "/login/", defaultUa: DESKTOP_UA }
};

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

/** Find a checkpoint/2FA/save-device continuation form by marker. */
function parseContinuationForm(html, pageUrl, baseUrl = DEFAULT_BASE) {
	const $ = cheerio.load(html || "");
	let found = null;
	$("form").each((_, el) => {
		if (found) return;
		const form = readForm($, $(el));
		const names = [...Object.keys(form.fields), ...form.submitNames.map((s) => s.name)];
		const isApprovals = names.includes("approvals_code");
		const isThisWasMe = form.submitNames.some((s) => /this was me/i.test(s.name));
		const isSaveDevice = names.includes("name_action_selected")
			|| Object.values(form.fields).some((v) => v === "save_device")
			|| form.submitNames.some((s) => /save/i.test(s.name) && /device|browser/i.test(s.name + " " + s.value));
		const isContinue = names.includes("name_action_selected")
			|| form.submitNames.some((s) => /submit\[continue\]/i.test(s.name));
		if (isApprovals || isThisWasMe || isContinue || isSaveDevice) {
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
/* Outcome classification (delegates to zkLoginDiagnostics)            */
/* ------------------------------------------------------------------ */

function classifyLoginResult({ finalUrl = "", html = "", status = 0, hasCUser = false } = {}) {
	return classifyMarkers(collectMarkers({ finalUrl, html, status, hasCUser }));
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

function loginError(name, message, diag = null) {
	const err = new Error(message);
	err.name = name;
	if (diag) {
		err.zkMarkers = diag.markers || null;
		err.zkFlow = diag.flow || null;
		err.zkClass = diag.cls || null;
		err.zkDiagnostics = diag.markers ? [formatMarkerLine(diag.markers, diag.flow)] : [];
	}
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
/* Shared login flow (mbasic + www)                                    */
/* ------------------------------------------------------------------ */

async function runCredentialFlow(flow, options = {}) {
	const {
		email,
		pass,
		twoFactorSecretOrCode,
		userAgent,
		proxy,
		onDiagnostic,
		_fetch,
		_baseUrl
	} = options;

	if (!email || !pass)
		throw loginError("LOGIN_FAILED", `${flow.name} credential login requires email and password`);
	if (proxy)
		throw loginError("NETWORK_ERROR", `proxy is configured but the ${flow.name} fetch login does not support proxies; the m.facebook.com login path already ran with the proxy`);

	const fetchImpl = typeof _fetch === "function" ? _fetch : globalThis.fetch;
	if (typeof fetchImpl !== "function")
		throw loginError("NETWORK_ERROR", "fetch is not available in this Node runtime");

	const base = _baseUrl || flow.base;
	const jar = createJar();
	const ua = userAgent || flow.defaultUa;
	const emitDiagnostic = typeof onDiagnostic === "function" ? onDiagnostic : () => {};

	function diagnose(result) {
		const markers = collectMarkers({
			finalUrl: result.url,
			html: result.html,
			status: result.status,
			hasCUser: jar.has("c_user")
		});
		const cls = classifyMarkers(markers);
		emitDiagnostic(formatMarkerLine(markers, flow.name), markers, cls);
		return { markers, cls };
	}

	function fail(name, message, diag) {
		return loginError(name, message, { markers: diag && diag.markers, flow: flow.name, cls: diag && diag.cls });
	}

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
				throw loginError("NETWORK_ERROR", `${flow.name} login request failed (${String(code).slice(0, 40)})`);
			}

			jar.setFromHeaders(res.headers, currentUrl);
			const status = res.status;
			const location = typeof res.headers.get === "function" ? res.headers.get("location") : null;

			if (status >= 300 && status < 400 && location) {
				let next;
				try { next = new URL(location, currentUrl).toString(); }
				catch { throw loginError("NETWORK_ERROR", `${flow.name} login received an invalid redirect`); }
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
		throw loginError("NETWORK_ERROR", `${flow.name} login exceeded the redirect limit`);
	}

	function formBody(fields) {
		const params = new URLSearchParams();
		for (const [k, v] of Object.entries(fields)) params.set(k, v ?? "");
		return params.toString();
	}

	// 1) Load the login page and parse the real form.
	const loginPageUrl = new URL(flow.loginPath, base).toString();
	const page = await request(loginPageUrl);
	const form = parseLoginForm(page.html, page.url, base);
	if (!form) {
		const diag = diagnose(page);
		if (diag.cls === "checkpoint")
			throw fail("CHECKPOINT", "Facebook checkpoint detected before login — open the Facebook app on the bot account and clear it, then redeploy", diag);
		throw fail("LOGIN_FAILED", `${flow.name} login form not found at ${safeLocation(page.url)}`, diag);
	}

	// 2) Submit credentials with every hidden field the form carried.
	//    www forms carry an (empty) encpass field the browser JS fills;
	//    mirror that format when present, and always send `pass`.
	const fields = { ...form.fields, email, pass };
	if (Object.prototype.hasOwnProperty.call(form.fields, "encpass"))
		fields.encpass = `#PWD_BROWSER:0:${Math.floor(Date.now() / 1000)}:${pass}`;
	const loginSubmit = form.submitNames.find((s) => /login/i.test(s.name)) || form.submitNames[0];
	if (loginSubmit) fields[loginSubmit.name] = loginSubmit.value || "Log In";
	let result = await request(form.action, {
		method: "POST",
		body: formBody(fields),
		referer: page.url
	});

	// 3) Walk checkpoint / 2FA / continue pages until success or a
	//    definitive failure. Bounded rounds, no hot loop. Every round
	//    emits a safe marker line so the log shows what Facebook
	//    actually returned.
	let lastDiag = null;
	for (let round = 0; round < MAX_ROUNDS; round++) {
		const diag = diagnose(result);
		lastDiag = diag;
		const cls = diag.cls;

		if (cls === "success")
			return jar.toAppState();
		if (cls === "wrong-password")
			throw fail("WRONG_ACCOUNT", "Facebook rejected the email/password (wrong or old password)", diag);

		const continuation = parseContinuationForm(result.html, result.url, base);

		if (cls === "two-factor" || (continuation && continuation.kind === "approvals")) {
			const code = deriveTwoFactorCode(twoFactorSecretOrCode);
			if (!code)
				throw fail("2FA_CODE_REQUIRED", "Facebook requires a two-factor login code — approve the login in the Facebook app or configure a 2FA secret, then redeploy", diag);
			if (!continuation)
				throw fail("2FA_CODE_REQUIRED", "Facebook requires a two-factor login code but no code form was found — approve the login in the Facebook app, then redeploy", diag);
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

		// ZK v2.3.4: a completed save-device/continue step lands back
		// on the checkpoint URL with c_user set and no further form —
		// that is an established session, not a checkpoint. Only a
		// checkpoint page WITH a continuation form (handled above) or
		// without c_user is a real checkpoint.
		if (cls === "checkpoint" && jar.has("c_user") && !continuation)
			return jar.toAppState();

		if (cls === "checkpoint")
			throw fail("CHECKPOINT", "Facebook checkpoint detected during credential login — open the Facebook app on the bot account, approve the login ('This was me') / clear the checkpoint, then redeploy", diag);

		// Unknown page: if we somehow hold c_user, accept the session;
		// otherwise fail with the safe location + marker line.
		if (jar.has("c_user"))
			return jar.toAppState();
		throw fail("LOGIN_FAILED", `${flow.name} credential login did not complete (ended at ${safeLocation(result.url)})`, diag);
	}

	if (jar.has("c_user"))
		return jar.toAppState();
	throw fail("LOGIN_FAILED", `${flow.name} credential login did not complete after ${MAX_ROUNDS} steps (ended at ${safeLocation(result.url)})`, lastDiag);
}

async function loginMbasic(options = {}) {
	return runCredentialFlow(FLOWS.mbasic, options);
}

async function loginWww(options = {}) {
	return runCredentialFlow(FLOWS.www, options);
}

module.exports = loginMbasic;
module.exports.loginWww = loginWww;
module.exports._test = {
	createJar,
	parseSetCookie,
	resolveLoginAction,
	parseLoginForm,
	parseContinuationForm,
	classifyLoginResult,
	deriveTwoFactorCode,
	runCredentialFlow,
	FLOWS,
	FALLBACK_LOGIN_PATH
};
