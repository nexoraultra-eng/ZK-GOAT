"use strict";

/**
 * ZK FCA hardening — MQTT reconnect controller (by ZK Zihad)
 *
 * Replaces the old "on error: end() + immediately recurse" behaviour,
 * which could spin in a tight crash/reconnect loop on any transient
 * network problem and hammer Facebook (checkpoint risk).
 *
 * Policy:
 *   - exponential backoff: 2s, 4s, 8s, 16s, 32s, 64s, 120s, 120s (±30% jitter)
 *   - at most ONE pending reconnect timer, ever (schedule() is a no-op
 *     while a timer is already pending)
 *   - after `maxAttempts` consecutive failures — or immediately on an
 *     auth/checkpoint class error — the session is treated as DEAD:
 *     reconnect probes slow to one attempt every `deadDelayMs` (30 min)
 *     and `onDead` fires once per dead episode so the caller can notify
 *     admins a single time instead of spamming
 *   - a successful connect calls reset(): attempts cleared, dead cleared
 *   - stop() (user called stopListening) cancels everything and blocks
 *     further scheduling until resume()
 *
 * Timers and randomness are injectable so the policy is unit-testable
 * with mocks (no real Facebook connection needed).
 */

const DEFAULTS = Object.freeze({
  baseDelayMs: 2000,
  factor: 2,
  maxDelayMs: 120000, // 2 minutes
  jitterRatio: 0.3,
  maxAttempts: 8,
  deadDelayMs: 30 * 60 * 1000 // 30 minutes between session-dead probes
});

function createReconnectController(options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const setTimeoutFn = options.setTimeoutFn || setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
  const random = options.random || Math.random;
  const onSchedule = typeof options.onSchedule === "function" ? options.onSchedule : null;
  const onDead = typeof options.onDead === "function" ? options.onDead : null;

  let attempts = 0; // consecutive failures since last successful connect
  let timer = null; // the single pending reconnect timer (or null)
  let dead = false; // session-dead mode (long-interval probes)
  let deadNotified = false; // onDead already fired for this episode
  let stopped = false; // stopListening() was called
  let lastDelayMs = null;
  let lastErrorClass = null;

  function computeDelay(attempt) {
    const raw = Math.min(opts.maxDelayMs, opts.baseDelayMs * Math.pow(opts.factor, Math.max(0, attempt)));
    const jittered = raw * (1 - opts.jitterRatio + random() * opts.jitterRatio * 2);
    return Math.round(Math.max(0, jittered));
  }

  function enterDead(errorClass) {
    dead = true;
    if (!deadNotified) {
      deadNotified = true;
      if (onDead) {
        try {
          onDead({ errorClass: errorClass || lastErrorClass, attempts });
        } catch (_) {
          // a notification callback must never break reconnect handling
        }
      }
    }
  }

  /**
   * Schedule `fn` to run after the next backoff delay.
   * errorClass: classified error class that caused this failure
   * ("auth"/"checkpoint" jump straight to session-dead probes).
   * Returns { scheduled, delayMs, attempt, dead }.
   */
  function schedule(fn, errorClass) {
    if (stopped) return { scheduled: false, reason: "stopped", delayMs: null, attempt: attempts, dead };
    if (timer !== null) return { scheduled: false, reason: "timer-pending", delayMs: lastDelayMs, attempt: attempts, dead };
    if (typeof fn !== "function") return { scheduled: false, reason: "no-fn", delayMs: null, attempt: attempts, dead };

    lastErrorClass = errorClass || lastErrorClass;
    attempts += 1;

    if (errorClass === "auth" || errorClass === "checkpoint" || attempts > opts.maxAttempts) {
      enterDead(errorClass);
    }

    const delayMs = dead ? opts.deadDelayMs : computeDelay(attempts - 1);
    lastDelayMs = delayMs;

    timer = setTimeoutFn(() => {
      timer = null;
      if (stopped) return;
      try {
        fn();
      } catch (_) {
        // reconnect attempt threw synchronously — treat as another failure
        schedule(fn, lastErrorClass);
      }
    }, delayMs);
    // Do not keep the process alive just for a reconnect probe.
    if (timer && typeof timer.unref === "function") timer.unref();

    if (onSchedule) {
      try {
        onSchedule({ delayMs, attempt: attempts, dead, errorClass: lastErrorClass });
      } catch (_) {}
    }
    return { scheduled: true, delayMs, attempt: attempts, dead };
  }

  function cancel() {
    if (timer !== null) {
      try {
        clearTimeoutFn(timer);
      } catch (_) {}
      timer = null;
    }
  }

  /** Successful connect: clear failure history and leave dead mode. */
  function reset() {
    cancel();
    attempts = 0;
    dead = false;
    deadNotified = false;
    lastDelayMs = null;
    lastErrorClass = null;
  }

  /** stopListening(): no reconnects until resume(). */
  function stop() {
    stopped = true;
    cancel();
  }

  function resume() {
    stopped = false;
  }

  function getState() {
    return {
      attempts,
      dead,
      deadNotified,
      stopped,
      timerPending: timer !== null,
      lastDelayMs,
      lastErrorClass,
      maxAttempts: opts.maxAttempts,
      deadDelayMs: opts.deadDelayMs
    };
  }

  return { schedule, cancel, reset, stop, resume, getState, computeDelay };
}

module.exports = { createReconnectController, RECONNECT_DEFAULTS: DEFAULTS };
