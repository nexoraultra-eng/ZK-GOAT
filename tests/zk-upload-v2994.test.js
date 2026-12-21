"use strict";

/**
 * ZK Bot v2.9.94 — FCA ZK attachment upload wire shape.
 *
 * Live 2026-12-20 22:12 +06: every upload failed with
 * "[ZK Send] attach kind=audio route=upload ok=no
 * verify=fail detail=Upload failed: no attachment id in
 * Facebook response" (6/6). Detection/routing/verify all
 * worked; the upload request itself was wrong. Shape
 * differences vs the proven legacy wire
 * (fb-chat-api/src/sendMessage.js + uploadAttachment.js):
 *  1. host: www.facebook.com -> upload.facebook.com;
 *  2. file field: "file" -> "upload_1024";
 *  3. voice_clip=true field missing;
 *  4. error detail carried no FB error code/description.
 * v2.9.94 posts the legacy wire, parses every known id
 * location, logs detail=fb_error_<code>:<msg>, and keeps
 * audio filename extension + content type in agreement.
 *
 * Run: node --test tests/zk-upload-v2994.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable, Transform } = require("node:stream");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const { createSender } = require(path.join(FORK, "fb-chat-api/fca-zk/send.js"));

function fakeSession() {
  return {
    options: {},
    fbDtsg: "dtsg",
    lsd: "lsd",
    getCurrentUserID: () => "100000000000001",
    userID: "100000000000001"
  };
}

// uploadResponse: object returned as parsed JSON, or a
// function(fields) -> object. throwErr: postMultipart throws.
function makeSender({ uploadResponse, throwErr } = {}) {
  const logs = [];
  const state = { uploads: [], sends: [] };
  const http = {
    buildCommonForm: (extra) => ({ __user: "100000000000001", __a: "1", fb_dtsg: "dtsg", jazoest: "21", ...(extra || {}) }),
    postMultipart: async (url, fields) => {
      state.uploads.push({ url, fields });
      if (throwErr) throw throwErr;
      const body = typeof uploadResponse === "function" ? uploadResponse(fields) : uploadResponse;
      return { status: 200, json: () => body };
    },
    postForm: async (url, form) => {
      state.sends.push({ url, form });
      return { status: 200, json: () => ({ payload: { message_id: "mid.mercury" } }) };
    }
  };
  const mqtt = {
    isConnected: () => true,
    publishLsTask: async () => ({ threadID: "999", messageID: "mid.ls1" }),
    publishLsSignal: async () => {},
    publish: (topic, payload, opts, cb) => cb && cb(null),
    waitForAck: async (offlineId) => ({ messageID: "mid.mqtt", offlineThreadingId: offlineId })
  };
  const sender = createSender(fakeSession(), http, null, () => mqtt, {
    log: { info: (...a) => logs.push(a.join(" ")) }
  });
  return { sender, state, logs };
}

function musicStream() {
  const source = Readable.from([Buffer.from("preview-audio")]);
  const counter = new Transform({ transform(chunk, _enc, cb) { cb(null, chunk); } });
  const stream = source.pipe(counter);
  stream.filename = "zk-music-preview.m4a";
  stream.contentType = "audio/mp4";
  return stream;
}

const okMeta = (meta) => ({ payload: { metadata: [meta] } });

// ---------- request wire shape ----------

test("upload: legacy wire — upload host, upload_1024 field, voice_clip, common fields", async () => {
  const { sender, state } = makeSender({ uploadResponse: okMeta({ audio_id: "777001" }) });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "777001");
  assert.equal(state.uploads.length, 1);
  const { url, fields } = state.uploads[0];
  // v2.9.95 spec change: legacy defaults also ride the
  // query string (postFormDataWithDefault double-merge).
  assert.ok(url.startsWith("https://upload.facebook.com/ajax/mercury/upload.php?"), url);
  assert.equal(new URL(url).searchParams.get("__a"), "1");
  assert.equal(fields.voice_clip, "true");
  assert.equal(fields.file, undefined, "old wrong field name is gone");
  assert.ok(fields.upload_1024, "file rides upload_1024");
  assert.equal(fields.upload_1024.filename, "zk-music-preview.m4a");
  assert.equal(fields.upload_1024.contentType, "audio/mp4");
  assert.ok(fields.upload_1024.buffer.length > 0);
  assert.equal(fields.fb_dtsg, "dtsg");
  assert.equal(fields.__a, "1");
});

// ---------- response id locations ----------

test("upload: id in payload.metadata[0].fbid", async () => {
  const { sender } = makeSender({ uploadResponse: okMeta({ fbid: "111" }) });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "111");
});

test("upload: id in payload.metadata[0].image_id -> kind image", async () => {
  const { sender } = makeSender({ uploadResponse: okMeta({ image_id: "222" }) });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "222");
  assert.equal(up.kind, "image");
});

test("upload: id in payload.metadata[0].video_id -> kind video", async () => {
  const { sender } = makeSender({ uploadResponse: okMeta({ video_id: "333" }) });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "333");
  assert.equal(up.kind, "video");
});

test("upload: id in payload.metadata[0].file_id -> kind file", async () => {
  const { sender } = makeSender({ uploadResponse: okMeta({ file_id: "444" }) });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "444");
  assert.equal(up.kind, "file");
});

test("upload: metadata as bare object", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { metadata: { audio_id: "555" } } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "555");
  assert.equal(up.kind, "audio");
});

test("upload: id fields directly on payload (no metadata wrapper)", async () => {
  const { sender } = makeSender({ uploadResponse: { payload: { audio_id: "666" } } });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "666");
});

// ---------- FB error detail ----------

test("upload: FB error response -> fb_error_<code>:<msg> detail in log + typed throw", async () => {
  const { sender, logs } = makeSender({
    uploadResponse: { error: 1357004, errorDescription: "Please log in to continue" }
  });
  await assert.rejects(
    sender.sendMessage({ body: "cap", attachment: musicStream() }, "999"),
    (err) => {
      assert.match(err.message, /^fb_error_1357004:Please log in to continue/);
      return true;
    }
  );
  assert.ok(
    logs.some((l) => /route=upload ok=no verify=fail .*detail=fb_error_1357004:Please log in to continue/.test(l)),
    `fb_error detail logged: ${logs.join(" | ")}`
  );
});

test("upload: thrown FB error keeps code + class, message carries fb_error detail", async () => {
  const fbErr = new Error("Checkpoint required");
  fbErr.code = 1357001;
  fbErr.zkErrorClass = "checkpoint";
  const { sender } = makeSender({ throwErr: fbErr });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.match(err.message, /^fb_error_1357001:Checkpoint required/);
    assert.equal(err.zkErrorClass, "checkpoint", "hard-stop class preserved");
    return true;
  });
});

test("upload: no-id response -> fb_error_unknown with response keys hint", async () => {
  const { sender, logs } = makeSender({ uploadResponse: { payload: { metadata: [] } } });
  await assert.rejects(
    sender.sendMessage({ body: "cap", attachment: musicStream() }, "999"),
    (err) => {
      assert.match(err.message, /^fb_error_unknown:no attachment id in Facebook response \(keys: payload\)/);
      return true;
    }
  );
  assert.ok(
    logs.some((l) => /detail=fb_error_unknown:/.test(l)),
    `unknown detail logged: ${logs.join(" | ")}`
  );
});

test("upload: long FB description is capped at 120 chars, control chars stripped", async () => {
  const long = `Bad\nfile ${"x".repeat(300)}`;
  const { sender } = makeSender({
    uploadResponse: { error: 42, errorDescription: long }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    // v2.9.95 spec change: message carries payloadKeys/
    // payloadError diagnostics after the capped FB text.
    const msg = err.message.replace(/^fb_error_42:/, "").split(" payloadKeys=")[0];
    assert.ok(msg.length <= 120, `capped: ${msg.length}`);
    assert.ok(!/[\n\r]/.test(err.message), "no control chars");
    return true;
  });
});

// ---------- audio filename / mime agreement ----------

test("upload: extensionless m4a buffer gets .m4a + audio/mp4 from magic bytes", async () => {
  const m4a = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypM4A ", "ascii"),
    Buffer.from("audio-bytes")
  ]);
  const { sender, state } = makeSender({ uploadResponse: okMeta({ audio_id: "888" }) });
  await sender.uploadAttachment({ buffer: m4a, filename: "preview" });
  const f = state.uploads[0].fields.upload_1024;
  assert.equal(f.filename, "preview.m4a");
  assert.equal(f.contentType, "audio/mp4");
});

test("upload: extensionless mp3 buffer gets .mp3 + audio/mpeg from ID3 magic", async () => {
  const mp3 = Buffer.concat([Buffer.from("ID3", "ascii"), Buffer.from("audio-bytes")]);
  const { sender, state } = makeSender({ uploadResponse: okMeta({ audio_id: "889" }) });
  await sender.uploadAttachment({ buffer: mp3, filename: "song" });
  const f = state.uploads[0].fields.upload_1024;
  assert.equal(f.filename, "song.mp3");
  assert.equal(f.contentType, "audio/mpeg");
});

test("upload: .m4a filename forces audio/mp4 even with a generic content type", async () => {
  const { sender, state } = makeSender({ uploadResponse: okMeta({ audio_id: "890" }) });
  await sender.uploadAttachment({
    buffer: Buffer.from("bytes"),
    filename: "clip.m4a",
    contentType: "application/octet-stream"
  });
  const f = state.uploads[0].fields.upload_1024;
  assert.equal(f.filename, "clip.m4a");
  assert.equal(f.contentType, "audio/mp4");
});

test("v2.9.94 version pin", () => {
  const pkg = require(path.join(FORK, "package.json"));
  assert.equal(pkg.version, "2.9.97");
});
