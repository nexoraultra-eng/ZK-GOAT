"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { firstRealImage } = require("../scripts/cmds/assets/zkPic.js");
const JPEG = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0,0,16]), Buffer.alloc(4096,7)]);
test("HD 403 -> original CDN wins, buffer kept for temp-file send", async () => {
  const stream = await firstRealImage(
    ["https://scontent.xx.fbcdn.net/hd.jpg", "https://scontent.xx.fbcdn.net/orig.jpg"],
    { staggerMs: 1, graceMs: 10, fetchImage: async (u) =>
      u.includes("hd") ? { status: 403, reason: "http", finalUrl: u }
                       : { buffer: JPEG, finalUrl: u, contentType: "image/jpeg" } });
  assert.ok(stream);
  assert.equal(stream.zkBuffer.length, JPEG.length);
});
