const { colors } = require('../func/colors.js');
const moment = require("moment-timezone");
// ZK Bot v2.3.3: every log argument passes through the sanitizer so
// raw HTTP error objects (which carry request forms with credentials)
// can never print secrets into hosting logs again.
const { sanitizeForLog, scrubString, registerSecrets } = require("./zkSanitize.js");
const characters = '';
const getCurrentTime = () => colors.gray(moment().tz("Asia/Ho_Chi_Minh").format("HH:mm:ss DD/MM/YYYY"));

function safeMessage(message) {
	if (typeof message === "string") return scrubString(message);
	return sanitizeForLog(message);
}

function logError(prefix, message) {
	if (message === undefined) {
		message = prefix;
		prefix = "ERROR";
	}
	console.log(`${getCurrentTime()} ${colors.redBright(`${characters} ${prefix}:`)}`, safeMessage(message));
	const error = Object.values(arguments).slice(2);
	for (let err of error) {
		console.log(`${getCurrentTime()} ${colors.redBright(`${characters} ${prefix}:`)}`, sanitizeForLog(err));
	}
}

module.exports = {
	err: logError,
	error: logError,
	// ZK Bot: login.js registers the account email/password/2FA secret
	// here so they are scrubbed from every log line.
	setSecrets: registerSecrets,
	warn: function (prefix, message) {
		if (message === undefined) {
			message = prefix;
			prefix = "WARN";
		}
		console.log(`${getCurrentTime()} ${colors.yellowBright(`${characters} ${prefix}:`)}`, safeMessage(message));
	},
	info: function (prefix, message) {
		if (message === undefined) {
			message = prefix;
			prefix = "INFO";
		}
		console.log(`${getCurrentTime()} ${colors.greenBright(`${characters} ${prefix}:`)}`, safeMessage(message));
	},
	success: function (prefix, message) {
		if (message === undefined) {
			message = prefix;
			prefix = "SUCCES";
		}
		console.log(`${getCurrentTime()} ${colors.cyanBright(`${characters} ${prefix}:`)}`, safeMessage(message));
	},
	master: function (prefix, message) {
		if (message === undefined) {
			message = prefix;
			prefix = "MASTER";
		}
		console.log(`${getCurrentTime()} ${colors.hex("#eb6734", `${characters} ${prefix}:`)}`, safeMessage(message));
	},
	dev: (...args) => {
		if (["development", "production"].includes(process.env.NODE_ENV) == false)
			return;
		try {
			throw new Error();
		}
		catch (err) {
			const at = err.stack.split('\n')[2];
			let position = at.slice(at.indexOf(process.cwd()) + process.cwd().length + 1);
			position.endsWith(')') ? position = position.slice(0, -1) : null;
			console.log(`\x1b[36m${position} =>\x1b[0m`, ...args.map((a) => sanitizeForLog(a)));
		}
	}
};
