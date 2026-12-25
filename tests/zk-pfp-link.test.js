const assert = require("assert");

// _pfp v1.2 (ZK Zihad): profile-link / username / pp alias,
// ⏳ -> ✅ / ❌ reactions, token-free graph 512 fallback.
const pfp = require("../scripts/cmds/pfp.js");
assert.equal(pfp.config.author, "ZK Zihad");
assert.ok(pfp.config.aliases.includes("pp"), "pp alias");
assert.ok(pfp.config.aliases.includes("dp"), "dp alias kept");

const parse = pfp._test.parseProfileLink;
assert.deepEqual(parse("https://www.facebook.com/profile.php?id=100012345678"), { uid: "100012345678" });
assert.deepEqual(parse("https://m.facebook.com/profile.php?id=100012345678&ref=x"), { uid: "100012345678" });
assert.deepEqual(parse("https://facebook.com/people/Some-Name/100012345678"), { uid: "100012345678" });
assert.deepEqual(parse("https://www.facebook.com/some.username"), { username: "some.username" });
assert.deepEqual(parse("https://fb.com/100012345678"), { uid: "100012345678" });
assert.equal(parse("https://www.facebook.com/groups/123456"), null);
assert.equal(parse("https://example.com/some.username"), null);
assert.equal(parse("not a link"), null);
assert.equal(parse("https://www.facebook.com/profile.php?id=abc"), null);

function fakeJpeg() {
	const head = Buffer.alloc(11);
	head[0]=0xff; head[1]=0xd8; head[2]=0xff; head[3]=0xc0;
	head.writeUInt16BE(8,4); head[6]=8; head.writeUInt16BE(512,7); head.writeUInt16BE(512,9);
	return Buffer.concat([head, Buffer.alloc(4000, 7)]);
}

(async () => {
	const streamed = [];
	const fetchImage = async (url) => { streamed.push(url); return { buffer: fakeJpeg(), finalUrl: url }; };
	// Username resolves to uid through getUserInfo.
	const api = {
		getUserInfo: async (ids) => ids[0] === "some.username"
			? { "some.username": { id: "1000999888777", name: "Some User" } }
			: { [ids[0]]: { name: "Some User", profilePicture: `https://cdn.example/${ids[0]}.jpg` } }
	};
	async function run(event, args, apiImpl = api, deps = {}) {
		let out = null; const reactions = [];
		const message = { reply: (t) => { out = t; }, reaction: async (e) => { reactions.push(e); } };
		const sent = await pfp._test.run({ api: apiImpl, message, event: { messageID: "mm", ...event }, args }, { fetchImage, ...deps });
		await new Promise((r) => setImmediate(r)); // flush fire-and-forget reactions
		return { out, reactions, sent };
	}

	pfp._test.clearCache(); streamed.length = 0;
	let r = await run({ senderID: "1", threadID: "t" }, ["https://www.facebook.com/profile.php?id=100012345678"]);
	assert.equal(streamed[0], "https://cdn.example/100012345678.jpg");
	assert.deepEqual(r.reactions, ["⏳", "✅"]);

	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t" }, ["https://www.facebook.com/some.username"]);
	assert.equal(streamed[0], "https://cdn.example/1000999888777.jpg", "username resolved to uid CDN pic");

	// Unresolvable username: graph-by-username 512 fallback.
	pfp._test.clearCache(); streamed.length = 0;
	r = await run({ senderID: "1", threadID: "t" }, ["https://facebook.com/ghost.user"],
		{ getUserInfo: async () => ({}) });
	assert.equal(streamed[0], "https://graph.facebook.com/ghost.user/picture?width=1080&height=1080");
	assert.equal(r.sent, 1);

	// Bad link -> ❌ only, no reply.
	pfp._test.clearCache();
	r = await run({ senderID: "1", threadID: "t" }, ["https://example.com/x"]);
	assert.equal(r.out, null);
	assert.deepEqual(r.reactions, ["⏳", "❌"]);

	// Placeholder graph result rejected -> ❌.
	pfp._test.clearCache();
	r = await run({ senderID: "1", threadID: "t" }, ["100012345678"],
		{ getUserInfo: async () => ({}) },
		{ fetchImage: async (url) => ({ buffer: fakeJpeg(), finalUrl: "https://scontent.xx.fbcdn.net/v/t1.30497-1/84628273_176159830277856_972693363922829312_n.jpg" }), timeoutMs: 50 });
	assert.equal(r.out, null);
	assert.deepEqual(r.reactions, ["⏳", "❌"]);

	console.log("pfp link/username/alias/reactions OK");
})().catch((err) => { console.error(err); process.exit(1); });

// normalizeUser raw pic fields + exact placeholder (2026-12-24 sent=0)
const { normalizeUser } = require("../fb-chat-api/fca-zk/info.js");
assert.equal(normalizeUser({ id: "1", profile_pic_url: "https://cdn.example/a.jpg" }, "1").profilePicture, "https://cdn.example/a.jpg");
assert.equal(normalizeUser({ id: "1", profilePictureUrl: "https://cdn.example/b.jpg" }, "1").profilePicture, "https://cdn.example/b.jpg");
assert.equal(normalizeUser({ id: "1", avatar_url: "https://cdn.example/c.jpg" }, "1").profilePicture, "https://cdn.example/c.jpg");
assert.equal(normalizeUser({ id: "1", picture: { data: { url: "https://cdn.example/d.jpg" } } }, "1").profilePicture, "https://cdn.example/d.jpg");
const zkPic = require("../scripts/cmds/assets/zkPic.js");
assert.equal(zkPic.isPlaceholderUrl("https://scontent.xx.fbcdn.net/v/t1.30497-1/realpic_n.jpg"), false, "t1 bucket alone is not placeholder");
assert.equal(zkPic.isPlaceholderUrl("https://scontent.xx.fbcdn.net/v/t1.30497-1/84628273_176159830277856_972693363922829312_n.jpg"), true);
const avif = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypavif"), Buffer.alloc(4000, 7)]);
assert.equal(zkPic.isPlaceholderImage(avif, "https://graph.facebook.com/1/picture?width=512"), false, "avif real pic accepted");
assert.equal(zkPic.isPlaceholderImage(Buffer.alloc(4000, 7), "https://x/y", "image/jpeg"), false, "image content-type accepted");
assert.equal(zkPic.isPlaceholderImage(Buffer.from("<html>no</html>"), "https://x/y", "text/html"), true);
console.log("pfp raw-fields/exact-placeholder OK");
