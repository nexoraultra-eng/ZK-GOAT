"use strict";

/**
 * ZK Bot — credential-login diagnostics (by ZK Zihad, v2.3.4)
 *
 * Live failure this addresses (Render, v2.3.3): credential login ran
 * ~3s and failed "Credential login failed [unknown]" every cycle.
 * The [unknown] class hid the real Facebook response, so nobody could
 * tell a checkpoint from a form-flow change from wrong credentials.
 *
 * This module turns a login response into SAFE markers only:
 *   - HTTP status, final URL pathname (never the query string)
 *   - boolean presence flags: checkpoint / 2FA / login-error /
 *     save-device / c_user
 * Page bodies, form values, cookies and credentials are never
 * logged or returned. The marker line looks like:
 *   Credential login response [mbasic]: status=200 path=/checkpoint/
 *   checkpoint=yes 2fa=no loginError=no saveDevice=no c_user=no
 */

const CHECKPOINT_BODY_MARKERS = [
	"confirm your identity",
	"security check",
	"unusual activity",
	"account has been locked",
	"we need to confirm",
	"verify your identity",
	"checkpoint_title",
	"please login to your account to check"
];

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

function pathnameOf(url) {
	try {
		const u = new URL(String(url));
		return u.pathname || "/";
	}
	catch {
		return "/";
	}
}

function bodyHas(body, markers) {
	return markers.some((m) => body.includes(m));
}

/**
 * Collect safe markers from a login response. Inputs are inspected
 * in memory only; the returned object contains no page content.
 */
function collectMarkers({ finalUrl = "", html = "", status = 0, hasCUser = false } = {}) {
	const path = pathnameOf(finalUrl);
	const pathLower = path.toLowerCase();
	const body = String(html || "").toLowerCase();
	const checkpoint = /\/checkpoint(\/|\?|$)/.test(pathLower)
		|| pathLower.includes("checkpoint")
		|| bodyHas(body, CHECKPOINT_BODY_MARKERS);
	const twoFactor = bodyHas(body, TWO_FACTOR_BODY_MARKERS)
		|| pathLower.includes("two_factor")
		|| pathLower.includes("login/approvals");
	const loginError = bodyHas(body, LOGIN_ERROR_BODY_MARKERS)
		|| pathLower.includes("login_pw_error")
		|| pathLower.includes("m_lara_first_password_failure");
	const saveDevice = bodyHas(body, SAVE_DEVICE_BODY_MARKERS);
	return {
		status: Number.isFinite(status) ? status : 0,
		path,
		checkpoint,
		twoFactor,
		loginError,
		saveDevice,
		cUser: Boolean(hasCUser)
	};
}

/**
 * Classify markers into the credential-login outcome vocabulary:
 * success / two-factor / checkpoint / wrong-password / unknown.
 * [unknown] now only remains when no marker matched at all.
 */
function classifyMarkers(markers) {
	if (!markers || typeof markers !== "object") return "unknown";
	if (markers.cUser && !markers.checkpoint && !markers.twoFactor) return "success";
	if (markers.twoFactor) return "two-factor";
	if (markers.checkpoint) return "checkpoint";
	if (markers.loginError) return "wrong-password";
	if (markers.cUser) return "success";
	return "unknown";
}

function yesNo(v) { return v ? "yes" : "no"; }

/** One safe log line. Contains flags + pathname only. */
function formatMarkerLine(markers, flow = "mbasic") {
	const m = markers || {};
	return `Credential login response [${flow}]: status=${m.status || 0} path=${m.path || "/"} checkpoint=${yesNo(m.checkpoint)} 2fa=${yesNo(m.twoFactor)} loginError=${yesNo(m.loginError)} saveDevice=${yesNo(m.saveDevice)} c_user=${yesNo(m.cUser)}`;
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
