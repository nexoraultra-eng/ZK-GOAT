"use strict";

// v2.9.98 VN-region native research: gift+fire
// live-proof marks, VN music catalog categories.
// Payload/catalog tests only — live native rendering
// is proven by _nativetest on a real account, never
// here. v3.1.0: avatar tests removed.

const test = require("node:test");
const assert = require("node:assert/strict");

const { EFFECT_CATALOG } = require("../fb-chat-api/src/zkTextEffects");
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

test("VN music catalog categories recorded with screenshot source", () => {
  const names = music.MUSIC_CATALOG_CATEGORIES.map((c) => c.name);
  assert.deepEqual(names, ["opera", "kpop", "bolero", "vinahouse"]);
  for (const c of music.MUSIC_CATALOG_CATEGORIES) {
    assert.match(c.source, /VN Messenger/);
  }
});
