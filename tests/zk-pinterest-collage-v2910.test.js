"use strict";

/**
 * ZK Bot v2.9.10/v2.9.11 — Pinterest/TikTok preview collages.
 * v2.9.11: landscape 5x2 geometry (1648x664, 320px cells,
 * r28 badges inset 10px) so Messenger preview cropping no
 * longer hides numbers 1-2.
 *
 * Covers: numbered collage builder (grid dimensions,
 * number badges, placeholders, video play badge), CDN
 * thumbnail downscaling, poster selection, list+attachment
 * send shape, "next" page collage, split-send fallback,
 * canvas-unavailable thumbnail fallback, and TikTok cover
 * collages. All network calls are faked with real PNG
 * fixture thumbnails rendered by canvas.
 *
 * Run: node --test tests/zk-pinterest-collage-v2910.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const Canvas = require("canvas");

const FORK = path.join(__dirname, "..");

global.GoatBot = global.GoatBot || {
  config: { prefix: "_" },
  onReply: new Map()
};

const zkCollage = require(path.join(FORK, "scripts/cmds/assets/zkCollage.js"));
const pinterest = require(path.join(FORK, "scripts/cmds/pinterest.js"));
const tiktok = require(path.join(FORK, "scripts/cmds/tiktok.js"));

const EVENT = { senderID: "999", threadID: "123", isGroup: true, messageID: "m1" };

function fakeMessage(behavior) {
  const replies = [];
  return {
    replies,
    reply: async (payload) => {
      if (behavior) await behavior(payload, replies.length);
      replies.push(payload);
      return { messageID: `r${replies.length}` };
    }
  };
}

function replyText(message, index = 0) {
  const payload = message.replies[index];
  return typeof payload === "string" ? payload : payload?.body || "";
}

function makeResponse({ status = 200, json, text, buffer, headers = {}, url = "" } = {}) {
  const bodyText = text ?? (json !== undefined ? JSON.stringify(json) : "");
  const bodyBuffer = buffer || Buffer.from(bodyText);
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (!headerMap.has("content-type")) headerMap.set("content-type", json !== undefined ? "application/json" : "text/plain");
  if (!headerMap.has("content-length")) headerMap.set("content-length", String(bodyBuffer.length));
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (name) => headerMap.get(String(name).toLowerCase()) || null },
    text: async () => bodyText,
    arrayBuffer: async () => bodyBuffer.buffer.slice(bodyBuffer.byteOffset, bodyBuffer.byteOffset + bodyBuffer.byteLength),
    body: Readable.from([bodyBuffer])
  };
}

/** Real PNG fixture thumbnail (solid color), like a pin preview. */
function makeThumbPng(color = "#3366cc", w = 120, h = 160) {
  const canvas = Canvas.createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  return canvas.toBuffer("image/png");
}

async function pixelAt(buffer, x, y) {
  const img = await Canvas.loadImage(buffer);
  const canvas = Canvas.createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const [r, g, b] = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
  return { r, g, b, width: img.width, height: img.height };
}

// ---------- collage builder ----------

test("collage: layout is a LANDSCAPE 5x2 grid for 10 items with badges fully inside cells", () => {
  const layout = zkCollage.layoutCollage(10);
  assert.equal(layout.cols, 5);
  assert.equal(layout.rows, 2);
  assert.equal(layout.width, 1648); // 8*2 + 320*5 + 8*4 (v2.9.17 clarity restore)
  assert.equal(layout.height, 664); // 8*2 + 320*2 + 8
  assert.ok(layout.width > layout.height, "landscape: width exceeds height so Messenger preview does not crop");
  assert.equal(layout.cells.length, 10);
  assert.equal(layout.cells[0].number, 1);
  assert.equal(layout.cells[9].number, 10);
  assert.ok(layout.cells[1].x > layout.cells[0].x, "second cell is in column 2");
  assert.equal(layout.cells[4].y, layout.cells[0].y, "fifth cell is still row 1");
  assert.ok(layout.cells[5].y > layout.cells[0].y, "sixth cell starts row 2");
  assert.equal(layout.cells[5].x, layout.cells[0].x, "sixth cell wraps to column 1");
  assert.equal(layout.cells[0].badge.r, 28);
  assert.equal(layout.cells[0].badge.inset, 10);
  assert.equal(layout.cellW, 320);
  assert.equal(layout.cellH, 320);

  // Every badge (esp. 1 and 2, previously cropped) lies
  // fully inside its cell and fully inside the canvas.
  for (const cell of layout.cells) {
    const b = cell.badge;
    assert.ok(b.x - b.r >= cell.x, `badge ${cell.number} left edge inside cell`);
    assert.ok(b.y - b.r >= cell.y, `badge ${cell.number} top edge inside cell`);
    assert.ok(b.x + b.r <= cell.x + cell.w, `badge ${cell.number} right edge inside cell`);
    assert.ok(b.y + b.r <= cell.y + cell.h, `badge ${cell.number} bottom edge inside cell`);
    assert.ok(b.x - b.r >= 0 && b.y - b.r >= 0, `badge ${cell.number} not clipped by canvas origin`);
    assert.ok(b.x + b.r <= layout.width && b.y + b.r <= layout.height, `badge ${cell.number} not clipped by canvas edge`);
    const p = cell.play;
    assert.ok(p.x - p.r >= cell.x && p.y - p.r >= cell.y, `play badge ${cell.number} inside cell`);
    assert.ok(p.x + p.r <= cell.x + cell.w && p.y + p.r <= cell.y + cell.h, `play badge ${cell.number} inside cell`);
  }
  assert.equal(layout.cells[0].badge.x - layout.cells[0].badge.r, layout.cells[0].x + 10, "badge 1 inset 10px from cell left");
  assert.equal(layout.cells[1].badge.x - layout.cells[1].badge.r, layout.cells[1].x + 10, "badge 2 inset 10px from cell left");

  assert.equal(zkCollage.layoutCollage(1).cols, 1);
  assert.equal(zkCollage.layoutCollage(1).rows, 1);
  assert.equal(zkCollage.layoutCollage(3).cols, 3);
  assert.equal(zkCollage.layoutCollage(3).rows, 1);
  assert.equal(zkCollage.layoutCollage(4).cols, 2);
  assert.equal(zkCollage.layoutCollage(4).rows, 2);
  assert.equal(zkCollage.layoutCollage(5).cols, 3);
  assert.equal(zkCollage.layoutCollage(5).rows, 2);
  assert.equal(zkCollage.layoutCollage(9).cols, 5);
  assert.equal(zkCollage.layoutCollage(9).rows, 2);
  assert.equal(zkCollage.layoutCollage(0).cells.length, 0);
});

test("collage: builds JPEG from fixture thumbnails with number badges drawn", async () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    buffer: makeThumbPng(i % 2 ? "#228833" : "#3366cc"),
    number: i + 1
  }));
  const collage = await zkCollage.buildNumberedCollage(items);
  assert.equal(collage.reason, "ok");
  assert.equal(collage.drawn, 10);
  assert.equal(collage.placeholders, 0);
  assert.equal(collage.width, 1648);
  assert.equal(collage.height, 664);
  assert.ok(collage.width > collage.height, "rendered collage is landscape");
  assert.equal(collage.buffer[0], 0xff, "JPEG magic");
  assert.equal(collage.buffer[1], 0xd8, "JPEG magic");

  const cell = collage.cells[0];
  const imgInfo = await pixelAt(collage.buffer, cell.badge.x, cell.badge.y - cell.badge.r + 6);
  assert.equal(imgInfo.width, 1648);
  assert.equal(imgInfo.height, 664);
  // Top inner part of the badge circle is the red badge fill
  // (the white digit does not reach there).
  assert.ok(imgInfo.r > 130 && imgInfo.g < 90 && imgInfo.b < 90, `badge 1 pixel red-ish, got ${JSON.stringify(imgInfo)}`);

  // Badge 2 (previously cut off by Messenger cropping) is
  // rendered and visible at its new landscape position.
  const cellB2 = collage.cells[1];
  const badge2 = await pixelAt(collage.buffer, cellB2.badge.x, cellB2.badge.y - cellB2.badge.r + 6);
  assert.ok(badge2.r > 130 && badge2.g < 90 && badge2.b < 90, `badge 2 pixel red-ish, got ${JSON.stringify(badge2)}`);
  assert.ok(cellB2.badge.x - cellB2.badge.r >= 0 && cellB2.badge.y - cellB2.badge.r >= 0, "badge 2 within canvas bounds");
  assert.ok(cellB2.badge.x + cellB2.badge.r <= collage.width && cellB2.badge.y + cellB2.badge.r <= collage.height, "badge 2 not clipped");

  // Cell 2 center keeps its own thumbnail color (green).
  const cell2 = collage.cells[1];
  const center = await pixelAt(collage.buffer, cell2.x + cell2.w / 2, cell2.y + cell2.h / 2);
  assert.ok(center.g > 90 && center.g > center.r, `cell 2 green-ish, got ${JSON.stringify(center)}`);
});

test("collage: failed thumbnail becomes a placeholder cell, others still draw", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("good")) return makeResponse({ buffer: makeThumbPng("#cc3333"), headers: { "content-type": "image/png" }, url: String(url) });
    return makeResponse({ status: 404, text: "gone" });
  };
  const collage = await zkCollage.buildNumberedCollage(
    [
      { url: "https://cdn.test/good1.png", number: 1 },
      { url: "https://cdn.test/bad2.png", number: 2 },
      { buffer: Buffer.from("not an image"), number: 3 }
    ],
    { fetchImpl }
  );
  assert.equal(collage.drawn, 1);
  assert.equal(collage.placeholders, 2);
  assert.equal(collage.fetched, 2, "good png + undecodable buffer both fetched");
  assert.ok(collage.buffer?.length > 0, "collage still produced");
});

test("collage: video cells get a play badge", async () => {
  const collage = await zkCollage.buildNumberedCollage([
    { buffer: makeThumbPng("#ffcc00"), number: 1, video: true }
  ]);
  assert.equal(collage.drawn, 1);
  const cell = collage.cells[0];
  assert.equal(cell.play.r, 24);
  assert.equal(cell.play.x + cell.play.r, cell.x + cell.w - 10, "play badge inset 10px from cell right");
  assert.equal(cell.play.y + cell.play.r, cell.y + cell.h - 10, "play badge inset 10px from cell bottom");
  // Top inner part of the play-badge circle (bottom-right):
  // translucent black over yellow reads much darker than yellow.
  const px = await pixelAt(collage.buffer, cell.play.x, cell.play.y - cell.play.r + 6);
  assert.ok(px.r < 150, `play badge darkens the corner, got ${JSON.stringify(px)}`);
});

test("collage: canvas unavailable falls back to separate thumbnail files", async () => {
  const items = [
    { buffer: makeThumbPng("#111111"), number: 1 },
    { buffer: makeThumbPng("#222222"), number: 2 }
  ];
  const preview = await zkCollage.buildPreviewFiles(items, { canvasImpl: null, cleanupDelayMs: 0 });
  assert.equal(preview.kind, "thumbs");
  assert.equal(preview.files.length, 2);
  for (const file of preview.files) assert.ok(fs.existsSync(file), `thumb file exists: ${file}`);
  await Promise.all(preview.files.map((f) => fs.promises.rm(f, { force: true })));

  const none = await zkCollage.buildPreviewFiles(
    [{ url: "https://cdn.test/x.png", number: 1 }],
    { fetchImpl: async () => makeResponse({ status: 500, text: "down" }) }
  );
  assert.equal(none.kind, "none");
  assert.deepEqual(none.files, []);
});

test("sendBodyWithPreview: combined send, then split fallback on failure", async () => {
  const thumb = makeThumbPng("#445566");
  const preview = await zkCollage.buildPreviewFiles([{ buffer: thumb, number: 1 }], { cleanupDelayMs: 0 });
  assert.equal(preview.kind, "collage");

  const okMessage = fakeMessage();
  const combined = await zkCollage.sendBodyWithPreview(okMessage, "list body", preview.files, { cleanupDelayMs: 0 });
  assert.equal(combined.mode, "combined");
  assert.equal(okMessage.replies.length, 1);
  assert.equal(okMessage.replies[0].body, "list body");
  assert.ok(okMessage.replies[0].attachment, "attachment rides with the body");
  assert.deepEqual(combined.messageIDs, ["r1"]);

  // Combined send refuses (body+attachment together) → split.
  const preview2 = await zkCollage.buildPreviewFiles([{ buffer: thumb, number: 1 }], { cleanupDelayMs: 0 });
  const splitMessage = fakeMessage(async (payload) => {
    if (payload && typeof payload === "object" && payload.body && payload.attachment) {
      throw new Error("combined send refused");
    }
  });
  const split = await zkCollage.sendBodyWithPreview(splitMessage, "list body", preview2.files, { cleanupDelayMs: 0 });
  assert.equal(split.mode, "split");
  assert.equal(splitMessage.replies.length, 2);
  // v2.9.75 spec change: titles FIRST, collage right
  // after (Ohio screenshot showed only the collage).
  assert.equal(splitMessage.replies[0], "list body", "titles first");
  assert.ok(splitMessage.replies[1].attachment && !splitMessage.replies[1].body, "then the collage");
  assert.deepEqual(split.messageIDs, ["r1", "r2"]);

  const textOnly = await zkCollage.sendBodyWithPreview(fakeMessage(), "plain", [], { cleanupDelayMs: 0 });
  assert.equal(textOnly.mode, "text");

  // Preview lands but the list text fails: session survives
  // on the preview message instead of throwing.
  const preview3 = await zkCollage.buildPreviewFiles([{ buffer: thumb, number: 1 }], { cleanupDelayMs: 0 });
  const bodyFailMessage = fakeMessage(async (payload) => {
    if (typeof payload === "string") throw new Error("text send refused");
    if (payload && typeof payload === "object" && payload.body && payload.attachment) {
      throw new Error("combined send refused");
    }
  });
  const survived = await zkCollage.sendBodyWithPreview(bodyFailMessage, "list body", preview3.files, { cleanupDelayMs: 0 });
  assert.equal(survived.mode, "split-body-failed");
  assert.deepEqual(survived.messageIDs, ["r1"]);
  assert.equal(survived.sent.messageID, "r1");
});

// ---------- pinterest thumbnail/poster selection ----------

test("pinterest: thumbnail URL prefers 736x (sharp preview) and downscales CDN variants", () => {
  const { pinThumbUrl, pinPosterUrl, downscalePinCdnUrl } = pinterest._test;
  assert.equal(
    pinThumbUrl({ images: { "474x": { url: "https://i.pinimg.com/474x/a.jpg" }, "736x": { url: "https://i.pinimg.com/736x/a.jpg" } } }),
    "https://i.pinimg.com/736x/a.jpg"
  );
  assert.equal(
    pinThumbUrl({ images: { "736x": { url: "https://i.pinimg.com/736x/ab/cd/a.jpg" } } }),
    "https://i.pinimg.com/736x/ab/cd/a.jpg"
  );
  assert.equal(
    pinThumbUrl({ images: { orig: { url: "https://i.pinimg.com/originals/ab/cd/a.jpg" } } }),
    "https://i.pinimg.com/736x/ab/cd/a.jpg"
  );
  assert.equal(downscalePinCdnUrl("https://i.pinimg.com/originals/a.jpg"), "https://i.pinimg.com/736x/a.jpg");
  assert.equal(pinThumbUrl({}), "");

  // Poster: pin image wins; rendition thumbnail is the fallback.
  assert.equal(
    pinPosterUrl({ images: { "736x": { url: "https://i.pinimg.com/736x/p.jpg" } }, videos: { video_list: {} } }),
    "https://i.pinimg.com/736x/p.jpg"
  );
  assert.equal(
    pinPosterUrl({ videos: { video_list: { V_720P: { url: "https://v.pinimg.com/v.mp4", thumbnail: "https://i.pinimg.com/736x/cover.jpg" } } } }),
    "https://i.pinimg.com/736x/cover.jpg"
  );
  assert.equal(pinPosterUrl({ videos: { video_list: { V_720P: { url: "https://v.pinimg.com/v.mp4" } } } }), "");
});

// ---------- pinterest list flows ----------

function pinterestFetchImpl() {
  const mkPin = (i) => ({
    type: "pin",
    id: `pin${i}`,
    title: `Cat ${i}`,
    images: { "736x": { url: `https://i.pinimg.com/736x/cat${i}.jpg` } },
    pinner: { username: "catlover" }
  });
  const page1 = Array.from({ length: 12 }, (_, i) => mkPin(i + 1));
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("BaseSearchResource")) {
      const data = JSON.parse(decodeURIComponent(u.split("data=")[1]));
      if (data.options.scope === "videos") {
        const vpin = {
          ...mkPin(7),
          videos: { video_list: { V_720P: { url: "https://v1.pinimg.com/videos/cat.mp4", width: 720, height: 1280, duration: 5000 } } }
        };
        return makeResponse({ json: { resource_response: { data: { results: [vpin] }, bookmark: null } } });
      }
      return makeResponse({ json: { resource_response: { data: { results: page1 }, bookmark: "bm-page-2" } } });
    }
    if (u.endsWith(".mp4")) return makeResponse({ buffer: Buffer.from("mp4data"), headers: { "content-type": "video/mp4" }, url: u });
    if (u.includes("i.pinimg.com")) {
      return makeResponse({ buffer: makeThumbPng("#3366cc"), headers: { "content-type": "image/png" }, url: u });
    }
    return makeResponse({ status: 404, text: "nope" });
  };
  return fetchImpl;
}

test("pinterest: list sends collage attachment with the list body; next page has its own collage", async () => {
  const fetchImpl = pinterestFetchImpl();
  const registry = new Map();
  const message = fakeMessage();
  await pinterest._test.run(
    { event: EVENT, args: ["cat"], message, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.equal(message.replies.length, 1, "one combined message");
  assert.ok(message.replies[0].attachment, "collage attachment present");
  assert.match(replyText(message), /1\. Cat 1/);
  assert.match(replyText(message), /10\. Cat 10/);
  assert.equal(registry.size, 1);
  const session = [...registry.values()][0];
  assert.equal(session.pins.length, 10);

  // Reply number still sends the chosen image.
  const imgMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "3" }, message: imgMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.ok(imgMessage.replies[0].attachment, "number reply sends the image");

  // "next" page also carries a collage.
  const nextMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: nextMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.equal(nextMessage.replies.length, 1);
  assert.ok(nextMessage.replies[0].attachment, "next page collage present");
  assert.match(replyText(nextMessage), /page 2/);
  assert.match(replyText(nextMessage), /1\. Cat 11/);
});

test("pinterest: -v list collage uses video posters; number reply sends the video", async () => {
  const fetchImpl = pinterestFetchImpl();
  const registry = new Map();
  const message = fakeMessage();
  await pinterest._test.run(
    { event: EVENT, args: ["-v", "cat"], message, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.ok(message.replies[0].attachment, "video poster collage present");
  assert.match(replyText(message), /🎬 Cat 7/);
  const session = [...registry.values()][0];
  assert.equal(session.mode, "video");

  const vMessage = fakeMessage();
  await pinterest._test.handleReply(
    { event: { ...EVENT, body: "1" }, message: vMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.ok(vMessage.replies[0].attachment, "number reply sends the video file");
});

test("pinterest: combined send failure splits into collage + list, both reply-able", async () => {
  const fetchImpl = pinterestFetchImpl();
  const registry = new Map();
  const message = fakeMessage(async (payload) => {
    if (payload && typeof payload === "object" && payload.body && payload.attachment) {
      throw new Error("combined send refused");
    }
  });
  await pinterest._test.run(
    { event: EVENT, args: ["cat"], message, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.equal(message.replies.length, 2, "list message + collage message");
  // v2.9.75 spec change: titles first, collage after.
  assert.match(replyText(message, 0), /1\. Cat 1/);
  assert.ok(message.replies[1].attachment, "second message is the collage");
  assert.equal(registry.size, 2, "both message IDs registered");

  // Replying to the collage message itself also works.
  const collageSession = registry.get("r2"); // v2.9.75: collage is the second split message
  assert.ok(collageSession, "collage message registered");
  const unsent = [];
  const imgMessage = fakeMessage();
  await pinterest._test.handleReply(
    {
      event: { ...EVENT, body: "2" },
      message: imgMessage,
      Reply: collageSession,
      api: { unsendMessage: async (id) => { unsent.push(id); } }
    },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.ok(imgMessage.replies[0].attachment, "reply to collage sends the image");
  assert.deepEqual(new Set(unsent), new Set(["r1", "r2"]), "both list messages unsent");
});

test("pinterest: undecodable thumbnails degrade to the plain text list", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("BaseSearchResource")) {
      const pins = Array.from({ length: 3 }, (_, i) => ({
        type: "pin",
        id: `p${i}`,
        title: `Dog ${i + 1}`,
        images: { "736x": { url: `https://i.pinimg.com/736x/dog${i}.jpg` } }
      }));
      return makeResponse({ json: { resource_response: { data: { results: pins }, bookmark: null } } });
    }
    return makeResponse({ buffer: Buffer.from("jpg"), headers: { "content-type": "image/jpeg" }, url: u });
  };
  const registry = new Map();
  const message = fakeMessage();
  await pinterest._test.run(
    { event: EVENT, args: ["dog"], message, commandName: "pinterest" },
    { fetchImpl, cleanupDelayMs: 0, onReplyRegistry: registry }
  );
  assert.equal(typeof message.replies[0], "string", "plain text list");
  assert.match(replyText(message), /1\. Dog 1/);
  assert.equal(registry.size, 1);
});

// ---------- tiktok collage ----------

test("tiktok: search list carries a cover collage; coverless videos stay text-only", async () => {
  assert.equal(tiktok._test.videoCoverUrl({ cover: "https://cdn.test/c.jpg" }), "https://cdn.test/c.jpg");
  assert.equal(tiktok._test.videoCoverUrl({ origin_cover: "https://cdn.test/o.jpg" }), "https://cdn.test/o.jpg");
  assert.equal(tiktok._test.videoCoverUrl({}), "");

  const mkVideo = (i, withCover = true) => ({
    id: `70000000000000000${String(i).padStart(2, "0")}`,
    title: `Sasuke edit ${i}`,
    author: { nickname: `Editor ${i}`, unique_id: `editor${i}` },
    ...(withCover ? { cover: `https://cdn.test/cover${i}.jpg` } : {})
  });
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("/challenge/search")) {
      return makeResponse({ json: { code: 0, data: { challenge_list: [{ id: "cha1", cha_name: "sasukeuchiha" }] } } });
    }
    if (u.includes("/challenge/posts")) {
      return makeResponse({
        json: { code: 0, data: { videos: Array.from({ length: 12 }, (_, i) => mkVideo(i + 1)), cursor: null, hasMore: false } }
      });
    }
    if (u.includes("cdn.test/cover")) {
      return makeResponse({ buffer: makeThumbPng("#883388"), headers: { "content-type": "image/png" }, url: u });
    }
    return makeResponse({ buffer: Buffer.from("fake-mp4"), headers: { "content-type": "video/mp4" }, url: u });
  };

  const registry = new Map();
  const message = fakeMessage();
  await tiktok._test.run(
    { event: EVENT, args: ["Sasuke", "Uchiha"], message, commandName: "tiktok" },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.equal(message.replies.length, 1);
  assert.ok(message.replies[0].attachment, "cover collage present");
  assert.match(replyText(message), /1\. Sasuke edit 1/);
  assert.equal(registry.size, 1);

  // Next page (local rest) also gets a collage.
  const session = [...registry.values()][0];
  const nextMessage = fakeMessage();
  await tiktok._test.handleReply(
    { event: { ...EVENT, body: "next" }, message: nextMessage, Reply: session, api: { unsendMessage: async () => {} } },
    { fetchImpl, cleanupDelayMs: 0, sleep: async () => {}, onReplyRegistry: registry }
  );
  assert.ok(nextMessage.replies[0].attachment, "next page collage present");
  assert.match(replyText(nextMessage), /1\. Sasuke edit 11/);
});
