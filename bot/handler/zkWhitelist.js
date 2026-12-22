"use strict";

/**
 * zkWhitelist.js — ZK Bot whitelist gate (by ZK Zihad)
 *
 * ONE GLOBAL admin switch (like _noprefix; user order
 * 2026-12-22 08:04 +06, replaces the thread-admin pass):
 *   ON  -> everywhere the bot is, ONLY the bot admin
 *          (config.adminBot = role >= 2) can use commands.
 *          Members and thread admins get nothing (no reply,
 *          no reaction).
 *   OFF -> admin + everyone can use the bot (default).
 *
 * Persistence: the existing globalData store (database/
 * controller/globalData.js — JSON/SQLite/Mongo per config),
 * key "zkWhitelist", data { enabled, updatedBy, updatedAt }.
 * The controller loads every row into
 * global.db.allGlobalData at boot, so the gate can read the
 * state synchronously on every event without an async DB
 * round-trip. Writes go through globalData.set (queued +
 * persisted by the controller) and update a module cache so
 * a toggle takes effect immediately.
 */

const KEY = "zkWhitelist";

let cache = null; // boolean | null (null = not read yet)

function readFromDb() {
  const all = global.db && global.db.allGlobalData;
  if (Array.isArray(all)) {
    const row = all.find((u) => u && u.key === KEY);
    if (row) return !!(row.data && row.data.enabled === true);
  }
  return null;
}

/** Current whitelist state (synchronous; safe per-event). */
function isEnabled() {
  const fromDb = readFromDb();
  if (fromDb !== null) {
    cache = fromDb;
    return fromDb;
  }
  return cache === true;
}

/**
 * Gate decision for command dispatch: block when the
 * whitelist is ON and the sender is not the bot admin
 * (role >= 2; thread admins role 1 are blocked too).
 * The state is global — the same in every thread.
 */
function shouldBlock(role) {
  return isEnabled() && !(Number(role) >= 2);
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
  shouldBlock,
  getState,
  setEnabled,
  _test: {
    readFromDb,
    resetCache() { cache = null; }
  }
};
