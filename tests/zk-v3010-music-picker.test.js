"use strict";

// v3.0.10: native music picker zero-track fix
// (live 2026-12-21 17:16: 9 routes, catalog routes
// tracks=0, mw-messenger + mw-music_notes FAIL
// noncoercible_variable_value, fb-reel-lasso FAIL
// field_exception). Root causes, from the harvested
// FB web btarchive: "MESSENGER"/"MUSIC_NOTES" are
// not AudioLibraryProduct values; FB_NOTES is the
// music-notes catalog, not the Messenger sticker
// catalog; the lasso params mixed creator actor +
// cpx caller with PRE_CAPTURE; the plain reel doc
// carried a caller_id its web call omits; and the
// depth-2 shape log could not separate empty items
// from parser drops. Fixes: Messenger sticker
// products lead the MW route, the Stories music
// selector (FB_CAMERA) joins, lasso rides the
// harvested dashboard literal, parsers tolerate
// connection/results nestings + the library track
// alias + Stories AudioAsset ids, picker shape logs
// name item counts, and the IG cookie header parser
// tolerates space/comma/quote-wrapped pastes.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const music = require(path.join(FORK, "fb-chat-api/fca-zk/music.js"));

test("version 3.0.10", () => {
  assert.equal(require(path.join(FORK, "package.json")).version, "3.1.0");
});

// ---------- picker: Messenger sticker product ----------

const stickerPayload = {
  data: {
    xfb_music_picker_connection_container: {
      items: {
        edges: [
          {
            node: {
              item: {
                __typename: "AudioAsset",
                display_item_type: "TRACK",
                display_id: "587784541076604",
                song_id: "112233445566778",
                display_title: { text: "Mood Off" },
                display_subtitle: { text: "K.Freshh" },
                display_image: { uri: "https://img.example/mood-off.jpg" },
                progressive_download: [{ url: "https://cdn.example/mood-off.m4a" }],
                duration_in_ms: 214000
              },
              sub_items: []
            }
          }
        ]
      }
    }
  }
};

test("picker: MSGR_DIRECT_MUSIC_STICKER route wins first with native ids", async () => {
  const seen = [];
  const logs = [];
  const graphql = {
    postGraphql: async (opts) => {
      seen.push(opts);
      return stickerPayload;
    }
  };
  const tracks = await music.searchMusicFbReel("mood off", {
    limit: 5,
    graphql,
    deps: {},
    log: (l) => logs.push(l),
    actorId: "61597770214321"
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].displayId, "587784541076604");
  assert.equal(tracks[0].fbSongId, "112233445566778");
  assert.equal(tracks[0].source, "facebook");
  assert.equal(music.hasNativeMusicIds(tracks[0]), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].variables.product, "MSGR_DIRECT_MUSIC_STICKER");
  assert.deepEqual(seen[0].variables.params, { first: 20, search_text: "mood off" });
  assert.ok(logs.some((l) => l.includes("fb-picker-search start actor=yes")));
  assert.ok(logs.some((l) => l.includes("fb-picker-search route=mw-msgr_direct_music_sticker tracks=1")));
});

test("picker: MW products are harvested AudioLibraryProduct values only", () => {
  for (const product of music.MW_MUSIC_PRODUCTS) {
    assert.ok(!["MESSENGER", "MUSIC_NOTES"].includes(product), `${product} answered noncoercible live`);
  }
  assert.equal(music.MW_MUSIC_PRODUCTS[0], "MSGR_DIRECT_MUSIC_STICKER");
});

// ---------- picker: Stories selector shape ----------

// Harvested StoriesCreateMusicSelectorBody_content
// operation shape: item carries display_id +
// display_title; sub_items carry only AudioAsset
// fields (id, title/display_artist { text },
// cover_artwork) — no display_id selection.
const storiesPayload = {
  data: {
    xfb_music_picker_connection_container: {
      items: {
        edges: [
          {
            node: {
              item: {
                __typename: "MediaTag",
                display_item_type: "TAG",
                display_title: { text: "Trending" },
                display_id: "tag-1"
              },
              sub_items: [
                {
                  __typename: "AudioAsset",
                  id: "998877665544332",
                  album_title: "Saiyaara",
                  cover_artwork: { uri: "https://img.example/saiyaara.jpg" },
                  title: { text: "Saiyaara" },
                  display_artist: { text: "Tanishk Bagchi" },
                  display_image: { uri: "https://img.example/saiyaara.jpg" },
                  duration_in_ms: 371000,
                  progressive_download: [{ url: "https://cdn.example/saiyaara.m4a" }]
                }
              ]
            }
          },
          {
            node: {
              item: {
                __typename: "AudioAsset",
                display_item_type: "TRACK",
                display_id: "111222333444555",
                display_title: { text: "Mood Off" },
                id: "111222333444555",
                title: { text: "Mood Off" },
                display_artist: { text: "K.Freshh" },
                duration_in_ms: 214000,
                progressive_download: [{ url: "https://cdn.example/mood-off.m4a" }]
              },
              sub_items: []
            }
          }
        ],
        page_info: { end_cursor: "c1", has_next_page: false }
      }
    }
  }
};

test("extractMwTracks: Stories sub_items parse by AudioAsset id, object titles read as text", () => {
  const tracks = music.extractMwTracks(storiesPayload, 5);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].displayId, "998877665544332");
  assert.equal(tracks[0].title, "Saiyaara");
  assert.equal(tracks[0].artist, "Tanishk Bagchi");
  assert.equal(tracks[0].coverUrl, "https://img.example/saiyaara.jpg");
  assert.equal(tracks[0].album, "Saiyaara");
  assert.equal(tracks[1].displayId, "111222333444555");
  assert.equal(tracks[1].title, "Mood Off");
  assert.ok(!tracks.some((t) => t.title.includes("[object")), "object titles never stringify");
});

test("stories doc: harvested id + search variables", () => {
  const doc = music.storiesMusicDoc({});
  assert.equal(doc.docId, "23943555345255534");
  assert.equal(doc.friendlyName, "StoriesCreateMusicSelectorMainPageQuery");
  assert.equal(music.storiesMusicDoc({ storiesDocId: "42" }).docId, "42");
  assert.deepEqual(music.buildStoriesMusicVariables("mood off", 5), {
    params: { first: 20, search_text: "mood off" },
    product: "FB_CAMERA"
  });
});

// ---------- picker: reel nesting tolerance ----------

test("extractReelTracks: connection nesting items{edges[{node{item}}]} parses", () => {
  const payload = {
    data: {
      fb_music_picker_container: {
        items: {
          edges: [
            {
              node: {
                item: {
                  __typename: "AudioAsset",
                  display_id: "587784541076604",
                  song_id: "112233445566778",
                  display_title: { text: "Mood Off" },
                  display_subtitle: { text: "K.Freshh" },
                  progressive_download: [{ url: "https://cdn.example/mood-off.m4a" }],
                  duration_in_ms: 214000
                }
              }
            }
          ]
        }
      }
    }
  };
  const tracks = music.extractReelTracks(payload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].displayId, "587784541076604");
});

test("extractReelTracks: library track alias merges under the item", () => {
  const payload = {
    data: {
      fb_music_picker_container: {
        items: [
          {
            item: {
              display_id: "998877665544332",
              display_title: { text: "Saiyaara" },
              display_subtitle: { text: "Tanishk Bagchi" },
              display_image: { uri: "https://img.example/s.jpg" },
              track: {
                progressive_download: [{ url: "https://cdn.example/s.m4a" }],
                duration_in_ms: 371000,
                is_license_music: true
              }
            }
          }
        ]
      }
    }
  };
  const tracks = music.extractReelTracks(payload, 5);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].previewUrl, "https://cdn.example/s.m4a");
  assert.equal(tracks[0].durationMs, 371000);
});

test("describePickerShape: names container item counts + first item keys, never values", () => {
  const shape = music.describePickerShape(stickerPayload);
  assert.ok(shape.includes("xfb_music_picker_connection_container:items=1"));
  assert.ok(shape.includes("first=AudioAsset["));
  assert.ok(!shape.includes("587784541076604"), "id values never logged");
  assert.ok(!shape.includes("Mood Off"), "title values never logged");
  const empty = music.describePickerShape({ data: { fb_music_picker_container: { items: [] } } });
  assert.ok(empty.includes("fb_music_picker_container:items=0"));
  const stories = music.describePickerShape(storiesPayload);
  assert.ok(stories.includes("items=2"));
  assert.ok(stories.includes("subs=1"));
});

test("picker: zero-track log line carries the picker shape + actor line", async () => {
  const logs = [];
  const graphql = {
    postGraphql: async () => ({ data: { fb_music_picker_container: { items: [] } } })
  };
  const tracks = await music.searchMusicFbReel("x", {
    limit: 5,
    graphql,
    deps: {},
    log: (l) => logs.push(l),
    actorId: ""
  });
  assert.deepEqual(tracks, []);
  assert.ok(logs.some((l) => l.includes("fb-picker-search start actor=no")));
  assert.ok(logs.some((l) => l.includes("route=fb-reel tracks=0") && l.includes("fb_music_picker_container:items=0")));
});

test("buildReelMusicVariables: plain-doc params omit caller_id when callerId is null", () => {
  const fb = music.buildReelMusicVariables("x", 5, { actorId: "7", browseSessionId: "s1" });
  assert.equal(fb.params.caller_id, "www_cpx_reel_composer");
  const plain = music.buildReelMusicVariables("x", 5, { actorId: "7", browseSessionId: "s1", callerId: null });
  assert.equal(plain.params.caller_id, undefined);
  assert.equal(plain.params.creation_tools_actor_id, "7");
  assert.equal(plain.params.product, "CREATOR_STUDIO");
});

// ---------- IG cookies: imperfect pastes ----------

const IG_PAIRS = [
  ["sessionid", "4242%3Ajsonsession%3Azz"],
  ["ds_user_id", "4242"],
  ["csrftoken", "csrf-paste-1"],
  ["mid", "mid-paste-1"],
  ["ig_did", "did-paste-1"]
];

function assertFullPaste(parsed, label) {
  assert.equal(parsed.format, "header", label);
  assert.equal(parsed.count, 5, `${label}: every cookie survives the paste`);
  assert.equal(parsed.cookies.sessionid, "4242%3Ajsonsession%3Azz", label);
  assert.equal(parsed.cookies.ds_user_id, "4242", label);
  assert.equal(parsed.cookies.csrftoken, "csrf-paste-1", label);
  assert.equal(parsed.cookies.mid, "mid-paste-1", label);
  assert.equal(parsed.cookies.ig_did, "did-paste-1", label);
}

test("ig cookies: space-joined one-line paste keeps every cookie", () => {
  const paste = IG_PAIRS.map(([k, v]) => `${k}=${v}`).join(" ");
  assertFullPaste(music.parseIgCookies(paste), "space paste");
});

test("ig cookies: comma-joined paste keeps every cookie", () => {
  const paste = IG_PAIRS.map(([k, v]) => `${k}=${v}`).join(", ");
  assertFullPaste(music.parseIgCookies(paste), "comma paste");
});

test("ig cookies: semicolon + line-break paste keeps every cookie", () => {
  const paste = "sessionid=4242%3Ajsonsession%3Azz; ds_user_id=4242;\r\ncsrftoken=csrf-paste-1\nmid=mid-paste-1; ig_did=did-paste-1";
  assertFullPaste(music.parseIgCookies(paste), "multiline paste");
});

test("ig cookies: quote-wrapped paste keeps every cookie", () => {
  const paste = `"${IG_PAIRS.map(([k, v]) => `${k}=${v}`).join("; ")}"`;
  assertFullPaste(music.parseIgCookies(paste), "quoted paste");
});

test("ig cookies: config from an imperfect paste carries the full set, logs stay value-free", () => {
  const paste = IG_PAIRS.map(([k, v]) => `${k}=${v}`).join(" ");
  const cfg = music.igMusicConfig({ igCookies: paste });
  assert.equal(cfg.sessionId, "4242%3Ajsonsession%3Azz");
  assert.equal(cfg.dsUserId, "4242");
  assert.equal(cfg.csrfToken, "csrf-paste-1");
  assert.equal(cfg.cookieCount, 5);
  assert.equal(music.igAuthSummary(cfg), "auth=full-cookies count=5 format=header");
  const headers = music.buildIgAuthHeaders(cfg);
  assert.ok(headers.Cookie.includes("mid=mid-paste-1"));
  assert.ok(headers.Cookie.includes("ig_did=did-paste-1"));
  assert.ok(!music.igAuthSummary(cfg).includes("4242%3A"), "summary never carries values");
});
