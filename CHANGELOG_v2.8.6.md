# ZK Bot v2.8.6 — ZK FCA MQTT connect-path fix

## Live failure

On Render Singapore with the same cookie/account, ZK FCA login +
getSeqID succeeded (v2.8.4) but the MQTT WebSocket to
edge-chat.facebook.com closed immediately every generation:
`mqtt step=connect-params ... userAgent=custom` →
`mqtt step=close healthy=no` → `mqtt step=fatal class=network`.
No CONNACK. The fca-nx engine connected fine on the same
service/cookie (region CLN).

## Diagnosis (ranked)

1. **MQTT 3.1 instead of 3.1.1.** `protocolId: "MQIsdp"`,
   `protocolVersion: 3` makes mqtt.js offer the WebSocket
   subprotocol `mqttv3.1` and encode a 3.1 CONNECT. edge-chat
   closed every such generation pre-CONNACK.
2. **User-Agent mismatch.** The bot config UA is an Android
   mobile UA; it rode both the WS upgrade and the CONNECT
   username `a` field, against a web `aid` / `ct: "websocket"`
   payload and a desktop-exported cookie session.
3. **Endpoint sid/cid mismatch.** A page-extracted endpoint can
   carry Facebook's own `sid`/`cid`; the old builder only
   appended ours when absent, so the query params could
   disagree with the CONNECT username (`s` / `d`).
4. **Cookie header computed for the www host** instead of the
   edge-chat host (browser-inaccurate cookie selection).
5. **perMessageDeflate left on** (ws default) and no
   browser-shaped WS headers beyond Origin/Referer.

## Fix (`fb-chat-api/zk-fca/mqtt.js`)

- MQTT **3.1.1** (`protocolId: "MQTT"`, `protocolVersion: 4`)
  → WS subprotocol `mqtt`.
- MQTT-only desktop UA: session UA is kept when it is a desktop
  UA; a mobile session UA falls back to the desktop default for
  the WS upgrade and username `a` (HTTP keeps the session UA).
- Endpoint builder always sets `sid`/`cid` to the session's own
  ids (overwriting page-extracted values) and lowercases
  `region`.
- Cookie header computed for the edge-chat host first (full
  exported cookie set from the jar), then www, then appstate
  pairs; connect-params log now lists cookie key **names**.
- Browser-shaped upgrade headers (Origin, Referer,
  Accept-Language, Sec-Fetch-*), `perMessageDeflate: false`.
- **Self-explaining failures:** a custom mqtt stream builder
  captures the raw ws socket's close code + reason, upgrade
  HTTP status (`unexpected-response`), and negotiated
  subprotocol; `ws-open` / `ws-close` / `ws-error` /
  `ws-upgrade-rejected` diag lines plus `wsCloseCode=` /
  `upgradeStatus=` fields on close/fatal lines. Sanitized —
  header names only, never cookie values.
- `ws` declared as a direct dependency (was transitive via
  mqtt).

## Tests

- New `tests/zk-fca-mqtt-connect.test.js` (7 tests): UA
  fallback, endpoint sid/cid overwrite, 3.1.1 options shape,
  and real local-ws-server integration — upgrade subprotocol /
  UA / full cookie keys, CONNECT packet fields (3.1.1,
  username `s`/`d` matching query params), pre-CONNACK close
  logging (1008), upgrade rejection logging (403), and
  adapter-owned reconnect (single stop_listen,
  reconnectPeriod 0).
- Full suite: **300/300 pass** (293 baseline + 7 new);
  `node --check` clean on changed files.

## Honest limits

- Live ZK FCA MQTT is **unverified** until one careful zk test
  on the host; the bot stays on the nx engine meanwhile.
- If edge-chat still closes the connection, the new ws
  diagnostics (close code / upgrade status / subprotocol) will
  name the layer that refused it.
