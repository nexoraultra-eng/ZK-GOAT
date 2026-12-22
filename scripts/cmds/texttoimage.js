const { httpPostJson, httpGetBuffer, fireReaction } = require("./assets/zkFca.js");
const fs = require("fs-extra");
const path = require("path");

/**
 * TextToImage — ZK Bot v2.2 (by ZK Zihad)
 * Upstream used the GoatBot API (goatbot.tk) with a paid-style apikey;
 * that host is dead (TLS handshake never completes — live-tested in the
 * v2.2 audit). Now uses Pollinations image generation (free, no key),
 * with OpenAI DALL-E first when OPENAI_API_KEY is set.
 */

const OPENAI_KEY = process.env.OPENAI_API_KEY || "";

// API re-verify (2026-12-18): Pollinations image answered 200
// JPEG. The zkFca fetch path has no socket timeout, so both the
// OpenAI call and the image download are deadline-wrapped — a
// hung socket must never hang the command.
function withTimeout(promise, ms, label = "Image server") {
	let timer;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => {
			const err = new Error(`${label} server took too long to respond (timeout ${Math.round(ms / 1000)}s)`);
			err.code = "ZK_TIMEOUT";
			reject(err);
		}, ms);
		if (timer && typeof timer.unref === "function") timer.unref();
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function generateImage(prompt, deps = {}) {
	const postJson = deps.httpPostJson || httpPostJson;
	const getBuffer = deps.httpGetBuffer || httpGetBuffer;
	const openaiKey = deps.openaiKey ?? OPENAI_KEY;
	if (openaiKey) {
		try {
			const data = await withTimeout(postJson(
				"https://api.openai.com/v1/images/generations",
				{ model: "dall-e-3", prompt, n: 1, size: "1024x1024" },
				{ Authorization: `Bearer ${openaiKey}` },
				{ timeoutMs: deps.postTimeoutMs ?? 60000 }
			), deps.postTimeoutMs ?? 60000, "OpenAI image");
			return await withTimeout(getBuffer(data.data[0].url, { timeoutMs: deps.bufferTimeoutMs ?? 20000 }), deps.bufferTimeoutMs ?? 20000, "Image download");
		} catch (_) {
			// fall through to the free provider
		}
	}
	const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true`;
	// Generation legitimately takes tens of seconds; 60s cap
	// (was 90s) still leaves the free provider room to finish.
	return await withTimeout(getBuffer(url, { timeoutMs: deps.bufferTimeoutMs ?? 60000 }), deps.bufferTimeoutMs ?? 60000, "Image generation");
}

module.exports = {
	config: {
		name: "texttoimage",
		aliases: ["midjourney", "openjourney", "text2image"],
		version: "2.2",
		author: "ZK Zihad (based on NTKhang)",
		countDown: 5,
		role: 0,
		description: {
			vi: "Tạo ảnh từ văn bản của bạn",
			en: "Create image from your text (free, no API key needed)"
		},
		category: "info",
		guide: {
			vi: "   {pn} <prompt>: tạo ảnh từ văn bản của bạn"
				+ "\n    Ví dụ: {pn} a gta style house, 4k, hyper detailed, cinematic lighting",
			en: "   {pn} <prompt>: create image from your text"
				+ "\n    Example: {pn} a gta style house, 4k, hyper detailed, cinematic lighting"
		}
	},

	langs: {
		vi: {
			syntaxError: "⚠️ Vui lòng nhập prompt",
			error: "❗ Đã có lỗi xảy ra, vui lòng thử lại sau:\n%1",
			serverError: "❗ Server đang quá tải, vui lòng thử lại sau"
		},
		en: {
			syntaxError: "⚠️ Please enter prompt",
			error: "❗ An error has occurred, please try again later:\n%1",
			serverError: "❗ Server is overloaded, please try again later"
		}
	},

	onStart: async function ({ message, args, getLang, event, api }) {
		const prompt = args.join(" ").trim();
		if (!prompt)
			return message.reply(getLang("syntaxError"));

		const waitMsg = await message.reply("🎨 Creating your image, please wait...");
		const tmpPath = path.join(__dirname, "tmp", `texttoimage_${Date.now()}.jpg`);
		try {
			const buffer = await generateImage(prompt);
			if (!buffer || buffer.length < 1000)
				throw new Error("Empty image response");
			await fs.ensureDir(path.dirname(tmpPath));
			await fs.writeFile(tmpPath, buffer);
			await message.reply({
				body: `🎨 AI Image: "${prompt}"`,
				attachment: fs.createReadStream(tmpPath)
			});
		} catch (err) {
			// Media failure = ❌ reaction only, no error text
			// (the wait message is unsent in finally).
			await fireReaction(message, api, event, "❌");
		} finally {
			await fs.remove(tmpPath).catch(() => {});
			if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
		}
	},

	_test: { generateImage, withTimeout }
};
