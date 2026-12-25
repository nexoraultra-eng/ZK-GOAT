const assert = require("assert");

// _pfp HD selection + _uid Zihad v4.0 (2026-12-25).
const zkPic = require("../scripts/cmds/assets/zkPic.js");
const uid = require("../scripts/cmds/uid.js");

function fakeJpeg(w, h, pad = 4000) {
	const head = Buffer.alloc(11);
	head[0]=0xff; head[1]=0xd8; head[2]=0xff; head[3]=0xc0;
	head.writeUInt16BE(8,4); head[6]=8; head.writeUInt16BE(h,7); head.writeUInt16BE(w,9);
	return Buffer.concat([head, Buffer.alloc(pad, 7)]);
}
const SILHOUETTE = "https://scontent.xx.fbcdn.net/v/t1.30497-1/84628273_176159830277856_972693363922829312_n.jpg";

(async () => {
	// Largest real wins: blurry 200px original loses to HD 1080.
	let stream = await zkPic.firstRealImage(
		["https://cdn.example/thumb.jpg?stp=dst-jpg_s200x200", "https://cdn.example/thumb.jpg?stp=dst-jpg_s1080x1080", "https://graph.facebook.com/42/picture?width=720&height=720"],
		{ fetchImage: async (url) => ({ buffer: fakeJpeg(url.includes("1080") ? 1080 : url.includes("graph") ? 720 : 200, url.includes("1080") ? 1080 : url.includes("graph") ? 720 : 200), finalUrl: url }) }
	);
	assert.equal(stream.zkWidth, 1080);
	assert.match(stream.zkUrl, /s1080x1080/);

	// HD variant 403 -> next largest (graph 720) beats thumbnail.
	stream = await zkPic.firstRealImage(
		["https://cdn.example/thumb.jpg", "https://cdn.example/hd.jpg", "https://graph.facebook.com/42/picture?width=720&height=720"],
		{ fetchImage: async (url) => url.includes("hd")
			? { status: 403, finalUrl: url, reason: "http" }
			: { buffer: fakeJpeg(url.includes("graph") ? 720 : 200, url.includes("graph") ? 720 : 200), finalUrl: url } }
	);
	assert.equal(stream.zkWidth, 720);

	// Graph 1080 silhouette rejected even though biggest.
	stream = await zkPic.firstRealImage(
		["https://graph.facebook.com/42/picture?width=1080&height=1080", "https://cdn.example/real.jpg"],
		{ fetchImage: async (url) => url.includes("graph")
			? { buffer: fakeJpeg(1290, 1290, 19000), finalUrl: SILHOUETTE }
			: { buffer: fakeJpeg(640, 640), finalUrl: url } }
	);
	assert.equal(stream.zkWidth, 640);

	// Only blurry thumbnail exists -> still sent (lower before fail).
	stream = await zkPic.firstRealImage(["https://cdn.example/thumb.jpg"],
		{ fetchImage: async (url) => ({ buffer: fakeJpeg(200, 200, 900), finalUrl: url }) });
	assert.equal(stream.zkWidth, 200);

	// hdVariants keeps signed params, changes only size token.
	const variants = zkPic.hdVariants("https://scontent.xx.fbcdn.net/a.jpg?stp=dst-jpg_s200x200&oh=abc123&oe=65F0", [1080, 720]);
	assert.ok(variants.some((v) => v.includes("s1080x1080") && v.includes("oh=abc123")));
	assert.ok(variants.some((v) => !v.includes("stp=") && v.includes("oh=abc123")));

	// _uid: Zihad v4.0, alias id, only number.
	assert.equal(uid.config.author, "Zihad");
	assert.equal(uid.config.version, "4.0");
	assert.deepEqual(uid.config.aliases, ["id"]);
	const run = async (event, api) => {
		let out = null;
		await uid.onStart({ api: api || {}, message: { reply: (t) => { out = t; } }, event, args: [] });
		return out;
	};
	assert.equal(await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m1", senderID: "42" } }), "42");
	assert.equal(await run({ senderID: "1", threadID: "t", messageReply: { messageID: "m2", senderID: "" } },
		{ getMessage: async () => ({ senderID: "77" }) }), "77");
	assert.equal(await run({ senderID: "1", threadID: "t", mentions: { "55": "@Rahim", "56": "@Karim" } }), "55\n56");
	assert.equal(await run({ senderID: "123", threadID: "t" }), "123");

	console.log("zk-pfp-hd-uid: all pass");
})().catch((e) => { console.error(e); process.exit(1); });
