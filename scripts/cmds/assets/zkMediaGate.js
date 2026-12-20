"use strict";

/**
 * zkMediaGate.js — ZK Bot media dedupe + concurrency gate
 * (by ZK Zihad)
 *
 * v2.9.74 (Ohio live 2026-12-20 13:07-13:22 +06): the
 * user sent `_sing brodyaga funk` repeatedly while the
 * first job was still running; four concurrent jobs ran,
 * the songs arrived bunched late and the last one failed.
 * Heavy media work (sing / video / ytb download / music /
 * tiktok download) now goes through ONE gate:
 *
 *   - Dedupe: an identical request (threadID + senderID +
 *     command + normalized query) while one is already
 *     in flight is skipped silently — ⏳ reaction only, no
 *     second job, no error message.
 *   - Per-user: max 1 heavy job at a time across all
 *     media commands. A different request from a busy
 *     user gets ONE plain reply:
 *     "Wait, previous request is running."
 *   - Global: max 1 heavy job runs at a time; other
 *     users queue FIFO. A waiter older than 60s when its
 *     turn comes is dropped silently (the moment has
 *     passed; a stale song landing minutes later reads
 *     as a bug, which is exactly what the user reported).
 *
 * Search/list flows are NOT gated — only the heavy
 * download/send jobs call runMediaJob.
 */

const MEDIA_QUEUE_WAIT_MS = 60000;
const BUSY_TEXT = "Wait, previous request is running.";

const inFlight = new Map(); // dedupe key -> job
const byUser = new Map(); // senderID -> dedupe key
let runningJob = null;
const waiters = []; // FIFO of jobs waiting for the slot

function normalizeQuery(query) {
  return String(query || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function dedupeKey({ threadID, senderID, command, query }) {
  return [
    String(threadID || ""),
    String(senderID || ""),
    String(command || "").toLowerCase(),
    normalizeQuery(query)
  ].join("|");
}

function gateLog(deps, line) {
  try {
    (deps.log || ((l) => console.log(l)))(`[ZK Media] ${line}`);
  } catch (_) { /* logging must never break a send */ }
}

function reactWaiting(meta, deps) {
  try {
    if (typeof deps.react === "function") {
      const p = deps.react("⏳", meta.event?.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return;
    }
    const api = meta.api;
    if (api && typeof api.setMessageReaction === "function" && meta.event?.messageID) {
      const p = api.setMessageReaction("⏳", meta.event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) { /* reaction is cosmetic */ }
}

// Hand the slot to the next waiter. Waiters older than
// the wait cap are dropped silently (resolved as
// "dropped") and the next waiter is considered.
function pump(deps = {}) {
  if (runningJob) return;
  const now = deps.now || Date.now;
  const waitCapMs = deps.queueWaitMs ?? MEDIA_QUEUE_WAIT_MS;
  while (waiters.length) {
    const job = waiters.shift();
    if (now() - job.enqueuedAt > waitCapMs) {
      gateLog(deps, `queue drop command=${job.command} query="${job.query}" waitedMs=${now() - job.enqueuedAt}`);
      job.resolveTurn("dropped");
      continue;
    }
    runningJob = job;
    job.resolveTurn("run");
    return;
  }
}

/**
 * Run one heavy media job through the gate.
 * meta: { threadID, senderID, command, query, message,
 *         event, api }
 * Returns { status: "ran", result } |
 *         { status: "dedupe" } | { status: "busy" } |
 *         { status: "dropped" }.
 * Errors from fn propagate (status "ran" path only).
 */
async function runMediaJob(meta, fn, deps = {}) {
  const now = deps.now || Date.now;
  const command = String(meta.command || "").toLowerCase();
  const query = normalizeQuery(meta.query);
  const key = dedupeKey({ ...meta, command, query });
  const senderID = String(meta.senderID || "");

  if (inFlight.has(key)) {
    gateLog(deps, `dedupe skip command=${command} query="${query}"`);
    reactWaiting(meta, deps);
    return { status: "dedupe" };
  }
  if (senderID && byUser.has(senderID)) {
    gateLog(deps, `busy reply command=${command} query="${query}"`);
    try {
      if (meta.message && typeof meta.message.reply === "function") {
        await meta.message.reply(BUSY_TEXT);
      }
    } catch (_) { /* busy reply is best-effort */ }
    return { status: "busy" };
  }

  const job = {
    key,
    senderID,
    command,
    query,
    enqueuedAt: now(),
    resolveTurn: null
  };
  inFlight.set(key, job);
  if (senderID) byUser.set(senderID, key);
  try {
    const turn = await new Promise((resolve) => {
      job.resolveTurn = resolve;
      waiters.push(job);
      pump(deps);
    });
    if (turn === "dropped") return { status: "dropped" };
    const result = await fn();
    return { status: "ran", result };
  } finally {
    inFlight.delete(key);
    if (senderID && byUser.get(senderID) === key) byUser.delete(senderID);
    if (runningJob === job) runningJob = null;
    pump(deps);
  }
}

function resetMediaGate() {
  inFlight.clear();
  byUser.clear();
  runningJob = null;
  waiters.length = 0;
}

module.exports = {
  runMediaJob,
  normalizeQuery,
  dedupeKey,
  resetMediaGate,
  MEDIA_QUEUE_WAIT_MS,
  BUSY_TEXT,
  _test: {
    inFlight,
    byUser,
    waiters,
    get runningJob() { return runningJob; },
    reset: resetMediaGate
  }
};
