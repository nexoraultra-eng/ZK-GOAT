"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const catalog = require("../scripts/cmds/assets/zkMusicCatalog");
const musicEngine = require("../fb-chat-api/fca-zk/music");
const musicCmd = require("../scripts/cmds/music");

function tempCatalogPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-music-catalog-"));
  return path.join(dir, "zk-music-catalog.json");
}

function resetCatalog() {
  const file = tempCatalogPath();
  catalog._test.reset(file);
  return file;
}

// Received music sticker in the mautrix-meta
// MessageContentMusicSticker shape (v2.9.32 facts).
const mautrixStickerEvent = {
  type: "message",
  threadID: "4752447851652499",
  senderID: "61591196174982",
  messageID: "mid.music.1",
  attachments: [{
    type: "music_sticker",
    media_content_fbid: "99001",
    audio_asset_id: "88001",
    attribution_link: "https://example.invalid/track",
    preview_url: "https://img.example/cover.jpg",
    audio_track: {
      title: "Saiyaara",
      display_artist: "Tanishk Bagchi",
      web_30s_preview_download_url: "https://audio.example/fb-30s.m4a"
    }
  }]
};

// XMA share shape: attachment-level id + playable fields.
const xmaStickerEvent = {
  type: "message",
  threadID: "4752447851652499",
  senderID: "61591196174982",
  messageID: "mid.music.2",
  attachments: [{
    type: "share",
    ID: "77001",
    title: "Tum Hi Ho",
    subtitle: "Mithoon, Arijit Singh",
    playable_url: "https://audio.example/tumhiho.m4a",
    image: { uri: "https://img.example/aashiqui2.jpg" }
  }]
};

const photoEvent = {
  type: "message",
  threadID: "4752447851652499",
  senderID: "61591196174982",
  messageID: "mid.photo.1",
  attachments: [{ type: "photo", ID: "123", url: "https://img.example/p.jpg" }]
};

// ---------- extraction ----------

test("extractMusicSticker reads split ids + audio_track from a received sticker", () => {
  const { track, musicish } = catalog.extractMusicSticker(mautrixStickerEvent);
  assert.equal(musicish, true);
  assert.equal(track.title, "Saiyaara");
  assert.equal(track.artist, "Tanishk Bagchi");
  assert.equal(track.mediaContentFbid, "99001");
  assert.equal(track.audioAssetId, "88001");
  assert.equal(track.fbMusicId, "99001");
  assert.equal(track.previewUrl, "https://audio.example/fb-30s.m4a");
  assert.equal(track.coverUrl, "https://img.example/cover.jpg");
  assert.equal(track.source, "catalog");
});

test("extractMusicSticker reads the attachment fbid from an XMA share", () => {
  const { track } = catalog.extractMusicSticker(xmaStickerEvent);
  assert.equal(track.title, "Tum Hi Ho");
  assert.equal(track.artist, "Mithoon, Arijit Singh");
  assert.equal(track.attachmentFbid, "77001");
  assert.equal(track.previewUrl, "https://audio.example/tumhiho.m4a");
  assert.equal(track.coverUrl, "https://img.example/aashiqui2.jpg");
});

test("extractMusicSticker ignores ordinary photos", () => {
  const { track, musicish } = catalog.extractMusicSticker(photoEvent);
  assert.equal(track, null);
  assert.equal(musicish, false);
});

test("extractMusicSticker flags music-ish attachments without re-shareable ids", () => {
  const event = {
    attachments: [{ type: "music_sticker", title: "Mystery", display_artist: "Someone" }]
  };
  const { track, musicish } = catalog.extractMusicSticker(event);
  assert.equal(track, null);
  assert.equal(musicish, true);
});

// ---------- catalog store + fuzzy match ----------

test("recordTrack persists to disk and findMatches fuzzy-matches title and artist", () => {
  const file = resetCatalog();
  const record = catalog.recordTrack(
    { title: "Saiyaara", artist: "Tanishk Bagchi", mediaContentFbid: "99001", audioAssetId: "88001" },
    { threadID: "4752447851652499", now: 1000 }
  );
  assert.equal(record.fbMusicId, "99001");
  assert.equal(record.seenCount, 1);
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(Object.keys(onDisk.tracks).length, 1);

  assert.equal(catalog.findMatches("saiyara", 5)[0].title, "Saiyaara");
  assert.equal(catalog.findMatches("Saiyaara Tanishk", 5)[0].score >= 85, true);
  assert.equal(catalog.findMatches("tanishk bagchi", 5).length, 1);
  assert.equal(catalog.findMatches("completely unrelated song", 5).length, 0);
});

test("recordTrack merges repeat captures and counts sightings", () => {
  resetCatalog();
  catalog.recordTrack({ title: "Saiyaara", artist: "Tanishk Bagchi", mediaContentFbid: "99001" }, { now: 1000 });
  const again = catalog.recordTrack(
    { title: "Saiyaara", artist: "Tanishk Bagchi", attachmentFbid: "77001", previewUrl: "https://audio.example/x.m4a" },
    { threadID: "111", now: 2000 }
  );
  assert.equal(again.seenCount, 2);
  assert.equal(again.mediaContentFbid, "99001");
  assert.equal(again.attachmentFbid, "77001");
  assert.equal(again.capturedAt, 1000);
  assert.equal(again.lastSeenAt, 2000);
  assert.deepEqual(again.threadIDs, ["111"]);
});

test("scoreMatch ranks exact title above token overlap", () => {
  const record = { title: "Tum Hi Ho", artist: "Arijit Singh" };
  assert.equal(catalog.scoreMatch("tum hi ho", record), 100);
  assert.equal(catalog.scoreMatch("tum hi", record) >= 85, true);
  assert.equal(catalog.scoreMatch("arijit", record) >= 50, true);
  assert.equal(catalog.scoreMatch("saiyara", record), 0);
});

// ---------- capture ----------

test("captureFromEvent catalogs a sticker, dedupes by messageID, skips the bot itself", () => {
  const file = resetCatalog();
  const logs = [];
  const log = (line) => logs.push(line);
  const first = catalog.captureFromEvent(mautrixStickerEvent, { botID: "61597621354473", log });
  assert.equal(first.captured, true);
  assert.equal(first.track.title, "Saiyaara");
  const dup = catalog.captureFromEvent(mautrixStickerEvent, { botID: "61597621354473", log });
  assert.equal(dup.captured, false);
  const own = catalog.captureFromEvent(
    { ...xmaStickerEvent, messageID: "mid.music.own", senderID: "61597621354473" },
    { botID: "61597621354473", log }
  );
  assert.equal(own.captured, false);
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(Object.keys(onDisk.tracks).length, 1);
  assert.equal(logs.some((l) => l.includes("[ZK MusicCap] cataloged")), true);
});

test("captureFromEvent logs the full structure only with ZK_MUSIC_CAPTURE=1, redacted", () => {
  resetCatalog();
  const logs = [];
  const event = {
    ...mautrixStickerEvent,
    messageID: "mid.music.redact",
    attachments: [{ ...mautrixStickerEvent.attachments[0], session_token: "SECRET-VALUE" }]
  };
  catalog.captureFromEvent(event, { botID: "61597621354473", log: (l) => logs.push(l), capture: false });
  assert.equal(logs.some((l) => l.includes("SECRET-VALUE")), false);
  assert.equal(logs.some((l) => l.includes('"attachments"')), false);

  const logs2 = [];
  catalog.captureFromEvent(
    { ...event, messageID: "mid.music.redact2" },
    { botID: "61597621354473", log: (l) => logs2.push(l), capture: true }
  );
  const structure = logs2.find((l) => l.includes('"attachments"'));
  assert.ok(structure, "full-structure line expected with capture on");
  assert.equal(structure.includes("SECRET-VALUE"), false);
  assert.equal(structure.includes("[redacted]"), true);
});

test("music command onAnyEvent captures without replying", async () => {
  const file = resetCatalog();
  const result = await musicCmd.onAnyEvent({
    event: mautrixStickerEvent,
    api: { getCurrentUserID: () => "61597621354473" }
  });
  assert.equal(result, undefined);
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(Object.keys(onDisk.tracks).length, 1);
});

// ---------- re-share wire order ----------

test("catalog tracks re-share MEDIA-first with the attachment fbid", () => {
  const track = {
    title: "Saiyaara",
    artist: "Tanishk Bagchi",
    source: "catalog",
    mediaContentFbid: "99001",
    audioAssetId: "88001",
    attachmentFbid: "77001"
  };
  const attempts = musicEngine.buildNativeMusicTasks(track, "4752447851652499", {});
  assert.equal(attempts[0].kind, "media");
  const payload = JSON.parse(attempts[0].lsTaskOpts.tasks[0].payload);
  assert.equal(payload.send_type, 3);
  assert.deepEqual(payload.attachment_fbids, ["77001"]);
  assert.deepEqual(attempts.map((a) => a.kind), ["media", "sticker", "sticker-audio", "media-audio"]);
  const stickerPayload = JSON.parse(attempts[1].lsTaskOpts.tasks[0].payload);
  assert.equal(stickerPayload.send_type, 2);
  assert.equal(stickerPayload.sticker_id, "99001");
});

test("non-catalog tracks keep the sticker-first order", () => {
  const track = {
    title: "Saiyaara",
    artist: "Tanishk Bagchi",
    source: "facebook",
    mediaContentFbid: "99001",
    audioAssetId: "88001",
    attachmentFbid: "77001"
  };
  const attempts = musicEngine.buildNativeMusicTasks(track, "4752447851652499", {});
  assert.equal(attempts[0].kind, "sticker");
  const mediaPayload = JSON.parse(attempts[2].lsTaskOpts.tasks[0].payload);
  assert.deepEqual(mediaPayload.attachment_fbids, ["77001"]);
});

test("normalizeTrack carries attachmentFbid", () => {
  const track = musicEngine.normalizeTrack(
    { title: "Saiyaara", display_artist: "Tanishk Bagchi", attachment_fbid: "77001" },
    "catalog"
  );
  assert.equal(track.attachmentFbid, "77001");
  assert.equal(track.source, "catalog");
});

// ---------- catalog-first search ----------

test("searchTracks direct: strong catalog hit skips the network search", async () => {
  resetCatalog();
  catalog.recordTrack({ title: "Saiyaara", artist: "Tanishk Bagchi", mediaContentFbid: "99001" }, { now: 1000 });
  let networkCalls = 0;
  const api = {
    searchMusic: async () => {
      networkCalls++;
      return { tracks: [], source: "itunes" };
    }
  };
  const found = await musicCmd._test.searchTracks(api, "saiyara", 5, { direct: true });
  assert.equal(networkCalls, 0);
  assert.equal(found.source, "catalog");
  assert.equal(found.tracks[0].title, "Saiyaara");
  assert.equal(found.tracks[0].fbMusicId, "99001");
});

test("searchTracks list: catalog hits lead, network results fill, deduped", async () => {
  resetCatalog();
  catalog.recordTrack({ title: "Saiyaara", artist: "Tanishk Bagchi", mediaContentFbid: "99001" }, { now: 1000 });
  const api = {
    searchMusic: async () => ({
      tracks: [
        { title: "Saiyaara", artist: "Tanishk Bagchi", fbMusicId: "99001", source: "facebook" },
        { title: "Saiyaara (Reprise)", artist: "Someone Else", source: "itunes" }
      ],
      source: "itunes"
    })
  };
  const found = await musicCmd._test.searchTracks(api, "saiyara", 5, { direct: false });
  assert.equal(found.source, "catalog");
  assert.equal(found.tracks.length, 2);
  assert.equal(found.tracks[0].source, "catalog");
  assert.equal(found.tracks[1].title, "Saiyaara (Reprise)");
});

test("searchTracks falls back to catalog hits when the network search fails", async () => {
  resetCatalog();
  catalog.recordTrack({ title: "Saiyaara", artist: "Tanishk Bagchi", mediaContentFbid: "99001" }, { now: 1000 });
  const api = {
    searchMusic: async () => {
      throw new Error("network down");
    }
  };
  const found = await musicCmd._test.searchTracks(api, "saiyara song", 5, { direct: false });
  assert.equal(found.source, "catalog");
  assert.equal(found.tracks[0].title, "Saiyaara");
});
