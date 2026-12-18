# ZK Bot v2.7.2 — ZK FCA MQTT Listener Fix

**Date:** 2026-12-18
**Author:** ZK Zihad

## What was broken

With `ZK_FCA_ENGINE=zk` on Render the ZK FCA login succeeded, but
the session probe was inconclusive and every listen generation
stopped ~1 s later as `class=network` — no healthy listener, no
messages. The same cookie/session worked on fca-nx, so the
session itself was valid; ZK FCA's messaging probe and MQTT
connect parameters were at fault.

## Root causes found

1. **getSeqID used the wrong GraphQL surface.** ZK FCA POSTed
   `doc_id` + `variables` (Relay style) to `/api/graphql/`. The
   Lightspeed seq doc `3336396659757871` is served by
   `/api/graphqlbatch/` with a `queries` batch param
   (`o0.query_params`) — the shape the proven legacy probe uses.
   The Relay-style request returns no `sync_sequence_id`, so the
   probe failed and every listen generation died at seq
   resolution, collapsed to a generic network stop.
2. **MQTT connect parameters missed gateway requirements.** The
   WSS endpoint had no `cid` (device GUID) param and an uppercase
   default region; the username payload used a bare hex token as
   the device id `d` (not a GUID), a string session id, and
   lacked the `a` (user agent) / `aids` fields; `wsOptions`
   lacked the legacy `origin` / `protocolVersion: 13` /
   `binaryType` / `Referer` / `Host` settings.
3. **Connect order and sync flow.** The seq id was resolved only
   after connecting, the sync-queue publish waited on SUBACKs
   and went out at qos 0, `/foreground_state` and
   `/set_client_settings` were never published, and `/t_ms` only
   counted as healthy when the payload carried a `deltas` array.

## Fixes

- **graphql.js:** getSeqID now POSTs the batch form (`av` +
  `queries`/`o0.query_params`, `includeDeliveryReceipts: false`)
  to `/api/graphqlbatch/`, parses concatenated batch objects,
  honours `error_results` / `successful_results`, and falls back
  to the single-doc `/api/graphql/` path only for
  unknown/network batch failures (auth/checkpoint/rate-limit
  verdicts are authoritative). Empty `lsd=` is no longer sent.
- **Diagnostics:** every probe/connect step logs a sanitized
  `[ZK FCA]` line — step, HTTP status, FB error code, class,
  `dtsgFound`, response-shape flags, connack return code,
  endpoint host/path/region (sid/cid presence only). Errors
  carry `zkDiag` forensics; no cookie/token values are logged.
- **mqtt.js:** endpoint gains `cid` + lowercase region; username
  `s` is numeric, `d` is a GUID, `a`/`aids` added; wsOptions
  aligned with the proven legacy set (origin, protocolVersion
  13, binaryType, Referer, Host); keepalive 60 + reschedulePings.
  The seq id resolves **before** connecting; subscriptions are
  fire-and-forget with SUBACK diagnostics; the sync queue
  publishes at qos 1 followed by `/foreground_state` and
  `/set_client_settings`; any parseable `/t_ms` payload marks
  the listener healthy, with a 25 s no-sync timeout that fails
  as a diagnosed network error. CONNACK refusals classify by
  return code (4/5 → auth/session-dead, 3 → network).
- **http.js / login.js / session.js:** GraphQL forms only carry
  `__rev`/`__spin_*` when a real revision was extracted
  (SiteData `revision` pattern added; `spinB` stored); the
  session device id is a UUID.

## Tests

- New `tests/zk-fca-mqtt-fix.test.js` (13 tests): batch form
  fields, concatenated-batch parsing, 1357004→auth /
  1357001→checkpoint with no fallback, unknown→graphql fallback,
  SEQ_NOT_FOUND diagnostics, username/endpoint/sync-payload
  builders, connack classification, seq-before-connect ordering,
  qos-1 sync publish, `/t_ms`-without-deltas healthy,
  session-dead without connecting, connack-refusal
  session-dead, `/t_ms` timeout diagnostics. No secret values
  appear in diagnostic lines.
- Full suite and `node --check` results are recorded in the
  v2.7.2 delivery report.

## Notes

- Live verification still required: deploy with
  `ZK_FCA_ENGINE=zk` and watch for
  `getSeqID step=batch ok=yes`, `mqtt step=connack returnCode=0`,
  `mqtt step=t_ms ok=yes`, then test `_ping` / `_effect` /
  `_sing` / `_pending`. The new step diagnostics name the exact
  failing stage if anything still refuses.
