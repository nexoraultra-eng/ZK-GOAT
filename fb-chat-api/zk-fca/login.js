"use strict";

/**
 * ZK FCA engine — cookie login & page-token extraction (original ZK
 * code, Part A)
 *
 * Logs a ZK session in with an appState (cookie) credential set:
 * validates the required cookies, fetches the Facebook homepage,
 * classifies the outcome (ok / auth / checkpoint / network), and
 * extracts the page tokens the engine needs (fb_dtsg, lsd, spin,
 * MQTT config).
 *
 * SECURITY: token/cookie VALUES are stored on the session only —
 * never logged. Diagnostics go through zkForensics' safe one-liners
 * when a logger is supplied.
 */

const { createSession } = require("./session");
const { createHttpClient, HttpError } = require("./http");

let zkErrors = null;
try {
	zkErrors = require("../src/zkErrors");
} catch (_) {
	zkErrors = null;
}
let zkForensics = null;
try {
	zkForensics = require("../src/zkForensics");
} catch (_) {
	zkForensics = null;
}

const HOMEPAGE_URL = "https://www.facebook.com/";
const MESSAGES_URL = "https://www.facebook.com/messages/";

function unescapeFbValue(value) {
	if (value == null) return null;
	let out = String(value)
		.replace(/&amp;/gi, "&")
		.replace(/&quot;/gi, '"')
		.replace(/&#0?39;|&apos;/gi, "'")
		.replace(/\\\//g, "/")
		.replace(/\\u0026/gi, "&");
	out = out.replace(/\\u([0-9a-fA-F]{4})/g, (m, hex) => {
		try {
			return String.fromCharCode(parseInt(hex, 16));
		} catch (_) {
			return m;
		}
	});
	return out;
}

function firstMatch(html, patterns) {
	for (const pattern of patterns) {
		const m = pattern.exec(html);
		if (m && m[1]) return unescapeFbValue(m[1]);
	}
	return null;
}

function extractFbDtsg(html) {
	const body = String(html || "");
	return firstMatch(body, [
		/DTSGInitData[\s\S]{0,400}?"token"\s*:\s*"([^"]+)"/,
		/DTSGInitialData[\s\S]{0,400}?"token"\s*:\s*"([^"]+)"/,
		/"dtsg"\s*:\s*\{[^}]*?"token"\s*:\s*"([^"]+)"/,
		/<input[^>]*name=["']fb_dtsg["'][^>]*value=["']([^"']+)["']/i,
		/<input[^>]*value=["']([^"']+)["'][^>]*name=["']fb_dtsg["']/i,
		/"fb_dtsg"\s*:\s*"([^"]+)"/,
		/"fbDtsg"\s*:\s*"([^"]+)"/,
		/fb_dtsg["']?\s*[:=]\s*["']([A-Za-z0-9_\-:.]+)["']/
	]);
}

function extractLsd(html) {
	const body = String(html || "");
	return firstMatch(body, [
		/"LSD"[\s\S]{0,300}?"token"\s*:\s*"([^"]+)"/,
		/LSDInitialData[\s\S]{0,300}?"token"\s*:\s*"([^"]+)"/,
		/<input[^>]*name=["']lsd["'][^>]*value=["']([^"']+)["']/i,
		/<input[^>]*value=["']([^"']+)["'][^>]*name=["']lsd["']/i,
		/"lsd"\s*:\s*"([^"]+)"/,
		/"__lsd"\s*:\s*"([^"]+)"/
	]);
}

function extractSpin(html) {
	const body = String(html || "");
	const spinR = firstMatch(body, [
		/"__spin_r"\s*:\s*"?(\d+)"?/,
		/__spin_r["']?\s*[:=]\s*["']?(\d+)/,
		/"__rev"\s*:\s*"?(\d+)"?/,
		/"spin_r"\s*:\s*"?(\d+)"?/,
		// ZK v2.7.2: SiteData revision (the legacy makeDefaults
		// source for __rev) — without it GraphQL forms went out
		// with an empty revision.
		/"revision"\s*:\s*"?(\d+)"?/,
		/revision["']?\s*[:=]\s*["']?(\d{6,})/,
		/"rev"\s*:\s*"?(\d{6,})"?/
	]);
	const spinT = firstMatch(body, [
		/"__spin_t"\s*:\s*"?(\d+)"?/,
		/__spin_t["']?\s*[:=]\s*["']?(\d+)/,
		/"spin_t"\s*:\s*"?(\d+)"?/
	]);
	const spinB = firstMatch(body, [
		/"__spin_b"\s*:\s*"([^"]+)"/,
		/"spin_b"\s*:\s*"([^"]+)"/
	]) || "trunk";
	return { spinR, spinT, spinB, rev: spinR, r: spinR, t: spinT };
}

function extractMqttConfig(html) {
	const body = String(html || "");
	if (!body) return null;
	const windowAfter = (marker, size) => {
		const idx = body.indexOf(marker);
		return idx === -1 ? "" : body.slice(idx, idx + (size || 1200));
	};
	const scopes = [
		windowAfter("MqttWebConfig", 1600),
		windowAfter("irisSeqID", 1600),
		windowAfter("iris_seq_id", 1600),
		body
	];
	const pick = (patterns) => {
		for (const scope of scopes) {
			if (!scope) continue;
			const value = firstMatch(scope, patterns);
			if (value) return value;
		}
		return null;
	};
	const endpoint = pick([
		/"endpoint"\s*:\s*"([^"]+)"/,
		/"mqttEndpoint"\s*:\s*"([^"]+)"/,
		/"mqtt_endpoint"\s*:\s*"([^"]+)"/,
		/(wss?:\\?\/\\?\/[^"'\s<>]+)/
	]);
	const irisSeqId = pick([
		/"irisSeqID"\s*:\s*"?(\d+)"?/,
		/"iris_seq_id"\s*:\s*"?(\d+)"?/,
		/"irisSeqId"\s*:\s*"?(\d+)"?/,
		/"sync_sequence_id"\s*:\s*"?(\d+)"?/
	]);
	const appId = pick([
		/"appID"\s*:\s*"?(\d+)"?/,
		/"app_id"\s*:\s*"?(\d+)"?/,
		/"appId"\s*:\s*"?(\d+)"?/
	]);
	const fbid = pick([
		/"fbid"\s*:\s*"?(\d+)"?/,
		/"fbID"\s*:\s*"?(\d+)"?/
	]);
	let region = pick([/"region"\s*:\s*"([^"]+)"/]);
	if (!region && endpoint) {
		const hostMatch = /^wss?:\/\/([^./]+)\./.exec(endpoint);
		if (hostMatch) region = hostMatch[1];
	}
	if (!endpoint && !irisSeqId && !appId) return null;
	return {
		endpoint,
		mqttEndpoint: endpoint,
		appID: appId,
		appId,
		fbid,
		irisSeqId,
		region
	};
}

const CHECKPOINT_MARKERS = [
	"checkpoint", "confirm your identity", "verify your identity",
	"confirm it's you", "suspicious behaviour", "suspicious behavior",
	"security check", "account has been locked", "account locked",
	"account suspended", "account disabled", "unusual activity",
	"manual review", "login blocked", "blocked the login",
	"please login and check", "we need to confirm"
];

function pageMarkers(html) {
	if (zkForensics && typeof zkForensics.collectPageMarkers === "function") {
		try {
			return zkForensics.collectPageMarkers(html);
		} catch (_) {
			/* fall through to local markers */
		}
	}
	const body = String(html || "");
	const text = body.toLowerCase();
	return {
		checkpoint: CHECKPOINT_MARKERS.some((m) => text.includes(m)),
		confirmIdentity: text.includes("confirm your identity") || text.includes("verify your identity"),
		suspicious: text.includes("suspicious"),
		loginForm: /id=["']login_form["']/i.test(body)
			|| /<form[^>]+action=["'][^"']*\/login\//i.test(body)
			|| (/name=["']pass["']/i.test(body) && /name=["']email["']/i.test(body)),
		loggedInMarkers: /"USER_ID"\s*:\s*"[1-9]\d*"/.test(body)
			|| /CurrentUserInitialData/.test(body)
			|| text.includes("/logout"),
		dtsgFound: Boolean(extractFbDtsg(body))
	};
}

/**
 * Classify a homepage fetch: "checkpoint" | "auth" | "ok" | "network".
 */
function classifyHomepage(html, status, finalUrl, jar) {
	const body = String(html || "");
	const url = String(finalUrl || "");
	const markers = pageMarkers(body);
	const hasCUser = jar && typeof jar.has === "function" ? jar.has("c_user") : null;
	if (status != null && (status >= 500 || status === 429 || status === 0)) {
		if (markers.checkpoint || markers.confirmIdentity) return "checkpoint";
		return "network";
	}
	if (/\/checkpoint\//i.test(url) || markers.checkpoint || markers.confirmIdentity || markers.suspicious) {
		return "checkpoint";
	}
	if (markers.loginForm) return "auth";
	if (status === 401) return "auth";
	if (hasCUser === false) return "auth";
	if (markers.loggedInMarkers || markers.dtsgFound) return "ok";
	if (hasCUser) return "ok";
	return "auth";
}

function classifiedError(message, zkErrorClass, details = {}) {
	let cls = zkErrorClass || "unknown";
	let msg = message;
	if (zkErrors && typeof zkErrors.classifyError === "function" && !zkErrorClass) {
		const classified = zkErrors.classifyError({ error: message, statusCode: details.statusCode, code: details.code });
		cls = classified.class;
		msg = classified.message;
	} else if (zkErrors && typeof zkErrors.redactSecrets === "function") {
		msg = zkErrors.redactSecrets(message);
	}
	const err = new Error(msg);
	err.name = cls === "checkpoint" ? "CHECKPOINT" : cls === "auth" ? "NOT_LOGGED_IN" : "ZkFcaError";
	err.error = msg;
	err.zkErrorClass = cls;
	err.zkSessionDead = cls === "auth" || cls === "checkpoint";
	err.code = details.code != null ? details.code : null;
	err.statusCode = details.statusCode != null ? details.statusCode : null;
	err.status = err.statusCode;
	if (details.zkReason) err.zkReason = details.zkReason;
	return err;
}

function asClassified(err, fallbackClass) {
	if (err && err.zkErrorClass) return err;
	const classified = zkErrors && typeof zkErrors.classifyError === "function"
		? zkErrors.classifyError(err)
		: { class: fallbackClass || "unknown", message: "Unexpected error", code: null, statusCode: null };
	const out = classifiedError(classified.message, classified.class, {
		code: classified.code,
		statusCode: classified.statusCode
	});
	if (err instanceof HttpError) out.response = err.response;
	return out;
}

function applyPageTokens(session, html) {
	const fbDtsg = extractFbDtsg(html);
	if (fbDtsg) session.fbDtsg = fbDtsg;
	const lsd = extractLsd(html);
	if (lsd) session.lsd = lsd;
	const spin = extractSpin(html);
	if (spin.spinR) session.spinR = spin.spinR;
	if (spin.spinT) session.spinT = spin.spinT;
	if (spin.spinB) session.spinB = spin.spinB;
	const mqtt = extractMqttConfig(html);
	if (mqtt) {
		if (mqtt.endpoint) session.mqttEndpoint = mqtt.endpoint;
		if (mqtt.appID) session.mqttAppId = mqtt.appID;
		if (mqtt.irisSeqId) session.irisSeqId = mqtt.irisSeqId;
		if (mqtt.region) session.region = mqtt.region;
	}
	if (typeof session.syncIdentityFromJar === "function") session.syncIdentityFromJar();
	return { fbDtsg, lsd, spin, mqtt };
}

function logHomepage(deps, payload) {
	if (!deps || !deps.log) return;
	if (!zkForensics || typeof zkForensics.formatHomepageLine !== "function") return;
	try {
		const line = zkForensics.formatHomepageLine(payload);
		if (typeof deps.log === "function") deps.log(line);
		else if (typeof deps.log.info === "function") deps.log.info("zk-fca", line);
	} catch (_) {
		/* diagnostics must never break login */
	}
}

function appStateFromCredentials(credentials) {
	if (credentials == null) return null;
	if (Array.isArray(credentials) || typeof credentials === "string") return credentials;
	if (typeof credentials === "object") {
		if (credentials.appState != null) return credentials.appState;
		if (credentials.Cookie != null) return credentials.Cookie;
		if (credentials.cookie != null) return credentials.cookie;
		return credentials;
	}
	return null;
}

/**
 * Log in with appState cookies. Returns the ZK session (not a full
 * api — the engine facade is wired by the parent integration).
 * Throws classified errors: auth (missing/rejected cookies),
 * checkpoint (Facebook security check), network (transport/5xx).
 */
async function loginWithAppState(credentials, options, deps = {}) {
	if (options && typeof options === "object" && (options.fetchImpl || options.http || options.homepageUrl) && !deps.fetchImpl && !deps.http) {
		deps = { ...options, ...deps };
		options = options.options || {};
	}
	const session = deps.session || createSession({
		appState: appStateFromCredentials(credentials),
		options,
		deps
	});
	const missing = [];
	if (!session.jar.has("c_user")) missing.push("c_user");
	if (!session.jar.has("xs")) missing.push("xs");
	if (missing.length) {
		throw classifiedError(
			`AppState is missing required cookies (${missing.join(", ")}) — a fresh cookie is needed`,
			"auth",
			{ zkReason: "missing_cookies" }
		);
	}
	const http = deps.http || createHttpClient(session, deps);
	session.http = http;
	const homepageUrl = deps.homepageUrl || HOMEPAGE_URL;
	const messagesUrl = deps.messagesUrl || MESSAGES_URL;

	let home;
	try {
		home = await http.get(homepageUrl);
	} catch (err) {
		logHomepage(deps, { status: 0, finalUrl: homepageUrl, html: "", error: err, hasCUser: session.jar.has("c_user") });
		throw asClassified(err, "network");
	}
	logHomepage(deps, {
		status: home.status,
		finalUrl: home.finalUrl,
		html: home.text,
		hasCUser: session.jar.has("c_user")
	});
	const classification = classifyHomepage(home.text, home.status, home.finalUrl, session.jar);
	if (classification === "checkpoint") {
		throw classifiedError("Facebook checkpoint / identity verification required", "checkpoint", { statusCode: home.status });
	}
	if (classification === "network") {
		throw classifiedError(`Facebook homepage unavailable (HTTP ${home.status})`, "network", { statusCode: home.status });
	}
	if (classification === "auth" || !session.jar.has("c_user")) {
		throw classifiedError("Session not accepted (logged out or cookie expired)", "auth", { statusCode: home.status });
	}
	applyPageTokens(session, home.text);

	if (!session.fbDtsg) {
		// one retry on the messages surface, which carries the tokens
		// even when the homepage markup hides them
		try {
			const messages = await http.get(messagesUrl);
			const msgClass = classifyHomepage(messages.text, messages.status, messages.finalUrl, session.jar);
			if (msgClass === "checkpoint") {
				throw classifiedError("Facebook checkpoint / identity verification required", "checkpoint", { statusCode: messages.status });
			}
			if (msgClass === "auth" || !session.jar.has("c_user")) {
				throw classifiedError("Session not accepted (logged out or cookie expired)", "auth", { statusCode: messages.status });
			}
			if (msgClass === "ok") applyPageTokens(session, messages.text);
		} catch (err) {
			if (err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint")) throw err;
			// a failed messages probe does not kill an otherwise-ok
			// homepage login; GraphQL verification decides later
		}
	}
	session.dtsgMissing = !session.fbDtsg;
	return session;
}

/**
 * Refresh fb_dtsg (and lsd/spin/MQTT config) from the homepage,
 * falling back to the messages page once. Returns true when a
 * fb_dtsg is held afterwards, false when none could be extracted;
 * throws classified errors for auth/checkpoint/network failures.
 */
async function refreshFbDtsg(session, http, deps = {}) {
	if (!session) throw classifiedError("refreshFbDtsg requires a session", "validation");
	const client = http || session.http || createHttpClient(session, deps);
	const urls = [deps.homepageUrl || HOMEPAGE_URL, deps.messagesUrl || MESSAGES_URL];
	for (const url of urls) {
		let res;
		try {
			res = await client.get(url);
		} catch (err) {
			throw asClassified(err, "network");
		}
		const classification = classifyHomepage(res.text, res.status, res.finalUrl, session.jar);
		if (classification === "checkpoint") {
			throw classifiedError("Facebook checkpoint / identity verification required", "checkpoint", { statusCode: res.status });
		}
		if (classification === "auth" || !session.jar.has("c_user")) {
			throw classifiedError("Session not accepted (logged out or cookie expired)", "auth", { statusCode: res.status });
		}
		if (classification === "network") {
			throw classifiedError(`Facebook page unavailable (HTTP ${res.status})`, "network", { statusCode: res.status });
		}
		applyPageTokens(session, res.text);
		if (session.fbDtsg) {
			session.dtsgMissing = false;
			return true;
		}
	}
	session.dtsgMissing = !session.fbDtsg;
	return Boolean(session.fbDtsg);
}

module.exports = {
	extractFbDtsg,
	extractLsd,
	extractSpin,
	extractMqttConfig,
	classifyHomepage,
	loginWithAppState,
	refreshFbDtsg,
	applyPageTokens,
	unescapeFbValue,
	HOMEPAGE_URL,
	MESSAGES_URL
};
