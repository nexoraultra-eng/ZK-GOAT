"use strict";

/**
 * ZK FCA engine adapter (by ZK Zihad, v2.3.5; ZK engine v2.5.0)
 *
 * The bundled legacy fb-chat-api is aging: on Render its login
 * handshake succeeds but Facebook refuses the session for messaging
 * (getSeqId 1357004 / probe httpStatus=0, dtsgFound=no) and its
 * credential POSTs are rejected with bare HTTP 400s. fca-nx 7.x is
 * the maintained fork whose login/session/MQTT flows track current
 * Facebook behaviour, so v2.3.5 swaps the login+listen engine to
 * fca-nx behind this adapter while preserving the exact api.*
 * surface GoatBot commands and bot/login/login.js already use.
 * v2.5.0 adds ZK FCA (fb-chat-api/zk-fca), ZK Zihad's original
 * appstate/GraphQL/MQTT engine, behind the same adapter. ZK is
 * opt-in (ZK_FCA_ENGINE=zk) until it is live-proven; nx stays the
 * default and the load-failure fallback chain is zk -> nx ->
 * legacy. Login/auth failures never fall through to another
 * engine (extra login attempts deepen checkpoints).
 *
 *   - login({ appState }, options, callback) — same signature;
 *     credential fallback stays in login.js (it produces an
 *     appstate, then this adapter logs in with it)
 *   - api.zkVerifyMessagingSession() — verifies via fca-nx's own
 *     getSeqID + MQTT connect (healthy = /t_ms sync received),
 *     rejecting auth/checkpoint exactly like the legacy probe so
 *     login.js recovery wiring is unchanged. On success the probe
 *     listener is KEPT and adopted by the main listenMqtt call
 *     (v2.3.6 probe handover — stop/start raced fca-nx's async
 *     MQTT end and poisoned the real listener)
 *   - api.listenMqtt(callback) — fca-nx control signals are mapped
 *     to the legacy shapes: ready -> { type: "zk_listen_healthy" },
 *     account_inactive -> session-dead error (zkSessionDead +
 *     zkErrorClass), stop_listen -> stop_listen; raw start/stop
 *     operations are serialized through one queue with generation
 *     guards (exactly one raw listener at a time), and the
 *     watchdog treats a connected MQTT client as healthy instead
 *     of stop_listen-ing it
 *   - api.sendMessage(msg, threadID, callback, replyToMessage) —
 *     ZK effect names map to fca-nx effects (love->LOVE,
 *     gift->GIFT_WRAP, fire->FIRE, confetti->CELEBRATION; magic/
 *     sparkles has no fca-nx equivalent and sends plain), with the
 *     legacy plain-send fallback on effect/sticker failure and
 *     attachment size pre-checks preserved. Generic
 *     avatar_* effect names still resolve to no effect and
 *     send plain (v2.9.7); native avatar effects returned
 *     in v2.9.36 through the dedicated api.sendAvatarEffect
 *     surface (shared ZK avatar core on nx/legacy, ZK FCA's
 *     own on zk) behind the _avt command.
 *   - api.sendTypingIndicator(threadID, callback) -> end(cb) —
 *     legacy contract restored over fca-nx's (threadID, isTyping)
 *   - api.getAppState() normalised to the legacy key/value shape;
 *     api.httpPostFormData aliased to fca-nx postFormData;
 *     api.stopListening/stopListeningAsync always present
 *
 * Engine selection: ZK_FCA_ENGINE=zk|nx|legacy (default nx). If
 * the requested engine fails to load on a host, the adapter logs a
 * sanitised summary and falls back zk -> nx -> legacy instead of
 * crashing. fca-nx's own auto-update, credential
 * auto-login, remote control and E2EE are disabled via
 * fca-config.json — session recovery remains owned by
 * bot/login/zkRecovery.js (autoReconnect is forced off unless
 * ZK_FCA_AUTO_RECONNECT=1).
 *
 * SECURITY: appstate/cookie VALUES are never logged here — only
 * key names, counts, classes and sanitised messages.
 */

const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zkErrors = require("./src/zkErrors");
const zkForensics = require("./src/zkForensics");
const { getTextEffectId, resolveEffectInfo, getEffectInfo } = require("./src/zkTextEffects");
const { scrubString } = require("../logger/zkSanitize.js");
// v2.9.28 anti-suspension: one canonical desktop fingerprint +
// human-like send pacing at the single send choke point.
let zkFingerprint = null;
let zkSendPacing = null;
let zkAntiSuspend = null;
try { zkFingerprint = require("../bot/login/zkFingerprint.js"); } catch (_) { zkFingerprint = null; }
try { zkSendPacing = require("../bot/login/zkSendPacing.js"); } catch (_) { zkSendPacing = null; }
try { zkAntiSuspend = require("../bot/login/zkAntiSuspend.js"); } catch (_) { zkAntiSuspend = null; }
const ZK_CANONICAL_UA = zkFingerprint ? zkFingerprint.ZK_USER_AGENT
	: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// v2.9.7: avatar effects removed. Text effects map to the
// verified fca-nx power-up ids (LOVE=1, GIFT_WRAP=2,
// CELEBRATION=3, FIRE=4); every send logs the requested
// effect and the wire id actually used.
const NX_EFFECT_NAMES = new Set([
	"LOVE", "GIFT_WRAP", "CELEBRATION", "FIRE"
]);

const NX_WIRE_IDS = {
	LOVE: 1,
	GIFT_WRAP: 2,
	CELEBRATION: 3,
	FIRE: 4
};

// ZK effect ids (zkTextEffects, v2.9.5): 1 love, 2 gift,
// 3 celebration, 4 fire, 5 sparkles/magic (unverified) —
// the captured power-up enum, identical to fca-nx's ids.
// fca-nx has no sparkles equivalent.
const NX_EFFECT_BY_LEGACY_ID = {
	"1": "LOVE",
	"2": "GIFT_WRAP",
	"3": "CELEBRATION",
	"4": "FIRE"
};

const NX_EFFECT_BY_NAME = {
	love: "LOVE",
	hearts: "LOVE",
	heart: "LOVE",
	gift: "GIFT_WRAP",
	present: "GIFT_WRAP",
	box: "GIFT_WRAP",
	giftbox: "GIFT_WRAP",
	gift_wrap: "GIFT_WRAP",
	fire: "FIRE",
	flame: "FIRE",
	hot: "FIRE",
	confetti: "CELEBRATION",
	party: "CELEBRATION",
	celebrate: "CELEBRATION",
	celebration: "CELEBRATION",
	// v2.9.7: avatar effects removed (no avatar_* entries).
	halloween: "FIRE",
	nom_nom_dash: "CELEBRATION",
	new_years: "CELEBRATION",
	valentines_day: "LOVE",
	anti_valentines: "FIRE"
	// magic / sparkles / star: no fca-nx equivalent -> plain send
};

const LEGACY_EFFECT_KEYS = [
	"text_effect_ids", "textEffect", "text_effect", "text_effect_id",
	"textEffectId", "textEffectID", "effect_id", "effectID",
	"text_effect_name", "effectName", "effect_name"
];

function normalizeEngineName(value) {
	if (value == null || String(value).trim() === "") return "nx";
	const v = String(value).trim().toLowerCase();
	if (["zk", "zk-fca", "zkfca", "own", "custom"].includes(v)) return "zk";
	if (["nx", "fca-nx", "fcanx", "new"].includes(v)) return "nx";
	if (["legacy", "old", "classic"].includes(v)) return "legacy";
	return "legacy";
}

const ZK_EFFECT_BY_NX_NAME = {
	LOVE: "1",
	GIFT_WRAP: "2",
	CELEBRATION: "3",
	FIRE: "4",
};

function resolveZkEffectId(msg) {
	if (!msg || typeof msg !== "object") return null;
	if (typeof msg.effect === "string" && ZK_EFFECT_BY_NX_NAME[msg.effect.trim().toUpperCase()])
		return ZK_EFFECT_BY_NX_NAME[msg.effect.trim().toUpperCase()];
	return getTextEffectId(msg);
}

function stripEffectFields(out) {
	const plain = { ...out };
	delete plain.effect;
	for (const key of LEGACY_EFFECT_KEYS) delete plain[key];
	return plain;
}

function resolveNxEffect(msg) {
	if (!msg || typeof msg !== "object") return null;
	// v2.9.7: avatar_* names are not in the catalog, so
	// they resolve to no effect and send plain.
	if (typeof msg.effect === "string") {
		const raw = msg.effect.trim();
		if (NX_EFFECT_NAMES.has(raw.toUpperCase())) return raw.toUpperCase();
		const byName = NX_EFFECT_BY_NAME[raw.toLowerCase()];
		if (byName) return byName;
		const info = resolveEffectInfo(raw);
		if (info && NX_EFFECT_BY_NAME[info.name]) return NX_EFFECT_BY_NAME[info.name];
	}
	const legacyId = getTextEffectId(msg);
	if (legacyId && NX_EFFECT_BY_LEGACY_ID[legacyId]) return NX_EFFECT_BY_LEGACY_ID[legacyId];
	return null;
}

function normalizeAppState(appState) {
	if (typeof appState === "string") {
		return appState.split(";").map((pair) => {
			const eq = pair.indexOf("=");
			if (eq <= 0) return null;
			return {
				key: pair.slice(0, eq).trim(),
				value: pair.slice(eq + 1).trim(),
				domain: "facebook.com",
				path: "/"
			};
		}).filter((c) => c && c.key && c.value);
	}
	if (!Array.isArray(appState)) return appState;
	return appState
		.filter((c) => c && (c.key || c.name) && c.value != null && String(c.value) !== "")
		.map((c) => {
			const out = {
				key: String(c.key || c.name),
				value: String(c.value),
				domain: c.domain || "facebook.com",
				path: c.path || "/",
				hostOnly: Boolean(c.hostOnly)
			};
			if (c.creation) out.creation = c.creation;
			if (c.lastAccessed) out.lastAccessed = c.lastAccessed;
			if (c.expires) out.expires = c.expires;
			if (c.secure != null) out.secure = Boolean(c.secure);
			if (c.httpOnly != null) out.httpOnly = Boolean(c.httpOnly);
			return out;
		});
}

function normalizeGetAppState(raw) {
	if (!Array.isArray(raw)) return [];
	const byKey = new Map();
	for (const c of raw) {
		if (!c || !(c.key || c.name) || c.value == null || String(c.value) === "") continue;
		const item = {
			key: String(c.key || c.name),
			value: String(c.value),
			domain: c.domain || "facebook.com",
			path: c.path || "/",
			hostOnly: Boolean(c.hostOnly),
			creation: c.creation || new Date().toISOString(),
			lastAccessed: c.lastAccessed || new Date().toISOString()
		};
		if (c.expires) item.expires = c.expires instanceof Date ? c.expires.toISOString() : String(c.expires);
		if (c.secure != null) item.secure = Boolean(c.secure);
		if (c.httpOnly != null) item.httpOnly = Boolean(c.httpOnly);
		byKey.set(`${item.key}|${item.domain}|${item.path}`, item);
	}
	return [...byKey.values()];
}

function mapNxOptions(options, env = process.env) {
	const src = options && typeof options === "object" ? options : {};
	const out = {};
	for (const key of ["online", "selfListen", "selfListenEvent", "listenEvents", "listenTyping", "updatePresence", "forceLogin", "autoMarkRead"]) {
		if (typeof src[key] === "boolean") out[key] = src[key];
	}
	if (typeof src.proxy === "string" && src.proxy) out.proxy = src.proxy;
	// v2.9.28: ONE consistent desktop User-Agent on every
	// engine path (zkFingerprint). A divergent config UA (the
	// old Android string) is replaced, never rotated — a
	// session whose UA changes between requests reads as
	// automation to Facebook.
	out.userAgent = ZK_CANONICAL_UA;
	// ZK recovery (bot/login/zkRecovery.js) owns re-login backoff;
	// fca-nx internal reconnect would double-drive recovery.
	out.autoReconnect = env && env.ZK_FCA_AUTO_RECONNECT === "1" ? Boolean(src.autoReconnect) : false;
	// Healthy-listen detection depends on the ready signal.
	out.emitReady = true;
	return out;
}

function mapZkOptions(options, env = process.env) {
	const src = options && typeof options === "object" ? options : {};
	const out = {};
	for (const key of [
		"online", "selfListen", "selfListenEvent", "listenEvents", "listenTyping",
		"updatePresence", "forceLogin", "autoMarkDelivery", "autoMarkRead", "emitReady"
	]) {
		if (typeof src[key] === "boolean") out[key] = src[key];
	}
	// v2.9.28: same canonical desktop UA as the nx path (see
	// mapNxOptions) — engine flips must not change fingerprint.
	out.userAgent = ZK_CANONICAL_UA;
	if (typeof src.proxy === "string" && src.proxy) out.proxy = src.proxy;
	if (typeof src.logLevel === "string" && src.logLevel) out.logLevel = src.logLevel;
	if (src.pageID != null && String(src.pageID) !== "") out.pageID = String(src.pageID);
	// ZK recovery owns re-login backoff on every engine.
	out.autoReconnect = env && env.ZK_FCA_AUTO_RECONNECT === "1" ? Boolean(src.autoReconnect) : false;
	out.emitReady = true;
	return out;
}

function sessionDeadError(reason, detail) {
	let cls;
	if (reason === "verification_required" || reason === "login_blocked") cls = "checkpoint";
	else if (reason === "not_logged_in" || reason === "auth_error") cls = "auth";
	else cls = zkErrors.classifyError({ error: detail || reason || "" }).class;
	if (cls !== "auth" && cls !== "checkpoint") cls = "auth";
	return {
		type: "account_inactive",
		error: cls === "checkpoint" ? "Checkpoint / verification required" : "Not logged in",
		zkErrorClass: cls,
		zkSessionDead: true,
		zkReason: reason || null
	};
}

function classifyEngineLoginError(err) {
	const classified = zkErrors.classifyError(err);
	const summary = zkForensics.summarizeError(err);
	const safe = new Error(classified.message || "Facebook login failed");
	safe.name = classified.class === "checkpoint" ? "CHECKPOINT"
		: classified.class === "auth" ? "NOT_LOGGED_IN"
			: (summary.errorName || "Error");
	safe.error = classified.message;
	safe.zkErrorClass = classified.class;
	safe.zkSessionDead = classified.class === "auth" || classified.class === "checkpoint";
	safe.code = classified.code;
	safe.zkErrorName = summary.errorName;
	safe.zkErrorMessage = summary.errorMessage;
	return safe;
}

/**
 * Map one fca-nx listen callback invocation to the legacy shapes
 * bot/login/login.js consumes. Returns { kind, error, event } with
 * kind: healthy | session-dead | stop | error | event.
 */
function mapListenSignal(err, event, engine = "nx") {
	if ((err && err.type === "ready") || (event && event.type === "ready"))
		return { kind: "healthy", error: null, event: { type: "zk_listen_healthy", engine } };
	if (err && err.type === "account_inactive")
		return { kind: "session-dead", error: sessionDeadError(err.reason, err.error), event: null };
	if (event && event.type === "account_inactive")
		return { kind: "session-dead", error: sessionDeadError(event.reason, event.error), event: null };
	if (err && err.type === "stop_listen") {
		const classified = zkErrors.classifyError(err);
		if (classified.class === "auth" || classified.class === "checkpoint")
			return { kind: "session-dead", error: sessionDeadError(null, err.error), event: null };
		return {
			kind: "stop",
			error: {
				type: "stop_listen",
				error: scrubString(String(err.error || "Connection refused: Server unavailable")).slice(0, 160),
				zkErrorClass: classified.class
			},
			event: null
		};
	}
	if (err) {
		const classified = zkErrors.classifyError(err);
		if (classified.class === "auth" || classified.class === "checkpoint")
			return { kind: "session-dead", error: sessionDeadError(err.reason || err.zkReason, err.error || err.message), event: null };
		return {
			kind: "error",
			error: { error: classified.message, zkErrorClass: classified.class, code: classified.code },
			event: null
		};
	}
	return { kind: "event", error: null, event };
}

function fallbackHelps(classified) {
	return classified.class !== "auth"
		&& classified.class !== "checkpoint"
		&& classified.class !== "rate-limit";
}

function adaptApi(api, deps = {}, engine = "nx") {
	const engineName = ["zk", "nx"].includes(engine) ? engine : "nx";
	const env = deps.env || process.env;
	const log = deps.log || require("npmlog");
	const verifyTimeoutMs = deps.verifyTimeoutMs || 60000;
	const listenWatchdogMs = deps.listenWatchdogMs || 90000;

	const rawListen = typeof api.listenMqtt === "function" ? api.listenMqtt : null;
	const rawSend = typeof api.sendMessage === "function" ? api.sendMessage : null;
	const rawGetAppState = typeof api.getAppState === "function" ? api.getAppState : null;
	const rawSetOptions = typeof api.setOptions === "function" ? api.setOptions : null;
	const rawTyping = typeof api.sendTypingIndicator === "function" ? api.sendTypingIndicator : null;
	const rawGetCurrentUserID = typeof api.getCurrentUserID === "function" ? api.getCurrentUserID : null;

	// v2.9.28 send pacing: created lazily on first send so the
	// bot config (antiSuspend.sendPacing) is loaded by then.
	// deps.sendPacer injects a pacer for tests.
	let sendPacer = deps.sendPacer || null;
	function getSendPacer() {
		if (sendPacer) return sendPacer;
		if (!zkSendPacing) return null;
		try {
			sendPacer = zkSendPacing.createSendPacer({ config: global.GoatBot && global.GoatBot.config });
		} catch (_) {
			sendPacer = null;
		}
		return sendPacer;
	}
	api.__zkSendPacer = getSendPacer;

	const state = {
		activeCallback: null,
		activeEmitter: null,
		rawEmitter: null,
		rawStop: null,
		healthy: false,
		deadNotified: false,
		stopped: true,
		watchdog: null,
		// v2.3.6: listen/stop lifecycle serialization. fca-nx ends its
		// MQTT client asynchronously (unsubscribe up to 5s, then
		// client.end) and only resets its internal _ending flag when
		// that finishes; a listen started before then sees
		// "getSeqID skipped - ending" and stays dead (autoReconnect
		// is off, so nothing retries). All raw start/stop operations
		// therefore run through one promise queue, each listen gets a
		// generation, and a stop only resolves once fca-nx's own end
		// callback fired.
		gen: 0,
		rawGen: 0,
		queue: Promise.resolve(),
		stopPromise: null,
		probeHeld: false,
		pendingEvents: []
	};

	api.zkEngine = engineName;

	if (!api.httpPostFormData && typeof api.postFormData === "function")
		api.httpPostFormData = api.postFormData;

	api.getCurrentUserID = function () {
		if (rawGetCurrentUserID) {
			const id = rawGetCurrentUserID.call(api);
			if (id != null && String(id) !== "") return String(id);
		}
		const appState = normalizeGetAppState(rawGetAppState ? rawGetAppState.call(api) : []);
		const c = appState.find((x) => x.key === "c_user" || x.key === "i_user");
		return c ? String(c.value) : "";
	};

	api.getAppState = function () {
		return normalizeGetAppState(rawGetAppState ? rawGetAppState.call(api) : []);
	};

	api.setOptions = function (options) {
		if (rawSetOptions) rawSetOptions(engineName === "zk" ? mapZkOptions(options, env) : mapNxOptions(options, env));
	};

	api.sendTypingIndicator = function (threadID, callback) {
		let called = false;
		const done = (err) => {
			if (called) return;
			called = true;
			try { if (typeof callback === "function") callback(err || null); } catch (_) { /* typing must not crash commands */ }
		};
		if (!rawTyping || !threadID) {
			done(null);
			return function end(cb) { if (typeof cb === "function") cb(null); };
		}
		try {
			const p = rawTyping.call(api, threadID, true, { duration: 3000, autoStop: false }, (err) => done(err));
			if (p && typeof p.catch === "function") p.catch((err) => done(err));
		} catch (err) {
			done(err);
		}
		return function end(cb) {
			try {
				const p2 = rawTyping.call(api, threadID, false, {}, () => {});
				if (p2 && typeof p2.catch === "function") p2.catch(() => {});
			} catch (_) { /* best effort */ }
			if (typeof cb === "function") cb(null);
		};
	};

	// fca-nx only applies effects to plain-text sends (no sticker,
	// emoji, location or attachment) and warns "effect ignored"
	// otherwise. Mirror that rule here so the drop is deliberate
	// and logged once at info level instead of warning per send.
	function isPlainTextSend(out) {
		return !out.sticker && !out.emoji && !out.location && !out.attachment;
	}


	function normalizeOutgoing(msg) {
		const source = typeof msg === "string" ? { body: msg } : (msg && typeof msg === "object" ? msg : { body: msg });
		if (engineName === "zk") {
			// ZK FCA speaks numeric Messenger effect ids natively,
			// including magic/sparkles (5), which fca-nx lacks.
			const effectInfo = getEffectInfo(source);
			const effectId = resolveZkEffectId(source);
			const out = stripEffectFields(source);
			if (effectId) {
				out.text_effect_id = effectId;
				out.text_effect_ids = [effectId];
			}
			return {
				out,
				effectName: effectInfo ? effectInfo.name : effectId ? `zk-effect-${effectId}` : null,
				effectId,
				requestedEffect: effectInfo ? effectInfo.name : null,
				wireId: effectId || null,
				wire: null,
				avatarEffect: null
			};
		}
		const resolvedEffect = resolveNxEffect(source);
		const requestedInfo = getEffectInfo(source);
		const requestedEffect = requestedInfo ? requestedInfo.name : null;
		const out = { ...source };
		for (const key of LEGACY_EFFECT_KEYS) delete out[key];
		let effectName = resolvedEffect;
		if (effectName && !isPlainTextSend(out)) {
			log.info("sendMessage", `[ZK Send] effect skipped (non-plain send) effect=${effectName} (ZK Bot)`);
			effectName = null;
		}
		if (effectName) out.effect = effectName;
		else delete out.effect;
		return {
			out,
			effectName,
			requestedEffect,
			wireId: effectName ? (NX_WIRE_IDS[effectName] ?? null) : null,
			wire: null,
			avatarEffect: null
		};
	}

	// v2.3.7 send reliability: fca-nx's MQTT send waits 18s for an
	// ack, soft-retries once (up to 25s) and only then falls back
	// to its HTTP OldMessage path — live _effect replies took
	// ~45s through that chain. The adapter now: (1) sends straight
	// over HTTP when the MQTT client is known-disconnected, (2)
	// makes ONE immediate HTTP attempt on ack-timeout/network
	// failure instead of re-entering the MQTT chain for fallbacks,
	// and (3) logs the final per-send result (via + ms + class).
	function isAckTimeout(err) {
		const text = String((err && (err.error || err.message)) || err || "");
		return /timeout waiting for ack|mqtt sendmessage timed out|ack timeout|mqtt response timeout/i.test(text);
	}

	function mqttKnownDisconnected() {
		try {
			return typeof api.isMqttConnected === "function" && api.isMqttConnected() !== true;
		} catch (_) {
			return false;
		}
	}

	function httpAvailable() {
		return typeof api.OldMessage === "function";
	}

	function httpSend(out, threadID, replyToMessage, isSingleUser) {
		return new Promise((resolve, reject) => {
			try {
				api.OldMessage(out, threadID, (err, data) => {
					if (err) reject(err);
					else resolve(data);
				}, replyToMessage, isSingleUser);
			} catch (err) {
				reject(err);
			}
		});
	}

	function logSendResult(via, startedAt, effectName, cls, effectMeta) {
		// v2.9.2: always log the requested effect and the exact
		// numeric wire id sent, so a non-animating effect is
		// diagnosable from logs alone (avatar ids 1000-1003 were
		// invisible in logs when they silently failed live).
		const requested = effectMeta && effectMeta.requestedEffect ? effectMeta.requestedEffect : null;
		const wireId = effectMeta && effectMeta.wireId != null ? effectMeta.wireId : null;
		const wire = effectMeta && effectMeta.wire ? effectMeta.wire : null;
		const degraded = requested && effectName && requested.toLowerCase() !== String(effectName).toLowerCase();
		log.info("sendMessage", `[ZK Send] via=${via} ms=${Date.now() - startedAt} effect=${effectName || "none"}${wire ? ` wire=${wire}` : ""}${wireId != null ? ` wireId=${wireId}` : ""}${degraded ? ` requested=${requested}` : ""}${cls ? ` class=${cls}` : ""} (ZK Bot)`);
	}

	function finishResult(result, threadID) {
		if (result && typeof result === "object" && !result.threadID && threadID != null)
			result.threadID = String(threadID);
		return result;
	}

	// v2.9.2 (_music silence root cause): fca-nx's MQTT send
	// (src/api/socket/sendMessage.js sendViaMqtt) only uploads
	// attachment items that are readable streams or [name, id]
	// pre-uploaded pairs. A plain http(s) URL string matches
	// NEITHER branch and is silently skipped: send_type stays 3,
	// attachment_fbids is deleted when empty, the ack still
	// succeeds — the send "works" but nothing visible lands and
	// no error ever reaches the caller's fallback. (OldMessage
	// at least rejects non-streams, but MQTT is primary and it
	// never errors.) Working commands (sing/sticker/songinfo)
	// all pass fs.createReadStream; _music's fallback passed
	// cover/preview URL strings. Fix at the adapter so every
	// caller is protected: on nx, URL-string (and Buffer / local
	// path) attachments are downloaded/written to temp files and
	// sent as fresh read streams per attempt; anything that
	// cannot become a stream raises a classified error instead
	// of being silently dropped. ZK FCA's own sender downloads
	// URLs itself, so the zk engine path is untouched.
	const NX_ATTACHMENT_TIMEOUT_MS = 8000;
	const NX_ATTACHMENT_MAX_BYTES = 26 * 1024 * 1024;

	function isHttpUrlString(value) {
		return typeof value === "string" && /^https?:\/\//i.test(value);
	}

	function isStreamLike(value) {
		return Boolean(value && typeof value === "object" && typeof value.pipe === "function");
	}

	function nxAttachmentError(message, cls) {
		const err = new Error(message);
		err.zkErrorClass = cls || "network";
		return err;
	}

	function nxAttachmentExt(contentType, url) {
		const ct = String(contentType || "").toLowerCase();
		if (ct.includes("image/png")) return ".png";
		if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return ".jpg";
		if (ct.includes("image/gif")) return ".gif";
		if (ct.includes("image/webp")) return ".webp";
		if (ct.includes("video/mp4")) return ".mp4";
		if (ct.includes("audio/mpeg")) return ".mp3";
		if (ct.includes("audio/mp4")) return ".m4a";
		try {
			const ext = path.extname(new URL(url).pathname).toLowerCase();
			if (/^\.[a-z0-9]{2,5}$/.test(ext)) return ext;
		} catch (_) { /* fall through */ }
		return ".bin";
	}

	async function downloadNxAttachment(url) {
		const fetchFn = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
		if (!fetchFn) throw nxAttachmentError("fetch is unavailable for attachment download");
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		const timer = controller ? setTimeout(() => controller.abort(), NX_ATTACHMENT_TIMEOUT_MS) : null;
		if (timer && typeof timer.unref === "function") timer.unref();
		let res;
		try {
			res = await fetchFn(url, {
				headers: { "User-Agent": "ZKBot/2.9" },
				redirect: "follow",
				signal: controller ? controller.signal : undefined
			});
		} catch (err) {
			if (controller && controller.signal.aborted)
				throw nxAttachmentError(`Attachment download timed out after ${NX_ATTACHMENT_TIMEOUT_MS}ms`);
			const classified = zkErrors.classifyError(err);
			throw nxAttachmentError(classified.message || "Attachment download failed", classified.class);
		} finally {
			if (timer) clearTimeout(timer);
		}
		if (!res || !res.ok)
			throw nxAttachmentError(`Attachment download failed (HTTP ${res ? res.status : "no response"})`);
		const declared = Number(res.headers && typeof res.headers.get === "function" ? res.headers.get("content-length") : 0);
		if (declared && declared > NX_ATTACHMENT_MAX_BYTES) {
			const err = nxAttachmentError("Attachment exceeds the Messenger size limit", "validation");
			throw err;
		}
		const contentType = res.headers && typeof res.headers.get === "function" ? res.headers.get("content-type") : "";
		const filePath = path.join(
			os.tmpdir(),
			`zk-nx-att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${nxAttachmentExt(contentType, url)}`
		);
		// v2.9.22: stream to disk with a byte counter instead of
		// buffering the whole body (Buffer.from(arrayBuffer())
		// held up to 26MB in memory and stalled the event loop
		// on the 0.5-CPU host during media sends).
		try {
			const { pipeline } = require("stream/promises");
			const { Transform, Readable } = require("stream");
			let downloaded = 0;
			const counter = new Transform({
				transform(chunk, enc, cb) {
					downloaded += chunk.length;
					if (downloaded > NX_ATTACHMENT_MAX_BYTES) {
						return cb(nxAttachmentError("Attachment exceeds the Messenger size limit", "validation"));
					}
					cb(null, chunk);
				}
			});
			const bodyStream = res.body && typeof res.body.getReader === "function"
				? Readable.fromWeb(res.body)
				: res.body && typeof res.body.pipe === "function"
					? res.body
					: typeof res.arrayBuffer === "function"
						// Non-streaming fetch impls (test fakes) only
						// expose arrayBuffer; real fetch always streams.
						? Readable.from(Buffer.from(await res.arrayBuffer()))
						: null;
			if (!bodyStream) throw nxAttachmentError("Attachment download was empty");
			await pipeline(bodyStream, counter, fs.createWriteStream(filePath));
			if (!downloaded) throw nxAttachmentError("Attachment download was empty");
		} catch (err) {
			await fs.promises.unlink(filePath).catch(() => {});
			if (err && err.zkErrorClass) throw err;
			const classified = zkErrors.classifyError(err);
			throw nxAttachmentError(classified.message || "Attachment download failed", classified.class);
		}
		return filePath;
	}

	// Resolve an nx attachment field into { passthrough, files }:
	// streams and [name, id] pairs pass through untouched; URL
	// strings, Buffers and local paths become temp files (a fresh
	// read stream is minted per send attempt, so HTTP fallbacks
	// never re-upload a consumed stream). Partial download
	// failure sends what succeeded; total failure throws the
	// first classified error so the caller's fallback fires.
	async function resolveNxAttachments(attachment) {
		const list = Array.isArray(attachment) ? attachment : [attachment];
		const passthrough = [];
		const files = [];
		// Only adapter-created temp files are cleaned up — a
		// caller-supplied local path must never be deleted.
		const tempFiles = [];
		let firstError = null;
		for (const item of list) {
			if (item == null || item === "") continue;
			if (isStreamLike(item) || (Array.isArray(item) && typeof item[0] === "string")) {
				passthrough.push(item);
				continue;
			}
			try {
				if (Buffer.isBuffer(item)) {
					// v2.9.5: sniff magic bytes for the extension —
					// fca-nx's upload keys the media type off the
					// stream path, and a .bin avatar WebP would
					// upload as a generic file instead of an image.
					const ext =
						item.length >= 12 && item.toString("ascii", 0, 4) === "RIFF" && item.toString("ascii", 8, 12) === "WEBP" ? ".webp"
						: item.length >= 4 && item[0] === 0x89 && item.toString("ascii", 1, 4) === "PNG" ? ".png"
						: item.length >= 3 && item[0] === 0xff && item[1] === 0xd8 ? ".jpg"
						: item.length >= 4 && item.toString("ascii", 0, 4) === "GIF8" ? ".gif"
						: ".bin";
					const filePath = path.join(os.tmpdir(), `zk-nx-att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
					await fs.promises.writeFile(filePath, item);
					files.push(filePath);
					tempFiles.push(filePath);
				} else if (isHttpUrlString(item)) {
					const filePath = await downloadNxAttachment(item);
					files.push(filePath);
					tempFiles.push(filePath);
				} else if (typeof item === "string") {
					if (!fs.existsSync(item))
						throw nxAttachmentError("Attachment file not found", "validation");
					files.push(item);
				} else {
					throw nxAttachmentError("Attachment must be a readable stream, URL, Buffer or file path", "validation");
				}
			} catch (err) {
				if (!firstError) firstError = err;
			}
		}
		if (!passthrough.length && !files.length && firstError) throw firstError;
		if (firstError)
			log.warn("sendMessage", `One attachment could not be prepared [${firstError.zkErrorClass || "unknown"}] — sending the rest (ZK Bot)`);
		return { passthrough, files, tempFiles };
	}

	function cleanupNxTempFiles(files) {
		if (!files || !files.length) return;
		const timer = setTimeout(() => {
			for (const file of files) fs.promises.unlink(file).catch(() => {});
		}, 5000);
		if (timer && typeof timer.unref === "function") timer.unref();
	}

	async function doSend(msg, threadID, replyToMessage, isSingleUser) {
		const startedAt = Date.now();
		if (!rawSend && !httpAvailable()) {
			const err = new Error(`${engineName} sendMessage is unavailable`);
			err.zkErrorClass = "unknown";
			throw err;
		}
		const { out, effectName, requestedEffect, wireId, wire, avatarEffect } = normalizeOutgoing(msg);
		const effectMeta = { requestedEffect, wireId, wire, avatarEffect };
		if (out.attachment) {
			const validation = zkErrors.validateAttachments(out.attachment);
			if (!validation.ok) {
				const err = new Error(validation.error);
				err.zkErrorClass = "validation";
				throw err;
			}
		}
		// v2.9.2: on nx, URL/Buffer/path attachments become temp
		// files up front (see resolveNxAttachments) and every
		// attempt mints fresh read streams — fca-nx would
		// otherwise silently drop URL strings and report success.
		let nxTempFiles = [];
		let attemptOut = () => out;
		if (engineName === "nx" && out.attachment) {
			const resolved = await resolveNxAttachments(out.attachment);
			nxTempFiles = resolved.tempFiles;
			attemptOut = () => {
				const items = [...resolved.passthrough, ...nxTempFiles.map((f) => fs.createReadStream(f))];
				const fresh = { ...out };
				if (items.length) fresh.attachment = items.length === 1 ? items[0] : items;
				else delete fresh.attachment;
				return fresh;
			};
		}
		// v2.9.28 anti-suspension send pacing: shape bursts
		// (≥800ms between sends per thread, ~20 sends/minute
		// globally, queueing) while a lone reply still goes
		// immediately. For slow commands, show the typing
		// indicator first so the wait reads as a human
		// composing, not a bot bursting. Typing is best-effort
		// and never blocks or breaks the send.
		try {
			const commandName = zkAntiSuspend && typeof zkAntiSuspend.currentCommand === "function"
				? zkAntiSuspend.currentCommand()
				: null;
			if (commandName && zkAntiSuspend.isSlowCommand(commandName) && rawTyping && threadID) {
				const p = rawTyping.call(api, threadID, true, { duration: 3000, autoStop: false }, () => {});
				if (p && typeof p.catch === "function") p.catch(() => {});
			}
		} catch (_) { /* typing must never break a send */ }
		try {
			const pacer = getSendPacer();
			if (pacer) await pacer.acquire(threadID);
		} catch (_) { /* pacing must never break a send */ }
		try {
			return await doSendAttempts(attemptOut, out, effectName, startedAt, threadID, replyToMessage, isSingleUser, effectMeta);
		} finally {
			cleanupNxTempFiles(nxTempFiles);
		}
	}

	async function doSendAttempts(attemptOut, out, effectName, startedAt, threadID, replyToMessage, isSingleUser, effectMeta) {
		// MQTT known-disconnected: the publish could only queue and
		// time out — go straight to HTTP (effects are MQTT-only,
		// so the HTTP send is plain; the user still gets a reply).
		if (mqttKnownDisconnected() && httpAvailable()) {
			const plain = stripEffectFields(attemptOut());
			try {
				const result = await httpSend(plain, threadID, replyToMessage, isSingleUser);
				logSendResult("http", startedAt, effectName, "mqtt-disconnected", effectMeta);
				return finishResult(result, threadID);
			} catch (httpErr) {
				const classified = zkErrors.classifyError(httpErr);
				logSendResult("failed", startedAt, effectName, classified.class, effectMeta);
				throw httpErr;
			}
		}
		try {
			const result = await rawSend.call(api, attemptOut(), threadID, null, replyToMessage, isSingleUser);
			logSendResult("mqtt", startedAt, effectName, null, effectMeta);
			return finishResult(result, threadID);
		} catch (err) {
			const classified = zkErrors.classifyError(err);
			if (err && typeof err === "object" && !err.zkErrorClass) {
				try { err.zkErrorClass = classified.class; } catch (_) { /* frozen error */ }
			}
			if (classified.class === "auth" || classified.class === "checkpoint")
				zkErrors.setSessionState("dead", classified.class);
			// One immediate HTTP attempt on ack timeout / network
			// failure — never a second trip through the MQTT chain.
			if ((isAckTimeout(err) || classified.class === "network") && fallbackHelps(classified) && httpAvailable()) {
				log.warn("sendMessage", `MQTT send failed [${classified.class}] — one HTTP fallback attempt (ZK Bot)`);
				const plain = stripEffectFields(attemptOut());
				try {
					const result = await httpSend(plain, threadID, replyToMessage, isSingleUser);
					logSendResult("http", startedAt, effectName, classified.class, effectMeta);
					return finishResult(result, threadID);
				} catch (httpErr) {
					const httpClassified = zkErrors.classifyError(httpErr);
					logSendResult("failed", startedAt, effectName, httpClassified.class, effectMeta);
					throw httpErr;
				}
			}
			if (effectName && fallbackHelps(classified)) {
				log.warn("sendMessage", `Effect send failed [${classified.class}] — falling back to plain send (ZK Bot)`);
				const plain = stripEffectFields(attemptOut());
				try {
					const result = httpAvailable()
						? await httpSend(plain, threadID, replyToMessage, isSingleUser)
						: await rawSend.call(api, plain, threadID, null, replyToMessage, isSingleUser);
					logSendResult(httpAvailable() ? "http" : "mqtt", startedAt, effectName, classified.class, effectMeta);
					return finishResult(result, threadID);
				} catch (plainErr) {
					logSendResult("failed", startedAt, effectName, zkErrors.classifyError(plainErr).class, effectMeta);
					throw plainErr;
				}
			}
			if (out.sticker && out.body && fallbackHelps(classified)) {
				log.warn("sendMessage", `Sticker send failed [${classified.class}] — falling back to plain body (ZK Bot)`);
				const plain = stripEffectFields(attemptOut());
				delete plain.sticker;
				try {
					const result = httpAvailable()
						? await httpSend(plain, threadID, replyToMessage, isSingleUser)
						: await rawSend.call(api, plain, threadID, null, replyToMessage, isSingleUser);
					logSendResult(httpAvailable() ? "http" : "mqtt", startedAt, effectName, classified.class, effectMeta);
					return finishResult(result, threadID);
				} catch (plainErr) {
					logSendResult("failed", startedAt, effectName, zkErrors.classifyError(plainErr).class, effectMeta);
					throw plainErr;
				}
			}
			logSendResult("failed", startedAt, effectName, classified.class, effectMeta);
			throw err;
		}
	}

	// Direct HTTP send (fca-nx OldMessage, /messaging/send/) for
	// callers that already know MQTT failed — e.g. zkFca's effect
	// fallback — so they don't re-enter the 18s+25s MQTT ack chain.
	api.zkSendHttp = async function (msg, threadID, replyToMessage, isSingleUser) {
		const startedAt = Date.now();
		const { out, effectName, requestedEffect, wireId, wire, avatarEffect } = normalizeOutgoing(msg);
		const effectMeta = { requestedEffect, wireId, wire, avatarEffect };
		if (out.attachment) {
			const validation = zkErrors.validateAttachments(out.attachment);
			if (!validation.ok) {
				const err = new Error(validation.error);
				err.zkErrorClass = "validation";
				throw err;
			}
		}
		if (!httpAvailable()) {
			const err = new Error("HTTP send (OldMessage) is unavailable");
			err.zkErrorClass = "unknown";
			throw err;
		}
		// v2.9.2: OldMessage rejects non-stream attachments
		// outright, so URL strings get the same temp-stream
		// treatment as the MQTT path on nx.
		let nxTempFiles = [];
		let sendOut = out;
		if (engineName === "nx" && out.attachment) {
			const resolved = await resolveNxAttachments(out.attachment);
			nxTempFiles = resolved.tempFiles;
			const items = [...resolved.passthrough, ...nxTempFiles.map((f) => fs.createReadStream(f))];
			sendOut = { ...out };
			if (items.length) sendOut.attachment = items.length === 1 ? items[0] : items;
			else delete sendOut.attachment;
		}
		const plain = stripEffectFields(sendOut);
		try {
			const result = await httpSend(plain, threadID, replyToMessage, isSingleUser);
			logSendResult("http", startedAt, effectName, null, effectMeta);
			return finishResult(result, threadID);
		} catch (err) {
			logSendResult("failed", startedAt, effectName, zkErrors.classifyError(err).class, effectMeta);
			throw err;
		} finally {
			cleanupNxTempFiles(nxTempFiles);
		}
	};

	// v2.3.8: thread-folder APIs for the pending command. fca-nx
	// ships getThreadList + handleMessageRequest, but their error
	// shapes are raw; wrap both so callers always get a classified
	// error (zkErrorClass) and either a callback or a promise,
	// matching the legacy surface. Session-dead classes also mark
	// the session state, like sendMessage does.
	const rawGetThreadList = typeof api.getThreadList === "function" ? api.getThreadList : null;
	const rawHandleMessageRequest = typeof api.handleMessageRequest === "function" ? api.handleMessageRequest : null;

	function wrapThreadCall(rawFn, name, args, callback) {
		const promise = new Promise((resolve, reject) => {
			if (!rawFn) {
				const err = new Error(`${name} is unavailable on this engine`);
				err.zkErrorClass = "unknown";
				reject(err);
				return;
			}
			let settled = false;
			const done = (err, data) => {
				if (settled) return;
				settled = true;
				if (err) {
					const classified = zkErrors.classifyError(err);
					if (err && typeof err === "object" && !err.zkErrorClass) {
						try { err.zkErrorClass = classified.class; } catch (_) { /* frozen error */ }
					}
					if (classified.class === "auth" || classified.class === "checkpoint")
						zkErrors.setSessionState("dead", classified.class);
					reject(err);
				} else {
					resolve(data);
				}
			};
			try {
				const result = rawFn.call(api, ...args, done);
				if (result && typeof result.then === "function")
					result.then((data) => done(null, data), (err) => done(err));
			} catch (err) {
				done(err);
			}
		});
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	}

	api.getThreadList = function (limit, timestamp, tags, callback) {
		if (typeof tags === "function") {
			callback = tags;
			tags = [""];
		}
		return wrapThreadCall(rawGetThreadList, "getThreadList", [limit, timestamp == null ? null : timestamp, tags], callback);
	};

	api.handleMessageRequest = function (threadID, accept, callback) {
		return wrapThreadCall(rawHandleMessageRequest, "handleMessageRequest", [threadID, Boolean(accept)], callback);
	};

	// v2.8.0 music: ZK FCA ships searchMusic/sendMusicSticker.
	// On nx/legacy the adapter supplies the same surface so
	// _music works on every engine.
	// v2.9.8: the nx/legacy surface now runs the shared ZK
	// music core (fb-chat-api/zk-fca/music.js) instead of an
	// iTunes-only shim: Facebook GraphQL music search through
	// an httpPost shim (best effort, timed), native music
	// sticker via Lightspeed label-46 tasks on api.lsTask
	// (sticker send_type 2, then media re-share send_type 3),
	// then the cover + 30s preview fallback. The sender shim
	// resolves URL attachments to read streams itself (fca-nx
	// silently drops URL strings) and cleans its temp files.
	const rawSearchMusic = typeof api.searchMusic === "function" ? api.searchMusic : null;
	const rawSendMusicSticker = typeof api.sendMusicSticker === "function" ? api.sendMusicSticker : null;
	const rawLsTask = typeof api.lsTask === "function" ? api.lsTask : null;
	const rawMusicHttpPost = typeof api.httpPost === "function" ? api.httpPost : null;
	const rawGetThreadHistory = typeof api.getThreadHistory === "function" ? api.getThreadHistory : null;

	// v2.9.30: fetch-back verifier for music sends. An acked
	// send rendered nothing live (2026-12-19), so the music
	// core now confirms our message exists in the thread
	// with a renderable attachment before claiming success.
	// Resolves true/false, or null when history is
	// unavailable (missing API or fetch error) — never
	// throws into the send path.
	async function verifyMusicSent(threadID, messageID) {
		if (!rawGetThreadHistory || !messageID) return null;
		let history;
		try {
			history = await rawGetThreadHistory.call(api, String(threadID), 15, null);
		} catch (_) {
			return null;
		}
		if (!Array.isArray(history)) return null;
		const mine = history.find((m) => m && String(m.messageID) === String(messageID));
		if (!mine) return false;
		const attachments = Array.isArray(mine.attachments) ? mine.attachments : [];
		return attachments.length > 0;
	}
	api.zkVerifySent = verifyMusicSent;

	function musicGraphqlShim() {
		if (!rawMusicHttpPost) return null;
		return {
			postGraphql: async ({ friendlyName, docId, variables, query }) => {
				const form = {
					fb_api_req_friendly_name: friendlyName || "",
					fb_api_caller_class: "RelayModern",
					server_timestamps: "true",
					variables: typeof variables === "string" ? variables : JSON.stringify(variables || {})
				};
				if (docId != null && docId !== "") form.doc_id = String(docId);
				if (query) form.query = query;
				const raw = await rawMusicHttpPost.call(api, "https://www.facebook.com/api/graphql/", form);
				const text = typeof raw === "string" ? raw : JSON.stringify(raw || {});
				let parsed;
				try {
					parsed = JSON.parse(text.replace(/^for \(;;\);/, ""));
				} catch (_) {
					const err = new Error("Facebook music search returned a non-JSON response");
					err.zkErrorClass = zkErrors.classifyError({ message: text.slice(0, 200) }).class;
					throw err;
				}
				const errors = parsed && Array.isArray(parsed.errors) ? parsed.errors : [];
				if (errors.length) {
					const err = new Error(errors.map((e) => (e && e.message) || "GraphQL error").join("; "));
					err.zkErrorClass = zkErrors.classifyError(err).class;
					throw err;
				}
				return parsed;
			}
		};
	}

	const musicSender = {
		sendMessage: async (form, threadID, callback, replyToMessage, isSingleUser) => {
			let out = form;
			let tempFiles = [];
			if (form && form.attachment) {
				const resolved = await resolveNxAttachments(form.attachment);
				tempFiles = resolved.tempFiles;
				const items = [...resolved.passthrough, ...resolved.files.map((f) => fs.createReadStream(f))];
				out = { ...form };
				if (items.length) out.attachment = items.length === 1 ? items[0] : items;
				else delete out.attachment;
			}
			try {
				return await api.sendMessage(out, threadID, null, replyToMessage, isSingleUser);
			} finally {
				cleanupNxTempFiles(tempFiles);
			}
		}
	};

	let sharedMusic = null;
	function getSharedMusic() {
		if (!sharedMusic) {
			const { createMusic } = require("./zk-fca/music");
			sharedMusic = createMusic({}, null, musicGraphqlShim(), musicSender, {
				fetchImpl: deps.fetchImpl || null,
				lsTask: rawLsTask ? (opts) => rawLsTask.call(api, opts) : null,
				verifySent: verifyMusicSent,
				musicSearchDocId: deps.musicSearchDocId || process.env.ZK_MUSIC_SEARCH_DOC_ID || "",
				musicSearchFriendlyName: deps.musicSearchFriendlyName || process.env.ZK_MUSIC_SEARCH_FRIENDLY_NAME || "",
				musicSearchQuery: deps.musicSearchQuery || process.env.ZK_MUSIC_SEARCH_QUERY || "",
				// v2.9.35: Instagram catalog search runs only
				// when the operator configures an IG session
				// (a Facebook cookie cannot mint one).
				igSessionId: deps.igSessionId || process.env.ZK_IG_SESSIONID || "",
				igDsUserId: deps.igDsUserId || process.env.ZK_IG_DS_USER_ID || "",
				igAppId: deps.igAppId || process.env.ZK_IG_APP_ID || "",
				igUserAgent: deps.igUserAgent || process.env.ZK_IG_USER_AGENT || ""
			});
		}
		return sharedMusic;
	}

	// v2.9.1: hard timeouts so a hung search/send can never
	// leave _music silent (the command also guards, this
	// protects every caller of the music surface).
	function musicTimeout(promise, ms, label) {
		return new Promise((resolve, reject) => {
			const musicTimer = setTimeout(() => {
				const err = new Error(`${label} timed out after ${ms}ms`);
				err.zkErrorClass = "network";
				err.code = "ZK_TIMEOUT";
				reject(err);
			}, ms);
			Promise.resolve(promise).then(
				(v) => { clearTimeout(musicTimer); resolve(v); },
				(e) => { clearTimeout(musicTimer); reject(e); }
			);
		});
	}

	api.searchMusic = function (query, opts, callback) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}
		const promise = musicTimeout((async () => {
			if (rawSearchMusic) return rawSearchMusic.call(api, query, opts || {});
			return getSharedMusic().searchMusic(query, opts || {});
		})(), 4000, "Music search");
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	};

	api.sendMusicSticker = function (track, threadID, opts, callback) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}
		const promise = musicTimeout((async () => {
			if (rawSendMusicSticker) return rawSendMusicSticker.call(api, track, threadID, opts || {});
			// v2.9.8: shared core — native LS music sticker
			// first, audio-only preview fallback inside.
			return getSharedMusic().sendMusicSticker(track, threadID, opts || {});
		})(), 12000, "Music sticker send");
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	};

	// v2.9.36 avatar effects: ZK FCA ships sendAvatarEffect
	// natively; on nx/legacy the adapter supplies the same
	// surface from the shared ZK avatar core
	// (fb-chat-api/zk-fca/avatarEffect.js): bot profile
	// picture fetch (silhouette rejected), animated-WebP
	// compositing, native LS avatar task (send_type 9 /
	// source 65556) on api.lsTask, fetch-back verified,
	// then attachment and verified-text-effect fallbacks.
	// Generic avatar_* effect names in sendMessage still
	// send plain (v2.9.7) — avatar effects are reachable
	// only through this dedicated API and the _avt command.
	const rawSendAvatarEffect = typeof api.sendAvatarEffect === "function" ? api.sendAvatarEffect : null;
	const rawUploadAttachment = typeof api.uploadAttachment === "function" ? api.uploadAttachment : null;

	// v2.9.39: is this history attachment renderable
	// evidence for an avatar send? fca-nx's history
	// formatter only knows MessageImage /
	// MessageAnimatedImage / MessageVideo / MessageFile /
	// MessageAudio; a native avatar send lands as a
	// SelfieSticker typename it cannot format and comes
	// back as { error: "Don't know about attachment type
	// ..." }. That object still proves a real attachment
	// landed — treating it as invisible discarded good
	// native sends and duplicated them through the plain
	// attachment fallback (the 2026-12-19 live failure).
	// A bare file attachment with no URL stays
	// non-renderable (it is not an avatar effect).
	function isRenderableAvatarAttachment(a) {
		if (!a || typeof a !== "object") return false;
		if (["animated_image", "photo", "image", "sticker"].includes(String(a.type || ""))) return true;
		if (a.animatedWebpUrl || a.rawWebpImage || a.animatedGifUrl || a.url || a.facebookUrl || a.previewUrl) return true;
		if (typeof a.error === "string" && /attachment type/i.test(a.error)) return true;
		return false;
	}

	// Fetch-back verifier for avatar sends: the message
	// must exist with a renderable attachment. Resolves
	// true/false, or null when history is unavailable —
	// never throws into the send.
	async function verifyAvatarSent(threadID, messageID) {
		if (!rawGetThreadHistory || !messageID) return null;
		let history;
		try {
			history = await rawGetThreadHistory.call(api, String(threadID), 15, null);
		} catch (_) {
			return null;
		}
		if (!Array.isArray(history)) return null;
		const mine = history.find((m) => m && String(m.messageID) === String(messageID));
		if (!mine) return false;
		const attachments = Array.isArray(mine.attachments) ? mine.attachments : [];
		return attachments.some(isRenderableAvatarAttachment);
	}
	api.zkVerifyAvatarSent = verifyAvatarSent;

	// v2.9.39: history scan for a landed native avatar
	// send whose ack id is unusable. Finds the newest
	// bot-sent message at/after sinceMs (5s clock slack)
	// carrying a renderable attachment. Resolves
	// { messageID } or null — never throws.
	async function scanAvatarSent(threadID, sinceMs) {
		if (!rawGetThreadHistory) return null;
		let history;
		try {
			history = await rawGetThreadHistory.call(api, String(threadID), 15, null);
		} catch (_) {
			return null;
		}
		if (!Array.isArray(history)) return null;
		const botID = typeof api.getCurrentUserID === "function" ? String(api.getCurrentUserID() || "") : "";
		const floor = (Number(sinceMs) || 0) - 5000;
		for (const m of history) {
			if (!m || !m.messageID) continue;
			if (botID && String(m.senderID || "") !== botID) continue;
			const ts = Number(m.timestamp);
			if (Number.isFinite(ts) && ts > 0 && ts < floor) continue;
			const attachments = Array.isArray(m.attachments) ? m.attachments : [];
			if (attachments.some(isRenderableAvatarAttachment))
				return { messageID: String(m.messageID) };
		}
		return null;
	}
	api.zkScanAvatarSent = scanAvatarSent;

	const avatarSender = {
		uploadAttachment: async (attachment) => {
			if (!rawUploadAttachment) {
				const err = new Error("uploadAttachment is unavailable on this engine");
				err.zkErrorClass = "network";
				throw err;
			}
			return rawUploadAttachment.call(api, attachment);
		},
		// api.sendMessage is the adapter-wrapped send: nx
		// Buffer attachments become .webp streams there,
		// pacing and effect mapping apply.
		sendMessage: (form, threadID, callback, replyToMessage, isSingleUser) =>
			api.sendMessage(form, threadID, callback, replyToMessage, isSingleUser)
	};

	let sharedAvatar = null;
	function getSharedAvatar() {
		if (!sharedAvatar) {
			const { createAvatarEffect } = require("./zk-fca/avatarEffect");
			sharedAvatar = createAvatarEffect({}, null, null, avatarSender, {
				fetchImpl: deps.fetchImpl || null,
				lsTask: rawLsTask ? (opts) => rawLsTask.call(api, opts) : null,
				verifySent: verifyAvatarSent,
				scanSent: scanAvatarSent,
				getCurrentUserID: () => (typeof api.getCurrentUserID === "function" ? api.getCurrentUserID() : ""),
				getUserInfo: (id) => api.getUserInfo(id),
				log: (line) => { try { log.info("avatarEffect", line); } catch (_) { /* logging must never break a send */ } }
			});
		}
		return sharedAvatar;
	}

	api.sendAvatarEffect = function (effect, threadID, opts, callback) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}
		// v2.9.39 routing: avatar sends go to the avatar
		// core ONLY — never the music surface. The raw
		// engine implementation is trusted only on the zk
		// engine (ZK FCA's own avatar core); on nx/legacy
		// the shared ZK avatar core always runs, so a
		// foreign sendAvatarEffect on the raw api can never
		// reroute _avt into music-shaped sends.
		const useRawAvatar = engineName === "zk" && Boolean(rawSendAvatarEffect);
		try {
			log.info("avatarEffect", `[ZK Avatar] route engine=${engineName} core=${useRawAvatar ? "zk-native" : "shared"} (ZK Bot)`);
		} catch (_) { /* logging must never break a send */ }
		const promise = musicTimeout((async () => {
			if (useRawAvatar) return rawSendAvatarEffect.call(api, effect, threadID, opts || {});
			return getSharedAvatar().sendAvatarEffect(effect, threadID, opts || {});
		})(), 30000, "Avatar effect send");
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	};

	api.listAvatarEffects = function () {
		const { listAvatarEffects } = require("./zk-fca/avatarEffect");
		return listAvatarEffects();
	};

	// v2.9.15 unsend: normalize unsendMessage across engines.
	// fca-nx unsendMessage(messageID, threadID, callback)
	// needs threadID (LS label-33 thread_key) — without it
	// the task is ignored and its promise never settles.
	// ZK FCA unsendMessage(messageID, callback) takes no
	// threadID. Callers (utils message.unsend, angry-react
	// unsend) always pass (messageID, threadID, callback);
	// this wrapper routes by the raw function's arity and
	// marks the api thread-aware. Legacy engine bypasses
	// adaptApi, so utils checks the flag before passing a
	// threadID there.
	const rawUnsendMessage = typeof api.unsendMessage === "function" ? api.unsendMessage : null;
	if (rawUnsendMessage) {
		const rawNeedsThread = rawUnsendMessage.length >= 3;
		api.unsendMessage = function (messageID, threadID, callback) {
			if (typeof threadID === "function") {
				callback = threadID;
				threadID = undefined;
			}
			const promise = (async () => {
				// Raw functions invoke a callback themselves;
				// call without one and invoke it once here.
				if (rawNeedsThread) return rawUnsendMessage.call(api, messageID, threadID);
				return rawUnsendMessage.call(api, messageID);
			})();
			if (typeof callback === "function")
				promise.then((v) => callback(null, v), (e) => callback(e));
			return promise;
		};
		api.__zkUnsendThreadAware = true;
	}

	api.sendMessage = function (msg, threadID, callback, replyToMessage, isSingleUser) {
		const promise = doSend(msg, threadID, replyToMessage, isSingleUser);
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	};

	function clearWatchdog() {
		if (state.watchdog) {
			clearTimeout(state.watchdog);
			state.watchdog = null;
		}
	}

	function callerFrame() {
		try {
			const lines = String(new Error().stack || "").split("\n");
			const frame = (lines[3] || lines[2] || "").trim();
			return scrubString(frame).slice(0, 140);
		} catch (_) {
			return "";
		}
	}

	function listenLog(message) {
		log.info("listenMqtt", `[ZK Listen] ${message} (ZK Bot)`);
	}

	// Serialize every raw fca-nx start/stop so a new listen can
	// never begin while a previous stop is still ending inside
	// fca-nx (its _ending flag would skip getSeqID and, with
	// autoReconnect off, the listener would stay dead).
	function enqueue(op) {
		const run = () => Promise.resolve().then(op);
		state.queue = state.queue.then(run, run);
		return state.queue;
	}

	function markHealthy(gen, via) {
		if (gen !== state.gen || state.stopped || state.healthy) return;
		state.healthy = true;
		zkErrors.setSessionState("live", null);
		clearWatchdog();
		listenLog(`healthy gen=${gen} via=${via}`);
		if (typeof state.activeCallback === "function")
			state.activeCallback(null, { type: "zk_listen_healthy", engine: engineName });
	}

	function deliver(gen, err, event) {
		if (gen !== state.gen || state.stopped || typeof state.activeCallback !== "function") return;
		const mapped = mapListenSignal(err, event, engineName);
		if (mapped.kind === "healthy") {
			markHealthy(gen, "ready");
			return;
		}
		if (mapped.kind === "session-dead") {
			zkErrors.setSessionState("dead", mapped.error.zkErrorClass);
			clearWatchdog();
			listenLog(`session-dead gen=${gen} class=${mapped.error.zkErrorClass}`);
			if (!state.deadNotified) {
				state.deadNotified = true;
				state.activeCallback(mapped.error, null);
			}
			// Clean the dead client up (queued, so a recovery
			// re-login/listen cannot race its teardown).
			stopActive();
			return;
		}
		if (mapped.kind === "stop") {
			clearWatchdog();
			listenLog(`stop_listen gen=${gen} class=${mapped.error.zkErrorClass}`);
			state.activeCallback(mapped.error, null);
			return;
		}
		if (mapped.kind === "error") {
			listenLog(`error gen=${gen} class=${mapped.error.zkErrorClass}`);
			state.activeCallback(mapped.error, null);
			return;
		}
		// A normal event also proves the session was accepted.
		markHealthy(gen, "event");
		if (state.probeHeld) {
			// Between probe success and main-listen adoption, buffer
			// real events so none are lost in the handover.
			if (state.pendingEvents.length < 50) state.pendingEvents.push(mapped.event);
			return;
		}
		state.activeCallback(null, mapped.event);
	}

	function startWatchdog(gen) {
		clearWatchdog();
		state.watchdog = setTimeout(() => {
			state.watchdog = null;
			if (gen !== state.gen || state.stopped || state.healthy || state.deadNotified) return;
			// fca-nx knows its own socket state: a connected MQTT
			// client is healthy even if /t_ms (the ready signal) is
			// slow, so never stop_listen a connected listener.
			let connected = false;
			try {
				connected = typeof api.isMqttConnected === "function" && api.isMqttConnected() === true;
			} catch (_) { connected = false; }
			if (connected) {
				listenLog(`watchdog gen=${gen}: MQTT connected but no ready yet — treating as healthy`);
				markHealthy(gen, "watchdog-connected");
				return;
			}
			log.warn("listenMqtt", `${engineName} listener did not become healthy in time — signalling stop_listen for re-listen/recovery (ZK Bot)`);
			if (typeof state.activeCallback === "function")
				state.activeCallback({ type: "stop_listen", error: "Connection refused: Server unavailable", zkErrorClass: "network" }, null);
		}, listenWatchdogMs);
		if (state.watchdog && typeof state.watchdog.unref === "function") state.watchdog.unref();
	}

	// Stop the raw fca-nx listener of one generation and resolve
	// only when fca-nx's own end callback fired (its _ending flag
	// is reset by then). Idempotent per generation: a second stop
	// never re-invokes fca-nx's stopListening.
	function rawStop(gen) {
		if (!state.rawEmitter || state.rawGen !== gen) return Promise.resolve();
		if (state.stopPromise && state.stopGen === gen) return state.stopPromise;
		const rawEmitter = state.rawEmitter;
		const rawStopFn = state.rawStop;
		listenLog(`stop requested gen=${gen} caller=${callerFrame()}`);
		state.stopGen = gen;
		state.stopPromise = new Promise((resolve) => {
			let doneCalled = false;
			const done = () => {
				if (doneCalled) return;
				doneCalled = true;
				clearTimeout(cap);
				if (state.rawGen === gen) {
					state.rawEmitter = null;
					state.rawStop = null;
				}
				listenLog(`stop completed gen=${gen}`);
				resolve();
			};
			// Hard cap only against a truly stuck emitter; fca-nx
			// ends in ~5s worst case (unsubscribe timeout), so 30s
			// keeps the next listen safely behind the real end.
			const cap = setTimeout(() => {
				log.warn("listenMqtt", `[ZK Listen] stop gen=${gen} did not complete in 30s — proceeding (ZK Bot)`);
				done();
			}, 30000);
			if (cap && typeof cap.unref === "function") cap.unref();
			try {
				if (typeof rawEmitter.stopListening === "function") {
					const maybePromise = rawEmitter.stopListening(done);
					if (maybePromise && typeof maybePromise.then === "function")
						maybePromise.then(done, done);
				} else if (typeof rawEmitter.stopListeningAsync === "function") {
					rawEmitter.stopListeningAsync().then(done, done);
				} else if (typeof rawStopFn === "function")
					rawStopFn(done);
				else if (typeof api.stopListenMqtt === "function")
					api.stopListenMqtt(done);
				else done();
			} catch (_) {
				done();
			}
		});
		return state.stopPromise;
	}

	function stopActive(cb) {
		state.stopped = true;
		state.probeHeld = false;
		state.pendingEvents = [];
		clearWatchdog();
		const gen = state.rawGen;
		const promise = enqueue(() => rawStop(gen));
		if (typeof cb === "function") promise.then(() => cb(), () => cb());
		return promise;
	}

	function zkListenMqtt(callback) {
		const emitter = new EventEmitter();
		emitter.stopListening = (cb) => stopActive(cb);
		emitter.stopListeningAsync = () => stopActive();
		if (typeof callback !== "function") {
			callback = (err, event) => {
				if (err) emitter.emit("error", err);
				else emitter.emit("message", event);
			};
		}
		// Probe handover: the verification probe already holds a
		// healthy raw listener — adopt it instead of stop/start.
		if (state.probeHeld && state.rawEmitter && state.healthy && !state.stopped) {
			state.probeHeld = false;
			state.activeCallback = callback;
			state.activeEmitter = emitter;
			listenLog(`adopted probe listener gen=${state.gen}`);
			const buffered = state.pendingEvents;
			state.pendingEvents = [];
			setImmediate(() => {
				if (state.stopped || state.activeCallback !== callback) return;
				callback(null, { type: "zk_listen_healthy", engine: engineName });
				for (const event of buffered) callback(null, event);
			});
			return emitter;
		}
		const gen = ++state.gen;
		state.stopped = false;
		state.healthy = false;
		state.deadNotified = false;
		state.probeHeld = false;
		state.pendingEvents = [];
		state.activeCallback = callback;
		state.activeEmitter = emitter;
		listenLog(`start queued gen=${gen}`);
		enqueue(async () => {
			// Exactly one raw listener at a time: fully end the
			// previous generation before starting this one.
			if (state.rawEmitter && state.rawGen !== gen)
				await rawStop(state.rawGen);
			if (gen !== state.gen || state.stopped) return;
			if (!rawListen) {
				deliver(gen, new Error(`${engineName} listenMqtt is unavailable`), null);
				return;
			}
			try {
				state.rawGen = gen;
				state.rawEmitter = rawListen.call(api, (err, event) => deliver(gen, err, event));
				listenLog(`raw listen started gen=${gen}`);
			} catch (err) {
				deliver(gen, err, null);
				return;
			}
			// fca-nx installs its own api.stopListening during
			// listen; capture it for rawStop, then restore ours.
			if (typeof api.stopListening === "function" && api.stopListening !== emitter.stopListening)
				state.rawStop = api.stopListening;
			api.stopListening = (cb) => stopActive(cb);
			api.stopListeningAsync = () => stopActive();
			if (gen === state.gen && !state.stopped) startWatchdog(gen);
		});
		return emitter;
	}

	api.listenMqtt = zkListenMqtt;
	api.listen = zkListenMqtt;
	api.stopListening = (cb) => stopActive(cb);
	api.stopListeningAsync = () => stopActive();

	api.zkVerifyMessagingSession = function (callback) {
		const promise = new Promise((resolve, reject) => {
			if (state.rawEmitter && state.healthy && !state.stopped) {
				// Already listening healthily: adoptable by the main
				// listen call, no stop/start needed.
				state.probeHeld = true;
				resolve({ seqId: null, engine: engineName, verifiedVia: "mqtt" });
				return;
			}
			let settled = false;
			const finish = (err, value) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (err) {
					// Failed probe: end the raw listener (queued)
					// before rejecting, so recovery re-login never
					// races its teardown.
					stopActive().then(() => reject(err), () => reject(err));
				} else {
					// Success: KEEP the listener alive for the main
					// listen call to adopt (probe handover) — the
					// old stop-then-relisten raced fca-nx's async
					// end and poisoned the real listener.
					state.probeHeld = true;
					resolve(value);
				}
			};
			const timer = setTimeout(() => {
				// v2.8.9: same connected-socket rule at timeout —
				// a live MQTT connection verifies the session even
				// if the ready signal is slow.
				let connected = false;
				try {
					connected = typeof api.isMqttConnected === "function" && api.isMqttConnected() === true;
				} catch (_) { connected = false; }
				if (connected) {
					zkErrors.setSessionState("live", null);
					finish(null, { seqId: null, engine: engineName, verifiedVia: "mqtt-connected" });
					return;
				}
				const err = new Error(`Messaging session verification timed out (${engineName} listener did not become healthy)`);
				err.zkErrorClass = "network";
				err.zkSessionDead = false;
				finish(err);
			}, verifyTimeoutMs);
			if (timer && typeof timer.unref === "function") timer.unref();
			zkListenMqtt((err, event) => {
				if (err) {
					const cls = err.zkErrorClass || zkErrors.classifyError(err).class;
					// v2.8.9: a network-class probe error must never
					// kill a session whose MQTT socket is actually
					// connected (same rule as the listen watchdog):
					// fca-nx knows its own socket state, and a
					// connected client proves the session was
					// accepted. Auth/checkpoint still reject.
					if (cls === "network") {
						let connected = false;
						try {
							connected = typeof api.isMqttConnected === "function" && api.isMqttConnected() === true;
						} catch (_) { connected = false; }
						if (connected) {
							zkErrors.setSessionState("live", null);
							finish(null, { seqId: null, engine: engineName, verifiedVia: "mqtt-connected" });
							return;
						}
					}
					const wrapped = new Error(err.error || err.message || "Session verification failed");
					wrapped.zkErrorClass = cls;
					wrapped.zkSessionDead = cls === "auth" || cls === "checkpoint";
					finish(wrapped);
					return;
				}
				if (event && event.type === "zk_listen_healthy") {
					zkErrors.setSessionState("live", null);
					finish(null, { seqId: null, engine: engineName, verifiedVia: "mqtt" });
				}
			});
		});
		if (typeof callback === "function") {
			promise.then((v) => callback(null, v), (e) => callback(e));
			return undefined;
		}
		return promise;
	};

	api.zkGetEngineState = function () {
		return {
			engine: engineName,
			healthy: state.healthy,
			deadNotified: state.deadNotified,
			listening: Boolean(state.activeEmitter && !state.stopped),
			gen: state.gen,
			rawGen: state.rawGen,
			probeHeld: state.probeHeld,
			rawListening: Boolean(state.rawEmitter)
		};
	};

	return api;
}

// v2.9.39: the legacy engine bypasses adaptApi, so its
// api had no sendAvatarEffect at all and _avt could not
// reach the avatar core there. Attach the shared ZK
// avatar core to the legacy api: uploads/sends adapt
// Buffers to temp-file streams (legacy uploadAttachment
// requires readable streams and an array), native LS is
// unavailable on legacy (lsTask null), so the chain is
// attachment send -> verified text effect, fetch-back
// verified against legacy thread history.
function attachLegacyAvatar(api, deps = {}) {
	if (!api || typeof api !== "object" || typeof api.sendAvatarEffect === "function") return api;
	const log = deps.log || require("npmlog");
	const rawUpload = typeof api.uploadAttachment === "function" ? api.uploadAttachment : null;
	const rawSend = typeof api.sendMessage === "function" ? api.sendMessage : null;
	const rawHistory = typeof api.getThreadHistory === "function" ? api.getThreadHistory : null;

	function isRenderable(a) {
		if (!a || typeof a !== "object") return false;
		if (["animated_image", "photo", "image", "sticker"].includes(String(a.type || ""))) return true;
		if (a.animatedWebpUrl || a.rawWebpImage || a.animatedGifUrl || a.url || a.facebookUrl || a.previewUrl) return true;
		if (typeof a.error === "string" && /attachment type/i.test(a.error)) return true;
		return false;
	}
	async function fetchHistory(threadID) {
		if (!rawHistory) return null;
		try {
			const history = await rawHistory.call(api, String(threadID), 15, null);
			return Array.isArray(history) ? history : null;
		} catch (_) {
			return null;
		}
	}
	async function verifySent(threadID, messageID) {
		if (!messageID) return null;
		const history = await fetchHistory(threadID);
		if (!history) return null;
		const mine = history.find((m) => m && String(m.messageID) === String(messageID));
		if (!mine) return false;
		return (Array.isArray(mine.attachments) ? mine.attachments : []).some(isRenderable);
	}
	async function scanSent(threadID, sinceMs) {
		const history = await fetchHistory(threadID);
		if (!history) return null;
		const botID = typeof api.getCurrentUserID === "function" ? String(api.getCurrentUserID() || "") : "";
		const floor = (Number(sinceMs) || 0) - 5000;
		for (const m of history) {
			if (!m || !m.messageID) continue;
			if (botID && String(m.senderID || "") !== botID) continue;
			const ts = Number(m.timestamp);
			if (Number.isFinite(ts) && ts > 0 && ts < floor) continue;
			if ((Array.isArray(m.attachments) ? m.attachments : []).some(isRenderable))
				return { messageID: String(m.messageID) };
		}
		return null;
	}

	function bufferToTempStream(buffer, filename) {
		const ext = filename && /\.[a-z0-9]{2,5}$/i.test(filename) ? filename.slice(filename.lastIndexOf(".")) : ".webp";
		const filePath = path.join(os.tmpdir(), `zk-legacy-att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
		fs.writeFileSync(filePath, buffer);
		const stream = fs.createReadStream(filePath);
		stream.on("close", () => fs.promises.unlink(filePath).catch(() => {}));
		return stream;
	}

	const legacySender = {
		uploadAttachment: async (attachment) => {
			if (!rawUpload) {
				const err = new Error("uploadAttachment is unavailable on this engine");
				err.zkErrorClass = "network";
				throw err;
			}
			const buffer = attachment && Buffer.isBuffer(attachment.buffer) ? attachment.buffer
				: Buffer.isBuffer(attachment) ? attachment : null;
			if (!buffer) {
				const err = new Error("Legacy avatar upload needs a Buffer attachment");
				err.zkErrorClass = "validation";
				throw err;
			}
			const stream = bufferToTempStream(buffer, attachment && attachment.filename);
			return new Promise((resolve, reject) => {
				try {
					rawUpload.call(api, [stream], (err, data) => (err ? reject(err) : resolve(data)));
				} catch (err) {
					reject(err);
				}
			});
		},
		sendMessage: async (form, threadID, callback, replyToMessage, isSingleUser) => {
			if (!rawSend) {
				const err = new Error("sendMessage is unavailable on this engine");
				err.zkErrorClass = "network";
				throw err;
			}
			const out = { ...(form || {}) };
			if (Buffer.isBuffer(out.attachment)) out.attachment = bufferToTempStream(out.attachment, "zk-avatar.webp");
			return rawSend.call(api, out, threadID, null, replyToMessage, isSingleUser);
		}
	};

	let core = null;
	function getCore() {
		if (!core) {
			const { createAvatarEffect } = require("./zk-fca/avatarEffect");
			core = createAvatarEffect({}, null, null, legacySender, {
				fetchImpl: deps.fetchImpl || null,
				lsTask: null,
				verifySent,
				scanSent,
				getCurrentUserID: () => (typeof api.getCurrentUserID === "function" ? api.getCurrentUserID() : ""),
				getUserInfo: (id) => api.getUserInfo(id),
				log: (line) => { try { log.info("avatarEffect", line); } catch (_) { /* logging must never break a send */ } }
			});
		}
		return core;
	}

	api.sendAvatarEffect = function (effect, threadID, opts, callback) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}
		try {
			log.info("avatarEffect", "[ZK Avatar] route engine=legacy core=shared (ZK Bot)");
		} catch (_) { /* logging must never break a send */ }
		const promise = getCore().sendAvatarEffect(effect, threadID, opts || {});
		if (typeof callback === "function")
			promise.then((v) => callback(null, v), (e) => callback(e));
		return promise;
	};
	api.listAvatarEffects = function () {
		const { listAvatarEffects } = require("./zk-fca/avatarEffect");
		return listAvatarEffects();
	};
	api.zkVerifyAvatarSent = verifySent;
	api.zkScanAvatarSent = scanSent;
	return api;
}

function createEngineLogin(legacyLogin, deps = {}) {
	const env = deps.env || process.env;
	const log = deps.log || require("npmlog");
	const loadNxLogin = typeof deps.loadNxLogin === "function"
		? deps.loadNxLogin
		: () => require("fca-nx");
	const loadZkLogin = typeof deps.loadZkLogin === "function"
		? deps.loadZkLogin
		: () => require("./zk-fca");

	return function engineLogin(credentials, options, callback) {
		if (typeof options === "function") {
			callback = options;
			options = {};
		}
		let returnPromise;
		if (typeof callback !== "function") {
			returnPromise = new Promise((resolve, reject) => {
				callback = (err, api) => (err ? reject(err) : resolve(api));
			});
		}
		const engine = normalizeEngineName(env.ZK_FCA_ENGINE);
		log.info("zkEngine", `FCA engine: ${engine} (ZK_FCA_ENGINE=${env.ZK_FCA_ENGINE || "default"}) (ZK Bot)`);

		const callLegacy = () => {
			// Legacy keeps its own built-in lifecycle; tag the engine
			// name for status reporting without adapting the surface.
			const taggedCallback = (err, api) => {
				if (!err && api && typeof api === "object") {
					api.zkEngine = "legacy";
					// v2.9.39: legacy bypasses adaptApi; attach
					// the avatar surface so _avt reaches the
					// avatar core on this engine too.
					try { attachLegacyAvatar(api, deps); } catch (_) { /* avatar surface is best-effort on legacy */ }
				}
				return callback(err, api);
			};
			const legacyResult = legacyLogin(credentials, options, taggedCallback);
			return returnPromise || legacyResult;
		};
		if (engine === "legacy") return callLegacy();

		const src = credentials && typeof credentials === "object" ? credentials : {};
		const engineCredentials = {};
		if (src.appState != null) engineCredentials.appState = normalizeAppState(src.appState);
		else if (src.Cookie) engineCredentials.Cookie = src.Cookie;
		else if (src.email && src.password) {
			engineCredentials.email = src.email;
			engineCredentials.password = src.password;
		}
		const keyNames = Array.isArray(engineCredentials.appState)
			? engineCredentials.appState.map((c) => c.key).filter(Boolean)
			: [];

		const loginWith = (engineName, loginFn) => {
			log.info("zkEngine", `${engineName} login with appstate keys: ${keyNames.join(", ") || "(none)"} (values not logged) (ZK Bot)`);
			const mappedOptions = engineName === "zk" ? mapZkOptions(options, env) : mapNxOptions(options, env);
			let settled = false;
			const done = (err, api) => {
				if (settled) return;
				settled = true;
				if (err) return callback(classifyEngineLoginError(err));
				try {
					adaptApi(api, deps, engineName);
				} catch (adaptErr) {
					const summary = zkForensics.summarizeError(adaptErr);
					log.error("zkEngine", `${engineName} adapter failed [${summary.errorClass}] ${summary.errorName}: ${summary.errorMessage} (ZK Bot)`);
					return callback(classifyEngineLoginError(adaptErr));
				}
				log.info("zkEngine", `${engineName} login OK — adapter active (ZK Bot)`);
				return callback(null, api);
			};
			try {
				const maybePromise = loginFn(engineCredentials, mappedOptions, done);
				if (maybePromise && typeof maybePromise.then === "function")
					maybePromise.then((api) => done(null, api), (err) => done(err));
			} catch (err) {
				done(err);
			}
			return returnPromise;
		};

		const loadEngine = (engineName, loader) => {
			let mod;
			try {
				mod = loader();
			} catch (loadErr) {
				const summary = zkForensics.summarizeError(loadErr);
				log.error("zkEngine", `${engineName} failed to load [${summary.errorClass}] ${summary.errorName}: ${summary.errorMessage} (ZK Bot)`);
				return null;
			}
			const loginFn = (mod && (mod.login || mod.default)) || mod;
			if (typeof loginFn !== "function") {
				log.error("zkEngine", `${engineName} module has no login function (ZK Bot)`);
				return null;
			}
			return loginFn;
		};

		if (engine === "zk") {
			const zkLogin = loadEngine("zk", loadZkLogin);
			if (zkLogin) return loginWith("zk", zkLogin);
			log.error("zkEngine", "ZK FCA unavailable — falling back to nx engine (ZK Bot)");
		}

		const nxLogin = loadEngine("nx", loadNxLogin);
		if (!nxLogin) {
			log.error("zkEngine", "fca-nx unavailable — falling back to legacy engine (ZK Bot)");
			return callLegacy();
		}
		return loginWith("nx", nxLogin);
	};
}

module.exports = {
	createEngineLogin,
	adaptApi,
	attachLegacyAvatar,
	normalizeEngineName,
	normalizeAppState,
	normalizeGetAppState,
	mapNxOptions,
	mapZkOptions,
	ZK_CANONICAL_UA,
	resolveNxEffect,
	NX_WIRE_IDS,
	resolveZkEffectId,
	stripEffectFields,
	mapListenSignal,
	classifyEngineLoginError,
	classifyNxLoginError: classifyEngineLoginError,
	sessionDeadError,
	// v2.3.7 send reliability (exported for tests)
	isAckTimeout: (err) => /timeout waiting for ack|mqtt sendmessage timed out|ack timeout|mqtt response timeout/i.test(String((err && (err.error || err.message)) || err || ""))
};
