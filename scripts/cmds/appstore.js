const { getStreamFromURL } = global.utils;
const { errorBox } = require("./assets/zkBox.js");
const { fetchJson, safeErrorMessage } = require("./assets/zkWeb.js");

// ZK Bot v2.2: direct iTunes Search API via fetch (free, no key).
// The old searchitunes package goes through axios, which can fail
// behind hosting proxies; the API itself was live-verified (HTTP 200).
// v2.9.3 audit fix: timed fetch (10s) via zkWeb, and network/HTTP
// failures are reported as errors instead of being masked as
// "no result" — an empty result list is a different reply.
// v2.9.9 speed: 10-minute search cache + 6s search timeout.
const APP_CACHE_TTL_MS = 10 * 60 * 1000;
const appCache = new Map();

async function searchApps(term, limit, deps = {}) {
	const now = deps.now || Date.now;
	const cacheOn = deps.useCache === true || !deps.fetchImpl;
	const key = `${String(term || "").trim().toLowerCase()}|${limit}`;
	if (cacheOn) {
		const hit = appCache.get(key);
		if (hit && hit.expiresAt > now()) return hit.results;
	}
	const url = `https://itunes.apple.com/search?entity=software&country=VN&term=${encodeURIComponent(term)}&limit=${limit}`;
	if (deps.fetchImpl || typeof fetch === "function") {
		const data = await fetchJson(url, {
			timeoutMs: deps.timeoutMs ?? 6000,
			label: "App Store",
			fetchImpl: deps.fetchImpl
		});
		const results = data.results || [];
		if (cacheOn && results.length) appCache.set(key, { results, expiresAt: now() + APP_CACHE_TTL_MS });
		return results;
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
			`Could not search for apps — network/server problem (${safeErrorMessage(err, "App Store server did not respond")}). Try again in a bit.`
		));
	}

	if (results.length > 0) {
		let msg = "";
		for (const result of results) {
			// ZK Bot v2.2: averageUserRating can be missing for new apps;
			// upstream crashed on .toFixed() of undefined.
			const rating = Number(result.averageUserRating) || 0;
			msg += `\n\n- ${result.trackCensoredName} by ${result.artistName}, ${result.formattedPrice || "Free"} and rated ${"🌟".repeat(Math.round(rating))} (${rating.toFixed(1)}/5)`
				+ `\n- ${result.trackViewUrl}`;
		}
		// v2.9.9: artwork streams fetch in parallel with a 2.5s
		// cap (was sequential awaits in front of the reply).
		const capped = (p) => Promise.race([
			Promise.resolve(p).catch(() => null),
			new Promise(r => setTimeout(() => r(null), 2500))
		]);
		const pedningImages = (await Promise.all(results.map((result) => {
			const artwork = result.artworkUrl512 || result.artworkUrl100 || result.artworkUrl60;
			return artwork ? capped(getStreamFromURL(artwork)) : Promise.resolve(null);
		}))).filter(Boolean);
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