# ZK Bot v2.7.3 — ZK FCA fb_dtsg round 2

## Live failure this fixes

On Render with `ZK_FCA_ENGINE=zk`, getSeqID (batch AND the
graphql fallback) returned **HTTP 200 with a non-JSON body**,
`dtsgFound=no`, `shape=none`. "zk login OK" was shallow: the
session never held an fb_dtsg, so every GraphQL post went out
tokenless and Facebook answered 200 with an HTML page, which the
parser rejected as non-JSON and the probe collapsed to
`class=network`.

Root causes:

1. `classifyHomepage` returned `"ok"` whenever a `c_user` cookie
   existed — no fb_dtsg, no logged-in markers required. Login
   "succeeded" with no token at all.
2. Token surfaces were fetched with the bot config UA (Android
   Chrome). Facebook serves a token-poor page shape to mobile UAs
   on www; the DTSGInitData script data the extractor needs is a
   desktop-page feature.
3. Non-JSON GraphQL bodies carried no forensics — a login page, a
   checkpoint and a consent wall were indistinguishable in logs.

## Fixes

### fb_dtsg extraction (`fb-chat-api/zk-fca/login.js`)

- Named patterns (`extractFbDtsgWithPattern`): anchored
  `["DTSGInitData",[],{"token":...}]` /
  `["DTSGInitialData",...]` first (the exact homepage script
  shape), then 2000-char windows, escaped-JSON variant, `dtsg`
  object, input variants, `fb_dtsg`/`fbDtsg` JSON. The matched
  pattern **name** is logged; the value never is.
- Multi-surface hunt with a **desktop UA** on every fetch:
  `www.facebook.com/` → `/messages/` → `/me` → `m.facebook.com/`
  → `/ajax/dtsg/?__a=1` (JSON `payload.token`, HTML fallback).
  Each surface logs a sanitized line: status, path, class,
  `dtsgFound`, pattern, marker flags, sanitized title.
- Login fails classified instead of shallow-OK: checkpoint →
  `checkpoint`; login form / `/login` redirect / lost `c_user` /
  no token **and** no logged-in markers → `auth`
  (`dtsg_and_markers_absent`); markers present but no token on
  any surface → `unknown` (`dtsg_not_found`). `classifyHomepage`
  `"ok"` now requires logged-in markers or a token; a bare 200
  page is `"unknown"` and the hunt moves to the next surface.
- `refreshFbDtsg` runs the same hunt (stale token cleared first,
  restored if every surface fails on network).

### GraphQL correctness (`http.js`, `graphql.js`)

- Common form matched to the proven legacy `makeDefaults` field
  set: `__user`, `__a=1`, `__req` (base36 counter), `__rev` +
  `__spin_*` when a revision is known, `fb_dtsg`,
  `jazoest = "2" + sum(char codes)`, `av`, and `lsd` when held
  (never a present-but-empty `lsd=`).
- POSTs now carry `Origin: https://www.facebook.com` alongside
  the existing Referer; `X-FB-Friendly-Name` already set.
- `for(;;);` stripping tolerates spacing variants and repeats.
- **Non-JSON forensics**: parse failures attach
  `{contentType, bodyLength, title (sanitized), loginForm,
  checkpoint, dtsgPresent}` to `zkDiag` and the getSeqID log
  line (`ct=… len=… loginForm=… checkpoint=… dtsgPresent=…
  title="…"`). Classification: login form → `auth`, checkpoint
  markers → `checkpoint`, else `unknown` (429/5xx keep their
  classes).
- `getSeqID` runs one multi-surface dtsg refresh first when the
  session holds no token; auth/checkpoint verdicts from the
  refresh throw immediately.

## Tests

- New `tests/zk-fca-dtsg.test.js`: **13/13 pass** — pattern
  names, no-shallow-ok classification, login auth/unknown
  failure modes, /me and /ajax/dtsg/ success paths, desktop-UA
  assertion, jazoest sum, common-form completeness, `for(;;);`
  variants, body forensics (login→auth, checkpoint→checkpoint),
  getSeqID non-JSON diag, refresh-before-GraphQL.
- Full suite **231/231 pass**; `node --check` clean on 268 JS
  files. Boot smoke (no cookie, `ZK_FCA_ENGINE=zk`): healthz
  200, `/uptime` truthfully `can't login`, waiting-mode retry
  intact.

## Unverified (needs the live deploy)

Deploy with `ZK_FCA_ENGINE=zk` and watch for
`dtsg surface=home … dtsgFound=yes pattern=dtsg-init-anchored` →
`login ok` → `getSeqID step=batch ok=yes … dtsgFound=yes`. If a
surface still misses, its log line now names the class, markers
and title (e.g. a consent wall or a login redirect), and any
non-JSON GraphQL body reports its content-type/length/title
instead of a bare `class=network`.
