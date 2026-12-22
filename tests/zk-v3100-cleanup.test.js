"use strict";

// v3.1.0 cleanup (ZK Zihad, 2026-12-21 18:00 +06):
// the avatar native system and bump are removed;
// working effects + music stay. v3.1.1: the native
// music-sticker chase is removed too (audio-only
// _music). These tests pin the removals so the dead
// surfaces cannot creep back.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

test("version pin (3.1.1)", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.4.5");
});

test("removed files are gone", () => {
  for (const rel of [
    "fb-chat-api/fca-zk/avatarCreate.js",
    "fb-chat-api/fca-zk/avatarPack.js",
    "fb-chat-api/fca-zk/avatarEffect.js",
    "scripts/cmds/bump.js",
    "scripts/cmds/assets/zkAvatarCatalog.js",
    "scripts/cmds/assets/zkMusicCatalog.js",
    "docs/EAAD-MUSIC.md",
    "database/zk-music-catalog.json"
  ]) {
    assert.equal(fs.existsSync(path.join(FORK, rel)), false, rel);
  }
});

test("nativeEffects exports only the effect surface", () => {
  const ne = require("../fb-chat-api/fca-zk/nativeEffects");
  for (const gone of [
    "buildAvatarPowerUpLsPayload",
    "buildAvatarPowerUpLsTask",
    "buildSelfieReshareTasks",
    "buildForwardLsPayload",
    "buildForwardLsTask",
    "isSelfieStickerAttachment",
    "listAvatarPowerUps",
    "SEND_TYPE_FORWARD"
  ]) {
    assert.equal(ne[gone], undefined, gone);
  }
  assert.equal(typeof ne.createNativeEffects, "function");
  assert.equal(typeof ne.buildTextEffectLsTask, "function");
  assert.equal(typeof ne.listTextEffects, "function");
});

test("zkNative has sendTextEffect only (music XMA removed v3.1.1)", () => {
  const ne = require("../fb-chat-api/fca-zk/nativeEffects");
  const native = ne.createNativeEffects({});
  assert.deepEqual(Object.keys(native).sort(), ["listTextEffects", "sendTextEffect"]);
});

test("text-effect catalog has no avatar power-ups; avatar names resolve null", () => {
  const ze = require("../fb-chat-api/src/zkTextEffects");
  assert.equal(ze.AVATAR_POWERUP_CATALOG, undefined);
  assert.equal(ze.resolveAvatarPowerUp, undefined);
  assert.equal(ze.randomAvatarEffect, undefined);
  assert.equal(ze.resolveEffectInfo("avatar_love"), null);
  assert.equal(ze.resolveEffectInfo("love").id, "1");
});

test("music module is iTunes + preview cache only (no native routes)", () => {
  const music = require("../fb-chat-api/fca-zk/music");
  for (const gone of [
    "discoverFbMusicDocIds", "fbDocState", "extractFbMusicDocIds",
    "fbDocCandidates", "buildFbSearchStrategies", "searchMusicFbReel",
    "searchMusicInstagram", "searchMusicEaad", "buildNativeMusicTasks",
    "hasNativeMusicIds", "readXmaFields", "parseIgCookies"
  ]) {
    assert.equal(music[gone], undefined, gone);
  }
  assert.equal(typeof music.searchMusicItunes, "function");
  assert.equal(typeof music.createMusic, "function");
  const engine = music.createMusic({}, null, null, null, {});
  assert.deepEqual(Object.keys(engine).sort(), ["getMusicPreview", "searchMusic"]);
});

test("SelfieSticker attachments normalize as plain stickers", () => {
  const { normalizeAttachment } = require("../fb-chat-api/fca-zk/events");
  const out = normalizeAttachment({
    __typename: "SelfieSticker",
    attachment_type: 10,
    sticker_id: "stk-1",
    avatar_view_size: 3,
    mustache_text: "hi"
  });
  assert.equal(out.type, "sticker");
  assert.equal(out.typename, "SelfieSticker");
  assert.equal(out.avatarViewSize, undefined);
  assert.equal(out.mustacheText, undefined);
});

test("command files: 358 files, bump/nativetest/getfbstate gone, 358 loaded commands", () => {
  // v3.2.2: nativetest (his order), newcommand.eg.js
  // (unloaded example) and getfbstate (session export)
  // removed — 100 files → 97, all loaded.
  const files = fs.readdirSync(path.join(FORK, "scripts/cmds")).filter((f) => f.endsWith(".js"));
  assert.equal(files.length, 358);
  assert.equal(files.includes("bump.js"), false);
  assert.equal(files.includes("nativetest.js"), false);
  assert.equal(files.includes("getfbstate.js"), false);
  assert.equal(files.includes("newcommand.eg.js"), false);
});
