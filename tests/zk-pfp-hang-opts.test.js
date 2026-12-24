const assert = require("assert");
const fs = require("fs");
const path = require("path");

// 2026-12-24 live: _pfp hung (no reply), pending hit
// ReferenceError opts is not defined (copy-paste in
// setMessageReaction). Both must never recur.
const zkPic = require("../scripts/cmds/assets/zkPic.js");
const pfp = require("../scripts/cmds/pfp.js");

function fakeJpeg() {
	const head = Buffer.alloc(11);
	head[0] = 0xff; head[1] = 0xd8; head[2] = 0xff; head[3] = 0xc0;
	head.writeUInt16BE(8, 4); head[6] = 8;
	head.writeUInt16BE(1080, 7); head.writeUInt16BE(1080, 9);
	return Buffer.concat([head, Buffer.alloc(4000, 7)]);
}
const hang = () => new Promise(() => {});

(async () => {
	// opts regression: only handleMessageRequest may reference opts.
	const actions = fs.readFileSync(path.join(__dirname, "../fb-chat-api/fca-zk/actions.js"), "utf8");
	const reaction = actions.slice(actions.indexOf("function setMessageReaction"), actions.indexOf("function unsendMessage"));
	assert.ok(!/\bopts\b/.test(reaction), "setMessageReaction must not reference opts");

	// Parallel race: hung HD candidate, real fallback still wins fast.
	let t = Date.now();
	const stream = await zkPic.firstRealImage(
		["https://cdn.example/hd.jpg", "https://cdn.example/real.jpg"],
		{ timeoutMs: 300, totalMs: 2000, graceMs: 100,
			fetchImage: (url) => url.includes("hd") ? hang() : Promise.resolve({ buffer: fakeJpeg(), finalUrl: url }) }
	);
	assert.equal(stream.zkUrl, "https://cdn.example/real.jpg");
	assert.ok(Date.now() - t < 1500, "race must not wait for hung candidate");

	// All candidates hang -> null inside total cap, never forever.
	t = Date.now();
	assert.equal(await zkPic.firstRealImage(["https://cdn.example/a.jpg"],
		{ timeoutMs: 200, totalMs: 500, fetchImage: hang }), null);
	assert.ok(Date.now() - t < 1500);

	// _pfp total timeout: hung getUserInfo + hung downloads -> ❌.
	pfp._test.clearCache();
	let reacted = null;
	t = Date.now();
	await pfp._test.run(
		{ api: { getUserInfo: hang },
			message: { reply: () => { throw new Error("must not reply"); },
				reaction: async (e) => { reacted = e; } },
			event: { senderID: "42", threadID: "t", messageID: "m1" }, args: [] },
		{ totalMs: 600, timeoutMs: 200, fetchImage: hang }
	);
	assert.equal(reacted, "❌");
	assert.ok(Date.now() - t < 3000, "pfp must answer inside total cap");

	console.log("zk-pfp-hang-opts ok");
})().catch((e) => { console.error(e); process.exit(1); });
