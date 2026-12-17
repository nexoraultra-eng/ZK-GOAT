"use strict";

/**
 * ZK Bot v2.4.0 — anti-suspension pacing helpers (by ZK Zihad).
 *
 * Live context (2026-12-18): Facebook killed the bot session
 * mid-run (login_blocked, checkpoint on the credential path) after
 * several deploys/logins in one evening from a datacenter IP.
 * Nothing in code can guarantee an account is never suspended —
 * account age/trust and IP reputation dominate — but the bot can
 * stop behaving like a flag trigger:
 *
 *   - replies carry a small random human-like delay instead of
 *     firing in the same millisecond every time
 *   - the scheduled MQTT listener restart runs every 6 hours
 *     instead of hourly (each restart is a fresh getSeqId probe
 *     against Facebook)
 *
 * Config (all optional, defaults in code — config.json does not
 * need editing):
 *   config.antiSuspend.humanDelay     false disables the jitter
 *   config.antiSuspend.mqttRestartMs  explicit MQTT restart
 *                                     interval override (ms)
 */

const HUMAN_JITTER_MIN_MS = 200;
const HUMAN_JITTER_MAX_MS = 800;
const MQTT_RESTART_FLOOR_MS = 6 * 60 * 60 * 1000; // 6 hours
const MQTT_RESTART_MIN_OVERRIDE_MS = 30 * 60 * 1000; // sanity floor for explicit override

function antiSuspendConfig(config) {
	const cfg = config && typeof config === "object" ? config.antiSuspend : null;
	return cfg && typeof cfg === "object" ? cfg : {};
}

/** Human-like reply jitter is ON unless explicitly disabled. */
function isHumanDelayEnabled(config) {
	return antiSuspendConfig(config).humanDelay !== false;
}

/**
 * Random jitter in [200, 800] ms. `randomFn` is injectable for
 * tests; returns 0 when human delay is disabled in config.
 */
function humanJitterMs(config, randomFn) {
	if (!isHumanDelayEnabled(config))
		return 0;
	const rand = typeof randomFn === "function" ? randomFn : Math.random;
	const span = HUMAN_JITTER_MAX_MS - HUMAN_JITTER_MIN_MS;
	const value = HUMAN_JITTER_MIN_MS + Math.floor(rand() * (span + 1));
	return Math.min(HUMAN_JITTER_MAX_MS, Math.max(HUMAN_JITTER_MIN_MS, value));
}

/**
 * Effective scheduled MQTT restart interval.
 *
 * The shipped config carries restartListenMqtt.timeRestart =
 * 3600000 (1h). Hourly stop/start cycles mean an hourly getSeqId
 * probe against Facebook for no benefit — the listener recovers
 * from real disconnects on its own. Like the autoUptime 300s
 * floor (v2.3.7), the legacy value is floored at 6h; an explicit
 * config.antiSuspend.mqttRestartMs override is honoured as-is
 * (with a 30-minute sanity floor).
 *
 * Returns { intervalMs, floored, configuredMs }.
 */
function effectiveMqttRestartMs(config) {
	const cfg = config && typeof config === "object" ? config : {};
	const override = Number(antiSuspendConfig(cfg).mqttRestartMs);
	if (Number.isFinite(override) && override > 0) {
		return {
			intervalMs: Math.max(override, MQTT_RESTART_MIN_OVERRIDE_MS),
			floored: override < MQTT_RESTART_MIN_OVERRIDE_MS,
			configuredMs: override
		};
	}
	const legacy = Number(cfg.restartListenMqtt && cfg.restartListenMqtt.timeRestart);
	const configuredMs = Number.isFinite(legacy) && legacy > 0 ? legacy : null;
	if (configuredMs === null)
		return { intervalMs: MQTT_RESTART_FLOOR_MS, floored: false, configuredMs: null };
	return {
		intervalMs: Math.max(configuredMs, MQTT_RESTART_FLOOR_MS),
		floored: configuredMs < MQTT_RESTART_FLOOR_MS,
		configuredMs
	};
}

module.exports = {
	isHumanDelayEnabled,
	humanJitterMs,
	effectiveMqttRestartMs,
	HUMAN_JITTER_MIN_MS,
	HUMAN_JITTER_MAX_MS,
	MQTT_RESTART_FLOOR_MS,
	MQTT_RESTART_MIN_OVERRIDE_MS
};
