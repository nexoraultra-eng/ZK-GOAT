# ZK Bot v2.3.8 — uptime + pending commands (by ZK Zihad)

User reported the `uptime` and `pending` command files were missing.
Both are written from scratch (no code copied from other forks).

## New commands

- **`scripts/cmds/uptime.js`** — `_uptime` (aliases `_upt`, `_runtime`, role 0, category `info`):
  bot runtime (d/h/m/s), start time in Asia/Dhaka, message latency
  (`Date.now() - event.timestamp` when sane), Node version, RSS/heap
  memory, platform/arch, CPU cores and 1/5/15m load average. No external APIs.
- **`scripts/cmds/pending.js`** — `_pending` (alias `_pend`, role 2 bot admin,
  category `owner` like `guard`):
  - `_pending` lists up to 10 threads in the PENDING/OTHER folders
    (name + participant count + folder tag).
  - `_pending approve <n>` moves thread #n to the inbox;
    `_pending reject <n>` moves it back to other.
  - The last list is cached per sender for 5 minutes so numbers resolve
    to the list the admin saw; the cache clears after an action.
  - All API errors are classified (auth/checkpoint/network/rate-limit/unknown)
    and replied plainly — the command never crashes the bot.

## Adapter (`fb-chat-api/zkEngine.js`)

- fca-nx already ships `getThreadList` and `handleMessageRequest`; the adapter
  now wraps both (`api.getThreadList`, `api.handleMessageRequest`) so callers
  get callback-or-promise duality and errors classified with `zkErrorClass`,
  with auth/checkpoint failures marking the session dead (same as sendMessage).
  Missing APIs reject with a classified error instead of throwing.
- `pending.js` also promisifies defensively, so it works on the legacy
  engine (`ZK_FCA_ENGINE=legacy`) unchanged.

## Docs

- `README_ZK.md`: command table + aliases + custom file list updated.
- Help needs no change: categories come from each command's `config.category`
  (`info` and `owner` already have emoji mappings in `help.js`).

## Tests

- `tests/zk-uptime-pending.test.js` (15 tests): uptime config/format/latency,
  pending list/approve/reject/cache-TTL/error paths with a fake api, and the
  two zkEngine wrappers (promise + callback, classified errors, missing API).
- Full suite: see test run (all pass). `node --check` clean.

## Unverified (needs live deploy)

- Real PENDING/OTHER folder contents and `handleMessageRequest` moves on
  Facebook's current backend (mock-tested only).
- `_uptime` latency value in a real Messenger thread.
