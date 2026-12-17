const { getStreamFromURL } = global.utils;
const ZK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// ZK Bot v2.2: direct iTunes Search API via fetch (free, no key).
// The old searchitunes package goes through axios, which can fail
// behind hosting proxies; the API itself was live-verified (HTTP 200).
async function searchApps(term, limit) {
	const url = `https://itunes.apple.com/search?entity=software&country=VN&term=${encodeURIComponent(term)}&limit=${limit}`;
	if (typeof fetch === "function") {
		const res = await fetch(url, { headers: { "User-Agent": ZK_UA } });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.json();
		return data.results || [];
	}
	const itunes = require("searchitunes");
	return (await itunes({ entity: "software", country: "VN", term, limit })).results;
}


module.exports = {
	config: {
		name: "appstore",
		version: "1.2",
		author: "NTKhang",
		countDown: 5,
		role: 0,
		description: {
			vi: "Tìm app trên appstore",
			en: "Search app on appstore"
		},
		category: "software",
		guide: "   {pn}: <keyword>"
			+ "\n   - Example:"
			+ "\n   {pn} PUBG",
		envConfig: {
			limitResult: 3
		}
	},

	langs: {
		vi: {
			missingKeyword: "Bạn chưa nhập từ khóa",
			noResult: "Không tìm thấy kết quả nào cho từ khóa %1"
		},
		en: {
			missingKeyword: "You haven't entered any keyword",
			noResult: "No result found for keyword %1"
		}
	},

	onStart: async function ({ message, args, commandName, envCommands, getLang }) {
		if (!args[0])
			return message.reply(getLang("missingKeyword"));
		let results = [];
		try {
			results = await searchApps(args.join(" "), envCommands[commandName].limitResult || 3);
		}
		catch (err) {
			return message.reply(getLang("noResult", args.join(" ")));
		}

		if (results.length > 0) {
			let msg = "";
			const pedningImages = [];
			for (const result of results) {
				// ZK Bot v2.2: averageUserRating can be missing for new apps;
				// upstream crashed on .toFixed() of undefined.
				const rating = Number(result.averageUserRating) || 0;
				msg += `\n\n- ${result.trackCensoredName} by ${result.artistName}, ${result.formattedPrice || "Free"} and rated ${"🌟".repeat(Math.round(rating))} (${rating.toFixed(1)}/5)`
					+ `\n- ${result.trackViewUrl}`;
				const artwork = result.artworkUrl512 || result.artworkUrl100 || result.artworkUrl60;
				if (artwork) {
					try {
						pedningImages.push(await getStreamFromURL(artwork));
					} catch (_) {}
				}
			}
			message.reply(pedningImages.length ? {
				body: msg,
				attachment: pedningImages
			} : msg);
		}
		else {
			message.reply(getLang("noResult", args.join(" ")));
		}
	}
};