const { httpPostJson, httpGetBuffer } = require("./assets/zkFca.js");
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

async function generateImage(prompt) {
	if (OPENAI_KEY) {
		try {
			const data = await httpPostJson(
				"https://api.openai.com/v1/images/generations",
				{ model: "dall-e-3", prompt, n: 1, size: "1024x1024" },
				{ Authorization: `Bearer ${OPENAI_KEY}` }
			);
			return await httpGetBuffer(data.data[0].url);
		} catch (_) {
			// fall through to the free provider
		}
	}
	const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true`;
	return await httpGetBuffer(url);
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

	onStart: async function ({ message, args, getLang }) {
		const prompt = args.join(" ").trim();
		if (!prompt)
			return message.reply(getLang("syntaxError"));

		const waitMsg = await message.reply("🎨 Image banacchi, ektu wait koro...");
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
			await message.reply(getLang("error", err.message || err));
		} finally {
			await fs.remove(tmpPath).catch(() => {});
			if (waitMsg?.messageID) message.unsend(waitMsg.messageID).catch(() => {});
		}
	}
};
