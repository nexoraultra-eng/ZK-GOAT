# ZK Bot v2.3.9 — pending: reply-with-number approve (by ZK Zihad)

ZK Zihad asked: after `_pending` shows the list, replying to that
list message with just a number should approve that request.

## `scripts/cmds/pending.js` (v1.1)

- The pending list now registers an `onReply` handler using the
  repo's GoatBot convention (`global.GoatBot.onReply` keyed by the
  list message's ID, `commandName: "pending"`, `author` = the admin
  who ran `_pending` — same pattern as `help.js`/`dhbc.js`).
- List footer now says: "Reply diye number dao — approve hoye jabe
  (reject korte: reject <number>)", with the direct
  `approve/reject <number>` commands kept as fallback.
- Reply grammar (`parseReplyAction`):
  - bare number `1`–`10` → approve that entry
  - `approve <n>` / `a <n>` → approve
  - `reject <n>` / `r <n>` → reject
  - anything else → ignored silently (unrelated chat on the list
    message gets no bot reply)
- Only the admin who created the list may act via reply. Another
  user's number reply gets a short "Shudhu admin approve korte
  parbe" denial; their unrelated replies stay silent. (The
  handler's role-2 gate for `onReply` still applies first.)
- Out-of-range numbers get a hint ("9 number e kono thread nai
  (mot 3 ta)…") and the list stays active for a correct reply.
- After a successful approve/reject via reply: confirmation is
  sent, then the refreshed list (remaining requests, renumbered)
  with a fresh `onReply` registration — or "Ar kono pending
  request nai" when none remain. One active list per
  thread+admin: a new list replaces the previous registration,
  and direct `approve/reject` commands clear any stale list.
- Expired lists (older than the 5-minute TTL) reply with an
  expiry hint instead of acting on stale numbers. API errors are
  classified as before and keep the list active for retry.

## Docs / version

- `README_ZK.md`: `/pending` row + file list updated.
- Version bumped to 2.3.9 (`package.json`, `package-lock.json`,
  `fb-chat-api/package.json`). No dependency changes.

## Tests

- `tests/zk-uptime-pending.test.js`: 9 new tests — reply grammar,
  onReply registration + footer, single-active-list replacement,
  bare-number approve with refresh/renumber, `reject <n>`,
  last-request "none remain" + registration cleanup, non-owner
  denial/silence, out-of-range hint, classified API error with
  list kept active.
- Full suite: **115/115 pass** (106 prior + 9 new); `node --check`
  clean on all 231 JS files.

## Unverified (needs live deploy)

- Real Messenger reply-to-message flow against Facebook's current
  backend (mock-tested only): admin replies "1" to the list in a
  group and the request moves to the inbox, followed by the
  refreshed list.
