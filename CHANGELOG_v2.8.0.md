# ZK Bot v2.8.0 — Effect + music sticker upgrade

## What changed

### Effects: 5 → 14 (ZK FCA + adapter + commands)

The effect catalog now lives in one place
(`fb-chat-api/src/zkTextEffects.js`, `EFFECT_CATALOG`) and is
mirrored by the command helper (`scripts/cmds/assets/zkFca.js`):

| Effect | Kind | Wire id | Verified | Fallback |
|---|---|---|---|---|
| love | text | 1 | yes | 1 |
| gift_wrap | text | 2 | yes | 2 |
| fire | text | 3 | yes | 3 |
| celebration | text | 4 | yes | 4 |
| magic | text | 5 | yes | 5 |
| halloween | seasonal | 6 (candidate) | no | 3 (fire) |
| nom_nom_dash | seasonal | 7 (candidate) | no | 4 (celebration) |
| new_years | seasonal | 8 (candidate) | no | 4 (celebration) |
| valentines_day | seasonal | 9 (candidate) | no | 1 (love) |
| anti_valentines | seasonal | 10 (candidate) | no | 3 (fire) |
| avatar_love | avatar | — | no | 1 (love) |
| avatar_anger | avatar | — | no | 3 (fire) |
| avatar_laugh | avatar | — | no | 4 (celebration) |
| avatar_cry | avatar | — | no | 5 (magic) |

Honesty notes:

- Ids 1–5 are the long-standing numeric `text_effect` ids.
  Seasonal candidate ids (6–10) are **best-effort and
  unverified**: ZK FCA tries the candidate first and, on a
  non-session failure, retries once with the verified
  fallback id; the adapter's plain-send fallback still sits
  behind that, so a wrong candidate can never lose a message.
- Avatar effects are not plain text effects in Messenger —
  the client animates the sender avatar. ZK FCA emulates
  them by attaching the bot avatar image and applying the
  closest verified text effect. On fca-nx the native
  `AVATAR_*` names pass through; seasonal names degrade to
  the closest nx effect; magic still sends plain on nx.
- Unknown effect names resolve to a plain send, never an
  error. Effect animation rendering remains Meta
  client/server-dependent.

### Commands

- **`_effect`** (v2.0): `_effect list` shows all 14 effects
  grouped by kind; `_effect <name> <text>` sends with
  ⏳ → ✅/❌ reaction feedback; avatar effects work with no
  text (`_effect avatar_love`).
- **`_uptime`**: the report now goes out with a **random
  avatar effect** (plain fallback inside the send helper)
  plus ⏳ → ✅/❌ reaction feedback.
- **`prefix`** (upstream file, NTKhang author credit kept —
  minimal ZK patch): reset/confirm/success/myPrefix replies
  use a **random text effect** via `sendWithEffect` with
  plain fallback. The confirm flow now registers its
  reaction handler from the send result's messageID.
- **`_music`** (new, aliases `musicsticker`, `ms`):
  `_music <song>` sends the best match as a music sticker;
  `_music -c <n> <song>` lists n matches with cover
  thumbnails — reply with a number to send that track
  (5-minute list TTL). Reaction feedback + zkBox errors.
  `_sing` is unchanged.

### Music engine surface (ZK FCA)

`fb-chat-api/zk-fca/music.js` adds `api.searchMusic` and
`api.sendMusicSticker` (also exposed through the zkEngine
adapter on nx/legacy with the same fallback behavior):

- `searchMusic`: best-effort Facebook GraphQL music search
  with generic result extraction; any non-session failure
  falls back to the **iTunes Search API**. Resolves
  `{ tracks, source, rateLimited }` — a Facebook rate limit
  maps to `rateLimited: true` (class `rate-limit`, code
  `RATE_LIMITED`) while iTunes still answers. Auth/checkpoint
  verdicts stay authoritative.
- `sendMusicSticker`: tracks with an `fbMusicId` first try
  the native Messenger music-sticker payload (best effort —
  **the exact live payload is unverified until deploy
  test**); any failure, or no `fbMusicId`, falls back to a
  cover image + preview audio attachment send with a
  caption, so the user always receives something musical.

### Reaction feedback helper

`zkFca.withReactionFeedback` sets ⏳ on the triggering
message while work runs, then ✅/❌. Reactions are cosmetic:
every failure is swallowed.

## Tests

New `tests/zk-effects-music.test.js` (21 tests): catalog
resolution/aliases, verified vs fallback ids, reaction
feedback order, avatar attachment shape (command helper and
ZK sender), seasonal fallback retry, unknown-effect plain
send, adapter mapping on zk/nx, iTunes mapping, FB
rate-limit fallback, FB track extraction, native sticker
success/fallback, effect/uptime/prefix command wiring, and
the music list → reply-to-choose flow.

## Unverified (needs live deploy test)

- Seasonal candidate ids 6–10 and whether Facebook accepts
  them from this session.
- Avatar effect appearance in real Messenger clients.
- The native music-sticker payload (`music_sticker_id` /
  `song_id`) against Facebook's current backend, and the
  Facebook GraphQL music-search shape. Fallbacks cover both.
