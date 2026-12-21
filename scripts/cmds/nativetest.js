// ============================================
//  NATIVETEST.JS — true-native effects test
//  Author : ZK Zihad
//  v2.9.96: admin-only live-proof bundle for FCA
//  ZK true-native effects. Public _effect/_avatar
//  stay removed until a native render is proven
//  live; this command is how the proof is run:
//    _nativetest effect love <text>
//    _nativetest avatar laugh
//    _nativetest music <song>
//    _nativetest list
//  Text effects ride the LS power-up wire (verified
//  ids 1-4). Avatar re-shares a captured
//  SelfieSticker (send a native avatar effect in
//  a bot group once — onAnyEvent captures it).
//  Music sends only with native ids (capture
//  catalog / IG session); no audio fallback here,
//  so a pass can never be a lookalike. Every send
//  logs [FCA ZK Native] kind=.. route=.. ack=...
//  v2.9.97: US-region native IDs research wired in —
//  avatar power-ups AVATAR_LOVE/ANGER/LAUGH/CRY =
//  1000-1003 (unverified) via
//  `_nativetest avatarpower laugh <text>`, and
//  candidate text effects (magic/seasonal) may be
//  proof-sent here with allowCandidate (admin-only;
//  public paths stay strict). Every candidate send
//  logs candidate=yes; a pass still needs ZK
//  Zihad's eyes on the render (geo-gating can ack
//  without rendering).
// ============================================

"use strict";

const avatarCatalog = require("./assets/zkAvatarCatalog.js");

const AVATAR_EFFECT_NAMES = ["love", "anger", "laugh", "cry"];

function nlog(line) {
  try { console.log(`[ZK NativeTest] ${line}`); } catch (_) { /* logging must never break a send */ }
}

function react(ctx, emoji) {
  try {
    const { message, event, api } = ctx || {};
    if (message && typeof message.reaction === "function" && event && event.messageID) {
      const p = message.reaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return;
    }
    if (api && typeof api.setMessageReaction === "function" && event && event.messageID) {
      const p = api.setMessageReaction(emoji, event.messageID);
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (_) { /* reactions are feedback only */ }
}

function nativeApi(api) {
  if (api && api.zkNative && typeof api.zkNative.sendTextEffect === "function") return api.zkNative;
  return null;
}

function resultLine(kind, result) {
  const verify = result.verified ? "ok" : "skip";
  return `Native ${kind} sent: route=${result.route} ack=${result.messageID} verify=${verify}`;
}

async function runEffect(ctx, args) {
  const { api, event, message } = ctx;
  const effect = String(args[0] || "").toLowerCase();
  const text = args.slice(1).join(" ").trim();
  if (!effect || !text) {
    return message.reply(
      "Usage: _nativetest effect <love|gift_wrap|celebration|fire> <text>\n" +
      "Candidates (unverified, proof-only): magic, halloween, nom_nom_dash, new_years, valentines_day, anti_valentines"
    );
  }
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  react(ctx, "⏳");
  try {
    // Admin proof path: candidates allowed here only;
    // the engine marks them candidate=yes in the log.
    const result = await native.sendTextEffect(effect, text, event.threadID, {
      replyToMessage: event.messageID,
      allowCandidate: true
    });
    nlog(`kind=effect route=${result.route} ack=${result.messageID} effect=${result.effect}${result.candidate ? " candidate=yes" : ""} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(resultLine("effect", result) + (result.candidate ? " candidate=yes (unverified id — check the render)" : ""));
  } catch (err) {
    nlog(`kind=effect route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native effect failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runAvatarPower(ctx, args) {
  const { api, event, message } = ctx;
  let effect = String(args[0] || "").toLowerCase();
  const text = args.slice(1).join(" ").trim();
  // v2.9.98: "random" = client-side pick among the four
  // avatar power-ups (VN Messenger random_avatar parity;
  // not a fifth wire id).
  if (effect === "random" || effect === "random_avatar") {
    effect = AVATAR_EFFECT_NAMES[Math.floor(Math.random() * AVATAR_EFFECT_NAMES.length)];
  }
  if (!AVATAR_EFFECT_NAMES.includes(effect)) {
    return message.reply(`Usage: _nativetest avatarpower <${AVATAR_EFFECT_NAMES.join("|")}|random> [text]`);
  }
  const native = nativeApi(api);
  if (!native || typeof native.sendAvatarPowerUp !== "function") {
    return message.reply("Avatar power-up API unavailable on this engine (needs FCA ZK v2.9.97 LS transport).");
  }
  react(ctx, "⏳");
  try {
    const result = await native.sendAvatarPowerUp(effect, text, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=avatarpower route=${result.route} ack=${result.messageID} effect=${result.effect} id=${result.effectId} candidate=yes selfie=${result.selfie ? "yes" : "no"} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(
      `${resultLine("avatarpower", result)} effect=${result.effect} id=${result.effectId} candidate=yes selfie=${result.selfie ? "yes" : "no"} — check the render`
    );
  } catch (err) {
    nlog(`kind=avatarpower route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native avatar power-up failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runAvatar(ctx, args) {
  const { api, event, message } = ctx;
  const effect = String(args[0] || "laugh").toLowerCase();
  if (!AVATAR_EFFECT_NAMES.includes(effect)) {
    return message.reply(`Usage: _nativetest avatar <${AVATAR_EFFECT_NAMES.join("|")}>`);
  }
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  // v3.0.0: prefer the captured sticker whose label
  // matches the asked emotion; fall back to the newest
  // capture (label-less captures carry no emotion).
  const entry = (typeof avatarCatalog.entryByEmotion === "function"
    ? avatarCatalog.entryByEmotion(effect)
    : null) || avatarCatalog.latestEntry();
  if (!entry) {
    nlog("kind=avatar route=ls ack=none reason=needs-capture");
    react(ctx, "❌");
    return message.reply(
      "No captured SelfieSticker yet. Create the avatar on the bot account first " +
        "(Facebook app > Menu > Avatars), then send one avatar sticker in a bot group " +
        "(captured automatically), then run _nativetest avatar again."
    );
  }
  react(ctx, "⏳");
  try {
    const result = await native.sendAvatarNative(entry, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=avatar route=${result.route} ack=${result.messageID} shape=${result.shape} verify=${result.verified ? "ok" : "skip"} emotion=${entry.emotion || "none"} pack=${entry.packId ? "yes" : "no"}`);
    react(ctx, "✅");
    return message.reply(
      `${resultLine("avatar", result)} shape=${result.shape} (effect label: ${effect}; captured sticker re-share${entry.emotion ? `; sticker emotion: ${entry.emotion}` : ""})`
    );
  } catch (err) {
    nlog(`kind=avatar route=ls ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native avatar failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

// v3.0.0: avatar pack fetch + send by emotion.
// Lists the bot account's own avatar stickers (fetched
// via the documented sticker-search GraphQL surface;
// pack identified by captured pack id, else pack name)
// and, when an emotion is given, sends that sticker
// natively via the LS sticker task. Needs the avatar
// asset on the bot account (FB app > Menu > Avatars) —
// without it the server has no avatar pack to fetch.
async function runAvatarPack(ctx, args) {
  const { api, event, message } = ctx;
  const emotion = String(args[0] || "").toLowerCase();
  if (emotion && !AVATAR_EFFECT_NAMES.includes(emotion)) {
    return message.reply(`Usage: _nativetest avatarpack [${AVATAR_EFFECT_NAMES.join("|")}]`);
  }
  const native = nativeApi(api);
  if (!native || typeof native.fetchAvatarPack !== "function" || typeof native.sendAvatarSticker !== "function") {
    return message.reply("Native avatar pack API unavailable on this engine (needs FCA ZK LS + GraphQL transport).");
  }
  react(ctx, "⏳");
  let packResult;
  try {
    const knownPackId = typeof avatarCatalog.knownAvatarPackId === "function"
      ? avatarCatalog.knownAvatarPackId()
      : null;
    packResult = await native.fetchAvatarPack({ knownPackId });
  } catch (err) {
    nlog(`kind=avatarpack route=graphql ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Avatar pack fetch failed: ${String((err && err.message) || err).slice(0, 220)}`);
  }
  const counts = AVATAR_EFFECT_NAMES
    .map((name) => `${name}=${(packResult.byEmotion[name] || []).length}`)
    .join(" ");
  nlog(
    `kind=avatarpack route=graphql pack=${packResult.pack.id} basis=${packResult.basis} ` +
      `stickers=${packResult.stickers.length} ${counts} other=${(packResult.byEmotion.other || []).length}`
  );
  if (!emotion) {
    react(ctx, "✅");
    const sample = packResult.stickers
      .slice(0, 8)
      .map((s) => `${s.label || "(no label)"}${s.emotion ? ` [${s.emotion}]` : ""}`)
      .join(", ");
    return message.reply(
      `Avatar pack "${packResult.pack.name || packResult.pack.id}" (${packResult.basis}): ` +
        `${packResult.stickers.length} sticker(s) — ${counts} other=${(packResult.byEmotion.other || []).length}\n` +
        `Sample: ${sample || "none"}\n` +
        `Send one: _nativetest avatarpack <${AVATAR_EFFECT_NAMES.join("|")}>`
    );
  }
  const sticker = (packResult.byEmotion[emotion] || [])[0] || null;
  if (!sticker) {
    react(ctx, "❌");
    return message.reply(
      `Avatar pack found (${packResult.stickers.length} sticker(s)) but none labeled "${emotion}" — ` +
        `${counts} other=${(packResult.byEmotion.other || []).length}. Emotion comes from sticker labels; ` +
        "try _nativetest avatarpack to see the labels."
    );
  }
  try {
    const result = await native.sendAvatarSticker(sticker, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=avatarsticker route=${result.route} ack=${result.messageID} sticker=${result.stickerId} emotion=${emotion} selfie=${result.selfie ? "yes" : "no"} verify=${result.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(
      `${resultLine("avatarpack", result)} emotion=${emotion} sticker="${sticker.label || sticker.id}" ` +
        `selfie=${result.selfie ? "yes" : "no"} — check the render`
    );
  } catch (err) {
    nlog(`kind=avatarsticker route=ls ack=none emotion=${emotion} reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native avatar sticker failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

// v3.0.0: create the bot account's avatar
// programmatically (the BD FB app has no Avatars
// option). Probes first — an existing avatar is
// reported, never re-saved. After creation, lists the
// minted pack and sends one sticker (default laugh)
// so the render proof lands in the same test.
async function runAvatarCreate(ctx, args) {
  const { api, event, message } = ctx;
  const emotion = String(args[0] || "laugh").toLowerCase();
  if (!AVATAR_EFFECT_NAMES.includes(emotion)) {
    return message.reply(`Usage: _nativetest avatarcreate [${AVATAR_EFFECT_NAMES.join("|")}]`);
  }
  const native = nativeApi(api);
  if (!native || typeof native.createAvatarDefault !== "function") {
    return message.reply("Native avatar-create API unavailable on this engine (needs FCA ZK GraphQL transport).");
  }
  react(ctx, "⏳");
  let result;
  try {
    const knownPackId = typeof avatarCatalog.knownAvatarPackId === "function"
      ? avatarCatalog.knownAvatarPackId()
      : null;
    result = await native.createAvatarDefault({ knownPackId });
  } catch (err) {
    nlog(`kind=avatarcreate route=graphql ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Avatar create failed: ${String((err && err.message) || err).slice(0, 240)}`);
  }
  nlog(
    `kind=avatarcreate route=graphql created=${result.created ? "yes" : "no"} existed=${result.alreadyExisted ? "yes" : "no"} ` +
      `verified=${result.verified ? "ok" : "skip"} stickers=${result.stickers.length}`
  );
  const head = result.alreadyExisted
    ? "Avatar already exists on the bot account"
    : `Avatar created (style=${result.save ? result.save.style : "?"}, entries=${result.entries.length})`;
  if (!result.verified) {
    react(ctx, "✅");
    return message.reply(
      `${head} — save acked but avatar stickers not visible yet. ` +
        "Run _nativetest avatarpack in a minute to verify the pack."
    );
  }
  // Verified: send one sticker now for the render proof.
  try {
    const packResult = await native.fetchAvatarPack({
      knownPackId: typeof avatarCatalog.knownAvatarPackId === "function" ? avatarCatalog.knownAvatarPackId() : null
    });
    const sticker = (packResult.byEmotion[emotion] || [])[0] || packResult.stickers[0];
    if (!sticker) {
      react(ctx, "✅");
      return message.reply(`${head} — pack verified (${result.stickers.length} sticker(s)) but no sendable sticker picked. Run _nativetest avatarpack ${emotion}.`);
    }
    const sent = await native.sendAvatarSticker(sticker, event.threadID, { replyToMessage: event.messageID });
    nlog(`kind=avatarsticker route=${sent.route} ack=${sent.messageID} sticker=${sent.stickerId} emotion=${emotion} selfie=${sent.selfie ? "yes" : "no"} verify=${sent.verified ? "ok" : "skip"}`);
    react(ctx, "✅");
    return message.reply(
      `${head} — pack verified (${packResult.stickers.length} sticker(s)). ` +
        `${resultLine("avatarcreate", sent)} emotion=${emotion} sticker="${sticker.label || sticker.id}" selfie=${sent.selfie ? "yes" : "no"} — check the render`
    );
  } catch (err) {
    nlog(`kind=avatarcreate route=graphql ack=none reason=post-create:${String((err && (err.code || err.message)) || err).slice(0, 60)}`);
    react(ctx, "✅");
    return message.reply(`${head} — verified. Post-create send failed: ${String((err && err.message) || err).slice(0, 160)}. Run _nativetest avatarpack ${emotion}.`);
  }
}

async function runMusic(ctx, args) {
  const { api, event, message } = ctx;
  const query = args.join(" ").trim();
  if (!query) return message.reply("Usage: _nativetest music <song>");
  const native = nativeApi(api);
  if (!native) return message.reply("Native API unavailable on this engine (needs FCA ZK LS transport).");
  if (typeof api.searchMusic !== "function") return message.reply("Music search unavailable on this engine.");
  react(ctx, "⏳");
  try {
    const found = await api.searchMusic(query, { limit: 5 });
    const tracks = (found && found.tracks) || [];
    const track = tracks.find((t) => t && (t.mediaContentFbid || t.audioAssetId || t.fbMusicId || t.attachmentFbid));
    if (!track) {
      nlog("kind=music route=xma ack=none reason=no-native-ids");
      react(ctx, "❌");
      return message.reply(
        "No native music ids for that song yet. Send the native music sticker in a bot group once " +
          "(capture), or set ZK_IG_SESSIONID, then retry."
      );
    }
    const result = await native.sendMusicNative(track, event.threadID, {
      replyToMessage: event.messageID
    });
    nlog(`kind=music route=${result.route} ack=${result.messageID} shape=${result.shape} verify=${result.verified ? "ok" : "skip"} source=${result.source || "unknown"} idfield=${result.idField || "asset"} candidate=${result.candidate ? "yes" : "no"}`);
    react(ctx, "✅");
    return message.reply(
      `${resultLine("music", result)} shape=${result.shape} source=${result.source || "unknown"} ` +
        `idfield=${result.idField || "asset"}${result.candidate ? " candidate=yes" : ""} (${result.title} - ${result.artist}) — check it plays`
    );
  } catch (err) {
    nlog(`kind=music route=xma ack=none reason=${String((err && (err.code || err.message)) || err).slice(0, 80)}`);
    react(ctx, "❌");
    return message.reply(`Native music failed: ${String((err && err.message) || err).slice(0, 160)}`);
  }
}

async function runList(ctx) {
  const { api, message } = ctx;
  const native = nativeApi(api);
  const effects = native && typeof native.listTextEffects === "function"
    ? native.listTextEffects()
    : [];
  const verified = effects.filter((e) => e.verified).map((e) => `${e.name} (${e.id})`).join(", ");
  const candidates = effects.filter((e) => !e.verified).map((e) => e.name).join(", ");
  const avatarPowers = native && typeof native.listAvatarPowerUps === "function"
    ? native.listAvatarPowerUps().map((e) => `${e.short} (${e.id})`).join(", ")
    : "love (1000), anger (1001), laugh (1002), cry (1003)";
  const entries = avatarCatalog.listEntries();
  return message.reply(
    [
      "Native test (admin only)",
      `Text effects (verified): ${verified || "none"}`,
      `Candidates (unverified): ${candidates || "none"}`,
      `Avatar power-ups (live-render FAILED 2026-12-21, needs avatar asset): ${avatarPowers}`,
      `Avatar: ${entries.length} captured SelfieSticker(s)${typeof avatarCatalog.knownAvatarPackId === "function" && avatarCatalog.knownAvatarPackId() ? " (avatar pack id captured)" : ""}`,
      `Music: IG catalog ${(process.env.ZK_IG_SESSIONID || process.env.ZK_IG_COOKIES) ? "configured" : "not configured (set ZK_IG_SESSIONID or ZK_IG_COOKIES in Render env)"} / capture catalog`,
      "Usage: _nativetest effect love <text> | avatarpower laugh <text> | avatar laugh | avatarpack [laugh] | avatarcreate [laugh] | music <song>"
    ].join("\n")
  );
}

module.exports = {
  config: {
    name: "nativetest",
    aliases: ["nt"],
    version: "1.3",
    author: "ZK Zihad",
    countDown: 5,
    role: 2,
    description: {
      en: "Admin-only true-native effects test (text effect / avatar power-up / avatar / music sticker)"
    },
    category: "admin",
    guide: {
      en: "{pn} effect <love|gift_wrap|celebration|fire> <text>\n"
        + "{pn} avatarpower <love|anger|laugh|cry|random> [text]\n"
        + "{pn} avatar <love|anger|laugh|cry>\n"
        + "{pn} avatarpack [love|anger|laugh|cry]\n"
        + "{pn} avatarcreate [love|anger|laugh|cry]\n"
        + "{pn} music <song>\n"
        + "{pn} list"
    }
  },

  langs: {
    en: {}
  },

  onStart: async function (ctx) {
    const args = Array.isArray(ctx.args) ? ctx.args : [];
    const sub = String(args[0] || "list").toLowerCase();
    const rest = args.slice(1);
    if (sub === "effect") return runEffect(ctx, rest);
    if (sub === "avatarpower") return runAvatarPower(ctx, rest);
    if (sub === "avatar") return runAvatar(ctx, rest);
    if (sub === "avatarpack") return runAvatarPack(ctx, rest);
    if (sub === "avatarcreate") return runAvatarCreate(ctx, rest);
    if (sub === "music") return runMusic(ctx, rest);
    return runList(ctx);
  },

  // v2.9.96: capture native avatar effects
  // (SelfieStickers) from incoming messages so
  // _nativetest avatar can re-share them natively.
  // Side-effect only; never replies, never throws.
  onAnyEvent: async function ({ event, api }) {
    try {
      if (!event || !Array.isArray(event.attachments) || !event.attachments.length) return;
      let botID = "";
      try {
        botID = api && typeof api.getCurrentUserID === "function" ? String(api.getCurrentUserID() || "") : "";
      } catch (_) { /* bot-id lookup is best-effort */ }
      avatarCatalog.captureFromEvent(event, { botID });
    } catch (_) {
      /* capture must never break the event path */
    }
  },

  _test: { runEffect, runAvatar, runAvatarPower, runAvatarPack, runAvatarCreate, runMusic, runList, AVATAR_EFFECT_NAMES }
};
