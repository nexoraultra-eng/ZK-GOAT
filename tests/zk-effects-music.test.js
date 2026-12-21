"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const zkTextEffects = require("../fb-chat-api/src/zkTextEffects");
const zkFca = require("../scripts/cmds/assets/zkFca.js");
const { createSender } = require("../fb-chat-api/fca-zk/send");
const musicEngine = require("../fb-chat-api/fca-zk/music");
const zkEngine = require("../fb-chat-api/zkEngine");
const uptimeCmd = require("../scripts/cmds/uptime.js");
// prefix.js captures global.utils at load time.
global.utils = { getPrefix: () => "_" };
const prefixCmd = require("../scripts/cmds/prefix.js");
const musicCmd = require("../scripts/cmds/music.js");

function mockMessage(captured, reactions) {
  return {
    reply: async (form) => {
      captured.push(form);
      return { messageID: `sent-${captured.length}`, threadID: "t1" };
    },
    reaction: async (emoji) => {
      reactions.push(emoji);
    },
    SyntaxError: async () => ({ messageID: "syntax" })
  };
}

const baseEvent = () => ({
  threadID: "t1",
  messageID: "e1",
  senderID: "u1",
  body: "",
  timestamp: Date.now()
});

// ---------- effect catalog ----------

test("effect catalog resolves text + seasonal effects plus aliases (avatar removed v2.9.7)", () => {
  const names = [
    "love", "gift_wrap", "fire", "celebration", "magic",
    "halloween", "nom_nom_dash", "new_years", "valentines_day", "anti_valentines"
  ];
  for (const name of names) {
    const info = zkTextEffects.resolveEffectInfo(name);
    assert.ok(info, `missing effect ${name}`);
    assert.equal(info.name, name);
  }
  assert.equal(zkTextEffects.resolveEffectInfo("confetti").name, "celebration");
  assert.equal(zkTextEffects.resolveEffectInfo("gift").name, "gift_wrap");
  assert.equal(zkTextEffects.resolveEffectInfo("Gift Wrap").name, "gift_wrap");
  assert.equal(zkTextEffects.resolveEffectInfo("sparkles").name, "magic");
  assert.equal(zkTextEffects.resolveEffectInfo("nope"), null);
  assert.equal(zkTextEffects.resolveEffectInfo(""), null);
  // v2.9.7: avatar effects removed from the catalog.
  for (const name of ["avatar_love", "avatar_anger", "avatar_laugh", "avatar_cry"]) {
    assert.equal(zkTextEffects.resolveEffectInfo(name), null, `${name} must not resolve`);
  }
});

test("power-up ids 1-4 verified (celebration=3, fire=4); magic/seasonal unverified; avatar removed", () => {
  // v2.9.5: ids from the captured message_powerup_data enum
  // (mautrix/facebook) = Nexus-FCA's live-verified list.
  assert.equal(zkTextEffects.getTextEffectId({ effect: "love" }), "1");
  assert.equal(zkTextEffects.getTextEffectId({ effect: "gift_wrap" }), "2");
  assert.equal(zkTextEffects.getTextEffectId({ effect: "celebration" }), "3");
  assert.equal(zkTextEffects.getTextEffectId({ effect: "fire" }), "4");
  assert.equal(zkTextEffects.getTextEffectId({ effect: "magic" }), "5");
  assert.equal(zkTextEffects.resolveEffectInfo("magic").verified, false);
  assert.equal(zkTextEffects.resolveEffectInfo("magic").fallbackId, "3");
  const seasonal = zkTextEffects.resolveEffectInfo("halloween");
  assert.equal(seasonal.verified, false);
  assert.equal(seasonal.fallbackId, "4", "halloween degrades to fire=4");
  // v2.9.7: avatar effects removed — no id, no resolution.
  assert.equal(zkTextEffects.resolveEffectInfo("avatar_love"), null);
  assert.equal(zkTextEffects.getTextEffectId({ effect: "avatar_love" }), null);
  assert.equal(zkTextEffects.getTextEffectId({ effect: "avatar_anger" }), null);
  assert.equal(zkTextEffects.getTextEffectId({ effect: "unknown-effect" }), null);
  assert.equal(zkTextEffects.getTextEffectId({ body: "hi" }), null);
  // Power-up wire fields exist only for captured ids 1-4.
  assert.deepEqual(zkTextEffects.getPowerUpFields("fire"), {
    power_up_style: 4,
    powerUpName: "FIRE",
    metadata_dataclass: { power_up: { power_up_style: "FIRE" } }
  });
  assert.equal(zkTextEffects.getPowerUpFields("gift_wrap").powerUpName, "GIFTWRAP");
  assert.equal(zkTextEffects.getPowerUpFields("magic"), null);
  assert.equal(zkTextEffects.getPowerUpFields("avatar_laugh"), null);
});

test("random effect helpers stay in their pools; avatar helpers return null (v2.9.7)", () => {
  assert.equal(zkTextEffects.randomTextEffect(() => 0).kind, "text");
  assert.equal(zkTextEffects.randomAvatarEffect(() => 0), null);
  assert.equal(zkFca.randomAvatarEffect(() => 0.99), null);
  assert.equal(zkFca.resolveEffect("avatar_cry"), null);
  assert.equal(zkFca.EFFECT_LIST.length, 10);
  assert.ok(zkFca.EFFECT_LIST.every((e) => e.kind !== "avatar"), "no avatar entries in the list");
});

test("withReactionFeedback sets hourglass then check, cross on failure", async () => {
  const reactions = [];
  const message = mockMessage([], reactions);
  const event = baseEvent();
  const ok = await zkFca.withReactionFeedback({ message, api: {}, event }, async () => "done");
  assert.equal(ok, "done");
  assert.deepEqual(reactions, ["⏳", "✅"]);

  reactions.length = 0;
  await assert.rejects(
    zkFca.withReactionFeedback({ message, api: {}, event }, async () => {
      throw new Error("boom");
    })
  );
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("sendWithEffect with an avatar effect name sends plain (v2.9.7 defensive)", async () => {
  const captured = [];
  const message = mockMessage(captured, []);
  const api = { getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message,
    event: baseEvent(),
    body: "hahaha",
    effect: "avatar_laugh"
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].effect, undefined, "avatar effects removed: plain send");
  assert.equal(captured[0].attachment, undefined, "no avatar picture attached");
  assert.equal(captured[0].text_effect_id, undefined);
  assert.equal(captured[0].body, "hahaha");
});

// ---------- FCA ZK sender: seasonal fallback + avatar shape ----------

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

test("ZK sender retries unverified seasonal effect with fallback id", async () => {
  const forms = [];
  let calls = 0;
  const http = {
    postForm: async (url, form) => {
      forms.push({ ...form });
      calls += 1;
      if (calls === 1) {
        const err = new Error("invalid text effect");
        err.zkErrorClass = "unknown";
        throw err;
      }
      return { status: 200, body: JSON.stringify({ payload: { message_id: "mid.1" } }) };
    }
  };
  const sender = createSender(fakeSession(), http, null, () => null, {});
  const result = await sender.sendMessage({ body: "boo", effect: "halloween" }, "t1");
  assert.equal(result.messageID, "mid.1");
  assert.equal(forms.length, 2);
  assert.equal(forms[0].text_effect_id, "6");
  assert.equal(forms[0].power_up_style, undefined, "unverified candidate carries no power-up fields");
  assert.equal(forms[1].text_effect_id, "4", "halloween fallback is fire=4");
  assert.equal(forms[1].power_up_style, "4");
  assert.equal(forms[1].metadata_dataclass, JSON.stringify({ power_up: { power_up_style: "FIRE" } }));
});

test("ZK sender avatar effect name sends plain, no upload (v2.9.7)", async () => {
  const forms = [];
  const uploads = [];
  const http = {
    postMultipart: async (url, fields) => {
      uploads.push(fields.upload_1024); // v2.9.94 spec change: legacy upload field name
      return { status: 200, body: JSON.stringify({ payload: { metadata: [{ image_id: "img9" }] } }) };
    },
    postForm: async (url, form) => {
      forms.push({ ...form });
      return { status: 200, body: JSON.stringify({ payload: { message_id: "mid.2" } }) };
    }
  };
  const sender = createSender(fakeSession(), http, null, () => null, {});
  const result = await sender.sendMessage({ body: "love you", effect: "avatar_love" }, "t1");
  assert.equal(result.messageID, "mid.2");
  assert.equal(uploads.length, 0, "no WebP compositing/upload for removed avatar effects");
  assert.equal(forms[0].body, "love you");
  assert.equal(forms[0].text_effect_id, undefined);
  assert.equal(forms[0].send_type, undefined);
});

test("ZK sender unknown effect sends plain, never fails", async () => {
  const forms = [];
  const http = {
    postForm: async (url, form) => {
      forms.push({ ...form });
      return { status: 200, body: JSON.stringify({ payload: { message_id: "mid.3" } }) };
    }
  };
  const sender = createSender(fakeSession(), http, null, () => null, {});
  const result = await sender.sendMessage({ body: "hi", effect: "does-not-exist" }, "t1");
  assert.equal(result.messageID, "mid.3");
  assert.equal(forms[0].text_effect_id, undefined);
});

// ---------- zkEngine adapter effect mapping ----------

function fakeRawApi(captured) {
  return {
    getCurrentUserID: () => "111",
    getAppState: () => [{ key: "c_user", value: "111" }],
    sendMessage: async (form) => {
      captured.push(form);
      return { messageID: "raw1", threadID: "t1" };
    },
    OldMessage: async (form) => {
      captured.push(form);
      return { messageID: "raw2", threadID: "t1" };
    }
  };
}

test("zkEngine zk: avatar effect name sends plain (v2.9.7)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, {}, "zk");
  await api.sendMessage({ body: "hi", effect: "avatar_anger" }, "t1");
  assert.equal(captured[0].effect, undefined, "avatar effects removed: no effect name rides along");
  assert.equal(captured[0].text_effect_id, undefined);
  assert.equal(captured[0].text_effect_ids, undefined);
  assert.equal(captured[0].body, "hi");
});

test("zkEngine FCA ZK: avatar name sends plain, seasonal + magic map to ids (v2.9.87)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, {}, "zk");
  await api.sendMessage({ body: "hi", effect: "avatar_love" }, "t1");
  assert.equal(captured[0].text_effect_id, undefined, "avatar effects removed: plain send");
  assert.equal(captured[0].attachment, undefined, "no composited WebP attachment");
  assert.equal(captured[0].body, "hi");
  await api.sendMessage({ body: "hi", effect: "halloween" }, "t1");
  assert.equal(captured[1].text_effect_id, "4", "seasonal degrades to fire id");
  await api.sendMessage({ body: "hi", effect: "magic" }, "t1");
  assert.equal(captured[2].text_effect_id, "5", "FCA ZK sends magic natively");
  assert.deepEqual(zkEngine.EFFECT_ID_BY_NAME, {
    love: "1", hearts: "1", heart: "1", gift: "2", present: "2", box: "2",
    giftbox: "2", gift_wrap: "2", fire: "4", flame: "4", hot: "4",
    confetti: "3", party: "3", celebrate: "3", celebration: "3",
    halloween: "4", nom_nom_dash: "3", new_years: "3",
    valentines_day: "1", anti_valentines: "4", magic: "5", sparkles: "5", star: "5"
  });
  assert.equal(zkEngine.NX_AVATAR_FALLBACK, undefined, "avatar fallback map removed");
});

// ---------- music engine ----------

const itunesPayload = {
  results: [
    {
      trackId: 123,
      trackName: "Tumi Robe Nirobe",
      artistName: "Rabindra Sangeet",
      collectionName: "Album",
      trackTimeMillis: 214000,
      artworkUrl100: "https://img.example/100x100bb.jpg",
      previewUrl: "https://audio.example/preview.m4a",
      trackViewUrl: "https://music.example/track"
    }
  ]
};

test("searchMusicItunes maps iTunes results", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const tracks = await musicEngine.searchMusicItunes("tumi", { limit: 5, fetchImpl });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, "Tumi Robe Nirobe");
  assert.equal(tracks[0].coverUrl, "https://img.example/600x600bb.jpg");
  assert.equal(tracks[0].source, "itunes");
  assert.equal(musicEngine.formatDuration(214000), "3:34");
});

test("searchMusic falls back to iTunes and maps FB rate limit", async () => {
  const graphql = {
    postGraphql: async () => {
      const err = new Error("rate limit exceeded");
      err.zkErrorClass = "rate-limit";
      throw err;
    }
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => itunesPayload });
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl, musicSearchDocId: "12345" });
  const result = await music.searchMusic("tumi", { limit: 3 });
  assert.equal(result.source, "itunes");
  assert.equal(result.rateLimited, true);
  assert.equal(result.tracks[0].title, "Tumi Robe Nirobe");
});

test("searchMusic extracts Facebook tracks when GraphQL answers", async () => {
  const graphql = {
    postGraphql: async () => ({
      data: {
        music_search: {
          results: [
            { music_id: "fb9", title: "FB Song", artist: "FB Artist", duration_ms: 180000, cover_url: "https://img.example/c.jpg" }
          ]
        }
      }
    })
  };
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { musicSearchDocId: "12345" });
  const result = await music.searchMusic("fb", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].fbMusicId, "fb9");
});

test("sendMusicSticker falls back to audio only when native send fails", async () => {
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      if (form.sticker) throw new Error("native sticker rejected");
      return { messageID: "fb1", threadID };
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {});
  const result = await music.sendMusicSticker(
    { fbMusicId: "fb9", title: "FB Song", artist: "FB Artist", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback");
  assert.equal(sent[0].form.sticker, "fb9", "native sticker attempted first");
  // v2.9.41: audio-only fallback — one preview send
  // with the one-line caption, no cover.
  assert.equal(sent.length, 2);
  assert.equal(sent[1].form.attachment, "https://audio.example/p.m4a");
  assert.equal(sent[1].form.body, "🎵 FB Song - FB Artist");
});

test("sendMusicSticker native success reports music-sticker via", async () => {
  const sent = [];
  const sender = {
    OldMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: "st1", threadID };
    },
    sendMessage: async () => {
      throw new Error("fallback must not run after native success");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), null, null, sender, {});
  const result = await music.sendMusicSticker({ fbMusicId: "fb9", title: "S", artist: "A" }, "t1");
  assert.equal(result.via, "music-sticker");
  assert.equal(sent[0].form.sticker, "fb9");
});

// ---------- commands ----------

test("uptime replies plain (no effect) + reaction feedback", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = { getCurrentUserID: () => "111" };
  await uptimeCmd.onStart({
    event: baseEvent(),
    message,
    api,
    usersData: { getAll: async () => [{}, {}] },
    threadsData: { getAll: async () => [{}] }
  });
  assert.equal(captured.length, 1);
  assert.equal(typeof captured[0] === "object" ? captured[0].effect : undefined, undefined, "uptime sends no effect");
  assert.match(String(typeof captured[0] === "string" ? captured[0] : captured[0].body), /^┌───── ⏱️ UPTIME ⬤/);
  assert.match(String(typeof captured[0] === "string" ? captured[0] : captured[0].body), /│ 👥 Users: 2/);
  assert.match(String(typeof captured[0] === "string" ? captured[0] : captured[0].body), /│ 💬 Threads: 1/);
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("prefix replies are the ZK prefix card (v2.9.9, author ZK Zihad)", async () => {
  assert.equal(prefixCmd.config.author, "ZK Zihad");
  const captured = [];
  const message = mockMessage(captured, []);
  const api = { getCurrentUserID: () => "111" };
  global.GoatBot = global.GoatBot || {};
  global.GoatBot.config = { prefix: "_" };
  const getLang = (key, ...vals) => `${key}:${vals.join(",")}`;
  const onChat = await prefixCmd.onChat({ event: { ...baseEvent(), body: "prefix" }, message, getLang, api });
  await onChat();
  assert.equal(captured.length, 1);
  assert.equal(typeof captured[0] === "object" ? captured[0].effect : undefined, undefined, "prefix replies carry no effect");
  assert.match(String(typeof captured[0] === "string" ? captured[0] : captured[0].body), /ᴘʀᴇғɪx ɪɴғᴏ/);
});

test("music command: best match streams audio with reaction feedback", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const reactions = [];
    const captured = [];
    const message = mockMessage(captured, reactions);
    let stickerCalls = 0;
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song A", artist: "Artist A", coverUrl: "", previewUrl: "https://audio.example/a.m4a" }],
        source: "itunes"
      }),
      sendMusicSticker: async () => { stickerCalls += 1; return { messageID: "ms1", via: "fallback" }; }
    };
    await musicCmd.onStart({ args: ["Song", "A"], message, event: baseEvent(), api });
    assert.equal(stickerCalls, 0, "no native ids -> audio route");
    assert.equal(captured.length, 1);
    assert.equal(String(captured[0].body), "🎵 Song A - Artist A");
    assert.ok(captured[0].attachment && typeof captured[0].attachment.pipe === "function");
    assert.deepEqual(reactions, ["⏳", "✅"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("music command: -c list registers reply; number reply sends chosen track", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "audio/mp4" },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const tracks = [
      { id: "1", title: "One", artist: "A", coverUrl: "", previewUrl: "https://audio.example/one.m4a" },
      { id: "2", title: "Two", artist: "B", coverUrl: "", previewUrl: "https://audio.example/two.m4a" }
    ];
    const api = {
      searchMusic: async () => ({ tracks, source: "itunes" })
    };
    global.GoatBot = global.GoatBot || {};
    global.GoatBot.onReply = new Map();

    await musicCmd.onStart({ args: ["-c", "2", "song"], message, event: baseEvent(), api });
    assert.match(String(captured[0]), /Reply with the number to send the song:/);
    assert.match(String(captured[0]), /1\. One - A/);
    assert.match(String(captured[0]), /2\. Two - B/);
    const registration = [...global.GoatBot.onReply.values()][0];
    assert.ok(registration, "onReply registered");
    assert.equal(registration.commandName, "music");

    await musicCmd.onReply({
      event: { ...baseEvent(), body: "2" },
      message,
      Reply: registration,
      api
    });
    const audioSend = captured.find((f) => f && typeof f === "object" && f.attachment);
    assert.ok(audioSend, "chosen track audio sent");
    assert.equal(String(audioSend.body), "🎵 Two - B");

    captured.length = 0;
    await musicCmd.onReply({
      event: { ...baseEvent(), body: "9" },
      message,
      Reply: registration,
      api
    });
    assert.match(String(captured[0]), /Invalid choice/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("music command: hung search times out into a ❌ reaction, never silence (v2.9.1)", async () => {
  // v2.9.78 spec change: final failures are ❌
  // reactions only, no error text.
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: () => new Promise(() => {}), // never settles
    sendMusicSticker: async () => ({ messageID: "x" })
  };
  // Drive the command's own timeout quickly via withTimeout seam:
  // searchTracks caps at SEARCH_TIMEOUT_MS, so race the whole
  // onStart against a generous bound and assert a reply landed.
  const started = Date.now();
  await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
  // v3.0.6: a search timeout retries once for the
  // audio fallback, so the bound is two search caps.
  assert.ok(Date.now() - started < musicCmd._test.SEARCH_TIMEOUT_MS * 2 + 5000, "onStart returned after the search caps");
  assert.equal(captured.length, 0, "no error text");
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("music command: failed sticker send falls back to caption reply (v2.9.1)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Mehbooba", artist: "Singer", coverUrl: "https://x/c.jpg", previewUrl: "" }],
        source: "itunes"
      }),
      sendMusicSticker: async () => {
        const err = new Error("attachment upload failed");
        err.zkErrorClass = "network";
        throw err;
      }
    };
    await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
    assert.ok(captured.length >= 1, "caption reply sent");
    assert.match(String(captured[0]), /Mehbooba/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("music command: search failure marks ❌ even when a reply send would fail (v2.9.1)", async () => {
  // v2.9.78 spec change: no error box is sent at all,
  // so a broken reply path cannot swallow the failure
  // signal — the ❌ reaction carries it.
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  message.reply = async () => { throw new Error("send failed"); };
  const api = {
    searchMusic: async () => {
      const err = new Error("boom");
      err.zkErrorClass = "network";
      throw err;
    },
    sendMusicSticker: async () => ({ messageID: "x" })
  };
  await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
  assert.equal(captured.length, 0, "no error text attempted");
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("searchMusicItunes aborts a hung fetch with a network timeout (v2.9.1)", async () => {
  const fetchImpl = (url, opts) => new Promise((resolve, reject) => {
    if (opts && opts.signal) {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    }
  });
  await assert.rejects(
    musicEngine.searchMusicItunes("mehbooba", { limit: 5, fetchImpl, timeoutMs: 50 }),
    (err) => err.zkErrorClass === "network" && err.code === "ZK_TIMEOUT"
  );
});

test("music parseArgs handles -c forms", () => {
  assert.deepEqual(musicCmd._test.parseArgs(["-c", "5", "a", "b"]), { count: 5, query: "a b" });
  assert.deepEqual(musicCmd._test.parseArgs(["a", "b"]), { count: 0, query: "a b" });
  assert.deepEqual(musicCmd._test.parseArgs(["-c", "99", "x"]), { count: 10, query: "x" });
});

// ---------- v2.9.87: FCA ZK URL-attachment passthrough ----------
// The removed nx engine silently dropped URL strings, so the
// adapter pre-downloaded them (v2.9.2). FCA ZK's sender
// downloads URL attachments itself (fca-zk/send.js
// attachmentToFile), so the adapter passes them through.

function drainStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

function fakeFetchOk(bodyText, contentType) {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? contentType : null) },
    arrayBuffer: async () => Buffer.from(bodyText)
  });
}

test("FCA ZK adapter: URL-string attachment passes through to the sender (v2.9.87)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("fake-jpeg-bytes", "image/jpeg") }, "zk");
  await api.sendMessage({ body: "caption", attachment: ["https://img.example/cover.jpg"] }, "t1");
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].attachment, ["https://img.example/cover.jpg"], "URL reaches FCA ZK's sender, which downloads it itself");
});

test("FCA ZK adapter: URL attachment is not pre-downloaded at the adapter (v2.9.87)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  let fetchCalls = 0;
  const fetchImpl = async () => { fetchCalls++; return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(0) }; };
  zkEngine.adaptApi(api, { fetchImpl }, "zk");
  await api.sendMessage({ body: "caption", attachment: ["https://img.example/missing.jpg"] }, "t1");
  assert.equal(fetchCalls, 0, "adapter does not fetch; FCA ZK's sender owns the download + its error");
  assert.deepEqual(captured[0].attachment, ["https://img.example/missing.jpg"]);
});

test("FCA ZK adapter: multiple URL attachments pass through together (v2.9.87)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, {}, "zk");
  await api.sendMessage(
    { body: "caption", attachment: ["https://img.example/cover.jpg", "https://audio.example/preview.m4a"] },
    "t1"
  );
  assert.deepEqual(captured[0].attachment, ["https://img.example/cover.jpg", "https://audio.example/preview.m4a"]);
});

test("FCA ZK adapter: sendMusicSticker fallback sends one audio URL (v2.9.87)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("media-bytes", "audio/mp4") }, "zk");
  const result = await api.sendMusicSticker(
    { title: "It's You", artist: "Ali Gatie", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1",
    { replyToMessage: "e1" }
  );
  assert.equal(result.via, "fallback");
  // v2.9.41: audio-only — one preview, no cover. v2.9.87:
  // the preview URL passes to FCA ZK's sender, which
  // downloads it (no adapter temp stream anymore).
  assert.equal(captured.length, 1);
  assert.equal(captured[0].attachment, "https://audio.example/p.m4a");
  assert.equal(String(captured[0].body), "🎵 It's You - Ali Gatie");
});

// ---------- v2.9.2: music visible-reply watchdog ----------

test("music command: watchdog marks ❌ within budget and blocks late double-send (v2.9.2)", async () => {
  // v2.9.78 spec change: watchdog failure = ❌ reaction only.
  musicCmd._test.setWatchdogMs(80);
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    let stickerCalls = 0;
    const api = {
      searchMusic: () => new Promise((resolve) => setTimeout(() => resolve({
        tracks: [{ id: "1", title: "Slow Song", artist: "Singer", coverUrl: "", previewUrl: "" }],
        source: "itunes"
      }), 250)),
      sendMusicSticker: async () => { stickerCalls += 1; return { messageID: "late" }; }
    };
    const started = Date.now();
    await musicCmd.onStart({ args: ["slow"], message, event: baseEvent(), api });
    assert.ok(Date.now() - started < 5000, "onStart returned promptly");
    assert.equal(captured.length, 0, "no visible reply (watchdog = ❌ reaction)");
    assert.ok(reactions.includes("❌"), `reactions: ${reactions.join(",")}`);
    assert.equal(stickerCalls, 0, "late search completion did not trigger a second send");
  } finally {
    musicCmd._test.setWatchdogMs(null);
  }
});

test("music command: late search rejection after watchdog does not double-send (v2.9.2)", async () => {
  musicCmd._test.setWatchdogMs(80);
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: () => new Promise((_, reject) => setTimeout(() => {
        const err = new Error("boom");
        err.zkErrorClass = "network";
        reject(err);
      }, 250)),
      sendMusicSticker: async () => ({ messageID: "x" })
    };
    await musicCmd.onStart({ args: ["slow"], message, event: baseEvent(), api });
    // v2.9.78 spec change: watchdog + late rejection = ❌ only.
    assert.equal(captured.length, 0, "no error text sent");
    assert.ok(reactions.includes("❌"), `reactions: ${reactions.join(",")}`);
  } finally {
    musicCmd._test.setWatchdogMs(null);
  }
});

test("music command: sticker send rejection propagates to a ❌ reaction (v2.9.2)", async () => {
  // v2.9.78 spec change: ❌ reaction only, no error text.
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: async () => ({
      // Native-id track: the engine sticker path runs
      // and its auth rejection must stay authoritative.
      tracks: [{ id: "1", fbMusicId: "987654321", title: "Song", artist: "Singer", coverUrl: "", previewUrl: "" }],
      source: "facebook"
    }),
    sendMusicSticker: async () => {
      const err = new Error("session dead");
      err.zkErrorClass = "auth";
      throw err;
    }
  };
  await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
  assert.equal(captured.length, 0, "no error text");
  assert.equal(reactions[0], "⏳"); assert.equal(reactions.at(-1), "❌"); assert.ok(!reactions.includes("✅")); // v2.9.78: ❌ may fire twice (fail-react + feedback)
});

test("music command: engine without sendMusicSticker streams the preview audio (v2.9.41)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "audio/mp4" : null) },
    arrayBuffer: async () => Buffer.from("preview-audio")
  });
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" }],
        source: "itunes"
      })
      // no sendMusicSticker on this engine
    };
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1);
    const att = captured[0].attachment;
    assert.ok(att && typeof att.pipe === "function", "audio is sent as a stream, not a URL string");
    assert.equal((await drainStream(att)).toString(), "preview-audio");
    assert.equal(String(captured[0].body), "🎵 Song - Singer");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
