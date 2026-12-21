"use strict";

/**
 * ZK Bot v2.9.95 — FCA ZK upload diagnostics + deep parse.
 *
 * Live 2026-12-20 22:38 +06 (v2.9.94 legacy wire): upload
 * still failed "fb_error_unknown:no attachment id in
 * Facebook response (keys: __ar,rid,payload,lid)" — the
 * response HAD a payload but the shallow parser found
 * neither an id nor an error (the bot account was
 * checkpointed/suspended at 22:39 +06, so the payload
 * most likely carried a checkpoint/auth error the parser
 * never looked deep enough to see).
 *
 * v2.9.95:
 *  1. deep-parse: recursive error search (error/
 *     errorCode/code, errors[], error objects,
 *     errorDescription/errorSummary/message/title) and
 *     recursive id search (specific id keys anywhere in
 *     the payload, legacy metadata first-key rule,
 *     generic id inside metadata);
 *  2. failure detail logs payloadKeys=<keys>
 *     payloadError=<code>:<msg120>;
 *  3. checkpoint/auth payload errors classify as
 *     checkpoint/auth (hard stop, no retry storm);
 *  4. wire alignment vs legacy postFormDataWithDefault:
 *     defaults in the query string too, legacy field
 *     order (defaults, upload_1024, voice_clip).
 *
 * Run: node --test tests/zk-upload-v2995.test.js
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

function makeSender({ uploadResponse } = {}) {
  const logs = [];
  const state = { uploads: [] };
  const http = {
    buildCommonForm: (extra) => ({
      __user: "100000000000001",
      __a: "1",
      __req: "5",
      fb_dtsg: "dtsg",
      jazoest: "21",
      ...(extra || {})
    }),
    postMultipart: async (url, fields) => {
      state.uploads.push({ url, fields });
      const body = typeof uploadResponse === "function" ? uploadResponse(fields) : uploadResponse;
      return { status: 200, json: () => body };
    },
    postForm: async () => ({ status: 200, json: () => ({ payload: { message_id: "mid.mercury" } }) })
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

// ---------- wire alignment (legacy QS + field order) ----------

test("upload: legacy QS defaults + field order defaults -> upload_1024 -> voice_clip", async () => {
  const { sender, state } = makeSender({
    uploadResponse: { payload: { metadata: [{ audio_id: "1001" }] } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "1001");
  const { url, fields } = state.uploads[0];
  assert.ok(url.startsWith("https://upload.facebook.com/ajax/mercury/upload.php?"), url);
  const qs = new URL(url).searchParams;
  assert.equal(qs.get("__a"), "1");
  assert.equal(qs.get("__user"), "100000000000001");
  assert.equal(qs.get("fb_dtsg"), "dtsg");
  assert.equal(qs.get("jazoest"), "21");
  assert.ok(qs.get("__req"), "__req in QS");
  const keys = Object.keys(fields);
  assert.ok(keys.indexOf("upload_1024") > keys.indexOf("fb_dtsg"), "file after defaults");
  assert.ok(keys.indexOf("voice_clip") > keys.indexOf("upload_1024"), "voice_clip after file");
  assert.equal(fields.voice_clip, "true");
});

// ---------- deep id search ----------

test("upload: nested metadata deep in payload", async () => {
  const { sender } = makeSender({
    uploadResponse: { __ar: 1, rid: "r1", lid: "l1", payload: { result: { metadata: [{ audio_id: "999" }] } } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "999");
  assert.equal(up.kind, "audio");
});

test("upload: direct fbid nested under payload.data", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { data: { fbid: "888" } } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "888");
});

test("upload: legacy metadata first-key rule (unknown id key name)", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { metadata: [{ weird_id: "777" }] } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "777");
  assert.equal(up.kind, "audio", "kind falls back to filename detection");
});

test("upload: generic id inside metadata container", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { metadata: [{ id: "555", type: "audio" }] } }
  });
  const up = await sender.uploadAttachment(musicStream());
  assert.equal(up.id, "555");
});

test("upload: top-level rid/lid are never mistaken for an attachment id", async () => {
  const { sender } = makeSender({
    uploadResponse: { __ar: 1, rid: "12345", lid: "67890", payload: { metadata: [] } }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.match(err.message, /^fb_error_unknown:no attachment id in Facebook response \(keys: __ar,rid,lid,payload\)/);
    assert.match(err.message, /payloadKeys=metadata/);
    assert.match(err.message, /payloadError=none/);
    return true;
  });
});

// ---------- deep error search + classification ----------

test("upload: nested errors[] checkpoint -> checkpoint class + payload diag", async () => {
  const { sender, logs } = makeSender({
    uploadResponse: {
      __ar: 1,
      rid: "r1",
      lid: "l1",
      payload: { errors: [{ code: 1357001, message: "Checkpoint required" }] }
    }
  });
  await assert.rejects(
    sender.sendMessage({ body: "cap", attachment: musicStream() }, "999"),
    (err) => {
      assert.equal(err.zkErrorClass, "checkpoint", "hard-stop class");
      assert.match(err.message, /^fb_error_1357001:Checkpoint required/);
      assert.match(err.message, /payloadKeys=errors/);
      assert.match(err.message, /payloadError=1357001:Checkpoint required/);
      return true;
    }
  );
  assert.ok(
    logs.some((l) => /route=upload ok=no verify=fail .*payloadKeys=errors payloadError=1357001:Checkpoint required/.test(l)),
    `diag logged: ${logs.join(" | ")}`
  );
});

test("upload: payload.error object auth -> auth class", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { error: { code: 1357004, message: "Not logged in" } } }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.equal(err.zkErrorClass, "auth");
    assert.match(err.message, /^fb_error_1357004:Not logged in/);
    return true;
  });
});

test("upload: deep errorDescription under payload.result -> surfaced", async () => {
  const { sender } = makeSender({
    uploadResponse: {
      payload: { result: { error: 190, errorDescription: "Invalid OAuth access token" } }
    }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.equal(err.zkErrorClass, "auth");
    assert.match(err.message, /payloadError=190:Invalid OAuth access token/);
    return true;
  });
});

test("upload: weak payload message (no code) still diagnosed, class unknown", async () => {
  const { sender } = makeSender({
    uploadResponse: { payload: { message: "Upload rejected by policy" } }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.equal(err.zkErrorClass, "unknown");
    assert.match(err.message, /payloadKeys=message/);
    assert.match(err.message, /payloadError=unknown:Upload rejected by policy/);
    return true;
  });
});

test("upload: checkpoint wording without a code classifies as checkpoint", async () => {
  const { sender } = makeSender({
    uploadResponse: {
      payload: { errorSummary: "Please confirm your identity to continue" }
    }
  });
  await assert.rejects(sender.uploadAttachment(musicStream()), (err) => {
    assert.equal(err.zkErrorClass, "checkpoint");
    return true;
  });
});

test("v2.9.95 version pin", () => {
  const pkg = require(path.join(FORK, "package.json"));
  assert.equal(pkg.version, "2.9.99");
});
