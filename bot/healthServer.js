"use strict";

/**
 * ZK Bot v2.3.7 — standalone health server (by ZK Zihad).
 *
 * Why this exists (live Render evidence, v2.3.6): the instance was
 * restarted every ~5 minutes — Render's health check on "/" timed
 * out ("dial tcp ... i/o timeout") and one restart was an OOM kill
 * (>512MB). The health path ran the full dashboard stack (eta
 * template render + session/passport/fileUpload middleware), and
 * bot/autoUptime.js self-pinged /uptime every 180 *milliseconds*
 * (setInterval given seconds), each hit creating an express-session
 * in the default MemoryStore. Cheap, early, middleware-free health
 * answers remove the health check from that blast radius:
 *
 *   - This server binds PORT at process start (Goat.js, before the
 *     Facebook login flow), so hosting health checks pass even
 *     while login is still in progress.
 *   - /healthz always answers 200 with a tiny JSON body — process
 *     liveness only, no DB/template/session work, no per-hit log.
 *   - /uptime keeps the bot-status semantics (200 success / 500
 *     when the bot account cannot log in) by delegating to
 *     global.responseUptimeCurrent through a tiny Express-like
 *     shim, still without any dashboard middleware.
 *   - Every other path delegates to the dashboard Express app once
 *     dashboard/app.js attaches it via setDashboardHandler();
 *     before that, "/" answers a plain "starting" line and other
 *     paths a plain 404 — both O(1).
 *
 * socket.io attaches to this same http server (dashboard/app.js
 * passes it through), so dashboard realtime features are unchanged.
 */

const http = require("http");
// v3.2.4: continuous-run start fields for /uptime.
const zkRunStart = require("./login/zkRunStart.js");

let instance = null;

function uptimePayload() {
	// ZK Bot v2.4.0: before login.js installs its status
	// handler the session is by definition not online yet —
	// say so (recovery/starting) instead of a bare success.
	// When the tracker exists, surface its live values.
	const tracker = global.zkSessionStatusTracker;
	if (tracker && typeof tracker.getStatus === "function") {
		const session = tracker.getStatus();
		return {
			status: session.statusAccountBot === "online" ? "success" : "error",
			uptime: process.uptime(),
			unit: "seconds",
			...zkRunStart.runStartFields(),
			...session
		};
	}
	return {
		status: "success",
		uptime: process.uptime(),
		unit: "seconds",
		...zkRunStart.runStartFields(),
		statusAccountBot: "recovery",
		sessionState: "starting",
		errorClass: null,
		nextRetryAt: null,
		retryInSeconds: null,
		credentialPausedUntil: null
	};
}

// Minimal Express-like response shim: login.js's
// responseUptimeSuccess/Error call res.type('json').send(obj) and
// res.status(500).type('json').send(obj). Support exactly that
// surface on a raw http.ServerResponse.
function shimResponse(res) {
	let statusCode = 200;
	const api = {
		status(code) {
			statusCode = Number(code) || 200;
			return api;
		},
		type(t) {
			try {
				res.setHeader("Content-Type", t === "json" ? "application/json; charset=utf-8" : String(t));
			} catch (_) { /* headers already sent */ }
			return api;
		},
		send(body) {
			const payload = body != null && typeof body === "object" ? JSON.stringify(body) : String(body ?? "");
			if (!res.headersSent) res.writeHead(statusCode);
			res.end(payload);
			return api;
		},
		json(body) {
			return api.type("json").send(body);
		}
	};
	return api;
}

function sendJson(res, statusCode, obj) {
	const payload = JSON.stringify(obj);
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(payload),
		"Cache-Control": "no-store"
	});
	res.end(payload);
}

function sendText(res, statusCode, text) {
	res.writeHead(statusCode, {
		"Content-Type": "text/plain; charset=utf-8",
		"Content-Length": Buffer.byteLength(text),
		"Cache-Control": "no-store"
	});
	res.end(text);
}

function pathnameOf(url) {
	try {
		return new URL(url || "/", "http://localhost").pathname;
	} catch (_) {
		return "/";
	}
}

/**
 * Handle one request. Exported for tests; the http server below is
 * a thin wrapper. `state` carries { dashboardHandler }.
 */
function handleHealthRequest(req, res, state) {
	const pathname = pathnameOf(req && req.url);

	if (pathname === "/healthz") {
		// Process liveness only — deliberately independent of
		// Facebook login state so hosting never restart-loops a
		// bot that is merely waiting for a cookie.
		return sendJson(res, 200, { status: "ok", uptime: process.uptime(), unit: "seconds" });
	}

	if (pathname === "/uptime") {
		const handler = global.responseUptimeCurrent;
		if (typeof handler === "function") {
			try {
				return handler(req, shimResponse(res));
			} catch (_) {
				// A broken status handler must never take the
				// health endpoint down with it.
				return sendJson(res, 200, uptimePayload());
			}
		}
		return sendJson(res, 200, uptimePayload());
	}

	if (pathname.startsWith("/raw/")) {
		// v2.9.46: self-hosted raw file links. The raw
		// store core enforces the same allowlist +
		// blocklist as _raw (scripts/, fb-chat-api/ code
		// files only; account/config/session/.env never
		// served). Plain text so Messenger's in-app
		// browser shows the file directly.
		try {
			const rawStore = require("../scripts/cmds/assets/zkRawStore.js");
			const served = rawStore.serveRawFile(pathname.slice("/raw/".length));
			if (served.status !== 200) return sendText(res, 404, "Not Found\n");
			res.writeHead(200, {
				"Content-Type": "text/plain; charset=utf-8",
				"Content-Length": Buffer.byteLength(served.body),
				"Cache-Control": "public, max-age=60"
			});
			return res.end(req.method === "HEAD" ? undefined : served.body);
		} catch (_) {
			return sendText(res, 404, "Not Found\n");
		}
	}

	if (pathname === "/favicon.ico") {
		res.writeHead(204);
		return res.end();
	}

	if (state && typeof state.dashboardHandler === "function") {
		try {
			return state.dashboardHandler(req, res);
		} catch (_) {
			if (!res.headersSent) sendText(res, 500, "Internal Server Error\n");
			return undefined;
		}
	}

	if (pathname === "/" || pathname === "/home") {
		return sendText(res, 200, "ZK Bot is running. Dashboard is starting…\n");
	}
	return sendText(res, 404, "Not Found\n");
}

function startHealthServer(options = {}) {
	if (instance && instance.server) return instance;

	const log = options.log || { info() {}, warn() {}, err() {} };
	const port = options.port != null ? options.port : (process.env.PORT || 3001);
	const state = { dashboardHandler: null };

	const server = http.createServer((req, res) => handleHealthRequest(req, res, state));
	// Short keep-alive: health pollers open many short connections;
	// long-lived idle sockets only hold memory on a 512MB host.
	server.keepAliveTimeout = 5000;
	server.headersTimeout = 10000;
	if ("requestTimeout" in server) server.requestTimeout = 30000;

	instance = {
		server,
		port,
		state,
		setDashboardHandler(handler) {
			state.dashboardHandler = handler;
			log.info("HEALTH", "Dashboard attached to health server (ZK Bot)");
		},
		close(cb) {
			try {
				server.close(() => { if (typeof cb === "function") cb(); });
			} catch (_) {
				if (typeof cb === "function") cb();
			}
		}
	};

	server.on("error", (err) => {
		log.err("HEALTH", `Health server error: ${err && err.message ? err.message : err} (ZK Bot)`);
	});
	server.listen(port, "0.0.0.0", () => {
		log.info("HEALTH", `Health server listening on port ${port} (/healthz, /uptime) (ZK Bot)`);
	});

	return instance;
}

function getHealthServer() {
	return instance;
}

// Test hook: forget the singleton so a fresh server can start.
function _resetForTests() {
	if (instance && instance.server) {
		try { instance.server.close(); } catch (_) { /* already closed */ }
	}
	instance = null;
}

module.exports = {
	startHealthServer,
	getHealthServer,
	handleHealthRequest,
	shimResponse,
	uptimePayload,
	_resetForTests
};
