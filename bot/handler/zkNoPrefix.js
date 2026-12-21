"use strict";

/**
 * zkNoPrefix.js — ZK Bot admin no-prefix mode (by ZK Zihad)
 *
 * Bot-wide (global) no-prefix mode:
 *   ON  -> ONLY bot admins (config.adminBot = role 2) may
 *          run commands by bare name, in every thread the
 *          bot is in. Everyone else still needs the prefix.
 *   OFF -> the prefix is required for everyone (default).
 *
 * Persistence: the existing globalData store (database/
 * controller/globalData.js — JSON/SQLite/Mongo per config),
 * key "zkNoPrefix", data { enabled, updatedBy, updatedAt }.
 * The controller loads every row into
 * global.db.allGlobalData at boot, so the dispatcher can
 * read the state synchronously on every event without an
 * async DB round-trip. Writes go through globalData.set
 * (queued + persisted by the controller) and update a
 * module cache so a toggle takes effect immediately.
 *
 * (v3.1.7: replaces the old per-thread data.noPrefix mode,
 * which let every member run bare commands in one thread
 * and made the prefix card print "(no prefix)".)
 */

const KEY = "zkNoPrefix";

let cache = null; // boolean | null (null = not read yet)

function readFromDb() {
  const all = global.db && global.db.allGlobalData;
  if (Array.isArray(all)) {
    const row = all.find((u) => u && u.key === KEY);
    if (row) return !!(row.data && row.data.enabled === true);
  }
  return null;
}

/** Current no-prefix state (synchronous; safe per-event). */
function isEnabled() {
  const fromDb = readFromDb();
  if (fromDb !== null) {
    cache = fromDb;
    return fromDb;
  }
  return cache === true;
}

/**
 * Bare-command permission: only bot admins (role 2) may
 * skip the prefix, and only while the mode is ON.
 */
function canUseBare(role) {
  return isEnabled() && Number(role) >= 2;
}

/** Full state (async; seeds the DB row on first use). */
async function getState(globalData) {
  if (globalData && typeof globalData.get === "function") {
    try {
      const data = await globalData.get(KEY, "data", { enabled: false });
      const enabled = !!(data && data.enabled === true);
      cache = enabled;
      return {
        enabled,
        updatedBy: (data && data.updatedBy) || "",
        updatedAt: (data && data.updatedAt) || null
      };
    } catch (_) { /* fall through to the sync read */ }
  }
  return { enabled: isEnabled(), updatedBy: "", updatedAt: null };
}

/** Persist a new state; returns the stored value. */
async function setEnabled(globalData, enabled, byID) {
  const value = {
    enabled: enabled === true,
    updatedBy: String(byID || ""),
    updatedAt: Date.now()
  };
  cache = value.enabled;
  if (globalData && typeof globalData.get === "function" && typeof globalData.set === "function") {
    // globalData.set requires the key to exist; get() with a
    // default creates it on first use.
    await globalData.get(KEY, "data", { enabled: false });
    await globalData.set(KEY, value, "data");
  }
  return value;
}

module.exports = {
  KEY,
  isEnabled,
  canUseBare,
  getState,
  setEnabled,
  _test: {
    readFromDb,
    resetCache() { cache = null; }
  }
};
