const { Readable } = require("stream");
const { fireReaction } = require("./assets/zkFca.js");
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

module.exports = {
	config: {
		name: "setavt",
		aliases: ["changeavt", "setavatar"],
		version: "1.3",
		author: "NTKhang",
		countDown: 5,
		role: 2,
		description: {
			vi: "Đổi avatar bot",
			en: "Change bot avatar"
		},
		category: "owner",
		guide: {
			vi: "   {pn} [<image url> | <phản hồi tin nhắn có ảnh>] [<caption> | để trống] [<expirationAfter (seconds)> | để trống]"
				+ "\nPhản hồi 1 tin nhắn có chứa ảnh với nội dung: {pn}"
				+ "\nGửi kèm 1 tin nhắn có chứa ảnh với nội dung: {pn}"
				+ "\n\nGhi chú:"
				+ "\n  + caption: caption sẽ đăng kèm khi đổi avatar"
				+ "\n  + expirationAfter: đặt chế độ ảnh đại diện tạm thời (hết hạn sau expirationAfter(seconds))"
				+ "\nVí dụ:"
				+ "\n   {pn} https://example.com/image.jpg: (đổi ảnh đại diện không caption, không hết hạn)"
				+ "\n   {pn} https://example.com/image.jpg Hello: (đổi ảnh đại diện với caption là \"Hello\", không hết hạn)"
				+ "\n   {pn} https://example.com/image.jpg Hello 3600: (đổi ảnh đại diện với caption là \"Hello\", đặt tạm thời 1h)"
		}
	},

	langs: {
		vi: {
			cannotGetImage: "❌ | Đã xảy ra lỗi khi truy vấn đến url hình ảnh",
			invalidImageFormat: "❌ | Định dạng hình ảnh không hợp lệ",
			changedAvatar: "✅ | Đã thay đổi avatar của bot thành công"
		},
		en: {
			cannotGetImage: "❌ | An error occurred while querying the image url",
			invalidImageFormat: "❌ | Invalid image format",
			changedAvatar: "✅ | Changed bot avatar successfully"
		}
	},

	onStart: async function ({ message, event, api, args, getLang }) {
		const imageURL = (args[0] || "").startsWith("http") ? args.shift() : event.attachments[0]?.url || event.messageReply?.attachments[0]?.url;
		const expirationAfter = !isNaN(args[args.length - 1]) ? args.pop() : null;
		const caption = args.join(" ");
		if (!imageURL)
			return message.SyntaxError();
		let imageStream;
		try {
			if (typeof fetch === "function") {
				// API re-verify (2026-12-18): user-supplied image URL;
				// the fetch path now carries the same 30s deadline
				// the axios fallback always had.
				const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout
					? AbortSignal.timeout(30000)
					: undefined;
				const res = await fetch(imageURL, { headers: { "User-Agent": ZK_UA }, signal });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const contentType = res.headers.get("content-type") || "";
				if (!contentType.includes("image"))
					// Media failure = ❌ reaction only, no error text.
					return fireReaction(message, api, event, "❌");
				imageStream = Readable.from(Buffer.from(await res.arrayBuffer()));
			}
			else {
				const axios = require("axios");
				const response = await axios.get(imageURL, { responseType: "stream", timeout: 30000 });
				if (!(response.headers["content-type"] || "").includes("image"))
					return fireReaction(message, api, event, "❌");
				imageStream = response.data;
			}
		}
		catch (err) {
			return fireReaction(message, api, event, "❌");
		}
		imageStream.path = "avatar.jpg";

		api.changeAvatar(imageStream, caption, expirationAfter ? expirationAfter * 1000 : null, (err) => {
			if (err)
				return fireReaction(message, api, event, "❌");
			return message.reply(getLang("changedAvatar"));
		});
	}
};