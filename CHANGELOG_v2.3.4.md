# ZK Bot v2.3.4 — credential-login diagnostics + getSeqId probe audit

Live problem (Render, v2.3.3): credential login failed
`Credential login failed [unknown]` every cycle with no detail, and
the messaging-session probe kept reporting 1357004 "Not logged in"
even though the cookie login itself succeeded.

## Credential-login diagnostics

- New `bot/login/zkLoginDiagnostics.js`: every credential-login
  response now logs one safe marker line — HTTP status, final URL
  pathname (never the query string), and yes/no flags for
  checkpoint / 2FA / login-error / save-device / c_user. Page
  bodies, form values, cookies and credentials are never logged.
- Classification strengthened: checkpoint / two-factor /
  wrong-password are detected from markers; `[unknown]` only
  remains when no marker matched. Wrong-password failures now log
  a specific "check FB_EMAIL/FB_PASSWORD" line.
- Second attempt path: if the mbasic flow fails unknown/checkpoint,
  the www.facebook.com login flow runs once (same cycle/backoff
  policy). Success on either path persists the fbstate and
  continues the normal flow.
- Phone-number identifiers pass through unchanged; logs show only
  the identifier type (email/phone), never the value.
- The m.facebook.com path (getFbstate1.js) attaches the same safe
  markers to its errors and no longer propagates raw request
  errors that could carry the credential form.

## getSeqId probe audit (vs fca-nx 7.7.0, reference only)

- **doc_id verdict: NOT stale.** Our probe uses doc_id
  `3336396659757871` — the same one current fca-nx uses for the
  identical `sync_sequence_id` GraphQL batch call.
- Real gap found: `fb_dtsg` extraction only tried
  `name="fb_dtsg" value="`, but current homepage markup ships the
  token inside `DTSGInitData` script data. GraphQL posts (including
  the probe) could carry an empty fb_dtsg, which Facebook answers
  with 1357004 — masking a healthy session as refused. Extraction
  now tries DTSGInitData / DTSGInitialData / input variants
  (`utils.extractFbDtsg`, also used by refreshFb_dtsg) and logs
  only whether a token was found.
- Probe form: `av` falls back to the user ID for user accounts,
  tags now `["INBOX", "PENDING", "OTHER"]`, fb_dtsg/jazoest carried
  explicitly when known.
- Probe failures log a safe diagnostic: HTTP status, Facebook
  error code, error class, dtsgFound yes/no.
- Error 1357032 ("Something went wrong") now classifies as
  transient/network instead of unknown.

## Tests

- `tests/zk-login-diagnostics.test.js` (13 tests): marker
  classification fixtures (checkpoint/2FA/wrong-password/
  save-device/success/unknown), www-flow success with encpass,
  checkpoint diagnostics without credential leakage, save-device
  continuation, fb_dtsg extraction variants, probe form +
  classification (1357004 auth / 1357032 network).
- Full suite: 52/52 pass; `node --check` clean; boot smoke OK.

## Unverified

- Live Facebook behaviour from the host IP: whether the session is
  accepted after the fb_dtsg fix and/or the www credential path is
  the next host test. Success looks like `dtsgFound=yes` in the
  probe diagnostic (or no probe failure at all), followed by
  "Session verified for messaging" / BOT_STARTED lines. If the
  probe still returns 1357004 with `dtsgFound=yes`, the refusal is
  genuinely session/IP-side and the credential-login marker lines
  will show exactly what Facebook returned.
