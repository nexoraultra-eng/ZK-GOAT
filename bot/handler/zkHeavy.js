"use strict";

/**
 * zkHeavy.js — ZK Bot heavy-job queue + memory guard
 * (by ZK Zihad)
 *
 * Render free tier gives the bot ~512MB. On 2026-12-18
 * 19:02 +06 the instance exceeded the limit and was
 * auto-restarted (OOM) — every restart is a fresh Facebook
 * session verify, i.e. login churn. Heavy work (collage
 * renders, ffmpeg muxes, video downloads) must therefore
 * never stack:
 *
 *   - runHeavy(label, fn) serializes heavy jobs through
 *     ONE shared queue (max 1 at a time). Jobs log their
 *     start/finish with current RSS so a spike names its
 *     culprit in the Render logs.
 *   - registerCacheTrimmer(name, fn) lets modules expose
 *     droppable caches; trimCaches() clears them all. The
 *     watchdog calls it when RSS passes 420MB and logs
 *     "[ZK Memory] trimmed".
 */

let chain = Promise.resolve();
let activeLabel = null;
let queuedCount = 0;

function rssMB() {
  try {
    return Math.round(process.memoryUsage().rss / 1024 / 1024);
  } catch (_) {
    return 0;
  }
}

function heavyLog(line) {
  try {
    const log = global.utils && global.utils.log;
    if (log && typeof log.info === "function") log.info("ZK Memory", line);
    else console.log(line);
  } catch (_) { /* diagnostics only */ }
}

/**
 * Run one heavy job at a time across the whole bot.
 * Returns fn's result; errors propagate to the caller and
 * never poison the queue.
 */
function runHeavy(label, fn) {
  queuedCount++;
  const run = async () => {
    queuedCount--;
    activeLabel = label;
    const startedAt = Date.now();
    heavyLog(`[ZK Memory] heavy start label=${label} rss=${rssMB()}MB queued=${queuedCount}`);
    try {
      return await fn();
    } finally {
      activeLabel = null;
      heavyLog(`[ZK Memory] heavy done label=${label} rss=${rssMB()}MB ms=${Date.now() - startedAt}`);
    }
  };
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}

const trimmers = [];

function registerCacheTrimmer(name, fn) {
  if (typeof fn !== "function") return;
  if (trimmers.some((t) => t.name === name)) return;
  trimmers.push({ name, fn });
}

/** Drop every registered cache. Returns trimmers run. */
function trimCaches() {
  let ran = 0;
  for (const { fn } of trimmers) {
    try {
      fn();
      ran++;
    } catch (_) { /* trimming is best-effort */ }
  }
  return ran;
}

module.exports = {
  runHeavy,
  registerCacheTrimmer,
  trimCaches,
  rssMB,
  _test: {
    trimmers,
    get activeLabel() { return activeLabel; },
    get queuedCount() { return queuedCount; },
    reset() {
      chain = Promise.resolve();
      activeLabel = null;
      queuedCount = 0;
      trimmers.length = 0;
    }
  }
};
