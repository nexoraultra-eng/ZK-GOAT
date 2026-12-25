const assert = require("assert");

// _pfp: reply / tag / mention / plain profile picture (ZK Zihad).
const streamed = [];
function fakeJpeg(w = 1080, h = 1080, pad = 4000) {
	const head = Buffer.alloc(11);
	head[0]=0xff; head[1]=0xd8; head[2]=0xff; head[3]=0xc0;
	head.writeUInt16BE(8,4); head[6]=8; head.writeUInt16BE(h,7); head.writeUInt16BE(w,9);
	return Buffer.concat([head, Buffer.alloc(pad, 7)]);
}
const fetchImage = async (url) => { streamed.push(url); return { buffer: fakeJpeg(), finalUrl: url }; };
const pfp = require("../scripts/cmds/pp.js");

assert.equal(pfp.config.name, "pp");
assert.equal(pfp.config.author, "Zihad");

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
	await pfp._test.run({ api: apiImpl, message, event, args }, { fetchImage });
	return { out, reactions };
}

(async () => {
	// Reply with senderID present.
	pfp._test.clearCache(); streamed.length = 0;
	let r = await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m1", senderID: "42" } });
	assert.equal(streamed[0], "https://cdn.example/42.jpg"); // candidates race in parallel
	assert.equal(r.out.body, "🖼️ User 42\n🆔 42");
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/42.jpg");

	// Reply with empty senderID -> api.getMessage fallback (Lightspeed).
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m2", senderID: "" } });
	assert.equal(streamed[0], "https://cdn.example/77.jpg");

	// Tag / mention, capped at 3, one message with all pics.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t", mentions: { "55": "@A", "56": "@B", "57": "@C", "58": "@D" } });
	assert.ok(streamed.length >= 3);
	assert.ok(r.out.attachment); // sequential per-pic replies, cap 5

	// Plain _pfp = sender own picture; second call rides the cache.
	pfp._test.clearCache(); streamed.length = 0;
	let infoCalls = 0;
	const countingApi = { ...api, getUserInfo: async (ids) => { infoCalls++; return api.getUserInfo(ids); } };
	r = await run({ senderID: "123", threadID: "t" }, [], countingApi);
	assert.equal(streamed[0], "https://cdn.example/123.jpg");
	await run({ senderID: "123", threadID: "t" }, [], countingApi);
	assert.equal(infoCalls, 1, "picture URL cached per uid");

	// Numeric uid argument.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t" }, ["100012345"]);
	assert.equal(streamed[0], "https://cdn.example/100012345.jpg");

	// getUserInfo without picture -> graph fallback URL, no name line.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "9", threadID: "t" }, [], { getUserInfo: async () => ({ "9": { name: "Facebook User", profilePicture: null } }) });
	assert.equal(streamed[0], "https://graph.facebook.com/9/picture?width=1080&height=1080");
	assert.equal(r.out.body, "🖼️ Facebook User\n🆔 9");

	// Download failure -> ❌ reaction only, no error text.
	pfp._test.clearCache();
	r = await pfp._test.run(
		{ api, message: { reply: (t) => { r = t; }, reaction: async (e) => { r = e; } }, event: { senderID: "5", threadID: "t", messageID: "mm" }, args: [] },
		{ fetchImage: async () => null, timeoutMs: 50 }
	).then(() => r);
	assert.equal(r, "❌");

	console.log("pfp reply/tag/mention/plain OK");
})().catch((err) => { console.error(err); process.exit(1); });
