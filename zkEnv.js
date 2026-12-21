/**
 * ZK Bot — environment bootstrap (by ZK Zihad)
 *
 * v3.1.3 fork-ready: NO environment variables are required.
 * A fresh fork runs with only account.txt (bot cookie) and
 * config.json (bot name + prefix + admin UID). Everything
 * below is an OPTIONAL override for hosts that prefer env
 * vars (Railway / Render / Docker) so no secret ever has to
 * live in the GitHub repo.
 *
 * An optional .env file next to this file is loaded first
 * (KEY=VALUE lines; values the host already set always win).
 * Missing .env is fine — boot stays clean with zero env.
 *
 * Supported variables (all optional):
 *   FB_COOKIE     Facebook cookie header string ("c_user=...; xs=...; datr=...")
 *                 or appstate JSON. Written to account.txt at startup.
 *   ADMIN_UID     Your Facebook UID (comma-separated for multiple admins).
 *   BOT_PREFIX    Command prefix, e.g. /
 *   BOT_NAME      Bot nickname, e.g. ZK Bot
 *   BOT_TIMEZONE  e.g. Asia/Dhaka
 *   BOT_UA        Facebook user-agent override. Set it to the exact
 *                 user-agent of the browser the cookie was exported
 *                 from — Facebook is less likely to checkpoint a
 *                 session whose UA suddenly changes.
 *   FB_EMAIL      Bot alt-account email (optional fallback, v2.3.2).
 *   FB_PASSWORD   Bot alt-account password. Set BOTH or neither.
 *                 When the cookie session is refused for messaging,
 *                 the bot logs in with these credentials from the
 *                 host itself to establish a fresh session. Host
 *                 Variables only — never commit them.
 *   GEMINI_API_KEY / OPENAI_API_KEY  read directly by the gpt command.
 *
 * Secrets are never printed to the log.
 */
const fs = require("fs");
const path = require("path");

const root = __dirname;
const accountPath = path.join(root, "account.txt");
const configPath = path.join(root, "config.json");

function log(msg) {
	try { console.log(`[ZK Env] ${msg}`); } catch (e) { /* ignore */ }
}

try {
	// 0) Optional .env file (v3.1.3): load KEY=VALUE lines
	// without overriding values the host already set. This
	// keeps PM2 / plain `node index.js` working with no
	// --env-file flag and no .env file at all.
	try {
		const envPath = path.join(root, ".env");
		if (fs.existsSync(envPath)) {
			for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed || trimmed.startsWith("#")) continue;
				const eq = trimmed.indexOf("=");
				if (eq <= 0) continue;
				const key = trimmed.slice(0, eq).trim();
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
				if (process.env[key] != null && process.env[key] !== "") continue;
				let value = trimmed.slice(eq + 1).trim();
				if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
					value = value.slice(1, -1);
				process.env[key] = value;
			}
		}
	} catch (e) { /* .env is optional — never block startup */ }

	// 1) Facebook cookie / appstate from environment
	const cookie = (process.env.FB_COOKIE || process.env.FB_APPSTATE || "").trim();
	if (cookie) {
		fs.writeFileSync(accountPath, cookie);
		log("FB_COOKIE found — account.txt written from environment (cookie not logged).");
	}

	// 2) Config overrides from environment
	let config = null;
	try { config = JSON.parse(fs.readFileSync(configPath, "utf8")); } catch (e) { config = null; }
	if (config) {
		let changed = false;
		const uids = (process.env.ADMIN_UID || "").split(",").map(s => s.trim()).filter(Boolean);
		if (uids.length) { config.adminBot = uids; changed = true; log(`ADMIN_UID applied (${uids.length} admin).`); }
		if (process.env.BOT_PREFIX) { config.prefix = process.env.BOT_PREFIX; changed = true; log("BOT_PREFIX applied."); }
		if (process.env.BOT_NAME) { config.nickNameBot = process.env.BOT_NAME; changed = true; log("BOT_NAME applied."); }
		if (process.env.BOT_TIMEZONE) { config.timeZone = process.env.BOT_TIMEZONE; changed = true; log("BOT_TIMEZONE applied."); }
		if (process.env.BOT_UA) {
			config.facebookAccount = config.facebookAccount || {};
			config.facebookAccount.userAgent = process.env.BOT_UA;
			changed = true;
			log("BOT_UA applied (Facebook user-agent overridden).");
		}
		// ZK Bot v2.3.2: optional credential-login fallback. Both
		// FB_EMAIL and FB_PASSWORD must be set; values are written to
		// the runtime config only and never logged.
		const fbEmail = (process.env.FB_EMAIL || "").trim();
		const fbPassword = (process.env.FB_PASSWORD || "").trim();
		if (fbEmail && fbPassword) {
			config.facebookAccount = config.facebookAccount || {};
			config.facebookAccount.email = fbEmail;
			config.facebookAccount.password = fbPassword;
			changed = true;
			log("FB_EMAIL/FB_PASSWORD found — credential login fallback enabled (values not logged).");
		}
		else if (fbEmail || fbPassword) {
			log("WARNING: FB_EMAIL and FB_PASSWORD must both be set — only one found, credential login fallback ignored.");
		}
		if (changed) fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
	}

	// 3) Goat.js reads *.dev.json / account.dev.txt when NODE_ENV is
	// "production" or "development" (Docker/Railway set production).
	// Mirror the env-applied files so startup works in every mode.
	if (["production", "development"].includes(process.env.NODE_ENV)) {
		const mirror = (from, to) => {
			try {
				const src = path.join(root, from);
				if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, to));
			} catch (e) { /* ignore */ }
		};
		mirror("config.json", "config.dev.json");
		mirror("configCommands.json", "configCommands.dev.json");
		mirror("account.txt", "account.dev.txt");
		log("Production/development mode: config mirrored for Goat.js (.dev files).");
	}
} catch (err) {
	// Never block bot startup because of env bootstrap.
	log("Env bootstrap skipped due to an error (bot will use files as-is).");
}

module.exports = {};
