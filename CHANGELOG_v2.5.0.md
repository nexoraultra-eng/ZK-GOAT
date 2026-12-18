# ZK Bot v2.5.0 — ZK FCA (nijer original engine)

## Ki hoiche

ZK Bot ekhon **nijer FCA engine** peye geche: **ZK FCA**, ZK Zihad er
original implementation (`fb-chat-api/zk-fca/`). Eta fca-nx ba legacy
fb-chat-api theke copy kora na — protocol fact (appstate login,
`fb_dtsg` extraction, GraphQL getSeqID, MQTT sync) theke scratch
theke lekha.

Engine selection `ZK_FCA_ENGINE` diye:

| Value | Engine |
|---|---|
| `nx` (**default**) | fca-nx 7.7.0 (live-proven) |
| `zk` | ZK FCA — original engine (opt-in) |
| `legacy` | bundled ZK fb-chat-api |

**Default ekhono nx.** ZK engine mock test e pass koreche, kintu real
Messenger session e live test baki. Live test pass korle (login,
session verify, `_ping`, `_effect`, `_sing`, `_pending`) default zk
hobe. Load fail hole fallback chain: **zk → nx → legacy** (log shoho).
Auth/checkpoint login fail hole onno engine e fall-through hobe na —
extra login attempt checkpoint aro kharap kore; recovery
`zkRecovery` handle kore (v2.4.0 gentle policy).

## ZK FCA te ki ki ache

- **Login/session:** appstate cookie jar (domain/path/secure/expiry),
  homepage + messages page theke multi-pattern `fb_dtsg` extraction
  (DTSGInitData shoho), checkpoint/auth/network classification,
  cookie value kokhono log hoy na.
- **GraphQL:** getSeqID doc `3336396659757871` (INBOX/PENDING/OTHER
  tags), FB error code classification (1357004 auth, 1357001
  checkpoint, rate-limit), dtsg stale hole ekbar refresh-retry.
- **MQTT listen:** WSS `edge-chat.facebook.com`, seq-id sync queue,
  `/t_ms` healthy signal, delta parsing GoatBot event shape e:
  message, message_reply, message_reaction, message_unsend,
  log events (join/leave/name/image/icon/color/nickname/admins),
  typing, presence, read receipt. Group message e participant roster
  enrichment (all/ban command er jonno).
- **Send:** MQTT `/send_message2` ack tracking shoho; ack timeout hole
  adapter HTTP `/messaging/send/` fallback kore. Text effects numeric
  1–5 — **magic (5) ZK engine e ache** (nx e magic plain jeto).
  Sticker, mentions (`profile_xmd`), reply, emoji size, location,
  URL share, attachment upload (`/ajax/mercury/upload.php`).
- **Info:** `getUserInfo`, `getThreadList`, `getThreadInfo`
  (database j shape chay: adminIDs object, nicknames, emoji,
  threadTheme), `getEmojiUrl`, `resolvePhotoUrl`.
- **Actions:** reaction, unsend, markAsRead/Delivered/Seen/ReadAll,
  `handleMessageRequest` (_pending), add/remove user, nickname,
  title, thread color/emoji, group image, avatar, admin status,
  createNewGroup, typing indicator (dual contract).
- **Adapter:** v2.3.6 lifecycle semantics preserved — serialized
  start/stop, generation guards, probe handover (verify er healthy
  listener main listen adopt kore), watchdog `isMqttConnected` diye.
  ZK raw listener o stop-serialization mane (stop shesh na hole notun
  connect na).

## Required API inventory (grep theke)

Bot actually call kore: `sendMessage` (attachment/effect/sticker/
mentions/reply), `listenMqtt`, `sendTypingIndicator`,
`getCurrentUserID`, `getAppState`, `getUserInfo`, `getThreadInfo`,
`getThreadList`, `handleMessageRequest`, `markAsRead/Delivered`,
`setMessageReaction`, `unsendMessage`, `changeNickname`, `setTitle`,
`changeThreadColor/Emoji`, `changeGroupImage`, `changeAvatar`,
`addUserToGroup/removeUserFromGroup`, `resolvePhotoUrl`,
`refreshFb_dtsg`, `setOptions`, `zkVerifyMessagingSession`,
`zkSendHttp`, `httpPostFormData`. Shob cover kora hoiche.

## Known gaps (fca-nx surface er tulonay)

- Bot use kore na emon legacy method (`getFriendsList`, `getUserID`,
  `getThreadHistory`, `searchForThread`, poll, block/unfriend ityadi)
  ZK FCA v1 e explicit classified stub — crash na kore clear error
  dey. Dorkar hole pore implement hobe.
- `markAsDelivered`, `changeAvatar`, `changeAdminStatus`,
  `createNewGroup` best-effort endpoint use kore; live verify baki.
- Thread-info GraphQL doc id ar MQTT `/send_message2` payload shape
  live session e verify baki (mock test e pass).
- `getEmojiUrl` Facebook CDN er bodle Twemoji asset dey (same
  codepoints; FB emoji URL guess kore 404 risk neya hoyni).
- E2EE chat receive hoy na (nx engine er motoi limitation).
- Proxy option accept kore kintu apply kore na (Node fetch e built-in
  proxy nai).

## Tests

- Notun `tests/zk-fca.test.js`: 19 test — session/cookie jar, login
  (success/checkpoint/auth/messages-fallback), getSeqID (success/
  1357004/dtsg-retry), MQTT delta parsing, adapter probe handover,
  stop serialization, MQTT ack + magic=5, HTTP fallback form fields,
  attachment upload, info shapes, actions forms, engine fallback
  chain. Shob pass.
- Full suite: **158/158 pass**. `node --check`: 246 file, 0 fail.
- Boot smoke (`ZK_FCA_ENGINE=zk`, cookie chara): waiting mode,
  `/healthz` 200, `/uptime` truthful `can't login`.

## Live verification (baki)

Bot account Facebook verification clear hole: Render e
`ZK_FCA_ENGINE=zk` set kore ekbar deploy, log e `FCA engine: zk`,
`Session verified for messaging`, `[ZK Listen] healthy` check, tarpor
Messenger e `_ping`, `_effect magic Hello`, `_sing`, `_pending`
test. Pass korle default zk hobe; fail hole env `nx` te ferot
(fallback chain o ache).

## Changed paths

- New: `fb-chat-api/zk-fca/{index,session,http,login,graphql,info,events,mqtt,send,actions}.js`,
  `tests/zk-fca.test.js`, `CHANGELOG_v2.5.0.md`
- Modified: `fb-chat-api/zkEngine.js` (zk engine + fallback chain +
  numeric effects), `package.json`/`package-lock.json` (2.5.0),
  `fb-chat-api/package.json` (2.5.0), `.env.example`, `render.yaml`
  (comment; value `nx` unchanged), `README_ZK.md`,
  `fb-chat-api/ZK_FCA.md`
- `config.json` / `account.txt` untouched.
