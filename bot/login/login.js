// set bash title
process.stdout.write("\x1b]2;Goat Bot V2 - Made by NTKhang\x1b\x5c");
const defaultRequire = require;

function decode(text) {
	text = Buffer.from(text, 'hex').toString('utf-8');
	text = Buffer.from(text, 'hex').toString('utf-8');
	text = Buffer.from(text, 'base64').toString('utf-8');
	return text;
}

const gradient = defaultRequire("gradient-string");
const axios = defaultRequire("axios");
const path = defaultRequire("path");
const readline = defaultRequire("readline");
const fs = defaultRequire("fs-extra");
const toptp = defaultRequire("totp-generator");
const login = defaultRequire(`${process.cwd()}/fb-chat-api`);
const qr = new (defaultRequire("qrcode-reader"));
const Canvas = defaultRequire("canvas");
const https = defaultRequire("https");

async function getName(userID) {
	try {
		const user = await axios.post(`https://www.facebook.com/api/graphql/?q=${`node(${userID}){name}`}`);
		return user.data[userID].name;
	}
	catch (error) {
		return null;
	}
}


function compareVersion(version1, version2) {
	const v1 = version1.split(".");
	const v2 = version2.split(".");
	for (let i = 0; i < 3; i++) {
		if (parseInt(v1[i]) > parseInt(v2[i]))
			return 1; // version1 > version2
		if (parseInt(v1[i]) < parseInt(v2[i]))
			return -1; // version1 < version2
	}
	return 0; // version1 = version2
}

const { writeFileSync, readFileSync, existsSync, watch } = require("fs-extra");
const handlerWhenListenHasError = require("./handlerWhenListenHasError.js");
// v3.4.4: checkLiveCookie pre-check probe removed from boot (extra FB hit, diagnostic only).
const zkErrors = require("../../fb-chat-api/src/zkErrors.js");
const { createSessionRecovery, nextRelistenDelayMs, shouldEscalateRelisten, MAX_RELISTEN_ATTEMPTS } = require("./zkRecovery.js");
const { createCredentialFallback, hasCredentials, shouldTryWwwAfterMbasic } = require("./zkCredentialFallback.js");
const { createSessionStatusTracker } = require("./zkSessionStatus.js");
const zkSessionStore = require("./zkSessionStore.js");
const zkFingerprint = require("./zkFingerprint.js");
const { effectiveMqttRestartMs } = require("./zkAntiSuspend.js");
const zkCheckpointQuiet = require("./zkCheckpointQuiet.js");
const zkLoginBudget = require("./zkLoginBudget.js");
const zkRemoteSession = require("./zkRemoteSession.js");
const zkInstanceLock = require("./zkInstanceLock.js");
const zkRunStart = require("./zkRunStart.js");
const { pendingAppState } = require("./zkPendingAppState.js");
const { safeErrorMessage } = require("../../logger/zkSanitize.js");
const { callbackListenTime, storage5Message } = global.GoatBot;
const { log, logColor, getPrefix, createOraDots, jsonStringifyColor, getText, convertTime, colors, randomString } = global.utils;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ZK Bot: hosting platforms (Railway/Render/Docker) run without a TTY, so
// interactive login prompts can never be answered there. When stdin is not
// a TTY the bot must not block on a prompt forever (the dashboard would
// never bind PORT): it logs what to fix, starts the dashboard/status
// server, and retries gently. Local terminal runs keep the prompts.
const IS_INTERACTIVE = Boolean(process.stdin.isTTY);
// ZK Bot: waiting-mode login retries back off on repeated
// cookie/checkpoint failures (10m -> 30m -> 60m cap) so a
// rejected session is not hammered; reset on successful login.
// v2.4.0: gentler steps — login churn is a checkpoint trigger.
// v2.8.2: a checkpoint failure leaves the ladder entirely and
// enters quiet mode (default 24h since v2.9.90,
// ZK_CHECKPOINT_QUIET_HOURS):
// no login attempts at all until it ends, a fresh cookie is
// supplied, or the operator redeploys after clearing it. Live
// 2026-12-18: the same Render IP logged in fine at 06:54; the
// checkpoint returned after a morning of repeated test logins.
const LOGIN_RETRY_STEPS_MS = [30, 120, 360].map(m => m * 60 * 1000); // v3.4.7
const CHECKPOINT_QUIET_MS = zkCheckpointQuiet.quietMsFromEnv();
let loginRetryAttempt = 0;
let loginRetryTimer = null;
// The account.txt watcher is armed once per process:
// every relogin used to stack another watcher, and one
// account.txt edit then fired several startBot() calls.
let accountWatcherArmed = false;

/**
 * Schedule the waiting-mode login retry. ALWAYS clears
 * and reschedules: the latest failure reason wins (a
 * checkpoint arriving while a 10-minute network retry is
 * pending must replace it with the quiet period, not be
 * ignored because a timer already exists).
 */
function scheduleLoginRetry(delayMs, onFire) {
	if (loginRetryTimer) {
		clearTimeout(loginRetryTimer);
		loginRetryTimer = null;
	}
	loginRetryTimer = setTimeout(() => {
		loginRetryTimer = null;
		onFire();
	}, delayMs);
	if (typeof loginRetryTimer.unref === "function")
		loginRetryTimer.unref();
}
let statusServer = null;
// Fingerprint (hash only) of the appState currently being
// attempted, so quiet mode can recognise the checkpointed
// cookie across restarts. Values are never stored or logged.
let currentAppStateFingerprint = null;
// v2.9.90: how the current appState was chosen (warm session
// vs account.txt) + its live-probe verdict, for the login
// budget gate. Set by getAppStateToLogin on every call.
let lastLoginChoice = { source: "account", probeStatus: "unknown" };
// v3.2.3: warm-session continuation state. A continuation
// attempt (living session, budget-free) that Facebook
// auth-refuses flips this fingerprint to refused: the
// refusal is recorded in the persisted history (kind
// "session-refused", mirrored across deploys) and every
// later attempt with the same cookie goes through the
// budget gate instead of the continuation bypass.
let sessionContinuationRefusedFingerprint = null;
let currentAttemptIsSessionContinuation = false;
// v3.4.3: account.txt content-hash tracking. bootAccountHash
// is the account.txt content seen at this boot;
// currentBootFreshCookie is set when that content changed
// since the last boot (or a refused warm session meets a
// different account cookie) — a fresh cookie ends the login
// budget deferral AND checkpoint quiet immediately.
let bootAccountHash = null;
let currentBootFreshCookie = false;

/**
 * v3.2.3: an auth/checkpoint refusal of a session
 * continuation ends the bypass for this cookie. Records
 * the refusal as a counted full login (persisted +
 * mirrored), so the fall-through paths (cookie full login
 * / credential fallback) and every later boot defer under
 * the normal budget+quiet rules. Network/unknown failures
 * never reach here — they keep the continuation open.
 */
function noteSessionContinuationRefused(errorClass, err) {
	if (!currentAttemptIsSessionContinuation)
		return;
	if (!zkLoginBudget.isSessionRefusalClass(errorClass) && !isCheckpointError(err))
		return;
	currentAttemptIsSessionContinuation = false;
	sessionContinuationRefusedFingerprint = currentAppStateFingerprint;
	try {
		zkSessionStore.recordLoginAttempt({
			kind: zkLoginBudget.SESSION_REFUSED_KIND,
			fingerprint: currentAppStateFingerprint
		});
		// Mirror the refusal promptly (force past the 60s
		// push throttle) so a deploy minutes later restores
		// the refusal instead of re-attempting the refused
		// session as a fresh continuation.
		zkRemoteSession.pushRemoteSession({ force: true }).catch(() => { /* mirror must never disturb recovery */ });
	} catch (_) { /* counting must never block recovery */ }
	log.warn("LOGIN FACEBOOK", `[ZK LoginGuard] Warm session refused by Facebook [${errorClass || "checkpoint"}] — continuation bypass ended for this cookie; the refusal is recorded and later attempts obey the login budget. (ZK Bot)`);
}
// v2.9.90: boot jitter applies once per process (first
// non-interactive startBot), never to recovery re-logins.
let bootJitterDone = false;
// v3.2.1 single-instance lock: acquired once per process
// before the first login attempt (deploy-overlap guard),
// heartbeated while running, released on shutdown.
let instanceLockState = { acquired: false, instanceId: null, stopHeartbeat: null, shutdownHooked: false };

async function acquireInstanceLockOnce() {
	if (instanceLockState.acquired || instanceLockState.instanceId)
		return;
	try {
		const lock = await zkInstanceLock.acquireInstanceLock({});
		instanceLockState.instanceId = lock.instanceId;
		if (lock.reason === "no-mirror") {
			log.warn("LOGIN FACEBOOK", "[ZK Lock] Session mirror not configured (ZK_SESSION_GITHUB_TOKEN + ZK_SESSION_KEY) — single-instance guard inactive; avoid overlapping deploys/restarts with the same cookie. (ZK Bot)");
			return;
		}
		if (lock.acquired) {
			instanceLockState.acquired = true;
			log.info("LOGIN FACEBOOK", lock.tookOver
				? `[ZK Lock] Instance lock taken over after ${Math.round(lock.waitedMs / 1000)}s wait — previous instance is gone, this instance owns the session. (ZK Bot)`
				: "[ZK Lock] Instance lock acquired — this instance owns the session. (ZK Bot)");
			// v3.2.6: no mirror heartbeat pushes — Running
			// counts from process boot, nothing to persist.
			instanceLockState.stopHeartbeat = zkInstanceLock.startLockHeartbeat({
				instanceId: lock.instanceId,
				onLost: () => log.warn("LOGIN FACEBOOK", "[ZK Lock] Instance lock heartbeat lost (another instance took over or the session repo is unreachable) — check for a second running instance. (ZK Bot)")
			});
			if (!instanceLockState.shutdownHooked) {
				instanceLockState.shutdownHooked = true;
				const release = () => {
					zkInstanceLock.releaseInstanceLock({ instanceId: instanceLockState.instanceId }).catch(() => { /* best-effort */ });
				};
				process.once("SIGTERM", release);
				process.once("SIGINT", release);
			}
		} else {
			log.warn("LOGIN FACEBOOK", `[ZK Lock] Instance lock unavailable (${lock.reason}) — continuing without the overlap guard this boot. (ZK Bot)`);
		}
	} catch (_) { /* the lock must never block login */ }
}

function enterCheckpointQuiet() {
	if (!currentAppStateFingerprint)
		return null;
	const nowMs = Date.now();
	const untilMs = nowMs + CHECKPOINT_QUIET_MS;
	zkCheckpointQuiet.writeQuietState({
		enteredAtMs: nowMs,
		untilMs,
		reason: "checkpoint",
		fingerprint: currentAppStateFingerprint
	});
	// v3.2.1: mirror the quiet state immediately (forced
	// push) so a deploy during quiet mode restores it
	// instead of re-attempting login with the flagged
	// cookie. Best-effort; values never logged.
	zkRemoteSession.pushRemoteSession({ force: true }).catch(() => { /* mirror must never disturb quiet mode */ });
	return untilMs;
}

// v3.2.1: clearing quiet mode (fresh cookie / healthy
// session) also mirrors, so the next deploy does not
// restore a quiet state this instance already ended.
function clearCheckpointQuiet() {
	zkCheckpointQuiet.clearQuietState();
	zkRemoteSession.pushRemoteSession({ force: true }).catch(() => { /* mirror must never disturb login */ });
}

function isCheckpointError(err) {
	const text = (() => {
		try { return JSON.stringify(err || ""); } catch (_) { return String(err || ""); }
	})() + " " + String((err && (err.message || err.error)) || "");
	return /checkpoint|confirm.{0,20}identity|security check|1357001|1357031/i.test(text);
}

function nextLoginRetryMs(err) {
	// v2.8.2: checkpoint -> quiet mode, not the retry ladder.
	if (isCheckpointError(err))
		return CHECKPOINT_QUIET_MS;
	const reason = String((err && (err.message || err.error)) || "");
	const escalate = /cookie|invalid|expired|logged out|not logged in/i.test(reason);
	if (!escalate)
		return LOGIN_RETRY_STEPS_MS[0];
	const ms = LOGIN_RETRY_STEPS_MS[Math.min(loginRetryAttempt, LOGIN_RETRY_STEPS_MS.length - 1)];
	loginRetryAttempt++;
	return ms;
}

function loginUnavailableError(reason) {
	const err = new Error(reason);
	err.name = "LOGIN_UNAVAILABLE";
	return err;
}

const currentVersion = require(`${process.cwd()}/package.json`).version;

function centerText(text, length) {
	const width = process.stdout.columns;
	const leftPadding = Math.floor((width - (length || text.length)) / 2);
	const rightPadding = width - leftPadding - (length || text.length);
	// Build the padded string using the calculated padding values
	const paddedString = ' '.repeat(leftPadding > 0 ? leftPadding : 0) + text + ' '.repeat(rightPadding > 0 ? rightPadding : 0);
	// Print the padded string to the terminal
	console.log(paddedString);
}

// logo
const titles = [
	[
		"██████╗  ██████╗  █████╗ ████████╗    ██╗   ██╗██████╗",
		"██╔════╝ ██╔═══██╗██╔══██╗╚══██╔══╝    ██║   ██║╚════██╗",
		"██║  ███╗██║   ██║███████║   ██║       ██║   ██║ █████╔╝",
		"██║   ██║██║   ██║██╔══██║   ██║       ╚██╗ ██╔╝██╔═══╝",
		"╚██████╔╝╚██████╔╝██║  ██║   ██║        ╚████╔╝ ███████╗",
		"╚═════╝  ╚═════╝ ╚═╝  ╚═╝   ╚═╝         ╚═══╝  ╚══════╝"
	],
	[
		"█▀▀ █▀█ ▄▀█ ▀█▀  █▄▄ █▀█ ▀█▀  █░█ ▀█",
		"█▄█ █▄█ █▀█ ░█░  █▄█ █▄█ ░█░  ▀▄▀ █▄"
	],
	[
		"G O A T B O T  V 2 @" + currentVersion
	],
	[
		"GOATBOT V2"
	]
];
const maxWidth = process.stdout.columns;
const title = maxWidth > 58 ?
	titles[0] :
	maxWidth > 36 ?
		titles[1] :
		maxWidth > 26 ?
			titles[2] :
			titles[3];

console.log(gradient("#f5af19", "#f12711")(createLine(null, true)));
console.log();
for (const text of title) {
	const textColor = gradient("#FA8BFF", "#2BD2FF", "#2BFF88")(text);
	centerText(textColor, text.length);
}
let subTitle = `GoatBot V2@${currentVersion}- A simple Bot chat messenger use personal account`;
const subTitleArray = [];
if (subTitle.length > maxWidth) {
	while (subTitle.length > maxWidth) {
		let lastSpace = subTitle.slice(0, maxWidth).lastIndexOf(' ');
		lastSpace = lastSpace == -1 ? maxWidth : lastSpace;
		subTitleArray.push(subTitle.slice(0, lastSpace).trim());
		subTitle = subTitle.slice(lastSpace).trim();
	}
	subTitle ? subTitleArray.push(subTitle) : '';
}
else {
	subTitleArray.push(subTitle);
}
const author = ("Created by NTKhang with ♡");
const srcUrl = ("Source code: https://github.com/ntkhang03/Goat-Bot-V2");
const fakeRelease = ("ALL VERSIONS NOT RELEASED HERE ARE FAKE");
for (const t of subTitleArray) {
	const textColor2 = gradient("#9F98E8", "#AFF6CF")(t);
	centerText(textColor2, t.length);
}
centerText(gradient("#9F98E8", "#AFF6CF")(author), author.length);
centerText(gradient("#9F98E8", "#AFF6CF")(srcUrl), srcUrl.length);
centerText(gradient("#f5af19", "#f12711")(fakeRelease), fakeRelease.length);

let widthConsole = process.stdout.columns;
if (widthConsole > 50)
	widthConsole = 50;

function createLine(content, isMaxWidth = false) {
	if (!content)
		return Array(isMaxWidth ? process.stdout.columns : widthConsole).fill("─").join("");
	else {
		content = ` ${content.trim()} `;
		const lengthContent = content.length;
		const lengthLine = isMaxWidth ? process.stdout.columns - lengthContent : widthConsole - lengthContent;
		let left = Math.floor(lengthLine / 2);
		if (left < 0 || isNaN(left))
			left = 0;
		const lineOne = Array(left).fill("─").join("");
		return lineOne + content + lineOne;
	}
}

const character = createLine();

const clearLines = (n) => {
	for (let i = 0; i < n; i++) {
		const y = i === 0 ? null : -1;
		process.stdout.moveCursor(0, y);
		process.stdout.clearLine(1);
	}
	process.stdout.cursorTo(0);
	process.stdout.write('');
};

async function input(prompt, isPassword = false) {
	// ZK Bot: never block on a prompt that nobody can answer (hosting).
	if (!IS_INTERACTIVE)
		throw loginUnavailableError("Interactive login input is not available (no TTY).");
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout
	});

	if (isPassword)
		rl.input.on("keypress", function () {
			// get the number of characters entered so far:
			const len = rl.line.length;
			// move cursor back to the beginning of the input:
			readline.moveCursor(rl.output, -len, 0);
			// clear everything to the right of the cursor:
			readline.clearLine(rl.output, 1);
			// replace the original input with asterisks:
			for (let i = 0; i < len; i++) {
				rl.output.write("*");
			}
		});

	return new Promise(resolve => rl.question(prompt, ans => {
		rl.close();
		resolve(ans);
	}));
}

qr.readQrCode = async function (filePath) {
	const image = await Canvas.loadImage(filePath);
	const canvas = Canvas.createCanvas(image.width, image.height);
	const ctx = canvas.getContext("2d");
	ctx.drawImage(image, 0, 0);
	const data = ctx.getImageData(0, 0, image.width, image.height);
	let value;
	qr.callback = function (error, result) {
		if (error)
			throw error;
		value = result;
	};
	qr.decode(data);
	return value.result;
};

const { dirAccount } = global.client;
// const { config, configCommands } = global.GoatBot;
const { facebookAccount } = global.GoatBot.config;
// ZK Bot v2.3.3: register credential values with the log sanitizer so
// they can never be printed (raw HTTP errors once leaked the login
// form, password included, into hosting logs).
if (typeof log.setSecrets === "function")
	log.setSecrets([facebookAccount.email, facebookAccount.password, facebookAccount["2FASecret"]]);

// ZK Bot v2.4.0: one session-status tracker drives /uptime so
// external monitors see online / checkpoint / recovery /
// can't login plus the next scheduled login attempt, instead of
// a bare success/error. Transitions are set at every login,
// verification, session-dead and healthy-listen point below.
const zkSessionStatus = createSessionStatusTracker({
	mirror: (value) => { global.statusAccountBot = value; }
});
global.zkSessionStatusTracker = zkSessionStatus;

function responseUptimeSuccess(req, res) {
	res.type('json').send({
		status: "success",
		uptime: process.uptime(),
		unit: "seconds",
		...zkRunStart.runStartFields(),
		...zkSessionStatus.getStatus()
	});
}

function responseUptimeError(req, res) {
	res.status(500).type('json').send({
		status: "error",
		uptime: process.uptime(),
		unit: "seconds",
		...zkRunStart.runStartFields(),
		...zkSessionStatus.getStatus()
	});
}

/** Session verified/healthy: /uptime success + status online. */
function setSessionOnline() {
	zkSessionStatus.setOnline();
	global.responseUptimeCurrent = responseUptimeSuccess;
}

/**
 * Session-dead transition: schedule recovery and publish the
 * checkpoint/recovery status with the next retry time.
 */
function setSessionDeadStatus(errorClass) {
	// v2.9.28: a dead session must not be persisted over the
	// last warm one.
	stopSessionPersister();
	// Listen-path checkpoint/auth death gets the same
	// treatment as a login-path refusal: record the
	// session-refused budget entry (once per fingerprint
	// per window — the verify path may already have
	// recorded it) and, for checkpoint, enter quiet mode.
	// Without this, a checkpoint first seen by the
	// listener scheduled a plain re-login minutes later
	// against the flagged cookie.
	try {
		if (errorClass === "checkpoint" || errorClass === "auth") {
			if (currentAppStateFingerprint
				&& !zkLoginBudget.hasSessionRefusal(zkSessionStore.getLoginHistory(), currentAppStateFingerprint)) {
				zkSessionStore.recordLoginAttempt({
					kind: zkLoginBudget.SESSION_REFUSED_KIND,
					fingerprint: currentAppStateFingerprint
				});
				zkRemoteSession.pushRemoteSession({ force: true }).catch(() => { /* mirror best-effort */ });
			}
			sessionContinuationRefusedFingerprint = currentAppStateFingerprint;
			currentAttemptIsSessionContinuation = false;
			if (errorClass === "checkpoint") {
				const existingQuiet = zkCheckpointQuiet.evaluateQuietState(
					zkCheckpointQuiet.readQuietState(),
					currentAppStateFingerprint
				);
				if (existingQuiet.action !== "quiet")
					enterCheckpointQuiet();
			}
		}
	} catch (_) { /* guard bookkeeping must never block recovery */ }
	const scheduled = getSessionRecovery().reportSessionDead(errorClass);
	zkSessionStatus.setSessionDead(errorClass, {
		nextRetryAtMs: scheduled.nextRetryAt,
		credentialPausedUntilMs: getCredentialFallback().getState().pausedUntil
	});
	global.responseUptimeCurrent = responseUptimeError;
	return scheduled;
}

/**
 * Persist config.json WITHOUT writing credentials back:
 * email/password/2FASecret in memory may have come from
 * host env vars, account.txt, an interactive prompt or a
 * 2FA exchange — none of those may land in config.json.
 * The serialized copy keeps whatever those fields already
 * held on disk (so a config the operator filled in by
 * hand is preserved, and the config watcher reloads the
 * same values), or blanks when there is no readable
 * on-disk value.
 */
function writeConfigWithoutSecrets() {
	const snapshot = JSON.parse(JSON.stringify(global.GoatBot.config));
	if (snapshot && snapshot.facebookAccount && typeof snapshot.facebookAccount === "object") {
		let onDisk = {};
		try {
			onDisk = JSON.parse(readFileSync(global.client.dirConfig, "utf8")).facebookAccount || {};
		} catch (_) { onDisk = {}; }
		for (const key of ["email", "password", "2FASecret"])
			snapshot.facebookAccount[key] = typeof onDisk[key] === "string" ? onDisk[key] : "";
	}
	writeFileSync(global.client.dirConfig, JSON.stringify(snapshot, null, 2));
}

// Legacy/global entry point (utils.js send paths, zkSession
// guard event): state is one of online|checkpoint|recovery|
// can't login; opts carry sessionState/errorClass/nextRetryAtMs.
global.zkSetSessionStatus = function (state, opts = {}) {
	if (state === "online")
		return setSessionOnline();
	if (state === "checkpoint")
		zkSessionStatus.setCheckpoint(opts);
	else if (state === "can't login")
		zkSessionStatus.setCantLogin(opts);
	else
		zkSessionStatus.setRecovery(opts);
	global.responseUptimeCurrent = responseUptimeError;
};

function checkAndTrimString(string) {
	if (typeof string == "string")
		return string.trim();
	return string;
}

function filterKeysAppState(appState) {
	return appState.filter(item => ["c_user", "xs", "datr", "fr", "sb", "i_user"].includes(item.key));
}

/**
 * ZK Bot v2.4.0: persist a refreshed fbstate atomically to
 * account.txt AND database/zk-session-backups/latest.json, so a
 * restart reuses the freshest session instead of re-logging in
 * from a stale cookie (login churn trips Facebook checkpoints).
 * Values are never logged.
 */
function persistFbstate(appState) {
	changeFbStateByCode = true;
	const result = zkSessionStore.persistAppState({
		accountFile: dirAccount,
		appState,
		filterFn: filterKeysAppState,
		accountHash: bootAccountHash
	});
	// v3.0.0: mirror the warm session to the private session
	// repo so the next deploy restores it instead of
	// cold-logging-in (fire-and-forget; values never logged).
	if (result.sessionWritten) {
		zkRemoteSession.pushRemoteSession()
			.then((push) => {
				if (push.pushed)
					log.info("LOGIN FACEBOOK", `[ZK Session] Warm session mirrored to private session repo (${push.reason}) — next deploy restores it instead of a cold login. (ZK Bot)`);
			})
			.catch(() => { /* mirror must never disturb the session */ });
	}
	setTimeout(() => changeFbStateByCode = false, 1000);
	try {
		latestChangeContentAccount = fs.statSync(dirAccount).mtimeMs;
	} catch (_) { /* account file may not exist yet */ }
	return result;
}

// Until the first verified login, /uptime honestly reports
// recovery/starting (500) instead of a false success.
global.responseUptimeCurrent = responseUptimeError;
global.responseUptimeSuccess = responseUptimeSuccess;
global.responseUptimeError = responseUptimeError;

global.statusAccountBot = zkSessionStatus.getStatus().statusAccountBot;
let changeFbStateByCode = false;
let latestChangeContentAccount = (() => {
	try { return fs.statSync(dirAccount).mtimeMs; } catch (_) { return 0; }
})();
let dashBoardIsRunning = false;


async function getAppStateFromEmail(spin = { _start: () => { }, _stop: () => { } }, facebookAccount) {
	const { password, proxy } = facebookAccount;
	// v2.9.28: credential login carries the same canonical
	// desktop fingerprint as every other path (zkFingerprint).
	const userAgent = zkFingerprint.ZK_USER_AGENT;
	// ZK Bot v2.3.4: Facebook accepts an email OR a phone number as
	// the login identifier — pass it through unchanged (outer trim
	// only) and log only its type, never the value.
	const { identifierType, normalizeIdentifier } = require("./zkLoginDiagnostics.js");
	const email = normalizeIdentifier(facebookAccount.email);
	log.info("LOGIN FACEBOOK", `Credential login identifier type: ${identifierType(email)} (value not logged). (ZK Bot)`);
	const logDiagnostics = (err) => {
		const lines = (err && Array.isArray(err.zkDiagnostics)) ? err.zkDiagnostics : [];
		for (const line of lines) log.warn("LOGIN FACEBOOK", line);
	};
	const getFbstate = require(process.env.NODE_ENV === 'development' ? "./getFbstate1.dev.js" : "./getFbstate1.js");
	let code2FATemp;
	let appState;
	try {
		try {
			appState = await getFbstate(checkAndTrimString(email), checkAndTrimString(password), userAgent, proxy);
			spin._stop();
		}
		catch (err) {
			if (err.continue) {
				let tryNumber = 0;
				let isExit = false;

				await (async function submitCode(message) {
					if (message && isExit) {
						spin._stop();
						log.error("LOGIN FACEBOOK", message);
						// ZK Bot: on hosting, fall through to the waiting mode
						// instead of exiting into a platform restart loop.
						if (!IS_INTERACTIVE)
							throw loginUnavailableError(message);
						process.exit();
					}

					if (message) {
						spin._stop();
						log.warn("LOGIN FACEBOOK", message);
					}

					if (facebookAccount["2FASecret"] && tryNumber == 0) {
						switch (['.png', '.jpg', '.jpeg'].some(i => facebookAccount["2FASecret"].endsWith(i))) {
							case true:
								code2FATemp = (await qr.readQrCode(`${process.cwd()}/${facebookAccount["2FASecret"]}`)).replace(/.*secret=(.*)&digits.*/g, '$1');
								break;
							case false:
								code2FATemp = facebookAccount["2FASecret"];
								break;
						}
					}
					else {
						spin._stop();
						code2FATemp = await input("> Enter 2FA code or secret: ");
						readline.moveCursor(process.stderr, 0, -1);
						readline.clearScreenDown(process.stderr);
					}

					const code2FA = isNaN(code2FATemp) ?
						toptp(
							code2FATemp.normalize("NFD")
								.toLowerCase()
								.replace(/[\u0300-\u036f]/g, "")
								.replace(/[đ|Đ]/g, (x) => x == "đ" ? "d" : "D")
								.replace(/\(|\)|\,/g, "")
								.replace(/ /g, "")
						) :
						code2FATemp;
					spin._start();
					try {
						appState = JSON.parse(JSON.stringify(await err.continue(code2FA)));
						appState = appState.map(item => ({
							key: item.key,
							value: item.value,
							domain: item.domain,
							path: item.path,
							hostOnly: item.hostOnly,
							creation: item.creation,
							lastAccessed: item.lastAccessed
						})).filter(item => item.key);
						spin._stop();
					}
					catch (err) {
						tryNumber++;
						if (!err.continue)
							isExit = true;
						await submitCode(err.message);
					}
				})(err.message);
			}
			else
				throw err;
		}
	}
	catch (err) {
		// ZK Bot v2.3.4: surface the m.facebook.com path's safe
		// response markers, then try mbasic; if mbasic fails with an
		// unknown/checkpoint outcome, also try the www login flow
		// (one attempt per path per recovery cycle — the fallback
		// policy in zkCredentialFallback still caps the cycle).
		logDiagnostics(err);
		const loginMbasic = require(process.env.NODE_ENV === 'development' ? "./loginMbasic.dev.js" : "./loginMbasic.js");
		if (facebookAccount["2FASecret"]) {
			switch (['.png', '.jpg', '.jpeg'].some(i => facebookAccount["2FASecret"].endsWith(i))) {
				case true:
					code2FATemp = (await qr.readQrCode(`${process.cwd()}/${facebookAccount["2FASecret"]}`)).replace(/.*secret=(.*)&digits.*/g, '$1');
					break;
				case false:
					code2FATemp = facebookAccount["2FASecret"];
					break;
			}
		}

		const credentialOptions = {
			email,
			pass: password,
			twoFactorSecretOrCode: code2FATemp,
			userAgent,
			proxy,
			onDiagnostic: (line) => log.warn("LOGIN FACEBOOK", line)
		};

		try {
			appState = await loginMbasic(credentialOptions);
		}
		catch (mbasicErr) {
			logDiagnostics(mbasicErr);
			const mbasicClass = mbasicErr && mbasicErr.zkClass;
			// v3.2.1 surface discipline: a checkpoint
			// classification on mbasic stops the chain — www
			// after a checkpoint is a second password attempt
			// against a flagged account. Flow-specific
			// failures (unknown / login-rejected /
			// missing-field / LOGIN_FAILED) still get their
			// one www attempt; wrong-password, 2FA and
			// rate-limit stop here too.
			const tryWww = shouldTryWwwAfterMbasic(mbasicClass, mbasicErr && mbasicErr.name, isCheckpointError(mbasicErr));
			if (!tryWww)
				throw mbasicErr;
			log.warn("LOGIN FACEBOOK", "mbasic credential login did not complete — trying the www.facebook.com login flow. (ZK Bot)");
			appState = await loginMbasic.loginWww(credentialOptions);
		}

		appState = appState.map(item => {
			item.key = item.name;
			delete item.name;
			return item;
		});
		appState = filterKeysAppState(appState);
	}

	global.GoatBot.config.facebookAccount['2FASecret'] = code2FATemp || "";
	writeConfigWithoutSecrets();
	return appState;
}

function isNetScapeCookie(cookie) {
	if (typeof cookie !== 'string')
		return false;
	return /(.+)\t(1|TRUE|true)\t([\w\/.-]*)\t(1|TRUE|true)\t\d+\t([\w-]+)\t(.+)/i.test(cookie);
	// match
}

function netScapeToCookies(cookieData) {
	const cookies = [];
	const lines = cookieData.split('\n');
	lines.forEach((line) => {
		if (line.trim().startsWith('#')) {
			return;
		}
		const fields = line.split('\t').map((field) => field.trim()).filter((field) => field.length > 0);
		if (fields.length < 7) {
			return;
		}
		const cookie = {
			key: fields[5],
			value: fields[6],
			domain: fields[0],
			path: fields[2],
			hostOnly: fields[1] === 'TRUE',
			creation: new Date(fields[4] * 1000).toISOString(),
			lastAccessed: new Date().toISOString()
		};
		cookies.push(cookie);
	});
	return cookies;
}

function pushI_user(appState, value) {
	appState.push({
		key: "i_user",
		value: value || facebookAccount.i_user,
		domain: "facebook.com",
		path: "/",
		hostOnly: false,
		creation: new Date().toISOString(),
		lastAccessed: new Date().toISOString()
	});
	return appState;
}

let spin;
async function getAppStateToLogin(loginWithEmail) {
	// Recomputed below from the account.txt content hash;
	// reset first so a stale true from a previous cycle
	// can never bypass quiet/budget on the pending-state
	// or credential paths that return before recomputing.
	currentBootFreshCookie = false;
	let appState = [];
	// v3.2.1: a credential login that already ran this
	// cycle (scheduled cookie refresh) hands its appState
	// over through the one-shot slot — consuming it here
	// keeps the cycle at exactly ONE credential login
	// instead of re-running getAppStateFromEmail.
	const pendingState = pendingAppState.consume();
	if (pendingState) {
		lastLoginChoice = { source: "credential-refresh", probeStatus: "unknown" };
		log.info("LOGIN FACEBOOK", "Session source: credential-refresh — reusing the appState from this cycle's single credential login. (ZK Bot)");
		return pendingState;
	}
	if (loginWithEmail)
		return await getAppStateFromEmail(undefined, facebookAccount);
	// v3.0.0: restore the mirrored warm session BEFORE any
	// source choice or login attempt. On ephemeral-disk hosts
	// this is what makes a deploy continue the living session
	// (probe-validated, budget-bypassing) instead of a cold
	// full login. Best-effort: no token / GitHub down = local
	// behaviour unchanged. Values are never logged.
	try {
		const mirror = zkRemoteSession.mirrorStatus();
		if (mirror.reason === "no-key")
			log.warn("LOGIN FACEBOOK", "[ZK Session] ZK_SESSION_GITHUB_TOKEN is set but ZK_SESSION_KEY is missing — the warm-session mirror stays OFF (session material is never pushed unencrypted). Set ZK_SESSION_KEY to enable it. (ZK Bot)");
		const restore = await zkRemoteSession.restoreRemoteSession();
		var restoredAccountHash = restore.accountHash || null;
		if (restore.restored)
			log.info("LOGIN FACEBOOK", `[ZK Session] Warm session restored from private session repo (enc=${restore.enc || "none"}) — deploy continues the living session. (ZK Bot)`);
		if (restore.quietRestored)
			log.info("LOGIN FACEBOOK", "[ZK Session] Checkpoint quiet state restored from the session mirror — the quiet period survives this deploy. (ZK Bot)");
		// v3.2.6: Running counts from this boot (restart /
		// deploy resets it; install hot-loads, no reset).
		log.info("LOGIN FACEBOOK", "[ZK Run] Running count started at boot. (ZK Bot)");
	} catch (_) { /* restore must never block login */ }
	// ZK Bot v2.4.0: reuse the freshest saved session. When the
	// session backup (database/zk-session-backups/latest.json)
	// is valid and account.txt is missing/invalid or older, boot
	// from the backup instead of re-logging in from a stale
	// cookie. Token/credential/Netscape account.txt formats and
	// FB_COOKIE env writes always stay authoritative (see
	// zkSessionStore.chooseAppStateSource).
	// v2.9.28: account.session.json (the warm session refreshed
	// via Set-Cookie during the previous run) is preferred the
	// same way when it is valid and newer than account.txt —
	// boot reuses a warm session instead of a cold login.
	// v3.4.3: content-hash fresh-cookie detection — a
	// changed account.txt wins over the warm session even
	// though the mirror restore just rewrote the session
	// file with a newer mtime (the 2026-12-22 11:04 +06
	// live bug: fresh cookie ignored, login deferred).
	const sourceChoice = zkSessionStore.chooseAppStateSource({
		accountFile: dirAccount,
		storedAccountHash: typeof restoredAccountHash !== "undefined" ? restoredAccountHash : null,
		quietState: zkCheckpointQuiet.readQuietState()
	});
	bootAccountHash = sourceChoice.accountHash || null;
	currentBootFreshCookie = sourceChoice.freshCookie === true;
	if (currentBootFreshCookie)
		log.info("LOGIN FACEBOOK", `[ZK LoginGuard] Fresh cookie in account.txt (${sourceChoice.reason}) — login proceeds now; budget deferral and checkpoint quiet end. (ZK Bot)`);
	// Record + mirror the boot-seen hash so the NEXT
	// operator change is detected across deploys.
	if (bootAccountHash && bootAccountHash !== sourceChoice.storedAccountHash) {
		try {
			zkSessionStore.noteAccountHash({ accountHash: bootAccountHash });
			zkRemoteSession.pushRemoteSession({ accountHash: bootAccountHash }).catch(() => { /* mirror best-effort */ });
		} catch (_) { /* hash tracking must never block login */ }
	}
	if ((sourceChoice.source === "backup" || sourceChoice.source === "session") && sourceChoice.appState) {
		log.info("LOGIN FACEBOOK", `Session source: ${sourceChoice.source} (${sourceChoice.reason}) — reusing the freshest saved session (values not logged). (ZK Bot)`);
		const backupKeys = sourceChoice.appState.map(i => i.key).filter(Boolean);
		log.info("LOGIN FACEBOOK", `Cookie keys present: ${backupKeys.join(", ") || "(none)"} (values not logged).`);
		// v3.4.4: no mbasic pre-check probe — it was diagnostic
		// only (never blocked login) yet cost an extra Facebook
		// hit on every boot. "unknown" is inconclusive and the
		// warm-continuation gate already treats it that way;
		// the real login + verify probe is the verdict.
		lastLoginChoice = { source: sourceChoice.source, probeStatus: "unknown", freshCookie: currentBootFreshCookie };
		return sourceChoice.appState;
	}
	if (!existsSync(dirAccount))
		return log.error("LOGIN FACEBOOK", getText('login', 'notFoundDirAccount', colors.green(dirAccount)));
	const accountText = readFileSync(dirAccount, "utf8");

	try {
		const splitAccountText = accountText.replace(/\|/g, '\n').split('\n').map(i => i.trim()).filter(i => i);
		// is token full permission
		if (accountText.startsWith('EAAAA')) {
			try {
				spin = createOraDots(getText('login', 'loginToken'));
				spin._start();
				appState = await require('./getFbstate.js')(accountText);
			}
			catch (err) {
				err.name = "TOKEN_ERROR";
				throw err;
			}
		}
		// is cookie string
		else {
			if (accountText.match(/^(?:\s*\w+\s*=\s*[^;]*;?)+/)) {
				spin = createOraDots(getText('login', 'loginCookieString'));
				spin._start();
				appState = accountText.split(';')
					.map(i => {
						// Split on the FIRST '=' only: cookie
						// values may themselves contain '='.
						const eqIndex = i.indexOf('=');
						const key = eqIndex >= 0 ? i.slice(0, eqIndex) : i;
						const value = eqIndex >= 0 ? i.slice(eqIndex + 1) : "";
						return {
							key: (key || "").trim(),
							value: (value || "").trim(),
							domain: "facebook.com",
							path: "/",
							hostOnly: true,
							creation: new Date().toISOString(),
							lastAccessed: new Date().toISOString()
						};
					})
					.filter(i => i.key && i.value && i.key != "x-referer");
			}
			// is netscape cookie
			else if (isNetScapeCookie(accountText)) {
				spin = createOraDots(getText('login', 'loginCookieNetscape'));
				spin._start();
				appState = netScapeToCookies(accountText);
			}
			else if (
				(splitAccountText.length == 2 || splitAccountText.length == 3) &&
				!splitAccountText.slice(0, 2).map(i => i.trim()).some(i => i.includes(' '))
			) {
				// bug if account.txt is "[]"
				global.GoatBot.config.facebookAccount.email = splitAccountText[0]; // bug here=> email is "["
				global.GoatBot.config.facebookAccount.password = splitAccountText[1]; // bug here=> password is "]"
				if (splitAccountText[2]) {
					const code2FATemp = splitAccountText[2].replace(/ /g, "");
					global.GoatBot.config.facebookAccount['2FASecret'] = code2FATemp;
				}
				// ZK Bot v2.3.3: credentials loaded from account.txt join
				// the log-sanitizer registry before any login attempt.
				if (typeof log.setSecrets === "function")
					log.setSecrets([global.GoatBot.config.facebookAccount.email, global.GoatBot.config.facebookAccount.password, global.GoatBot.config.facebookAccount['2FASecret']]);
				writeConfigWithoutSecrets();
			}
			// is json (cookies or appstate)
			else {
				try {
					spin = createOraDots(getText('login', 'loginCookieArray'));
					spin._start();
					appState = JSON.parse(accountText);
				}
				catch (err) {
					const error = new Error(`${path.basename(dirAccount)} is invalid`);
					error.name = "ACCOUNT_ERROR";
					throw error;
				}
				if (appState.some(i => i.name))
					appState = appState.map(i => {
						i.key = i.name;
						delete i.name;
						return i;
					});
				else if (!appState.some(i => i.key)) {
					const error = new Error(`${path.basename(dirAccount)} is invalid`);
					error.name = "ACCOUNT_ERROR";
					throw error;
				}
				appState = appState
					.map(item => ({
						...item,
						domain: "facebook.com",
						path: "/",
						hostOnly: false,
						creation: new Date().toISOString(),
						lastAccessed: new Date().toISOString()
					}))
					.filter(i => i.key && i.value && i.key != "x-referer");
			}
			// ZK Bot: cookie pre-check is diagnostic only. From datacenter
			// IPs Facebook often serves checkpoint/login markup to mbasic
			// even for valid cookies, so the pre-check must NEVER block
			// the real FCA login attempt below.
			const cookieKeys = appState.map(i => i.key).filter(Boolean);
			log.info("LOGIN FACEBOOK", `Cookie keys present: ${cookieKeys.join(", ") || "(none)"} (values not logged).`);
			// v3.4.4: mbasic pre-check probe removed (see the
			// session-source path above) — one less Facebook
			// touch per boot; login itself reports checkpoint.
			lastLoginChoice = { source: "account", probeStatus: "unknown", freshCookie: currentBootFreshCookie };
		}
	}
	catch (err) {
		spin && spin._stop();
		let {
			email,
			password
		} = facebookAccount;
		if (err.name === "TOKEN_ERROR")
			log.err("LOGIN FACEBOOK", getText('login', 'tokenError', colors.green("EAAAA..."), colors.green(dirAccount)));
		else if (err.name === "COOKIE_INVALID")
			log.err("LOGIN FACEBOOK", getText('login', 'cookieError'));

		if (!email || !password) {
			// ZK Bot: no TTY on hosting — the menu below would block
			// forever and the dashboard would never bind PORT.
			if (!IS_INTERACTIVE)
				throw loginUnavailableError("Facebook cookie is missing, invalid or expired, and no email/password is configured.");
			log.warn("LOGIN FACEBOOK", getText('login', 'cannotFindAccount'));
			const rl = readline.createInterface({
				input: process.stdin,
				output: process.stdout
			});
			const options = [
				getText('login', 'chooseAccount'),
				getText('login', 'chooseToken'),
				getText('login', 'chooseCookieString'),
				getText('login', 'chooseCookieArray')
			];
			let currentOption = 0;
			await new Promise((resolve) => {
				const character = '>';
				function showOptions() {
					rl.output.write(`\r${options.map((option, index) => index === currentOption ? colors.blueBright(`${character} (${index + 1}) ${option}`) : `  (${index + 1}) ${option}`).join('\n')}\u001B`);
					rl.write('\u001B[?25l'); // hides cursor
				}
				rl.input.on('keypress', (_, key) => {
					if (key.name === 'up') {
						currentOption = (currentOption - 1 + options.length) % options.length;
					}
					else if (key.name === 'down') {
						currentOption = (currentOption + 1) % options.length;
					}
					else if (!isNaN(key.name)) {
						const number = parseInt(key.name);
						if (number >= 0 && number <= options.length)
							currentOption = number - 1;
						process.stdout.write('\033[1D'); // delete the character
					}
					else if (key.name === 'enter' || key.name === 'return') {
						rl.input.removeAllListeners('keypress');
						rl.close();
						clearLines(options.length + 1);
						showOptions();
						resolve();
					}
					else {
						process.stdout.write('\033[1D'); // delete the character
					}

					clearLines(options.length);
					showOptions();
				});
				showOptions();
			});

			rl.write('\u001B[?25h\n'); // show cursor 
			clearLines(options.length + 1);
			log.info("LOGIN FACEBOOK", getText('login', 'loginWith', options[currentOption]));

			if (currentOption == 0) {
				email = await input(`${getText('login', 'inputEmail')} `);
				password = await input(`${getText('login', 'inputPassword')} `, true);
				const twoFactorAuth = await input(`${getText('login', 'input2FA')} `);
				facebookAccount.email = email || '';
				facebookAccount.password = password || '';
				facebookAccount['2FASecret'] = twoFactorAuth || '';
				writeConfigWithoutSecrets();
			}
			else if (currentOption == 1) {
				const token = await input(getText('login', 'inputToken') + " ");
				writeFileSync(global.client.dirAccount, token);
			}
			else if (currentOption == 2) {
				const cookie = await input(getText('login', 'inputCookieString') + " ");
				writeFileSync(global.client.dirAccount, cookie);
			}
			else {
				const cookie = await input(getText('login', 'inputCookieArray') + " ");
				writeFileSync(global.client.dirAccount, JSON.stringify(JSON.parse(cookie), null, 2));
			}
			return await getAppStateToLogin();
		}

		log.info("LOGIN FACEBOOK", getText('login', 'loginPassword'));
		log.info("ACCOUNT INFO", `Email: ${facebookAccount.email ? "(set)" : "(empty)"}, I_User: ${facebookAccount.i_user || "(empty)"}`);
		spin = createOraDots(getText('login', 'loginPassword'));
		spin._start();

		try {
			appState = await getAppStateFromEmail(spin, facebookAccount);
			spin._stop();
		}
		catch (err) {
			spin._stop();
			log.err("LOGIN FACEBOOK", getText('login', 'loginError'), safeErrorMessage(err));
			// ZK Bot: on hosting, fall through to the waiting mode
			// instead of exiting into a platform restart loop.
			if (!IS_INTERACTIVE)
				throw loginUnavailableError(`Email/password login failed: ${safeErrorMessage(err)}`);
			process.exit();
		}
	}
	return appState;
}

function stopListening(keyListen) {
	keyListen = keyListen || Object.keys(callbackListenTime).pop();
	return new Promise((resolve) => {
		global.GoatBot.fcaApi.stopListening?.(() => {
			if (callbackListenTime[keyListen]) {
				// callbackListenTime[keyListen || Object.keys(callbackListenTime).pop()]("Connection closed by user.");
				callbackListenTime[keyListen] = () => { };
			}
			resolve();
		}) || resolve();
	});
}

// function removeListener(keyListen) {
// 	keyListen = keyListen || Object.keys(callbackListenTime).pop();
// 	if (callbackListenTime[keyListen])
// 		callbackListenTime[keyListen] = () => { };
// }

// ZK Bot: minimal status page so the hosting PORT still binds when the
// dashboard is disabled or fails to start while waiting for a cookie.
function startStatusServer() {
	if (statusServer)
		return;
	// ZK Bot v2.3.7: the health server (started in Goat.js) already
	// owns the port and answers /healthz + /uptime while waiting —
	// binding a second server here would only EADDRINUSE.
	if (global.healthServer && global.healthServer.server) {
		log.info("STATUS SERVER", "Health server already listening — status page covered by /healthz and /uptime.");
		return;
	}
	const port = process.env.PORT || global.GoatBot.config.dashBoard?.port || global.GoatBot.config.serverUptime?.port || 3001;
	statusServer = require("http").createServer((req, res) => {
		res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
		res.end("ZK Bot is running but waiting for a valid Facebook cookie. Set a fresh FB_COOKIE in your hosting Variables and restart.\n");
	});
	statusServer.on("error", (e) => log.err("STATUS SERVER", e.message));
	statusServer.listen(port, () => log.info("STATUS SERVER", `Listening on port ${port} while waiting for a valid FB_COOKIE.`));
}

// ZK Bot: start the dashboard (or the minimal status server) so the
// hosting PORT binds while the bot cannot listen. Shared by the
// waiting mode and the v2.3.1 session-verification failure path.
async function ensureDashboardOrStatusServer(apiForDashboard) {
	if (global.GoatBot.config.dashBoard?.enable == true && dashBoardIsRunning == false) {
		try {
			await require("../../dashboard/app.js")(apiForDashboard || null);
			dashBoardIsRunning = true;
			log.info("DASHBOARD", getText('login', 'openDashboardSuccess'));
		}
		catch (dashErr) {
			log.err("DASHBOARD", getText('login', 'openDashboardError'), dashErr);
			startStatusServer();
		}
	}
	else if (dashBoardIsRunning == false) {
		startStatusServer();
	}
}

// ZK Bot v2.3.1: session-dead re-login recovery. When Facebook refuses
// the session for messaging (1357004 "Not logged in" from getSeqId, or
// the post-login verification probe below), the dead listener is
// stopped and the full login flow re-runs with the current (refreshed)
// fbstate from account.txt. v2.4.0 gentle policy: auth/checkpoint
// backoff 5m -> 15m -> 30m -> 60m, network 1m -> 3m -> 10m, at most
// 1 re-login per rolling 2 hours (v2.9.90 budget) — login
// churn itself trips Facebook checkpoints. A healthy MQTT listen
// resets the backoff. One controller for the whole process so
// backoff state survives startBot() re-entry.
let sessionRecovery = null;
let pendingLoginKind = null; // v2.9.28: kind for the next recorded login

// v2.9.28 warm-session persister: while the listener is
// healthy, periodically persist the live cookie set whenever
// Facebook rotated it via Set-Cookie (xs/fr refresh). A
// restart then reuses this warm session (account.session.json)
// instead of cold-logging-in from the exported cookie —
// fewer full logins, fewer checkpoint triggers. Change-only
// (one-way fingerprint compare), ±20% jitter, skipped unless
// the session is verified online; values are never logged.
let sessionPersisterTimer = null;
// Mutable slot: a relogin hands over a NEW api object
// while a persist timer from the old session is still
// pending. The timer must read the current api at fire
// time, never the stale closure capture.
let sessionPersisterApi = null;
let lastPersistedSessionFingerprint = null;
const SESSION_PERSIST_INTERVAL_MS = 30 * 60 * 1000;
function scheduleSessionPersist(api) {
	if (api)
		sessionPersisterApi = api;
	if (sessionPersisterTimer || !sessionPersisterApi) return;
	const jitter = 0.8 + Math.random() * 0.4;
	sessionPersisterTimer = setTimeout(() => {
		sessionPersisterTimer = null;
		const liveApi = sessionPersisterApi;
		try {
			const status = zkSessionStatus.getStatus();
			if (status && status.sessionState === "live" && liveApi && typeof liveApi.getAppState === "function") {
				const appState = filterKeysAppState(liveApi.getAppState() || []);
				const fingerprint = zkCheckpointQuiet.appStateFingerprint(appState);
				if (fingerprint && fingerprint !== lastPersistedSessionFingerprint) {
					const result = persistFbstate(appState);
					if (result.sessionWritten || result.accountWritten) {
						lastPersistedSessionFingerprint = fingerprint;
						log.info("LOGIN FACEBOOK", "[ZK Session] Warm session refreshed (cookie set changed) — persisted to account.session.json for restart reuse. (ZK Bot)");
					}
				}
			}
		} catch (_) { /* persistence must never disturb the session */ }
		// Reschedule only while a live api slot remains
		// (stopSessionPersister clears it on session death).
		if (sessionPersisterApi)
			scheduleSessionPersist(sessionPersisterApi);
	}, Math.round(SESSION_PERSIST_INTERVAL_MS * jitter));
	if (sessionPersisterTimer && typeof sessionPersisterTimer.unref === "function")
		sessionPersisterTimer.unref();
}
function stopSessionPersister() {
	if (sessionPersisterTimer) {
		clearTimeout(sessionPersisterTimer);
		sessionPersisterTimer = null;
	}
	sessionPersisterApi = null;
}
function getSessionRecovery() {
	if (!sessionRecovery) {
		// v2.9.28: seed the login budget from persisted login
		// history so restarts cannot reset it (v3.0.0: 1 per 12h).
		let initialAttemptTimestamps = [];
		try {
			// v3.2.3: session continuations are not login
			// attempts — they never seed the recovery cap.
			initialAttemptTimestamps = zkSessionStore.getLoginHistory()
				.filter(entry => !zkLoginBudget.isSessionContinuationKind(entry.kind))
				.map(entry => entry.at);
		} catch (_) { initialAttemptTimestamps = []; }
		sessionRecovery = createSessionRecovery({
			initialAttemptTimestamps,
			log: (line) => log.warn("ZK RECOVERY", line.replace(/^\[ZK Recovery\] /, "")),
			relogin: async () => {
				pendingLoginKind = "relogin";
				clearInterval(global.intervalRestartListenMqtt);
				await stopListening();
				// ZK Bot v2.3.2: a recovery re-login starts a fresh
				// cycle — allow one credential-login fallback attempt
				// again (spaced by the escalating backoff). v2.4.0:
				// a checkpoint credential pause survives this reset.
				getCredentialFallback().resetCycle();
				zkSessionStatus.setRecovery({ sessionState: "re-login", nextRetryAtMs: null });
				await startBot();
			}
		});
		global.GoatBot.zkSessionRecovery = sessionRecovery;
	}
	return sessionRecovery;
}

// ZK Bot v2.3.2: credential (email/password) login fallback. Live
// failure (Render, v2.3.1): cookie login succeeds but Facebook
// refuses the session for messaging ([auth] session-not-accepted)
// across repeated re-logins, with no login alert to approve. When
// FB_EMAIL + FB_PASSWORD are set in the host Variables (applied by
// zkEnv.js into the runtime config), one credential login per
// recovery cycle runs FROM the host via getAppStateFromEmail,
// establishing a fresh session bound to the host IP. On success the
// fresh fbstate is persisted to account.txt (the existing refresh
// mechanism) and the normal cookie login + verification flow
// re-runs. Cookie path stays primary; a checkpoint/2FA on the
// credential login falls back to the cookie recovery loop.
let credentialFallback = null;
function getCredentialFallback() {
	if (!credentialFallback) {
		credentialFallback = createCredentialFallback({
			log: (line) => log.warn("LOGIN FACEBOOK", line),
			classify: (err) => zkErrors.classifyError(err).class,
			isCheckpoint: (err) => isCheckpointError(err),
			attemptCredentialLogin: async () => getAppStateFromEmail(undefined, facebookAccount)
		});
		global.GoatBot.zkCredentialFallback = credentialFallback;
	}
	return credentialFallback;
}

/**
 * Try the credential-login fallback for an auth/checkpoint refusal.
 * Returns true when a fresh fbstate was obtained and the login flow
 * was re-entered with it; false when the caller should continue with
 * the existing recovery/waiting behaviour.
 */
async function tryCredentialFallback(errorClass) {
	// v2.8.2: on a checkpoint, a credential login is just more
	// login churn against a flagged account (live 2026-12-18 it
	// hit m/mbasic/www surfaces and deepened nothing but the
	// block). Quiet mode handles checkpoints; the credential
	// fallback stays for plain auth refusals only.
	if (errorClass === "checkpoint") {
		log.warn("LOGIN FACEBOOK", "Checkpoint: skipping credential-login fallback — quiet mode instead of more login attempts. (ZK Bot)");
		return false;
	}
	// v2.9.90: credential fallback runs ONLY when the cookie
	// path classified the session dead (auth) — never for
	// network/unknown noise — and never inside checkpoint
	// quiet mode.
	if (errorClass !== "auth") {
		log.warn("LOGIN FACEBOOK", `Credential fallback skipped — cookie path class is ${errorClass || "unknown"}, not a dead-session (auth) verdict. (ZK Bot)`);
		return false;
	}
	const quietDecision = zkCheckpointQuiet.evaluateQuietState(
		zkCheckpointQuiet.readQuietState(),
		currentAppStateFingerprint
	);
	if (quietDecision.action === "quiet") {
		log.warn("LOGIN FACEBOOK", "Checkpoint quiet mode active — skipping credential-login fallback. (ZK Bot)");
		return false;
	}
	// v2.9.90: credential logins are full logins — at most one
	// per 6h budget window (a success yields a fresh cookie
	// fingerprint, which then passes the cookie budget).
	const credentialBudget = zkLoginBudget.evaluateLoginBudget(
		zkSessionStore.getLoginHistory(),
		{ fingerprint: currentAppStateFingerprint, kinds: ["credential"] }
	);
	if (!credentialBudget.allowed) {
		log.warn("LOGIN FACEBOOK", `Credential login budget exhausted (1 per 12h) — next credential attempt in ${Math.round(credentialBudget.waitMs / 60000)} minutes. (ZK Bot)`);
		return false;
	}
	if (!hasCredentials(facebookAccount))
		return false;
	const result = await getCredentialFallback().maybeFallback(errorClass);
	if (result.credentialPausedUntil)
		zkSessionStatus.setCredentialPausedUntil(result.credentialPausedUntil);
	if (!result.success)
		return false;
	persistFbstate(result.appState);
	log.info("LOGIN FACEBOOK", "Credential login succeeded — fresh fbstate saved to account.txt + session backup; restarting login with the new session. (ZK Bot)");
	pendingLoginKind = "credential";
	await startBot();
	return true;
}

// ZK Bot: non-interactive fallback when login cannot proceed (missing /
// invalid / expired cookie on hosting). Logs exactly what to fix, starts
// the dashboard so PORT binds, and retries login gently every 10 minutes
// (e.g. after the cookie is fixed) instead of blocking on a prompt or
// crash-looping the platform.
async function handleLoginUnavailable(err) {
	global.responseUptimeCurrent = responseUptimeError;
	log.err("LOGIN FACEBOOK", "Facebook cookie is missing, invalid or expired — the bot cannot log in yet.");
	log.err("LOGIN FACEBOOK", "Fix: set a fresh FB_COOKIE in your hosting Variables (Railway/Render) or update account.txt, then restart/redeploy. (ZK Bot)");
	if (!hasCredentials(facebookAccount))
		log.err("LOGIN FACEBOOK", "Tip: set FB_EMAIL + FB_PASSWORD in your hosting Variables to enable the credential-login fallback (host Variables only, never commit them). (ZK Bot)");
	if (isCheckpointError(err)) {
		log.err("LOGIN FACEBOOK", "Facebook checkpoint detected. Open the Facebook app on the bot account, approve the login alert / clear the checkpoint ('This was me'), then redeploy. (ZK Bot)");
		// v2.8.2: persist quiet mode so restarts with this same
		// cookie do not attempt login again.
		enterCheckpointQuiet();
		log.warn("LOGIN FACEBOOK", `Checkpoint quiet mode: no login attempts for ${Math.round(CHECKPOINT_QUIET_MS / 3600000)}h with this cookie. Exporting a fresh cookie + redeploy ends quiet mode immediately. (ZK Bot)`);
	}
	const reason = err && (err.message || err.error);
	if (reason)
		log.err("LOGIN FACEBOOK", `Reason: ${reason}`);
	await ensureDashboardOrStatusServer(null);
	// Always clear + reschedule with the latest reason: a
	// checkpoint arriving over a pending short retry must
	// extend the wait to the quiet period (and a fresher
	// failure replaces the stale status below).
	const retryMs = nextLoginRetryMs(err);
	log.info("LOGIN FACEBOOK", retryMs >= 3600000
		? `Will retry login in ${Math.round(retryMs / 3600000)} hours.`
		: `Will retry login in ${retryMs / 60000} minutes.`);
	scheduleLoginRetry(retryMs, () => {
		// ZK Bot v2.3.2: waiting-mode retry starts a fresh cycle
		// (a v2.4.0 checkpoint credential pause survives it).
		getCredentialFallback().resetCycle();
		zkSessionStatus.setRecovery({ sessionState: "re-login", nextRetryAtMs: null });
		startBot();
	});
	// v2.4.0: publish can't-login/checkpoint + next attempt
	// time so /uptime monitors see the real state.
	const statusOpts = {
		nextRetryAtMs: Date.now() + retryMs,
		credentialPausedUntilMs: getCredentialFallback().getState().pausedUntil
	};
	if (isCheckpointError(err))
		zkSessionStatus.setCheckpoint(statusOpts);
	else
		zkSessionStatus.setCantLogin(statusOpts);
}

// Single-flight: concurrent startBot() callers (watcher,
// recovery timer, waiting-mode retry, refresh) coalesce
// onto the in-flight boot instead of presenting parallel
// logins. The guard covers the boot body (jitter, lock,
// appState choice, gates); it releases when that body
// returns, so recovery re-logins during listen still run.
let startBotInFlight = null;
function startBot(loginWithEmail) {
	if (startBotInFlight)
		return startBotInFlight;
	const run = startBotOnce(loginWithEmail);
	startBotInFlight = run;
	const clearInFlight = () => {
		if (startBotInFlight === run)
			startBotInFlight = null;
	};
	run.then(clearInFlight, clearInFlight);
	return run;
}

async function startBotOnce(loginWithEmail) {
	console.log(colors.hex("#f5ab00")(createLine("START LOGGING IN", true)));
	const currentVersion = require("../../package.json").version;
	// ZK Bot: version-age check is best-effort; a network hiccup must not block login.
	let tooOldVersion = "0.0.0";
	try {
		tooOldVersion = (await axios.get("https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2-Storage/main/tooOldVersions.txt")).data || "0.0.0";
	} catch (e) { /* continue with default */ }
	// nếu version cũ hơn
	if ([-1, 0].includes(compareVersion(currentVersion, tooOldVersion))) {
		log.err("VERSION", getText('version', 'tooOldVersion', colors.yellowBright('node update')));
		process.exit();
	}
	/* { CHECK ORIGIN CODE } */

	if (global.GoatBot.Listening)
		await stopListening();

	log.info("LOGIN FACEBOOK", getText('login', 'currentlyLogged'));

	// v2.9.90 boot jitter: the first login attempt of a hosting
	// process waits a random 5-20s so a deploy burst does not
	// present as an instant login at container start. Recovery
	// re-logins are already spaced by the budget/backoff and
	// skip this.
	if (!IS_INTERACTIVE && !bootJitterDone) {
		bootJitterDone = true;
		const jitterMs = zkLoginBudget.bootJitterMs();
		log.info("LOGIN FACEBOOK", `[ZK LoginGuard] Boot jitter: first login attempt in ${Math.round(jitterMs / 1000)}s. (ZK Bot)`);
		await sleep(jitterMs);
	}

	// v3.2.1: single-instance lock before the first login
	// attempt — a deploy overlap must not present two
	// logins at once (2026-12-21 22:33 +06 checkpoint).
	// Waits out a fresh lock from the previous instance
	// (<=120s), then takes over. No mirror = warning +
	// old behaviour.
	if (!IS_INTERACTIVE)
		await acquireInstanceLockOnce();

	let appState;
	try {
		appState = await getAppStateToLogin(loginWithEmail);
		if (!Array.isArray(appState) || appState.length === 0)
			throw loginUnavailableError("No Facebook cookie/appState available.");
	}
	catch (err) {
		// ZK Bot: on hosting there is nobody to answer a prompt — fall
		// through to the waiting mode. Local terminal runs keep the
		// upstream interactive behaviour.
		if (IS_INTERACTIVE)
			throw err;
		await handleLoginUnavailable(err);
		return;
	}
	// ZK Bot v2.8.4: log in with the FULL cookie set the user
	// exported (dbln, presence, wd, dpr, fbl_st, wl_cbv, ...),
	// not only the 5-key storage subset. The fuller set matches
	// what the exporting browser sends and gives Facebook the
	// same trust signals; persistence + the quiet-mode
	// fingerprint keep using the filtered subset so stored
	// state stays minimal and stable across this change.
	const fullAppState = (() => {
		const byKey = new Map();
		for (const item of appState) {
			if (item && item.key) byKey.set(item.key, item);
		}
		return [...byKey.values()];
	})();
	appState = filterKeysAppState(appState);
	persistFbstate(appState);
	// v2.8.2 checkpoint quiet mode: if this exact cookie was
	// checkpointed and the quiet period is still running, do
	// not attempt login again — restarts/deploys with the same
	// cookie are login churn. A fresh (different) cookie clears
	// quiet mode and gets its one intentional attempt.
	currentAppStateFingerprint = zkCheckpointQuiet.appStateFingerprint(appState);
	if (!IS_INTERACTIVE) {
		const quietDecision = currentBootFreshCookie
			? { action: "clear", reason: "fresh-cookie" }
			: zkCheckpointQuiet.evaluateQuietState(
				zkCheckpointQuiet.readQuietState(),
				currentAppStateFingerprint
			);
		if (quietDecision.action === "quiet") {
			log.warn("LOGIN FACEBOOK", `Checkpoint quiet mode active for this cookie — skipping login attempt; next attempt in ${Math.round(quietDecision.remainingMs / 3600000)}h. Clear the checkpoint, export a fresh cookie, then redeploy to end quiet mode now. (ZK Bot)`);
			global.responseUptimeCurrent = responseUptimeError;
			zkSessionStatus.setCheckpoint({
				nextRetryAtMs: Date.now() + quietDecision.remainingMs,
				credentialPausedUntilMs: getCredentialFallback().getState().pausedUntil
			});
			await ensureDashboardOrStatusServer(null);
			scheduleLoginRetry(quietDecision.remainingMs, () => {
				clearCheckpointQuiet();
				getCredentialFallback().resetCycle();
				zkSessionStatus.setRecovery({ sessionState: "re-login", nextRetryAtMs: null });
				startBot();
			});
			return;
		}
		if (quietDecision.action === "clear") {
			clearCheckpointQuiet();
			log.info("LOGIN FACEBOOK", quietDecision.reason === "fresh-cookie"
				? "Checkpoint quiet mode cleared — fresh cookie detected, attempting login. (ZK Bot)"
				: "Checkpoint quiet mode expired — attempting login. (ZK Bot)");
		}
	}
	// ——————————————————— LOGIN ———————————————————— //
	// v2.9.90 login budget gate: at most ONE full login per
	// rolling 2 hours (persisted history), so restart loops and
	// deploy churn inside one instance life cannot hammer
	// Facebook. A fresh cookie (fingerprint changed) and a warm
	// session whose probe reports valid both bypass — those are
	// continuations/recovery actions, not cold churn. A
	// deferred login schedules its retry at the budget expiry
	// with the dashboard/status server up.
	//
	// v3.2.3: the budget gates COLD / credential logins only.
	// A warm-session continuation — structurally valid
	// session/backup source (mirror-restored or local), probe
	// not conclusively refused ("unknown" is inconclusive from
	// a datacenter IP and must never defer a living session),
	// no recorded auth refusal for this fingerprint — proceeds
	// immediately and records no budget entry. Recovery
	// re-logins (pendingLoginKind "relogin") and credential
	// logins are full logins, never continuations. Only an
	// auth/checkpoint refusal of the continuation (recorded by
	// noteSessionContinuationRefused) returns this cookie to
	// the budget gate below.
	currentAttemptIsSessionContinuation = false;
	if (!IS_INTERACTIVE) {
		const continuation = (!pendingLoginKind && !loginWithEmail)
			? zkLoginBudget.evaluateWarmSessionContinuation({
				source: lastLoginChoice.source,
				probeStatus: lastLoginChoice.probeStatus,
				history: zkSessionStore.getLoginHistory(),
				fingerprint: currentAppStateFingerprint,
				continuationRefused: sessionContinuationRefusedFingerprint !== null
					&& sessionContinuationRefusedFingerprint === currentAppStateFingerprint
			})
			: { continuation: false, reason: "full-login" };
		if (continuation.continuation) {
			currentAttemptIsSessionContinuation = true;
			log.info("LOGIN FACEBOOK", `[ZK LoginGuard] Warm session continuation (source=${lastLoginChoice.source}, probe=${lastLoginChoice.probeStatus}) — continuing the living session; the login budget gates cold logins only and no budget entry is recorded. (ZK Bot)`);
		}
		const budget = zkLoginBudget.evaluateLoginBudget(
			zkSessionStore.getLoginHistory(),
			{ fingerprint: currentAppStateFingerprint, sessionContinuation: currentAttemptIsSessionContinuation, freshCookie: currentBootFreshCookie }
		);
		if (!budget.allowed) {
			log.warn("LOGIN FACEBOOK", `[ZK LoginGuard] Login budget exhausted (1 full login per 12h; ${budget.countInWindow} in window) — deferring login by ${Math.round(budget.waitMs / 60000)} minutes. A fresh cookie ends the wait immediately. (ZK Bot)`);
			global.responseUptimeCurrent = responseUptimeError;
			zkSessionStatus.setRecovery({ sessionState: "re-login", errorClass: "auth", nextRetryAtMs: Date.now() + budget.waitMs });
			await ensureDashboardOrStatusServer(null);
			scheduleLoginRetry(budget.waitMs, () => {
				getCredentialFallback().resetCycle();
				zkSessionStatus.setRecovery({ sessionState: "re-login", nextRetryAtMs: null });
				startBot();
			});
			return;
		}
		if (budget.reason === "fresh-cookie") {
			// A fresh cookie is a new session identity — any
			// refusal recorded against the old cookie no
			// longer applies.
			sessionContinuationRefusedFingerprint = null;
			log.info("LOGIN FACEBOOK", "[ZK LoginGuard] Fresh cookie detected — login budget bypassed for this intentional attempt. (ZK Bot)");
		}
	}
	// v2.9.28 login-frequency guard: record this full login in
	// the persisted history (account.session.json) and log the
	// counts, so login churn is visible and the v2.9.90 budget
	// (1 per 12h) survives restarts and deploys (v3.0.0 remote
	// session mirror).
	// v3.2.3: a warm-session continuation records NOTHING —
	// counting continuations is what exhausted the budget
	// against a living session. Only cold/credential logins
	// are recorded here; a continuation that Facebook
	// auth-refuses is recorded at refusal time
	// (noteSessionContinuationRefused, kind "session-refused").
	(function recordLoginAttemptForBoot() {
		try {
			const kind = pendingLoginKind || (loginWithEmail ? "credential" : "boot");
			pendingLoginKind = null;
			if (currentAttemptIsSessionContinuation) {
				log.info("LOGIN FACEBOOK", "[ZK LoginGuard] Session continuation — no full-login budget entry recorded (continuations never spend the budget). (ZK Bot)");
				return;
			}
			const rec = zkSessionStore.recordLoginAttempt({ kind, fingerprint: currentAppStateFingerprint });
			log.info("LOGIN FACEBOOK", `[ZK LoginGuard] Full login attempt recorded (kind=${kind}); logins last 24h: ${rec.last24h}, last 6h: ${rec.lastBudgetWindow} (budget 1 per 12h). Session reuse keeps this number low. (ZK Bot)`);
		} catch (_) { /* counting must never block login */ }
	})();
	(function loginBot(appState) {
		global.GoatBot.commands = new Map();
		global.GoatBot.eventCommands = new Map();
		global.GoatBot.aliases = new Map();
		global.GoatBot.onChat = [];
		global.GoatBot.onEvent = [];
		// loadScripts pushes into these on every login;
		// without resetting, each relogin duplicated
		// onFirstChat/onAnyEvent handlers and file paths.
		global.GoatBot.onFirstChat = [];
		global.GoatBot.onAnyEvent = [];
		global.GoatBot.commandFilesPath = [];
		global.GoatBot.eventCommandsFilesPath = [];
		global.GoatBot.onReply = new Map();
		global.GoatBot.onReaction = new Map();
		clearInterval(global.intervalRestartListenMqtt);
		delete global.intervalRestartListenMqtt;

		if (facebookAccount.i_user)
			pushI_user(appState, facebookAccount.i_user);

		let isSendNotiErrorMessage = false;

		login({ appState }, global.GoatBot.config.optionsFca, async function (error, api) {
			// v3.4.4: the periodic cookie refresh is a full
			// credential login — the single riskiest scheduled
			// Facebook touch (daily at the old 1440m default).
			// OFF unless explicitly opted in via
			// config.antiSuspend.allowCookieRefresh === true;
			// a stale session recovers through the fresh-cookie
			// path instead of a scheduled password login.
			const cookieRefreshAllowed = global.GoatBot.config.antiSuspend?.allowCookieRefresh === true;
			if (cookieRefreshAllowed && !isNaN(facebookAccount.intervalGetNewCookie) && facebookAccount.intervalGetNewCookie > 0)
				if (facebookAccount.email && facebookAccount.password) {
					spin?._stop();
					log.info("REFRESH COOKIE", getText('login', 'refreshCookieAfter', convertTime(facebookAccount.intervalGetNewCookie * 60 * 1000, true)));
					setTimeout(async function refreshCookie() {
						// ZK Bot v2.4.0: the periodic refresh is a
						// credential login — respect the checkpoint
						// pause instead of deepening a block.
						if (getCredentialFallback().isPaused()) {
							log.warn("REFRESH COOKIE", "Credential login is paused (checkpoint) — skipping scheduled cookie refresh; will retry next interval. (ZK Bot)");
							setTimeout(refreshCookie, facebookAccount.intervalGetNewCookie * 60 * 1000);
							return;
						}
						// v2.9.90: the periodic refresh is a full login —
						// it obeys the same credential budget (1 per 12h)
						// and checkpoint quiet mode as the fallback path.
						const refreshQuiet = zkCheckpointQuiet.evaluateQuietState(
							zkCheckpointQuiet.readQuietState(),
							currentAppStateFingerprint
						);
						const refreshBudget = zkLoginBudget.evaluateLoginBudget(
							zkSessionStore.getLoginHistory(),
							{ fingerprint: currentAppStateFingerprint, kinds: ["credential"] }
						);
						if (refreshQuiet.action === "quiet" || !refreshBudget.allowed) {
							log.warn("REFRESH COOKIE", "Login budget / checkpoint quiet mode active — skipping scheduled cookie refresh; will retry next interval. (ZK Bot)");
							setTimeout(refreshCookie, facebookAccount.intervalGetNewCookie * 60 * 1000);
							return;
						}
						try {
							log.info("REFRESH COOKIE", getText('login', 'refreshCookie'));
							const appState = await getAppStateFromEmail(undefined, facebookAccount);
							if (facebookAccount.i_user)
								pushI_user(appState, facebookAccount.i_user);
							persistFbstate(appState);
							log.info("REFRESH COOKIE", getText('login', 'refreshCookieSuccess'));
							// v3.2.1: hand the appState over through the
							// one-shot slot and re-enter startBot with
							// NO argument. The old startBot(appState)
							// passed the array as the loginWithEmail
							// flag and ran a SECOND credential login
							// in the same refresh cycle.
							pendingAppState.set(appState);
							pendingLoginKind = "credential";
							return startBot();
						}
						catch (err) {
							log.err("REFRESH COOKIE", getText('login', 'refreshCookieError'), safeErrorMessage(err));
							if (isCheckpointError(err) || zkErrors.classifyError(err).class === "checkpoint") {
								getCredentialFallback().noteCheckpoint("cookie refresh");
								zkSessionStatus.setCredentialPausedUntil(getCredentialFallback().getState().pausedUntil);
							}
							setTimeout(refreshCookie, facebookAccount.intervalGetNewCookie * 60 * 1000);
						}
					}, facebookAccount.intervalGetNewCookie * 60 * 1000);
				}
				else {
					spin?._stop();
					log.warn("REFRESH COOKIE", getText('login', 'refreshCookieWarning'));
				}
			spin ? spin._stop() : null;

			// Handle error
			if (error) {
				log.err("LOGIN FACEBOOK", getText('login', 'loginError'), safeErrorMessage(error));
				if (isCheckpointError(error))
					log.err("LOGIN FACEBOOK", "Facebook checkpoint detected. Open the Facebook app on the bot account, approve the login alert / clear the checkpoint ('This was me'), then redeploy. (ZK Bot)");
				const loginErrorClass = zkErrors.classifyError(error).class;
				// v3.2.3: an auth/checkpoint refusal of a
				// session continuation records the refusal
				// and returns this cookie to the budget
				// gate before any fall-through runs.
				noteSessionContinuationRefused(loginErrorClass, error);
				zkSessionStatus.setSessionDead(isCheckpointError(error) ? "checkpoint" : loginErrorClass, { nextRetryAtMs: null });
				global.responseUptimeCurrent = responseUptimeError;
				// ZK Bot: on hosting, use the waiting mode (dashboard +
				// gentle retry) instead of an immediate re-login loop.
				if (!IS_INTERACTIVE) {
					// ZK Bot v2.3.2: an auth/checkpoint FCA login refusal
					// gets the same one-per-cycle credential fallback as
					// a messaging-verification refusal.
					if ((loginErrorClass === "auth" || loginErrorClass === "checkpoint" || isCheckpointError(error))
						&& await tryCredentialFallback(isCheckpointError(error) ? "checkpoint" : loginErrorClass))
						return;
					await handleLoginUnavailable(error);
					return;
				}
				if (facebookAccount.email && facebookAccount.password) {
					return startBot(true);
				}
				// —————————— CHECK DASHBOARD —————————— //
				if (global.GoatBot.config.dashBoard?.enable == true) {
					try {
						await require("../../dashboard/app.js")(null);
						log.info("DASHBOARD", getText('login', 'openDashboardSuccess'));
					}
					catch (err) {
						log.err("DASHBOARD", getText('login', 'openDashboardError'), err);
					}
					return;
				}
				else {
					process.exit();
				}
			}

			// ZK Bot: login recovered — cancel waiting-mode retry/status server.
			loginRetryAttempt = 0;
			if (loginRetryTimer) {
				clearTimeout(loginRetryTimer);
				loginRetryTimer = null;
			}
			if (statusServer) {
				statusServer.close();
				statusServer = null;
			}
			global.GoatBot.fcaApi = api;
			global.GoatBot.botID = api.getCurrentUserID();
			zkSessionStatus.setRecovery({ sessionState: "verifying", nextRetryAtMs: null });
			log.info("LOGIN FACEBOOK", getText('login', 'loginSuccess'));
			// ZK Bot v2.3.1: verify the session is actually accepted for
			// MESSAGING before declaring the bot started. Live failure
			// (Render): login succeeded, BOT_STARTED logged, then getSeqId
			// failed with 1357004 "Not logged in" and the listener stayed
			// dead forever. The probe is the same GraphQL call getSeqId
			// uses, so a session Facebook refuses for messaging is caught
			// here and routed to re-login recovery instead of a false
			// "started successfully" state. Network-class probe failures
			// do not block startup (transient; the listen path handles
			// them) — only auth/checkpoint classifications gate.
			if (typeof api.zkVerifyMessagingSession === "function") {
				try {
					await api.zkVerifyMessagingSession();
					log.info("LOGIN FACEBOOK", "Session verified for messaging (probe OK). (ZK Bot)");
					// v3.2.3: a verified session is living —
					// no refusal state may linger against it.
					sessionContinuationRefusedFingerprint = null;
					currentAttemptIsSessionContinuation = false;
					// v2.8.2: a verified session ends any quiet mode.
					clearCheckpointQuiet();
					getCredentialFallback().reportHealthy();
					setSessionOnline();
				}
				catch (verifyErr) {
					const verifyClass = (verifyErr && verifyErr.zkErrorClass) || zkErrors.classifyError(verifyErr).class;
					if (verifyClass === "auth" || verifyClass === "checkpoint") {
						// v3.2.3: messaging refusal of a
						// continuation is an auth refusal —
						// record it and end the bypass before
						// the budget-gated fall-through.
						noteSessionContinuationRefused(verifyClass, verifyErr);
						log.err("LOGIN FACEBOOK", `Session not accepted by Facebook for messaging [${verifyClass}] — login succeeded but messaging is refused, likely a login alert/checkpoint for this host IP. Open the Facebook app on the bot account, approve 'This was me' / clear the checkpoint, then redeploy/restart. (ZK Bot)`);
						// v2.8.2: checkpoint at the verify gate also
						// enters quiet mode (recovery waits it out).
						if (verifyClass === "checkpoint")
							enterCheckpointQuiet();
						zkSessionStatus.setSessionDead(verifyClass, { nextRetryAtMs: null });
						global.responseUptimeCurrent = responseUptimeError;
						await ensureDashboardOrStatusServer(api);
						// ZK Bot v2.3.2: one credential-login fallback
						// attempt per recovery cycle before the cookie
						// re-login loop takes over.
						if (await tryCredentialFallback(verifyClass))
							return;
						setSessionDeadStatus(verifyClass);
						return;
					}
					log.warn("LOGIN FACEBOOK", `Session verification probe inconclusive [${verifyClass}] — continuing startup; the listen path will retry. (ZK Bot)`);
				}
			}
			let hasBanned = false;
			global.botID = api.getCurrentUserID();
			logColor("#f5ab00", createLine("BOT INFO"));
			log.info("NODE VERSION", process.version);
			log.info("PROJECT VERSION", currentVersion);
			log.info("BOT ID", `${global.botID} - ${await getName(global.botID)}`);
			log.info("PREFIX", global.GoatBot.config.prefix);
			log.info("LANGUAGE", global.GoatBot.config.language);
			log.info("BOT NICK NAME", global.GoatBot.config.nickNameBot || "GOAT BOT");
			// ———————————————————— GBAN ————————————————————— //
			let dataGban;

			try {
				// convert to promise
				const item = await axios.get("https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2-Gban/master/gban.json");
				dataGban = item.data;

				// ————————————————— CHECK BOT ————————————————— //
				const botID = api.getCurrentUserID();
				if (dataGban.hasOwnProperty(botID)) {
					if (!dataGban[botID].toDate) {
						log.err('GBAN', getText('login', 'gbanMessage', dataGban[botID].date, dataGban[botID].reason, dataGban[botID].date));
						hasBanned = true;
					}
					else {
						const currentDate = (new Date((await axios.get("http://worldtimeapi.org/api/timezone/UTC")).data.utc_datetime)).getTime();
						if (currentDate < (new Date(dataGban[botID].date)).getTime()) {
							log.err('GBAN', getText('login', 'gbanMessage', dataGban[botID].date, dataGban[botID].reason, dataGban[botID].date, dataGban[botID].toDate));
							hasBanned = true;
						}
					}
				}
				// ———————————————— CHECK ADMIN ———————————————— //
				for (const idad of global.GoatBot.config.adminBot) {
					if (dataGban.hasOwnProperty(idad)) {
						if (!dataGban[idad].toDate) {
							log.err('GBAN', getText('login', 'gbanMessage', dataGban[idad].date, dataGban[idad].reason, dataGban[idad].date));
							hasBanned = true;
						}
						else {
							const currentDate = (new Date((await axios.get("http://worldtimeapi.org/api/timezone/UTC")).data.utc_datetime)).getTime();
							if (currentDate < (new Date(dataGban[idad].date)).getTime()) {
								log.err('GBAN', getText('login', 'gbanMessage', dataGban[idad].date, dataGban[idad].reason, dataGban[idad].date, dataGban[idad].toDate));
								hasBanned = true;
							}
						}
					}
				}
				if (hasBanned == true)
					process.exit();
			}
			catch (e) {
				// ZK Bot: GBAN list unreachable (network) should not kill a logged-in bot.
				// When the list loads, bans are still enforced above.
				log.warn('GBAN', safeErrorMessage(e));
				log.warn('GBAN', getText('login', 'checkGbanError'));
			}
			// ———————————————— NOTIFICATIONS ———————————————— //
			let notification;
			try {
				const getNoti = await axios.get("https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2-Gban/master/notification.txt");
				notification = getNoti.data;
			}
			catch (err) {
				// ZK Bot: notification fetch is cosmetic; never block startup.
				log.warn("ERROR", "Can't get notifications data");
				notification = "";
			}
			if (global.GoatBot.config.autoRefreshFbstate == true) {
				try {
					const persisted = persistFbstate(api.getAppState());
					if (persisted.accountWritten)
						log.info("REFRESH FBSTATE", getText('login', 'refreshFbstateSuccess', path.basename(dirAccount)));
					else
						log.warn("REFRESH FBSTATE", getText('login', 'refreshFbstateError', path.basename(dirAccount)));
				}
				catch (err) {
					log.warn("REFRESH FBSTATE", getText('login', 'refreshFbstateError', path.basename(dirAccount)), err);
				}
			}
			if (hasBanned == true) {
				log.err('GBAN', getText('login', 'youAreBanned'));
				process.exit();
			}
			// ——————————————————— LOAD DATA ——————————————————— //
			const { threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, sequelize } = await require(process.env.NODE_ENV === 'development' ? "./loadData.dev.js" : "./loadData.js")(api, createLine);
			// ————————————————— CUSTOM SCRIPTS ————————————————— //
			await require("../custom.js")({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getText });
			// —————————————————— LOAD SCRIPTS —————————————————— //
			await require(process.env.NODE_ENV === 'development' ? "./loadScripts.dev.js" : "./loadScripts.js")(api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, createLine);
			// ———————————— CHECK AUTO LOAD SCRIPTS ———————————— //
			if (global.GoatBot.config.autoLoadScripts?.enable == true) {
				const ignoreCmds = global.GoatBot.config.autoLoadScripts.ignoreCmds?.replace(/[ ,]+/g, ' ').trim().split(' ') || [];
				const ignoreEvents = global.GoatBot.config.autoLoadScripts.ignoreEvents?.replace(/[ ,]+/g, ' ').trim().split(' ') || [];

				watch(`${process.cwd()}/scripts/cmds`, async (event, filename) => {
					if (filename.endsWith('.js')) {
						if (ignoreCmds.includes(filename) || filename.endsWith('.eg.js'))
							return;
						if ((event == 'change' || event == 'rename') && existsSync(`${process.cwd()}/scripts/cmds/${filename}`)) {
							try {
								const contentCommand = global.temp.contentScripts.cmds[filename] || "";
								const currentContent = readFileSync(`${process.cwd()}/scripts/cmds/${filename}`, 'utf-8');
								if (contentCommand == currentContent)
									return;
								global.temp.contentScripts.cmds[filename] = currentContent;
								filename = filename.replace('.js', '');

								const infoLoad = global.utils.loadScripts("cmds", filename, log, global.GoatBot.configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData);
								if (infoLoad.status == "success")
									log.master("AUTO LOAD SCRIPTS", `Command ${filename}.js (${infoLoad.command.config.name}) has been reloaded`);
								else
									log.err("AUTO LOAD SCRIPTS", `Error when reload command ${filename}.js`, infoLoad.error);
							}
							catch (err) {
								log.err("AUTO LOAD SCRIPTS", `Error when reload command ${filename}.js`, err);
							}
						}
					}
				});

				watch(`${process.cwd()}/scripts/events`, async (event, filename) => {
					if (filename.endsWith('.js')) {
						if (ignoreEvents.includes(filename) || filename.endsWith('.eg.js'))
							return;
						if ((event == 'change' || event == 'rename') && existsSync(`${process.cwd()}/scripts/events/${filename}`)) {
							try {
								const contentEvent = global.temp.contentScripts.events[filename] || "";
								const currentContent = readFileSync(`${process.cwd()}/scripts/events/${filename}`, 'utf-8');
								if (contentEvent == currentContent)
									return;
								global.temp.contentScripts.events[filename] = currentContent;
								filename = filename.replace('.js', '');

								const infoLoad = global.utils.loadScripts("events", filename, log, global.GoatBot.configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData);
								if (infoLoad.status == "success")
									log.master("AUTO LOAD SCRIPTS", `Event ${filename}.js (${infoLoad.command.config.name}) has been reloaded`);
								else
									log.err("AUTO LOAD SCRIPTS", `Error when reload event ${filename}.js`, infoLoad.error);
							}
							catch (err) {
								log.err("AUTO LOAD SCRIPTS", `Error when reload event ${filename}.js`, err);
							}
						}
					}
				});
			}
			// ——————————————————— DASHBOARD ——————————————————— //
			if (global.GoatBot.config.dashBoard?.enable == true && dashBoardIsRunning == false) {
				logColor('#f5ab00', createLine('DASHBOARD'));
				try {
					await require("../../dashboard/app.js")(api);
					log.info("DASHBOARD", getText('login', 'openDashboardSuccess'));
					dashBoardIsRunning = true;
				}
				catch (err) {
					log.err("DASHBOARD", getText('login', 'openDashboardError'), err);
				}
			}
			// ———————————————————— ADMIN BOT ———————————————————— //
			logColor('#f5ab00', character);
			let i = 0;
			const adminBot = global.GoatBot.config.adminBot
				.filter(item => !isNaN(item))
				.map(item => item = item.toString());
			for (const uid of adminBot) {
				try {
					const userName = await usersData.getName(uid);
					log.master("ADMINBOT", `[${++i}] ${uid} | ${userName}`);
				}
				catch (e) {
					log.master("ADMINBOT", `[${++i}] ${uid}`);
				}
			}
			log.master("NOTIFICATION", (notification || "").trim());
			log.master("SUCCESS", getText('login', 'runBot'));
			log.master("LOAD TIME", `${convertTime(Date.now() - global.GoatBot.startTime)}`);
			logColor("#f5ab00", createLine("COPYRIGHT"));
			// —————————————————— COPYRIGHT INFO —————————————————— //
			// console.log(`\x1b[1m\x1b[33mCOPYRIGHT:\x1b[0m\x1b[1m\x1b[37m \x1b[0m\x1b[1m\x1b[36mProject GoatBot v2 created by ntkhang03 (https://github.com/ntkhang03), please do not sell this source code or claim it as your own. Thank you!\x1b[0m`);
			console.log(`\x1b[1m\x1b[33m${("COPYRIGHT:")}\x1b[0m\x1b[1m\x1b[37m \x1b[0m\x1b[1m\x1b[36m${("Project GoatBot v2 created by ntkhang03 (https://github.com/ntkhang03), please do not sell this source code or claim it as your own. Thank you!")}\x1b[0m`);
			logColor("#f5ab00", character);
			global.GoatBot.config.adminBot = adminBot;
			writeConfigWithoutSecrets();
			writeFileSync(global.client.dirConfigCommands, JSON.stringify(global.GoatBot.configCommands, null, 2));

			// ——————————————————————————————————————————————————— //
			const { restartListenMqtt } = global.GoatBot.config;
			let intervalCheckLiveCookieAndRelogin = false;
			// v2.8.9: consecutive stop_listen count driving the
			// gentle re-listen backoff (v2.9.90: 5s -> 60s cap +
			// storm spacing); reset whenever an event proves the
			// listener healthy.
			let relistenAttempts = 0;
			let relistenStopTimestamps = [];
			// —————————————————— CALLBACK LISTEN —————————————————— //
			async function callBackListen(error, event) {
				if (error) {
					global.responseUptimeCurrent = responseUptimeError;
					// ZK Bot v2.3.1: classify first. The FCA layer now
					// normalises session-dead failures (getSeqId 1357004
					// "Not logged in", checkpoint, ...) into
					// { error: "Not logged in", zkSessionDead: true }, but
					// raw GraphQL error arrays are classified too, so no
					// shape of auth failure can fall through unhandled
					// again (that fall-through left the listener dead in
					// v2.3.0 while the bot claimed to be started).
					const classified = zkErrors.classifyError(error);
					const isSessionDead =
						error?.zkSessionDead === true ||
						classified.class === "auth" ||
						classified.class === "checkpoint" ||
						error?.error == "Not logged in" ||
						error?.error == "Not logged in.";
					const isStopListen =
						error?.type === "stop_listen" ||
						error?.error == "Connection refused: Server unavailable";
					if (isSessionDead) {
						log.err("NOT LOGGEG IN", getText('login', 'notLoggedIn'), `[${classified.class}] ${classified.message}`);
						zkSessionStatus.setSessionDead(classified.class, { nextRetryAtMs: null });
						global.responseUptimeCurrent = responseUptimeError;
						if (!isSendNotiErrorMessage) {
							await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
							isSendNotiErrorMessage = true;
						}

						if (global.GoatBot.config.autoRestartWhenListenMqttError)
							process.exit(2);
						else {
							// Invalidate the dead listener's callback so a
							// stale emitter cannot deliver twice, then hand
							// over to re-login recovery: stop the listener,
							// re-run the login flow with the current
							// (refreshed) fbstate, restart listening —
							// v2.4.0 gentle backoff (auth/checkpoint
							// 5m/15m/30m/60m, max 4 logins/hour), reset on
							// healthy listen. (Replaces the old 5s probe
							// loop over a stale pre-login cookie string,
							// which could declare the cookie "valid" on
							// mbasic markers while messaging stayed
							// refused.)
							const keyListen = Object.keys(callbackListenTime).pop();
							if (callbackListenTime[keyListen])
								callbackListenTime[keyListen] = () => { };
							setSessionDeadStatus(classified.class);
						}
						return;
					}
					else if (isStopListen) {
						// FCA stopped listening after a transport failure
						// while the cookie itself checked live — a plain
						// re-listen (not a full re-login) is the right
						// recovery; single pending timer. v2.8.9: the
						// delay backs off gently (v2.9.90: 5s -> 60s
						// cap, >=60s spacing in a reconnect storm,
						// reset on healthy) instead of a fixed
						// 30s churn — live FCA ZK test generations
						// 1-40+ each fired a fresh getSeqID + MQTT
						// connect every 30s against a flagged account.
						// After MAX_RELISTEN_ATTEMPTS consecutive stops
						// with no healthy listen, escalate to the
						// re-login recovery (its own gentle ladder).
						relistenAttempts += 1;
						relistenStopTimestamps.push(Date.now());
						global.responseUptimeCurrent = responseUptimeError;
						if (shouldEscalateRelisten(relistenAttempts)) {
							log.warn("LISTEN_MQTT", `Listener stopped ${relistenAttempts} times without a healthy listen — escalating to re-login recovery instead of more re-listens. (ZK Bot)`);
							relistenAttempts = 0;
							setSessionDeadStatus("network");
							return;
						}
						const relistenDelayMs = nextRelistenDelayMs(relistenAttempts - 1, undefined, Date.now(), relistenStopTimestamps);
						zkSessionStatus.setRecovery({ sessionState: "re-listen", errorClass: "network", nextRetryAtMs: Date.now() + relistenDelayMs });
						if (!intervalCheckLiveCookieAndRelogin) {
							intervalCheckLiveCookieAndRelogin = true;
							log.warn("LISTEN_MQTT", `Listener stopped (server unavailable) — restarting listening in ${Math.round(relistenDelayMs / 1000)}s (re-listen ${relistenAttempts}/${MAX_RELISTEN_ATTEMPTS}, backoff 5s->60s cap + storm spacing). (ZK Bot)`);
							setTimeout(async () => {
								intervalCheckLiveCookieAndRelogin = false;
								try {
									await stopListening();
									global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
								}
								catch (relistenErr) {
									log.err("LISTEN_MQTT", "Re-listen failed — escalating to re-login recovery", relistenErr);
									relistenAttempts = 0;
									setSessionDeadStatus("network");
								}
							}, relistenDelayMs);
						}
						return;
					}
					else if (error == "Connection closed." || error == "Connection closed by user.") /* by stopListening; */ {
						return;
					}
					else {
						await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
						return log.err("LISTEN_MQTT", getText('login', 'callBackError'), error);
					}
				}
				setSessionOnline();
				// v2.8.9: any delivered event proves the listener
				// healthy — reset the re-listen backoff ladder.
				relistenAttempts = 0;
				relistenStopTimestamps = [];
				// ZK Bot v2.3.1: FCA healthy-listen signal (MQTT connected
				// after a successful getSeqId probe) — close any recovery
				// episode and reset the re-login backoff.
				if (event?.type === "zk_listen_healthy") {
					getSessionRecovery().reportHealthy();
					getCredentialFallback().reportHealthy();
					// v2.9.28: keep the warm session persisted
					// while healthy (Set-Cookie refresh capture).
					scheduleSessionPersist(api);
					isSendNotiErrorMessage = false;
					return;
				}
				const configLog = global.GoatBot.config.logEvents;
				if (isSendNotiErrorMessage == true)
					isSendNotiErrorMessage = false;

				// "whiteListMode": {
				// 	"enable": false,
				// 	"whiteListIds": [],
				// 	"notes": "if you enable this feature, only the ids in the whiteListIds list can use the bot"
				// },
				// "whiteListModeThread": {
				// 	"enable": false,
				// 	"whiteListThreadIds": [],
				// 	"notes": "if you enable this feature, only the thread in the whiteListThreadIds list can use the bot",
				// 	"how_it_work": "if you enable both whiteListMode and whiteListModeThread, the system will check if the user is in whiteListIds, then check if the thread is in whiteListThreadIds, if one of the conditions is true, the user can use the bot"
				// },

				// "if you enable both whiteListMode and whiteListModeThread, the system will check if the user is in whiteListIds, then check if the thread is in whiteListThreadIds, if one of the conditions is true, the user can use the bot"
				// const whitelistMode = config.whiteListMode?.enable === true;
				// const whitelistModeThread = config.whiteListModeThread?.enable === true;
				// const isWhitelistedSender = config.whiteListMode?.whiteListIds.includes(event.senderID);
				// const isWhitelistedThread = config.whiteListModeThread?.whiteListThreadIds.includes(event.threadID);

				// if (
				// 	(whitelistMode && whitelistModeThread && !isWhitelistedSender && !isWhitelistedThread) ||
				// 	(whitelistMode && !isWhitelistedSender) ||
				// 	(whitelistModeThread && !isWhitelistedThread)
				// ) {
				// 	return;
				// }

				if (
					global.GoatBot.config.whiteListMode?.enable == true
					&& global.GoatBot.config.whiteListModeThread?.enable == true
					// admin
					&& !global.GoatBot.config.adminBot.includes(event.senderID)
				) {
					if (
						!global.GoatBot.config.whiteListMode.whiteListIds.includes(event.senderID)
						&& !global.GoatBot.config.whiteListModeThread.whiteListThreadIds.includes(event.threadID)
						// admin
						&& !global.GoatBot.config.adminBot.includes(event.senderID)
					)
						return;
				}
				else if (
					global.GoatBot.config.whiteListMode?.enable == true
					&& !global.GoatBot.config.whiteListMode.whiteListIds.includes(event.senderID)
					// admin
					&& !global.GoatBot.config.adminBot.includes(event.senderID)
				)
					return;
				else if (
					global.GoatBot.config.whiteListModeThread?.enable == true
					&& !global.GoatBot.config.whiteListModeThread.whiteListThreadIds.includes(event.threadID)
					// admin
					&& !global.GoatBot.config.adminBot.includes(event.senderID)
				)
					return;

				// check if listenMqtt loop
				if (event.messageID && event.type == "message") {
					if (storage5Message.includes(event.messageID))
						Object.keys(callbackListenTime).slice(0, -1).forEach(key => {
							callbackListenTime[key] = () => { };
						});
					else
						storage5Message.push(event.messageID);
					if (storage5Message.length > 5)
						storage5Message.shift();
				}

				if (configLog.disableAll === false && configLog[event.type] !== false) {
					// hide participantIDs (it is array too long)
					const participantIDs_ = [...event.participantIDs || []];
					if (event.participantIDs)
						event.participantIDs = 'Array(' + event.participantIDs.length + ')';

					console.log(colors.green((event.type || "").toUpperCase() + ":"), jsonStringifyColor(event, null, 2));

					if (event.participantIDs)
						event.participantIDs = participantIDs_;
				}

				if ((event.senderID && dataGban[event.senderID] || event.userID && dataGban[event.userID])) {
					if (event.body && event.threadID) {
						const prefix = getPrefix(event.threadID);
						// ZK Bot v2.7.0: in no-prefix threads only warn on
						// an actual command word, not on every chat line.
						let isCommandAttempt = prefix ? event.body.startsWith(prefix) : false;
						if (prefix === "") {
							const firstWord = event.body.trim().split(/ +/)[0]?.toLowerCase().replace(/^[^a-z0-9]+/, "");
							isCommandAttempt = Boolean(firstWord && (global.GoatBot?.commands?.has(firstWord) || global.GoatBot?.aliases?.has(firstWord)));
						}
						if (isCommandAttempt)
							return api.sendMessage(getText('login', 'userBanned'), event.threadID);
						return;
					}
					else
						return;
				}

				const handlerAction = require("../handler/handlerAction.js")(api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData);

				if (hasBanned === false)
					handlerAction(event);
				else
					return log.err('GBAN', getText('login', 'youAreBanned'));
			}
			// ————————————————— CREATE CALLBACK ————————————————— //
			function createCallBackListen(key) {
				key = randomString(10) + (key || Date.now());
				callbackListenTime[key] = callBackListen;
				return function (error, event) {
					callbackListenTime[key](error, event);
				};
			}
			// ———————————————————— START BOT ———————————————————— //
			await stopListening();
			global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
			global.GoatBot.callBackListen = callBackListen;
			// ——————————————————— UPTIME ——————————————————— //
			if (global.GoatBot.config.serverUptime.enable == true && !global.GoatBot.config.dashBoard?.enable && !global.serverUptimeRunning) {
				// ZK Bot v2.3.7: reuse the health server started in
				// Goat.js instead of building a second Express app
				// here. The old block also awaited a remote HTML
				// fetch (raw.githubusercontent.com) before binding
				// the port — a slow network stalled the health
				// endpoint it existed to provide.
				const PORT = process.env.PORT || global.GoatBot.config.dashBoard?.port || (!isNaN(global.GoatBot.config.serverUptime.port) && global.GoatBot.config.serverUptime.port) || 3001;
				let nameUpTime;
				try {
					nameUpTime = `https://${process.env.REPL_OWNER ?
						`${process.env.REPL_SLUG}.${process.env.REPL_OWNER}.repl.co` :
						process.env.API_SERVER_EXTERNAL == "https://api.glitch.com" ?
							`${process.env.PROJECT_DOMAIN}.glitch.me` :
							`localhost:${PORT}`}`;
					nameUpTime.includes('localhost') && (nameUpTime = nameUpTime.replace('https', 'http'));
					const health = global.healthServer && global.healthServer.server
						? global.healthServer
						: require("../healthServer.js").startHealthServer({ port: PORT, log });
					if (!health || !health.server)
						throw new Error("health server unavailable");
					global.healthServer = health;
					log.info("UPTIME", getText('login', 'openServerUptimeSuccess', nameUpTime));
					if (global.GoatBot.config.serverUptime.socket?.enable == true)
						require('./socketIO.js')(health.server);
					global.serverUptimeRunning = true;
				}
				catch (err) {
					log.err("UPTIME", getText('login', 'openServerUptimeError'), err);
				}
			}


			// ———————————————————— RESTART LISTEN ———————————————————— //
			// ZK Bot v2.4.0: scheduled MQTT restarts are floored at
			// 6h (shipped config says 1h). Every restart is a fresh
			// getSeqId probe against Facebook; hourly probes are
			// churn a flagged session does not need. Explicit
			// config.antiSuspend.mqttRestartMs overrides the floor.
			const mqttRestart = effectiveMqttRestartMs(global.GoatBot.config);
			global.GoatBot.zkMqttRestartMs = mqttRestart.intervalMs;
			if (restartListenMqtt.enable == true && mqttRestart.floored)
				log.info("LISTEN_MQTT", `Scheduled MQTT restart raised from ${Math.round(mqttRestart.configuredMs / 60000)}m to ${Math.round(mqttRestart.intervalMs / 3600000)}h for session stability (fewer Facebook probes). Set config.antiSuspend.mqttRestartMs to override. (ZK Bot)`);
			if (restartListenMqtt.enable == true) {
				if (restartListenMqtt.logNoti == true) {
					log.info("LISTEN_MQTT", getText('login', 'restartListenMessage', convertTime(mqttRestart.intervalMs, true)));
					log.info("BOT_STARTED", getText('login', 'startBotSuccess'));

					logColor("#f5ab00", character);
				}
				const restart = setInterval(async function () {
					if (restartListenMqtt.enable == false) {
						clearInterval(restart);
						return log.warn("LISTEN_MQTT", getText('login', 'stopRestartListenMessage'));
					}
					try {
						await stopListening();
						await sleep(1000);
						global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
						log.info("LISTEN_MQTT", getText('login', 'restartListenMessage2'));
					}
					catch (e) {
						log.err("LISTEN_MQTT", getText('login', 'restartListenMessageError'), e);
					}
				}, mqttRestart.intervalMs);
				global.intervalRestartListenMqtt = restart;
			}
			require('../autoUptime.js');
		});
	})(fullAppState);

	if (global.GoatBot.config.autoReloginWhenChangeAccount && !accountWatcherArmed) {
		accountWatcherArmed = true;
		setTimeout(function () {
			// ZK Bot v2.4.0: fbstate writes are atomic renames,
			// which replace the watched inode — re-arm the watch
			// on rename events so manual account.txt edits keep
			// triggering a re-login.
			let accountWatcher = null;
			const armAccountWatch = () => {
				try {
					accountWatcher = watch(dirAccount, async (type) => {
						if (type == 'rename') {
							try { accountWatcher.close(); } catch (_) {}
							setTimeout(armAccountWatch, 100);
						}
						let mtimeMs;
						try {
							mtimeMs = fs.statSync(dirAccount).mtimeMs;
						} catch (_) {
							return;
						}
						if (changeFbStateByCode == false && latestChangeContentAccount != mtimeMs) {
							clearInterval(global.intervalRestartListenMqtt);
							global.compulsoryStopLisening = true;
							latestChangeContentAccount = mtimeMs;
							startBot();
						}
					});
				} catch (_) { /* account file may not exist yet */ }
			};
			armAccountWatch();
		}, 10000);
	}
}

global.GoatBot.reLoginBot = startBot;
startBot();
