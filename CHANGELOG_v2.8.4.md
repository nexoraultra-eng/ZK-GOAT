# ZK Bot v2.8.4 — ZK FCA login-path fix + alias cleanup

By ZK Zihad.

## Why

On Render Singapore with the same fresh cookie, ZK FCA's login
failed (`dtsg surface=home ... class=checkpoint dtsgFound=no
markers=loggedIn+checkpoint title="Facebook"`) while the fca-nx
engine logged in within seconds and received messages. Same
account, same cookie, same region — the blocker was ZK FCA's
login request path, not Facebook's trust in the account.

## Diagnosis (ranked)

1. **Checkpoint false positive (primary).** Checkpoint detection
   matched the bare substring "checkpoint" anywhere in the raw
   HTML. Ordinary logged-in www home HTML contains that substring
   in script data, so a healthy page classified `checkpoint`.
   Worse, tokens were applied only on ok/unknown verdicts, so the
   false verdict also hid the fb_dtsg the page carried — the log's
   `dtsgFound=no` described session state after skipping
   extraction, not the page. The hunt then threw immediately
   without trying other surfaces.
2. **Page GETs sent the legacy XHR/form header shape**
   (Content-Type + Origin, no Accept, no sec-fetch-mode) — not a
   shape any browser navigation produces.
3. **Login used only the 5-key storage cookie subset**
   (c_user, xs, datr, fr, sb), discarding the rest of the exported
   cookie (dbln, presence, wd, dpr, fbl_st, wl_cbv, ...).
4. **Surface order/UA:** the heavy www home went first, and
   m.facebook.com was fetched with a desktop UA.

## Changes

- `fb-chat-api/src/zkForensics.js`: `collectPageMarkers` now also
  reports `strongLoggedIn` (USER_ID / CurrentUserInitialData
  payloads) and `checkpointStrong` (identity-confirmation content,
  checkpoint form/title, account locked/suspended/disabled
  notices). The bare-substring `checkpoint` flag remains for
  diagnostics only.
- `fb-chat-api/zk-fca/login.js`:
  - `classifyHomepage` — strong checkpoint evidence (incl.
    `/checkpoint/` final URL) decides checkpoint; an extracted
    fb_dtsg or strong logged-in payload decides ok; weak
    checkpoint substrings decide only when the page carries
    neither. Weak "Log out"/"Notifications" markers alone no
    longer prove ok (hunt continues).
  - `probeSurface` extracts fb_dtsg **before** the verdict and
    logs page-level `dtsgFound`; page fetches use the
    browser-navigation header profile; the mobile surface uses a
    mobile UA.
  - Surface order: me → messages → home → mobile → /ajax/dtsg/
    (least-challenging first).
  - A checkpoint verdict on one surface no longer aborts the
    hunt; it is thrown only if no surface yields a token. A real
    checkpoint still classifies checkpoint.
  - /ajax/dtsg/ uses the XHR header profile.
- `fb-chat-api/zk-fca/http.js`: header profiles — `navigation`
  (Accept: text/html..., Accept-Language, Upgrade-Insecure-
  Requests, sec-fetch-dest/mode/site/user navigate set, no
  Content-Type/Origin on GET) and `xhr` (Accept: */*, cors
  sec-fetch set). Default profile unchanged (proven legacy shape
  for GraphQL/form POSTs).
- `bot/login/login.js`: login now uses the **full exported cookie
  set** (deduped by key). Persistence and the checkpoint-quiet
  fingerprint keep the filtered 5-key subset, so stored state
  stays minimal and quiet-mode state survives this change.
- Alias cleanup: `musicsticker` removed from `sticker.js`
  (kept on `music.js`); `music` alias removed from `sing.js`
  (it collided with the `music` command name).

## Tests

- New `tests/zk-fca-login-path.test.js` (13 tests): checkpoint
  false-positive regression, real checkpoint still classified,
  /checkpoint/ URL wins over token presence, surface order,
  full cookie keys sent, navigation header shape, one-surface
  checkpoint not hiding next-surface tokens, http profiles.
- Updated 3 expectations in `tests/zk-fca-dtsg.test.js` /
  `tests/zk-fca.test.js` for the intentional behavior changes
  (weak markers → unknown, mobile UA, /me first).
- Full suite: 292/292 pass. `node --check` clean on all changed
  files.

## Honest limits

- Live ZK FCA login with the new path is **unverified** until one
  careful test on the host (the bot is live on nx; switching
  engines is itself a login attempt — do it once, deliberately).
- If Facebook serves a genuine account checkpoint, classification
  still reports checkpoint and quiet mode still governs retries;
  this release fixes ZK FCA misreading healthy pages, it cannot
  clear a real Facebook checkpoint.
