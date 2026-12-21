"use strict";

// v2.9.98 VN-region native research: gift+fire
// live-proof marks, avatarpower random pick,
// SelfieSticker presentation-field capture,
// VN music catalog categories. Payload/catalog tests
// only — live native rendering is proven by
// _nativetest on a real account, never here.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  EFFECT_CATALOG,
  AVATAR_POWERUP_CATALOG,
  resolveAvatarPowerUp,
  randomAvatarPowerUp
} = require("../fb-chat-api/src/zkTextEffects");
const music = require("../fb-chat-api/fca-zk/music");

test("gift and fire carry the 2026-12-21 live proof; love/celebration do not", () => {
  const byName = Object.fromEntries(EFFECT_CATALOG.map((e) => [e.name, e]));
  assert.match(byName.gift_wrap.liveProof, /live-proven 2026-12-21 09:32/);
  assert.match(byName.fire.liveProof, /live-proven 2026-12-21 09:32/);
  assert.equal(byName.love.liveProof, null);
  assert.equal(byName.celebration.liveProof, null);
  // live proof never flips candidate honesty:
  assert.equal(byName.magic.verified, false);
});

test("avatar power-up sources carry the VN corroboration + no-install warning", () => {
  for (const entry of AVATAR_POWERUP_CATALOG) {
    assert.match(entry.source, /trhieustudio/);
    assert.match(entry.source, /never installed/);
    assert.equal(entry.verified, false);
  }
});

test("randomAvatarPowerUp picks only from 1000-1003 and honors the rng", () => {
  assert.equal(randomAvatarPowerUp(() => 0).id, "1000");
  assert.equal(randomAvatarPowerUp(() => 0.99).id, "1003");
  const ids = new Set(AVATAR_POWERUP_CATALOG.map((e) => e.id));
  for (let i = 0; i < 20; i++) assert.ok(ids.has(randomAvatarPowerUp().id));
  // "random" is a client pick, never a resolvable wire id:
  assert.equal(resolveAvatarPowerUp("random"), null);
});

test("VN music catalog categories recorded with screenshot source", () => {
  const names = music.MUSIC_CATALOG_CATEGORIES.map((c) => c.name);
  assert.deepEqual(names, ["opera", "kpop", "bolero", "vinahouse"]);
  for (const c of music.MUSIC_CATALOG_CATEGORIES) {
    assert.match(c.source, /VN Messenger/);
  }
});

test("SelfieSticker capture records presentation fields (25/26/27/30)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zk-avatar-v2998-"));
  process.env.ZK_AVATAR_CATALOG_PATH = path.join(tmp, "catalog.json");
  delete require.cache[require.resolve("../scripts/cmds/assets/zkAvatarCatalog")];
  const catalog = require("../scripts/cmds/assets/zkAvatarCatalog");
  assert.equal(catalog.STICKER_ATTACHMENT_FIELD_INDEX.AvatarViewSize, 25);
  assert.equal(catalog.STICKER_ATTACHMENT_FIELD_INDEX.AvatarCount, 26);
  assert.equal(catalog.STICKER_ATTACHMENT_FIELD_INDEX.TargetId, 27);
  assert.equal(catalog.STICKER_ATTACHMENT_FIELD_INDEX.MustacheText, 30);
  const { entry, selfieish } = catalog.extractSelfieSticker({
    attachments: [{
      type: "selfie_sticker",
      sticker_id: "777",
      attachment_fbid: "888",
      avatar_view_size: "3",
      avatar_count: "1",
      target_id: "999",
      mustache_text: "cc"
    }]
  });
  assert.equal(selfieish, true);
  assert.equal(entry.avatarViewSize, "3");
  assert.equal(entry.avatarCount, "1");
  assert.equal(entry.targetId, "999");
  assert.equal(entry.mustacheText, "cc");
  const record = catalog.recordEntry(entry, { threadID: "t1", senderID: "u1" });
  assert.equal(record.avatarViewSize, "3");
  assert.equal(record.mustacheText, "cc");
  delete process.env.ZK_AVATAR_CATALOG_PATH;
});
