// v3.0.0 avatar pack: sticker-search GraphQL fetch,
// avatar pack identification, emotion mapping from
// label text, LS avatar sticker send, capture-field
// extension (pack/label/presentation), and the
// _nativetest avatarpack command path.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const avatarPack = require("../fb-chat-api/fca-zk/avatarPack");
const avatarCreate = require("../fb-chat-api/fca-zk/avatarCreate");
const nativeEffects = require("../fb-chat-api/fca-zk/nativeEffects");
const events = require("../fb-chat-api/fca-zk/events");

test("v3.0.0 version", () => {
  assert.equal(require("../package.json").version, "3.0.9");
});

test("sticker search variables match the documented query shape", () => {
  assert.deepEqual(avatarPack.buildStickerSearchVariables("laugh"), {
    stickerWidth: 64,
    stickerHeight: 64,
    stickerInterface: "messages",
    query: "laugh"
  });
  assert.equal(avatarPack.STICKER_SEARCH_FRIENDLY_NAME, "StickersFlyoutTagSelectorQuery");
  assert.equal(avatarPack.STICKER_SEARCH_DOC_ID, "4642836929159953");
});

const SEARCH_RESPONSE = {
  data: {
    sticker_search: {
      sticker_results: {
        edges: [
          { node: { id: "9001", label: "Laugh", image: { uri: "https://cdn.example/9001.png" }, pack: { id: "500", name: "My Avatar" } } },
          { node: { id: "9002", label: "In Love", image: "https://cdn.example/9002.png", pack: { id: "500", name: "My Avatar" } } },
          { node: { id: "9003", label: "Angry Face", pack: { id: "500", name: "My Avatar" } } },
          { node: { id: "9004", label: "Crying", pack: { id: "500", name: "My Avatar" } } },
          { node: { id: "9005", label: "On My Way", pack: { id: "500", name: "My Avatar" } } },
          { node: { id: "8001", label: "Happy Cat", pack: { id: "700", name: "Cats" } } },
          { node: { id: "123", name: "Some User" } }
        ]
      }
    }
  }
};

test("parseStickerSearchResponse reads edges, packs and emotions", () => {
  const { stickers, packs } = avatarPack.parseStickerSearchResponse(SEARCH_RESPONSE);
  assert.equal(stickers.length, 6, "non-sticker user node excluded");
  const byId = new Map(stickers.map((s) => [s.id, s]));
  assert.equal(byId.get("9001").emotion, "laugh");
  assert.equal(byId.get("9002").emotion, "love");
  assert.equal(byId.get("9003").emotion, "anger");
  assert.equal(byId.get("9004").emotion, "cry");
  assert.equal(byId.get("9005").emotion, null);
  assert.equal(byId.get("9001").packId, "500");
  assert.equal(byId.get("9001").url, "https://cdn.example/9001.png");
  const avatar = packs.find((p) => p.id === "500");
  assert.equal(avatar.stickerCount, 5);
  assert.equal(avatar.avatarName, true);
});

test("parseStickerSearchResponse defensive walk handles shape drift", () => {
  const drifted = { data: { something: [{ sticker: { id: "42", label: "Sad", pack: { id: "9", name: "Avatar" } } }] } };
  const { stickers, packs } = avatarPack.parseStickerSearchResponse(drifted);
  assert.equal(stickers.length, 1);
  assert.equal(stickers[0].id, "42");
  assert.equal(packs[0].id, "9");
});

test("emotionOfLabel: phrases, exact names, words, misses", () => {
  assert.equal(avatarPack.emotionOfLabel("In Love"), "love");
  assert.equal(avatarPack.emotionOfLabel("Laugh"), "laugh");
  assert.equal(avatarPack.emotionOfLabel("So Mad!"), "anger");
  assert.equal(avatarPack.emotionOfLabel("tears of joy"), "laugh"); // laugh vocabulary precedes cry in scan order
  assert.equal(avatarPack.emotionOfLabel("On My Way"), null);
  assert.equal(avatarPack.emotionOfLabel(""), null);
  assert.equal(avatarPack.emotionOfLabel(null), null);
});

test("identifyAvatarPack: captured id wins, name is fallback, none stays honest", () => {
  const packs = [
    { id: "700", name: "Cats", avatarName: false },
    { id: "500", name: "My Avatar", avatarName: true }
  ];
  assert.deepEqual(avatarPack.identifyAvatarPack(packs, "700"), { pack: packs[0], basis: "captured-pack-id" });
  assert.deepEqual(avatarPack.identifyAvatarPack(packs, null), { pack: packs[1], basis: "pack-name" });
  assert.deepEqual(avatarPack.identifyAvatarPack([{ id: "1", name: "Cats" }], null), { pack: null, basis: null });
});

test("groupByEmotion + pickByEmotion", () => {
  const { stickers } = avatarPack.parseStickerSearchResponse(SEARCH_RESPONSE);
  const packStickers = stickers.filter((s) => s.packId === "500");
  const grouped = avatarPack.groupByEmotion(packStickers);
  assert.equal(grouped.laugh.length, 1);
  assert.equal(grouped.love.length, 1);
  assert.equal(grouped.other.length, 1);
  assert.equal(avatarPack.pickByEmotion(packStickers, "cry").id, "9004");
  assert.equal(avatarPack.pickByEmotion(packStickers, "nope"), null);
});

function fakeGraphql(responseByQuery) {
  const calls = [];
  return {
    calls,
    postGraphql: async ({ docId, friendlyName, variables, form }) => {
      calls.push({ docId, friendlyName, variables, form });
      const response = responseByQuery[variables.query];
      if (response instanceof Error) throw response;
      return response || { data: { sticker_search: { sticker_results: { edges: [] } } } };
    }
  };
}

test("fetchAvatarPack finds the avatar pack and groups by emotion", async () => {
  const fake = fakeGraphql({ avatar: SEARCH_RESPONSE, laugh: SEARCH_RESPONSE });
  const fetcher = avatarPack.createAvatarPack({
    postGraphql: fake.postGraphql,
    getCurrentUserID: () => "61597770214321",
    log: () => {}
  });
  const result = await fetcher.fetchAvatarPack({ routes: ["search"], queries: ["avatar", "laugh"] });
  assert.equal(result.pack.id, "500");
  assert.equal(result.basis, "pack-name");
  assert.equal(result.verified, false);
  assert.equal(result.route, "search");
  assert.equal(result.stickers.length, 5);
  assert.equal(result.byEmotion.laugh[0].id, "9001");
  assert.equal(fake.calls[0].docId, "4642836929159953");
  assert.equal(fake.calls[0].form.av, "61597770214321");
});

test("fetchAvatarPack with captured pack id is the verified basis", async () => {
  const fake = fakeGraphql({ avatar: SEARCH_RESPONSE });
  const fetcher = avatarPack.createAvatarPack({ postGraphql: fake.postGraphql, log: () => {} });
  const result = await fetcher.fetchAvatarPack({ routes: ["search"], queries: ["avatar"], knownPackId: "700" });
  assert.equal(result.pack.id, "700");
  assert.equal(result.basis, "captured-pack-id");
  assert.equal(result.verified, true);
});

test("fetchAvatarPack throws guidance when no avatar pack exists", async () => {
  const fake = fakeGraphql({
    avatar: { data: { sticker_search: { sticker_results: { edges: [{ node: { id: "8001", label: "Happy Cat", pack: { id: "700", name: "Cats" } } }] } } } }
  });
  const fetcher = avatarPack.createAvatarPack({ postGraphql: fake.postGraphql, log: () => {} });
  await assert.rejects(
    fetcher.fetchAvatarPack({ routes: ["search"], queries: ["avatar"] }),
    (err) => err.code === "ZK_AVATAR_PACK_NOT_FOUND" && /Menu > Avatars/.test(err.message)
  );
});

test("fetchAvatarPack tolerates one failed term, propagates session-dead", async () => {
  const boom = new Error("doc rot");
  const fake = fakeGraphql({ avatar: boom, laugh: SEARCH_RESPONSE });
  const fetcher = avatarPack.createAvatarPack({ postGraphql: fake.postGraphql, log: () => {} });
  const result = await fetcher.fetchAvatarPack({ routes: ["search"], queries: ["avatar", "laugh"] });
  assert.equal(result.pack.id, "500");

  const authErr = new Error("checkpoint");
  authErr.zkErrorClass = "checkpoint";
  const fake2 = fakeGraphql({ avatar: authErr, laugh: SEARCH_RESPONSE });
  const fetcher2 = avatarPack.createAvatarPack({ postGraphql: fake2.postGraphql, log: () => {} });
  await assert.rejects(
    fetcher2.fetchAvatarPack({ routes: ["search"], queries: ["avatar", "laugh"] }),
    (err) => err.zkErrorClass === "checkpoint"
  );
});

const FLYOUT_RESPONSE = {
  data: {
    viewer: {
      actor: {
        user_avatar: {
          user_avatar_stickers: {
            edges: [
              { node: { id: "a1", sticker: { id: "9101", label: "Laugh", image: { uri: "https://cdn.example/9101.png" } }, sticker_template: { id: "t-laugh" } } },
              { node: { id: "a2", sticker: { id: "9102", label: "Crying", image: { uri: "https://cdn.example/9102.png" } }, sticker_template: { id: "t-cry" } } }
            ],
            page_info: { has_next_page: false }
          }
        }
      }
    }
  }
};

const TRAY_RESPONSE = {
  data: {
    picker_plugins: {
      sticker_picker: {
        sticker_store: {
          id: "store-1",
          tray_packs: {
            edges: [
              { node: { id: "700", name: "Cats" } },
              { node: { id: "500", name: "Avatars by Facebook" } }
            ]
          }
        }
      }
    }
  }
};

const PACK_RESPONSE = {
  data: {
    sticker_pack: {
      id: "500",
      stickers: {
        edges: [
          { node: { id: "9201", label: null, accessibility_label: "Avatar laughing", image: { uri: "https://cdn.example/9201.png", width: 512, height: 512 } } },
          { node: { id: "9202", label: "In Love", accessibility_label: "Avatar in love", image: { uri: "https://cdn.example/9202.png", width: 512, height: 512 } } }
        ]
      }
    }
  }
};

function fakeGraphqlByName(responseByName) {
  const calls = [];
  return {
    calls,
    postGraphql: async ({ docId, friendlyName, variables, form }) => {
      calls.push({ docId, friendlyName, variables, form });
      const response = responseByName[friendlyName];
      if (response instanceof Error) throw response;
      return response || { data: {} };
    }
  };
}

test("parseAvatarFlyoutResponse reads sticker + template ids", () => {
  const stickers = avatarPack.parseAvatarFlyoutResponse(FLYOUT_RESPONSE);
  assert.equal(stickers.length, 2);
  assert.equal(stickers[0].id, "9101");
  assert.equal(stickers[0].templateId, "t-laugh");
  assert.equal(stickers[0].emotion, "laugh");
  assert.equal(stickers[1].emotion, "cry");
});

test("parseTrayResponse + parsePackContentResponse (accessibility_label emotion)", () => {
  const { storeId, packs } = avatarPack.parseTrayResponse(TRAY_RESPONSE);
  assert.equal(storeId, "store-1");
  assert.equal(packs.length, 2);
  assert.equal(packs[1].avatarName, true);
  const stickers = avatarPack.parsePackContentResponse(PACK_RESPONSE);
  assert.equal(stickers.length, 2);
  assert.equal(stickers[0].packId, "500");
  assert.equal(stickers[0].emotion, "laugh");
  assert.equal(stickers[1].emotion, "love");
});

test("fetchAvatarPack flyout route wins first (own avatar stickers)", async () => {
  const fake = fakeGraphqlByName({
    AvatarStickerFlyoutStickerPaginatedSectionQuery: FLYOUT_RESPONSE,
    CometStickerPickerCardQuery: TRAY_RESPONSE
  });
  const fetcher = avatarPack.createAvatarPack({ postGraphql: fake.postGraphql, log: () => {} });
  const result = await fetcher.fetchAvatarPack({});
  assert.equal(result.route, "flyout");
  assert.equal(result.basis, "avatar-flyout");
  assert.equal(result.verified, true);
  assert.equal(result.byEmotion.laugh[0].id, "9101");
  assert.equal(fake.calls[0].docId, "24917301067858241");
});

test("fetchAvatarPack falls through empty flyout to tray+pack", async () => {
  const fake = fakeGraphqlByName({
    AvatarStickerFlyoutStickerPaginatedSectionQuery: { data: { viewer: { actor: { user_avatar: { user_avatar_stickers: { edges: [] } } } } } },
    CometStickerPickerAvatarStickersContentRootQuery: { data: {} },
    CometStickerPickerCardQuery: TRAY_RESPONSE,
    CometStickerPickerPackContentRootQuery: PACK_RESPONSE
  });
  const fetcher = avatarPack.createAvatarPack({ postGraphql: fake.postGraphql, log: () => {} });
  const result = await fetcher.fetchAvatarPack({});
  assert.equal(result.route, "tray-pack");
  assert.equal(result.pack.id, "500");
  assert.equal(result.basis, "pack-name");
  assert.equal(result.byEmotion.love[0].id, "9202");
  const packCall = fake.calls.find((c) => c.friendlyName === "CometStickerPickerPackContentRootQuery");
  assert.equal(packCall.variables.packID, "500");
});

test("fetchAvatarPack tries doc candidates in order", async () => {
  let attempts = 0;
  const fetcher = avatarPack.createAvatarPack({
    postGraphql: async ({ docId }) => {
      attempts += 1;
      if (docId === "24917301067858241") throw new Error("stale doc");
      return FLYOUT_RESPONSE;
    },
    log: () => {}
  });
  const result = await fetcher.fetchAvatarPack({ routes: ["flyout"] });
  assert.equal(result.route, "flyout");
  // v3.0.7: the stale doc burns its 3 variable
  // variants before the next doc answers.
  assert.equal(attempts, 4);
});

test("buildAvatarStickerLsTask is the native LS sticker send", () => {
  const { lsTaskOpts, otid } = nativeEffects.buildAvatarStickerLsTask("9001", "111", { otid: "999" });
  assert.equal(otid, "999");
  const task = lsTaskOpts.tasks[0];
  assert.equal(String(task.label), "46");
  assert.equal(task.queue_name, "111");
  const payload = JSON.parse(task.payload);
  assert.equal(payload.send_type, 2);
  assert.equal(payload.sticker_id, "9001");
  assert.equal(payload.thread_id, "111");
  assert.throws(() => nativeEffects.buildAvatarStickerLsTask("", "111"), /sticker id/);
});

test("sendAvatarSticker acks and reports selfie evidence from history", async () => {
  const sent = [];
  const native = nativeEffects.createNativeEffects({
    lsTask: async (opts) => { sent.push(opts); return { messageID: "mid.1" }; },
    fetchHistoryMessage: async () => ({
      messageID: "mid.1",
      attachments: [{ type: "selfie_sticker", stickerID: "9001", typename: "SelfieSticker" }]
    }),
    verifySent: async () => true,
    log: () => {}
  });
  const result = await native.sendAvatarSticker({ id: "9001", label: "Laugh" }, "111", {});
  assert.equal(result.messageID, "mid.1");
  assert.equal(result.selfie, true);
  assert.equal(result.stickerVisible, true);
  assert.equal(result.verified, true);
  const payload = JSON.parse(sent[0].tasks[0].payload);
  assert.equal(payload.sticker_id, "9001");
});

test("sendAvatarSticker reports selfie=no for a plain sticker render", async () => {
  const native = nativeEffects.createNativeEffects({
    lsTask: async () => ({ messageID: "mid.2" }),
    fetchHistoryMessage: async () => ({
      messageID: "mid.2",
      attachments: [{ type: "sticker", stickerID: "9001" }]
    }),
    verifySent: async () => true,
    log: () => {}
  });
  const result = await native.sendAvatarSticker("9001", "111", {});
  assert.equal(result.selfie, false);
  assert.equal(result.stickerVisible, true);
});

test("normalizeAttachment preserves pack/label/presentation fields", () => {
  const out = events.normalizeAttachment({
    __typename: "SelfieSticker",
    id: "9001",
    url: "https://cdn.example/9001.png",
    pack: { id: "500", name: "My Avatar" },
    label: "Laugh",
    avatarViewSize: 2,
    avatarCount: 1,
    targetId: "t-1",
    mustacheText: "haha"
  });
  assert.equal(out.type, "selfie_sticker");
  assert.equal(out.stickerID, "9001");
  assert.equal(out.packID, "500");
  assert.equal(out.packName, "My Avatar");
  assert.equal(out.label, "Laugh");
  assert.equal(out.avatarViewSize, 2);
  assert.equal(out.avatarCount, 1);
  assert.equal(out.targetId, "t-1");
  assert.equal(out.mustacheText, "haha");
});

test("catalog captures pack/label/emotion; entryByEmotion + knownAvatarPackId work", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-avatarpack-"));
  process.env.ZK_AVATAR_CATALOG_PATH = path.join(tmpDir, "catalog.json");
  delete require.cache[require.resolve("../scripts/cmds/assets/zkAvatarCatalog.js")];
  const catalog = require("../scripts/cmds/assets/zkAvatarCatalog.js");
  const mkEvent = (messageID, label) => ({
    messageID,
    senderID: "100",
    threadID: "111",
    attachments: [{
      type: "selfie_sticker",
      typename: "SelfieSticker",
      stickerID: `s-${messageID}`,
      attachmentFbid: `s-${messageID}`,
      packID: "500",
      packName: "My Avatar",
      label,
      avatarViewSize: 2,
      avatarCount: 1,
      targetId: "t-1"
    }]
  });
  const first = catalog.captureFromEvent(mkEvent("m1", "Laugh"), { botID: "999", log: () => {} });
  assert.equal(first.captured, true);
  assert.equal(first.entry.packId, "500");
  assert.equal(first.entry.emotion, "laugh");
  catalog.captureFromEvent(mkEvent("m2", "Crying"), { botID: "999", log: () => {} });
  assert.equal(catalog.entryByEmotion("laugh").stickerId, "s-m1");
  assert.equal(catalog.entryByEmotion("cry").stickerId, "s-m2");
  assert.equal(catalog.knownAvatarPackId(), "500");
  assert.equal(catalog.entryByEmotion("anger"), null);
  delete process.env.ZK_AVATAR_CATALOG_PATH;
});

test("catalog emotion matcher agrees with the engine matcher", () => {
  delete require.cache[require.resolve("../scripts/cmds/assets/zkAvatarCatalog.js")];
  const catalog = require("../scripts/cmds/assets/zkAvatarCatalog.js");
  const fixtures = ["Laugh", "In Love", "Angry Face", "Crying", "On My Way", "Happy Birthday", "So Sad", "OMG", "Miss You", "Congratulations", ""];
  for (const label of fixtures) {
    assert.equal(catalog.emotionOfLabel(label), avatarPack.emotionOfLabel(label), `label: ${label}`);
  }
});

function fakeCtx(native, replies) {
  return {
    api: { zkNative: native },
    event: { threadID: "111", messageID: "m-ask", senderID: "100" },
    message: {
      reply: async (text) => { replies.push(String(text)); return { messageID: "m-reply" }; },
      reaction: async () => {}
    }
  };
}

test("_nativetest avatarpack lists the pack, then sends by emotion", async () => {
  const nativetest = require("../scripts/cmds/nativetest.js");
  const { stickers, packs } = avatarPack.parseStickerSearchResponse(SEARCH_RESPONSE);
  const packStickers = stickers.filter((s) => s.packId === "500");
  const sentStickers = [];
  const native = {
    sendTextEffect: async () => ({}),
    fetchAvatarPack: async () => ({
      pack: packs.find((p) => p.id === "500"),
      basis: "pack-name",
      stickers: packStickers,
      byEmotion: avatarPack.groupByEmotion(packStickers)
    }),
    sendAvatarSticker: async (sticker) => {
      sentStickers.push(sticker);
      return { route: "ls", messageID: "mid.9", stickerId: sticker.id, selfie: true, verified: true };
    }
  };
  const replies = [];
  await nativetest._test.runAvatarPack(fakeCtx(native, replies), []);
  assert.match(replies[0], /Avatar pack "My Avatar"/);
  assert.match(replies[0], /laugh=1/);
  await nativetest._test.runAvatarPack(fakeCtx(native, replies), ["laugh"]);
  assert.equal(sentStickers[0].id, "9001");
  assert.match(replies[1], /emotion=laugh/);
  assert.match(replies[1], /selfie=yes/);
});

const EDITOR_ROOT_RESPONSE = {
  data: {
    viewer: {
      actor: {
        user_avatar: null,
        avatar_editor: {
          dyn_editor_info: {
            config_entries: [
              { entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" },
              { entry_key: "hair_style", serialized_entry_value: "hair:asset:id:12345" }
            ]
          }
        }
      }
    }
  }
};

test("harvestConfigEntries finds entry_key pairs at any depth", () => {
  const entries = avatarCreate.harvestConfigEntries(EDITOR_ROOT_RESPONSE);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], { entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" });
  assert.equal(avatarCreate.harvestConfigEntries({ data: {} }).length, 0);
});

test("detectExistingAvatar reads has_existing_avatar and user_avatar id", () => {
  assert.equal(avatarCreate.detectExistingAvatar({ data: { x: { has_existing_avatar: true } } }).hasAvatar, true);
  assert.equal(avatarCreate.detectExistingAvatar({ data: { x: { has_existing_avatar: false } } }).hasAvatar, false);
  assert.equal(avatarCreate.detectExistingAvatar({ data: { viewer: { user_avatar: { id: "99" } } } }).hasAvatar, true);
  assert.equal(avatarCreate.detectExistingAvatar({ data: {} }).hasAvatar, null);
});

test("buildSaveVariableShapes carries the harvested entries", () => {
  const shapes = avatarCreate.buildSaveVariableShapes(
    [{ entry_key: "skin_tone", serialized_entry_value: "FLOAT_RANGE:float:0.5" }],
    "61597770214321"
  );
  // v3.0.9: 5 minimal variants (fresh, no
  // avatar_id) + 4 flow variants + no-flow
  // harvested + 3 fallbacks.
  assert.equal(shapes.length, 13);
  assert.equal(shapes[0].name, "minimal.mux");
  assert.equal(shapes[0].variables.input.save_mutation_input.config_entries[0].entry_key, "skin_tone");
  assert.equal(shapes[0].variables.input.is_style_2_assets, true);
  const fallback = shapes.find((s) => s.name === "input.config_entries");
  assert.equal(fallback.variables.input.config_entries[0].entry_key, "skin_tone");
  assert.ok(fallback.variables.input.client_mutation_id);
});

test("createAvatarDefault: probe miss → defaults → save → flyout verify", async () => {
  let packCalls = 0;
  const calls = [];
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName, variables }) => {
      calls.push({ friendlyName, variables });
      if (friendlyName === "CometAvatarEditorRootQuery") return EDITOR_ROOT_RESPONSE;
      if (friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation") {
        return { data: { save: { user_avatar: { id: "avatar-1" } } } };
      }
      return { data: {} };
    },
    getCurrentUserID: () => "61597770214321",
    fetchAvatarPack: async () => {
      packCalls += 1;
      if (packCalls === 1) {
        const err = new Error("no pack");
        err.code = "ZK_AVATAR_PACK_NOT_FOUND";
        throw err;
      }
      return { route: "flyout", stickers: [{ id: "9101", label: "Laugh" }] };
    },
    log: () => {}
  });
  const result = await creator.createAvatarDefault({});
  assert.equal(result.created, true);
  assert.equal(result.alreadyExisted, false);
  assert.equal(result.verified, true);
  assert.equal(result.stickers.length, 1);
  assert.equal(result.save.style, "style2");
  const saveCall = calls.find((c) => c.friendlyName === "AvatarEditorSaveAvatarDynamicConfigStyle2Mutation");
  assert.equal(saveCall.variables.input.save_mutation_input.config_entries.length, 2);
});

test("createAvatarDefault is idempotent when the avatar exists", async () => {
  let saves = 0;
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName }) => {
      if (friendlyName.includes("Save")) saves += 1;
      return { data: {} };
    },
    fetchAvatarPack: async () => ({ route: "flyout", stickers: [{ id: "9101" }] }),
    log: () => {}
  });
  const result = await creator.createAvatarDefault({});
  assert.equal(result.created, false);
  assert.equal(result.alreadyExisted, true);
  assert.equal(saves, 0);
});

test("createAvatarDefault fails honestly when defaults are empty", async () => {
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async () => ({ data: {} }),
    fetchAvatarPack: async () => {
      const err = new Error("no pack");
      err.code = "ZK_AVATAR_PACK_NOT_FOUND";
      throw err;
    },
    log: () => {}
  });
  await assert.rejects(
    creator.createAvatarDefault({}),
    (err) => err.code === "ZK_AVATAR_CREATE_NO_DEFAULTS"
  );
});

test("createAvatarDefault reports server reasons when every save shape fails", async () => {
  const creator = avatarCreate.createAvatarCreator({
    postGraphql: async ({ friendlyName }) => {
      if (friendlyName === "CometAvatarEditorRootQuery") return EDITOR_ROOT_RESPONSE;
      if (friendlyName.includes("Save")) return { errors: [{ message: "Invalid config entry" }] };
      return { data: {} };
    },
    fetchAvatarPack: async () => {
      const err = new Error("no pack");
      err.code = "ZK_AVATAR_PACK_NOT_FOUND";
      throw err;
    },
    log: () => {}
  });
  await assert.rejects(
    creator.createAvatarDefault({}),
    (err) => err.code === "ZK_AVATAR_CREATE_FAILED" && /Invalid config entry/.test(err.message) && err.attempts.length > 0
  );
});

test("_nativetest avatarcreate creates, verifies and sends", async () => {
  const nativetest = require("../scripts/cmds/nativetest.js");
  const native = {
    sendTextEffect: async () => ({}),
    createAvatarDefault: async () => ({
      created: true,
      alreadyExisted: false,
      verified: true,
      stickers: [{ id: "9101" }],
      entries: [{ entry_key: "skin_tone" }],
      save: { style: "style2", shape: "input.config_entries" }
    }),
    fetchAvatarPack: async () => ({
      pack: { id: "avatar", name: "Avatar stickers" },
      basis: "avatar-flyout",
      stickers: [{ id: "9101", label: "Laugh", emotion: "laugh" }],
      byEmotion: { love: [], anger: [], laugh: [{ id: "9101", label: "Laugh", emotion: "laugh" }], cry: [], other: [] }
    }),
    sendAvatarSticker: async () => ({ route: "ls", messageID: "mid.10", stickerId: "9101", selfie: true, verified: true })
  };
  const replies = [];
  await nativetest._test.runAvatarCreate(fakeCtx(native, replies), ["laugh"]);
  assert.match(replies[0], /Avatar created/);
  assert.match(replies[0], /selfie=yes/);
});

test("_nativetest avatarcreate reports failure with the server reason", async () => {
  const nativetest = require("../scripts/cmds/nativetest.js");
  const native = {
    sendTextEffect: async () => ({}),
    createAvatarDefault: async () => {
      const err = new Error("Avatar save failed for every candidate shape (9 attempts). Last server reason: Invalid config entry");
      err.code = "ZK_AVATAR_CREATE_FAILED";
      throw err;
    }
  };
  const replies = [];
  await nativetest._test.runAvatarCreate(fakeCtx(native, replies), []);
  assert.match(replies[0], /Avatar create failed/);
  assert.match(replies[0], /Invalid config entry/);
});

test("save attempt plan is capped and Style2/doc-fresh first", () => {
  const creator = avatarCreate.createAvatarCreator({ postGraphql: async () => ({}), log: () => {} });
  const plan = creator.buildSaveAttemptPlan([{ entry_key: "a/parameter", serialized_entry_value: "FLOAT_RANGE:float:0.5" }], {});
  assert.ok(plan.length <= 10);
  assert.equal(plan[0].style, "style2");
  assert.equal(plan[0].docId, "9099431110162141");
  // v3.0.9: minimal.mux leads the plan.
  assert.equal(plan[0].shape.name, "minimal.mux");
  assert.equal(plan[0].shape.variables.input.save_mutation_input.config_entries[0].entry_key, "a/parameter");
  assert.ok(plan.some((s) => s.style === "style1" && s.docId === "24018944091044518"));
});

test("_nativetest avatarpack reports the missing-avatar guidance", async () => {
  const nativetest = require("../scripts/cmds/nativetest.js");
  const native = {
    sendTextEffect: async () => ({}),
    fetchAvatarPack: async () => {
      const err = new Error("No avatar sticker pack found for this account. Create the avatar on the bot account (Facebook app > Menu > Avatars)");
      err.code = "ZK_AVATAR_PACK_NOT_FOUND";
      throw err;
    },
    sendAvatarSticker: async () => ({})
  };
  const replies = [];
  await nativetest._test.runAvatarPack(fakeCtx(native, replies), ["laugh"]);
  assert.match(replies[0], /Avatar pack fetch failed/);
  assert.match(replies[0], /Menu > Avatars/);
});
