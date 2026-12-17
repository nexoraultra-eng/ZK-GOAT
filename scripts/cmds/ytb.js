const ytdl = require("@distube/ytdl-core");
const fs = require("fs-extra");
const zkMedia = require("./assets/zkMedia.js");
const { getStreamFromURL, downloadFile, formatNumber } = global.utils;
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// ZK Bot v2.2: fetch-first HTTP (axios can fail behind hosting proxies),
// David Cyril API fallback when ytdl-core cannot read formats.
async function fetchText(url) {
	if (typeof fetch === "function") {
		const res = await fetch(url, { headers: { "User-Agent": ZK_UA } });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	}
	const axios = require("axios");
	const res = await axios.get(url, { timeout: 30000, headers: { "User-Agent": ZK_UA } });
	return String(res.data);
}

async function downloadWithFallback(videoId, type, dest, maxSize) {
	try {
		const { formats } = await ytdl.getInfo(videoId);
		let format;
		if (type == "video") {
			const muxed = formats
				.filter(f => f.hasVideo && f.hasAudio)
				.sort((a, b) => (b.height || 0) - (a.height || 0));
			format = muxed.find(f => (f.height || 0) <= 720) || muxed[0];
		}
		else {
			format = ytdl.chooseFormat(formats, { quality: "highestaudio", filter: "audioonly" });
		}
		if (!format?.url) throw new Error("No suitable format");
		const size = Number(format.contentLength || 0);
		if (size && size > maxSize) throw new Error("File too large");
		await zkMedia.downloadToFile(format.url, dest, maxSize);
		return;
	} catch (ytdlErr) {
		const apiResult = await zkMedia.downloadViaApi(`https://www.youtube.com/watch?v=${videoId}`, type);
		await zkMedia.downloadToFile(apiResult.downloadUrl, dest, maxSize);
	}
}

module.exports = {
	config: {
		name: "ytb",
		version: "1.16",
		author: "NTKhang",
		countDown: 5,
		role: 0,
		description: {
			vi: "Tải video, audio hoặc xem thông tin video trên YouTube",
			en: "Download video, audio or view video information on YouTube"
		},
		category: "media",
		guide: {
			vi: "   {pn} [video|-v] [<tên video>|<link video>]: dùng để tải video từ youtube."
				+ "\n   {pn} [audio|-a] [<tên video>|<link video>]: dùng để tải audio từ youtube"
				+ "\n   {pn} [info|-i] [<tên video>|<link video>]: dùng để xem thông tin video từ youtube"
				+ "\n   Ví dụ:"
				+ "\n    {pn} -v Fallen Kingdom"
				+ "\n    {pn} -a Fallen Kingdom"
				+ "\n    {pn} -i Fallen Kingdom",
			en: "   {pn} [video|-v] [<video name>|<video link>]: use to download video from youtube."
				+ "\n   {pn} [audio|-a] [<video name>|<video link>]: use to download audio from youtube"
				+ "\n   {pn} [info|-i] [<video name>|<video link>]: use to view video information from youtube"
				+ "\n   Example:"
				+ "\n    {pn} -v Fallen Kingdom"
				+ "\n    {pn} -a Fallen Kingdom"
				+ "\n    {pn} -i Fallen Kingdom"
		}
	},

	langs: {
		vi: {
			error: "❌ Đã xảy ra lỗi: %1",
			noResult: "⭕ Không có kết quả tìm kiếm nào phù hợp với từ khóa %1",
			choose: "%1Reply tin nhắn với số để chọn hoặc nội dung bất kì để gỡ",
			video: "video",
			audio: "âm thanh",
			downloading: "⬇️ Đang tải xuống %1 \"%2\"",
			downloading2: "⬇️ Đang tải xuống %1 \"%2\"\n🔃 Tốc độ: %3MB/s\n⏸️ Đã tải: %4/%5MB (%6%)\n⏳ Ước tính thời gian còn lại: %7 giây",
			noVideo: "⭕ Rất tiếc, không tìm thấy video nào có dung lượng nhỏ hơn 83MB",
			noAudio: "⭕ Rất tiếc, không tìm thấy audio nào có dung lượng nhỏ hơn 26MB",
			info: "💠 Tiêu đề: %1\n🏪 Channel: %2\n👨‍👩‍👧‍👦 Subscriber: %3\n⏱ Thời gian video: %4\n👀 Lượt xem: %5\n👍 Lượt thích: %6\n🆙 Ngày tải lên: %7\n🔠 ID: %8\n🔗 Link: %9",
			listChapter: "\n📖 Danh sách phân đoạn: %1\n"
		},
		en: {
			error: "❌ An error occurred: %1",
			noResult: "⭕ No search results match the keyword %1",
			choose: "%1Reply to the message with a number to choose or any content to cancel",
			video: "video",
			audio: "audio",
			downloading: "⬇️ Downloading %1 \"%2\"",
			downloading2: "⬇️ Downloading %1 \"%2\"\n🔃 Speed: %3MB/s\n⏸️ Downloaded: %4/%5MB (%6%)\n⏳ Estimated time remaining: %7 seconds",
			noVideo: "⭕ Sorry, no video was found with a size less than 83MB",
			noAudio: "⭕ Sorry, no audio was found with a size less than 26MB",
			info: "💠 Title: %1\n🏪 Channel: %2\n👨‍👩‍👧‍👦 Subscriber: %3\n⏱ Video duration: %4\n👀 View count: %5\n👍 Like count: %6\n🆙 Upload date: %7\n🔠 ID: %8\n🔗 Link: %9",
			listChapter: "\n📖 List chapter: %1\n"
		}
	},

	onStart: async function ({ args, message, event, commandName, getLang }) {
		let type;
		switch (args[0]) {
			case "-v":
			case "video":
				type = "video";
				break;
			case "-a":
			case "-s":
			case "audio":
			case "sing":
				type = "audio";
				break;
			case "-i":
			case "info":
				type = "info";
				break;
			default:
				return message.SyntaxError();
		}

		const checkurl = /^(?:https?:\/\/)?(?:m\.|www\.)?(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))((\w|-){11})(?:\S+)?$/;
		const urlYtb = checkurl.test(args[1]);

		if (urlYtb) {
			try {
				const infoVideo = await getVideoInfo(args[1]);
				await handle({ type, infoVideo, message, downloadFile, getLang });
			} catch (err) {
				return message.reply(getLang("error", err.message || err));
			}
			return;
		}

		let keyWord = args.slice(1).join(" ");
		keyWord = keyWord.includes("?feature=share") ? keyWord.replace("?feature=share", "") : keyWord;
		const maxResults = 6;

		let result;
		try {
			result = (await search(keyWord)).slice(0, maxResults);
		}
		catch (err) {
			return message.reply(getLang("error", err.message));
		}
		if (result.length == 0)
			return message.reply(getLang("noResult", keyWord));
		let msg = "";
		let i = 1;
		const thumbnails = [];
		const arrayID = [];

		for (const info of result) {
			thumbnails.push(getStreamFromURL(info.thumbnail).catch(() => null));
			msg += `${i++}. ${info.title}\nTime: ${info.time}\nChannel: ${info.channel.name}\n\n`;
		}

		message.reply({
			body: getLang("choose", msg),
			attachment: (await Promise.all(thumbnails)).filter(Boolean)
		}, (err, info) => {
			global.GoatBot.onReply.set(info.messageID, {
				commandName,
				messageID: info.messageID,
				author: event.senderID,
				arrayID,
				result,
				type
			});
		});
	},

	onReply: async ({ event, api, Reply, message, getLang }) => {
		const { result, type } = Reply;
		const choice = parseInt(event.body, 10);
		if (!isNaN(choice) && choice >= 1 && choice <= result.length) {
			try {
				const infoChoice = result[choice - 1];
				const infoVideo = await getVideoInfo(infoChoice.id);
				api.unsendMessage(Reply.messageID);
				await handle({ type, infoVideo, message, getLang });
			} catch (err) {
				return message.reply(getLang("error", err.message || err));
			}
		}
		else
			api.unsendMessage(Reply.messageID);
	}
};

async function handle({ type, infoVideo, message, getLang }) {
	const { title, videoId } = infoVideo;

	if (type == "video" || type == "audio") {
		const isVideo = type == "video";
		const MAX_SIZE = isVideo ? 83 * 1024 * 1024 : 26 * 1024 * 1024; // Messenger limits
		const msgSend = await message.reply(getLang("downloading", getLang(isVideo ? "video" : "audio"), title));
		const savePath = __dirname + `/tmp/${videoId}_${Date.now()}.${isVideo ? "mp4" : "mp3"}`;
		try {
			await fs.ensureDir(__dirname + "/tmp");
			await downloadWithFallback(videoId, type, savePath, MAX_SIZE);
			const stat = await fs.stat(savePath).catch(() => null);
			if (!stat || stat.size == 0)
				return message.reply(getLang(isVideo ? "noVideo" : "noAudio"));
			await message.reply({
				body: title,
				attachment: fs.createReadStream(savePath)
			});
		} catch (err) {
			return message.reply(getLang("error", err.message || err));
		} finally {
			await fs.remove(savePath).catch(() => {});
			if (msgSend?.messageID) message.unsend(msgSend.messageID).catch(() => {});
		}
	}
	else if (type == "info") {
		const { title, lengthSeconds, viewCount, videoId, uploadDate, likes, channel, chapters } = infoVideo;

		const hours = Math.floor(lengthSeconds / 3600);
		const minutes = Math.floor(lengthSeconds % 3600 / 60);
		const seconds = Math.floor(lengthSeconds % 3600 % 60);
		const time = `${hours ? hours + ":" : ""}${minutes < 10 ? "0" + minutes : minutes}:${seconds < 10 ? "0" + seconds : seconds}`;
		let msg = getLang("info", title, channel.name, formatNumber(channel.subscriberCount || 0), time, formatNumber(viewCount), formatNumber(likes), uploadDate, videoId, `https://youtu.be/${videoId}`);

		const thumbUrls = [
			infoVideo.thumbnails?.[infoVideo.thumbnails.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
			infoVideo.channel?.thumbnails?.[infoVideo.channel.thumbnails.length - 1]?.url
		].filter(Boolean);
		const attachments = (await Promise.allSettled(thumbUrls.map(u => getStreamFromURL(u))))
			.filter(({ status }) => status == "fulfilled")
			.map(({ value }) => value);

		message.reply(attachments.length ? { body: msg, attachment: attachments } : msg);
	}
}

async function search(keyWord) {
	// Reuse the shared ZK YouTube search (fetch-based, live-verified) and
	// map it to the shape this command's onStart expects.
	try {
		const found = await zkMedia.searchYouTube(keyWord, 6);
		return found.map(v => ({
			id: v.id,
			title: v.title,
			thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
			time: v.time,
			channel: { id: "", name: v.channel || "Unknown channel", thumbnail: "" }
		}));
	}
	catch (e) {
		const error = new Error("Cannot search video");
		error.code = "SEARCH_VIDEO_ERROR";
		throw error;
	}
}

async function getVideoInfo(id) {
	// get id from url if url
	id = id.replace(/(>|<)/gi, '').split(/(vi\/|v=|\/v\/|youtu\.be\/|\/embed\/|\/shorts\/)/);
	id = id[2] !== undefined ? id[2].split(/[^0-9a-z_\-]/i)[0] : id[0];

	const html = await fetchText(`https://www.youtube.com/watch?v=${id}&hl=en`);
	const playerMatch = html.match(/var ytInitialPlayerResponse = (.*?});/);
	const dataMatch = html.match(/var ytInitialData = (.*?});/);
	if (!playerMatch) throw new Error("Cannot get video info");
	const json = JSON.parse(playerMatch[1]);
	const json2 = dataMatch ? JSON.parse(dataMatch[1]) : {};
	const details = json.videoDetails || {};
	const { title, lengthSeconds, viewCount, videoId, thumbnail, author } = details;
	if (!videoId) throw new Error("Cannot get video info");

	let getChapters = [];
	try {
		getChapters = json2.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer.playerBar.multiMarkersPlayerBarRenderer.markersMap.find(x => x.key == "DESCRIPTION_CHAPTERS" && x.value.chapters).value.chapters;
	} catch (e) {}

	let owner = null;
	try {
		owner = json2.contents.twoColumnWatchNextResults.results.results.contents.find(x => x.videoSecondaryInfoRenderer).videoSecondaryInfoRenderer.owner.videoOwnerRenderer;
	} catch (e) {}

	let likes = 0;
	try {
		likes = json2.contents.twoColumnWatchNextResults.results.results.contents.find(x => x.videoPrimaryInfoRenderer).videoPrimaryInfoRenderer.videoActions.menuRenderer.topLevelButtons.find(x => x.segmentedLikeDislikeButtonViewModel).segmentedLikeDislikeButtonViewModel.likeButtonViewModel.likeButtonViewModel.toggleButtonViewModel.toggleButtonViewModel.defaultButtonViewModel.buttonViewModel.accessibilityText.replace(/\.|,/g, '').match(/\d+/)?.[0] || 0;
	} catch (e) {}

	const lengthNum = Number(String(lengthSeconds || "0").match(/\d+/)?.[0] || 0);
	const result = {
		videoId,
		title: title || "Unknown title",
		video_url: `https://youtu.be/${videoId}`,
		lengthSeconds: lengthNum,
		viewCount: Number(String(viewCount || "0").match(/\d+/)?.[0] || 0),
		uploadDate: json.microformat?.playerMicroformatRenderer?.uploadDate || "",
		likes,
		chapters: getChapters.map((x, i) => {
			const start_time = x.chapterRenderer.timeRangeStartMillis;
			const end_time = getChapters[i + 1]?.chapterRenderer?.timeRangeStartMillis || lengthNum * 1000;
			return {
				title: x.chapterRenderer.title.simpleText,
				start_time_ms: start_time,
				start_time: start_time / 1000,
				end_time_ms: end_time,
				end_time: end_time / 1000
			};
		}),
		thumbnails: thumbnail?.thumbnails?.length ? thumbnail.thumbnails : [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }],
		author: author || owner?.title?.runs?.[0]?.text || "Unknown channel",
		channel: {
			id: owner?.navigationEndpoint?.browseEndpoint?.browseId || "",
			username: owner?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || "",
			name: owner?.title?.runs?.[0]?.text || author || "Unknown channel",
			thumbnails: owner?.thumbnail?.thumbnails || [],
			subscriberCount: owner?.subscriberCountText?.simpleText ? parseAbbreviatedNumber(owner.subscriberCountText.simpleText) : 0
		}
	};

	return result;
}

function parseAbbreviatedNumber(string) {
	const match = string
		.replace(',', '.')
		.replace(' ', '')
		.match(/([\d,.]+)([MK]?)/);
	if (match) {
		let [, num, multi] = match;
		num = parseFloat(num);
		return Math.round(multi === 'M' ? num * 1000000 :
			multi === 'K' ? num * 1000 : num);
	}
	return null;
}
