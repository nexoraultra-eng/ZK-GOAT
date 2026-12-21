"use strict";

// v2.9.98 US-region native IDs: candidate
// power_up_style wire field, XMA field evidence.
// Payload-shape tests only — live native rendering is
// proven by _nativetest on a real account, never here.
// v3.1.0: avatar power-up tests removed.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EFFECT_CATALOG,
  resolveEffectInfo,
  getPowerUpFields,
  getCandidatePowerUpFields,
  getTextEffectId
} = require("../fb-chat-api/src/zkTextEffects");
const {
  createNativeEffects,
  buildTextEffectLsPayload,
  listTextEffects
} = require("../fb-chat-api/fca-zk/nativeEffects");
const music = require("../fb-chat-api/fca-zk/music");

function payloadOf(lsTaskOpts) {
  return JSON.parse(lsTaskOpts.tasks[0].payload);
}

test("every catalog entry records a source; verified set stays 1-4", () => {
  for (const entry of EFFECT_CATALOG) {
    assert.ok(entry.source && entry.source.length > 10, entry.name);
  }
  const verified = EFFECT_CATALOG.filter((e) => e.verified).map((e) => e.id);
  assert.deepEqual(verified, ["1", "2", "3", "4"]);
  // getPowerUpFields still returns null for candidates
  // without a captured entry (public paths unaffected).
  assert.equal(getPowerUpFields("magic"), null);
  assert.equal(getPowerUpFields("halloween"), null);
  const candidate = getCandidatePowerUpFields(resolveEffectInfo("magic"));
  assert.equal(candidate.power_up_style, 5);
  assert.equal(candidate.metadata_dataclass, undefined);
});

test("candidate text effects carry numeric power_up_style only via allowCandidate", () => {
  assert.throws(
    () => buildTextEffectLsPayload("halloween", "boo", "9"),
    (err) => err.code === "ZK_NATIVE_UNVERIFIED_EFFECT"
  );
  const { payload, candidate } = buildTextEffectLsPayload("halloween", "boo", "9", { allowCandidate: true });
  assert.equal(candidate, true);
  assert.equal(payload.text_effect_id, 6);
  assert.equal(payload.power_up_style, 6);
  // No invented named metadata for candidates.
  const metadata = JSON.parse(payload.metadata_dataclass);
  assert.equal(metadata.power_up, undefined);
});

test("XMA field map matches mautrix-meta LSInsertXmaAttachment indices", () => {
  assert.equal(music.ATTACHMENT_TYPE.XMA, 7);
  assert.equal(music.ATTACHMENT_TYPE.SELFIE_STICKER, 10);
  assert.equal(music.ATTACHMENT_TYPE.POWER_UP, 13);
  assert.equal(music.XMA_FIELD_INDEX.xmaLayoutType, 33);
  assert.equal(music.XMA_FIELD_INDEX.xmasTemplateType, 34);
  assert.equal(music.XMA_FIELD_INDEX.titleText, 58);
  assert.equal(music.XMA_FIELD_INDEX.attachmentType, 27);
  assert.equal(music.XMA_FIELD_INDEX.attachmentFbid, 32);
});

test("readXmaFields reads server XMA evidence from history shapes", () => {
  const snake = music.readXmaFields({
    attachment_type: 7,
    xma_layout_type: 12,
    xmas_template_type: 3,
    title_text: "Song",
    logging_generic_xma_content_type: "music",
    attachment_fbid: "555"
  });
  assert.equal(snake.xmaLayoutType, 12);
  assert.equal(snake.xmasTemplateType, 3);
  assert.equal(snake.loggingContentType, "music");
  assert.equal(snake.attachmentFbid, "555");

  const camel = music.readXmaFields({ xmaLayoutType: 4, titleText: "T" });
  assert.equal(camel.xmaLayoutType, 4);
  assert.equal(camel.titleText, "T");

  const nested = music.readXmaFields({ type: "share", xma: { xmasTemplateType: 9 } });
  assert.equal(nested.xmasTemplateType, 9);

  assert.equal(music.readXmaFields({ type: "photo" }), null);
  assert.equal(music.readXmaFields(null), null);
  assert.equal(music.readXmaFields("nope"), null);
});

test("sendMusicNative logs XMA layout/template evidence from history", async () => {
  const logs = [];
  const native = createNativeEffects({
    lsTask: async () => ({ messageID: "mid.m1" }),
    fetchHistoryMessage: async () => ({
      messageID: "mid.m1",
      attachments: [{ attachment_type: 7, xma_layout_type: 12, xmas_template_type: 3 }]
    }),
    log: (line) => logs.push(line)
  });
  const result = await native.sendMusicNative(
    { title: "Song", artist: "Singer", mediaContentFbid: "999" },
    "55"
  );
  assert.equal(result.verified, true);
  assert.ok(logs.some((l) => l.includes("kind=music") && l.includes("xmaLayout=12") && l.includes("xmaTemplate=3")));
});

test("nativetest routes effect with the admin candidate flag", async () => {
  const cmd = require("../scripts/cmds/nativetest");
  const sent = [];
  const replies = [];
  const api = {
    zkNative: {
      listTextEffects: () => listTextEffects(),
      sendTextEffect: async (name, text, threadID, opts) => {
        sent.push({ name, text, threadID, opts });
        return {
          route: "ls", messageID: "m-fx", verified: true,
          effect: "love", effectId: 1, candidate: false
        };
      }
    }
  };
  const ctx = (args) => ({
    args,
    api,
    event: { threadID: "T1", messageID: "m1" },
    message: { reply: async (t) => { replies.push(t); return {}; } }
  });
  await cmd.onStart(ctx(["effect", "love", "hi", "there"]));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, "love");
  assert.equal(sent[0].text, "hi there");
  assert.equal(sent[0].opts.allowCandidate, true);
  assert.match(replies[0], /Native effect sent/);
});
