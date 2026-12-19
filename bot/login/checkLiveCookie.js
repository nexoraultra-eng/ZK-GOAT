"use strict";

/**
 * ZK Bot — Facebook cookie pre-check (by ZK Zihad)
 *
 * Classifies what Facebook returns for the saved cookie instead of a
 * bare boolean. The old version used axios and treated "the 3 magic
 * markers are missing" as "cookie invalid" — from datacenter IPs
 * (Render/Railway) Facebook often answers with checkpoint or login
 * markup, so perfectly valid cookies were declared dead and the real
 * FCA login was never attempted.
 *
 * IMPORTANT: this is only a pre-check for logging/diagnostics. The
 * result must never gate the real FCA login attempt — Facebook's
 * mbasic markup varies by IP/UA, and only the FCA login itself is
 * authoritative.
 *
 * Statuses:
 *   "valid"      — logged-in markers found
 *   "checkpoint" — Facebook wants identity confirmation (checkpoint)
 *   "logged-out" — login form / redirect to login
 *   "unknown"    — network error or unrecognized response
 *
 * @returns {Promise<{status: string, detail: string, httpStatus: number|null, finalUrl: string|null}>}
 */

// v2.9.28: canonical desktop fingerprint (zkFingerprint) — one UA everywhere.
const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const START_URL = "https://mbasic.facebook.com/settings";
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15000;

// Markers that only appear on pages served to a logged-in session.
const VALID_MARKERS = [
	"/privacy/xcs/action/logging/",
	"/notifications.php?",
	'href="/login/save-password-interstitial',
	"mbasic_logout",
	"/logout.php",
	'name="fb_dtsg"'
];

// Markers for checkpoint / identity-confirmation flows.
// v2.8.9: the bare substring "checkpoint" is NOT a marker —
// ordinary logged-in Facebook HTML contains it in script data,
// and matching it caused the same false-positive class as the
// v2.8.4 ZK FCA login bug (healthy sessions classified as
// checkpointed). Only checkpoint URLs and identity-confirmation
// phrasing count.
const CHECKPOINT_MARKERS = [
	"/checkpoint/",
	"confirm your identity",
	"confirm it's you",
	"confirm it&#039;s you",
	"we need to confirm",
	"security check",
	"help us confirm",
	"verify your identity",
	"1357001",
	"1357031"
];

// Markers for the logged-out login form.
const LOGGED_OUT_MARKERS = [
	'id="login_form"',
	'name="pass"',
	'name="email"',
	"login/save-device",
	"/login/?next=",
	"you must log in"
];

function includesAny(haystack, needles) {
	return needles.some((n) => haystack.includes(n));
}

/**
 * Pure classifier — exported for unit tests.
 * @param {{statusCode?: number, url?: string, location?: string, body?: string}} input
 * @returns {{status: string, detail: string}}
 */
function classifyCookieResponse(input = {}) {
	const url = String(input.url || "").toLowerCase();
	const location = String(input.location || "").toLowerCase();
	const body = String(input.body || "").toLowerCase();
	const statusCode = Number(input.statusCode) || 0;

	// Checkpoint wins over everything: a checkpoint page may still
	// contain logged-in-looking fragments.
	if (
		url.includes("/checkpoint") ||
		location.includes("/checkpoint") ||
		includesAny(body, CHECKPOINT_MARKERS)
	) {
		return { status: "checkpoint", detail: "Facebook is asking for identity confirmation (checkpoint)", conclusive: true };
	}

	if (includesAny(body, VALID_MARKERS)) {
		return { status: "valid", detail: "logged-in markers found on mbasic settings page", conclusive: true };
	}

	if (
		url.includes("/login") ||
		location.includes("/login") ||
		includesAny(body, LOGGED_OUT_MARKERS)
	) {
		return { status: "logged-out", detail: "Facebook returned the login form (session not accepted)", conclusive: true };
	}

	// Everything below is inconclusive: datacenter IPs routinely
	// get HTTP 400 / odd markup from mbasic for healthy sessions,
	// so callers must not treat it as session-death evidence.
	if (statusCode >= 300 && statusCode < 400) {
		return { status: "unknown", detail: `unexpected redirect (HTTP ${statusCode})`, conclusive: false };
	}
	if (statusCode && statusCode !== 200) {
		return { status: "unknown", detail: `unexpected HTTP ${statusCode} from mbasic`, conclusive: false };
	}
	return { status: "unknown", detail: "no recognizable logged-in, checkpoint, or login markers", conclusive: false };
}

function timeoutSignal(ms) {
	if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
		return AbortSignal.timeout(ms);
	const controller = new AbortController();
	setTimeout(() => controller.abort(), ms).unref?.();
	return controller.signal;
}

async function checkLiveCookie(cookie, userAgent) {
	if (!cookie || typeof cookie !== "string" || !cookie.includes("=")) {
		return { status: "unknown", detail: "no cookie string provided", conclusive: false, httpStatus: null, finalUrl: null };
	}
	if (typeof fetch !== "function") {
		return { status: "unknown", detail: "global fetch unavailable (Node < 18)", conclusive: false, httpStatus: null, finalUrl: null };
	}

	const headers = {
		cookie,
		"user-agent": userAgent || DEFAULT_UA,
		accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
		"accept-language": "en-US,en;q=0.9",
		"upgrade-insecure-requests": "1"
	};

	let url = START_URL;
	try {
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const res = await fetch(url, {
				method: "GET",
				headers,
				redirect: "manual",
				signal: timeoutSignal(TIMEOUT_MS)
			});

			if (res.status >= 300 && res.status < 400) {
				const location = res.headers.get("location") || "";
				// Classify the redirect target before following it:
				// a bounce to /login or /checkpoint is already decisive.
				const redirectVerdict = classifyCookieResponse({
					statusCode: res.status,
					url,
					location,
					body: ""
				});
				if (redirectVerdict.status === "checkpoint" || redirectVerdict.status === "logged-out") {
					return { ...redirectVerdict, httpStatus: res.status, finalUrl: url };
				}
				if (!location || hop === MAX_REDIRECTS) {
					return { status: "unknown", detail: `redirect chain ended (HTTP ${res.status})`, conclusive: false, httpStatus: res.status, finalUrl: url };
				}
				url = new URL(location, url).toString();
				continue;
			}

			const body = await res.text();
			const verdict = classifyCookieResponse({ statusCode: res.status, url, body });
			return { ...verdict, httpStatus: res.status, finalUrl: url };
		}
		return { status: "unknown", detail: "too many redirects", conclusive: false, httpStatus: null, finalUrl: url };
	} catch (err) {
		const detail = err && err.name === "AbortError"
			? `pre-check timed out after ${TIMEOUT_MS / 1000}s`
			: `pre-check network error: ${(err && err.message) || err}`;
		return { status: "unknown", detail, conclusive: false, httpStatus: null, finalUrl: url };
	}
}

/** Boolean-compatible helper for legacy callers. */
async function isLive(cookie, userAgent) {
	const result = await checkLiveCookie(cookie, userAgent);
	return result.status === "valid";
}

module.exports = checkLiveCookie;
module.exports.checkLiveCookie = checkLiveCookie;
module.exports.isLive = isLive;
module.exports.classifyCookieResponse = classifyCookieResponse;
