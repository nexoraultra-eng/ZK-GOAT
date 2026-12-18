# ZK Bot v2.7.1 — Bump (Forward) Command

**Date:** 2026-12-18
**Author:** ZK Zihad

## What is new

### `_bump` — message forward command (original, by ZK Zihad)

Reply to any message with `_bump` to forward it:

| Usage | Effect |
|---|---|
| `_bump` (reply) | Forwards to the bot admin's inbox (first `adminBot` UID) |
| `_bump <threadID>` (reply) | Forwards to that thread/group |
| `_bump all` (reply) | Forwards to all threads the bot is in — **bot admin only**, capped at 20 threads, 800 ms delay between sends, source thread excluded, sent/failed count reported |

Aliases: `forward`, `fwd`. Category: `utility`. Role 0 (the `all` mode checks bot-admin inside the command).

### Forwarding behaviour

- Text is preserved with a small `↪️ Forwarded by <name>` header line.
- Attachments (photo, animated image, video, audio, file) are re-sent via `getStreamsFromAttachment`; if the attachment fetch fails, the text is forwarded with a note instead of failing silently.
- Stickers are forwarded as stickers where the engine supports it; on failure the command retries as text with a note.
- Confirmation box names the destination (group name or `admin (<name>)`).
- Used without a reply → usage box explaining the three modes.
- Errors are classified (checkpoint / auth / rate-limit / network / unknown) with a friendly Banglish hint box.

### Rate limits

- Single forward: 30 s per-user cooldown.
- `_bump all`: 5 min per-user cooldown.
- Cooldowns are in-memory (reset on restart) and reported with the remaining wait time.

## Tests

- New `tests/zk-bump.test.js` (10 tests): config/author, no-reply usage, explicit-thread forward, default admin forward, attachment forward + text fallback, sticker forward, `_bump all` admin gate + 20 cap + source exclusion + send delays, per-user cooldowns, classified error box, helper units.
- Full suite and `node --check` results are recorded in the v2.7.1 delivery report.

## Notes

- Live Messenger verification (real attachment/sticker forward, `_bump all` against the real thread list) happens on the next deploy.
- `config.json` / `account.txt` untouched.
