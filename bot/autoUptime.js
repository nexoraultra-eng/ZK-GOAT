"use strict";

/**
 * ZK Bot v2.3.7 — auto-uptime self-ping (by ZK Zihad).
 *
 * Root-cause fix: the old code created its interval with
 * `setInterval(autoUptime, config.autoUptime.timeInterval)` —
 * setInterval takes MILLISECONDS but timeInterval is documented
 * in SECONDS (180), so the bot pinged its own /uptime every
 * 180ms (~5.5 req/s, forever). Every hit ran the full dashboard
 * middleware chain and, with express-session's
 * saveUninitialized:true, stored a new session in the default
 * MemoryStore — unbounded growth until the 512MB Render host
 * OOM-killed the bot, with health-check timeouts and ~5-minute
 * restart loops along the way (live v2.3.6 evidence).
 *
 * Now: the interval is computed in ms with a 300s floor, the
 * target is the cheap /uptime health endpoint (answered by
 * bot/healthServer.js without dashboard middleware), requests
 * time out at 10s, and status logs fire only on transitions
 * (throttled to at most one per minute).
 */

const axios = require('axios');
const { config } = global.GoatBot;
const { log, getText } = global.utils;

const MIN_INTERVAL_SEC = 300;
const LOG_THROTTLE_MS = 60000;

function computeIntervalMs(cfg) {
	const sec = Number(cfg && cfg.autoUptime ? cfg.autoUptime.timeInterval : NaN);
	const effectiveSec = Number.isFinite(sec) && sec >= MIN_INTERVAL_SEC ? sec : MIN_INTERVAL_SEC;
	return effectiveSec * 1000;
}

module.exports = { computeIntervalMs, MIN_INTERVAL_SEC };

if (global.timeOutUptime != undefined) {
	clearTimeout(global.timeOutUptime);
	clearInterval(global.timeOutUptime);
	global.timeOutUptime = undefined;
}
if (!config.autoUptime.enable)
	return;

const PORT = process.env.PORT || config.dashBoard?.port || (!isNaN(config.serverUptime.port) && config.serverUptime.port) || 3001;

let myUrl = config.autoUptime.url || process.env.RENDER_EXTERNAL_URL || `https://${process.env.REPL_OWNER
	? `${process.env.REPL_SLUG}.${process.env.REPL_OWNER}.repl.co`
	: process.env.API_SERVER_EXTERNAL == "https://api.glitch.com"
		? `${process.env.PROJECT_DOMAIN}.glitch.me`
		: `localhost:${PORT}`}`;
myUrl.includes('localhost') && (myUrl = myUrl.replace('https', 'http'));
myUrl += '/uptime';

let status = 'ok';
let lastLogAt = 0;
function logThrottled(level, message) {
	const now = Date.now();
	if (now - lastLogAt < LOG_THROTTLE_MS)
		return;
	lastLogAt = now;
	log[level]("UPTIME", message);
}

async function autoUptime() {
	try {
		await axios.get(myUrl, { timeout: 10000 });
		if (status != 'ok') {
			status = 'ok';
			logThrottled("info", "Bot is online");
			// Custome notification here
		}
	}
	catch (e) {
		const err = e.response?.data || e;
		if (status != 'ok')
			return;
		status = 'failed';

		if (err.statusAccountBot == "can't login") {
			logThrottled("err", "Can't login account bot");
			// Custome notification here
		}
		else if (err.statusAccountBot == "checkpoint") {
			// ZK Bot v2.4.0: session status now distinguishes a
			// Facebook checkpoint (needs app approval) from a
			// plain re-login recovery.
			logThrottled("err", `Facebook checkpoint on bot account — approve 'This was me' in the app${err.nextRetryAt ? `; next login try ${err.nextRetryAt}` : ""}`);
		}
		else if (err.statusAccountBot == "recovery") {
			logThrottled("warn", `Bot session recovering${err.nextRetryAt ? ` — next login try ${err.nextRetryAt}` : ""}`);
		}
		else if (err.statusAccountBot == "block spam") {
			logThrottled("err", "Your account is blocked");
			// Custome notification here
		}
	}
}

global.timeOutUptime = setInterval(autoUptime, computeIntervalMs(config));
if (typeof global.timeOutUptime.unref === "function")
	global.timeOutUptime.unref();
log.info("AUTO UPTIME", getText("autoUptime", "autoUptimeTurnedOn", myUrl));
