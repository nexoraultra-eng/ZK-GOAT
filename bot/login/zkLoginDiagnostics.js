"use strict";

/**
 * ZK Bot — credential-login diagnostics (by ZK Zihad, v2.3.4;
 * 400-response forensics added in v2.3.5)
 *
 * Live failure this addresses (Render, v2.3.3): credential login ran
 * ~3s and failed "Credential login failed [unknown]" every cycle.
 * The [unknown] class hid the real Facebook response, so nobody could
 * tell a checkpoint from a form-flow change from wrong credentials.
 *
 * v2.3.5: the v2.3.4 marker lines narrowed the live failure to
 * "HTTP 400 at /login/, checkpoint=no 2fa=no loginError=no" — still
 * ambiguous between a true checkpoint interstitial, a generic login
 * rejection, and a missing/invalid-field rejection. The marker set
 * now also carries a sanitised <title> and phrase flags (confirm
 * identity, login approvals, incorrect, try again, rate limit,
 * suspicious, missing-field), and the classifier names the outcome:
 *   success / two-factor / checkpoint / wrong-password /
 *   rate-limit / missing-field / login-rejected / unknown
 * A bare 400 at /login/ with no checkpoint/2FA/error markers is a
 * generic login rejection (Facebook refused the POST itself — e.g.
 * stale hidden form fields or a datacenter-IP login block), NOT a
 * checkpoint the user can approve in the app.
 *
 * Only safe markers are ever returned/logged: HTTP status, final URL
 * pathname (never the query string), boolean flags, and a sanitised
 * title. Page bodies, form values, cookies and credentials are
 * never logged or returned. The marker line looks like:
 *   Credential login response [mbasic]: status=400 path=/login/
 *   checkpoint=no 2fa=no loginError=no saveDevice=no c_user=no
 *   class=login-rejected confirmIdentity=no loginApprovals=no
 *   incorrect=no tryAgain=no rateLimit=no suspicious=no
 *   missingField=no title="Log in to Facebook"
 */

const {
	collectPhraseFlags,
	collectPageMarkers,
	pathnameOf,
	yesNo
} = require("../../fb-chat-api/src/zkForensics.js");

const TWO_FACTOR_BODY_MARKERS = [
	"approvals_code",
	"enter login code",
	"login approval needed",
	"login approval",
	"two-factor",
	"two factor",
	"enter the code",
	"enter the 6-digit code",
	"enter the code from your authentication app"
];

const LOGIN_ERROR_BODY_MARKERS = [
	"incorrect password",
	"password you entered is incorrect",
	"invalid username or password",
	"wrong password",
	"you used an old password",
	"used an old password",
	"facebook_login_pw_error",
	"m_lara_first_password_failure",
	"isn't connected to an account",
	"is not connected to an account",
	"no account found with",
	"the email or mobile number you entered",
	"couldn't find your account",
	"could not find your account"
];

const SAVE_DEVICE_BODY_MARKERS = [
	"save device",
	"save_device",
	"save your login",
	"this was me",
	"name_action_selected",
	"remember this browser",
	"trust this device",
	"save browser"
];

function bodyHas(body, markers) {
	return markers.some((m) => body.includes(m));
}

/**
 * Collect safe markers from a login response. Inputs are inspected
 * in memory only; the returned object contains no page content
 * beyond the sanitised title.
 */
function collectMarkers({ finalUrl = "", html = "", status = 0, hasCUser = false } = {}) {
	const path = pathnameOf(finalUrl);
	const pathLower = path.toLowerCase();
	const body = String(html || "").toLowerCase();
	const flags = collectPhraseFlags(html);
	const page = collectPageMarkers(html);
	const checkpoint = /\/checkpoint(\/|\?|$)/.test(pathLower)
		|| pathLower.includes("checkpoint")
		|| flags.checkpoint;
	const twoFactor = bodyHas(body, TWO_FACTOR_BODY_MARKERS)
		|| flags.loginApprovals
		|| pathLower.includes("two_factor")
		|| pathLower.includes("login/approvals");
	const loginError = bodyHas(body, LOGIN_ERROR_BODY_MARKERS)
		|| pathLower.includes("login_pw_error")
		|| pathLower.includes("m_lara_first_password_failure");
	const saveDevice = bodyHas(body, SAVE_DEVICE_BODY_MARKERS);
	const numericStatus = Number.isFinite(status) ? status : 0;
	// A 4xx login POST with no stronger signal is Facebook rejecting
	// the request itself (stale/missing hidden fields, IP-level login
	// block) — distinct from a checkpoint interstitial.
	const genericRejection = [400, 401, 403].includes(numericStatus);
	return {
		status: numericStatus,
		path,
		checkpoint,
		twoFactor,
		loginError,
		saveDevice,
		cUser: Boolean(hasCUser),
		// v2.3.5 forensics
		confirmIdentity: flags.confirmIdentity,
		loginApprovals: flags.loginApprovals,
		incorrect: flags.incorrect,
		tryAgain: flags.tryAgain,
		rateLimit: flags.rateLimit,
		suspicious: flags.suspicious,
		missingField: flags.missingField,
		genericRejection,
		loginForm: page.loginForm,
		loggedInMarkers: page.loggedInMarkers,
		dtsgFound: page.dtsgFound,
		title: page.title
	};
}

/**
 * Classify markers into the credential-login outcome vocabulary:
 * success / two-factor / checkpoint / wrong-password / rate-limit /
 * missing-field / login-rejected / unknown.
 * Order matters: an approvals page is two-factor even on a
 * checkpoint path; a confirm-identity/suspicious interstitial is a
 * checkpoint even with a 400 status; only a 4xx with NO stronger
 * signal is a generic login rejection.
 */
function classifyMarkers(markers) {
	if (!markers || typeof markers !== "object") return "unknown";
	if (markers.cUser && !markers.checkpoint && !markers.twoFactor) return "success";
	if (markers.twoFactor || markers.loginApprovals) return "two-factor";
	if (markers.checkpoint || markers.confirmIdentity || markers.suspicious) return "checkpoint";
	if (markers.loginError || markers.incorrect) return "wrong-password";
	if (markers.cUser) return "success";
	if (markers.rateLimit) return "rate-limit";
	if (markers.missingField) return "missing-field";
	if (markers.genericRejection) return "login-rejected";
	return "unknown";
}

/** One safe log line. Contains flags + pathname + sanitised title only. */
function formatMarkerLine(markers, flow = "mbasic") {
	const m = markers || {};
	const parts = [
		`Credential login response [${flow}]: status=${m.status || 0} path=${m.path || "/"} checkpoint=${yesNo(m.checkpoint)} 2fa=${yesNo(m.twoFactor)} loginError=${yesNo(m.loginError)} saveDevice=${yesNo(m.saveDevice)} c_user=${yesNo(m.cUser)}`,
		`class=${classifyMarkers(m)}`,
		`confirmIdentity=${yesNo(m.confirmIdentity)}`,
		`loginApprovals=${yesNo(m.loginApprovals)}`,
		`incorrect=${yesNo(m.incorrect)}`,
		`tryAgain=${yesNo(m.tryAgain)}`,
		`rateLimit=${yesNo(m.rateLimit)}`,
		`suspicious=${yesNo(m.suspicious)}`,
		`missingField=${yesNo(m.missingField)}`
	];
	if (m.title) parts.push(`title="${m.title}"`);
	return parts.join(" ");
}

/**
 * Facebook accepts an email address OR a phone number as the login
 * identifier. Only the TYPE is ever logged — never the value.
 */
function identifierType(identifier) {
	if (typeof identifier !== "string") return "email";
	const v = identifier.trim();
	if (v.includes("@")) return "email";
	const digits = v.replace(/\D/g, "");
	if (/^\+?[\d\s\-()]+$/.test(v) && digits.length >= 7) return "phone";
	return "email";
}

/** Trim outer whitespace only — never reformat the identifier. */
function normalizeIdentifier(identifier) {
	return typeof identifier === "string" ? identifier.trim() : identifier;
}

module.exports = {
	collectMarkers,
	classifyMarkers,
	formatMarkerLine,
	identifierType,
	normalizeIdentifier,
	pathnameOf
};
