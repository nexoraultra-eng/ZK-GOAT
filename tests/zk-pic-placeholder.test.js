const assert = require("assert");

// _pfp/_cover placeholder guard (ZK Zihad, 2026-12-24):
// graph picture?width=1080 redirects to the grey silhouette
// (t1.30497-1/84628273_176159830277856_...) even when a real
// profile pic exists. Real CDN pic must win; placeholder never sent.
const zkPic = require("../scripts/cmds/assets/zkPic.js");
const pfp = require("../scripts/cmds/pp.js");
const cover = require("../scripts/cmds/cover.js");

function fakeJpeg(w = 1080, h = 1080, pad = 4000) {
	const head = Buffer.alloc(11);
	head[0] = 0xff; head[1] = 0xd8; head[2] = 0xff; head[3] = 0xc0;
	head.writeUInt16BE(8, 4); head[6] = 8;
	head.writeUInt16BE(h, 7); head.writeUInt16BE(w, 9);
	return Buffer.concat([head, Buffer.alloc(pad, 7)]);
}
const SILHOUETTE = "https://scontent.xx.fbcdn.net/v/t1.30497-1/84628273_176159830277856_972693363922829312_n.jpg?stp=dst-jpg_s1290x1290";

(async () => {
	// Placeholder detection: URL markers + tiny square + non-image.
	assert.equal(zkPic.isPlaceholderUrl(SILHOUETTE), true);
	assert.equal(zkPic.isPlaceholderUrl("https://scontent.xx.fbcdn.net/v/t39.30808-1/real.jpg"), false);
	assert.equal(zkPic.isPlaceholderImage(fakeJpeg(), SILHOUETTE), true);
	assert.equal(zkPic.isPlaceholderImage(fakeJpeg(200, 200, 500), "https://cdn.example/x.jpg"), false); // tiny real pic accepted
	assert.equal(zkPic.isPlaceholderImage(Buffer.from("<html>no</html>"), "https://cdn.example/x.jpg"), true);
	assert.equal(zkPic.isPlaceholderImage(fakeJpeg(), "https://cdn.example/real.jpg"), false);
	assert.deepEqual(zkPic.imageInfo(fakeJpeg(720, 720)), { type: "jpeg", height: 720, width: 720 });

	// HD upgrade of CDN size params.
	assert.match(zkPic.hdUrl("https://scontent.xx.fbcdn.net/a.jpg?stp=dst-jpg_s200x200"), /s1080x1080/);

	// Chain: graph placeholder download rejected, next real wins.
	const tried = [];
	const stream = await zkPic.firstRealImage(
		["https://graph.facebook.com/42/picture?width=720&height=720", "https://cdn.example/real-42.jpg"],
		{ fetchImage: async (url) => { tried.push(url); return url.includes("graph")
			? { buffer: fakeJpeg(1290, 1290, 19000), finalUrl: SILHOUETTE }
			: { buffer: fakeJpeg(), finalUrl: url }; } }
	);
	assert.equal(stream.zkUrl, "https://cdn.example/real-42.jpg");
	assert.equal(tried.length, 2);

	// All placeholder -> null (caller sends honest ❌).
	assert.equal(await zkPic.firstRealImage([SILHOUETTE], { fetchImage: async () => { throw new Error("must not download"); } }), null);

	// _pfp: real CDN profilePicture preferred over graph; HD upgraded.
	pfp._test.clearCache();
	const pfpTried = [];
	let out = null;
	await pfp._test.run(
		{ api: { getUserInfo: async () => ({ "42": { name: "Real User", profilePicture: "https://scontent.xx.fbcdn.net/v/t39.30808-1/real42.jpg?stp=dst-jpg_s200x200", thumbSrc: "https://scontent.xx.fbcdn.net/thumb42.jpg" } }) },
			message: { reply: (t) => { out = t; }, reaction: async () => {} },
			event: { senderID: "1", threadID: "t", messageReply: { messageID: "m", senderID: "42" } }, args: [] },
		{ fetchImage: async (url) => { pfpTried.push(url); return { buffer: fakeJpeg(), finalUrl: url }; } }
	);
	assert.match(pfpTried[0], /real42\.jpg/);
	assert.match(pfpTried[0], /s200x200/); // original signed CDN first
	assert.equal(out.body, "🖼️ Real User\n🆔 42");

	// _pfp: CDN is silhouette + graph redirects to silhouette -> ❌ only.
	pfp._test.clearCache();
	out = null;
	const reactions = [];
	await pfp._test.run(
		{ api: { getUserInfo: async () => ({ "43": { name: "Ghost", profilePicture: SILHOUETTE, thumbSrc: SILHOUETTE } }) },
			message: { reply: (t) => { out = t; }, reaction: async (e) => { reactions.push(e); } },
			event: { senderID: "43", threadID: "t", messageID: "mm" }, args: [] },
		{ fetchImage: async () => ({ buffer: fakeJpeg(1290, 1290, 19000), finalUrl: SILHOUETTE }) }
	);
	assert.equal(out, null);
	assert.deepEqual(reactions, ["⏳", "❌"]);

	// _cover: placeholder CDN skipped, graph cover fallback used.
	cover._test.clearCache();
	out = null;
	await cover._test.run(
		{ api: { getUserInfo: async () => ({ "44": { name: "Cover User", coverPhoto: SILHOUETTE } }) },
			message: { reply: (t) => { out = t; }, reaction: async () => {} },
			event: { senderID: "44", threadID: "t" }, args: [] },
		{ fetchImage: async (url) => ({ buffer: fakeJpeg(2048, 760, 6000), finalUrl: url }),
			fetchJson: async () => ({ cover: { source: "https://cdn.example/real-cover.jpg" } }) }
	);
	assert.equal(out.attachment.zkUrl, "https://cdn.example/real-cover.jpg");

	console.log("zk-pic-placeholder: all pass");
})().catch((e) => { console.error(e); process.exit(1); });
