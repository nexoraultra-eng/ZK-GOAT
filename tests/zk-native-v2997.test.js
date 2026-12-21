"use strict";

// v2.9.98 US-region native IDs: avatar power-ups
// 1000-1003 (unverified), candidate power_up_style
// wire field, XMA field evidence. Payload-shape tests
// only — live native rendering is proven by
// _nativetest on a real account, never here.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EFFECT_CATALOG,
  AVATAR_POWERUP_CATALOG,
  resolveEffectInfo,
  resolveAvatarPowerUp,
  listAvatarPowerUps,
  getPowerUpFields,
  getCandidatePowerUpFields,
  getTextEffectId
} = require("../fb-chat-api/src/zkTextEffects");
const {
  createNativeEffects,
  buildTextEffectLsPayload,
  buildAvatarPowerUpLsPayload,
  buildAvatarPowerUpLsTask
} = require("../fb-chat-api/fca-zk/nativeEffects");
const music = require("../fb-chat-api/fca-zk/music");

function payloadOf(lsTaskOpts) {
  return JSON.parse(lsTaskOpts.tasks[0].payload);
}

test("avatar power-up catalog carries ids 1000-1003, all unverified with sources", () => {
  const expected = { avatar_love: "1000", avatar_anger: "1001", avatar_laugh: "1002", avatar_cry: "1003" };
  assert.equal(AVATAR_POWERUP_CATALOG.length, 4);
  for (const entry of AVATAR_POWERUP_CATALOG) {
    assert.equal(entry.id, expected[entry.name], entry.name);
    assert.equal(entry.verified, false, entry.name);
    assert.equal(entry.kind, "avatar_powerup");
    assert.ok(entry.source && entry.source.includes("1000-1003"), entry.name);
  }
  const listed = listAvatarPowerUps();
  assert.deepEqual(listed.map((e) => e.short), ["love", "anger", "laugh", "cry"]);
  assert.ok(listed.every((e) => e.verified === false));
});

test("avatar power-ups never leak into public effect resolution", () => {
  // Public send paths resolve through resolveEffectInfo /
  // getTextEffectId — avatar power-up names and ids must
  // not resolve there.
  assert.equal(resolveEffectInfo("avatar_laugh"), null);
  assert.equal(resolveEffectInfo("1002"), null);
  assert.equal(getTextEffectId({ effect: "avatar_love" }), null);
  assert.equal(getTextEffectId({ textEffect: 1000 }), "1000"); // raw numeric passthrough is legacy behavior
  assert.ok(!EFFECT_CATALOG.some((e) => e.kind === "avatar_powerup"));
});

test("resolveAvatarPowerUp accepts short, full, named and id forms", () => {
  assert.equal(resolveAvatarPowerUp("laugh").id, "1002");
  assert.equal(resolveAvatarPowerUp("avatar_laugh").id, "1002");
  assert.equal(resolveAvatarPowerUp("AVATAR_CRY").id, "1003");
  assert.equal(resolveAvatarPowerUp("1001").name, "avatar_anger");
  assert.equal(resolveAvatarPowerUp("magic"), null);
  assert.equal(resolveAvatarPowerUp(""), null);
  assert.equal(resolveAvatarPowerUp(null), null);
});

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

test("avatar power-up payload rides power_up_style 1000-1003 on label 46", () => {
  const { lsTaskOpts, info, candidate } = buildAvatarPowerUpLsTask("laugh", "haha", "12345");
  assert.equal(lsTaskOpts.tasks[0].label, "46");
  assert.equal(lsTaskOpts.tasks[0].queue_name, "12345");
  const payload = payloadOf(lsTaskOpts);
  assert.equal(payload.send_type, 1);
  assert.equal(payload.text, "haha");
  assert.equal(payload.text_effect_id, 1002);
  assert.equal(payload.power_up_style, 1002);
  const metadata = JSON.parse(payload.metadata_dataclass);
  assert.equal(metadata.power_up.power_up_style, "AVATAR_LAUGH");
  assert.equal(info.name, "avatar_laugh");
  assert.equal(candidate, true);
  // Blank text defaults to a single space (documented
  // avatar-effect usage: engine attaches animation).
  const blank = buildAvatarPowerUpLsPayload("love", "", "9");
  assert.equal(blank.payload.text, " ");
  assert.equal(blank.payload.power_up_style, 1000);
});

test("avatar power-up builder rejects unknown names and missing thread", () => {
  assert.throws(
    () => buildAvatarPowerUpLsPayload("magic", "x", "9"),
    (err) => err.code === "ZK_NATIVE_UNKNOWN_AVATAR_POWERUP"
  );
  assert.throws(
    () => buildAvatarPowerUpLsPayload("love", "x", ""),
    (err) => err.code === "ZK_NATIVE_NO_THREAD"
  );
});

test("sendAvatarPowerUp acks, verifies and logs candidate + selfie evidence", async () => {
  const logs = [];
  let seenOpts = null;
  const native = createNativeEffects({
    lsTask: async (opts) => { seenOpts = opts; return { messageID: "mid.ap1" }; },
    fetchHistoryMessage: async () => ({
      messageID: "mid.ap1",
      attachments: [{ type: "selfie_sticker", typename: "SelfieSticker" }]
    }),
    log: (line) => logs.push(line)
  });
  const result = await native.sendAvatarPowerUp("cry", "sad", "77");
  assert.equal(result.messageID, "mid.ap1");
  assert.equal(result.kind, "avatarpower");
  assert.equal(result.effectId, "1003");
  assert.equal(result.candidate, true);
  assert.equal(result.selfie, true);
  assert.equal(result.verified, true);
  assert.equal(payloadOf(seenOpts).power_up_style, 1003);
  assert.ok(logs.some((l) =>
    l.includes("[FCA ZK Native] kind=avatarpower route=ls ack=mid.ap1") &&
    l.includes("candidate=yes") && l.includes("selfie=yes")));
});

test("sendAvatarPowerUp is LS-only and fails loudly when not visible", async () => {
  const noLs = createNativeEffects({ lsTask: null, log: () => {} });
  await assert.rejects(
    () => noLs.sendAvatarPowerUp("love", "hi", "9"),
    (err) => err.code === "ZK_NATIVE_LS_UNAVAILABLE"
  );
  const invisible = createNativeEffects({
    lsTask: async () => ({ messageID: "mid.ap2" }),
    fetchHistoryMessage: async () => false,
    verifyDelayMs: 0,
    log: () => {}
  });
  await assert.rejects(
    () => invisible.sendAvatarPowerUp("love", "hi", "9"),
    (err) => err.code === "ZK_NATIVE_NOT_VISIBLE"
  );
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

test("nativetest routes avatarpower and marks candidate effects", async () => {
  const cmd = require("../scripts/cmds/nativetest.js");
  assert.equal(cmd.config.version, "1.3"); // v2.9.99: US-route music/avatar guidance
  const replies = [];
  const calls = [];
  const ctx = {
    args: ["avatarpower", "laugh", "haha"],
    event: { threadID: "55", messageID: "mid.cmd9", senderID: "1001" },
    message: {
      reply: async (text) => { replies.push(text); },
      reaction: async () => {}
    },
    api: {
      zkNative: {
        sendAvatarPowerUp: async (name, text, threadID, opts) => {
          calls.push({ name, text, threadID, opts });
          return {
            messageID: "mid.9", route: "ls", effect: "avatar_laugh",
            effectId: "1002", candidate: true, selfie: true, verified: true
          };
        },
        sendTextEffect: async (effect, text, threadID, opts) => {
          calls.push({ effect, text, threadID, opts });
          return { messageID: "mid.8", route: "ls", effect, candidate: true, verified: true };
        },
        listTextEffects: () => [],
        listAvatarPowerUps: () => [{ short: "laugh", id: "1002" }]
      }
    }
  };
  await cmd.onStart(ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "laugh");
  assert.equal(calls[0].text, "haha");
  assert.ok(replies.some((r) => r.includes("avatarpower") && r.includes("candidate=yes")));

  replies.length = 0;
  calls.length = 0;
  ctx.args = ["effect", "magic", "sparkle"];
  await cmd.onStart(ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.allowCandidate, true);
  assert.ok(replies.some((r) => r.includes("candidate=yes")));

  replies.length = 0;
  ctx.args = ["list"];
  await cmd.onStart(ctx);
  assert.ok(replies.some((r) => r.includes("Avatar power-ups (live-render FAILED 2026-12-21, needs avatar asset): laugh (1002)"))); // v2.9.99 live verdict
});
