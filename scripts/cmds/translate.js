const defaultEmojiTranslate = "🌐";
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const { errorBox } = require("./assets/zkBox.js");

// ZK Bot v2.9.3 (audit fix): every network call is time-boxed so a
// hung socket can never hang the command. Google/MyMemory often
// 429 from datacenter IPs, so failures must fall through fast to
// the Pollinations AI fallback, and every path must reply.
// API re-verify (2026-12-18): Google gtx answered 200 from the VM
// but 429s from datacenter IPs; MyMemory's per-IP free quota was
// exhausted (429); Pollinations' alias routing intermittently
// 400s, so its POST fallback retries once before the GET fallback.
const FETCH_TIMEOUT_MS = 6000;

async function timedFetch(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS, fetchImpl) {
	const fetchFn = fetchImpl || (typeof fetch === "function" ? fetch : null);
	if (!fetchFn) throw new Error("fetch is not available in this Node version");
	const controller = typeof AbortController === "function" ? new AbortController() : null;
	const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
	if (timer && typeof timer.unref === "function") timer.unref();
	try {
		return await fetchFn(url, { ...options, signal: options.signal || controller?.signal });
	} catch (err) {
		if (err?.name === "AbortError") {
			const timeoutErr = new Error(`Translate server response dite deri koreche (timeout ${Math.round(timeoutMs / 1000)}s)`);
			timeoutErr.code = "ZK_TIMEOUT";
			throw timeoutErr;
		}
		throw err;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

module.exports = {
	config: {
		name: "translate",
		aliases: ["trans"],
		version: "1.5",
		author: "NTKhang",
		countDown: 5,
		role: 0,
		description: {
			vi: "Dịch văn bản sang ngôn ngữ mong muốn",
			en: "Translate text to the desired language"
		},
		category: "utility",
		guide: {
			vi: "   {pn} <văn bản>: Dịch văn bản sang ngôn ngữ của box chat bạn hoặc ngôn ngữ mặc định của bot"
				+ "\n   {pn} <văn bản> -> <ISO 639-1>: Dịch văn bản sang ngôn ngữ mong muốn"
				+ "\n   hoặc có thể phản hồi 1 tin nhắn để dịch nội dung của tin nhắn đó"
				+ "\n   Ví dụ:"
				+ "\n    {pn} hello -> vi"
				+ "\n   {pn} -r [on | off]: Bật hoặc tắt chế độ tự động dịch tin nhắn khi có người thả cảm xúc vào tin nhắn"
				+ "\n   {pn} -r set <emoji>: Đặt emoji để dịch tin nhắn trong nhóm chat của bạn",
			en: "   {pn} <text>: Translate text to the language of your chat box or the default language of the bot"
				+ "\n   {pn} <text> -> <ISO 639-1>: Translate text to the desired language"
				+ "\n   or you can reply a message to translate the content of that message"
				+ "\n   Example:"
				+ "\n    {pn} hello -> vi"
				+ "\n   {pn} -r [on | off]: Turn on or off the automatic translation mode when someone reacts to the message"
				+ "\n   {pn} -r set <emoji>: Set the emoji to translate the message in your chat group"
		}
	},

	langs: {
		vi: {
			translateTo: "🌐 Dịch từ %1 sang %2",
			invalidArgument: "❌ Sai cú pháp, vui lòng chọn on hoặc off",
			turnOnTransWhenReaction: `✅ Đã bật tính năng dịch tin nhắn khi thả cảm xúc, thử thả cảm xúc \"${defaultEmojiTranslate}\" vào tin nhắn bắt kỳ để dịch nó (không hỗ trợ tin nhắn của bot)\n Chỉ có thể dịch được những tin nhắn sau khi bật tính năng này`,
			turnOffTransWhenReaction: "✅ Đã tắt tính năng dịch tin nhắn khi thả cảm xúc",
			inputEmoji: "🌀 Hãy thả cảm xúc vào tin nhắn này để đặt emoji đó làm emoji dịch tin nhắn",
			emojiSet: "✅ Đã đặt emoji dịch tin nhắn là %1"

		},
		en: {
			translateTo: "🌐 Translate from %1 to %2",
			invalidArgument: "❌ Invalid argument, please choose on or off",
			turnOnTransWhenReaction: `✅ Turn on translate message when reaction, try to react \"${defaultEmojiTranslate}\" to any message to translate it (not support bot message)\n Only translate message after turn on this feature`,
			turnOffTransWhenReaction: "✅ Turn off translate message when reaction",
			inputEmoji: "🌀 Please react to this message to set that emoji as emoji to translate message",
			emojiSet: "✅ Emoji to translate message is set to %1"
		}
	},

	onStart: async function ({ message, event, args, threadsData, getLang, commandName }) {
		if (["-r", "-react", "-reaction"].includes(args[0])) {
			if (args[1] == "set") {
				return message.reply(getLang("inputEmoji"), (err, info) =>
					global.GoatBot.onReaction.set(info.messageID, {
						type: "setEmoji",
						commandName,
						messageID: info.messageID,
						authorID: event.senderID
					})
				);
			}
			const isEnable = args[1] == "on" ? true : args[1] == "off" ? false : null;
			if (isEnable == null)
				return message.reply(getLang("invalidArgument"));
			await threadsData.set(event.threadID, isEnable, "data.translate.autoTranslateWhenReaction");
			return message.reply(isEnable ? getLang("turnOnTransWhenReaction") : getLang("turnOffTransWhenReaction"));
		}
		const { body = "" } = event;
		let content;
		let langCodeTrans;
		const langOfThread = await threadsData.get(event.threadID, "data.lang") || global.GoatBot.config.language;

		if (event.messageReply) {
			content = event.messageReply.body;
			let lastIndexSeparator = body.lastIndexOf("->");
			if (lastIndexSeparator == -1)
				lastIndexSeparator = body.lastIndexOf("=>");

			if (lastIndexSeparator != -1 && (body.length - lastIndexSeparator == 4 || body.length - lastIndexSeparator == 5))
				langCodeTrans = body.slice(lastIndexSeparator + 2);
			else if ((args[0] || "").match(/\w{2,3}/))
				langCodeTrans = args[0].match(/\w{2,3}/)[0];
			else
				langCodeTrans = langOfThread;
		}
		else {
			content = event.body;
			let lastIndexSeparator = content.lastIndexOf("->");
			if (lastIndexSeparator == -1)
				lastIndexSeparator = content.lastIndexOf("=>");

			if (lastIndexSeparator != -1 && (content.length - lastIndexSeparator == 4 || content.length - lastIndexSeparator == 5)) {
				langCodeTrans = content.slice(lastIndexSeparator + 2);
				content = content.slice(content.indexOf(args[0]), lastIndexSeparator);
			}
			else
				langCodeTrans = langOfThread;
		}

		if (!content || !String(content).trim())
			return message.SyntaxError();
		try {
			await translateAndSendMessage(content, langCodeTrans, message, getLang);
		} catch (_) {
			return message.reply(errorBox("Translate", "Translate korte parlam na. Ektu pore abar try koro."));
		}
	},

	onChat: async ({ event, threadsData }) => {
		if (!await threadsData.get(event.threadID, "data.translate.autoTranslateWhenReaction"))
			return;
		global.GoatBot.onReaction.set(event.messageID, {
			commandName: 'translate',
			messageID: event.messageID,
			body: event.body,
			type: "translate"
		});
	},

	onReaction: async ({ message, Reaction, event, threadsData, getLang }) => {
		switch (Reaction.type) {
			case "setEmoji": {
				if (event.userID != Reaction.authorID)
					return;
				const emoji = event.reaction;
				if (!emoji)
					return;
				await threadsData.set(event.threadID, emoji, "data.translate.emojiTranslate");
				return message.reply(getLang("emojiSet", emoji), () => message.unsend(Reaction.messageID));
			}
			case "translate": {
				const emojiTrans = await threadsData.get(event.threadID, "data.translate.emojiTranslate") || "🌐";
				if (event.reaction == emojiTrans) {
					const langCodeTrans = await threadsData.get(event.threadID, "data.lang") || global.GoatBot.config.language;
					const content = Reaction.body;
					Reaction.delete();
					await translateAndSendMessage(content, langCodeTrans, message, getLang);
				}
			}
		}
	}
};

async function fetchJson(url, deps = {}) {
	const fetchFn = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
	if (fetchFn) {
		const res = await timedFetch(url, { headers: { "User-Agent": ZK_UA } }, deps.timeoutMs ?? FETCH_TIMEOUT_MS, deps.fetchImpl);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.json();
	}
	const axios = require('axios');
	const res = await axios.get(url, { timeout: deps.timeoutMs ?? FETCH_TIMEOUT_MS, headers: { "User-Agent": ZK_UA } });
	return res.data;
}

// v2.9.9 speed: 1-hour cache per text+language (group members
// often translate the same message), and Google + MyMemory race
// in parallel with 6s clocks instead of Google-retry-then-
// MyMemory sequentially.
const TRANSLATE_CACHE_TTL_MS = 60 * 60 * 1000;
const translateCache = new Map();

async function translate(text, langCode, deps = {}) {
	const now = deps.now || Date.now;
	const cacheOn = deps.useCache === true || !deps.fetchImpl;
	const cacheKey = `${langCode}|${String(text || "").trim()}`;
	if (cacheOn) {
		const hit = translateCache.get(cacheKey);
		if (hit && hit.expiresAt > now()) return hit.result;
	}
	const remember = (result) => {
		if (cacheOn) translateCache.set(cacheKey, { result, expiresAt: now() + TRANSLATE_CACHE_TTL_MS });
		return result;
	};

	// ZK Bot v2.2: Google gtx endpoint with browser UA (it can
	// rate-limit shared hosting IPs with HTTP 429), MyMemory as
	// fallback. v2.9.9: both race; first success wins.
	let lastErr;
	const googleTry = async () => {
		const data = await fetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(langCode)}&dt=t&q=${encodeURIComponent(text)}`, deps);
		const translated = data?.[0]?.map(item => item?.[0] || "").join('');
		if (!translated) throw new Error("Empty translation");
		return { text: translated, lang: data[2] || "auto" };
	};
	const myMemoryTry = async () => {
		const data = await fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=autodetect|${encodeURIComponent(langCode)}`, deps);
		const translated = data?.responseData?.translatedText;
		if (translated && !/MYMEMORY WARNING/i.test(translated))
			return { text: translated, lang: "auto" };
		throw new Error("Empty translation");
	};
	const raced = await Promise.allSettled([googleTry(), myMemoryTry()]);
	for (const outcome of raced) {
		if (outcome.status === "fulfilled") return remember(outcome.value);
		lastErr = outcome.reason;
	}
	// Last resort: free AI translation via Pollinations (time-boxed).
	// Live-verified 2026-12-18: the anonymous tier's model-alias
	// routing intermittently answers HTTP 400 "Invalid model or
	// alias" (and HTTP 402 at its 1-reply/45s free limit), then
	// works again minutes later — so POST /openai runs first with
	// one patient retry on those transient replies, and the simple
	// GET endpoint stays as the final fallback.
	const aiPrompt = `Translate the following text to language code "${langCode}". Reply with only the translation, nothing else:\n${text.slice(0, 800)}`;
	const fetchFn = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
	if (!fetchFn)
		throw lastErr || new Error("Translate service busy");
	const aiTimeoutMs = deps.aiTimeoutMs ?? 20000;
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			const res = await timedFetch("https://text.pollinations.ai/openai", {
				method: "POST",
				headers: { "User-Agent": ZK_UA, "Content-Type": "application/json" },
				body: JSON.stringify({ model: "openai-fast", messages: [{ role: "user", content: aiPrompt }] })
			}, aiTimeoutMs, deps.fetchImpl);
			if (res.ok) {
				const data = await res.json().catch(() => null);
				const aiText = String(data?.choices?.[0]?.message?.content || "").trim();
				if (aiText && !/Free limit reached/i.test(aiText))
					return remember({ text: aiText, lang: "auto" });
				throw new Error("Empty AI translation");
			}
			const bodyText = await res.text().catch(() => "");
			const transient = res.status === 400 || res.status === 402 || res.status === 429 || res.status >= 500;
			if (attempt < 2 && transient) {
				await sleepMs(deps.aiRetryDelayMs ?? 4000, deps);
				continue;
			}
			throw new Error(`HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 80)}` : ""}`);
		} catch (err) {
			lastErr = err;
			if (attempt < 2 && err?.code !== "ZK_TIMEOUT") {
				await sleepMs(deps.aiRetryDelayMs ?? 4000, deps);
				continue;
			}
			break;
		}
	}
	const res = await timedFetch(`https://text.pollinations.ai/${encodeURIComponent(aiPrompt)}?model=openai-fast`, { headers: { "User-Agent": ZK_UA } }, aiTimeoutMs, deps.fetchImpl);
	if (res.ok) {
		const aiText = (await res.text()).trim();
		if (aiText && !/Free limit reached/i.test(aiText))
			return remember({ text: aiText, lang: "auto" });
	}
	// API re-verify (2026-12-18): short plain prompts reached the
	// working Pollinations backend while longer instruction prompts
	// hit its broken alias route — one short-prompt GET is the
	// final attempt before the error box.
	const shortPrompt = `Translate to ${langCode}: ${text.slice(0, 500)}`;
	const shortRes = await timedFetch(`https://text.pollinations.ai/${encodeURIComponent(shortPrompt)}?model=openai-fast`, { headers: { "User-Agent": ZK_UA } }, aiTimeoutMs, deps.fetchImpl);
	if (!shortRes.ok) throw lastErr || new Error(`HTTP ${shortRes.status}`);
	const shortText = (await shortRes.text()).trim();
	if (!shortText || /Free limit reached/i.test(shortText))
		throw lastErr || new Error("Translate service busy");
	return remember({ text: shortText, lang: "auto" });
}

function sleepMs(ms, deps = {}) {
	if (typeof deps.sleep === "function") return deps.sleep(ms);
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function translateAndSendMessage(content, langCodeTrans, message, getLang, deps = {}) {
	try {
		const { text, lang } = await translate(String(content || "").trim(), String(langCodeTrans || "en").trim(), deps);
		return message.reply(`${text}\n\n${getLang("translateTo", lang, langCodeTrans)}`);
	} catch (err) {
		const reason = err?.code === "ZK_TIMEOUT"
			? "Translate server response dite deri koreche (timeout). Ektu pore abar try koro."
			: `Translate korte parlam na (${err?.message || err}). Server busy/block koreche hote pare — ektu pore abar try koro.`;
		return message.reply(errorBox("Translate", reason));
	}
}

module.exports._test = { timedFetch, fetchJson, translate, translateAndSendMessage, sleepMs, FETCH_TIMEOUT_MS };