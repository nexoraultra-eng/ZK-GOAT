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

const SUBSCRIBE_TOPICS = ["/t_ms", "/t_sr", "/t_typ", "/thread_typing", "/orca_presence", "/t_p"];
const SYNC_QUEUE_TOPIC = "/messenger_sync_create_queue";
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

function createMqttListener(session, graphql, deps = {}) {
  const parseMqttPayload =
    (deps && deps.parseMqttPayload) || defaultEvents.parseMqttPayload;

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
    pendingAcks: new Map(),
    recentAcks: new Map()
  };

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
    if (!session.clientID) {
      session.clientID =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : randomDigits(16);
    }
    return String(session.clientID);
  }

  function ensureSessionId() {
    if (!session.sessionId) session.sessionId = randomDigits(15);
    return String(session.sessionId);
  }

  function buildEndpoint() {
    const sid = ensureSessionId();
    let endpoint = session.mqttEndpoint ? String(session.mqttEndpoint) : "";
    if (!endpoint) {
      const region = session.region ? String(session.region) : "PRN";
      endpoint = `wss://edge-chat.facebook.com/chat?region=${encodeURIComponent(region)}&sid=${encodeURIComponent(sid)}`;
      return endpoint;
    }
    if (!/[?&]sid=/.test(endpoint)) {
      endpoint += `${endpoint.includes("?") ? "&" : "?"}sid=${encodeURIComponent(sid)}`;
    }
    return endpoint;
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
    const username = JSON.stringify({
      u: currentUserID(),
      s: ensureSessionId(),
      chat_on: opts.online !== false,
      fg: false,
      d: ensureClientID(),
      ct: "websocket",
      aid: session.mqttAppId ? String(session.mqttAppId) : "219994525426954",
      mqtt_sid: "",
      cp: 3,
      ecp: 10,
      st: [],
      pm: [],
      dc: "",
      no_auto_fg: true,
      gas: null,
      pack: []
    });
    return {
      clientId: "mqttwsclient",
      username,
      password: "",
      protocolId: "MQIsdp",
      protocolVersion: 3,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 15000,
      wsOptions: {
        headers: {
          Cookie: await cookieHeader(),
          Origin: "https://www.facebook.com",
          "User-Agent": opts.userAgent || FALLBACK_USER_AGENT
        }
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
      const cls = zkErrors.classifyError(err).class;
      const hasFallback =
        session.irisSeqId != null && String(session.irisSeqId) !== "";
      if (cls === "auth" || cls === "checkpoint" || !hasFallback) throw err;
      return String(session.irisSeqId);
    }
    if (fromGraphql) return fromGraphql;
    if (session.irisSeqId != null && String(session.irisSeqId) !== "") {
      return String(session.irisSeqId);
    }
    return null;
  }

  function subscribeTopics(client) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      try {
        client.subscribe(SUBSCRIBE_TOPICS, (err) => done(err || null));
        // Fakes (and some clients) never call back; do not hang on them.
        if (client.subscribe.length < 2) done(null);
      } catch (err) {
        done(err);
      }
    });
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
    state.healthy = true;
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
    const classified = zkErrors.classifyError(err);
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
      const valid = data != null && Array.isArray(data.deltas);
      if (!valid) return;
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

  async function onConnect(gen, client) {
    if (gen !== state.generation || state.stopped) return;
    state.connected = true;
    let seqId;
    try {
      seqId = await resolveSeqId();
    } catch (err) {
      handleFatal(gen, err);
      return;
    }
    if (gen !== state.generation || state.stopped) return;
    state.seqId = seqId;
    try {
      await subscribeTopics(client);
      if (gen !== state.generation || state.stopped) return;
      await publishRaw(
        client,
        SYNC_QUEUE_TOPIC,
        JSON.stringify({
          sync_api_version: 10,
          max_deltas_able_to_process: 1000,
          delta_batch_size: 500,
          encoding: "JSON",
          entity_fbid: currentUserID(),
          initial_titan_sequence_id: seqId,
          device_params: null
        }),
        { qos: 0 }
      );
    } catch (err) {
      handleFatal(gen, err);
    }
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
      let client;
      try {
        const connect = mqttConnectFn();
        const connectOptions = await buildConnectOptions();
        if (gen !== state.generation || state.stopped) return;
        client = connect(buildEndpoint(), connectOptions);
      } catch (err) {
        handleFatal(gen, err);
        return;
      }
      if (gen !== state.generation || state.stopped) {
        endClient(client);
        return;
      }
      state.client = client;
      client.on("connect", () => {
        onConnect(gen, client).catch((err) => handleFatal(gen, err));
      });
      client.on("message", (topic, payload) => handleMessage(gen, topic, payload));
      client.on("error", (err) => handleFatal(gen, err));
      client.on("close", () => {
        if (gen !== state.generation || state.stopped) return;
        state.connected = false;
        handleFatal(
          gen,
          new Error(
            state.healthy
              ? "MQTT connection closed"
              : "MQTT connection closed before sync"
          )
        );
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
  SYNC_QUEUE_TOPIC
};
