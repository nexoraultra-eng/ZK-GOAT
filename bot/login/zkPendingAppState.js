"use strict";

/**
 * ZK Bot v3.2.1 — one credential login per refresh cycle
 * (by ZK Zihad).
 *
 * Gap found in the 2026-12-21 22:40 +06 audit: the
 * scheduled cookie refresh ran getAppStateFromEmail
 * (credential login #1), persisted the fresh fbstate, then
 * called startBot(appState) — but startBot's first
 * parameter is the loginWithEmail flag, so the truthy
 * array re-entered getAppStateToLogin(true) and ran
 * getAppStateFromEmail AGAIN (credential login #2) in the
 * same cycle. Two password logins per refresh is exactly
 * the login churn the budget exists to prevent.
 *
 * Fix: the refresh hands its appState over through this
 * one-shot slot instead of a startBot argument.
 * getAppStateToLogin consumes the slot before any email
 * path, so one refresh cycle = exactly one credential
 * login, and recordLoginAttemptForBoot budgets it via
 * pendingLoginKind="credential" as before.
 *
 * The slot is single-use: consume() clears it, so a stale
 * appState can never leak into a later boot.
 */

function createPendingAppState() {
	let pending = null;
	return {
		/** Stash a freshly credential-logged-in appState. */
		set(appState) {
			pending = Array.isArray(appState) && appState.length ? appState : null;
			return pending !== null;
		},
		/** Take the stashed appState (clears the slot). */
		consume() {
			const value = pending;
			pending = null;
			return value;
		},
		/** True when an appState is waiting. */
		has() {
			return pending !== null;
		},
		/** Drop any stashed appState. */
		clear() {
			pending = null;
		}
	};
}

// Process-wide slot used by login.js.
const pendingAppState = createPendingAppState();

module.exports = {
	createPendingAppState,
	pendingAppState
};
