const { getStreamFromURL } = global.utils;
const { errorBox } = require("./assets/zkBox.js");
const { fetchJson, safeErrorMessage } = require("./assets/zkWeb.js");

// ZK Bot v2.2: direct iTunes Search API via fetch (free, no key).
// The old searchitunes package goes through axios, which can fail
// behind hosting proxies; the API itself was live-verified (HTTP 200).
// v2.9.3 audit fix: timed fetch (10s) via zkWeb, and network/HTTP
// failures are reported as errors instead of being masked as
// "no result" — an empty result list is a different reply.
async function searchApps(term, limit, deps = {}) {
	const url = `https://itunes.apple.com/search?entity=software&country=VN&term=${encodeURIComponent(term)}&limit=${limit}`;
	if (deps.fetchImpl || typeof fetch === "function") {
		const data = await fetchJson(url, {
			timeoutMs: deps.timeoutMs ?? 10000,
			label: "App Store",
			fetchImpl: deps.fetchImpl
		});
		return data.results || [];
	}
	const itunes = require("searchitunes");
	return (await itunes({ entity: "software", country: "VN", term, limit })).results;
}

async function run({ message, args, commandName, envCommands, getLang }, deps = {}) {
	if (!args[0])
		return message.reply(getLang("missingKeyword"));
	const keyword = args.join(" ");
	let results = [];
	try {
		results = await searchApps(keyword, envCommands[commandName].limitResult || 3, deps);
	}
	catch (err) {
		return message.reply(errorBox(
			"App Store",
			`App khujte parlam na — network/server problem (${safeErrorMessage(err, "App Store server response dey ni")}). Ektu pore abar try koro.`
		));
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
		return message.reply(pedningImages.length ? {
			body: msg,
			attachment: pedningImages
		} : msg);
	}
	return message.reply(getLang("noResult", keyword));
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

	onStart: async function (ctx) {
		return run(ctx);
	},

	_test: { searchApps, run }
};