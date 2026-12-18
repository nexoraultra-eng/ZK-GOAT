"use strict";

/**
 * ZK Bot v2.9.14 — bump wire capture logging tests.
 *
 * The v2.9.12 bump send was acked live but stored no bump
 * marker (nativeVerified=false), so v2.9.14 adds capture
 * logging: always-on "[ZK BumpCap] marker-found" lines for
 * incoming bump markers, plus ZK_BUMP_CAPTURE=1-gated
 * bounded raw-shape lines per incoming message, wired into
 * zkEngine's deliver() so an app-made bump can be diffed.
 *
 * Run: node --test tests/zk-bump-capture-v2914.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const zkBump = require(path.join(FORK, "fb-chat-api/src/zkBump.js"));
const zkEngine = require(path.join(FORK, "fb-chat-api/zkEngine.js"));

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeLog() {
	const lines = [];
	return {
		lines,
		info: (...a) => lines.push(a.join(" ")),
		warn: (...a) => lines.push(a.join(" ")),
		error: (...a) => lines.push(a.join(" "))
	};
}

const BUMPED_EVENT = {
	type: "message",
	messageID: "mid.bumped1",
	senderID: "61572117462630",
	threadID: "4752447851652499",
	body: "original text",
	timestamp: 1797595000000,
	attachments: [],
	messageReply: { messageID: "mid.orig1", senderID: "111", threadID: "4752447851652499", body: "hi" },
	metadata_dataclass: JSON.stringify({ bump: { bumped_message_id: "mid.orig1", bumped_sender_id: "111" } }),
	renderingType: 0,
	replyType: 1
};

test("collectBumpHits returns paths with bounded values; detectBumpMarker unchanged", () => {
	const hits = zkBump.collectBumpHits(BUMPED_EVENT);
	assert.ok(hits.some((h) => h.path === "metadata_dataclass.bump"));
	const bumpHit = hits.find((h) => h.path === "metadata_dataclass.bump");
	assert.match(String(bumpHit.value), /mid\.orig1/);
	assert.deepEqual(
		zkBump.detectBumpMarker(BUMPED_EVENT).paths,
		hits.map((h) => h.path)
	);
	assert.equal(zkBump.detectBumpMarker(BUMPED_EVENT).native, true);
	assert.equal(zkBump.detectBumpMarker({ body: "hi" }).native, false);
});

test("buildBumpCapture carries ids, body presence, reply, dataclass, rendering, scalars", () => {
	const cap = zkBump.buildBumpCapture(BUMPED_EVENT);
	assert.equal(cap.messageID, "mid.bumped1");
	assert.equal(cap.senderID, "61572117462630");
	assert.equal(cap.threadID, "4752447851652499");
	assert.equal(cap.hasBody, true);
	assert.equal(cap.bodyLen, "original text".length);
	assert.equal(cap.reply.messageID, "mid.orig1");
	assert.equal(cap.reply.hasBody, true);
	assert.match(cap.dataclass, /bumped_message_id/);
	assert.equal(cap.rendering.renderingType, 0);
	assert.equal(cap.rendering.replyType, 1);
	assert.ok(cap.bumpHits.length > 0);
	assert.equal(cap.scalars.messageID, "mid.bumped1");
	assert.equal(cap.scalars.body, undefined, "body text is never copied into the capture");
	assert.ok(cap.keys.includes("metadata_dataclass"));
});

test("buildBumpCapture dumps raw LS rows and flags unknown indexes", () => {
	const row = [];
	row[0] = "mid.raw1";
	row[13] = 7; // rendering type slot
	row[67] = JSON.stringify({ bump: { bumped_message_id: "mid.orig1" } });
	row[95] = "mystery-field";
	const cap = zkBump.buildBumpCapture({ type: "message", messageID: "mid.raw1", raw: row });
	assert.ok(Array.isArray(cap.raw));
	const dump = cap.raw.find((p) => p.source === "raw");
	assert.equal(dump.kind, "array");
	assert.equal(dump.indexes["13"], 7);
	assert.deepEqual(dump.unknownIndexes, ["95"]);

	const numeric = zkBump.buildBumpCapture({ type: "message", messageID: "m", "3": "x", "99": "y" });
	const evDump = numeric.raw.find((p) => p.source === "event");
	assert.equal(evDump.indexes["3"], "x");
	assert.deepEqual(evDump.unknownIndexes, ["99"]);
});

test("capture never includes sensitive key values", () => {
	const cap = zkBump.buildBumpCapture({
		type: "message",
		messageID: "m1",
		body: "hi",
		fb_dtsg: "SECRET-DTSG",
		xs: "SECRET-XS",
		access_token: "SECRET-TOKEN",
		metadata_dataclass: JSON.stringify({ bump: { bumped_message_id: "m0" }, fb_dtsg: "SECRET-DC" })
	});
	const line = zkBump.formatBumpCaptureLine({
		type: "message", messageID: "m1", fb_dtsg: "SECRET-DTSG", xs: "SECRET-XS"
	});
	assert.equal(cap.scalars.fb_dtsg, undefined);
	assert.equal(cap.scalars.xs, undefined);
	assert.equal(cap.scalars.access_token, undefined);
	assert.ok(!line.includes("SECRET"), "no credential material in capture lines");
});

test("formatBumpCaptureLine is one bounded [ZK BumpCap] line; truncation works", () => {
	const huge = { type: "message", messageID: "m1", body: "x".repeat(5000) };
	for (let i = 0; i < 200; i++) huge[`field_${i}`] = "y".repeat(200);
	huge.metadata_dataclass = JSON.stringify({ blob: "z".repeat(5000) });
	const line = zkBump.formatBumpCaptureLine(huge);
	assert.ok(line.startsWith("[ZK BumpCap] "));
	assert.ok(!line.includes("\n"), "single line");
	assert.ok(line.length <= zkBump.BUMP_CAPTURE_MAX_LEN, `line capped at ${zkBump.BUMP_CAPTURE_MAX_LEN}`);
	assert.ok(line.endsWith("…[truncated]"), "truncation marker present");

	const small = zkBump.formatBumpCaptureLine(BUMPED_EVENT);
	assert.ok(small.length <= zkBump.BUMP_CAPTURE_MAX_LEN);
	assert.doesNotThrow(() => JSON.parse(small.slice("[ZK BumpCap] ".length)));
});

test("ZK_BUMP_CAPTURE gate: off by default, on with 1/true", () => {
	assert.equal(zkBump.isBumpCaptureEnabled({}), false);
	assert.equal(zkBump.isBumpCaptureEnabled({ ZK_BUMP_CAPTURE: "0" }), false);
	assert.equal(zkBump.isBumpCaptureEnabled({ ZK_BUMP_CAPTURE: "" }), false);
	assert.equal(zkBump.isBumpCaptureEnabled({ ZK_BUMP_CAPTURE: "1" }), true);
	assert.equal(zkBump.isBumpCaptureEnabled({ ZK_BUMP_CAPTURE: "true" }), true);
});

test("captureIncomingBump: marker-found always-on, full capture gated", () => {
	// No marker + gate off: silent.
	{
		const log = fakeLog();
		const out = zkBump.captureIncomingBump(
			{ type: "message", messageID: "m1", body: "hi" },
			{ env: {}, log }
		);
		assert.deepEqual(out, { marker: false, captured: false, paths: [] });
		assert.equal(log.lines.length, 0);
	}
	// Marker + gate off: marker-found line only.
	{
		const log = fakeLog();
		const out = zkBump.captureIncomingBump(BUMPED_EVENT, { env: {}, log });
		assert.equal(out.marker, true);
		assert.equal(out.captured, false);
		assert.ok(out.paths.includes("metadata_dataclass.bump"));
		assert.equal(log.lines.length, 1);
		assert.match(log.lines[0], /\[ZK BumpCap\] marker-found/);
		assert.match(log.lines[0], /metadata_dataclass\.bump/);
	}
	// Gate on: marker line + full capture line.
	{
		const log = fakeLog();
		const out = zkBump.captureIncomingBump(BUMPED_EVENT, { env: { ZK_BUMP_CAPTURE: "1" }, log });
		assert.equal(out.marker, true);
		assert.equal(out.captured, true);
		assert.equal(log.lines.length, 2);
		assert.match(log.lines[1], /^\S+ \[ZK BumpCap\] \{/);
		assert.match(log.lines[1], /"messageID":"mid\.bumped1"/);
	}
	// Gate on + plain message: capture line, no marker line.
	{
		const log = fakeLog();
		const out = zkBump.captureIncomingBump(
			{ type: "message", messageID: "m2", body: "hello" },
			{ env: { ZK_BUMP_CAPTURE: "1" }, log }
		);
		assert.equal(out.marker, false);
		assert.equal(out.captured, true);
		assert.equal(log.lines.length, 1);
	}
	// Gate on + non-message noise (typing): not captured.
	{
		const log = fakeLog();
		const out = zkBump.captureIncomingBump(
			{ type: "typ", threadID: "1" },
			{ env: { ZK_BUMP_CAPTURE: "1" }, log }
		);
		assert.equal(out.captured, false);
		assert.equal(log.lines.length, 0);
	}
});

test("captureIncomingBump never throws (circular, garbage, throwing log)", () => {
	const circular = { type: "message", messageID: "m1", body: "x" };
	circular.self = circular;
	circular.bump = { bumped_message_id: "m0", loop: circular };
	assert.doesNotThrow(() => zkBump.captureIncomingBump(circular, { env: { ZK_BUMP_CAPTURE: "1" }, log: fakeLog() }));
	assert.doesNotThrow(() => zkBump.captureIncomingBump(null, { env: {}, log: fakeLog() }));
	assert.doesNotThrow(() => zkBump.captureIncomingBump("nope", { env: {}, log: fakeLog() }));
	const throwingLog = { info: () => { throw new Error("log boom"); } };
	assert.doesNotThrow(() => zkBump.captureIncomingBump(BUMPED_EVENT, { env: { ZK_BUMP_CAPTURE: "1" }, log: throwingLog }));
	assert.doesNotThrow(() => zkBump.formatBumpCaptureLine(circular));
});

/* ---------------- zkEngine deliver() wiring ---------------- */

function makeFakeNxApi() {
	const api = {
		_listenCallback: null,
		getCurrentUserID: () => "100000000000001",
		getAppState: () => [],
		setOptions: () => {},
		sendMessage: async () => ({ messageID: "mid.1" }),
		listenMqtt: (callback) => {
			api._listenCallback = callback;
			const emitter = new EventEmitter();
			emitter.stopListening = (cb) => { if (cb) cb(); };
			emitter.stopListeningAsync = async () => {};
			api.stopListening = emitter.stopListening;
			return emitter;
		}
	};
	return api;
}

test("zkEngine deliver: marker-found logged always-on, message still delivered", async () => {
	const nxApi = makeFakeNxApi();
	const log = fakeLog();
	const api = zkEngine.adaptApi(nxApi, { env: {}, log }, "nx");
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(5);
	nxApi._listenCallback(null, BUMPED_EVENT);
	assert.ok(received.some((r) => r.event && r.event.messageID === "mid.bumped1"), "message delivered");
	assert.ok(log.lines.some((l) => l.includes("[ZK BumpCap] marker-found")), "marker-found logged without env");
	assert.ok(!log.lines.some((l) => /\[ZK BumpCap\] \{/.test(l)), "no full capture while gate off");
	await api.stopListeningAsync();
});

test("zkEngine deliver: ZK_BUMP_CAPTURE=1 logs bounded capture line per message", async () => {
	const nxApi = makeFakeNxApi();
	const log = fakeLog();
	const api = zkEngine.adaptApi(nxApi, { env: { ZK_BUMP_CAPTURE: "1" }, log }, "nx");
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(5);
	nxApi._listenCallback(null, { type: "message", messageID: "m9", threadID: "1", senderID: "2", body: "_ping" });
	assert.ok(received.some((r) => r.event && r.event.messageID === "m9"));
	const capLines = log.lines.filter((l) => l.includes("[ZK BumpCap] {"));
	assert.equal(capLines.length, 1);
	assert.ok(capLines[0].length <= zkBump.BUMP_CAPTURE_MAX_LEN + 16, "bounded (log prefix allowed)");
	await api.stopListeningAsync();
});

test("zkEngine deliver: capture failure cannot break message handling", async () => {
	const nxApi = makeFakeNxApi();
	const log = {
		lines: [],
		info: (...a) => {
			const line = a.join(" ");
			if (line.includes("[ZK BumpCap]")) throw new Error("capture log boom");
			log.lines.push(line);
		},
		warn: () => {},
		error: () => {}
	};
	const api = zkEngine.adaptApi(nxApi, { env: { ZK_BUMP_CAPTURE: "1" }, log }, "nx");
	const received = [];
	api.listenMqtt((err, event) => received.push({ err, event }));
	await tick(5);
	assert.doesNotThrow(() => nxApi._listenCallback(null, BUMPED_EVENT));
	assert.ok(received.some((r) => r.event && r.event.messageID === "mid.bumped1"), "message still delivered despite capture failure");
	await api.stopListeningAsync();
});
