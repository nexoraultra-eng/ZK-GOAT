"use strict";

/**
 * ZK Bot v3.2.1 — single-instance boot lock (by ZK Zihad).
 *
 * Live lesson (2026-12-21 22:33 +06): two deploys three
 * minutes apart overlapped — the old instance was still
 * alive when the new one booted, both presented logins,
 * and the day-old bot account checkpointed. Deploy overlap
 * double-login is exactly the churn the login budget and
 * quiet mode cannot see, because each instance counts
 * only its own attempts.
 *
 * Fix: when the warm-session mirror is configured
 * (ZK_SESSION_GITHUB_TOKEN + ZK_SESSION_KEY), instances
 * coordinate through a lock file in the same private
 * session repo (default "session/instance-lock.json",
 * ZK_SESSION_LOCK_PATH overrides):
 *
 *   - boot writes { instanceId, startedAtMs,
 *     heartbeatAtMs } before its first login attempt;
 *   - if a FRESH lock (< 180s heartbeat age) from ANOTHER
 *     instance exists, boot delays its login until that
 *     heartbeat expires or 120s pass, then takes over —
 *     the old instance is being replaced by the deploy
 *     and its heartbeat stops when it dies;
 *   - the running instance refreshes its heartbeat every
 *     30s and releases the lock on shutdown (released
 *     marker with heartbeatAtMs 0, so the next instance
 *     takes over immediately);
 *   - without the mirror there is no shared store to lock
 *     through: boot keeps the old behaviour and logs a
 *     warning that the guard is inactive.
 *
 * The lock file carries no session material — instance id
 * and timestamps only. All failures are best-effort: a
 * GitHub outage delays boot by at most the takeover
 * budget, never blocks login forever.
 */

const crypto = require("crypto");
const zkRemoteSession = require("./zkRemoteSession.js");

const DEFAULT_LOCK_PATH = "session/instance-lock.json";
// Heartbeat 30s / fresh window 180s: six missed beats
// before another instance may treat this lock as stale,
// so a slow GitHub round-trip or a brief host stall can
// never make a live instance look dead (the old 60s/90s
// pairing left barely one beat of slack).
const LOCK_FRESH_MS = 180 * 1000;
const LOCK_WAIT_MAX_MS = 120 * 1000;
const LOCK_POLL_MS = 10 * 1000;
const HEARTBEAT_MS = 30 * 1000;

function lockPath(env = process.env) {
	return String((env && env.ZK_SESSION_LOCK_PATH) || DEFAULT_LOCK_PATH).trim() || DEFAULT_LOCK_PATH;
}

/**
 * This process's instance id. Render sets
 * RENDER_INSTANCE_ID per instance; fall back to a random
 * id so local/VPS runs still distinguish instances.
 */
function instanceId(env = process.env, randomBytesFn) {
	const fromEnv = String((env && env.RENDER_INSTANCE_ID) || "").trim();
	if (fromEnv)
		return fromEnv.slice(0, 64);
	const rand = typeof randomBytesFn === "function" ? randomBytesFn : crypto.randomBytes;
	return `zk-${rand(8).toString("hex")}`;
}

function parseLock(text) {
	try {
		const parsed = JSON.parse(String(text || ""));
		if (!parsed || typeof parsed !== "object")
			return null;
		const id = typeof parsed.instanceId === "string" && parsed.instanceId ? parsed.instanceId : null;
		const heartbeatAtMs = Number(parsed.heartbeatAtMs);
		if (!id || !Number.isFinite(heartbeatAtMs))
			return null;
		return {
			instanceId: id,
			startedAtMs: Number.isFinite(Number(parsed.startedAtMs)) ? Number(parsed.startedAtMs) : null,
			heartbeatAtMs,
			released: parsed.released === true
		};
	} catch (_) {
		return null;
	}
}

/** A lock blocks takeover only while its heartbeat is fresh. */
function lockIsFresh(lock, nowMs, freshMs = LOCK_FRESH_MS) {
	if (!lock || lock.released)
		return false;
	return nowMs - lock.heartbeatAtMs < freshMs;
}

function serializeLock(lock) {
	return JSON.stringify({
		instanceId: lock.instanceId,
		startedAtMs: lock.startedAtMs,
		heartbeatAtMs: lock.heartbeatAtMs,
		...(lock.released ? { released: true } : {})
	}, null, 2);
}

function defaultSleep(ms) {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		if (timer && typeof timer.unref === "function") timer.unref();
	});
}

/**
 * Acquire the boot lock. Returns
 * { acquired, reason, waitedMs, tookOver, instanceId } —
 * never throws. reason: "acquired" | "took-over" |
 * "no-mirror" | "error:<msg>". On "no-mirror"/"error" the
 * caller proceeds with login (best-effort guard) and logs
 * the warning for "no-mirror".
 */
async function acquireInstanceLock(options = {}) {
	const { cfg, offReason } = zkRemoteSession.resolveConfig(options);
	const myId = options.instanceId || instanceId(options.env, options.randomBytesFn);
	if (!cfg)
		return { acquired: false, reason: "no-mirror", offReason: offReason || "no-token", waitedMs: 0, tookOver: false, instanceId: myId };
	const now = typeof options.now === "function" ? options.now : Date.now;
	const sleep = typeof options.sleep === "function" ? options.sleep : defaultSleep;
	const freshMs = Number.isFinite(options.freshMs) ? options.freshMs : LOCK_FRESH_MS;
	const waitMaxMs = Number.isFinite(options.waitMaxMs) ? options.waitMaxMs : LOCK_WAIT_MAX_MS;
	const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : LOCK_POLL_MS;
	const path = options.lockPath || lockPath(options.env);
	const startedAtMs = now();
	let waitedMs = 0;
	let tookOver = false;
	try {
		for (;;) {
			const existing = await zkRemoteSession.fetchRepoFile(cfg, path, options.fetchFn);
			const lock = existing ? parseLock(existing.text) : null;
			const t = now();
			const blocked = lock && lock.instanceId !== myId && lockIsFresh(lock, t, freshMs);
			if (!blocked) {
				tookOver = Boolean(lock && lock.instanceId !== myId);
				await zkRemoteSession.putRepoFile(
					cfg, path,
					serializeLock({ instanceId: myId, startedAtMs, heartbeatAtMs: t }),
					existing ? existing.sha : null,
					options.fetchFn,
					"zk instance lock acquire"
				);
				return {
					acquired: true,
					reason: tookOver ? "took-over" : "acquired",
					waitedMs, tookOver, instanceId: myId
				};
			}
			if (waitedMs >= waitMaxMs) {
				// The other instance kept heartbeating past the
				// whole budget (a stuck old instance, or a second
				// host running the same cookie). Take over anyway:
				// blocking login forever helps nobody, and the
				// wait already removed the deploy-overlap race.
				await zkRemoteSession.putRepoFile(
					cfg, path,
					serializeLock({ instanceId: myId, startedAtMs, heartbeatAtMs: t }),
					existing ? existing.sha : null,
					options.fetchFn,
					"zk instance lock takeover"
				);
				return { acquired: true, reason: "took-over", waitedMs, tookOver: true, instanceId: myId };
			}
			const step = Math.min(pollMs, waitMaxMs - waitedMs);
			await sleep(step);
			waitedMs += step;
		}
	} catch (err) {
		return {
			acquired: false,
			reason: `error:${String(err && err.message || err).slice(0, 80)}`,
			waitedMs, tookOver, instanceId: myId
		};
	}
}

/**
 * Refresh this instance's heartbeat. Best-effort; returns
 * true when the lock file now carries a fresh heartbeat
 * for this instance. Never throws. If another instance
 * has taken the lock over, this instance does NOT steal
 * it back — it reports false so the caller can log.
 */
async function heartbeatInstanceLock(options = {}) {
	const { cfg } = zkRemoteSession.resolveConfig(options);
	if (!cfg || !options.instanceId)
		return false;
	const now = typeof options.now === "function" ? options.now : Date.now;
	const path = options.lockPath || lockPath(options.env);
	try {
		const existing = await zkRemoteSession.fetchRepoFile(cfg, path, options.fetchFn);
		const lock = existing ? parseLock(existing.text) : null;
		if (lock && lock.instanceId !== options.instanceId && lockIsFresh(lock, now(), options.freshMs))
			return false;
		await zkRemoteSession.putRepoFile(
			cfg, path,
			serializeLock({
				instanceId: options.instanceId,
				startedAtMs: lock && lock.instanceId === options.instanceId ? lock.startedAtMs : now(),
				heartbeatAtMs: now()
			}),
			existing ? existing.sha : null,
			options.fetchFn,
			"zk instance lock heartbeat"
		);
		return true;
	} catch (_) {
		return false;
	}
}

/**
 * Release the lock on shutdown: write a released marker
 * (heartbeat 0) so the next instance takes over at once
 * instead of waiting out the freshness window.
 * Best-effort; never throws.
 */
async function releaseInstanceLock(options = {}) {
	const { cfg } = zkRemoteSession.resolveConfig(options);
	if (!cfg || !options.instanceId)
		return false;
	const path = options.lockPath || lockPath(options.env);
	try {
		const existing = await zkRemoteSession.fetchRepoFile(cfg, path, options.fetchFn);
		const lock = existing ? parseLock(existing.text) : null;
		if (lock && lock.instanceId !== options.instanceId)
			return false; // someone else owns it now — leave it
		await zkRemoteSession.putRepoFile(
			cfg, path,
			serializeLock({
				instanceId: options.instanceId,
				startedAtMs: lock ? lock.startedAtMs : null,
				heartbeatAtMs: 0,
				released: true
			}),
			existing ? existing.sha : null,
			options.fetchFn,
			"zk instance lock release"
		);
		return true;
	} catch (_) {
		return false;
	}
}

/**
 * Start the heartbeat loop. Returns a stop function.
 * Timers are unref'd and injectable for tests. Ticks are
 * single-flight: a heartbeat still in flight (slow GitHub
 * round-trip) makes later ticks skip instead of stacking
 * concurrent lock writes that can land out of order.
 */
function startLockHeartbeat(options = {}) {
	const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs > 0
		? options.intervalMs
		: HEARTBEAT_MS;
	const setIntervalFn = options.setIntervalFn || setInterval;
	const clearIntervalFn = options.clearIntervalFn || clearInterval;
	const onLost = typeof options.onLost === "function" ? options.onLost : null;
	const onHeartbeat = typeof options.onHeartbeat === "function" ? options.onHeartbeat : null;
	let lost = false;
	let heartbeatInFlight = false;
	const timer = setIntervalFn(() => {
		if (heartbeatInFlight)
			return;
		heartbeatInFlight = true;
		heartbeatInstanceLock(options)
			.then((ok) => {
				// v3.2.5: lets login.js refresh the mirror
				// heartbeat (manual-restart detection).
				if (ok && onHeartbeat) {
					try { onHeartbeat(); } catch (_) { /* never disturb the session */ }
				}
				if (!ok && !lost) {
					lost = true;
					if (onLost) onLost();
				}
			})
			.catch(() => { /* heartbeat must never disturb the session */ })
			.finally(() => { heartbeatInFlight = false; });
	}, intervalMs);
	if (timer && typeof timer.unref === "function") timer.unref();
	return function stopLockHeartbeat() {
		try { clearIntervalFn(timer); } catch (_) { /* best-effort */ }
	};
}

module.exports = {
	acquireInstanceLock,
	heartbeatInstanceLock,
	releaseInstanceLock,
	startLockHeartbeat,
	instanceId,
	lockPath,
	parseLock,
	lockIsFresh,
	DEFAULT_LOCK_PATH,
	LOCK_FRESH_MS,
	LOCK_WAIT_MAX_MS,
	LOCK_POLL_MS,
	HEARTBEAT_MS
};
