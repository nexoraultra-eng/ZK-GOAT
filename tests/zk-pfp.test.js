const assert = require("assert");

// _pfp: reply / tag / mention / plain profile picture (ZK Zihad).
const streamed = [];
global.utils = {
	getStreamFromURL: async (url) => { streamed.push(url); return { url }; }
};
const pfp = require("../scripts/cmds/pfp.js");

assert.equal(pfp.config.name, "pfp");
assert.equal(pfp.config.author, "ZK Zihad");

const api = {
	getMessage: async () => ({ senderID: "77" }),
	getUserInfo: async (ids) => ({
		[ids[0]]: { name: `User ${ids[0]}`, profilePicture: `https://cdn.example/${ids[0]}.jpg` }
	})
};

async function run(event, args = [], apiImpl = api) {
	let out = null;
	const reactions = [];
	const message = {
		reply: (t) => { out = t; },
		reaction: async (emoji) => { reactions.push(emoji); }
	};
	await pfp.onStart({ api: apiImpl, message, event, args });
	return { out, reactions };
}

(async () => {
	// Reply with senderID present.
	pfp._test.clearCache(); streamed.length = 0;
	let r = await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m1", senderID: "42" } });
	assert.deepEqual(streamed, ["https://graph.facebook.com/42/picture?width=1080&height=1080"]);
	assert.equal(r.out.body, "📷 User 42");
	assert.match(r.out.attachment.url, /width=1080/);

	// Reply with empty senderID -> api.getMessage fallback (Lightspeed).
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m2", senderID: "" } });
	assert.deepEqual(streamed, ["https://graph.facebook.com/77/picture?width=1080&height=1080"]);

	// Tag / mention, capped at 3, one message with all pics.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t", mentions: { "55": "@A", "56": "@B", "57": "@C", "58": "@D" } });
	assert.equal(streamed.length, 3);
	assert.equal(r.out.attachment.length, 3);

	// Plain _pfp = sender own picture; second call rides the cache.
	pfp._test.clearCache(); streamed.length = 0;
	let infoCalls = 0;
	const countingApi = { ...api, getUserInfo: async (ids) => { infoCalls++; return api.getUserInfo(ids); } };
	r = await run({ senderID: "123", threadID: "t" }, [], countingApi);
	assert.deepEqual(streamed, ["https://graph.facebook.com/123/picture?width=1080&height=1080"]);
	await run({ senderID: "123", threadID: "t" }, [], countingApi);
	assert.equal(infoCalls, 1, "picture URL cached per uid");

	// Numeric uid argument.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t" }, ["100012345"]);
	assert.deepEqual(streamed, ["https://graph.facebook.com/100012345/picture?width=1080&height=1080"]);

	// getUserInfo without picture -> graph fallback URL, no name line.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "9", threadID: "t" }, [], { getUserInfo: async () => ({ "9": { name: "Facebook User", profilePicture: null } }) });
	assert.deepEqual(streamed, ["https://graph.facebook.com/9/picture?width=1080&height=1080"]);
	assert.equal(r.out.body, "");

	// Download failure -> ❌ reaction only, no error text.
	pfp._test.clearCache();
	r = await pfp._test.run(
		{ api, message: { reply: (t) => { r = t; }, reaction: async (e) => { r = e; } }, event: { senderID: "5", threadID: "t", messageID: "mm" }, args: [] },
		{ getStreamFromURL: async () => null, timeoutMs: 50 }
	).then(() => r);
	assert.equal(r, "❌");

	console.log("pfp reply/tag/mention/plain OK");
})().catch((err) => { console.error(err); process.exit(1); });
