const zkMedia = require("./assets/zkMedia.js");
const { runMediaJob } = require("./assets/zkMediaGate.js");
const { getStreamFromURL, downloadFile, formatNumber } = global.utils;

// v2.9.78 (ZK Zihad): a final ytb failure (search /
// download / send / info) is a ❌ reaction on the
// user's command message only — no error text. The
// per-source reasons still land in the server log via
// zkMedia.failReact. Usage errors (SyntaxError) keep
// their text.
function failReactFor(type, err, message, event, api) {
	return zkMedia.failReact({ message, event, api }, err, type === "audio" ? "audio" : "video");
}

module.exports = {
	config: {
		name: "ytb",
		version: "1.17",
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

	onStart: async function ({ args, message, event, commandName, getLang, api }) {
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
				// v2.9.9 speed: downloads need only the video ID —
				// start them immediately instead of waiting for a
				// separate info round-trip. Only the info view
				// still fetches full video info first.
				if (type === "info") {
					const infoVideo = await getVideoInfo(args[1]);
					await handle({ type, infoVideo, message, downloadFile, getLang, event, api });
				}
				else {
					const videoId = zkMedia.extractVideoId(args[1]);
					// v2.9.79: direct-link flow — on total
					// failure the ladder tries result #2
					// once before the ❌ reaction.
					await handle({ type, infoVideo: { videoId, title: null }, message, downloadFile, getLang, event, api, directLink: true });
				}
			} catch (err) {
				return failReactFor(type, err, message, event, api);
			}
			return;
		}

		let keyWord = args.slice(1).join(" ");
		keyWord = keyWord.includes("?feature=share") ? keyWord.replace("?feature=share", "") : keyWord;
		const maxResults = zkMedia.SEARCH_MAX_RESULTS || 18;

		let result;
		try {
			// v2.9.77: blackhole search auto-retries once
			// (⏳ reaction only) before the error box.
			result = (await search(keyWord, {
				onRetry: async () => {
					if (api && typeof api.setMessageReaction === "function" && event?.messageID) {
						await api.setMessageReaction("⏳", event.messageID);
					}
				}
			})).slice(0, maxResults);
		}
		catch (err) {
			return failReactFor(type, err, message, event, api);
		}
		if (result.length == 0)
			return failReactFor(type, new Error(`no results for "${keyWord}"`), message, event, api);
		// 2026-12-24: rows show duration at the side,
		// react/"next" edits this message to the next
		// page; text-only list (no thumbnail wait).
		const body = zkMedia.formatSearchListPage({ query: keyWord, results: result, page: 1 });
		const sent = await message.reply(body);
		if (sent?.messageID != null && sent.messageID !== "") {
			zkMedia.registerSearchList({
				commandName,
				messageID: String(sent.messageID),
				author: event.senderID,
				threadID: event.threadID,
				type,
				query: keyWord,
				results: result,
				page: 1
			});
		}
	},

	onReply: async ({ event, api, Reply, message, getLang }) => {
		const result = Reply.results || Reply.result || [];
		const { type } = Reply;
		if (/^next$/i.test(String(event.body || "").trim())) {
			await zkMedia.advanceSearchList(Reply, { message, api, event });
			return;
		}
		const choice = parseInt(event.body, 10);
		if (!isNaN(choice) && choice >= 1 && choice <= result.length) {
			try {
				const infoChoice = result[choice - 1];
				zkMedia.unregisterSearchList(Reply.messageID);
				api.unsendMessage(Reply.messageID);
				// v2.9.9 speed: reply-choose starts the download
				// immediately with the search result's title — the
				// old flow waited for a full info fetch first.
				// Only the info view needs that fetch.
				if (type === "info") {
					const infoVideo = await getVideoInfo(infoChoice.id);
					await handle({ type, infoVideo, message, getLang, event, api });
				}
				else {
					await handle({ type, infoVideo: { videoId: infoChoice.id, title: infoChoice.title, time: infoChoice.time }, message, getLang, event, api });
				}
			} catch (err) {
				return failReactFor(type, err, message, event, api);
			}
		}
		else {
			zkMedia.unregisterSearchList(Reply.messageID);
			api.unsendMessage(Reply.messageID);
		}
	},

	// React on the search list = next page (same message edited).
	onReaction: async ({ event, api, Reaction, message }) => {
		return zkMedia.handleSearchReaction({ event, api, Reaction, message });
	}
};

// v2.9.74 media gate: ytb downloads dedupe +
// serialize with sing/music/tiktok; info view ungated.
async function handle(ctx) {
	if (ctx.type !== "video" && ctx.type !== "audio") return handleInner(ctx);
	const { result } = await runMediaJob(
		{
			threadID: ctx.event?.threadID,
			senderID: ctx.event?.senderID,
			command: "ytb",
			query: ctx.infoVideo?.videoId || ctx.infoVideo?.title || ctx.type,
			message: ctx.message,
			event: ctx.event,
			api: ctx.api
		},
		() => handleInner(ctx)
	);
	return result;
}

async function handleInner(ctx) {
	const { type, infoVideo, message, getLang, event, api } = ctx;
	const { title, videoId } = infoVideo;

	if (type == "video" || type == "audio") {
		// 2026-12-24 speed: same fast path as _video/_sing
		// — repeat video/audio from cache, resolver race,
		// caption with duration both sides, totalMs log.
		try {
			await zkMedia.fetchAndSend({
				type,
				videoId,
				title,
				channel: infoVideo.channel?.name || null,
				message,
				event,
				api,
				durationSeconds: zkMedia.parseDurationToSeconds(infoVideo.time)
			});
		} catch (err) {
			if (type == "video" && ctx.directLink && !ctx._ladderTried) {
				const alt = await ladderAltVideo(videoId, title).catch(() => null);
				if (alt) {
					try {
						console.log(`[ZK Media] video ladder attempt=2 videoId=${alt.id} reason=${String(err?.message || err).slice(0, 80)}`);
					} catch (_) {}
					return handleInner({
						...ctx,
						infoVideo: { videoId: alt.id, title: alt.title, time: alt.time },
						_ladderTried: true
					});
				}
			}
			return failReactFor(type, err, message, event, api);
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

// v2.9.79: result #2 for the direct-link ladder —
// title lookup (when the link gave none), one search,
// first different video.
async function ladderAltVideo(videoId, knownTitle) {
	let title = knownTitle || null;
	if (!title) {
		const info = await getVideoInfo(videoId);
		title = info?.title || null;
	}
	if (!title) return null;
	const found = await search(title);
	return found.find((r) => r?.id && r.id !== videoId) || null;
}

async function search(keyWord, hooks = {}) {
	// Shared resilient search: Piped -> Invidious -> youtube.com
	// scrape. The aggregate error keeps every source's reason so the
	// English search box can list them (a bare scrape 429 used to
	// reach the user raw). v2.9.77: all-timeout searches retry
	// the whole search once after 6s before erroring.
	const found = await zkMedia.searchYouTubeWithBlackholeRetry(keyWord, zkMedia.SEARCH_MAX_RESULTS || 18, {}, hooks);
	return found.map(v => ({
		id: v.id,
		title: v.title,
		thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
		time: v.time,
		channel: { id: "", name: v.channel || "Unknown channel", thumbnail: "" }
	}));
}

async function getVideoInfo(id) {
	// get id from url if url
	id = id.replace(/(>|<)/gi, '').split(/(vi\/|v=|\/v\/|youtu\.be\/|\/embed\/|\/shorts\/)/);
	id = id[2] !== undefined ? id[2].split(/[^0-9a-z_\-]/i)[0] : id[0];

	// Resilient info: Piped -> Invidious -> youtube.com scrape. The
	// old direct watch-page scrape is what 429'd when a user picked
	// a search result.
	return zkMedia.getVideoInfo(id);
}
