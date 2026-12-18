# ZK Bot v2.8.7 — ZK FCA MQTT WebSocket subprotocol fix

**Author:** ZK Zihad

## What was wrong

With the v2.8.4 login fix and the v2.8.6 MQTT connect-path fix in place, ZK FCA
login and getSeqID succeeded on Render, but every MQTT attempt failed at the
WebSocket handshake:

```
mqtt step=ws-error msg=Server sent no subprotocol wsCloseCode=1006 wsProtocol=none
```

Facebook's edge-chat WebSocket endpoint does not negotiate a
`Sec-WebSocket-Protocol`. Our stream builder (like mqtt.js's own) offered the
subprotocol `"mqtt"`, and the `ws` client aborts the handshake when the server
selects none of the offered protocols. The MQTT 3.1.1 CONNECT was never sent.

## The fix (`fb-chat-api/zk-fca/mqtt.js`)

- The custom stream builder now constructs the WebSocket with an **empty
  protocol list** (`new WS(endpoint, [], wsOptions)`), so `ws` omits the
  `Sec-WebSocket-Protocol` header entirely and a server that selects no
  subprotocol completes the handshake.
- MQTT 3.1.1 CONNECT encoding is unchanged (`protocolId: "MQTT"`,
  `protocolVersion: 4` still drive mqtt-packet).
- All v2.8.6 improvements kept: desktop UA matching (WS upgrade UA == CONNECT
  username `a`), sid/cid overwrite so endpoint params match the CONNECT
  username, full cookie key set on the edge-chat host header, browser-shaped
  upgrade headers, `perMessageDeflate: false`, and the self-explaining WS
  diagnostics (close code/reason, upgrade status, negotiated protocol).
- The `mqtt.connect` fallback was removed: mqtt.js's built-in builder always
  offers a subprotocol, so falling back to it would reintroduce the failure.
  If the `ws`/`MqttClient` pieces are unavailable the listener now fails with a
  classified network error instead.
- Connect-params diagnostic now logs `subprotocol=none`.

## Tests

- `tests/zk-fca-mqtt-connect.test.js`: 8/8 pass, including a new regression
  test where the local server selects **no** subprotocol (`handleProtocols:
  () => false`, the live edge-chat behavior) — the client handshakes, sends a
  3.1.1 CONNECT, handles CONNACK and a `/t_ms` publish, and reaches healthy.
  The upgrade test now asserts no `Sec-WebSocket-Protocol` header is sent. The
  pre-CONNACK close diagnostics test (close code 1008) still passes.
- Full suite: see the release test run (all pass).

## Honest limits

- Live ZK FCA MQTT is **unverified** until the bot account's appeal clears and
  one careful zk-engine test runs on the host. The bot stays suspended
  meanwhile; no login attempts are made by this change itself.
- If edge-chat still refuses the connection after this fix, the WS diagnostics
  (`wsCloseCode=`, `upgradeStatus=`, `wsProtocol=`) will name the refusing
  layer.
