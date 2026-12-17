/**
 * ZK Bot — environment bootstrap (by ZK Zihad)
 *
 * Lets hosting platforms (Railway / Render / Docker) configure the bot
 * through environment variables, so no secret ever has to live in the
 * GitHub repo. That makes the repo safe to fork/share as a template.
 *
 * Supported variables:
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
