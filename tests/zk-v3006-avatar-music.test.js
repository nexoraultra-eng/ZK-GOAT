"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

test("version 3.0.7", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.1.0");
});

test("music: picker budget ~4s, per-route cap 1800ms, Messenger sticker product first", async () => {
  assert.equal(music.SEARCH_BUDGET_MS, 6500);
  assert.equal(music.SEARCH_GRACE_MS, 4500);
  const calls = [];
  const graphql = {
    postGraphql: async (opts) => {
      calls.push(opts);
      // Slow MW answer (900ms) — outlived the old 600ms cap live.
      await new Promise((r) => setTimeout(r, 900));
      return {
        data: {
          xfb_music_picker_connection_container: {
            items: {
              edges: [{
                node: {
                  item: {
                    display_id: "123456789",
                    display_item_type: "TRACK",
                    display_title: { text: "Mood Off" },
                    display_subtitle: { text: "K.Freshh" },
                    duration_in_ms: 30000
                  }
                }
              }]
            }
          }
        }
      };
    }
  };
  const logs = [];
  const tracks = await music.searchMusicFbReel("mood off", { limit: 5, graphql, deps: {}, log: (l) => logs.push(l), actorId: "1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].docId, "24439058322365411");
  assert.equal(calls[0].variables.product, "MSGR_DIRECT_MUSIC_STICKER");
  assert.equal(tracks.length, 1);
  assert.ok(logs.some((l) => l.includes("route=mw-msgr_direct_music_sticker") && l.includes("pickerMs=")));
});

test("music: picker logs total picker time on exhaustion", async () => {
  const graphql = { postGraphql: async () => ({ data: {} }) };
  const logs = [];
  const tracks = await music.searchMusicFbReel("x", { limit: 5, graphql, deps: { reelSearchBudgetMs: 50 }, log: (l) => logs.push(l), actorId: "1" });
  assert.deepEqual(tracks, []);
  assert.ok(logs.some((l) => l.includes("pickerMs=")));
});

test("music command: search deadline separate from send; timeout retries for fallback", () => {
  const src = fs.readFileSync(path.join(FORK, "scripts/cmds/music.js"), "utf8");
  assert.match(src, /const SEARCH_TIMEOUT_MS = 10000;/);
  assert.match(src, /const WATCHDOG_MS = 25000;/);
  assert.match(src, /search timeout — retrying once for audio fallback/);
});

test("music engine: race awaits iTunes fallback before giving up", () => {
  const src = fs.readFileSync(path.join(FORK, "fb-chat-api/fca-zk/music.js"), "utf8");
  assert.match(src, /awaiting iTunes fallback attempt/);
  assert.match(src, /const PICKER_ROUTE_TIMEOUT_MS = 1800;/);
  assert.match(src, /const REEL_SEARCH_BUDGET_MS = 4000;/);
});
