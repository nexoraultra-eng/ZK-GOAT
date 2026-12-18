"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const zkTextEffects = require("../fb-chat-api/src/zkTextEffects");
const zkFca = require("../scripts/cmds/assets/zkFca.js");
const { createSender } = require("../fb-chat-api/zk-fca/send");
const musicEngine = require("../fb-chat-api/zk-fca/music");
const zkEngine = require("../fb-chat-api/zkEngine");
const effectCmd = require("../scripts/cmds/effect.js");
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

test("effect catalog resolves all 14 v2.8.0 effects plus aliases", () => {
  const names = [
    "love", "gift_wrap", "fire", "celebration", "magic",
    "halloween", "nom_nom_dash", "new_years", "valentines_day", "anti_valentines",
    "avatar_love", "avatar_anger", "avatar_laugh", "avatar_cry"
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
});

test("power-up ids 1-4 verified (celebration=3, fire=4); magic/seasonal unverified; avatar is WebP", () => {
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
  const avatar = zkTextEffects.resolveEffectInfo("avatar_love");
  assert.equal(avatar.kind, "avatar");
  assert.equal(avatar.id, null, "no numeric avatar wire id exists");
  assert.equal(avatar.mechanism, "animated-webp");
  assert.equal(avatar.sendType, 9);
  assert.equal(avatar.source, 65556);
  assert.equal(avatar.style, "love");
  // getTextEffectId still surfaces the verified fallback id
  // (used ONLY when the true avatar send fails).
  assert.equal(zkTextEffects.getTextEffectId({ effect: "avatar_love" }), "1");
  assert.equal(zkTextEffects.getTextEffectId({ effect: "avatar_anger" }), "4");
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

test("random effect helpers stay in their pools", () => {
  assert.equal(zkTextEffects.randomTextEffect(() => 0).kind, "text");
  assert.equal(zkTextEffects.randomAvatarEffect(() => 0).kind, "avatar");
  assert.equal(zkFca.randomAvatarEffect(() => 0.99).kind, "avatar");
  assert.equal(zkFca.resolveEffect("avatar_cry").kind, "avatar");
  assert.equal(zkFca.EFFECT_LIST.length, 14);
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
  assert.deepEqual(reactions, ["⏳", "❌"]);
});

test("sendWithEffect avatar on legacy/unknown engine degrades to avatar image + fallback id", async () => {
  const captured = [];
  const message = mockMessage(captured, []);
  const api = { getCurrentUserID: () => "4242" };
  await zkFca.sendWithEffect({
    api,
    message,
    event: baseEvent(),
    body: "",
    effect: "avatar_laugh"
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].effect, "avatar_laugh");
  assert.match(String(captured[0].attachment), /graph\.facebook\.com\/4242\/picture/);
  assert.equal(captured[0].body, "😂");
});

// ---------- ZK FCA sender: seasonal fallback + avatar shape ----------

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

test("ZK sender avatar effect uploads composited WebP with send_type 9, no text effect id (v2.9.5)", async () => {
  const forms = [];
  const uploads = [];
  const http = {
    postMultipart: async (url, fields) => {
      uploads.push(fields.file);
      return { status: 200, body: JSON.stringify({ payload: { metadata: [{ image_id: "img9" }] } }) };
    },
    postForm: async (url, form) => {
      forms.push({ ...form });
      return { status: 200, body: JSON.stringify({ payload: { message_id: "mid.2" } }) };
    }
  };
  const logs = [];
  const sender = createSender(fakeSession(), http, null, () => null, {
    log: { info: (...a) => logs.push(a.join(" ")) },
    fetchAvatarBuffer: async () => null,
    buildAvatarEffect: async ({ effect }) => ({
      buffer: Buffer.from("RIFF....WEBP-fake"),
      truncated: false,
      effect
    })
  });
  const result = await sender.sendMessage({ body: "love you", effect: "avatar_love" }, "t1");
  assert.equal(result.messageID, "mid.2");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].filename, "zk-avatar-effect.webp");
  assert.equal(uploads[0].contentType, "image/webp");
  assert.equal(forms[0]["image_ids[0]"], "img9");
  assert.equal(forms[0].send_type, "9");
  assert.equal(forms[0].body, "", "empty body: text lives in the bubble");
  assert.equal(forms[0].text_effect_id, undefined, "avatar effects have no numeric wire id");
  assert.ok(logs.some((l) => l.includes("effect=avatar_love") && l.includes("wire=animated-webp") && l.includes("send_type=9")));
});

test("ZK sender avatar compositing failure falls back to verified text effect (v2.9.5)", async () => {
  const forms = [];
  const http = {
    postForm: async (url, form) => {
      forms.push({ ...form });
      return { status: 200, body: JSON.stringify({ payload: { message_id: "mid.2b" } }) };
    }
  };
  const sender = createSender(fakeSession(), http, null, () => null, {
    log: { info: () => {} },
    fetchAvatarBuffer: async () => null,
    buildAvatarEffect: async () => null
  });
  const result = await sender.sendMessage({ body: "hahaha", effect: "avatar_laugh" }, "t1");
  assert.equal(result.messageID, "mid.2b");
  assert.equal(forms[0].text_effect_id, "3", "avatar_laugh fallback is celebration=3");
  assert.equal(forms[0].power_up_style, "3");
  assert.equal(forms[0].body, "hahaha");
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

test("zkEngine zk: avatar effect keeps name only, no numeric id (v2.9.5)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, {}, "zk");
  await api.sendMessage({ body: "hi", effect: "avatar_anger" }, "t1");
  assert.equal(captured[0].effect, "avatar_anger");
  assert.equal(captured[0].text_effect_id, undefined, "ZK FCA composites the WebP; no wire id exists");
  assert.equal(captured[0].text_effect_ids, undefined);
});

test("zkEngine nx: avatar routes to WebP attachment, seasonal degrades, magic plain (v2.9.5)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, {
    buildAvatarEffect: async ({ effect }) => ({
      buffer: Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.from([8, 0, 0, 0]), Buffer.from("WEBP-fake", "ascii")]),
      truncated: false,
      effect
    }),
    fetchAvatarBuffer: async () => null
  }, "nx");
  // fca-nx's AVATAR_* wire ids 1000-1003 are unverified and did
  // not animate live — avatar effects send the composited
  // animated WebP as the attachment instead.
  await api.sendMessage({ body: "hi", effect: "avatar_love" }, "t1");
  assert.equal(captured[0].effect, undefined);
  assert.ok(captured[0].attachment && typeof captured[0].attachment.pipe === "function", "WebP stream attached");
  captured[0].attachment.resume();
  assert.equal(captured[0].body, "");
  await api.sendMessage({ body: "hi", effect: "halloween" }, "t1");
  assert.equal(captured[1].effect, "FIRE");
  await api.sendMessage({ body: "hi", effect: "magic" }, "t1");
  assert.equal(captured[2].effect, undefined);
  assert.deepEqual(zkEngine.NX_WIRE_IDS, { LOVE: 1, GIFT_WRAP: 2, CELEBRATION: 3, FIRE: 4 });
  assert.deepEqual(zkEngine.NX_AVATAR_FALLBACK, {
    avatar_love: "LOVE",
    avatar_anger: "FIRE",
    avatar_laugh: "CELEBRATION",
    avatar_cry: "CELEBRATION"
  });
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
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, { fetchImpl });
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
  const music = musicEngine.createMusic(fakeSession(), null, graphql, null, {});
  const result = await music.searchMusic("fb", { limit: 5 });
  assert.equal(result.source, "facebook");
  assert.equal(result.tracks[0].fbMusicId, "fb9");
});

test("sendMusicSticker falls back to cover + preview when native send fails", async () => {
  const sent = [];
  const sender = {
    sendMessage: async (form, threadID) => {
      sent.push({ form, threadID });
      return { messageID: "fb1", threadID };
    }
  };
  const http = {
    postForm: async () => {
      throw new Error("native sticker rejected");
    }
  };
  const music = musicEngine.createMusic(fakeSession(), http, null, sender, {});
  const result = await music.sendMusicSticker(
    { fbMusicId: "fb9", title: "FB Song", artist: "FB Artist", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1"
  );
  assert.equal(result.via, "fallback");
  assert.deepEqual(sent[0].form.attachment, ["https://img.example/c.jpg", "https://audio.example/p.m4a"]);
  assert.match(sent[0].form.body, /FB Song/);
});

test("sendMusicSticker native success reports music-sticker via", async () => {
  const http = {
    postForm: async () => ({ status: 200, json: () => ({ payload: {} }) })
  };
  const music = musicEngine.createMusic(fakeSession(), http, null, null, {});
  const result = await music.sendMusicSticker({ fbMusicId: "fb9", title: "S", artist: "A" }, "t1");
  assert.equal(result.via, "music-sticker");
});

// ---------- commands ----------

test("effect command list shows every effect; avatar works without body", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = { getCurrentUserID: () => "111" };
  await effectCmd.onStart({ args: ["list"], message, event: baseEvent(), api });
  const listText = String(captured[0]);
  for (const name of effectCmd._test.EFFECT_NAMES) assert.ok(listText.includes(name), `list missing ${name}`);

  captured.length = 0;
  reactions.length = 0;
  await effectCmd.onStart({ args: ["avatar_love"], message, event: baseEvent(), api });
  assert.equal(captured[0].effect, "avatar_love");
  assert.deepEqual(reactions, ["⏳", "✅"]);

  captured.length = 0;
  await effectCmd.onStart({ args: ["bogus", "hi"], message, event: baseEvent(), api });
  assert.match(String(captured[0]), /kono effect nai/);
});

test("uptime replies with a random avatar effect + reaction feedback", async () => {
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
  assert.match(String(captured[0].effect), /^avatar_/);
  assert.match(String(captured[0].body), /^┌───── ⏱️ UPTIME ⬤/);
  assert.match(String(captured[0].body), /│ 👥 Users: 2/);
  assert.match(String(captured[0].body), /│ 💬 Threads: 1/);
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("prefix replies use a random text effect; NTKhang author kept", async () => {
  assert.equal(prefixCmd.config.author, "NTKhang");
  const captured = [];
  const message = mockMessage(captured, []);
  const api = { getCurrentUserID: () => "111" };
  global.GoatBot = global.GoatBot || {};
  global.GoatBot.config = { prefix: "_" };
  const getLang = (key, ...vals) => `${key}:${vals.join(",")}`;
  const onChat = await prefixCmd.onChat({ event: { ...baseEvent(), body: "prefix" }, message, getLang, api });
  await onChat();
  assert.equal(captured.length, 1);
  assert.ok(["love", "gift_wrap", "fire", "celebration", "magic"].includes(captured[0].effect));
  assert.match(String(captured[0].body), /myPrefix/);
});

test("music command: best match sends sticker with reaction feedback", async () => {
  const reactions = [];
  const sent = [];
  const message = mockMessage([], reactions);
  const api = {
    searchMusic: async () => ({
      tracks: [{ id: "1", title: "Song A", artist: "Artist A", coverUrl: "", previewUrl: "" }],
      source: "itunes"
    }),
    sendMusicSticker: async (track, threadID) => {
      sent.push({ track, threadID });
      return { messageID: "ms1", via: "fallback" };
    }
  };
  await musicCmd.onStart({ args: ["Song", "A"], message, event: baseEvent(), api });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].track.title, "Song A");
  assert.deepEqual(reactions, ["⏳", "✅"]);
});

test("music command: -c list registers reply; number reply sends chosen track", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const sent = [];
  const tracks = [
    { id: "1", title: "One", artist: "A", coverUrl: "", previewUrl: "" },
    { id: "2", title: "Two", artist: "B", coverUrl: "", previewUrl: "" }
  ];
  const api = {
    searchMusic: async () => ({ tracks, source: "itunes" }),
    sendMusicSticker: async (track) => {
      sent.push(track);
      return { messageID: "ms2", via: "fallback" };
    }
  };
  global.GoatBot = global.GoatBot || {};
  global.GoatBot.onReply = new Map();

  await musicCmd.onStart({ args: ["-c", "2", "song"], message, event: baseEvent(), api });
  assert.match(String(captured[0]), /Music Search/);
  const registration = [...global.GoatBot.onReply.values()][0];
  assert.ok(registration, "onReply registered");
  assert.equal(registration.commandName, "music");

  await musicCmd.onReply({
    event: { ...baseEvent(), body: "2" },
    message,
    Reply: registration,
    api
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Two");

  captured.length = 0;
  await musicCmd.onReply({
    event: { ...baseEvent(), body: "9" },
    message,
    Reply: registration,
    api
  });
  assert.match(String(captured[0]), /kono gan nai/);
});

test("music command: hung search times out into an error reply, never silence (v2.9.1)", async () => {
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
  assert.ok(Date.now() - started < musicCmd._test.SEARCH_TIMEOUT_MS + 5000, "onStart returned after the search cap");
  assert.ok(captured.length >= 1, "an error reply was sent");
  assert.match(String(captured[0]), /Music Sticker/);
  assert.deepEqual(reactions, ["⏳", "❌"]);
});

test("music command: failed sticker send falls back to caption reply (v2.9.1)", async () => {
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
});

test("music command: search failure still replies when the error box send fails once (v2.9.1)", async () => {
  const captured = [];
  const reactions = [];
  let replyCalls = 0;
  const message = mockMessage(captured, reactions);
  const realReply = message.reply;
  message.reply = async (form) => {
    replyCalls += 1;
    if (replyCalls === 1) throw new Error("send failed");
    return realReply(form);
  };
  const api = {
    searchMusic: async () => {
      const err = new Error("boom");
      err.zkErrorClass = "network";
      throw err;
    },
    sendMusicSticker: async () => ({ messageID: "x" })
  };
  await musicCmd.onStart({ args: ["mehbooba"], message, event: baseEvent(), api });
  assert.ok(replyCalls >= 2, "last-resort reply attempted");
  assert.match(String(captured[0]), /Music Sticker/);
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

// ---------- v2.9.2: nx URL-attachment silent-drop fix ----------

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

test("nx adapter: URL-string attachment is downloaded and sent as a stream (v2.9.2)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("fake-jpeg-bytes", "image/jpeg") }, "nx");
  await api.sendMessage({ body: "caption", attachment: ["https://img.example/cover.jpg"] }, "t1");
  assert.equal(captured.length, 1);
  const att = captured[0].attachment;
  assert.ok(att && typeof att.pipe === "function", "attachment reaches fca-nx as a readable stream, not a URL string");
  const bytes = await drainStream(att);
  assert.equal(bytes.toString(), "fake-jpeg-bytes");
});

test("nx adapter: URL attachment download failure rejects instead of silently succeeding (v2.9.2)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  const fetchImpl = async () => ({ ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(0) });
  zkEngine.adaptApi(api, { fetchImpl }, "nx");
  await assert.rejects(
    api.sendMessage({ body: "caption", attachment: ["https://img.example/missing.jpg"] }, "t1"),
    (err) => err.zkErrorClass === "network"
  );
  assert.equal(captured.length, 0, "nothing was handed to fca-nx to silently drop");
});

test("nx adapter: partial attachment failure sends what downloaded (v2.9.2)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  const fetchImpl = async (url) => {
    if (String(url).includes("preview")) return { ok: false, status: 500, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(0) };
    return { ok: true, status: 200, headers: { get: () => "image/jpeg" }, arrayBuffer: async () => Buffer.from("cover-bytes") };
  };
  zkEngine.adaptApi(api, { fetchImpl }, "nx");
  await api.sendMessage(
    { body: "caption", attachment: ["https://img.example/cover.jpg", "https://audio.example/preview.m4a"] },
    "t1"
  );
  const att = captured[0].attachment;
  assert.ok(att && typeof att.pipe === "function", "the surviving cover is sent as a stream");
  assert.equal((await drainStream(att)).toString(), "cover-bytes");
});

test("nx adapter: sendMusicSticker fallback sends cover+preview as streams (v2.9.2)", async () => {
  const captured = [];
  const api = fakeRawApi(captured);
  zkEngine.adaptApi(api, { fetchImpl: fakeFetchOk("media-bytes", "image/jpeg") }, "nx");
  const result = await api.sendMusicSticker(
    { title: "It's You", artist: "Ali Gatie", coverUrl: "https://img.example/c.jpg", previewUrl: "https://audio.example/p.m4a" },
    "t1",
    { replyToMessage: "e1" }
  );
  assert.equal(result.via, "fallback");
  const atts = Array.isArray(captured[0].attachment) ? captured[0].attachment : [captured[0].attachment];
  assert.equal(atts.length, 2);
  for (const att of atts) {
    assert.ok(att && typeof att.pipe === "function", "every fallback attachment is a stream");
    await drainStream(att);
  }
  assert.match(String(captured[0].body), /It's You/);
});

// ---------- v2.9.2: music visible-reply watchdog ----------

test("music command: watchdog sends error box within budget and blocks late double-send (v2.9.2)", async () => {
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
    assert.equal(captured.length, 1, "exactly one visible reply (the watchdog error box)");
    assert.match(String(captured[0]), /Music Sticker/);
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
    assert.equal(captured.length, 1, "only the watchdog error box was sent");
    assert.match(String(captured[0]), /Music Sticker/);
  } finally {
    musicCmd._test.setWatchdogMs(null);
  }
});

test("music command: sticker send rejection propagates to the error box (v2.9.2)", async () => {
  const captured = [];
  const reactions = [];
  const message = mockMessage(captured, reactions);
  const api = {
    searchMusic: async () => ({
      tracks: [{ id: "1", title: "Song", artist: "Singer", coverUrl: "", previewUrl: "" }],
      source: "itunes"
    }),
    sendMusicSticker: async () => {
      const err = new Error("session dead");
      err.zkErrorClass = "auth";
      throw err;
    }
  };
  await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
  assert.equal(captured.length, 1);
  assert.match(String(captured[0]), /Bot session e somosya/);
  assert.deepEqual(reactions, ["⏳", "❌"]);
});

test("music command: engine without sendMusicSticker downloads cover to a stream (v2.9.2)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "image/jpeg" : null) },
    arrayBuffer: async () => Buffer.from("cover-jpeg")
  });
  try {
    const captured = [];
    const reactions = [];
    const message = mockMessage(captured, reactions);
    const api = {
      searchMusic: async () => ({
        tracks: [{ id: "1", title: "Song", artist: "Singer", coverUrl: "https://img.example/c.jpg", previewUrl: "" }],
        source: "itunes"
      })
      // no sendMusicSticker on this engine
    };
    await musicCmd.onStart({ args: ["song"], message, event: baseEvent(), api });
    assert.equal(captured.length, 1);
    const att = captured[0].attachment;
    assert.ok(att && typeof att.pipe === "function", "cover is sent as a read stream, not a URL string");
    assert.equal((await drainStream(att)).toString(), "cover-jpeg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
