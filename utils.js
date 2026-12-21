const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const cheerio = require("cheerio");
const https = require("https");
const agent = new https.Agent({
	rejectUnauthorized: false
});
const moment = require("moment-timezone");
const mimeDB = require("mime-db");
const _ = require("lodash");
const { google } = require("googleapis");
const ora = require("ora");
const log = require("./logger/log.js");
const { isHexColor, colors } = require("./func/colors.js");
const Prism = require("./func/prism.js");

const { config } = global.GoatBot;
const { gmailAccount } = config.credentials;
const { clientId, clientSecret, refreshToken, apiKey: googleApiKey } = gmailAccount;
// ZK Bot: Gmail/Google Drive are OPTIONAL. Upstream Goat-Bot-V2 exited here
// when credentials were empty, which made the bot impossible to start on
// hosting (Railway/Render) without a Google OAuth setup. Now the bot runs
// without them; only mail + Drive attachment features stay disabled.
const hasGoogleCredentials = Boolean(clientId && clientSecret && refreshToken);
if (!hasGoogleCredentials) {
	log.warn("CREDENTIALS", "Gmail/Google Drive credentials are not set — mail and Drive features are disabled, bot continues without them. (ZK Bot)");
}

const oauth2ClientForGGDrive = new google.auth.OAuth2(clientId, clientSecret, "https://developers.google.com/oauthplayground");
oauth2ClientForGGDrive.setCredentials({ refresh_token: refreshToken });
const driveApi = google.drive({
	version: 'v3',
	auth: oauth2ClientForGGDrive
});
const word = [
	'A', 'Á', 'À', 'Ả', 'Ã', 'Ạ', 'a', 'á', 'à', 'ả', 'ã', 'ạ',
	'Ă', 'Ắ', 'Ằ', 'Ẳ', 'Ẵ', 'Ặ', 'ă', 'ắ', 'ằ', 'ẳ', 'ẵ', 'ặ',
	'Â', 'Ấ', 'Ầ', 'Ẩ', 'Ẫ', 'Ậ', 'â', 'ấ', 'ầ', 'ẩ', 'ẫ', 'ậ',
	'B', 'b',
	'C', 'c',
	'D', 'Đ', 'd', 'đ',
	'E', 'É', 'È', 'Ẻ', 'Ẽ', 'Ẹ', 'e', 'é', 'è', 'ẻ', 'ẽ', 'ẹ',
	'Ê', 'Ế', 'Ề', 'Ể', 'Ễ', 'Ệ', 'ê', 'ế', 'ề', 'ể', 'ễ', 'ệ',
	'F', 'f',
	'G', 'g',
	'H', 'h',
	'I', 'Í', 'Ì', 'Ỉ', 'Ĩ', 'Ị', 'i', 'í', 'ì', 'ỉ', 'ĩ', 'ị',
	'J', 'j',
	'K', 'k',
	'L', 'l',
	'M', 'm',
	'N', 'n',
	'O', 'Ó', 'Ò', 'Ỏ', 'Õ', 'Ọ', 'o', 'ó', 'ò', 'ỏ', 'õ', 'ọ',
	'Ô', 'Ố', 'Ồ', 'Ổ', 'Ỗ', 'Ộ', 'ô', 'ố', 'ồ', 'ổ', 'ỗ', 'ộ',
	'Ơ', 'Ớ', 'Ờ', 'Ở', 'Ỡ', 'Ợ', 'ơ', 'ớ', 'ờ', 'ở', 'ỡ', 'ợ',
	'P', 'p',
	'Q', 'q',
	'R', 'r',
	'S', 's',
	'T', 't',
	'U', 'Ú', 'Ù', 'Ủ', 'Ũ', 'Ụ', 'u', 'ú', 'ù', 'ủ', 'ũ', 'ụ',
	'Ư', 'Ứ', 'Ừ', 'Ử', 'Ữ', 'Ự', 'ư', 'ứ', 'ừ', 'ử', 'ữ', 'ự',
	'V', 'v',
	'W', 'w',
	'X', 'x',
	'Y', 'Ý', 'Ỳ', 'Ỷ', 'Ỹ', 'Ỵ', 'y', 'ý', 'ỳ', 'ỷ', 'ỹ', 'ỵ',
	'Z', 'z',
	' '
];

const regCheckURL = /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/;

class CustomError extends Error {
	constructor(obj) {
		if (typeof obj === 'string')
			obj = { message: obj };
		if (typeof obj !== 'object' || obj === null)
			throw new TypeError('Object required');
		obj.message ? super(obj.message) : super();
		Object.assign(this, obj);
	}
}

function lengthWhiteSpacesEndLine(text) {
	let length = 0;
	for (let i = text.length - 1; i >= 0; i--) {
		if (text[i] == ' ')
			length++;
		else
			break;
	}
	return length;
}

function lengthWhiteSpacesStartLine(text) {
	let length = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] == ' ')
			length++;
		else
			break;
	}
	return length;
}

function setErrorUptime() {
	// ZK Bot v2.4.0: route through the session-status tracker
	// when login.js installed it (statusAccountBot stays within
	// online/checkpoint/recovery/can't login for monitors).
	if (typeof global.zkSetSessionStatus === "function")
		global.zkSetSessionStatus("can't login", { sessionState: "block-spam", errorClass: "rate-limit" });
	else {
		global.statusAccountBot = 'block spam';
		global.responseUptimeCurrent = global.responseUptimeError;
	}
}

// ZK Bot v2.4.0: human-like reply pacing. A small random delay
// (200-800ms) before command replies keeps the account from
// answering in the same millisecond every time, which reads as
// automation to Facebook's anti-spam systems. Disable with
// config.antiSuspend.humanDelay = false.
let zkAntiSuspend = null;
try {
	zkAntiSuspend = require("./bot/login/zkAntiSuspend.js");
} catch (_) { /* pacing is cosmetic; never block utils load */ }

async function zkHumanDelay() {
	try {
		if (!zkAntiSuspend)
			return;
		const ms = zkAntiSuspend.humanJitterMs(global.GoatBot?.config);
		if (ms > 0)
			await new Promise(resolve => setTimeout(resolve, ms));
	} catch (_) { /* pacing must never break a reply */ }
}

function zkMarkSessionOnline() {
	if (typeof global.zkSetSessionStatus === "function")
		global.zkSetSessionStatus("online");
	else
		global.statusAccountBot = 'good';
}
const defaultStderrClearLine = process.stderr.clearLine;


function convertTime(miliSeconds, replaceSeconds = "s", replaceMinutes = "m", replaceHours = "h", replaceDays = "d", replaceMonths = "M", replaceYears = "y", notShowZero = false) {
	if (typeof replaceSeconds == 'boolean') {
		notShowZero = replaceSeconds;
		replaceSeconds = "s";
	}
	const second = Math.floor(miliSeconds / 1000 % 60);
	const minute = Math.floor(miliSeconds / 1000 / 60 % 60);
	const hour = Math.floor(miliSeconds / 1000 / 60 / 60 % 24);
	const day = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 % 30);
	const month = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 / 30 % 12);
	const year = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 / 30 / 12);
	let formattedDate = '';

	const dateParts = [
		{ value: year, replace: replaceYears },
		{ value: month, replace: replaceMonths },
		{ value: day, replace: replaceDays },
		{ value: hour, replace: replaceHours },
		{ value: minute, replace: replaceMinutes },
		{ value: second, replace: replaceSeconds }
	];

	for (let i = 0; i < dateParts.length; i++) {
		const datePart = dateParts[i];
		if (datePart.value)
			formattedDate += datePart.value + datePart.replace;
		else if (formattedDate != '')
			formattedDate += '00' + datePart.replace;
		else if (i == dateParts.length - 1)
			formattedDate += '0' + datePart.replace;
	}

	if (formattedDate == '')
		formattedDate = '0' + replaceSeconds;

	if (notShowZero)
		formattedDate = formattedDate.replace(/00\w+/g, '');

	return formattedDate;
}

function createOraDots(text) {
	const spin = new ora({
		text: text,
		spinner: {
			interval: 80,
			frames: [
				'⠋', '⠙', '⠹',
				'⠸', '⠼', '⠴',
				'⠦', '⠧', '⠇',
				'⠏'
			]
		}
	});
	spin._start = () => {
		utils.enableStderrClearLine(false);
		spin.start();
	};
	spin._stop = () => {
		utils.enableStderrClearLine(true);
		spin.stop();
	};
	return spin;
}

class TaskQueue {
	constructor(callback) {
		this.queue = [];
		this.running = null;
		this.callback = callback;
	}
	push(task) {
		this.queue.push(task);
		if (this.queue.length == 1)
			this.next();
	}
	next() {
		if (this.queue.length > 0) {
			const task = this.queue[0];
			this.running = task;
			this.callback(task, async (err, result) => {
				this.running = null;
				this.queue.shift();
				this.next();
			});
		}
	}
	length() {
		return this.queue.length;
	}
}

function enableStderrClearLine(isEnable = true) {
	process.stderr.clearLine = isEnable ? defaultStderrClearLine : () => { };
}

function formatNumber(number) {
	const regionCode = global.GoatBot.config.language;
	if (isNaN(number))
		throw new Error('The first argument (number) must be a number');

	number = Number(number);
	return number.toLocaleString(regionCode || "en-US");
}

function getExtFromAttachmentType(type) {
	switch (type) {
		case "photo":
			return 'png';
		case "animated_image":
			return "gif";
		case "video":
			return "mp4";
		case "audio":
			return "mp3";
		default:
			return "txt";
	}
}

function getExtFromMimeType(mimeType = "") {
	return mimeDB[mimeType] ? (mimeDB[mimeType].extensions || [])[0] || "unknow" : "unknow";
}

function getExtFromUrl(url = "") {
	if (!url || typeof url !== "string")
		throw new Error('The first argument (url) must be a string');
	const reg = /(?<=https:\/\/cdn.fbsbx.com\/v\/.*?\/|https:\/\/video.xx.fbcdn.net\/v\/.*?\/|https:\/\/scontent.xx.fbcdn.net\/v\/.*?\/).*?(\/|\?)/g;
	const fileName = url.match(reg)[0].slice(0, -1);
	return fileName.slice(fileName.lastIndexOf(".") + 1);
}

function getPrefix(threadID) {
	if (!threadID || isNaN(threadID))
		throw new Error('The first argument (threadID) must be a number');
	threadID = String(threadID);
	let prefix = global.GoatBot.config.prefix;
	const threadData = global.db.allThreadData.find(t => t.threadID == threadID);
	if (threadData) {
		// v3.1.7: no-prefix is a global admin-only mode
		// (bot/handler/zkNoPrefix.js), not a per-thread empty
		// prefix — a thread prefix is always real; legacy
		// data.noPrefix / "" values fall back to the global.
		prefix = threadData.data.prefix || prefix;
	}
	return prefix;
}

function getTime(timestamps, format) {
	// check if just have timestamps -> format = timestamps
	if (!format && typeof timestamps == 'string') {
		format = timestamps;
		timestamps = undefined;
	}
	// ZK Bot v2.2: fall back to Asia/Dhaka if timeZone is missing/invalid
	// (moment().tz(undefined) returns undefined and crashes callers).
	try {
		return moment(timestamps).tz(config.timeZone || "Asia/Dhaka").format(format);
	} catch (_) {
		return moment(timestamps).format(format);
	}
}

/**
 * @param {any} value
 * @returns {("Null" | "Undefined" | "Boolean" | "Number" | "String" | "Symbol" | "Object" | "Function" | "AsyncFunction" | "Array" | "Date" | "RegExp" | "Error" | "Map" | "Set" | "WeakMap" | "WeakSet" | "Int8Array" | "Uint8Array" | "Uint8ClampedArray" | "Int16Array" | "Uint16Array" | "Int32Array" | "Uint32Array" | "Float32Array" | "Float64Array" | "BigInt" | "BigInt64Array" | "BigUint64Array")}
 */
function getType(value) {
	return Object.prototype.toString.call(value).slice(8, -1);
}

function isNumber(value) {
	return !isNaN(parseFloat(value));
}

function jsonStringifyColor(obj, filter, indent, level) {
	// source: https://www.npmjs.com/package/node-json-color-stringify
	indent = indent || 0;
	level = level || 0;
	let output = '';

	if (typeof obj === 'string')
		output += colors.green(`"${obj}"`);
	else if (typeof obj === 'number' || typeof obj === 'boolean' || obj === null)
		output += colors.yellow(obj);
	else if (obj === undefined)
		output += colors.gray('undefined');
	else if (obj !== undefined && typeof obj !== 'function')
		if (!Array.isArray(obj)) {
			if (Object.keys(obj).length === 0)
				output += '{}';
			else {
				output += colors.gray('{\n');
				Object.keys(obj).forEach(key => {
					let value = obj[key];

					if (filter) {
						if (typeof filter === 'function')
							value = filter(key, value);
						else if (typeof filter === 'object' && filter.length !== undefined)
							if (filter.indexOf(key) < 0)
								return;
					}

					// if (value === undefined)
					// 	return;
					if (!isNaN(key[0]) || key.match(/[^a-zA-Z0-9_]/))
						key = colors.green(JSON.stringify(key));

					output += ' '.repeat(indent + level * indent) + `${key}:${indent ? ' ' : ''}`;
					output += utils.jsonStringifyColor(value, filter, indent, level + 1) + ',\n';
				});

				output = output.replace(/,\n$/, '\n');
				output += ' '.repeat(level * indent) + colors.gray('}');
			}
		}
		else {
			if (obj.length === 0)
				output += '[]';
			else {
				output += colors.gray('[\n');
				obj.forEach(subObj => {
					output += ' '.repeat(indent + level * indent) + utils.jsonStringifyColor(subObj, filter, indent, level + 1) + ',\n';
				});

				output = output.replace(/,\n$/, '\n');
				output += ' '.repeat(level * indent) + colors.gray(']');
			}
		}
	else if (typeof obj === 'function')
		output += colors.green(obj.toString());

	output = output.replace(/,$/gm, colors.gray(','));
	if (indent === 0)
		return output.replace(/\n/g, '');

	return output;
}


function message(api, event) {
	async function sendMessageError(err) {
		if (typeof err === "object" && !err.stack)
			err = utils.removeHomeDir(JSON.stringify(err, null, 2));
		else
			err = utils.removeHomeDir(`${err.name || err.error}: ${err.message}`);
		return await api.sendMessage(utils.getText("utils", "errorOccurred", err), event.threadID, event.messageID);
	}
	// v2.9.93: attachment send failures must REACH the
	// caller. The legacy swallow below turned a thrown
	// media send into `undefined`, which _music read as
	// "sent" (messageID=?) and reacted ✅ with no audio in
	// chat (live 2026-12-20 21:53). Text sends keep the
	// legacy best-effort behavior; a form carrying an
	// attachment (either key spelling) rethrows so media
	// commands run their alternate route / ❌ path.
	const formHasAttachment = (form) => Boolean(
		form && typeof form === "object" && (form.attachment != null || form.attachments != null)
	);
	return {
		send: async (form, callback) => {
			try {
				await zkHumanDelay();
				zkMarkSessionOnline();
				return await api.sendMessage(form, event.threadID, callback);
			}
			catch (err) {
				if (JSON.stringify(err).includes('spam')) {
					setErrorUptime();
					throw err;
				}
				if (formHasAttachment(form)) throw err;
			}
		},
		reply: async (form, callback) => {
			try {
				await zkHumanDelay();
				zkMarkSessionOnline();
				return await api.sendMessage(form, event.threadID, callback, event.messageID);
			}
			catch (err) {
				if (JSON.stringify(err).includes('spam')) {
					setErrorUptime();
					throw err;
				}
				if (formHasAttachment(form)) throw err;
			}
		},
		unsend: async (messageID, callback) => api.__zkUnsendThreadAware
			? await api.unsendMessage(messageID, event.threadID, callback)
			: await api.unsendMessage(messageID, callback),
		reaction: async (emoji, messageID, callback) => {
			try {
				zkMarkSessionOnline();
				return await api.setMessageReaction(emoji, messageID, callback, true);
			}
			catch (err) {
				if (JSON.stringify(err).includes('spam')) {
					setErrorUptime();
					throw err;
				}
			}
		},
		err: async (err) => await sendMessageError(err),
		error: async (err) => await sendMessageError(err)
	};
}

function randomString(max, onlyOnce = false, possible) {
	if (!max || isNaN(max))
		max = 10;
	let text = "";
	possible = possible || "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	for (let i = 0; i < max; i++) {
		let random = Math.floor(Math.random() * possible.length);
		if (onlyOnce) {
			while (text.includes(possible[random]))
				random = Math.floor(Math.random() * possible.length);
		}
		text += possible[random];
	}
	return text;
}

function randomNumber(min, max) {
	if (!max) {
		max = min;
		min = 0;
	}
	if (min == null || min == undefined || isNaN(min))
		throw new Error('The first argument (min) must be a number');
	if (max == null || max == undefined || isNaN(max))
		throw new Error('The second argument (max) must be a number');
	return Math.floor(Math.random() * (max - min + 1)) + min;
}

function removeHomeDir(fullPath) {
	if (!fullPath || typeof fullPath !== "string")
		throw new Error('The first argument (fullPath) must be a string');
	while (fullPath.includes(process.cwd()))
		fullPath = fullPath.replace(process.cwd(), "");
	return fullPath;
}

function splitPage(arr, limit) {
	const allPage = _.chunk(arr, limit);
	return {
		totalPage: allPage.length,
		allPage
	};
}

// ZK Bot v2.2: fetch-first HTTP helpers. Global fetch (Node 18+) works
// reliably behind hosting proxies where axios can fail; axios stays as
// the fallback for very old Node versions.
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

async function zkFetchText(url, options = {}) {
	if (typeof fetch === "function") {
		const res = await fetch(url, { redirect: "follow", ...options, headers: { "User-Agent": ZK_UA, ...(options.headers || {}) } });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	}
	const res = await axios.get(url, { timeout: 30000, headers: { "User-Agent": ZK_UA } });
	return String(res.data);
}

async function zkFetchJson(url, options = {}) {
	if (typeof fetch === "function") {
		const res = await fetch(url, { redirect: "follow", ...options, headers: { "User-Agent": ZK_UA, ...(options.headers || {}) } });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.json();
	}
	const res = await axios.get(url, { timeout: 30000, headers: { "User-Agent": ZK_UA } });
	return res.data;
}

async function zkFetchBuffer(url, options = {}) {
	if (typeof fetch === "function") {
		const res = await fetch(url, { redirect: "follow", ...options, headers: { "User-Agent": ZK_UA, ...(options.headers || {}) } });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return { buffer: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") || "" };
	}
	const res = await axios.get(url, { responseType: "arraybuffer", timeout: 60000, headers: { "User-Agent": ZK_UA } });
	return { buffer: Buffer.from(res.data), contentType: res.headers["content-type"] || "" };
}

async function translateAPI(text, lang) {
	// Primary: Google Translate gtx endpoint (free, no key) with retry.
	// Fallback: MyMemory free API. Both were live-tested in the v2.2 audit;
	// gtx can rate-limit (HTTP 429) shared hosting IPs, hence the fallback.
	let lastErr;
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			const data = await zkFetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(text)}`);
			const translated = data?.[0]?.map(item => item?.[0] || "").join("");
			if (translated) return translated;
			throw new Error("Empty translation");
		}
		catch (err) {
			lastErr = err;
			await new Promise(r => setTimeout(r, 1500));
		}
	}
	try {
		const data = await zkFetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=autodetect|${encodeURIComponent(lang)}`);
		const translated = data?.responseData?.translatedText;
		if (translated && !/MYMEMORY WARNING/i.test(translated)) return translated;
		throw new Error(data?.responseDetails || "MyMemory quota reached");
	}
	catch (err) {
		throw new CustomError(lastErr?.message || err.message || "Translate failed");
	}
}

async function downloadFile(url = "", path = "") {
	if (!url || typeof url !== "string")
		throw new Error(`The first argument (url) must be a string`);
	if (!path || typeof path !== "string")
		throw new Error(`The second argument (path) must be a string`);
	let getFile;
	try {
		getFile = await zkFetchBuffer(url);
	}
	catch (err) {
		throw new CustomError(err.response ? err.response.data : err);
	}
	fs.writeFileSync(path, getFile.buffer);
	return path;
}

async function findUid(link) {
	// ZK Bot v2.2: seomagnifier.com/fbid now answers "Not a valid facebook
	// url" for standard profile links (live-tested), so resolve locally
	// first (profile.php?id=, /people/<name>/<id>, trailing numeric id),
	// then fall back to seomagnifier and profile-page scraping.
	const raw = String(link || "").trim();
	if (/^\d{5,}$/.test(raw)) return raw;
	const localMatch =
		raw.match(/[?&]id=(\d{5,})/) ||
		raw.match(/facebook\.com\/people\/[^/]+\/(\d{5,})/i) ||
		raw.match(/facebook\.com\/(\d{5,})(?:[/?#]|$)/i);
	if (localMatch) return localMatch[1];

	try {
		const body = await zkFetchText('https://seomagnifier.com/fbid', {
			method: "POST",
			headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
			body: new URLSearchParams({ 'facebook': '1', 'sitelink': raw }).toString()
		});
		const id = String(body).trim();
		if (/^\d{5,}$/.test(id)) return id;
	} catch (_) {}

	try {
		const html = await zkFetchText(raw.startsWith("http") ? raw : `https://${raw}`);
		const $ = cheerio.load(html);
		const el = $('meta[property="al:android:url"]').attr('content') || $('meta[property="al:ios:url"]').attr('content');
		const fromMeta = el?.match(/(\d{5,})/)?.[1];
		if (fromMeta) return fromMeta;
		const fromHtml = html.match(/"userID":"(\d{5,})"/)?.[1] || html.match(/profile\.php\?id=(\d{5,})/)?.[1];
		if (fromHtml) return fromHtml;
	} catch (_) {}

	throw new Error('UID not found. Tip: use a profile link with the numeric ID (profile.php?id=...) or @tag the user.');
}

async function getStreamsFromAttachment(attachments) {
	const streams = [];
	for (const attachment of attachments) {
		const url = attachment.url;
		const ext = utils.getExtFromUrl(url);
		const fileName = `${utils.randomString(10)}.${ext}`;
		streams.push({
			pending: zkFetchBuffer(url),
			fileName
		});
	}
	for (let i = 0; i < streams.length; i++) {
		const { buffer } = await streams[i].pending;
		const { Readable } = require("stream");
		const stream = Readable.from(buffer);
		stream.path = streams[i].fileName;
		streams[i] = stream;
	}
	return streams;
}

async function getStreamFromURL(url = "", pathName = "", options = {}) {
	if (!options && typeof pathName === "object") {
		options = pathName;
		pathName = "";
	}
	try {
		if (!url || typeof url !== "string")
			throw new Error(`The first argument (url) must be a string`);
		const { buffer, contentType } = await zkFetchBuffer(url, options.headers ? { headers: options.headers } : {});
		if (!pathName)
			pathName = utils.randomString(10) + (contentType ? '.' + utils.getExtFromMimeType(contentType) : ".noext");
		const { Readable } = require("stream");
		const stream = Readable.from(buffer);
		stream.path = pathName;
		return stream;
	}
	catch (err) {
		throw err;
	}
}

async function translate(text, lang) {
	if (typeof text !== "string")
		throw new Error(`The first argument (text) must be a string`);
	if (!lang)
		lang = 'en';
	if (typeof lang !== "string")
		throw new Error(`The second argument (lang) must be a string`);
	const wordTranslate = [''];
	const wordNoTranslate = [''];
	const wordTransAfter = [];
	let lastPosition = 'wordTranslate';

	if (word.indexOf(text.charAt(0)) == -1)
		wordTranslate.push('');
	else
		wordNoTranslate.splice(0, 1);

	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (word.indexOf(char) !== -1) { // is word
			const lengWordNoTranslate = wordNoTranslate.length - 1;
			if (wordNoTranslate[lengWordNoTranslate] && wordNoTranslate[lengWordNoTranslate].includes('{') && !wordNoTranslate[lengWordNoTranslate].includes('}')) {
				wordNoTranslate[lengWordNoTranslate] += char;
				continue;
			}
			const lengWordTranslate = wordTranslate.length - 1;
			if (lastPosition == 'wordTranslate') {
				wordTranslate[lengWordTranslate] += char;
			}
			else {
				wordTranslate.push(char);
				lastPosition = 'wordTranslate';
			}
		}
		else { // is no word
			const lengWordNoTranslate = wordNoTranslate.length - 1;
			const twoWordLast = wordNoTranslate[lengWordNoTranslate]?.slice(-2) || '';
			if (lastPosition == 'wordNoTranslate') {
				if (twoWordLast == '}}') {
					wordTranslate.push("");
					wordNoTranslate.push(char);
				}
				else
					wordNoTranslate[lengWordNoTranslate] += char;
			}
			else {
				wordNoTranslate.push(char);
				lastPosition = 'wordNoTranslate';
			}
		}
	}

	for (let i = 0; i < wordTranslate.length; i++) {
		const text = wordTranslate[i];
		if (!text.match(/[^\s]+/))
			wordTransAfter.push(text);
		else
			wordTransAfter.push(utils.translateAPI(text, lang));
	}

	let output = '';

	for (let i = 0; i < wordTransAfter.length; i++) {
		let wordTrans = (await wordTransAfter[i]);
		if (wordTrans.trim().length === 0) {
			output += wordTrans;
			if (wordNoTranslate[i] != undefined)
				output += wordNoTranslate[i];
			continue;
		}

		wordTrans = wordTrans.trim();
		const numberStartSpace = lengthWhiteSpacesStartLine(wordTranslate[i]);
		const numberEndSpace = lengthWhiteSpacesEndLine(wordTranslate[i]);

		wordTrans = ' '.repeat(numberStartSpace) + wordTrans.trim() + ' '.repeat(numberEndSpace);

		output += wordTrans;
		if (wordNoTranslate[i] != undefined)
			output += wordNoTranslate[i];
	}
	return output;
}

async function shortenURL(url) {
	// TinyURL api-create verified live in the v2.2 audit (HTTP 200).
	const result = await zkFetchText(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`);
	return result.trim();
}

async function uploadImgbb(file /* stream or image url */) {
	let type = "file";
	try {
		if (!file)
			throw new Error('The first argument (file) must be a stream or a image url');
		if (regCheckURL.test(file) == true)
			type = "url";
		if (
			(type != "url" && (!(typeof file._read === 'function' && typeof file._readableState === 'object')))
			|| (type == "url" && !regCheckURL.test(file))
		)
			throw new Error('The first argument (file) must be a stream or an image URL');

		// ZK Bot v2.2: fetch-first upload (imgbb.com homepage + auth_token
		// extraction live-verified; axios kept as fallback).
		if (typeof fetch === "function") {
			const homeHtml = await zkFetchText('https://imgbb.com');
			const auth_token = homeHtml.match(/auth_token="([^"]+)"/)?.[1];
			if (!auth_token) throw new Error("ImgBB auth token not found");
			const form = new FormData();
			if (type == "url") {
				form.append("source", file);
			}
			else {
				const chunks = [];
				for await (const chunk of file) chunks.push(chunk);
				form.append("source", new Blob([Buffer.concat(chunks)]), "image.png");
			}
			form.append("type", type);
			form.append("action", "upload");
			form.append("timestamp", String(Date.now()));
			form.append("auth_token", auth_token);
			const res = await fetch('https://imgbb.com/json', {
				method: 'POST',
				headers: { "User-Agent": ZK_UA },
				body: form
			});
			if (!res.ok) throw new Error(`ImgBB upload failed (HTTP ${res.status})`);
			return await res.json();
		}

		const res_ = await axios({
			method: 'GET',
			url: 'https://imgbb.com'
		});

		const auth_token = res_.data.match(/auth_token="([^"]+)"/)[1];
		const timestamp = Date.now();

		const res = await axios({
			method: 'POST',
			url: 'https://imgbb.com/json',
			headers: {
				"content-type": "multipart/form-data"
			},
			data: {
				source: file,
				type: type,
				action: 'upload',
				timestamp: timestamp,
				auth_token: auth_token
			}
		});

		return res.data;
		// {
		// 	"status_code": 200,
		// 	"success": {
		// 		"message": "image uploaded",
		// 		"code": 200
		// 	},
		// 	"image": {
		// 		"name": "Banner-Project-Goat-Bot",
		// 		"extension": "png",
		// 		"width": 2560,
		// 		"height": 1440,
		// 		"size": 194460,
		// 		"time": 1688352855,
		// 		"expiration": 0,
		// 		"likes": 0,
		// 		"description": null,
		// 		"original_filename": "Banner Project Goat Bot.png",
		// 		"is_animated": 0,
		// 		"is_360": 0,
		// 		"nsfw": 0,
		// 		"id_encoded": "D1yzzdr",
		// 		"size_formatted": "194.5 KB",
		// 		"filename": "Banner-Project-Goat-Bot.png",
		// 		"url": "https://i.ibb.co/wdXBBtc/Banner-Project-Goat-Bot.png",  // => this is url image
		// 		"url_viewer": "https://ibb.co/D1yzzdr",
		// 		"url_viewer_preview": "https://ibb.co/D1yzzdr",
		// 		"url_viewer_thumb": "https://ibb.co/D1yzzdr",
		// 		"image": {
		// 			"filename": "Banner-Project-Goat-Bot.png",
		// 			"name": "Banner-Project-Goat-Bot",
		// 			"mime": "image/png",
		// 			"extension": "png",
		// 			"url": "https://i.ibb.co/wdXBBtc/Banner-Project-Goat-Bot.png",
		// 			"size": 194460
		// 		},
		// 		"thumb": {
		// 			"filename": "Banner-Project-Goat-Bot.png",
		// 			"name": "Banner-Project-Goat-Bot",
		// 			"mime": "image/png",
		// 			"extension": "png",
		// 			"url": "https://i.ibb.co/D1yzzdr/Banner-Project-Goat-Bot.png"
		// 		},
		// 		"medium": {
		// 			"filename": "Banner-Project-Goat-Bot.png",
		// 			"name": "Banner-Project-Goat-Bot",
		// 			"mime": "image/png",
		// 			"extension": "png",
		// 			"url": "https://i.ibb.co/tHtQQRL/Banner-Project-Goat-Bot.png"
		// 		},
		// 		"display_url": "https://i.ibb.co/tHtQQRL/Banner-Project-Goat-Bot.png",
		// 		"display_width": 2560,
		// 		"display_height": 1440,
		// 		"delete_url": "https://ibb.co/D1yzzdr/<TOKEN>",
		// 		"views_label": "lượt xem",
		// 		"likes_label": "thích",
		// 		"how_long_ago": "mới đây",
		// 		"date_fixed_peer": "2023-07-03 02:54:15",
		// 		"title": "Banner-Project-Goat-Bot",
		// 		"title_truncated": "Banner-Project-Goat-Bot",
		// 		"title_truncated_html": "Banner-Project-Goat-Bot",
		// 		"is_use_loader": false
		// 	},
		// 	"request": {
		// 		"type": "file",
		// 		"action": "upload",
		// 		"timestamp": "1688352853967",
		// 		"auth_token": "a2606b39536a05a81bef15558bb0d61f7253dccb"
		// 	},
		// 	"status_txt": "OK"
		// }
	}
	catch (err) {
		throw new CustomError(err.response ? err.response.data : err);
	}
}

async function uploadZippyshare(stream) {
	// ZK Bot v2.2: api.zippysha.re is dead (connection fails, live-tested).
	// No command calls this helper anymore (rank.js only destructures it),
	// so delegate to ImgBB to keep the export working if ever called.
	const info = await uploadImgbb(stream);
	return {
		data: {
			file: {
				url: {
					full: info?.image?.url_viewer || info?.image?.url,
					download: info?.image?.url
				}
			}
		}
	};
}

const drive = {
	default: driveApi,
	parentID: "",
	async uploadFile(fileName, mimeType, file) {
		if (!hasGoogleCredentials)
			throw new Error("Google Drive is not configured (Gmail credentials empty) — Drive features are disabled in ZK Bot");
		if (!file && typeof fileName === "string") {
			file = mimeType;
			mimeType = undefined;
		}
		let response;
		try {
			response = (await driveApi.files.create({
				resource: {
					name: fileName,
					parents: [this.parentID]
				},
				media: {
					mimeType,
					body: file
				},
				fields: "*"
			})).data;
		}
		catch (err) {
			throw new Error(err.errors ? err.errors.map(e => e.message).join("\n") : (err.message || String(err)));
		}
		await utils.drive.makePublic(response.id);
		return response;
	},

	async deleteFile(id) {
		if (!hasGoogleCredentials)
			return true;
		if (!id || typeof id !== "string")
			throw new Error('The first argument (id) must be a string');
		try {
			await driveApi.files.delete({
				fileId: id
			});
			return true;
		}
		catch (err) {
			throw new Error(err.errors ? err.errors.map(e => e.message).join("\n") : (err.message || String(err)));
		}
	},

	getUrlDownload(id = "") {
		if (!id || typeof id !== "string")
			throw new Error('The first argument (id) must be a string');
		return `https://docs.google.com/uc?id=${id}&export=download&confirm=t${googleApiKey ? `&key=${googleApiKey}` : ''}`;
	},

	async getFile(id, responseType) {
		if (!hasGoogleCredentials)
			throw new Error("Google Drive is not configured (Gmail credentials empty) — Drive features are disabled in ZK Bot");
		if (!id || typeof id !== "string")
			throw new Error('The first argument (id) must be a string');
		if (!responseType)
			responseType = "arraybuffer";
		if (typeof responseType !== "string")
			throw new Error('The second argument (responseType) must be a string');

		const response = await driveApi.files.get({
			fileId: id,
			alt: 'media'
		}, {
			responseType
		});
		const headersResponse = response.headers;
		const fileName = headersResponse["content-disposition"]?.split('filename="')[1]?.split('"')[0] || `${utils.randomString(10)}.${utils.getExtFromMimeType(headersResponse["content-type"])}`;

		if (responseType == "arraybuffer")
			return Buffer.from(response.data);
		else if (responseType == "stream")
			response.data.path = fileName;

		const file = response.data;

		return file;
	},

	async getFileName(id) {
		if (!hasGoogleCredentials)
			throw new Error("Google Drive is not configured (Gmail credentials empty) — Drive features are disabled in ZK Bot");
		if (!id || typeof id !== "string")
			throw new Error('The first argument (id) must be a string');
		const { fileNames: tempFileNames } = global.temp.filesOfGoogleDrive;
		if (tempFileNames[id])
			return tempFileNames[id];
		try {
			const { data: response } = await driveApi.files.get({
				fileId: id,
				fields: "name"
			});
			tempFileNames[id] = response.name;
			return response.name;
		}
		catch (err) {
			throw new Error(err.errors ? err.errors.map(e => e.message).join("\n") : (err.message || String(err)));
		}
	},

	async makePublic(id) {
		if (!hasGoogleCredentials)
			return id;
		if (!id || typeof id !== "string")
			throw new Error('The first argument (id) must be a string');
		try {
			await driveApi.permissions.create({
				fileId: id,
				requestBody: {
					role: 'reader',
					type: 'anyone'
				}
			});
			return id;
		}
		catch (err) {
			const error = new Error(err.errors ? err.errors.map(e => e.message).join("\n") : (err.message || String(err)));
			error.name = 'CAN\'T_MAKE_PUBLIC';
			throw new Error(err.errors ? err.errors.map(e => e.message).join("\n") : (err.message || String(err)));
		}
	},

	async checkAndCreateParentFolder(folderName) {
		if (!hasGoogleCredentials)
			return "";
		if (!folderName || typeof folderName !== "string")
			throw new Error('The first argument (folderName) must be a string');
		let parentID;
		const { data: findParentFolder } = await driveApi.files.list({
			q: `name="${folderName}" and mimeType="application/vnd.google-apps.folder" and trashed=false`,
			fields: '*'
		});
		const parentFolder = findParentFolder.files.find(i => i.ownedByMe);
		if (!parentFolder) {
			const { data } = await driveApi.files.create({
				requestBody: {
					name: folderName,
					mimeType: 'application/vnd.google-apps.folder'
				}
			});
			await driveApi.permissions.create({
				fileId: data.id,
				requestBody: {
					role: 'reader',
					type: 'anyone'
				}
			});
			parentID = data.id;
		}
		else if (!parentFolder.shared) {
			await driveApi.permissions.create({
				fileId: parentFolder.id,
				requestBody: {
					role: 'reader',
					type: 'anyone'
				}
			});
			parentID = parentFolder.data.id;
		}
		else
			parentID = parentFolder.id;
		return parentID;
	}
};

class GoatBotApis {
	constructor(apiKey) {
		this.apiKey = apiKey;
		const url = `https://goatbot.tk/api`;
		this.api = axios.create({
			baseURL: url,
			headers: {
				"x-api-key": apiKey
			}
		});

		// modify axios response
		this.api.interceptors.response.use((response) => {
			return {
				status: response.status,
				statusText: response.statusText,
				responseHeaders: {
					'x-remaining-requests': parseInt(response.headers['x-remaining-requests']),
					'x-free-remaining-requests': parseInt(response.headers['x-free-remaining-requests']),
					'x-used-requests': parseInt(response.headers['x-used-requests'])
				},
				data: response.data
			};
		});

		// modify axios response error
		this.api.interceptors.response.use(undefined, async (error) => {
			let responseDataError;
			const promise = () => new Promise((resolveFunc) => {
				// decode all response data to utf8 (string) if responseType is 
				if (error.response.config.responseType === "arraybuffer") {
					responseDataError = Buffer.from(error.response.data, "binary").toString("utf8");
					resolveFunc();
				}
				else if (error.response.config.responseType === "stream") {
					let data = "";
					error.response.data.on("data", (chunk) => {
						data += chunk;
					});
					error.response.data.on("end", () => {
						responseDataError = data;
						resolveFunc();
					});
				}
				else {
					responseDataError = error.response.data;
					resolveFunc();
				}
			});

			await promise();
			try {
				responseDataError = JSON.parse(responseDataError);
			}
			catch (err) { }
			return Promise.reject({
				status: error.response.status,
				statusText: error.response.statusText,
				responseHeaders: {
					'x-remaining-requests': parseInt(error.response.headers['x-remaining-requests']),
					'x-free-remaining-requests': parseInt(error.response.headers['x-free-remaining-requests']),
					'x-used-requests': parseInt(error.response.headers['x-used-requests'])
				},
				data: responseDataError
			});
		});
	}

	isSetApiKey() {
		return this.apiKey && typeof this.apiKey === "string";
	}

	getApiKey() {
		return this.apiKey;
	}

	async getAccountInfo() {
		const { data } = await this.api.get("/info");
		return data;
	}
}

const utils = {
	CustomError,
	TaskQueue,

	colors,
	convertTime,
	createOraDots,
	defaultStderrClearLine,
	enableStderrClearLine,
	formatNumber,
	getExtFromAttachmentType,
	getExtFromMimeType,
	getExtFromUrl,
	getPrefix,
	getText: require("./languages/makeFuncGetLangs.js"),
	getTime,
	getType,
	isHexColor,
	isNumber,
	jsonStringifyColor,
	loading: require("./logger/loading.js"),
	log,
	logColor: require("./logger/logColor.js"),
	message,
	// ZK Bot v2.4.0 anti-suspension pacing helpers
	zkHumanDelay,
	zkMarkSessionOnline,
	randomString,
	randomNumber,
	removeHomeDir,
	splitPage,
	translateAPI,
	// async functions
	downloadFile,
	findUid,
	getStreamsFromAttachment,
	getStreamFromURL,
	getStreamFromUrl: getStreamFromURL,
	Prism,
	translate,
	shortenURL,
	uploadZippyshare,
	uploadImgbb,
	drive,

	GoatBotApis
};

module.exports = utils;
