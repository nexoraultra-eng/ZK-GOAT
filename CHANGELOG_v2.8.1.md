# ZK Bot v2.8.1 — ZK FCA request-layer wire fix

## Root cause

ZK FCA's GETs to `https://www.facebook.com/` (and `/messages/`, `/me`,
`m.facebook.com`) returned HTTP 400 "Error" with the same appstate
fca-nx logged in with minutes earlier. The session was fine; the
requests were malformed.

Local echo-server comparison against the proven legacy transport
(`fb-chat-api/utils.js`, `request` + tough-cookie jar) isolated it:

- **Undici `fetch` forcibly sends `sec-fetch-mode: cors`** and
  forbids overriding it or setting `Host` (verified on the wire:
  setting `navigate` still produced `cors`). A top-level navigation
  GET carrying `sec-fetch-mode: cors` is a contradictory shape, and
  Facebook's edge answers it with HTTP 400. The legacy transport
  sends no `sec-fetch-mode` at all.
- Header shape also diverged: ZK sent `Accept`/`Accept-Language`
  and no `Referer`/`Origin`/`Host`/`sec-fetch-site` on GETs; legacy
  sends `Content-Type`, `Referer`, `Host`, `Origin`, `User-Agent`,
  `Connection`, `sec-fetch-site: same-origin` on every method.
- Cookie header **values** were byte-identical to legacy, but the
  ordering differed (alphabetical tiebreak vs tough-cookie's
  path-length + creation order).

## Fixes

- `fb-chat-api/zk-fca/http.js` — new Node http/https transport
  (original code) reproducing the legacy wire shape: legacy header
  set on every request, `Accept-Encoding: gzip, deflate` with zlib
  decompression, manual redirect loop with per-hop Set-Cookie
  capture, multipart serialisation with boundary, socket timeouts.
  `deps.fetchImpl` remains an explicit test seam only; live traffic
  never uses undici fetch.
- `fb-chat-api/zk-fca/session.js` — `headerFor` ordering now matches
  tough-cookie (longest path first, then insertion/creation order),
  so the Cookie header byte-equals the legacy jar's for the same
  appstate.
- HTTP 400 forensics: on a 400 the client logs
  `[ZK FCA] http 400 host=… path=… method=… cookieKeys=… headerNames=…`
  — key/header **names only**, never values.

## Tests

- New `tests/zk-fca-http-wire.test.js` (7 tests): Cookie header
  byte-equality vs the legacy jar, www/m domain matching, wire
  header shape (no `sec-fetch-mode`, legacy set present, `xs`
  verbatim), gzip + redirect cookie capture, 400 diagnostics
  content, multipart round-trip, form POST shape.
- Full suite: 259/259 pass. `node --check` clean on changed files.

## Unverified (needs the live deploy)

That Facebook now accepts ZK FCA's homepage GET (expect
`dtsg surface=home status=200 … dtsgFound=yes`, then
`getSeqID step=batch ok=yes` → MQTT healthy). If a 400 persists,
the new diagnostic line shows exactly which cookie keys and header
names went out.
