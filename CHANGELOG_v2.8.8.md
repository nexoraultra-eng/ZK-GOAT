# ZK Bot v2.8.8 — Messenger effect drop fix

## The live bug

On the nx engine, `_effect avatar_laugh` and `_uptime`'s random
avatar effect sent without animation. fca-nx logged:

```
effect ignored (invalid or not a plain text send): AVATAR_LAUGH
effect ignored (invalid or not a plain text send): AVATAR_CRY
```

fca-nx only applies `text_effect_id` to plain-text sends (no
sticker, emoji, location or attachment). Our `sendWithEffect`
attached the bot avatar image for avatar effects, which turned
every avatar-effect send into an attachment send — so nx dropped
the effect. The message itself always sent; only the animation
was lost.

## Fixes

- `scripts/cmds/assets/zkFca.js` — `sendWithEffect` is now
  engine-aware (`api.zkEngine`):
  - On **nx**, avatar effects send as plain text + effect; the
    native `AVATAR_*` effect animates (no avatar image attached).
  - On **zk**, the ZK FCA send layer attaches the bot avatar
    itself, so this layer no longer attaches it either.
  - On **legacy/unknown** engines the previous avatar-image
    behavior is unchanged.
  - With an explicit **attachment + effect**, the attachment is
    sent plain and the effect is skipped with one info log
    (`[ZK Send] effect skipped (attachment send) ...`) instead of
    nx's per-send warning. Callers may opt in with
    `effectFollowUp: true` to send a short follow-up text carrying
    the effect after the attachment lands; a failed follow-up
    never fails the attachment send. Default: no extra message.
- `fb-chat-api/zkEngine.js` — `normalizeOutgoing` mirrors nx's
  plain-text rule as defense in depth:
  - An auto-attached bot-avatar picture URL riding with an
    `AVATAR_*` effect is dropped so the effect animates.
  - Effects on genuinely non-plain sends (real attachment,
    sticker, emoji, location) are stripped with one info log
    (`[ZK Send] effect skipped (non-plain send) ...`), so nx's
    "effect ignored" warning never fires.
  - On the zk branch, an auto-attached avatar picture is dropped
    for avatar effects (the ZK send layer attaches its own).

`_uptime`'s boxed reply is a plain text body, so its random
avatar effect now animates on nx.

## Tests

- New `tests/zk-effect-send.test.js` (13 tests): nx/zk/legacy
  avatar send shapes, uptime-style boxed body, attachment+effect
  fallback + info log, opt-in follow-up (incl. follow-up failure
  isolation), adapter avatar mapping, auto-avatar attachment
  drop, non-plain effect strip without warn spam, sticker strip,
  plain-text regression.
- Full suite: 314/314 pass. `node --check` clean on changed files.

## Honest limits

- fca-nx marks its avatar effect ids (1000–1003) as unverified;
  the send now carries the effect correctly, but the live
  animation still depends on Messenger client/server support.
- Live verification pending: the bot account appeal must clear
  before `_effect avatar_laugh` / `_uptime` can be re-tested on
  Messenger. Nothing was pushed or deployed for this change.
