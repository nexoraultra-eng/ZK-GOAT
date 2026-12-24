const assert = require("assert");

// _cover: reply / tag / mention / plain cover photo (ZK Zihad).
function fakeJpeg(w = 2048, h = 760, pad = 6000) {
	const head = Buffer.alloc(11);
	head[0]=0xff; head[1]=0xd8; head[2]=0xff; head[3]=0xc0;
	head.writeUInt16BE(8,4); head[6]=8; head.writeUInt16BE(h,7); head.writeUInt16BE(w,9);
	return Buffer.concat([head, Buffer.alloc(pad, 7)]);
}
const fetchImage = async (url) => ({ buffer: fakeJpeg(), finalUrl: url });
const cover = require("../scripts/cmds/cover.js");

assert.equal(cover.config.name, "cover");
assert.equal(cover.config.author, "ZK Zihad");
assert.deepEqual(cover.config.aliases, ["coverphoto"]);

const api = {
	getMessage: async () => ({ senderID: "77" }),
	getUserInfo: async (ids) => ({
		[ids[0]]: { name: `User ${ids[0]}`, coverPhoto: `https://cdn.example/cover-${ids[0]}.jpg` }
	})
};

async function run(event, args = [], apiImpl = api, deps = {}) {
	let out = null;
	const reactions = [];
	const message = {
		reply: (t) => { out = t; },
		reaction: async (emoji) => { reactions.push(emoji); }
	};
	await cover._test.run({ api: apiImpl, message, event, args }, { fetchImage, ...deps });
	return { out, reactions };
}

(async () => {
	cover._test.clearCache();
	// reply with senderID
	let r = await run({ threadID: "1", senderID: "9", messageReply: { senderID: "55", messageID: "m1" } });
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/cover-55.jpg");
	assert.match(r.out.body, /User 55/);

	// reply empty sender -> getMessage fallback
	r = await run({ threadID: "1", senderID: "9", messageReply: { messageID: "m2" } });
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/cover-77.jpg");

	// tag/mention
	r = await run({ threadID: "1", senderID: "9", mentions: { "66": "@x" } });
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/cover-66.jpg");

	// plain = own
	r = await run({ threadID: "1", senderID: "42" });
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/cover-42.jpg");

	// numeric uid
	r = await run({ threadID: "1", senderID: "9" }, ["123456"]);
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/cover-123456.jpg");

	// nested cover object + graph fallback
	cover._test.clearCache();
	const noCoverApi = { getUserInfo: async (ids) => ({ [ids[0]]: { name: "Locked" } }) };
	r = await run({ threadID: "1", senderID: "88" }, [], noCoverApi,
		{ fetchJson: async () => ({ cover: { source: "https://cdn.example/graph-cover.jpg" } }) });
	assert.equal(r.out.attachment.zkUrl, "https://cdn.example/graph-cover.jpg");

	// no cover anywhere -> honest ❌ only
	cover._test.clearCache();
	r = await run({ threadID: "1", senderID: "99", messageID: "mx" }, [], noCoverApi,
		{ fetchJson: async () => ({ error: { message: "hidden" } }) });
	assert.equal(r.out, null);
	assert.deepEqual(r.reactions, ["❌"]);

	console.log("zk-cover: all pass");
})().catch((e) => { console.error(e); process.exit(1); });
