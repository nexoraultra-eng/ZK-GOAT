"use strict";

/**
 * ZK FCA engine (original, by ZK Zihad) — MQTT listener.
 *
 * Connects to Facebook's edge-chat MQTT-over-WebSocket endpoint,
 * creates the Messenger sync queue, and translates incoming deltas
 * into GoatBot events via ./events.
 *
 * Raw callback contract (what the zkEngine adapter consumes):
 *   callback({ type: "ready" })                          once, on the
 *     first valid /t_ms sync payload (even with zero deltas)
 *   callback({ type: "account_inactive", reason, error }) session-dead
 *     (reason "login_blocked" for checkpoint, "not_logged_in" for auth)
 *   callback({ type: "stop_listen", error })             disconnect /
 *     connect failure after (or before) becoming healthy
 *   callback(null, event)                                GoatBot events
 *
 * Self filtering lives here: message / message_reply /
 * message_reaction / message_unsend from the bot account are dropped
 * unless options.selfListen; log events from the bot are dropped
 * unless options.selfListenEvent. Ack detection for outbound sends
 * runs on the raw payload BEFORE filtering, so a filtered self-echo
 * still resolves a pending send.
 *
 * The returned listener also exposes publish() and waitForAck() for
 * the sender (send.js): publish(topic, payload, opts, cb) and
 * waitForAck(offlineThreadingId, timeoutMs) -> { messageID, ... }.
 * Acks are recognised from /t_sr send responses and from self
 * NewMessage deltas carrying the same offline threading id.
 */

const crypto = require("crypto");
const zkErrors = require("../src/zkErrors");
const defaultEvents = require("./events");
const { newGuid } = require("./session");

// ZK v2.7.2: subscribe to the topic set the proven legacy listener
// uses on this gateway (plus /t_sr for send acks). The v2.7.1 set
// omitted the sync/presence topics Facebook's gateway expects and
// included topics it does not serve.
const SUBSCRIBE_TOPICS = [
  "/legacy_web",
  "/webrtc",
  "/rtc_multi",
  "/onevc",
  "/br_sr",
  "/sr_res",
  "/t_ms",
  "/t_sr",
  "/thread_typing",
  "/orca_typing_notifications",
  "/notify_disconnect",
  "/orca_presence",
  "/legacy_web_mtouch"
];
const SYNC_QUEUE_TOPIC = "/messenger_sync_create_queue";
const DEFAULT_TMS_TIMEOUT_MS = 25000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_ACK_TIMEOUT_MS = 12000;
const RECENT_ACK_TTL_MS = 30000;
const RECENT_ACK_CAP = 50;
const FALLBACK_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function str(value) {
  return value == null ? "" : String(value);
}

function randomDigits(count) {
  let out = "";
  while (out.length < count) out += String(Math.floor(Math.random() * 10));
  return out;
}

function ackTimeoutError() {
  const err = new Error("MQTT ack timeout waiting for ack");
  err.zkErrorClass = "network";
  err.code = "ACK_TIMEOUT";
  return err;
}

function stoppedError() {
  const err = new Error("MQTT listener stopped");
  err.zkErrorClass = "network";
  err.code = "LISTENER_STOPPED";
  return err;
}

/** Sanitized one-line diagnostic logger (deps.log or npmlog). */
function makeDiagLogger(deps) {
  const injected = deps && deps.log;
  return function diag(line) {
    const text = `[ZK FCA] ${line} (ZK Bot)`;
    try {
      if (typeof injected === "function") injected(text);
      else if (injected && typeof injected.info === "function") injected.info("zk-fca", text);
      else require("npmlog").info("zk-fca", text);
    } catch (_) {
      /* diagnostics must never break the listener */
    }
  };
}

function scrubShort(value) {
  let text = String(value == null ? "" : value);
  try {
    text = zkErrors.redactSecrets(text);
  } catch (_) {
    /* keep raw short text */
  }
  return text.replace(/https?:\/\/\S+/gi, "[url]").replace(/\s+/g, " ").trim().slice(0, 160);
}

/**
 * Classify an MQTT-layer failure. CONNACK refusals carry a return
 * code (mqtt.js surfaces it as err.code / packet.returnCode):
 * 4/5 (bad credentials / not authorized) mean the session itself
 * was refused -> auth (session-dead), 3 is a transient server
 * refusal -> network. GraphQL errors keep their own class.
 */
function classifyMqttError(err) {
  if (err && err.zkErrorClass) {
    return { class: err.zkErrorClass, code: err.code != null ? err.code : null, message: scrubShort(err.message || err.error) };
  }
  const code = err && (err.returnCode != null ? err.returnCode : err.code);
  const numeric = typeof code === "number" ? code : (/^\d+$/.test(String(code || "")) ? Number(code) : null);
  const message = scrubShort((err && (err.message || err.error)) || err);
  if (numeric === 4 || numeric === 5 || /not authorized|bad user name|bad credentials|unauthorized/i.test(message)) {
    return { class: "auth", code: numeric, message: "MQTT connection refused: not authorized (session refused)" };
  }
  if (numeric === 3 || /server unavailable/i.test(message)) {
    return { class: "network", code: numeric, message: "MQTT connection refused: server unavailable" };
  }
  const classified = zkErrors.classifyError(err);
  return { class: classified.class, code: classified.code != null ? classified.code : numeric, message: classified.message };
}

/** MQTT username payload (JSON) — field set the gateway expects. */
function buildUsername(session) {
  const opts = (session && session.options) || {};
  const userID = session && typeof session.getCurrentUserID === "function"
    ? session.getCurrentUserID()
    : str(session && session.userID);
  return {
    u: userID,
    s: Number(ensureSessionIdOf(session)),
    chat_on: opts.online !== false,
    fg: false,
    d: ensureClientIdOf(session),
    ct: "websocket",
    aid: session && session.mqttAppId ? String(session.mqttAppId) : "219994525426954",
    mqtt_sid: "",
    cp: 3,
    ecp: 10,
    st: [],
    pm: [],
    dc: "",
    no_auto_fg: true,
    gas: null,
    pack: [],
    a: opts.userAgent || FALLBACK_USER_AGENT,
    aids: null
  };
}

function ensureClientIdOf(session) {
  if (!session.clientID || !UUID_RE.test(String(session.clientID))) {
    session.clientID = newGuid();
  }
  return String(session.clientID);
}

function ensureSessionIdOf(session) {
  if (!session.sessionId || !/^\d+$/.test(String(session.sessionId))) {
    session.sessionId = String(Math.floor(100000000000000 + Math.random() * 900000000000000));
  }
  return String(session.sessionId);
}

/**
 * Edge-chat WSS endpoint. The gateway requires sid AND cid (the
 * device GUID) query params and a lowercase region — v2.7.1 sent
 * neither cid nor a lowercase region, one of the connect gaps
 * behind the ~1s listener deaths.
 */
function buildEndpoint(session) {
  const sid = ensureSessionIdOf(session);
  const cid = ensureClientIdOf(session);
  let endpoint = session && session.mqttEndpoint ? String(session.mqttEndpoint) : "";
  if (!endpoint) {
    const region = session && session.region ? String(session.region) : "prn";
    return `wss://edge-chat.facebook.com/chat?region=${encodeURIComponent(region.toLowerCase())}&sid=${encodeURIComponent(sid)}&cid=${encodeURIComponent(cid)}`;
  }
  if (!/[?&]sid=/.test(endpoint)) {
    endpoint += `${endpoint.includes("?") ? "&" : "?"}sid=${encodeURIComponent(sid)}`;
  }
  if (!/[?&]cid=/.test(endpoint)) {
    endpoint += `&cid=${encodeURIComponent(cid)}`;
  }
  return endpoint;
}

/** /messenger_sync_create_queue payload. */
function buildSyncQueuePayload(session, seqId) {
  const userID = session && typeof session.getCurrentUserID === "function"
    ? session.getCurrentUserID()
    : str(session && session.userID);
  return {
    sync_api_version: 10,
    max_deltas_able_to_process: 1000,
    delta_batch_size: 500,
    encoding: "JSON",
    entity_fbid: userID,
    initial_titan_sequence_id: seqId,
    device_params: null
  };
}

function createMqttListener(session, graphql, deps = {}) {
  const parseMqttPayload =
    (deps && deps.parseMqttPayload) || defaultEvents.parseMqttPayload;
  const diag = makeDiagLogger(deps);
  const tmsTimeoutMs = deps && deps.tmsTimeoutMs != null ? deps.tmsTimeoutMs : DEFAULT_TMS_TIMEOUT_MS;

  const state = {
    client: null,
    callback: null,
    generation: 0,
    stopped: true,
    connected: false,
    healthy: false,
    failed: false,
    deadNotified: false,
    stopNotified: false,
    seqId: null,
    syncToken: null,
    lastErrorClass: null,
    stopPromise: null,
    tmsTimer: null,
    pendingAcks: new Map(),
    recentAcks: new Map()
  };

  function clearTmsTimer() {
    if (state.tmsTimer) {
      clearTimeout(state.tmsTimer);
      state.tmsTimer = null;
    }
  }

  function options() {
    return (session && session.options) || {};
  }

  function currentUserID() {
    if (session && typeof session.getCurrentUserID === "function") {
      try {
        const id = session.getCurrentUserID();
        if (id) return String(id);
      } catch (_) {
        /* fall through */
      }
    }
    return str(session && session.userID);
  }

  function ensureClientID() {
    return ensureClientIdOf(session);
  }

  function ensureSessionId() {
    return ensureSessionIdOf(session);
  }

  function buildEndpointLocal() {
    return buildEndpoint(session);
  }

  function endpointDiag(endpoint) {
    try {
      const u = new URL(endpoint);
      const region = u.searchParams.get("region") || "none";
      return `host=${u.hostname} path=${u.pathname} region=${region} sid=${u.searchParams.has("sid") ? "yes" : "no"} cid=${u.searchParams.has("cid") ? "yes" : "no"}`;
    } catch (_) {
      return "host=unknown";
    }
  }

  async function cookieHeader() {
    const url = "https://www.facebook.com/";
    try {
      if (session.jar && typeof session.jar.headerFor === "function") {
        const value = await session.jar.headerFor(url);
        if (value) return String(value);
      }
    } catch (_) {
      /* try fallbacks */
    }
    try {
      if (session.jar && typeof session.jar.getCookieString === "function") {
        const value = await session.jar.getCookieString(url);
        if (value) return String(value);
      }
    } catch (_) {
      /* try fallbacks */
    }
    try {
      if (typeof session.getAppState === "function") {
        const appState = session.getAppState() || [];
        const pairs = appState
          .filter((c) => c && (c.key || c.name) && c.value != null && String(c.value) !== "")
          .map((c) => `${c.key || c.name}=${c.value}`);
        if (pairs.length) return pairs.join("; ");
      }
    } catch (_) {
      /* no cookie header available */
    }
    return "";
  }

  async function buildConnectOptions() {
    const opts = options();
    const endpoint = buildEndpointLocal();
    let host = "edge-chat.facebook.com";
    try {
      host = new URL(endpoint).hostname || host;
    } catch (_) {
      /* keep default host */
    }
    const cookie = await cookieHeader();
    diag(
      `mqtt step=connect-params ${endpointDiag(endpoint)} cookie=${cookie ? "yes" : "no"} ` +
      `userAgent=${opts.userAgent ? "custom" : "default"}`
    );
    return {
      clientId: "mqttwsclient",
      username: JSON.stringify(buildUsername(session)),
      password: "",
      protocolId: "MQIsdp",
      protocolVersion: 3,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 15000,
      keepalive: 60,
      reschedulePings: true,
      wsOptions: {
        headers: {
          Cookie: cookie,
          Origin: "https://www.facebook.com",
          "User-Agent": opts.userAgent || FALLBACK_USER_AGENT,
          Referer: "https://www.facebook.com/",
          Host: host
        },
        origin: "https://www.facebook.com",
        protocolVersion: 13,
        binaryType: "arraybuffer"
      }
    };
  }

  function mqttConnectFn() {
    if (deps && typeof deps.mqttConnect === "function") return deps.mqttConnect;
    if (deps && deps.mqtt && typeof deps.mqtt.connect === "function") {
      return deps.mqtt.connect.bind(deps.mqtt);
    }
    // Lazy require so tests can inject a fake without the mqtt package.
    return require("mqtt").connect;
  }

  function seqIdFromResult(result) {
    if (result == null) return null;
    if (typeof result === "number" || typeof result === "string") {
      return String(result) !== "" ? String(result) : null;
    }
    if (typeof result === "object") {
      const candidates = [
        result.seqId,
        result.seqID,
        result.seq_id,
        result.irisSeqId,
        result.data && (result.data.seqId || result.data.seqID),
        result.payload && (result.payload.seqId || result.payload.seqID)
      ];
      for (const c of candidates) {
        if (c != null && String(c) !== "") return String(c);
      }
    }
    return null;
  }

  async function resolveSeqId() {
    let fromGraphql = null;
    try {
      if (graphql && typeof graphql.getSeqID === "function") {
        fromGraphql = seqIdFromResult(await graphql.getSeqID(session));
      } else if (graphql && typeof graphql.getSeqIDWithRaw === "function") {
        fromGraphql = seqIdFromResult(await graphql.getSeqIDWithRaw(session));
      }
    } catch (err) {
      // Session-dead errors must surface (account_inactive); a
      // transient GraphQL failure can still sync from a known seq id.
      const cls = classifyMqttError(err).class;
      const d = (err && err.zkDiag) || {};
      diag(
        `mqtt step=getSeqID ok=no class=${cls} fbCode=${d.fbCode != null ? d.fbCode : (err && err.code != null ? err.code : "none")} ` +
        `httpStatus=${d.httpStatus != null ? d.httpStatus : (err && err.statusCode) || 0} shape=${d.shape || "unknown"}`
      );
      const hasFallback =
        session.irisSeqId != null && String(session.irisSeqId) !== "";
      if (cls === "auth" || cls === "checkpoint" || !hasFallback) throw err;
      diag("mqtt step=getSeqID fallback=session-irisSeqId");
      return String(session.irisSeqId);
    }
    if (fromGraphql) {
      diag("mqtt step=getSeqID ok=yes source=graphql");
      return fromGraphql;
    }
    if (session.irisSeqId != null && String(session.irisSeqId) !== "") {
      diag("mqtt step=getSeqID ok=yes source=session-irisSeqId");
      return String(session.irisSeqId);
    }
    diag("mqtt step=getSeqID ok=no class=unknown fbCode=none httpStatus=0 shape=none");
    return null;
  }

  function subscribeTopics(client) {
    // Fire-and-forget like the proven legacy listener: the sync
    // queue publish must not wait on SUBACKs (the gateway does not
    // SUBACK every topic promptly, and blocking here starved the
    // sync queue). Failures surface in diagnostics only.
    try {
      client.subscribe(SUBSCRIBE_TOPICS, (err, granted) => {
        if (err) {
          diag(`mqtt step=subscribe ok=no class=${classifyMqttError(err).class} msg=${scrubShort(err.message || err.error)}`);
          return;
        }
        const denied = Array.isArray(granted)
          ? granted.filter((g) => g && (g.qos === 128 || g.qos === 0x80)).map((g) => g.topic)
          : [];
        diag(`mqtt step=subscribe ok=yes topics=${SUBSCRIBE_TOPICS.length} denied=${denied.length ? denied.join(",") : "none"}`);
      });
    } catch (err) {
      diag(`mqtt step=subscribe ok=no class=${classifyMqttError(err).class} msg=${scrubShort(err.message || err.error)}`);
    }
  }

  function publishRaw(client, topic, payload, opts) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      try {
        const result = client.publish(topic, payload, opts || { qos: 0 }, (err) =>
          done(err || null)
        );
        if (result && typeof result.then === "function") {
          result.then(() => done(null), (err) => done(err));
        } else if (client.publish.length < 4) {
          done(null);
        }
      } catch (err) {
        done(err);
      }
    });
  }

  function notifyReady(gen) {
    if (gen !== state.generation || state.stopped || state.healthy) return;
    clearTmsTimer();
    state.healthy = true;
    diag(`mqtt step=t_ms ok=yes gen=${gen}`);
    zkErrors.setSessionState("live", null);
    if (typeof state.callback === "function") {
      try {
        state.callback({ type: "ready" });
      } catch (_) {
        /* listener callbacks must not break the MQTT loop */
      }
    }
  }

  function deliverEvent(gen, event) {
    if (gen !== state.generation || state.stopped) return;
    if (typeof state.callback !== "function") return;
    try {
      state.callback(null, event);
    } catch (_) {
      /* listener callbacks must not break the MQTT loop */
    }
  }

  function shouldDeliver(event) {
    const opts = options();
    if (event.type === "typ" && opts.listenTyping === false) return false;
    if (event.type === "presence" && opts.updatePresence === false) return false;
    if (event.type === "event" && opts.listenEvents === false) return false;
    const me = currentUserID();
    if (!me) return true;
    const actor = str(event.senderID || event.author || event.userID);
    if (actor !== me) return true;
    if (
      event.type === "message" ||
      event.type === "message_reply" ||
      event.type === "message_reaction" ||
      event.type === "message_unsend"
    ) {
      return Boolean(opts.selfListen);
    }
    if (event.type === "event") return Boolean(opts.selfListenEvent);
    return true;
  }

  // ---------- ack tracking ----------

  function rememberAck(id, ack) {
    if (!id) return;
    state.recentAcks.set(String(id), { ack, at: Date.now() });
    while (state.recentAcks.size > RECENT_ACK_CAP) {
      const oldest = state.recentAcks.keys().next().value;
      state.recentAcks.delete(oldest);
    }
  }

  function resolveAck(id, ack) {
    const key = String(id);
    rememberAck(key, ack);
    const pending = state.pendingAcks.get(key);
    if (pending) {
      state.pendingAcks.delete(key);
      clearTimeout(pending.timer);
      pending.resolve(ack);
    }
  }

  function collectAckFields(obj, out, depth) {
    if (!obj || typeof obj !== "object" || depth > 4) return;
    const offline =
      obj.offline_threading_id || obj.offlineThreadingId || obj.offline_threading_ids;
    if (offline != null) {
      (Array.isArray(offline) ? offline : [offline]).forEach((v) => {
        if (v != null && String(v) !== "") out.offlineIds.push(String(v));
      });
    }
    const messageId = obj.message_id || obj.messageId || obj.messageID;
    if (messageId != null && String(messageId) !== "") {
      out.messageIds.push(String(messageId));
    }
    if (obj.messageId == null && obj.mid != null) out.messageIds.push(String(obj.mid));
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value && typeof value === "object") collectAckFields(value, out, depth + 1);
    }
  }

  function detectAcks(topic, data) {
    if (!data || typeof data !== "object") return;
    const fields = { offlineIds: [], messageIds: [] };
    collectAckFields(data, fields, 0);
    const ackMessageID = fields.messageIds[0] || "";
    let matched = false;
    for (const offlineId of fields.offlineIds) {
      if (state.pendingAcks.has(offlineId)) {
        resolveAck(offlineId, {
          messageID: ackMessageID || offlineId,
          offlineThreadingId: offlineId,
          timestamp: Date.now()
        });
        matched = true;
      } else {
        rememberAck(offlineId, {
          messageID: ackMessageID || offlineId,
          offlineThreadingId: offlineId,
          timestamp: Date.now()
        });
      }
    }
    // A /t_sr send response with a message id but no offline id can
    // only be attributed safely when exactly one send is in flight.
    if (!matched && topic === "/t_sr" && ackMessageID && state.pendingAcks.size === 1) {
      const onlyId = state.pendingAcks.keys().next().value;
      resolveAck(onlyId, {
        messageID: ackMessageID,
        offlineThreadingId: onlyId,
        timestamp: Date.now()
      });
    }
  }

  function waitForAck(offlineId, timeoutMs) {
    const key = String(offlineId);
    const timeout = timeoutMs != null ? timeoutMs : DEFAULT_ACK_TIMEOUT_MS;
    const recent = state.recentAcks.get(key);
    if (recent && Date.now() - recent.at < RECENT_ACK_TTL_MS) {
      return Promise.resolve(recent.ack);
    }
    if (state.pendingAcks.has(key)) {
      return state.pendingAcks.get(key).promise;
    }
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Deliberately ref'd: a send awaiting its ack must always settle.
    const timer = setTimeout(() => {
      state.pendingAcks.delete(key);
      rejectFn(ackTimeoutError());
    }, timeout);
    state.pendingAcks.set(key, { resolve: resolveFn, reject: rejectFn, timer, promise });
    return promise;
  }

  function rejectAllAcks(err) {
    for (const pending of state.pendingAcks.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    state.pendingAcks.clear();
  }

  // ---------- lifecycle ----------

  function endClient(client) {
    return new Promise((resolve) => {
      if (!client || typeof client.end !== "function") {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(cap);
        resolve();
      };
      // Deliberately ref'd so the stop promise always settles.
      const cap = setTimeout(done, 5000);
      try {
        if (client.end.length >= 2) client.end(false, done);
        else if (client.end.length === 1) client.end(done);
        else {
          client.end();
          done();
        }
      } catch (_) {
        done();
      }
    });
  }

  function teardown(gen) {
    clearTmsTimer();
    const client = state.client;
    state.client = null;
    state.connected = false;
    state.generation += 1;
    rejectAllAcks(stoppedError());
    return endClient(client);
  }

  function handleFatal(gen, err) {
    if (gen !== state.generation || state.stopped) return;
    if (state.deadNotified || state.stopNotified) return;
    const classified = classifyMqttError(err);
    const d = (err && err.zkDiag) || {};
    diag(
      `mqtt step=fatal gen=${gen} class=${classified.class} code=${classified.code != null ? classified.code : "none"} ` +
      `httpStatus=${d.httpStatus != null ? d.httpStatus : (err && err.statusCode) || 0} healthy=${state.healthy ? "yes" : "no"} msg=${scrubShort(classified.message)}`
    );
    state.lastErrorClass = classified.class;
    state.failed = true;
    if (classified.class === "auth" || classified.class === "checkpoint") {
      state.deadNotified = true;
      zkErrors.setSessionState("dead", classified.class);
      if (typeof state.callback === "function") {
        try {
          state.callback({
            type: "account_inactive",
            reason: classified.class === "checkpoint" ? "login_blocked" : "not_logged_in",
            error: classified.message
          });
        } catch (_) {
          /* ignore callback errors */
        }
      }
    } else {
      state.stopNotified = true;
      if (typeof state.callback === "function") {
        try {
          state.callback({ type: "stop_listen", error: classified.message });
        } catch (_) {
          /* ignore callback errors */
        }
      }
    }
    teardown(gen);
  }

  function trackSyncFields(data) {
    if (!data || typeof data !== "object") return;
    const seq =
      data.seqId != null
        ? data.seqId
        : data.seqID != null
          ? data.seqID
          : data.firstDeltaSeqId != null
            ? data.firstDeltaSeqId
            : data.lastDeltaSeqId;
    if (seq != null && String(seq) !== "") state.seqId = String(seq);
    const token = data.syncToken != null ? data.syncToken : data.sync_token;
    if (token != null && String(token) !== "") state.syncToken = String(token);
  }

  function handleMessage(gen, topic, payload) {
    if (gen !== state.generation || state.stopped) return;
    let data = null;
    try {
      const text = Buffer.isBuffer(payload) ? payload.toString("utf8") : String(payload);
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
    if (data != null) {
      detectAcks(topic, data);
      if (topic === "/t_ms") trackSyncFields(data);
    }
    if (topic === "/t_ms") {
      // Any parseable /t_ms payload proves the sync queue is live
      // (the legacy listener treats the first /t_ms the same way);
      // requiring a deltas array here left healthy sessions
      // unmarked when the first sync frame carried none.
      if (data == null || typeof data !== "object") return;
      notifyReady(gen);
    }
    let events = [];
    try {
      events = parseMqttPayload(topic, payload, session) || [];
    } catch (_) {
      events = [];
    }
    for (const event of events) {
      if (event && shouldDeliver(event)) deliverEvent(gen, event);
    }
  }

  async function onConnect(gen, client, packet) {
    if (gen !== state.generation || state.stopped) return;
    state.connected = true;
    const returnCode = packet && packet.returnCode != null ? packet.returnCode : 0;
    diag(`mqtt step=connack gen=${gen} returnCode=${returnCode} sessionPresent=${packet && packet.sessionPresent ? "yes" : "no"}`);
    if (returnCode !== 0) {
      const err = new Error(`MQTT connection refused (connack ${returnCode})`);
      err.returnCode = returnCode;
      handleFatal(gen, err);
      return;
    }
    // seqId was resolved BEFORE connecting (legacy order): a
    // getSeqID failure now surfaces with its real class instead of
    // racing a half-open MQTT client.
    const seqId = state.seqId;
    try {
      subscribeTopics(client);
      if (gen !== state.generation || state.stopped) return;
      await publishRaw(
        client,
        SYNC_QUEUE_TOPIC,
        JSON.stringify(buildSyncQueuePayload(session, seqId)),
        { qos: 1, retain: false }
      );
      diag(`mqtt step=sync-queue ok=yes gen=${gen} seq=${seqId != null ? "yes" : "no"}`);
      const chatOn = options().online !== false;
      await publishRaw(client, "/foreground_state", JSON.stringify({ foreground: chatOn }), { qos: 1 });
      await publishRaw(client, "/set_client_settings", JSON.stringify({ make_user_available_when_in_foreground: true }), { qos: 1 });
    } catch (err) {
      handleFatal(gen, err);
      return;
    }
    if (gen !== state.generation || state.stopped) return;
    clearTmsTimer();
    state.tmsTimer = setTimeout(() => {
      if (gen !== state.generation || state.stopped || state.healthy) return;
      diag(`mqtt step=t_ms ok=no gen=${gen} class=network msg=no sync payload within ${tmsTimeoutMs}ms`);
      const err = new Error("tms_timeout: no /t_ms sync payload");
      err.zkErrorClass = "network";
      err.code = "TMS_TIMEOUT";
      handleFatal(gen, err);
    }, tmsTimeoutMs);
    if (typeof state.tmsTimer.unref === "function") state.tmsTimer.unref();
  }

  function listen(callback) {
    if (typeof callback === "function") state.callback = callback;
    if (state.client && !state.stopped) {
      // Already listening: adopt the new callback, keep the client.
      return listener;
    }
    state.generation += 1;
    const gen = state.generation;
    state.stopped = false;
    state.healthy = false;
    state.failed = false;
    state.deadNotified = false;
    state.stopNotified = false;
    // Serialize behind an in-flight stop: a new client must not
    // connect while the previous one is still ending (the v2.3.6
    // race this engine must not reintroduce).
    const pendingStop = state.stopPromise;
    state.stopPromise = null;

    const start = async () => {
      // Resolve the seq id BEFORE dialling MQTT (legacy order).
      // v2.7.1 connected first and resolved inside onConnect, so a
      // getSeqID failure tore down a live client and surfaced only
      // as a generic network stop_listen ~1s later.
      let seqId;
      try {
        seqId = await resolveSeqId();
      } catch (err) {
        handleFatal(gen, err);
        return;
      }
      if (gen !== state.generation || state.stopped) return;
      if (seqId == null) {
        const err = new Error("Sequence ID not found in GraphQL response");
        err.zkErrorClass = "unknown";
        err.code = "SEQ_NOT_FOUND";
        handleFatal(gen, err);
        return;
      }
      state.seqId = seqId;

      let client;
      try {
        const connect = mqttConnectFn();
        const connectOptions = await buildConnectOptions();
        if (gen !== state.generation || state.stopped) return;
        const endpoint = buildEndpointLocal();
        diag(`mqtt step=connect gen=${gen} ${endpointDiag(endpoint)}`);
        client = connect(endpoint, connectOptions);
      } catch (err) {
        handleFatal(gen, err);
        return;
      }
      if (gen !== state.generation || state.stopped) {
        endClient(client);
        return;
      }
      state.client = client;
      client.on("connect", (packet) => {
        onConnect(gen, client, packet).catch((err) => handleFatal(gen, err));
      });
      client.on("message", (topic, payload) => handleMessage(gen, topic, payload));
      client.on("error", (err) => {
        const c = classifyMqttError(err);
        diag(`mqtt step=error gen=${gen} class=${c.class} code=${c.code != null ? c.code : "none"} msg=${scrubShort((err && (err.message || err.error)) || err)}`);
        handleFatal(gen, err);
      });
      client.on("close", () => {
        if (gen !== state.generation || state.stopped) return;
        state.connected = false;
        diag(`mqtt step=close gen=${gen} healthy=${state.healthy ? "yes" : "no"}`);
        handleFatal(
          gen,
          new Error(
            state.healthy
              ? "MQTT connection closed"
              : "MQTT connection closed before sync"
          )
        );
      });
      client.on("disconnect", (packet) => {
        const reason = packet && packet.reasonCode != null ? packet.reasonCode : "none";
        diag(`mqtt step=disconnect gen=${gen} reasonCode=${reason}`);
      });
      client.on("offline", () => {
        if (gen === state.generation) state.connected = false;
      });
    };
    if (pendingStop) pendingStop.then(start, start);
    else start();

    return listener;
  }

  function stopListening(cb) {
    if (state.stopPromise) {
      if (typeof cb === "function") state.stopPromise.then(() => cb(), () => cb());
      return state.stopPromise;
    }
    state.stopped = true;
    clearTmsTimer();
    const client = state.client;
    state.client = null;
    state.connected = false;
    state.generation += 1;
    rejectAllAcks(stoppedError());
    state.stopPromise = endClient(client).then(() => {
      state.healthy = false;
    });
    if (typeof cb === "function") {
      state.stopPromise.then(() => cb(), () => cb());
    }
    return state.stopPromise;
  }

  function stopListeningAsync() {
    return stopListening();
  }

  function isConnected() {
    if (!state.client || state.stopped || state.failed) return false;
    if (typeof state.client.connected === "boolean") return state.client.connected;
    return state.connected;
  }

  function publish(topic, payload, opts, cb) {
    if (typeof opts === "function") {
      cb = opts;
      opts = undefined;
    }
    const promise = (async () => {
      const client = state.client;
      if (!client || state.stopped || state.failed) {
        const err = new Error("MQTT not connected");
        err.zkErrorClass = "network";
        err.code = "MQTT_NOT_CONNECTED";
        throw err;
      }
      const body =
        payload == null
          ? ""
          : typeof payload === "string" || Buffer.isBuffer(payload)
            ? payload
            : JSON.stringify(payload);
      await publishRaw(client, topic, body, opts || { qos: 0 });
    })();
    if (typeof cb === "function") {
      promise.then(() => cb(null), (err) => cb(err));
    }
    return promise;
  }

  function getState() {
    return {
      connected: isConnected(),
      healthy: state.healthy,
      stopped: state.stopped,
      failed: state.failed,
      seqId: state.seqId,
      hasSyncToken: Boolean(state.syncToken),
      generation: state.generation,
      pendingAcks: state.pendingAcks.size,
      lastErrorClass: state.lastErrorClass
    };
  }

  const listener = {
    listen,
    stopListening,
    stopListeningAsync,
    isConnected,
    isMqttConnected: isConnected,
    publish,
    waitForAck,
    getState,
    getClient() {
      return state.client;
    }
  };

  return listener;
}

module.exports = {
  createMqttListener,
  SUBSCRIBE_TOPICS,
  SYNC_QUEUE_TOPIC,
  buildUsername,
  buildEndpoint,
  buildSyncQueuePayload,
  classifyMqttError
};
