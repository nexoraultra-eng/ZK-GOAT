"use strict";

/**
 * ZK Bot v2.3.7 — memory / event-loop watchdog + cache sweeps
 * (by ZK Zihad).
 *
 * Live Render evidence (v2.3.6): restarts every ~5 minutes from
 * health-check timeouts, plus one "Ran out of memory (used over
 * 512MB)" kill. The prime suspects were invisible in the logs, so
 * this watchdog makes them visible and trims what it can:
 *
 *   - Every 60s: one log line with rss/heap/external MB and
 *     event-loop lag (avg/max ms via perf_hooks
 *     monitorEventLoopDelay). A warn line fires past rss 420MB or
 *     lagMax 1000ms so the next incident log names its culprit.
 *   - Sweeps GoatBot.onReply / onReaction: commands register
 *     entries that are only deleted when a reply/reaction actually
 *     arrives — never-answered entries accumulated forever. The
 *     watchdog stamps first-seen times in a side map, deletes
 *     entries older than 30 minutes (reply windows are minutes,
 *     not hours) and caps each map at 1000 entries.
 *   - Caps global.temp.filesOfGoogleDrive caches (arraybuffer /
 *     stream / fileNames) to the newest 20 keys each — Drive file
 *     buffers are the largest objects the bot caches.
 *
 * The timer is unref'd: the watchdog never keeps the process alive
 * on its own. Interval override for tests: ZK_WATCHDOG_MS.
 */

const DEFAULT_INTERVAL_MS = 60000;
const REPLY_TTL_MS = 30 * 60 * 1000;
const REPLY_MAX_ENTRIES = 1000;
const DRIVE_CACHE_MAX = 20;
const RSS_WARN_MB = 420;
const LAG_WARN_MS = 1000;

let zkHeavy = { trimCaches: () => 0 };
try {
	zkHeavy = require("./handler/zkHeavy.js");
} catch (_) { /* memory guard unavailable -> watchdog still logs */ }

const firstSeen = {
	onReply: new Map(),
	onReaction: new Map()
};

function mb(bytes) {
	return Math.round((Number(bytes) || 0) / 1024 / 1024);
}

function formatWatchdogLine({ rss, heapUsed, external, lagAvgMs, lagMaxMs, uptimeSec }) {
	const lagAvg = Number.isFinite(lagAvgMs) ? Math.round(lagAvgMs) : 0;
	const lagMax = Number.isFinite(lagMaxMs) ? Math.round(lagMaxMs) : 0;
	return `rss=${mb(rss)}MB heap=${mb(heapUsed)}MB external=${mb(external)}MB lagAvg=${lagAvg}ms lagMax=${lagMax}ms uptime=${Math.round(Number(uptimeSec) || 0)}s`;
}

/**
 * Delete map entries older than ttlMs (by first-seen stamp) and
 * enforce a hard cap, evicting oldest first-seen first. Returns
 * how many entries were removed. `seen` is mutated to mirror the
 * surviving keys.
 */
function sweepMap(map, seen, now, { ttlMs = REPLY_TTL_MS, maxEntries = REPLY_MAX_ENTRIES } = {}) {
	if (!map || typeof map.keys !== "function") return 0;
	let removed = 0;
	for (const key of [...map.keys()]) {
		if (!seen.has(key)) seen.set(key, now);
		if (now - seen.get(key) > ttlMs) {
			map.delete(key);
			seen.delete(key);
			removed++;
		}
	}
	// Drop stamps for keys the map no longer holds.
	for (const key of [...seen.keys()]) {
		if (!map.has(key)) seen.delete(key);
	}
	if (map.size > maxEntries) {
		const oldestFirst = [...seen.entries()].sort((a, b) => a[1] - b[1]);
		for (const [key] of oldestFirst) {
			if (map.size <= maxEntries) break;
			map.delete(key);
			seen.delete(key);
			removed++;
		}
	}
	return removed;
}

function capObjectCache(obj, maxEntries = DRIVE_CACHE_MAX) {
	if (!obj || typeof obj !== "object") return 0;
	const keys = Object.keys(obj);
	let removed = 0;
	while (keys.length > maxEntries) {
		const key = keys.shift();
		delete obj[key];
		removed++;
	}
	return removed;
}

function sweepCaches(now = Date.now()) {
	let removed = 0;
	try {
		const goat = global.GoatBot;
		if (goat) {
			removed += sweepMap(goat.onReply, firstSeen.onReply, now);
			removed += sweepMap(goat.onReaction, firstSeen.onReaction, now);
		}
		const drive = global.temp && global.temp.filesOfGoogleDrive;
		if (drive) {
			removed += capObjectCache(drive.arraybuffer);
			removed += capObjectCache(drive.stream);
			removed += capObjectCache(drive.fileNames);
		}
	} catch (_) {
		// Sweeping is best-effort housekeeping; never crash the bot.
	}
	return removed;
}


/**
 * v2.9.15 memory guard: past RSS_WARN_MB, drop every
 * registered cache (search results, thumbnails, Drive
 * buffers) before Render's 512MB kill turns into a
 * restart + session re-verify. Returns entries trimmed
 * (0 when under the threshold).
 */
function maybeTrimMemory(rssBytes, log) {
	if (mb(rssBytes) <= RSS_WARN_MB) return 0;
	let trimmed = 0;
	try {
		trimmed = zkHeavy.trimCaches();
		const drive = global.temp && global.temp.filesOfGoogleDrive;
		if (drive) {
			trimmed += capObjectCache(drive.arraybuffer, 0);
			trimmed += capObjectCache(drive.stream, 0);
			trimmed += capObjectCache(drive.fileNames, 0);
		}
	} catch (_) { /* trimming is best-effort */ }
	try {
		(log || console).warn("WATCHDOG", `[ZK Memory] trimmed rss=${mb(rssBytes)}MB caches=${trimmed} (host limit ~512MB)`);
	} catch (_) { /* diagnostics only */ }
	return trimmed;
}

function startWatchdog(options = {}) {
	const log = options.log || { info() {}, warn() {}, err() {} };
	const intervalMs = Number(options.intervalMs)
		|| Number(process.env.ZK_WATCHDOG_MS)
		|| DEFAULT_INTERVAL_MS;

	let histogram = null;
	try {
		const { monitorEventLoopDelay } = require("perf_hooks");
		histogram = monitorEventLoopDelay({ resolution: 20 });
		histogram.enable();
	} catch (_) {
		histogram = null;
	}

	const tick = () => {
		try {
			const mem = process.memoryUsage();
			let lagAvgMs = 0;
			let lagMaxMs = 0;
			if (histogram) {
				lagAvgMs = histogram.mean / 1e6;
				lagMaxMs = histogram.max / 1e6;
				histogram.reset();
			}
			const swept = sweepCaches(Date.now());
			const line = formatWatchdogLine({
				rss: mem.rss,
				heapUsed: mem.heapUsed,
				external: mem.external,
				lagAvgMs,
				lagMaxMs,
				uptimeSec: process.uptime()
			}) + (swept ? ` swept=${swept}` : "");
			log.info("WATCHDOG", line);
			maybeTrimMemory(mem.rss, log);
			if (Number.isFinite(lagMaxMs) && lagMaxMs > LAG_WARN_MS)
				log.warn("WATCHDOG", `Event loop blocked for ${Math.round(lagMaxMs)}ms in the last interval — a synchronous render/encode is the usual culprit`);
		} catch (_) {
			// The watchdog must never take the bot down.
		}
	};

	const timer = setInterval(tick, intervalMs);
	if (typeof timer.unref === "function") timer.unref();
	log.info("WATCHDOG", `Memory/event-loop watchdog on (every ${Math.round(intervalMs / 1000)}s) (ZK Bot)`);

	return {
		stop() {
			clearInterval(timer);
			if (histogram) {
				try { histogram.disable(); } catch (_) { /* already off */ }
			}
		},
		tick
	};
}

module.exports = {
	startWatchdog,
	formatWatchdogLine,
	sweepMap,
	capObjectCache,
	sweepCaches,
	maybeTrimMemory,
	RSS_WARN_MB,
	DEFAULT_INTERVAL_MS,
	REPLY_TTL_MS,
	REPLY_MAX_ENTRIES,
	DRIVE_CACHE_MAX
};
