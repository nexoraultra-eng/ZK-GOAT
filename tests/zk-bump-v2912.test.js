"use strict";

/**
 * ZK Bot v2.9.12 — native bump wire tests.
 *
 * Covers: LS bump payload shape (reference fields + bump
 * dataclass + reply_metadata), lsTask bag, bump-marker
 * detection on fetched messages, createBumpSender ack
 * verification + fetch-back native detection + failure
 * rejection, and the ZK FCA MQTT mirror payload fields.
 * No real Facebook connection.
 *
 * Run: node --test tests/zk-bump-v2912.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const zkBump = require(path.join(FORK, "fb-chat-api/src/zkBump"));
const { createSender } = require(path.join(FORK, "fb-chat-api/zk-fca/send"));

// ---------- payload shape ----------

test("bump LS payload carries reference fields, dataclass and reply_metadata", () => {
  const payload = zkBump.buildBumpLsPayload({
    messageID: "mid.old",
    threadID: "999",
    text: "dekho",
    originalSenderID: "333",
    originalTimestampMs: 1700000000000,
    otid: "12345"
  });
  assert.equal(payload.thread_id, "999");
  assert.equal(payload.otid, "12345");
  assert.equal(payload.send_type, 1);
  assert.equal(payload.text, "dekho");
  assert.equal(payload.bumped_msg_id, "mid.old");
  assert.equal(payload.bump_message_id, "mid.old");
  assert.deepEqual(JSON.parse(payload.metadata_dataclass), {
    bump: {
      bumped_message_id: "mid.old",
      bumped_sender_id: "333",
      bumped_timestamp_ms: 1700000000000
    }
  });
  assert.deepEqual(payload.reply_metadata, {
    reply_source_id: "mid.old",
    reply_source_type: 1,
    reply_type: 0
  });
});

test("bump payload without text/sender/timestamp stays minimal and valid", () => {
  const payload = zkBump.buildBumpLsPayload({ messageID: 42, threadID: 7 });
  assert.equal(payload.text, null);
  assert.equal(payload.bumped_msg_id, "42");
  assert.deepEqual(JSON.parse(payload.metadata_dataclass), {
    bump: { bumped_message_id: "42" }
  });
  assert.ok(payload.otid, "otid generated");
});

test("bump lsTask bag is a label-46 send_message_mqtt task", () => {
  const task = zkBump.buildBumpLsTask({ messageID: "mid.old", threadID: "999", otid: "1" });
  assert.equal(task.taskType, "send_message_mqtt");
  assert.equal(task.versionId, zkBump.BUMP_LS_VERSION_ID);
  assert.equal(task.tasks.length, 1);
  assert.equal(task.tasks[0].label, "46");
  assert.equal(task.tasks[0].queue_name, "999");
  const payload = JSON.parse(task.tasks[0].payload);
  assert.equal(payload.bumped_msg_id, "mid.old");
});

// ---------- marker detection ----------

test("detectBumpMarker finds bump keys and dataclass entries", () => {
  assert.equal(zkBump.detectBumpMarker({ isBump: true }).native, true);
  assert.equal(zkBump.detectBumpMarker({ messageMetadata: { is_bump: true } }).native, true);
  assert.equal(
    zkBump.detectBumpMarker({ metadata_dataclass: JSON.stringify({ bump: { bumped_message_id: "m1" } }) }).native,
    true
  );
  assert.equal(
    zkBump.detectBumpMarker({ metadataDataclass: { bump: { bumped_message_id: "m1" } } }).native,
    true
  );
  const hit = zkBump.detectBumpMarker({ nested: { bumped_msg_id: "m1" } });
  assert.equal(hit.native, true);
  assert.ok(hit.paths.includes("nested.bumped_msg_id"));
});

test("detectBumpMarker ignores plain messages and falsy bump keys", () => {
  assert.equal(zkBump.detectBumpMarker({ body: "hi", messageReply: { messageID: "m0" } }).native, false);
  assert.equal(zkBump.detectBumpMarker({ isBump: false, bump: null }).native, false);
  assert.equal(zkBump.detectBumpMarker(null).native, false);
  assert.equal(zkBump.detectBumpMarker({ metadata_dataclass: JSON.stringify({ power_up: {} }) }).native, false);
});

// ---------- createBumpSender ----------

test("bump sender: ack + fetch-back marker → ls-bump-native", async () => {
  const tasks = [];
  const sender = zkBump.createBumpSender({
    lsTask: async (opts) => {
      tasks.push(opts);
      return { messageID: "mid.new" };
    },
    getMessage: async () => ({ messageID: "mid.new", isBump: true })
  });
  const result = await sender.bumpMessage("mid.old", "999", "", { originalSenderID: "333" });
  assert.equal(result.messageID, "mid.new");
  assert.equal(result.via, "ls-bump-native");
  assert.equal(result.nativeVerified, true);
  assert.equal(tasks.length, 1);
  const payload = JSON.parse(tasks[0].tasks[0].payload);
  assert.equal(JSON.parse(payload.metadata_dataclass).bump.bumped_sender_id, "333");
});

test("bump sender: ack without marker → ls-bump (ack-only proof)", async () => {
  const sender = zkBump.createBumpSender({
    lsTask: async () => ({ messageID: "mid.new" }),
    getMessage: async () => ({ messageID: "mid.new", body: "" })
  });
  const result = await sender.bumpMessage("mid.old", "999", "text");
  assert.equal(result.via, "ls-bump");
  assert.equal(result.nativeVerified, false);
});

test("bump sender: fetch-back failure never fails the bump", async () => {
  const sender = zkBump.createBumpSender({
    lsTask: async () => ({ messageID: "mid.new" }),
    getMessage: async () => { throw new Error("fetch failed"); }
  });
  const result = await sender.bumpMessage("mid.old", "999", "");
  assert.equal(result.via, "ls-bump");
});

test("bump sender: ack without messageID rejects for fallback", async () => {
  const sender = zkBump.createBumpSender({
    lsTask: async () => ({})
  });
  await assert.rejects(() => sender.bumpMessage("mid.old", "999", ""), /no messageID/);
});

test("bump sender: missing LS surface rejects for fallback", async () => {
  const sender = zkBump.createBumpSender({});
  await assert.rejects(() => sender.bumpMessage("mid.old", "999", ""), /unavailable/);
});

// ---------- ZK FCA MQTT mirror ----------

function fakeSession() {
  return {
    userID: "111",
    fbDtsg: "dtsg",
    lsd: "lsd",
    spinR: "1",
    getCurrentUserID: () => "111",
    jar: { headerFor: async () => "c_user=111" }
  };
}

test("ZK FCA bumpMessage puts bump reference fields on the MQTT payload", async () => {
  const published = [];
  const mqtt = {
    isConnected: () => true,
    publish: (topic, payload, opts, cb) => {
      published.push({ topic, payload: JSON.parse(payload) });
      if (typeof cb === "function") cb(null);
    },
    waitForAck: async () => ({ messageID: "mid.zknew", timestamp: 1700000000001 })
  };
  const http = {
    postForm: async () => ({ status: 200, body: JSON.stringify({ payload: { message_id: "mid.http" } }) })
  };
  const sender = createSender(fakeSession(), http, null, () => mqtt, {});
  const result = await sender.bumpMessage("mid.old", "999", "dekho", {
    originalSenderID: "333",
    originalTimestampMs: 1700000000000
  });
  assert.equal(result.messageID, "mid.zknew");
  assert.equal(result.via, "zk-bump");
  assert.equal(published.length, 1);
  const payload = published[0].payload;
  assert.equal(payload.bumped_msg_id, "mid.old");
  assert.equal(payload.bump_message_id, "mid.old");
  assert.equal(payload.reply_to_message_id, "mid.old");
  assert.deepEqual(JSON.parse(payload.metadata_dataclass), {
    bump: {
      bumped_message_id: "mid.old",
      bumped_sender_id: "333",
      bumped_timestamp_ms: 1700000000000
    }
  });
});

test("ZK FCA plain send carries no bump fields", async () => {
  const published = [];
  const mqtt = {
    isConnected: () => true,
    publish: (topic, payload, opts, cb) => {
      published.push(JSON.parse(payload));
      if (typeof cb === "function") cb(null);
    },
    waitForAck: async () => ({ messageID: "mid.plain" })
  };
  const sender = createSender(fakeSession(), { postForm: async () => ({}) }, null, () => mqtt, {});
  await sender.sendMessage({ body: "hello" }, "999");
  assert.equal(published[0].bumped_msg_id, undefined);
  assert.equal(published[0].metadata_dataclass, undefined);
});
