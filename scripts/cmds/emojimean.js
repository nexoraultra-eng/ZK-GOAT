const cheerio = require("cheerio");
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const { errorBox } = require("./assets/zkBox.js");
const { fireReaction } = require("./assets/zkFca.js");

// ZK Bot v2.9.3 (audit fix): the emojiall scrape is time-boxed
// (10s) so a slow/hung page cannot hang the command, and a small
// local dataset covers common emoji when the scrape fails.
const FETCH_TIMEOUT_MS = 8000;

async function fetchText(url, deps = {}) {
	const fetchFn = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
	if (fetchFn) {
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
		const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
		if (timer && typeof timer.unref === "function") timer.unref();
		try {
			const res = await fetchFn(url, { headers: { "User-Agent": ZK_UA }, signal: controller?.signal });
			if (!res.ok) {
				const err = new Error(`HTTP ${res.status}`);
				err.response = { status: res.status };
				throw err;
			}
			return await res.text();
		} catch (err) {
			if (err?.name === "AbortError") {
				const timeoutErr = new Error(`Emoji server took too long to respond (timeout ${Math.round(timeoutMs / 1000)}s)`);
				timeoutErr.code = "ZK_TIMEOUT";
				throw timeoutErr;
			}
			throw err;
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
	const axios = require("axios");
	const res = await axios.get(url, { timeout: deps.timeoutMs ?? FETCH_TIMEOUT_MS, headers: { "User-Agent": ZK_UA } });
	return String(res.data);
}

// API re-verify (2026-12-18): emojiall.com answered 200 and the
// scrape parse still extracts meanings/images. Canvas.loadImage
// has no deadline of its own, so image loads are time-boxed too.
function loadImageWithTimeout(Canvas, url, ms = 8000) {
	let timer;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => {
			const err = new Error(`Emoji image load timeout (${Math.round(ms / 1000)}s)`);
			err.code = "ZK_TIMEOUT";
			reject(err);
		}, ms);
		if (timer && typeof timer.unref === "function") timer.unref();
	});
	return Promise.race([Canvas.loadImage(url), timeout]).finally(() => clearTimeout(timer));
}

// Local fallback meanings for very common emoji (used only when
// the emojiall scrape fails or times out).
const LOCAL_MEANINGS = {
	"😀": "Grinning face — happy / smiling",
	"😂": "Face with tears of joy — laughing so hard tears come out",
	"🥰": "Smiling face with hearts — love / affection",
	"😍": "Smiling face with heart-eyes — adoring / in love",
	"😎": "Smiling face with sunglasses — cool / stylish",
	"😢": "Crying face — sad / crying",
	"😭": "Loudly crying face — crying hard / emotional",
	"😡": "Enraged face — angry / furious",
	"🔥": "Fire — hot / trending / awesome",
	"❤️": "Red heart — love",
	"❤": "Red heart — love",
	"💔": "Broken heart — heartbroken",
	"👍": "Thumbs up — good / ok / agreement",
	"👎": "Thumbs down — bad / no",
	"🙏": "Folded hands — thank you / prayer / please",
	"🎉": "Party popper — celebration",
	"🤔": "Thinking face — thinking / wondering",
	"😴": "Sleepy face — sleepy / tired",
	"🥺": "Pleading face — please / cute request",
	"💀": "Skull — dying of laughter / 'I'm dead' (slang)",
	"👀": "Eyes — looking / watching",
	"✨": "Sparkles — new / shiny / magic",
	"🌙": "Crescent moon — night / moon",
	"☀️": "Sun — day / sunshine",
	"☀": "Sun — day / sunshine"
};

function lookupLocalMeaning(emoji) {
	const key = String(emoji || "").trim();
	if (LOCAL_MEANINGS[key]) return LOCAL_MEANINGS[key];
	const stripped = key.replace(/️/g, "");
	return LOCAL_MEANINGS[stripped] || null;
}
const Canvas = require("canvas");
const fs = require("fs-extra");
const langsSupported = [
	'sq', 'ar', 'az', 'bn', 'bs', 'bg', 'my', 'zh-hans',
	'zh-hant', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fil',
	'fi', 'fr', 'ka', 'de', 'el', 'he', 'hi', 'hu', 'id',
	'it', 'ja', 'kk', 'ko', 'lv', 'lt', 'ms', 'nb', 'fa',
	'pl', 'pt', 'ro', 'ru', 'sr', 'sk', 'sl', 'es', 'sv',
	'th', 'tr', 'uk', 'vi'
];

module.exports = {
	config: {
		name: "emojimean",
		alias: ["em", "emojimeaning", "emojimean"],
		version: "1.4",
		author: "NTKhang",
		countDown: 5,
		role: 0,
		description: {
			vi: "Tìm nghĩa của emoji",
			en: "Find the meaning of emoji"
		},
		category: "wiki",
		guide: {
			vi: "   {pn} <emoji>: Tìm nghĩa của emoji",
			en: "   {pn} <emoji>: Find the meaning of emoji"
		}
	},

	langs: {
		vi: {
			missingEmoji: "⚠️ Bạn chưa nhập emoji",
			meaningOfEmoji: "📌 Ý nghĩa của emoji %1:\n\n📄 Nghĩa đầu tiên: %2\n\n📑 Nghĩa khác: %3%4\n\n📄 Shortcode: %5\n\n©️ Nguồn: %6\n\n📺 Dưới đây là hình ảnh hiện thị của emoji trên một số nền tảng:",
			meaningOfWikipedia: "\n\n📝 Reaction tin nhắn này để xem nghĩa \"%1\" từ Wikipedia",
			meanOfWikipedia: "📑 Nghĩa của \"%1\" trên Wikipedia:\n%2",
			manyRequest: "⚠️ Hiện tại bot đã gửi quá nhiều yêu cầu, vui lòng thử lại sau",
			notHave: "Không có"
		},
		en: {
			missingEmoji: "⚠️ You have not entered an emoji",
			meaningOfEmoji: "📌 Meaning of emoji %1:\n\n📄 First meaning: %2\n\n📑 More meaning: %3%4\n\n📄 Shortcode: %5\n\n©️ Source: %6\n\n📺 Below are images of the emoji displayed on some platforms:",
			meaningOfWikipedia: "\n\n📝 React to this message to see the meaning \"%1\" from Wikipedia",
			meanOfWikipedia: "📑 Meaning of \"%1\" on Wikipedia:\n%2",
			manyRequest: "⚠️ The bot has sent too many requests, please try again later",
			notHave: "Not have"
		}
	},

	onStart: async function ({ args, message, event, threadsData, getLang, commandName, api }) {
		const emoji = args[0];
		if (!emoji)
			return message.reply(getLang("missingEmoji"));
		const threadData = await threadsData.get(event.threadID);
		let myLang = threadData.data.lang ? threadData.data.lang : global.GoatBot.config.language;
		myLang = langsSupported.includes(myLang) ? myLang : "en";

		let getMeaning;
		try {
			getMeaning = await getEmojiMeaning(emoji, myLang);
		}
		catch (e) {
			if (e.response && e.response.status == 429) {
				let tryNumber = 0;
				while (tryNumber < 3) {
					try {
						getMeaning = await getEmojiMeaning(emoji, myLang);
						break;
					}
					catch (e) {
						tryNumber++;
					}
				}
				if (tryNumber == 3)
					// Media failure = ❌ reaction only, no error text.
					return fireReaction(message, api, event, "❌");
			}
		}
		// ZK Bot v2.2: upstream crashed here when the scrape failed for any
		// non-429 reason (getMeaning stayed undefined). Reply gracefully.
		// v2.9.3: try the local dataset first, else a Banglish error box.
		if (!getMeaning || !getMeaning.meaning) {
			const codePoints = [...emoji].map(ch => "U+" + ch.codePointAt(0).toString(16).toUpperCase()).join(" ");
			const local = lookupLocalMeaning(emoji);
			if (local)
				return message.reply(errorBox("Emoji Meaning", `📌 ${emoji} — ${local}\nCodepoint: ${codePoints}\n\n(Online source is busy right now, so here is the local meaning.)`));
			return fireReaction(message, api, event, "❌");
		}
		if (!getMeaning.images || !getMeaning.images.length) {
			const { meaning, moreMeaning, shortcode, source } = getMeaning;
			return message.reply(getLang("meaningOfEmoji", emoji, meaning, moreMeaning, "", shortcode || getLang("notHave"), source));
		}

		const {
			meaning,
			moreMeaning,
			wikiText,
			meaningOfWikipedia,
			shortcode,
			source
		} = getMeaning;
		let images = getMeaning.images;

		const sizeImage = 190;
		const imageInRow = 5;
		const paddingOfTable = 20;
		const marginImageAndText = 10;
		const marginImage = 20;
		const marginText = 2;
		const fontSize = 30;
		const addWidthImage = 150;

		const font = `${fontSize}px Arial`;
		const _canvas = Canvas.createCanvas(0, 0);
		const _ctx = _canvas.getContext("2d");

		const widthOfOneImage = sizeImage + marginImage * 2 + addWidthImage;
		for (const item of images) {
			const text = wrapped(item.platform, widthOfOneImage, font, _ctx);
			item.text = text;
		}

		const maxRowText = Math.max(...images.map(item => item.text.length));
		const heightForText = maxRowText * fontSize + marginText * 2 + fontSize;

		const heightOfOneImage = sizeImage + marginImageAndText + heightForText + marginImage + marginText;

		const witdhTable = paddingOfTable + imageInRow * widthOfOneImage + paddingOfTable;
		const heightTable = paddingOfTable + Math.ceil(images.length / imageInRow) * heightOfOneImage + paddingOfTable;

		const canvas = Canvas.createCanvas(witdhTable, heightTable);
		const ctx = canvas.getContext("2d");
		ctx.font = font;
		ctx.fillStyle = "#303342";
		ctx.fillRect(0, 0, witdhTable, heightTable);

		images = await Promise.all(images.map(async (el) => {
			let imageLoaded;
			const url = `https://www.emojiall.com/${String(el.url || "").replace(/^\//, "")}`;
			try {
				imageLoaded = await loadImageWithTimeout(Canvas, url);
				// https://www.emojiall.com/en/svg-to-png/openmoji-black/640/1F97A.png
				// https://www.emojiall.com/images/svg/openmoji-black/1F97A.svg
			}
			catch (e) {
				try {
					const splitUrl = url.split("/");
					imageLoaded = await loadImageWithTimeout(Canvas, `https://www.emojiall.com/images/svg/${splitUrl[splitUrl.length - 2]}/${splitUrl[splitUrl.length - 1].replace(".png", ".svg")}`);
				}
				catch (e) {
					imageLoaded = null;
				}
			}
			return {
				...el,
				imageLoaded
			};
		}));
		images = images.filter(item => item.imageLoaded);

		let xStart = paddingOfTable + marginImage;
		let yStart = paddingOfTable + marginImage;

		ctx.fillStyle = "white";
		ctx.textAlign = "center";

		images.forEach(async (el) => {
			const image = el.imageLoaded;
			ctx.fillStyle = "#2c2f3b";
			drawSquareRounded(ctx, xStart - marginImage + marginImage / 2, yStart - marginImage + marginImage / 2, widthOfOneImage - marginImage, heightOfOneImage - marginImage, 30);
			drawLineSquareRounded(ctx, xStart - marginImage + marginImage / 2, yStart - marginImage + marginImage / 2, widthOfOneImage - marginImage, heightOfOneImage - marginImage, 30, "#3f4257", 5);

			ctx.drawImage(image, xStart + addWidthImage / 2, yStart, sizeImage, sizeImage);

			ctx.fillStyle = "white";
			const texts = wrapped(el.platform, widthOfOneImage, ctx.font, ctx);
			for (let i = 0; i < texts.length; i++)
				ctx.fillText(texts[i], xStart + sizeImage / 2 + addWidthImage / 2, yStart + sizeImage + marginImageAndText + 2 + fontSize * (i + 1));

			xStart += sizeImage + marginImage * 2 + addWidthImage;
			if (xStart >= witdhTable - paddingOfTable) {
				xStart = paddingOfTable + marginImage;
				yStart += heightOfOneImage;
			}
		});

		const buffer = canvas.toBuffer("image/png");
		const pahtSave = `${__dirname}/tmp/${Date.now()}.png`;
		await fs.ensureDir(`${__dirname}/tmp`);
		fs.writeFileSync(pahtSave, buffer);
		const imageStream = fs.createReadStream(pahtSave);
		// ZK Bot v2.2: an unhandled ReadStream 'error' event crashes the
		// whole bot process; swallow it (file is removed in the callback).
		imageStream.on("error", () => {});

		return message.reply({
			body: getLang("meaningOfEmoji", emoji, meaning, moreMeaning, wikiText ? getLang("meaningOfWikipedia", wikiText) : "", shortcode || getLang("notHave"), source),
			attachment: imageStream
		}, (err, info) => {
			fs.unlink(pahtSave, () => {});
			if (err || !info?.messageID) {
				fireReaction(message, api, event, "❌");
				return;
			}
			if (wikiText)
				global.GoatBot.onReaction.set(info.messageID, {
					commandName,
					author: event.senderID,
					messageID: info.messageID,
					emoji,
					meaningOfWikipedia
				});
		});
	},

	onReaction: async ({ event, Reaction, message, getLang }) => {
		if (Reaction.author != event.userID)
			return;
		return message.reply(getLang("meanOfWikipedia", Reaction.emoji, Reaction.meaningOfWikipedia));
	},

	_test: {
		fetchText: (...args) => fetchText(...args),
		getEmojiMeaning: (...args) => getEmojiMeaning(...args),
		loadImageWithTimeout,
		lookupLocalMeaning,
		LOCAL_MEANINGS,
		FETCH_TIMEOUT_MS
	}
};

// v2.9.9 speed: per-emoji cache (meanings are static, 24h TTL)
// and the meaning + images pages fetch in parallel.
const EMOJI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const emojiMeaningCache = new Map();

async function getEmojiMeaning(emoji, lang, deps = {}) {
	const now = deps.now || Date.now;
	const cacheOn = deps.useCache === true || !deps.fetchImpl;
	const cacheKey = `${lang}|${emoji}`;
	if (cacheOn) {
		const hit = emojiMeaningCache.get(cacheKey);
		if (hit && hit.expiresAt > now()) return hit.result;
	}
	const url = `https://www.emojiall.com/${lang}/emoji/${encodeURI(emoji)}`;
	const urlImages = `https://www.emojiall.com/${lang}/image/${encodeURI(emoji)}`;

	const [data, dataImages] = await Promise.all([
		fetchText(url, deps),
		fetchText(urlImages, deps).catch(() => "")
	]);

	const $ = cheerio.load(data);

	const getElMeaning = $(".emoji_card_list.pages > div.emoji_card_content.px-4.py-3");
	const meaning = getElMeaning.eq(0).text().trim();
	const moreMeaning = getElMeaning.eq(1).text().trim();

	// get wikipedia
	const getEl1 = $(".emoji_card_list.pages > .emoji_card_list.border_top > .emoji_card_content.pointer");
	const getWikiText = getEl1.text().replace(/\s+/g, " ").trim();
	let wikiText;
	if (getWikiText)
		wikiText = getWikiText.split(':').find(item => item.includes(emoji))?.trim();

	const getEl2 = $(".emoji_card_list.border_top > div.emoji_card_content.border_top.small > div.category_all_list");
	const meaningOfWikipedia = getEl2.text().trim();

	const getEl3 = $("table.table.table-hover.top_no_border").eq(0);
	const getEl4 = getEl3.find("tr").has(`sup > a[href='/${lang}/help-shortcode']`);
	const shortcode = getEl4.text().match(/(:.*:)/)?.[1];

	const $images = cheerio.load(dataImages);
	const getEl5 = $images(".emoji_card_content").find('img[loading="lazy"]');
	const arr = [];

	getEl5.each((i, el) => {
		const content = $images(el).parent().find("p[class='capitalize'] > a[class='text_blue']").eq(1).text().trim();
		const href = $images(el).attr("data-src") || $images(el).attr("src");
		arr.push({
			url: href,
			platform: content
		});
	});

	const result = {
		meaning,
		moreMeaning,
		wikiText: wikiText || null,
		meaningOfWikipedia: meaningOfWikipedia || null,
		shortcode,
		images: arr,
		source: url
	};
	if (cacheOn && (meaning || arr.length))
		emojiMeaningCache.set(cacheKey, { result, expiresAt: now() + EMOJI_CACHE_TTL_MS });
	return result;
}

function wrapped(text, max, font, ctx) {
	const words = text.split(" ");
	const lines = [];
	let line = "";
	ctx.font = font;
	for (let i = 0; i < words.length; i++) {
		const testLine = line + words[i] + " ";
		const metrics = ctx.measureText(testLine);
		const testWidth = metrics.width;
		if (testWidth > max && i > 0) {
			lines.push(line);
			line = words[i] + " ";
		} else {
			line = testLine;
		}
	}
	lines.push(line);
	return lines;
}

function drawSquareRounded(ctx, x, y, w, h, r, color) {
	ctx.save();
	if (w < 2 * r)
		r = w / 2;
	if (h < 2 * r)
		r = h / 2;
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
	ctx.fillStyle = color;
	ctx.fill();
	ctx.restore();
}

function drawLineSquareRounded(ctx, x, y, w, h, r, color, lineWidth) {
	ctx.save();
	if (w < 2 * r)
		r = w / 2;
	if (h < 2 * r)
		r = h / 2;
	ctx.lineWidth = lineWidth;
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
	ctx.strokeStyle = color;
	ctx.stroke();
	ctx.restore();
}
