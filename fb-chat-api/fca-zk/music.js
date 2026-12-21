"use strict";

/**
 * FCA ZK — Messenger music search + music sticker send
 * Original code by ZK Zihad for ZK Bot (v2.8.0, deep-fixed v2.9.8).
 *
 * Wire-format facts this module is built on (researched
 * 2026-12-18, facts only — all code here is original):
 *   - Lightspeed sends are label-"46" tasks. The send payload
 *     carries thread_id, otid (string), source, send_type,
 *     sync_group, text, sticker_id, attachment_fbids,
 *     reply_metadata, initiating_source, skip_url_preview_gen,
 *     text_has_links and multitab_env (mautrix-meta's public
 *     SendMessageTask shape; the former nx engine's own MQTT send builds the
 *     same payload).
 *   - SendType: TEXT=1, STICKER=2, MEDIA=3, FORWARD=5,
 *     EXTERNAL_MEDIA=7 (mautrix-meta table.SendType).
 *   - A music sticker reaches clients as a server-built XMA
 *     attachment (title/subtitle texts, preview image and a
 *     playable audio URL); there is no music-specific send
 *     field. The client asks for it with a STICKER send
 *     (send_type 2 + sticker_id) or a MEDIA re-share
 *     (send_type 3 + attachment_fbids) of the music content
 *     id. the former nx engine exposes api.lsTask for raw LS tasks and its
 *     ack router understands the send_message_mqtt task type,
 *     which yields the real messageID as proof of creation.
 *   - Meta's audio-asset shape (Instagram Audio API docs):
 *     audio_id, title, display_artist,
 *     cover_artwork_thumbnail_uri, duration_in_ms. Facebook
 *     music-search results are extracted against these keys
 *     plus the older music_id/song_id spellings.
 *   - A received music sticker's content (mautrix-meta
 *     slidetypes.MessageContentMusicSticker, read
 *     2026-12-19) carries BOTH ids: media_content_fbid and
 *     audio_asset_id, plus audio_track {
 *     web_30s_preview_download_url, title, display_artist },
 *     attribution_link and preview_url. The send side
 *     therefore tries the media-content id first (the
 *     server-built XMA's own id), then the audio-asset id,
 *     as sticker_id (send_type 2) and as attachment_fbids
 *     (send_type 3), each fetch-back verified.
 *   - No public Facebook GraphQL music-search doc_id exists
 *     (re-searched 2026-12-19: mautrix-meta, fca forks and
 *     Meta's own Audio API docs publish asset fields but no
 *     Messenger catalog-search document). The FB search
 *     below is therefore a bounded multi-strategy probe:
 *     a persisted doc when ZK_MUSIC_SEARCH_DOC_ID is set,
 *     then non-persisted query texts against the likely
 *     catalog fields, each logged with its outcome, then
 *     the iTunes fallback. ZK_MUSIC_SEARCH_QUERY /
 *     ZK_MUSIC_SEARCH_FRIENDLY_NAME override the text
 *     strategies when a real capture becomes available.
 *   - v2.9.33: the probe returned tracks=0 live, so
 *     native ids now also come from CAPTURE: incoming
 *     music stickers are cataloged (scripts/cmds/assets/
 *     zkMusicCatalog.js) with their media/audio/
 *     attachment ids, and _music re-shares catalog hits
 *     natively — MEDIA shape (send_type 3 +
 *     attachment_fbids) first for captured tracks, then
 *     the sticker shapes, all fetch-back verified.
 *   - v2.9.35 research (2026-12-19, public sources):
 *     Facebook's music catalog search is mobile-app-only
 *     (Messenger music stickers, profile music and story
 *     music all live in the apps; facebook.com has no
 *     music picker), and no Messenger music-search
 *     doc_id is published anywhere clean (mautrix-meta's
 *     GraphQL package, the former nx engine docs and Comet query-name
 *     searches all come up empty; Meta's GraphQL is
 *     persisted-query only and doc_ids rotate roughly
 *     monthly, so a hardcoded id would rot anyway). The
 *     one documented catalog-search wire in Meta's
 *     stack is Instagram's private music API
 *     (i.instagram.com/api/v1/music/search/,
 *     music/audio_global_search/, music/search_v2/ —
 *     instagrapi's search_music, instagram-private-api's
 *     MusicRepository, WIMN's measured chain): tracks
 *     carry audio_asset_id, audio_cluster_id,
 *     is_eligible_for_vinyl_sticker,
 *     cover_artwork_thumbnail_uri, duration_in_ms and
 *     progressive_download_url — the same Alacorn
 *     catalog fields a received Messenger music sticker
 *     carries, so an IG audio_asset_id is the best
 *     public candidate for the LS sticker send (still
 *     only live-verifiable). IG auth is an IG session:
 *     Authorization "Bearer IGT:2:" + base64 JSON
 *     {ds_user_id, sessionid} (instagrapi's
 *     login_by_sessionid shape) plus an IG Android
 *     User-Agent; a Facebook cookie alone cannot mint
 *     it, so the IG strategy runs only when
 *     ZK_IG_SESSIONID is configured. The FB probe
 *     stays as a probe: zero-track responses now log
 *     a sanitized response shape and failures log the
 *     full GraphQL error text (including any
 *     "Did you mean" field suggestions), so one live
 *     run shows exactly what Facebook answered.
 *
 * searchMusic(query, { limit }):
 *   1. Facebook GraphQL persisted doc when one is
 *      configured (ZK_MUSIC_SEARCH_DOC_ID / captured
 *      query) — a real capture outranks everything.
 *   2. Instagram catalog search (v2.9.35) when an IG
 *      session is configured (ZK_IG_SESSIONID): the
 *      documented Meta catalog wire; tracks carry real
 *      audio_asset ids for the native LS send.
 *   3. Facebook GraphQL text-strategy probe (bounded,
 *      shape-logged discovery) when a session GraphQL
 *      surface exists (FCA ZK postGraphql, or the nx
 *      adapter's httpPost shim). Any failure except
 *      auth/checkpoint falls through.
 *   4. iTunes Search API fallback for track metadata
 *      (title/artist/album/duration/cover/30s preview).
 *   Resolves { tracks, source, rateLimited }.
 *
 * sendMusicSticker(track, threadID, opts) fallback chain —
 * every step either lands something visible + playable or
 * throws a classified error for the caller's error box:
 *   1. Native LS sticker task (send_type 2 + sticker_id)
 *      via deps.lsTask (nx: api.lsTask) — only when the
 *      track carries native ids.
 *   2. Native LS media re-share task (send_type 3 +
 *      attachment_fbids) when step 1 hard-fails (skipped on
 *      ack timeout — the sticker may already exist).
 *   3. Sender sticker send (ZK: OldMessage HTTP sticker_id;
 *      nx: sendMessage sticker path) on hard failures.
 *   4. AUDIO-ONLY fallback (v2.9.41): the 30s preview as
 *      one attachment with the one-line caption
 *      "🎵 Title - Artist" — no cover picture. One 800ms
 *      fetch-back verify; a confirmed-invisible verdict
 *      resends once via an in-core fetched stream.
 *   5. Caption-only send when no audio route lands.
 *
 *   - v2.9.99 US-route research (2026-12-21, public
 *     sources): no Polaris/web GraphQL music-search
 *     doc_id is published — IG music search is the
 *     mobile private REST surface below, full stop.
 *     IG tracks carry THREE ids (audio_asset_id,
 *     audio_cluster_id, music_canonical_id); Meta runs
 *     one licensed library for IG+FB and IG Direct
 *     music notes consume audio_asset_id directly, so
 *     audio_asset_id stays XMA candidate #1 and
 *     audio_cluster_id candidate #2 — switchable via
 *     ZK_IG_XMA_ID_FIELD=asset|cluster so the one
 *     capture proof can flip the field without code.
 *     Catalog scope follows the IG ACCOUNT's market
 *     (licensing is per-territory; a US egress IP does
 *     not confer a US catalog), and playback is
 *     rights-checked per viewer territory — IG tracks
 *     therefore stay verified=false until a live XMA
 *     send renders AND plays. IG pacing: results cache
 *     6h, HTTP 429 parks the IG route 10 minutes.
 *
 * v3.0.1 Messenger-native route research (2026-12-21,
 * public sources; ZK Zihad asked for FB Messenger's own
 * music code so Instagram is not needed):
 *   - Lightspeed has NO music/catalog search task:
 *     mautrix-meta's TaskLabels (v0.2611.0, read
 *     2026-12-21) lists 33 tasks; the only searches are
 *     SearchUserTask (30) / SearchUserSecondaryTask
 *     (31). LS is a sync database — catalog search is
 *     GraphQL, so no LS route is derivable.
 *   - No public FB/Messenger music-search doc_id
 *     exists (mautrix-meta GraphQL package, every FCA
 *     fork incl. @dongdev/@anbuinfosec — they publish
 *     searchStickers, not music search — and public
 *     doc_id catalogs all come up empty; www GraphQL
 *     is persisted-query only, live-confirmed by the
 *     "Incorrect Query" answers). Meta's Graph API
 *     /audio/recommendations returns title/artist/
 *     artwork only (no search, no ids) and /ig_audio
 *     is Instagram again. FB web music-adding is
 *     mobile-only per Meta Help, but the Nov 2026 web
 *     Creator Dashboard composer claims in-line audio
 *     search — a web surface may now embed the doc.
 *   - The doc_id auto-rediscovery probe (v3.0.1)
 *     was removed in v3.1.0: it only ever logged
 *     candidates=0 on this account. Env candidates
 *     (ZK_MUSIC_SEARCH_DOC_ID, comma list) remain:
 *     manual capture = messenger.com or facebook.com
 *     reel composer in a desktop browser > DevTools >
 *     Network > filter "graphql" > search a song in
 *     the music picker > copy doc_id +
 *     fb_api_req_friendly_name into
 *     ZK_MUSIC_SEARCH_DOC_ID /
 *     ZK_MUSIC_SEARCH_FRIENDLY_NAME.
 *
 * v3.0.2 EAAD-token route research (2026-12-21,
 * public sources; ZK Zihad: "EAAD token paile music
 * native hobe" — Meta music like the apps):
 *   - "EAAD" tokens are Facebook first-party app user
 *     access tokens (the EAA family; EAAD6V7-prefixed
 *     ones come from the FB Android app identity).
 *     A first-party token calls Graph as the account
 *     itself, with the app's own permissions — no app
 *     review, no doc_id capture needed for the
 *     documented audio edge below.
 *   - The documented token route to native ids is
 *     Meta's Instagram Audio API on Graph:
 *     GET /{version}/ig_audio?audio_type=music&
 *     user_id={ig-user-id}&search_query={q} with a
 *     user access token. It returns the licensed
 *     catalog with audio_id (the audio asset FBID —
 *     the same id family the Messenger XMA carries
 *     as audio_asset_id), display_artist,
 *     cover_artwork_thumbnail_uri and duration_in_ms.
 *     user_id is the Instagram account linked via
 *     Facebook Login; FCA ZK resolves it from
 *     /me/accounts (instagram_business_account) or
 *     ZK_IG_USER_ID. The catalog is the
 *     third-party-authorized subset (smaller than the
 *     in-app catalog) and region-scoped.
 *   - /audio/recommendations is NOT a search and
 *     returns no ids (title/artist/artwork only) —
 *     useless for XMA, never called here.
 *   - Second shot with the same token: mobile
 *     GraphQL (POST /graphql + access_token) with a
 *     configured music doc_id — a first-party token
 *     may pass where the cookie session got
 *     "Incorrect Query". Still doc_id-bound, so it
 *     rides the existing candidates only.
 *   - Token handling: ZK_FB_ACCESS_TOKEN env only,
 *     sent as an Authorization header (never in a
 *     URL, never logged; error text is token-scrubbed
 *     before logging). OAuth code 190 (expired/
 *     invalid) parks the route 30 min; rate codes
 *     park 10 min; every failure falls through to
 *     the existing FB/IG/iTunes routes — a token
 *     problem can never break _music. EAAD ids stay
 *     candidates (verified=false) until a live XMA
 *     send renders AND plays, same rule as IG ids.
 *   - Getting a token safely (his own bot account):
 *     developers.facebook.com > create his own app >
 *     Graph API Explorer > user token with
 *     instagram_basic + pages_show_list > Access
 *     Token Tool > extend (~60 days) > Render env
 *     ZK_FB_ACCESS_TOKEN. An EAAD token from his own
 *     FB Android login works in the same env. Never
 *     paste the token in chat, never use third-party
 *     "get token" sites that ask for the password —
 *     a token is full account access.
 *
 * v3.0.4 harvested Meta codes (2026-12-21, FB web
 * btarchive rev 1051761901 — verified snippets):
 *   - The reel composer's audio picker IS a public
 *     FB web GraphQL surface: ReelComposerAudioSearch
 *     ResultsContainerFBQuery (doc 28390145833987158,
 *     fb_music_picker_container) and ReelComposerAudio
 *     SearchResultsContainerQuery (doc
 *     29428851906717346, music_picker_container).
 *     Variables ride one $params object: { first: 20,
 *     creation_tools_actor_id: <viewer id>, product:
 *     "CREATOR_STUDIO", search_text, browse_session_id,
 *     caller_id: "www_cpx_reel_composer" }. Items:
 *     data.fb_music_picker_container.items[].item {
 *     display_id (= audio_asset_id/musicID), song_id,
 *     display_title { text }, display_subtitle { text },
 *     display_image { uri }, progressive_download
 *     [{ url }], duration_in_ms, tags [{ name }] }.
 *   - This route now runs FIRST among built-in native
 *     routes (before EAAD/IG; an env ZK_MUSIC_SEARCH_
 *     DOC_ID capture still outranks it). display_id is
 *     XMA candidate #1, song_id candidate #2 —
 *     ZK_FB_XMA_ID_FIELD=display|song flips the send
 *     id without code, same honesty rule as IG ids
 *     (verified=false until a live XMA send renders
 *     AND plays). Log: fb-reel-search tracks=N.
 *
 * v2.9.41 speed round: searchMusic races the native-id
 * sources against iTunes concurrently (2.6s budget,
 * 600ms native grace, 10-minute per-query cache) and
 * logs searchMs; sends log sendMs. Target: audio in
 * the chat ~3s after the command in the common case.
 *
 * All errors are classified (zkErrorClass); Facebook rate
 * limits map to class "rate-limit" with code "RATE_LIMITED".
 */

const zkErrors = require("../src/zkErrors");

const ITUNES_URL = "https://itunes.apple.com/search";
const MUSIC_FRIENDLY_NAME = "ZKMusicSearchQuery";
// v2.9.41 speed round: _music must land audio in ~3s.
// Search runs the native-id sources (FB doc/probe + IG
// catalog) CONCURRENTLY with iTunes inside one 2.6s
// budget (iTunes capped at 2.5s; a native hit wins, an
// iTunes hit waits only a 600ms grace for a native hit),
// results cache for 10 minutes per query, sends are
// audio-only (no cover), and fetch-back verification is
// a single 800ms attempt with one alternate-route resend
// on a confirmed-invisible verdict.
// v2.9.46 speed round 2 (target: audio in chat in
// 1-2s): iTunes direct capped at 1.2s over a keep-alive
// undici Agent (connections + DNS/TLS warmed at boot),
// native grace 600ms -> 250ms, search cache 10min ->
// 30min, and sends are send-first-verify-later — the
// fetch-back verify runs AFTER the ack and only an
// async confirmed-invisible verdict resends via the
// alternate route, so user-perceived latency is
// search + upload only.
const ITUNES_TIMEOUT_MS = 1200;
const FB_SEARCH_TIMEOUT_MS = 4000;
// v2.9.32: the FB catalog probe runs several bounded
// strategies; the whole probe stays inside one budget so a
// dead strategy can never starve the iTunes fallback.
// v2.9.41: the native budget shrinks to fit the 3s
// audio target — live runs showed FB answers (hits and
// field errors alike) inside ~1s.
const FB_SEARCH_BUDGET_MS = 1200;
const FB_STRATEGY_TIMEOUT_MS = 600;
// v2.9.35: Instagram catalog search bounds (documented
// private-API wire; see header research notes).
const IG_API_BASE = "https://i.instagram.com/api/v1";
const IG_SEARCH_BUDGET_MS = 1200;
const IG_ENDPOINT_TIMEOUT_MS = 600;
// v2.9.41: concurrent-search race bounds + result cache.
// v2.9.46: budget 2.6s -> 1.6s, grace 600ms -> 250ms,
// cache 10min -> 30min.
// v3.0.5: the FB picker route set (MW typeahead +
// reel variants, ~2.5s budget) needs the race to
// wait for it — budget 3.4s, grace 2s. A native
// miss still falls through to the iTunes audio; the
// extra wait is the price of the native sticker.
// v3.0.6 (live 2026-12-21 14:06): the MW route's
// params were right but it timed out at the 600ms
// per-route cap, and the command-side 2s search
// timeout killed the iTunes fallback (❌, no
// audio). Picker budget ~4s with an 1800ms
// per-route cap; the race budget/grace widen to
// cover it, and the race never gives up before the
// iTunes fallback has had its attempt.
const SEARCH_BUDGET_MS = 6500;
const SEARCH_GRACE_MS = 4500;
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;
const SEARCH_EMPTY_CACHE_TTL_MS = 60 * 1000;
const SEARCH_CACHE_MAX = 100;
const VERIFY_TIMEOUT_MS = 800;
const IG_DEFAULT_APP_ID = "567067343352427";
// IG rejects outdated app versions outright (WIMN's
// measured rule), so the UA is env-overridable
// (ZK_IG_USER_AGENT) when this one ages out.
const IG_DEFAULT_USER_AGENT =
  "Instagram 360.0.0.46.88 Android (34/14; 480dpi; 1080x2400; samsung; SM-S918B; dm3q; qcom; en_US; 673519483)";
// v3.0.0: iOS UA fallback in the mobile UA chain — an
// auth-class refusal on the Android identity retries the
// endpoint chain once as iOS before parking (IG's private
// API scores app identities separately).
const IG_IOS_USER_AGENT =
  "Instagram 360.0.0.46.88 (iPhone16,2; iOS 18_2; en_US; en; scale=3.00; 1290x2796; 673519483) AppleWebKit/420+";
// v2.9.41: 8s -> 2.5s so a hung native ack cannot blow
// the ~3s audio target; a timeout still skips further
// native shapes and lands the audio fallback.
const LS_TASK_TIMEOUT_MS = 1800;
// Lightspeed send-task constants (see header facts).
const LS_SEND_LABEL = "46";
const LS_SEND_TASK_ID = 400;
const LS_SEND_VERSION_ID = "24804310205905615";
const LS_SOURCE = 2097153;
const SEND_TYPE_STICKER = 2;
const SEND_TYPE_MEDIA = 3;

// v2.9.46: keep-alive fetch for the music hot paths
// (iTunes search, IG catalog, preview streams). Global
// fetch opens a fresh TLS connection per request when
// the pool is cold; a shared undici Agent with
// keep-alive reuses connections across commands, which
// is worth 100-300ms per call from a datacenter host.
// Injected fetchImpl (tests) always wins; any undici
// load failure falls back to global fetch.
let musicAgent = null;
let musicFetch = null;
function getMusicFetch(fetchImpl) {
  if (fetchImpl) return fetchImpl;
  if (musicFetch) return musicFetch;
  try {
    const undici = require("undici");
    musicAgent = new undici.Agent({
      keepAliveTimeout: 30000,
      keepAliveMaxTimeout: 60000,
      connections: 8
    });
    musicFetch = (url, init = {}) => undici.fetch(url, { ...init, dispatcher: musicAgent });
  } catch (_) {
    musicFetch = typeof fetch === "function" ? fetch : null;
  }
  return musicFetch;
}

// v2.9.46: boot warm-up — resolve DNS and open TLS
// connections to the iTunes search host and the
// preview CDN hosts before the first _music arrives,
// so the first command does not pay DNS + handshake.
// Best-effort and fire-and-forget: every failure is
// swallowed and nothing here can delay a send.
const WARM_HOSTS = ["itunes.apple.com", "audio-ssl.itunes.apple.com"];
let warmStarted = false;
function warmMusicConnections(fetchImpl) {
  if (warmStarted) return Promise.resolve(false);
  warmStarted = true;
  const fetchFn = getMusicFetch(fetchImpl);
  const jobs = [];
  try {
    const dns = require("node:dns");
    for (const host of WARM_HOSTS) {
      jobs.push(new Promise((resolve) => dns.lookup(host, () => resolve())));
    }
  } catch (_) { /* DNS warm is best-effort */ }
  if (fetchFn) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;
    if (timer && typeof timer.unref === "function") timer.unref();
    jobs.push(
      Promise.resolve()
        .then(() => fetchFn(`${ITUNES_URL}?term=a&media=music&entity=song&limit=1`, {
          headers: { "User-Agent": "ZKBot/2.9" },
          signal: controller ? controller.signal : undefined
        }))
        .then((res) => (res && typeof res.text === "function" ? res.text() : null))
        .catch(() => null)
        .finally(() => { if (timer) clearTimeout(timer); })
    );
  }
  return Promise.all(jobs).then(() => true).catch(() => false);
}

function dual(promise, callback) {
  if (typeof callback === "function") {
    promise.then((v) => callback(null, v), (e) => callback(e));
  }
  return promise;
}

function classifiedError(err) {
  if (err && typeof err === "object" && !err.zkErrorClass) {
    try {
      err.zkErrorClass = zkErrors.classifyError(err).class;
    } catch (_) {
      /* frozen error object */
    }
  }
  return err;
}

function validationError(message) {
  const err = new Error(message);
  err.zkErrorClass = "validation";
  return err;
}

function isRateLimited(err) {
  if (!err) return false;
  if (err.zkErrorClass === "rate-limit") return true;
  const text = `${err.message || ""} ${err.code || ""} ${err.error || ""}`;
  return /rate.?limit|too many requests|temporarily blocked|RATE_LIMITED/i.test(text) || Number(err.code) === 32;
}

function rateLimitedError(message) {
  const err = new Error(message || "Facebook music search is rate limited — try again shortly");
  err.zkErrorClass = "rate-limit";
  err.code = "RATE_LIMITED";
  return err;
}

function isSessionDead(err) {
  return Boolean(err && (err.zkErrorClass === "auth" || err.zkErrorClass === "checkpoint"));
}

function errorText(err) {
  if (!err) return "";
  return String(err.message || err.error || err || "");
}

function isTimeoutError(err) {
  if (!err) return false;
  if (err.code === "ZK_TIMEOUT") return true;
  return /timed out|timeout/i.test(errorText(err));
}

function generateOtid() {
  // 64-bit offline threading id as a string: millisecond
  // timestamp in the high bits, random low bits.
  const high = BigInt(Date.now()) << 22n;
  const low = BigInt(Math.floor(Math.random() * 4194304));
  return String(high | low);
}

function firstString(raw, keys) {
  for (const key of keys) {
    const value = raw[key];
    // v3.0.10: scalars only — an object value (e.g. a
    // TextWithEntities title { text }) must fall through
    // to the textOf() readers below instead of stringifying
    // to "[object Object]" and posing as a title.
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function imageUrlOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") return String(value.uri || value.url || value.src || "");
  return "";
}

function durationMsOf(raw) {
  const direct = Number(raw.durationMs || raw.trackTimeMillis || raw.duration_ms || raw.duration_in_ms || raw.durationInMs || 0);
  if (direct > 0) return direct;
  const plain = Number(raw.duration || 0);
  if (plain > 0) return plain > 10000 ? plain : plain * 1000;
  return 0;
}

function audioAssetIdOf(raw) {
  const id = firstString(raw, [
    "audio_asset_id", "audioAssetId", "audio_id", "audioId",
    // v3.0.4: the reel-composer picker's display_id IS
    // the audio asset id (harvested item shape).
    "display_id", "displayId"
  ]);
  return id || null;
}

function displayIdOf(raw) {
  const id = firstString(raw, ["display_id", "displayId"]);
  return id || null;
}

function fbSongIdOf(raw) {
  // fbSongId first: a normalized track's compat songId
  // mirrors fbMusicId (the display id), so the
  // explicit fbSongId must win on re-normalization.
  const id = firstString(raw, ["fbSongId", "song_id", "songId", "fb_song_id"]);
  return id || null;
}

function mediaContentFbidOf(raw) {
  const id = firstString(raw, [
    "media_content_fbid", "mediaContentFBID", "mediaContentFbid", "media_content_id"
  ]);
  return id || null;
}

function attachmentFbidOf(raw) {
  const id = firstString(raw, [
    "attachment_fbid", "attachmentFbid", "attachmentFBID"
  ]);
  return id || null;
}

function fbMusicIdOf(raw) {
  // Compat id for older callers: the media-content id (the
  // XMA's own id) wins, then the audio-asset id, then the
  // legacy spellings.
  const id = mediaContentFbidOf(raw) || audioAssetIdOf(raw) || firstString(raw, [
    "fbMusicId", "music_id", "display_id", "displayId", "song_id", "songId", "musicId"
  ]);
  return id || null;
}

function normalizeTrack(raw, source) {
  if (!raw || typeof raw !== "object") return null;
  // v2.9.32: received music stickers nest the track under
  // audio_track { title, display_artist,
  // web_30s_preview_download_url } — flatten it so search
  // results in that shape normalize like flat ones.
  const nested = raw.audio_track && typeof raw.audio_track === "object" ? raw.audio_track : {};
  const merged = { ...nested, ...raw };
  // v3.0.4: reel-picker items carry display_title /
  // display_subtitle as { text } objects and the cover
  // as display_image { uri } (harvested shape).
  const textOf = (value) => {
    if (value == null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object") return String(value.text || value.uri || value.url || "");
    return "";
  };
  // v3.0.10: the Stories music selector returns title /
  // display_artist as TextWithEntities { text } objects
  // (harvested StoriesCreateMusicSelectorSong_song), so
  // the object forms are read through textOf as well.
  const title = firstString(merged, ["title", "trackName", "song_title", "track_title", "name"])
    || textOf(merged.title)
    || textOf(merged.display_title);
  const artist = firstString(merged, [
    "artist", "artistName", "display_artist", "artist_name", "singer", "subtitle"
  ]) || textOf(merged.display_artist) || textOf(merged.display_subtitle);
  if (!title && !artist) return null;
  const audioAssetId = audioAssetIdOf(merged);
  // v2.9.35: IG catalog tracks also carry the cluster id
  // (the song grouping Meta's music-note wire sends next
  // to audio_asset_id) — kept for completeness.
  const audioClusterId = firstString(merged, ["audio_cluster_id", "audioClusterId"]) || null;
  const mediaContentFbid = mediaContentFbidOf(merged);
  // v2.9.33: captured catalog tracks carry the attachment
  // fbid of the received sticker — the id a send_type 3
  // re-share is built around.
  const attachmentFbid = attachmentFbidOf(merged);
  const fbMusicId = fbMusicIdOf(merged);
  const coverRaw =
    imageUrlOf(merged.display_image) ||
    imageUrlOf(merged.cover_artwork) ||
    imageUrlOf(merged.coverUrl) ||
    imageUrlOf(merged.cover_artwork_thumbnail_uri) ||
    imageUrlOf(merged.cover_artwork_uri) ||
    imageUrlOf(merged.artworkUrl600) ||
    imageUrlOf(merged.artworkUrl100) ||
    imageUrlOf(merged.cover_url) ||
    imageUrlOf(merged.image_url) ||
    imageUrlOf(merged.artwork_url) ||
    imageUrlOf(merged.cover) ||
    imageUrlOf(merged.image) ||
    imageUrlOf(merged.thumbnail);
  // v2.9.99: IG catalog tracks carry three ids and a
  // chorus marker. music_canonical_id is a grouping id
  // (17-18 digits) — kept for the capture comparison,
  // never sent. highlight_start_times_in_ms[0] is the
  // 30s clip start Meta's own pickers use.
  const musicCanonicalId = firstString(merged, ["music_canonical_id", "musicCanonicalId"]) || null;
  const highlightList = Array.isArray(merged.highlight_start_times_in_ms)
    ? merged.highlight_start_times_in_ms
    : [];
  const highlightStartMs = highlightList.length && Number.isFinite(Number(highlightList[0]))
    ? Number(highlightList[0])
    : null;
  const startTimeRaw = Number(merged.startTime != null ? merged.startTime : merged.start_time);
  // v3.0.4: reel-picker ids + preview. display_id is
  // XMA candidate #1, song_id candidate #2 (flip via
  // ZK_FB_XMA_ID_FIELD); progressive_download[{url}]
  // is the playable preview; tags[{name}] flatten to
  // name strings for the capture comparison.
  const displayId = displayIdOf(merged);
  const fbSongId = fbSongIdOf(merged);
  const progressive = Array.isArray(merged.progressive_download)
    ? merged.progressive_download.find((p) => p && (p.url || p.uri))
    : null;
  const progressiveUrl = progressive ? String(progressive.url || progressive.uri || "") : "";
  const tags = Array.isArray(merged.tags)
    ? merged.tags.map((t) => (typeof t === "string" ? t : String((t && (t.name || t.text)) || ""))).filter(Boolean)
    : [];
  return {
    id: String(merged.id || merged.trackId || fbMusicId || ""),
    fbMusicId,
    displayId,
    fbSongId,
    tags,
    audioAssetId,
    audioClusterId,
    musicCanonicalId,
    highlightStartMs,
    mediaContentFbid,
    attachmentFbid,
    songId: fbMusicId,
    title: String(title || "Unknown title"),
    artist: String(artist || "Unknown artist"),
    album: String(merged.album || merged.collectionName || merged.album_title || merged.collection_name || ""),
    durationMs: durationMsOf(merged),
    coverUrl: String(coverRaw || "").replace("100x100bb", "600x600bb"),
    previewUrl: firstString(merged, [
      "previewUrl", "preview_url", "web_30s_preview_download_url",
      "preview_download_url", "download_url", "playable_url",
      "audioUrl", "audio_url", "fast_start_progressive_download_url",
      "progressive_download_url"
    ]) || progressiveUrl,
    url: String(merged.url || merged.trackViewUrl || merged.attribution_link || merged.link || ""),
    startTime: Number.isFinite(startTimeRaw) && startTimeRaw > 0
      ? startTimeRaw
      : (highlightStartMs != null && highlightStartMs > 0 ? highlightStartMs : 0),
    vinylEligible: merged.is_eligible_for_vinyl_sticker === true,
    // v2.9.99: licensed tracks carry per-territory
    // validity; presence is recorded so a live proof
    // can tell a rights-blocked playback from a bad id.
    hasTerritoryValidity: Array.isArray(merged.territory_validity_periods)
      ? merged.territory_validity_periods.length > 0
      : merged.territory_validity_periods != null,
    // IG-sourced ids are candidates until a live XMA
    // send renders and plays (v2.9.99 US research).
    verified: merged.verified === true,
    source: source || merged.source || "unknown"
  };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (!totalSec) return "";
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// v2.9.41: one-line caption — _music sends ONLY the 30s
// preview audio now (no cover picture), so the caption
// is a single "🎵 Title - Artist" line riding on the
// audio message. No "ZK Bot • by ZK Zihad" footer
// (v2.8.9, ZK Zihad).
function buildMusicCaption(track) {
  const t = normalizeTrack(track, track && track.source) || track || {};
  return `🎵 ${t.title || "Unknown title"} - ${t.artist || "Unknown artist"}`;
}

const buildMusicAudioCaption = buildMusicCaption;

/** Fallback send form: one-line caption + preview audio only. */
function buildMusicFallbackMessage(track) {
  const t = normalizeTrack(track, track && track.source) || {};
  const form = { body: buildMusicCaption(t) };
  if (t.previewUrl) form.attachment = t.previewUrl;
  return form;
}

/** True when the track carries a native music id (FB/IG/catalog). */
function hasNativeMusicIds(track) {
  const t = normalizeTrack(track, track && track.source) || {};
  return Boolean(t.fbMusicId || t.mediaContentFbid || t.audioAssetId || t.attachmentFbid);
}

/**
 * Lightspeed label-46 send payload for a native music
 * sticker. sendType STICKER (2) carries sticker_id; MEDIA
 * (3) carries attachment_fbids. Shape mirrors the public
 * SendMessageTask fields (see header).
 */
function buildMusicLsPayload(track, threadID, { sendType, otid, replyToMessage, idKind, xmaIdField, fbXmaIdField: fbField } = {}) {
  const t = normalizeTrack(track, track && track.source) || {};
  // v2.9.32: a music sticker carries two ids — the
  // media-content id (the server-built XMA) and the
  // audio-asset id. idKind picks which one this attempt
  // sends; the compat fbMusicId is the last resort.
  // v2.9.33: a MEDIA re-share (send_type 3) of a captured
  // sticker carries its attachment fbid first — that is
  // the id the received XMA itself is addressed by.
  // v2.9.99: the audio id honors ZK_IG_XMA_ID_FIELD.
  const sendId = idKind === "audio"
    ? xmaAudioIdOf(t, { xmaIdField, fbXmaIdField: fbField })
    : sendType === SEND_TYPE_MEDIA
      ? (t.attachmentFbid || t.mediaContentFbid || fbXmaIdOf(t, { fbXmaIdField: fbField }))
      : (t.mediaContentFbid || fbXmaIdOf(t, { fbXmaIdField: fbField }));
  const payload = {
    thread_id: String(threadID),
    otid: String(otid || generateOtid()),
    source: LS_SOURCE,
    send_type: sendType,
    sync_group: 1,
    text: null,
    initiating_source: 0,
    skip_url_preview_gen: 1,
    text_has_links: 0,
    multitab_env: 0,
    metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
  };
  if (sendType === SEND_TYPE_STICKER) payload.sticker_id = String(sendId);
  if (sendType === SEND_TYPE_MEDIA) payload.attachment_fbids = [String(sendId)];
  if (replyToMessage) {
    payload.reply_metadata = {
      reply_source_id: String(replyToMessage),
      reply_source_type: 1,
      reply_type: 0
    };
  }
  return payload;
}

// ---------- XMA field map (v2.9.97) ----------
//
// A music sticker reaches clients as a server-built XMA
// attachment (mautrix-meta AttachmentType XMA=7;
// SelfieSticker=10; PowerUp=13). The LSInsertXmaAttachment
// field indices below are from mautrix-meta's public
// table package (pkg.go.dev/go.mau.fi/mautrix-meta/pkg/
// messagix/table, researched 2026-12-21). FCA ZK sends
// music by re-sharing the server XMA (sticker_id /
// attachment_fbids above); these constants let captures
// and verifies record WHICH XMA the server built
// (layout/template/content ids) as native evidence.
const ATTACHMENT_TYPE = Object.freeze({
  NONE: 0, STICKER: 1, IMAGE: 2, ANIMATED_IMAGE: 3, VIDEO: 4,
  AUDIO: 5, FILE: 6, XMA: 7, EPHEMERAL_IMAGE: 8,
  EPHEMERAL_VIDEO: 9, SELFIE_STICKER: 10, SOUND_BITE: 11,
  CATALOG_ITEM: 12, POWER_UP: 13, THIRD_PARTY_STICKER: 14
});

const XMA_FIELD_INDEX = Object.freeze({
  filename: 1, filesize: 2, isSharable: 3, playableUrl: 4,
  playableUrlFallback: 5, previewUrl: 8, previewWidth: 13,
  previewHeight: 14, attributionAppId: 15, attachmentIndex: 20,
  threadKey: 25, attachmentType: 27, timestampMs: 29,
  messageId: 30, offlineAttachmentId: 31, attachmentFbid: 32,
  xmaLayoutType: 33, xmasTemplateType: 34, collapsibleId: 35,
  imageUrl: 54, actionUrl: 57, titleText: 58, subtitleText: 59,
  descriptionText: 63, sourceText: 64, targetId: 109,
  xmaTypeOne: 110, xmaTypeTwo: 111, attachmentLoggingType: 112,
  bodyText: 115,
  // LSInsertAttachment extras:
  playableAudioUrl: 127, stickerType: 128,
  loggingGenericXmaContentType: 129, loggingGenericXmaContentIdV2: 130
});

// Music sticker catalog categories (v2.9.98, VN
// research): ZK Zihad's VN Messenger screenshot
// (2026-12-21) shows the music-sticker creator with
// genre chips Opera / K-pop / Bolero / Vinahouse —
// app-side catalog categories, not wire ids. No public
// Messenger music-search doc_id exists for VN or any
// region (persisted-query ids rotate, mobile-only);
// native track ids still come from capture catalog /
// IG session / ZK_MUSIC_SEARCH_DOC_ID. These names are
// recorded so a future configured-doc search can pass
// the same category vocabulary the VN client shows.
const MUSIC_CATALOG_CATEGORIES = Object.freeze([
  { name: "opera", label: "Opera", source: "VN Messenger music-sticker creator screenshot 2026-12-21" },
  { name: "kpop", label: "K-pop", source: "VN Messenger music-sticker creator screenshot 2026-12-21" },
  { name: "bolero", label: "Bolero", source: "VN Messenger music-sticker creator screenshot 2026-12-21" },
  { name: "vinahouse", label: "Vinahouse", source: "VN Messenger music-sticker creator screenshot 2026-12-21" }
]);

function xmaPick(raw, keys) {
  for (const key of keys) {
    const value = raw && raw[key];
    if (value != null && String(value).trim() !== "") return value;
  }
  return null;
}

function xmaNum(raw, keys) {
  const value = xmaPick(raw, keys);
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Read server-XMA evidence fields from a history-shaped
 * attachment (snake_case Mercury, camelCase LS, or
 * typename forms). Returns null when the attachment
 * carries no XMA signal at all. Values are evidence for
 * logs/captures only — never sent back to Facebook.
 */
function readXmaFields(attachment) {
  if (!attachment || typeof attachment !== "object") return null;
  const a = attachment;
  const nested = a.xma && typeof a.xma === "object" ? a.xma : {};
  const src = { ...nested, ...a };
  const fields = {
    attachmentType: xmaNum(src, ["attachment_type", "attachmentType", "attach_type"]),
    xmaLayoutType: xmaNum(src, ["xma_layout_type", "xmaLayoutType", "layout_type", "layoutType"]),
    xmasTemplateType: xmaNum(src, ["xmas_template_type", "xmasTemplateType", "template_type", "templateType"]),
    titleText: xmaPick(src, ["title_text", "titleText", "title"]),
    subtitleText: xmaPick(src, ["subtitle_text", "subtitleText", "subtitle"]),
    playableUrl: xmaPick(src, ["playable_url", "playableUrl", "playable_audio_url", "playableAudioUrl"]),
    loggingContentType: xmaPick(src, [
      "logging_generic_xma_content_type", "loggingGenericXmaContentType",
      "loggingGenericXMAContentType", "xma_content_type", "content_type"
    ]),
    loggingContentId: xmaPick(src, [
      "logging_generic_xma_content_id_v2", "loggingGenericXmaContentIdV2",
      "loggingGenericXMAContentIDV2", "xma_content_id"
    ]),
    attachmentFbid: xmaPick(src, ["attachment_fbid", "attachmentFbid", "fbid", "id"])
  };
  const hasSignal =
    fields.attachmentType === ATTACHMENT_TYPE.XMA ||
    fields.xmaLayoutType != null ||
    fields.xmasTemplateType != null ||
    fields.loggingContentType != null ||
    /xma/i.test(String(a.type || a.__typename || a.typename || ""));
  if (!hasSignal) return null;
  for (const key of Object.keys(fields)) {
    if (fields[key] != null && typeof fields[key] !== "number")
      fields[key] = String(fields[key]).slice(0, 300);
  }
  return fields;
}

/** Native LS attempts, in order, as lsTask option bags. */
// v2.9.99: which IG id the XMA "audio" shapes carry.
// audio_asset_id is candidate #1 (IG Direct music
// notes consume it directly); audio_cluster_id is
// candidate #2. ZK_IG_XMA_ID_FIELD=cluster flips the
// choice after the one-capture proof, no code change.
function igXmaIdField(opts = {}) {
  const raw = String(opts.xmaIdField || process.env.ZK_IG_XMA_ID_FIELD || "asset").trim().toLowerCase();
  return raw === "cluster" ? "cluster" : "asset";
}

// v3.0.4: which reel-picker id the XMA shapes carry.
// display_id (= audio_asset_id) is candidate #1;
// song_id is candidate #2. ZK_FB_XMA_ID_FIELD=song
// flips the choice after the one-capture proof, no
// code change (mirror of ZK_IG_XMA_ID_FIELD).
function fbXmaIdField(opts = {}) {
  const raw = String(opts.fbXmaIdField || process.env.ZK_FB_XMA_ID_FIELD || "display").trim().toLowerCase();
  return raw === "song" ? "song" : "display";
}

function fbXmaIdOf(t, opts = {}) {
  if (t && t.displayId)
    return fbXmaIdField(opts) === "song" ? (t.fbSongId || t.displayId) : t.displayId;
  return (t && t.fbMusicId) || null;
}

function xmaAudioIdOf(t, opts = {}) {
  // Reel-picker tracks: the FB display/song flip owns
  // the audio-id choice (display_id IS the asset id).
  if (t && t.displayId) return fbXmaIdOf(t, opts);
  if (igXmaIdField(opts) === "cluster") return t.audioClusterId || t.audioAssetId || t.fbMusicId;
  return t.audioAssetId || t.fbMusicId;
}

function buildNativeMusicTasks(track, threadID, opts = {}) {
  const t = normalizeTrack(track, track && track.source) || {};
  // v2.9.32: try the media-content id before the
  // audio-asset id, sticker shape before media shape,
  // deduped when both ids collapse to one value.
  // v2.9.33: a catalog track was captured from a real
  // received sticker, so its faithful re-share is the
  // MEDIA shape (send_type 3 + attachment_fbids) first;
  // sticker shapes follow as fallbacks.
  const reshare = opts.reshare === true || t.source === "catalog";
  const shapes = reshare
    ? [
        { kind: "media", sendType: SEND_TYPE_MEDIA, idKind: "media" },
        { kind: "sticker", sendType: SEND_TYPE_STICKER, idKind: "media" },
        { kind: "sticker-audio", sendType: SEND_TYPE_STICKER, idKind: "audio" },
        { kind: "media-audio", sendType: SEND_TYPE_MEDIA, idKind: "audio" }
      ]
    : [
        { kind: "sticker", sendType: SEND_TYPE_STICKER, idKind: "media" },
        { kind: "sticker-audio", sendType: SEND_TYPE_STICKER, idKind: "audio" },
        { kind: "media", sendType: SEND_TYPE_MEDIA, idKind: "media" },
        { kind: "media-audio", sendType: SEND_TYPE_MEDIA, idKind: "audio" }
      ];
  const seen = new Set();
  const attempts = [];
  for (const { kind, sendType, idKind } of shapes) {
    const sendId = idKind === "audio"
      ? xmaAudioIdOf(t, opts)
      : sendType === SEND_TYPE_MEDIA
        ? (t.attachmentFbid || t.mediaContentFbid || fbXmaIdOf(t, opts))
        : (t.mediaContentFbid || fbXmaIdOf(t, opts));
    if (!sendId) continue;
    const key = `${sendType}:${sendId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const otid = generateOtid();
    const payload = buildMusicLsPayload(t, threadID, {
      sendType,
      otid,
      idKind,
      xmaIdField: opts.xmaIdField,
      fbXmaIdField: opts.fbXmaIdField,
      replyToMessage: opts.replyToMessage
    });
    attempts.push({
      kind,
      otid,
      lsTaskOpts: {
        // send_message_mqtt ack routing extracts the real
        // messageID, so a resolved task proves the server
        // created the message (a null extraction rejects).
        taskType: "send_message_mqtt",
        versionId: LS_SEND_VERSION_ID,
        tasks: [{
          label: LS_SEND_LABEL,
          payload: JSON.stringify(payload),
          queue_name: String(threadID),
          task_id: LS_SEND_TASK_ID,
          failure_count: null
        }]
      }
    });
  }
  return attempts;
}

async function searchMusicItunes(query, { limit = 5, fetchImpl, timeoutMs = ITUNES_TIMEOUT_MS } = {}) {
  const fetchFn = getMusicFetch(fetchImpl);
  if (!fetchFn) {
    const err = new Error("fetch is not available for iTunes music search");
    err.zkErrorClass = "network";
    throw err;
  }
  const url = `${ITUNES_URL}?${new URLSearchParams({
    term: String(query || ""),
    media: "music",
    entity: "song",
    limit: String(Math.min(Math.max(Number(limit) || 5, 1), 25))
  }).toString()}`;
  // v2.9.1: hard timeout — a hung iTunes request must never
  // leave _music silent (the command wraps this too, but the
  // abort also frees the socket).
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller && timeoutMs > 0
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  let res;
  try {
    res = await fetchFn(url, {
      headers: { "User-Agent": "ZKBot/2.8" },
      signal: controller ? controller.signal : undefined
    });
  } catch (err) {
    if (controller && controller.signal.aborted) {
      const timeoutErr = new Error(`iTunes music search timed out after ${timeoutMs}ms`);
      timeoutErr.zkErrorClass = "network";
      timeoutErr.code = "ZK_TIMEOUT";
      throw timeoutErr;
    }
    throw classifiedError(err);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res || !res.ok) {
    const err = new Error(`iTunes music search failed (HTTP ${res ? res.status : "no response"})`);
    err.zkErrorClass = res && res.status === 429 ? "rate-limit" : "network";
    if (err.zkErrorClass === "rate-limit") err.code = "RATE_LIMITED";
    err.statusCode = res ? res.status : null;
    throw err;
  }
  const data = typeof res.json === "function" ? await res.json() : res.json;
  const results = data && Array.isArray(data.results) ? data.results : [];
  return results.map((r) => normalizeTrack(r, "itunes")).filter(Boolean);
}

function extractFbTracks(parsed, limit) {
  const tracks = [];
  const seenKeys = new Set();
  const seenNodes = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || tracks.length >= limit) return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    if (!Array.isArray(node)) {
      // Relay edges wrap the asset in { node: {...} } — the
      // walk reaches the inner node on its own; a node counts
      // as a track when it carries a title plus an artist or
      // a Facebook music/audio id. v2.9.32: the title may
      // live in a nested audio_track (received-sticker shape).
      const nested = node.audio_track && typeof node.audio_track === "object" ? node.audio_track : {};
      const fbId = fbMusicIdOf(node) || (node.id != null ? String(node.id) : null);
      const title = firstString(node, ["title", "song_title", "track_title", "name"]) || firstString(nested, ["title"]);
      const artist = firstString(node, ["display_artist", "artist", "artist_name", "singer", "subtitle"]) || firstString(nested, ["display_artist", "artist"]);
      if (title && (artist || fbId)) {
        const track = normalizeTrack({ ...node, fbMusicId: fbId }, "facebook");
        if (track) {
          // v3.0.0: dedupe on BOTH the id key and the
          // title|artist key — a nested audio_track node
          // (no id of its own) must not double-count the
          // track its parent already yielded.
          const key = track.fbMusicId || `${track.title}|${track.artist}`;
          const titleKey = `${track.title}|${track.artist}`;
          if (!seenKeys.has(key) && !seenKeys.has(titleKey)) {
            seenKeys.add(key);
            seenKeys.add(titleKey);
            tracks.push(track);
          }
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.zkErrorClass = "network";
      err.code = "ZK_TIMEOUT";
      reject(err);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

// v2.9.32: FB catalog search strategies. No public
// Messenger music-search doc_id exists, so the search runs
// a persisted doc when one is configured, then bounded
// non-persisted query texts against the catalog fields the
// public asset shapes use (audio_asset_id /
// media_content_fbid / audio_track). Every strategy is
// logged with its outcome; the first with tracks wins.
const FB_TRACK_FIELDS =
  "id audio_asset_id audio_cluster_id music_canonical_id audio_id music_id media_content_fbid " +
  "title display_artist artist " +
  "duration_in_ms duration_ms cover_artwork_thumbnail_uri cover_artwork_uri cover_url " +
  "web_30s_preview_download_url preview_url download_url is_eligible_for_vinyl_sticker " +
  "audio_track { title display_artist web_30s_preview_download_url }";

// v3.0.1: doc_id candidates. ZK_MUSIC_SEARCH_DOC_ID may
// hold a comma-separated candidate list (a fresh capture
// plus the previous one while rotation settles);
// ZK_MUSIC_SEARCH_FRIENDLY_NAME is comma-parallel, a
// single name applying to every candidate.
function fbDocCandidates(deps = {}) {
  const docRaw = deps.musicSearchDocId || process.env.ZK_MUSIC_SEARCH_DOC_ID || "";
  const nameRaw = deps.musicSearchFriendlyName || process.env.ZK_MUSIC_SEARCH_FRIENDLY_NAME || "";
  const docs = String(docRaw).split(",").map((s) => s.trim()).filter(Boolean);
  const names = String(nameRaw).split(",").map((s) => s.trim()).filter(Boolean);
  return docs.map((docId, i) => ({
    docId,
    friendlyName: names[i] || names[0] || MUSIC_FRIENDLY_NAME
  }));
}

// v3.0.1: Comet variables for a captured music doc. The
// flat bag covers the spellings FB music/search docs
// declare (query/search_query/text/q/keyword, count/
// first, surface); the params shape covers Comet search
// docs that declare a single $params (JSON string).
// Extra variables are ignored by docs that do not
// declare them; a missing required one is the only
// failure mode, and the two shapes cover both families.
function fbMusicVariables(query, limit) {
  const q = String(query || "");
  const count = Math.min(Math.max(Number(limit) || 5, 1), 25);
  return {
    query: q, search_query: q, text: q, q, keyword: q,
    count, first: count,
    search_type: "MUSIC", type: "MUSIC", surface: "MESSENGER"
  };
}

function fbMusicParamsVariables(query, limit) {
  const q = String(query || "");
  const count = Math.min(Math.max(Number(limit) || 5, 1), 25);
  return {
    params: JSON.stringify({ query: q, search_type: "MUSIC", surface: "MESSENGER", count }),
    query: q, count
  };
}

function buildFbDocStrategies(query, limit, candidates) {
  const strategies = [];
  (candidates || []).forEach((candidate, i) => {
    const suffix = i === 0 ? "" : `-${i + 1}`;
    strategies.push({
      name: `doc${suffix}`,
      docId: String(candidate.docId),
      friendlyName: candidate.friendlyName || MUSIC_FRIENDLY_NAME,
      variables: fbMusicVariables(query, limit)
    });
    strategies.push({
      name: `doc${suffix}-params`,
      docId: String(candidate.docId),
      friendlyName: candidate.friendlyName || MUSIC_FRIENDLY_NAME,
      variables: fbMusicParamsVariables(query, limit)
    });
  });
  return strategies;
}

function buildFbSearchStrategies(query, limit, deps = {}) {
  const q = String(query || "");
  const count = Math.min(Math.max(Number(limit) || 5, 1), 25);
  const friendlyName = deps.musicSearchFriendlyName || process.env.ZK_MUSIC_SEARCH_FRIENDLY_NAME || MUSIC_FRIENDLY_NAME;
  const queryOverride = deps.musicSearchQuery || process.env.ZK_MUSIC_SEARCH_QUERY || "";
  // Extra variables are harmless when a field ignores
  // them, and the MUSIC-typed strategies below read
  // search_type / type from this same bag. v3.0.1 widens
  // the Comet spellings (q / keyword) and adds the
  // $params shape per doc candidate.
  const variables = fbMusicVariables(q, count);
  const strategies = [];
  // Env doc candidates ride the two variable shapes.
  const candidates = fbDocCandidates(deps);
  strategies.push(...buildFbDocStrategies(q, count, candidates));
  if (queryOverride) {
    strategies.push({ name: "env-query", docId: "", friendlyName, variables, query: String(queryOverride) });
    return strategies;
  }
  // v3.0.0: www /api/graphql/ is persisted-query only — a
  // raw query text is rejected with "Incorrect Query"
  // (live 2026-12-21: all six text strategies failed that
  // way, six wasted Facebook hits per music request on a
  // checkpoint-prone account). No public music-search
  // doc_id exists (doc_ids rotate and are captured from a
  // live session), so the text strategies are now a
  // discovery opt-in (ZK_MUSIC_FB_TEXT_QUERY=1) and the
  // default FB route is: configured doc_id, or skip.
  const textQueryEnabled = deps.musicFbTextQuery === true
    || String(process.env.ZK_MUSIC_FB_TEXT_QUERY || "") === "1";
  if (!textQueryEnabled)
    return strategies;
  strategies.push(
    {
      name: "music_search",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { music_search(query: $query, count: $count) { results { ${FB_TRACK_FIELDS} } } }`
    },
    {
      name: "viewer-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { viewer { music_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } } }`
    },
    {
      name: "audio-search",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { audio_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    },
    // v2.9.35 discovery round 2: the typed-search and
    // typeahead surfaces are the other places a catalog
    // search can hide in FB's schema. Each costs one
    // bounded request and its outcome (including any
    // "Did you mean" suggestion) is logged, so a live
    // run either finds tracks or names the real field.
    {
      name: "search-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { search(query: $query, search_type: MUSIC, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    },
    {
      name: "viewer-audio",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { viewer { audio_search(query: $query, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } } }`
    },
    {
      name: "typeahead-music",
      docId: "",
      friendlyName,
      variables,
      query: `query ${MUSIC_FRIENDLY_NAME}($query: String, $count: Int) { typeahead_search(query: $query, type: MUSIC, first: $count) { edges { node { ${FB_TRACK_FIELDS} } } } }`
    }
  );
  return strategies;
}

/**
 * v2.9.35: sanitized shape of a GraphQL response for the
 * zero-track log line — key paths and value kinds only,
 * never values (a response can carry session-shaped
 * strings). Turns "tracks=0" into "tracks=0
 * shape=data.music_search:null" so the next live run
 * shows what Facebook actually answered.
 */
function describeFbShape(parsed) {
  if (!parsed || typeof parsed !== "object") return "non-object";
  const parts = [];
  const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : typeof v);
  const walk = (node, path, depth) => {
    if (parts.length >= 10) return;
    if (depth > 0) parts.push(`${path}:${kindOf(node)}`);
    if (depth >= 2 || !node || typeof node !== "object" || Array.isArray(node)) return;
    for (const key of Object.keys(node).slice(0, 8)) {
      walk(node[key], path ? `${path}.${key}` : key, depth + 1);
      if (parts.length >= 10) return;
    }
  };
  walk(parsed, "", 0);
  return parts.join(",") || "empty";
}

function firstGraphqlError(parsed) {
  const errors = parsed && Array.isArray(parsed.errors) ? parsed.errors : [];
  const first = errors.find((e) => e && e.message);
  return first ? String(first.message).slice(0, 200) : "";
}

// ---------- Instagram catalog search (v2.9.35) ----------
//
// The documented Meta catalog wire (instagrapi
// search_music -> music/audio_global_search/;
// instagram-private-api MusicRepository -> music/search/;
// WIMN's measured chain POST music/search_v2 ->
// audio_global_search). Auth is an IG session, which a
// Facebook cookie cannot mint, so this runs only when
// ZK_IG_SESSIONID (or deps.igSessionId) is configured.
// Tracks normalize through the same asset fields the
// Messenger sticker carries (audio_asset_id,
// is_eligible_for_vinyl_sticker, cover/duration/preview),
// and the native LS send tries the audio-asset id.

// v3.0.0: parse a full IG cookie string ("sessionid=..;
// ds_user_id=..; csrftoken=..; mid=..; ig_did=..") from
// ZK_IG_COOKIES. Live 2026-12-21: sessionid-only auth got
// HTTP 403 ig=login_required from the datacenter IP — IG's
// private API increasingly wants the csrftoken + ds_user_id
// pair (and the X-CSRFToken header) alongside the session.
// Values are used for headers only, never logged.
//
// v3.0.8: ZK_IG_COOKIES also accepts what the operator can
// actually export from a phone browser — a Cookie Editor
// JSON export (array of {name, value, domain, ...}, often
// every domain mixed in one cookies.json) and a Netscape
// cookies.txt. JSON/Netscape entries filter to
// instagram.com domains, expired entries drop, and the
// survivors rebuild into one header string. Logs carry
// only the auth class + cookie count, never values.
function sanitizeIgCookieName(name) {
  const clean = String(name == null ? "" : name).trim().replace(/^["']|["']$/g, "");
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(clean) ? clean : "";
}

function sanitizeIgCookieValue(value) {
  let clean = String(value == null ? "" : value).trim();
  if (clean.length >= 2 && clean.startsWith('"') && clean.endsWith('"')) {
    clean = clean.slice(1, -1).trim();
  }
  // A cookie value must never break out of its header
  // slot: drop separators, control characters and
  // whitespace (no IG cookie value carries a space;
  // a space here means a paste separator leaked in).
  return clean.replace(/[;\s\u0000-\u001f\u007f]/g, "");
}

// Domain score for duplicate names: the apex domain wins
// over a subdomain copy, a subdomain copy wins over an
// entry with no domain at all.
function igCookieDomainScore(domain) {
  const host = String(domain == null ? "" : domain)
    .trim()
    .toLowerCase()
    .replace(/^#httponly_/, "")
    .replace(/^\./, "");
  if (!host) return 0;
  if (host === "instagram.com") return 2;
  if (host.endsWith(".instagram.com")) return 1;
  return -1; // some other site's cookie — filtered out
}

function igCookieExpired(expiry) {
  if (expiry == null || expiry === "") return false;
  let ms = NaN;
  if (typeof expiry === "number" || /^\d+(\.\d+)?$/.test(String(expiry).trim())) {
    const n = Number(expiry);
    if (Number.isFinite(n) && n > 0) ms = n > 1e12 ? n : n * 1000; // seconds or ms
  } else {
    ms = Date.parse(String(expiry));
  }
  return Number.isFinite(ms) && ms > 0 && ms <= Date.now();
}

function addIgCookie(out, scores, name, value, domain, expiry) {
  const key = sanitizeIgCookieName(name);
  const cleanValue = sanitizeIgCookieValue(value);
  if (!key || !cleanValue) return;
  const score = igCookieDomainScore(domain);
  if (score < 0) return;
  if (igCookieExpired(expiry)) return;
  if (scores[key] != null && score < scores[key]) return;
  scores[key] = score;
  out[key] = cleanValue;
}

function parseIgCookieJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    return null;
  }
  let entries = null;
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.cookies)) entries = parsed.cookies;
    else if (Array.isArray(parsed.data)) entries = parsed.data;
    else if (parsed.name != null || parsed.Name != null) entries = [parsed];
    else {
      // Plain name -> value map export.
      entries = Object.entries(parsed).map(([name, value]) => (
        value && typeof value === "object"
          ? { name, value: value.value, domain: value.domain }
          : { name, value }
      ));
    }
  }
  if (!entries) return null;
  const out = {};
  const scores = {};
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    addIgCookie(
      out,
      scores,
      entry.name != null ? entry.name : (entry.Name != null ? entry.Name : entry.key),
      entry.value != null ? entry.value : entry.Value,
      entry.domain != null ? entry.domain : (entry.Domain != null ? entry.Domain : (entry.host != null ? entry.host : entry.hostname)),
      entry.expirationDate != null ? entry.expirationDate : (entry.expires != null ? entry.expires : entry.expiry)
    );
  }
  return out;
}

function parseIgCookieNetscape(text) {
  const out = {};
  const scores = {};
  let matched = 0;
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#") && !/^#httponly_/i.test(line)) continue;
    const fields = line.replace(/^#httponly_/i, "").split("\t");
    const parts = fields.length >= 7 ? fields : line.replace(/^#httponly_/i, "").split(/\s+/);
    if (parts.length < 7) continue;
    const domain = parts[0];
    if (igCookieDomainScore(domain) < 0 && !/\./.test(domain)) continue;
    matched += 1;
    addIgCookie(out, scores, parts[5], parts.slice(6).join("\t"), domain, parts[4]);
  }
  return matched ? out : null;
}

function parseIgCookieHeader(text) {
  const out = {};
  const scores = {};
  let body = String(text || "").replace(/^\s*cookie\s*:/i, "").trim();
  // v3.0.10: tolerate imperfect pastes. A paste
  // wrapped in quotes, separated by commas, or
  // space-joined on one line (no semicolons) used to
  // collapse into ONE chunk — the first name won and
  // every later cookie was swallowed into its value
  // (count=3 with a corrupted sessionid, IG 403).
  // Strip one balanced quote wrap, split on
  // semicolons / commas / line breaks, then split
  // any surviving chunk on whitespace that precedes
  // another name= pair.
  if (body.length >= 2
    && ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))))
    body = body.slice(1, -1).trim();
  const nameEq = /[!#$%&'*+\-.^_`|~0-9A-Za-z]+=/g;
  for (const chunk of body.split(/[;,\r\n]+/)) {
    const pieces = (chunk.match(nameEq) || []).length > 1
      ? chunk.split(/\s+(?=[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/)
      : [chunk];
    for (const part of pieces) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      addIgCookie(out, scores, part.slice(0, eq), part.slice(eq + 1), "", null);
    }
  }
  return out;
}

function parseIgCookies(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return { cookies: {}, format: "none", count: 0 };
  if (text.startsWith("[") || text.startsWith("{")) {
    const cookies = parseIgCookieJson(text);
    if (cookies) return { cookies, format: "json", count: Object.keys(cookies).length };
  }
  const netscape = parseIgCookieNetscape(text);
  if (netscape) return { cookies: netscape, format: "netscape", count: Object.keys(netscape).length };
  const cookies = parseIgCookieHeader(text);
  return { cookies, format: "header", count: Object.keys(cookies).length };
}

function parseIgCookieString(raw) {
  return parseIgCookies(raw).cookies;
}

const IG_COOKIE_ORDER = ["sessionid", "ds_user_id", "csrftoken", "mid", "ig_did"];

function buildIgCookieHeader(cookies) {
  const source = cookies && typeof cookies === "object" ? cookies : {};
  const names = [
    ...IG_COOKIE_ORDER.filter((name) => source[name]),
    ...Object.keys(source).filter((name) => !IG_COOKIE_ORDER.includes(name))
  ];
  const parts = [];
  for (const name of names) {
    const key = sanitizeIgCookieName(name);
    const value = sanitizeIgCookieValue(source[name]);
    if (key && value) parts.push(`${key}=${value}`);
  }
  return parts.join("; ");
}

function igMusicConfig(deps = {}) {
  const parsed = parseIgCookies(deps.igCookies || process.env.ZK_IG_COOKIES || "");
  const cookies = parsed.cookies;
  const sessionId = String(deps.igSessionId || process.env.ZK_IG_SESSIONID || cookies.sessionid || "").trim();
  if (!sessionId) return null;
  let dsUserId = String(deps.igDsUserId || process.env.ZK_IG_DS_USER_ID || cookies.ds_user_id || "").trim();
  if (!dsUserId) {
    // An IG sessionid starts with the ds_user_id
    // ("<id>:<...>:<...>"), URL-encoded on the wire.
    try {
      const head = decodeURIComponent(sessionId).split(":")[0];
      if (/^\d+$/.test(head)) dsUserId = head;
    } catch (_) { /* malformed sessionid — auth will fail closed below */ }
  }
  const finalCookies = { ...cookies, sessionid: sessionId };
  if (dsUserId) finalCookies.ds_user_id = dsUserId;
  return {
    sessionId,
    dsUserId,
    csrfToken: String(cookies.csrftoken || "").trim(),
    mid: String(cookies.mid || "").trim(),
    igDid: String(cookies.ig_did || "").trim(),
    cookieSource: parsed.count > 0 ? "full-cookies" : "sessionid-only",
    cookieCount: parsed.count,
    cookieFormat: parsed.format,
    cookies: finalCookies,
    cookieHeader: buildIgCookieHeader(finalCookies),
    appId: String(deps.igAppId || process.env.ZK_IG_APP_ID || IG_DEFAULT_APP_ID),
    userAgent: String(deps.igUserAgent || process.env.ZK_IG_USER_AGENT || IG_DEFAULT_USER_AGENT)
  };
}

// v3.0.8: one log-safe auth summary (class + count +
// format — never a cookie value).
function igAuthSummary(cfg) {
  if (!cfg) return "auth=none count=0";
  return `auth=${cfg.cookieSource} count=${cfg.cookieCount || 0} format=${cfg.cookieFormat || "none"}`;
}

// v3.0.0: classify an IG failure body into a challenge type
// for the log line (types only — never values):
// login_required | challenge_required | checkpoint |
// feedback_required | rate_limited | unknown.
function igChallengeType(parsed, status) {
  const message = String((parsed && (parsed.message || parsed.error)) || "");
  const errorType = String((parsed && parsed.error_type) || "");
  const blob = `${message} ${errorType}`.toLowerCase();
  if (blob.includes("login_required")) return "login_required";
  if (blob.includes("challenge")) return "challenge_required";
  if (blob.includes("checkpoint")) return "checkpoint";
  if (blob.includes("feedback")) return "feedback_required";
  if (status === 429 || blob.includes("rate")) return "rate_limited";
  return "unknown";
}

function igUuid() {
  try {
    return require("node:crypto").randomUUID();
  } catch (_) {
    return `zk-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

function buildIgAuthHeaders(cfg) {
  // instagrapi's login_by_sessionid identity: a Bearer
  // IGT:2 token whose payload is base64 JSON of
  // {ds_user_id, sessionid, should_use_header_over_cookies}.
  const payload = Buffer.from(JSON.stringify({
    ds_user_id: cfg.dsUserId,
    sessionid: cfg.sessionId,
    should_use_header_over_cookies: true
  }), "utf8").toString("base64");
  const deviceId = igUuid();
  // v3.0.0: full cookie set when ZK_IG_COOKIES provided one
  // (ds_user_id + csrftoken + mid + ig_did ride along, and
  // csrftoken is mirrored into X-CSRFToken). Falls back to
  // the sessionid-only pair when only ZK_IG_SESSIONID is set.
  // v3.0.8: the whole parsed IG set rides (datr, rur, ps_l,
  // ...) — the header igMusicConfig rebuilt from the
  // header/JSON/Netscape export.
  const cookieParts = cfg.cookieHeader
    ? [cfg.cookieHeader]
    : [`sessionid=${cfg.sessionId}`];
  if (!cfg.cookieHeader) {
    if (cfg.dsUserId) cookieParts.push(`ds_user_id=${cfg.dsUserId}`);
    if (cfg.csrfToken) cookieParts.push(`csrftoken=${cfg.csrfToken}`);
    if (cfg.mid) cookieParts.push(`mid=${cfg.mid}`);
    if (cfg.igDid) cookieParts.push(`ig_did=${cfg.igDid}`);
  }
  const headers = {
    Authorization: `Bearer IGT:2:${payload}`,
    "X-IG-App-ID": cfg.appId,
    "X-IG-Device-ID": deviceId,
    "X-IG-Android-ID": `android-${deviceId.replace(/-/g, "").slice(0, 16)}`,
    "X-IG-Connection-Type": "WIFI",
    "Accept-Language": "en-US",
    "User-Agent": cfg.userAgent,
    Cookie: cookieParts.join("; ")
  };
  if (cfg.csrfToken) headers["X-CSRFToken"] = cfg.csrfToken;
  return headers;
}

function extractIgTracks(parsed, limit) {
  const tracks = [];
  const seen = new Set();
  const seenNodes = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || tracks.length >= limit) return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    if (!Array.isArray(node)) {
      // IG wraps hits as { track: {...} } or
      // { audio: {...} }; the walk reaches the inner
      // object on its own. A catalog track must carry
      // an audio_asset_id — that id is the whole point
      // of this strategy.
      const assetId = audioAssetIdOf(node);
      const title = firstString(node, ["title", "track_title", "name"]);
      if (assetId && title && !seen.has(assetId)) {
        const track = normalizeTrack(node, "instagram");
        if (track) {
          seen.add(assetId);
          tracks.push(track);
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
}

function igEndpointPlans(query) {
  const q = String(query || "");
  const searchSessionId = igUuid();
  const browseSessionId = igUuid();
  return [
    {
      name: "music/search",
      method: "GET",
      url: `${IG_API_BASE}/music/search/?${new URLSearchParams({
        query: q,
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId
      }).toString()}`,
      body: null
    },
    {
      name: "music/audio_global_search",
      method: "POST",
      url: `${IG_API_BASE}/music/audio_global_search/`,
      body: {
        query: q,
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId,
        serp_session_id: igUuid()
      }
    },
    {
      name: "music/search_v2",
      method: "POST",
      url: `${IG_API_BASE}/music/search_v2/`,
      body: {
        query: q,
        product: "music_in_feed",
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId
      }
    },
    {
      // v2.9.99: WIMN's measured chain ends with the
      // keyword/typeahead step; kept last so the three
      // proven-shape plans run first.
      name: "music/keyword_search",
      method: "GET",
      url: `${IG_API_BASE}/music/keyword_search/?${new URLSearchParams({
        query: q,
        search_session_id: searchSessionId,
        browse_session_id: browseSessionId
      }).toString()}`,
      body: null
    }
  ];
}

// v2.9.99 IG catalog pacing (US-route research): IG
// throttles the private music surface with bare 429s
// and no reset time, so results cache 6h and a 429
// parks the route 10 minutes (stale cache still
// serves). State is module-level: one IG session per
// process by design.
const IG_CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const IG_PARK_MS = 10 * 60 * 1000;
// v3.0.0: auth-class refusals (login_required / challenge /
// checkpoint) park longer — the session needs the operator,
// not more requests.
const IG_AUTH_PARK_MS = 30 * 60 * 1000;
const igCatalogState = { cache: new Map(), parkedUntil: 0 };

function igCacheKey(query, limit) {
  return `${String(query || "").trim().toLowerCase()}|${limit}`;
}

async function searchMusicInstagram(query, { limit = 5, fetchImpl, deps = {}, log } = {}) {
  const cfg = igMusicConfig(deps);
  if (!cfg) return null; // not configured — caller skips silently
  const mlog = typeof log === "function" ? log : (() => {});
  const now = typeof deps.igNow === "function" ? deps.igNow() : Date.now();
  const cacheKey = igCacheKey(query, limit);
  const cached = igCatalogState.cache.get(cacheKey);
  if (cached && now - cached.at < IG_CATALOG_CACHE_TTL_MS) {
    mlog(`ig-search cache=hit tracks=${cached.tracks.length}`);
    return cached.tracks;
  }
  if (now < igCatalogState.parkedUntil) {
    mlog(`ig-search parked reason=rate-limit retryInMs=${igCatalogState.parkedUntil - now}`);
    return cached ? cached.tracks : [];
  }
  const fetchFn = getMusicFetch(fetchImpl);
  if (!fetchFn) {
    mlog("ig-search skipped reason=no-fetch");
    return [];
  }
  let headers = buildIgAuthHeaders(cfg);
  // v3.0.8: name the auth class + cookie count once per
  // search (full-cookies vs sessionid-only is the first
  // thing a login_required diagnosis needs).
  mlog(`ig-search ${igAuthSummary(cfg)}`);
  let iosUaTried = false;
  const budgetMs = Number(deps.igSearchBudgetMs) > 0 ? Number(deps.igSearchBudgetMs) : IG_SEARCH_BUDGET_MS;
  const startedAt = Date.now();
  uaChain: for (;;) {
  for (const plan of igEndpointPlans(query)) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      mlog(`ig-search budget exhausted after ${budgetMs}ms`);
      break;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.min(IG_ENDPOINT_TIMEOUT_MS, remaining))
      : null;
    try {
      const init = { method: plan.method, headers: { ...headers }, signal: controller ? controller.signal : undefined };
      if (plan.body) {
        init.headers["Content-Type"] = "application/x-www-form-urlencoded";
        init.body = new URLSearchParams(plan.body).toString();
      }
      const res = await fetchFn(plan.url, init);
      const text = res && typeof res.text === "function" ? await res.text() : "";
      let parsed = null;
      try {
        parsed = JSON.parse(String(text || "").replace(/^for \(;;\);/, ""));
      } catch (_) { /* handled below as non-JSON */ }
      if (!res || !res.ok || !parsed) {
        const status = res ? res.status : "no-response";
        const igMessage = parsed ? String(parsed.message || parsed.error || "") : "";
        // v3.0.0: log http status + challenge type (never
        // values) so a 403 reads as login_required vs
        // challenge vs checkpoint at a glance.
        const challenge = igChallengeType(parsed, res ? res.status : 0);
        mlog(`ig-search endpoint=${plan.name} FAIL http=${status} challenge=${challenge}${igMessage ? ` ig=${igMessage.slice(0, 60)}` : ""} ${igAuthSummary(cfg)}`);
        if (res && res.status === 429) {
          // v2.9.99: park the IG route — bare 429s carry
          // no reset time, retrying only extends the ban.
          igCatalogState.parkedUntil = now + IG_PARK_MS;
          mlog(`ig-search parked ms=${IG_PARK_MS}`);
          break;
        }
        if (challenge === "login_required" || challenge === "challenge_required" || challenge === "checkpoint") {
          // v3.0.0 mobile UA chain: one retry of the whole
          // endpoint chain under the iOS identity before
          // giving up (IG scores app identities separately).
          if (!iosUaTried) {
            iosUaTried = true;
            headers = buildIgAuthHeaders({ ...cfg, userAgent: IG_IOS_USER_AGENT });
            mlog(`ig-search ua-chain retry ua=ios reason=${challenge}`);
            continue uaChain;
          }
          // Auth-class refusal on both identities — every
          // endpoint would say the same, and retrying from
          // a datacenter IP only deepens IG's suspicion.
          // Park 30 min; stale cache still serves.
          igCatalogState.parkedUntil = now + IG_AUTH_PARK_MS;
          mlog(`ig-search parked ms=${IG_AUTH_PARK_MS} reason=${challenge}`);
          break uaChain;
        }
        continue;
      }
      if (parsed.message === "login_required" || parsed.error_type === "login_required") {
        mlog(`ig-search endpoint=${plan.name} FAIL http=${res.status} challenge=login_required ${igAuthSummary(cfg)} (ZK_IG_SESSIONID/ZK_IG_COOKIES stale?)`);
        if (!iosUaTried) {
          iosUaTried = true;
          headers = buildIgAuthHeaders({ ...cfg, userAgent: IG_IOS_USER_AGENT });
          mlog("ig-search ua-chain retry ua=ios reason=login_required");
          continue uaChain;
        }
        igCatalogState.parkedUntil = now + IG_AUTH_PARK_MS;
        mlog(`ig-search parked ms=${IG_AUTH_PARK_MS} reason=login_required`);
        break uaChain;
      }
      const tracks = extractIgTracks(parsed, limit);
      mlog(`ig-search endpoint=${plan.name} tracks=${tracks.length}`);
      if (tracks.length) {
        igCatalogState.cache.set(cacheKey, { at: now, tracks });
        return tracks;
      }
    } catch (err) {
      const timedOut = controller && controller.signal.aborted;
      mlog(`ig-search endpoint=${plan.name} FAIL reason=${timedOut ? "timeout" : errorText(err).slice(0, 80)}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  break uaChain; // endpoint chain exhausted without an auth-class retry
  }
  return [];
}

// ---------- EAAD token catalog search (v3.0.2) ----------
//
// ZK Zihad's route: a Facebook first-party user token
// (EAAD/EAA family, ZK_FB_ACCESS_TOKEN) calls Meta's
// documented audio edge — GET /ig_audio on Graph —
// which returns licensed-catalog tracks carrying
// audio_id, the audio asset FBID (the same id family
// a Messenger music XMA carries as audio_asset_id).
// Tried FIRST among native-id sources; every failure
// falls through to the FB doc / IG / iTunes routes.
// The token rides an Authorization header only —
// never a URL, never a log line (error text is
// scrubbed of the token substring before logging).

const EAAD_GRAPH_BASE = "https://graph.facebook.com";
const EAAD_SEARCH_BUDGET_MS = 1200;
const EAAD_ENDPOINT_TIMEOUT_MS = 700;
const EAAD_CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const EAAD_AUTH_PARK_MS = 30 * 60 * 1000;
const EAAD_RATE_PARK_MS = 10 * 60 * 1000;
const EAAD_IG_USER_TTL_MS = 24 * 60 * 60 * 1000;
const EAAD_IG_USER_NONE_TTL_MS = 30 * 60 * 1000;
const eaadState = {
  cache: new Map(),
  parkedUntil: 0,
  igUserId: "",
  igUserIdAt: 0,
  igUserVia: ""
};

function eaadConfig(deps = {}) {
  const token = String(deps.fbAccessToken || process.env.ZK_FB_ACCESS_TOKEN || "").trim();
  if (!token) return null;
  return {
    token,
    graphVersion: String(deps.fbGraphVersion || process.env.ZK_FB_GRAPH_VERSION || "v22.0").trim() || "v22.0",
    igUserId: String(deps.igUserId || process.env.ZK_IG_USER_ID || "").trim(),
    // Log-safe family label only (prefix class, never the value).
    tokenKind: /^EAAD/i.test(token) ? "eaad" : /^EAA/i.test(token) ? "eaa" : "other"
  };
}

// Classify a Graph error payload for the log line:
// token-expired (190) | rate-limit (32/613/17/341/429)
// | permission (10/200/3) | server (5xx) | unknown.
function eaadErrorClass(parsed, status) {
  const err = parsed && parsed.error && typeof parsed.error === "object" ? parsed.error : {};
  const code = Number(err.code || 0);
  if (code === 190) return "token-expired";
  if (status === 429 || code === 32 || code === 613 || code === 17 || code === 341) return "rate-limit";
  if (code === 10 || code === 200 || code === 3) return "permission";
  if (status >= 500) return "server";
  return "unknown";
}

function eaadSafeText(text, token) {
  let out = String(text || "");
  if (token) out = out.split(token).join("<redacted>");
  return out.slice(0, 160);
}

async function eaadFetchJson(cfg, fetchFn, url, { method = "GET", body = null, timeoutMs = EAAD_ENDPOINT_TIMEOUT_MS } = {}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof timer.unref === "function") timer.unref();
  try {
    const init = {
      method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/json",
        "User-Agent": "ZKBot/3.0 (FCA ZK music)"
      },
      signal: controller ? controller.signal : undefined
    };
    if (body) {
      init.headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = body;
    }
    const res = await fetchFn(url, init);
    const text = res && typeof res.text === "function" ? await res.text() : "";
    let parsed = null;
    try {
      parsed = JSON.parse(String(text || "").replace(/^for \(;;\);/, ""));
    } catch (_) { /* non-JSON handled by caller */ }
    return { status: res ? res.status : 0, ok: Boolean(res && res.ok), parsed, timedOut: false };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      parsed: null,
      timedOut: Boolean(controller && controller.signal.aborted),
      error: err
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Resolve the Instagram user id /ig_audio requires:
// env ZK_IG_USER_ID first, then the token's linked
// IG account via /me/accounts. Cached (24h resolved,
// 30min for a none verdict). Returns { id, via }.
async function resolveEaadIgUserId(cfg, fetchFn, mlog, now) {
  if (cfg.igUserId) return { id: cfg.igUserId, via: "env" };
  const age = now - eaadState.igUserIdAt;
  if (eaadState.igUserId && age < EAAD_IG_USER_TTL_MS)
    return { id: eaadState.igUserId, via: "cache" };
  if (!eaadState.igUserId && eaadState.igUserIdAt && age < EAAD_IG_USER_NONE_TTL_MS)
    return { id: "", via: "none-cache" };
  const url = `${EAAD_GRAPH_BASE}/${cfg.graphVersion}/me/accounts?${new URLSearchParams({
    fields: "instagram_business_account{id},connected_instagram_account{id}",
    limit: "25"
  }).toString()}`;
  const { status, parsed } = await eaadFetchJson(cfg, fetchFn, url, {});
  let found = "";
  const rows = parsed && Array.isArray(parsed.data) ? parsed.data : [];
  for (const row of rows) {
    const ig = (row && (row.instagram_business_account || row.connected_instagram_account)) || {};
    if (ig.id) { found = String(ig.id); break; }
  }
  eaadState.igUserId = found;
  eaadState.igUserIdAt = now;
  eaadState.igUserVia = found ? "me-accounts" : "none";
  mlog(`eaad-search ig-user=${found ? "resolved" : "none"} http=${status}${found ? " via=me-accounts" : " (link an IG professional account to a Page, or set ZK_IG_USER_ID)"}`);
  return { id: found, via: eaadState.igUserVia };
}

function extractEaadTracks(parsed, limit) {
  const tracks = [];
  const seen = new Set();
  const seenNodes = new WeakSet();
  (function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 10 || tracks.length >= limit) return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    if (!Array.isArray(node)) {
      // /ig_audio music rows carry audio_id (the asset
      // FBID) + title/display_artist; mobile-GraphQL
      // rows carry audio_asset_id. Either id qualifies
      // — it is the whole point of this route.
      const assetId = audioAssetIdOf(node);
      const title = firstString(node, ["title", "track_title", "name"]);
      const artist = firstString(node, ["display_artist", "artist", "artist_name", "subtitle"]);
      if (assetId && (title || artist) && !seen.has(assetId)) {
        const track = normalizeTrack(node, "eaad");
        if (track) {
          seen.add(assetId);
          tracks.push(track);
        }
      }
    }
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) walk(child, depth + 1);
  })(parsed, 0);
  return tracks.slice(0, limit);
}

async function searchMusicEaad(query, { limit = 5, fetchImpl, deps = {}, log } = {}) {
  const cfg = eaadConfig(deps);
  if (!cfg) return null; // not configured — caller skips silently
  const mlog = typeof log === "function" ? log : (() => {});
  const now = typeof deps.eaadNow === "function" ? deps.eaadNow() : Date.now();
  const cacheKey = igCacheKey(query, limit);
  const cached = eaadState.cache.get(cacheKey);
  if (cached && now - cached.at < EAAD_CATALOG_CACHE_TTL_MS) {
    mlog(`eaad-search cache=hit tracks=${cached.tracks.length}`);
    return cached.tracks;
  }
  if (now < eaadState.parkedUntil) {
    mlog(`eaad-search parked retryInMs=${eaadState.parkedUntil - now}`);
    return cached ? cached.tracks : [];
  }
  const fetchFn = getMusicFetch(fetchImpl);
  if (!fetchFn) {
    mlog("eaad-search skipped reason=no-fetch");
    return [];
  }
  const budgetMs = Number(deps.eaadSearchBudgetMs) > 0 ? Number(deps.eaadSearchBudgetMs) : EAAD_SEARCH_BUDGET_MS;
  const startedAt = Date.now();
  const remaining = () => budgetMs - (Date.now() - startedAt);

  // Plan 1: documented Graph audio edge. audio_id in
  // the response is the asset FBID the XMA send tries
  // as audio_asset_id (candidate until live proof).
  if (remaining() > 0) {
    const igUser = await resolveEaadIgUserId(cfg, fetchFn, mlog, now);
    const params = new URLSearchParams({ audio_type: "music", search_query: String(query || "") });
    if (igUser.id) params.set("user_id", igUser.id);
    const url = `${EAAD_GRAPH_BASE}/${cfg.graphVersion}/ig_audio?${params.toString()}`;
    const { status, ok, parsed, timedOut } = await eaadFetchJson(cfg, fetchFn, url, {
      timeoutMs: Math.min(EAAD_ENDPOINT_TIMEOUT_MS, Math.max(remaining(), 1))
    });
    if (ok && parsed && !parsed.error) {
      const tracks = extractEaadTracks(parsed, limit);
      mlog(`eaad-search endpoint=ig_audio tracks=${tracks.length} token=${cfg.tokenKind} ig-user=${igUser.via}`);
      if (tracks.length) {
        eaadState.cache.set(cacheKey, { at: now, tracks });
        return tracks;
      }
    } else {
      const cls = timedOut ? "timeout" : eaadErrorClass(parsed, status);
      const code = parsed && parsed.error ? Number(parsed.error.code || 0) : 0;
      const reason = eaadSafeText(parsed && parsed.error ? parsed.error.message : "", cfg.token);
      mlog(`eaad-search endpoint=ig_audio FAIL http=${status} code=${code || "-"} reason=${cls}${reason ? ` detail=${reason}` : ""}`);
      if (cls === "token-expired") {
        eaadState.parkedUntil = now + EAAD_AUTH_PARK_MS;
        mlog(`eaad-search parked ms=${EAAD_AUTH_PARK_MS} reason=token-expired (regenerate ZK_FB_ACCESS_TOKEN)`);
        return cached ? cached.tracks : [];
      }
      if (cls === "rate-limit") {
        eaadState.parkedUntil = now + EAAD_RATE_PARK_MS;
        mlog(`eaad-search parked ms=${EAAD_RATE_PARK_MS} reason=rate-limit`);
        return cached ? cached.tracks : [];
      }
      // permission/server/unknown: one more shot below.
    }
  }

  // Plan 2: mobile GraphQL with the first-party token
  // + a configured music doc_id. A
  // first-party token may pass where the cookie
  // session was rejected; still doc_id-bound.
  const candidates = fbDocCandidates(deps);
  if (candidates.length && remaining() > 0) {
    const candidate = candidates[0];
    const body = new URLSearchParams({
      doc_id: String(candidate.docId),
      fb_api_req_friendly_name: candidate.friendlyName || MUSIC_FRIENDLY_NAME,
      variables: JSON.stringify(fbMusicVariables(query, limit)),
      server_timestamps: "true"
    }).toString();
    const { status, ok, parsed, timedOut } = await eaadFetchJson(cfg, fetchFn, `${EAAD_GRAPH_BASE}/graphql`, {
      method: "POST",
      body,
      timeoutMs: Math.min(EAAD_ENDPOINT_TIMEOUT_MS, Math.max(remaining(), 1))
    });
    if (ok && parsed && !parsed.error && !firstGraphqlError(parsed)) {
      const tracks = extractEaadTracks(parsed, limit);
      mlog(`eaad-search endpoint=graphql-doc tracks=${tracks.length} token=${cfg.tokenKind}`);
      if (tracks.length) {
        eaadState.cache.set(cacheKey, { at: now, tracks });
        return tracks;
      }
    } else {
      const cls = timedOut ? "timeout" : eaadErrorClass(parsed, status);
      const gqlError = eaadSafeText(firstGraphqlError(parsed), cfg.token);
      mlog(`eaad-search endpoint=graphql-doc FAIL http=${status} reason=${cls}${gqlError ? ` detail=${gqlError}` : ""}`);
      if (cls === "token-expired") {
        eaadState.parkedUntil = now + EAAD_AUTH_PARK_MS;
        mlog(`eaad-search parked ms=${EAAD_AUTH_PARK_MS} reason=token-expired (regenerate ZK_FB_ACCESS_TOKEN)`);
      } else if (cls === "rate-limit") {
        eaadState.parkedUntil = now + EAAD_RATE_PARK_MS;
        mlog(`eaad-search parked ms=${EAAD_RATE_PARK_MS} reason=rate-limit`);
      }
    }
  }
  return cached ? cached.tracks : [];
}

// ---------- FB picker music search (v3.0.4, v3.0.5) ----------
//
// Harvested from FB web JS (btarchive rev 1051761901,
// verified snippets 2026-12-21). display_id is the
// audio asset id (XMA candidate #1), song_id
// candidate #2 (ZK_FB_XMA_ID_FIELD flip). Runs FIRST
// among built-in native routes (before EAAD/IG); an
// env ZK_MUSIC_SEARCH_DOC_ID capture still outranks
// it. Doc ids rotate per web rev — env overrides
// absorb rotation without code.
//
// v3.0.5 (live 2026-12-21: the CREATOR_STUDIO reel
// params answered a container with tracks=0 for a
// bot account): route order is now
//   1) MW inbox music-note typeahead (Messenger's
//      own picker — harvested variables
//      { params: { first, search_text },
//        product: "FB_NOTES" } on
//      xfb_music_picker_connection_container),
//   2) reel docs with the harvested CREATOR_STUDIO
//      params,
//   3) reel docs with FB_LASSO_BLUE +
//      music_picker_mode PRE_CAPTURE params,
//   4) ReelsComposerMusicLibraryContainerSearchQuery
//      (harvested entrypoint variables, FB endpoint).
// Every route logs its tracks count + first error
// class; the whole FB picker budget is ~2.5s and
// every miss falls through to EAAD/IG/iTunes audio.

const MW_MUSIC_DOC = Object.freeze({
  name: "mw-typeahead",
  docId: "24439058322365411",
  friendlyName: "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery",
  envName: "ZK_MUSIC_MW_DOC_ID"
});
// v3.0.10 (live 2026-12-21 17:16: mw-messenger and
// mw-music_notes FAIL noncoercible_variable_value —
// "MESSENGER" and "MUSIC_NOTES" are not values of the
// harvested AudioLibraryProduct enum, so those two
// attempts could never coerce; mw-fb_notes answered
// tracks=0, the music-NOTES catalog, not the sticker
// catalog _music needs). The enum's Messenger sticker
// products now lead: MSGR_DIRECT_MUSIC_STICKER is the
// product Messenger's own music XMA playback resolves
// song_ids under (harvested msgr_music_song_container
// call), then the mixtape-hub sticker product, then
// the harvested web defaults FB_NOTES / MSGR_NOTES /
// FB_LASSO_BLUE. Every value below exists in the
// harvested AudioLibraryProduct enum.
const MW_MUSIC_PRODUCTS = Object.freeze([
  "MSGR_DIRECT_MUSIC_STICKER",
  "FB_MUSIC_STICKER_MSGR_SEND_MIXTAPE_CONNECTION_HUB",
  "FB_NOTES",
  "MSGR_NOTES",
  "FB_LASSO_BLUE"
]);
// v3.0.10: FB web stories music selector (harvested
// StoriesCreateMusicSelectorMainPageQuery, doc
// 23943555345255534) — the search push page calls it
// with { params: { first: 20, search_text },
// product: "FB_CAMERA" } on the same
// xfb_music_picker_connection_container. Its
// AudioAsset items carry id + title/display_artist
// { text } (no song_id), parsed by extractMwTracks.
const STORIES_MUSIC_DOC = Object.freeze({
  name: "stories",
  docId: "23943555345255534",
  friendlyName: "StoriesCreateMusicSelectorMainPageQuery",
  envName: "ZK_MUSIC_STORIES_DOC_ID"
});

const REEL_MUSIC_DOCS = Object.freeze([
  {
    name: "fb-reel",
    docId: "28390145833987158",
    friendlyName: "ReelComposerAudioSearchResultsContainerFBQuery",
    container: "fb_music_picker_container",
    envName: "ZK_MUSIC_REEL_FB_DOC_ID"
  },
  {
    name: "reel",
    docId: "29428851906717346",
    friendlyName: "ReelComposerAudioSearchResultsContainerQuery",
    container: "music_picker_container",
    envName: "ZK_MUSIC_REEL_DOC_ID"
  }
]);
const REEL_LIBRARY_DOC = Object.freeze({
  name: "reel-library",
  docId: "28724710223787312",
  friendlyName: "ReelsComposerMusicLibraryContainerSearchQuery",
  envName: "ZK_MUSIC_REEL_LIBRARY_DOC_ID"
});
// v3.0.6: picker budget ~4s, per-route cap 1800ms
// (FB_NOTES leads; live MW answers outlived 600ms).
//
// v3.0.10 (live 2026-12-21 17:16: 9 routes, every
// catalog route tracks=0, two MW products FAIL
// noncoercible_variable_value, fb-reel-lasso FAIL
// field_exception): root causes were (1) MW products
// "MESSENGER"/"MUSIC_NOTES" are not AudioLibrary
// Product enum values — replaced with the harvested
// Messenger sticker products (MSGR_DIRECT_MUSIC_
// STICKER leads; FB_NOTES is the notes catalog, not
// the sticker catalog); (2) the lasso params mixed
// the creator actor + cpx caller with PRE_CAPTURE —
// now the harvested dashboard literal shape; (3) the
// plain reel doc carried caller_id its web call
// omits; (4) zero-track shape logging stopped at
// depth 2 and could not separate empty items from
// parser drops — describePickerShape now names
// items counts + first-item keys, and the parsers
// tolerate connection/results nestings, the library
// track alias, and Stories-shaped AudioAsset ids.
// The Stories music selector (FB_CAMERA) joins as a
// route between MW and reel. Live proof after a
// deploy: fb-picker-search route=mw-msgr_direct_
// music_sticker tracks=N (or stories/reel), then
// search done source=facebook, then native send
// verify=visible with the sticker rendering.
const REEL_SEARCH_BUDGET_MS = 4000;
const PICKER_ROUTE_TIMEOUT_MS = 1800;

function reelMusicDocs(deps = {}) {
  return REEL_MUSIC_DOCS.map((doc) => ({
    ...doc,
    docId: String(
      (doc.name === "fb-reel" ? deps.reelFbDocId : deps.reelDocId)
      || process.env[doc.envName]
      || doc.docId
    )
  }));
}

function mwMusicDoc(deps = {}) {
  return {
    ...MW_MUSIC_DOC,
    docId: String(deps.mwDocId || process.env[MW_MUSIC_DOC.envName] || MW_MUSIC_DOC.docId)
  };
}

function storiesMusicDoc(deps = {}) {
  return {
    ...STORIES_MUSIC_DOC,
    docId: String(deps.storiesDocId || process.env[STORIES_MUSIC_DOC.envName] || STORIES_MUSIC_DOC.docId)
  };
}

function reelLibraryDoc(deps = {}) {
  return {
    ...REEL_LIBRARY_DOC,
    docId: String(deps.reelLibraryDocId || process.env[REEL_LIBRARY_DOC.envName] || REEL_LIBRARY_DOC.docId)
  };
}

/**
 * Harvested $params variables for the reel audio
 * picker. creation_tools_actor_id is the bot/viewer
 * UID; browse_session_id is a fresh random id per
 * search (the web picker mints one per session).
 * v3.0.5: opts.variant "lasso" swaps in the
 * FB_LASSO_BLUE + PRE_CAPTURE params (the live
 * CREATOR_STUDIO params returned tracks=0).
 */
function buildReelMusicVariables(query, limit, opts = {}) {
  void limit; // harvested shape pages 20; extract slices
  if (opts.variant === "lasso") {
    // v3.0.10: the harvested FB_LASSO_BLUE call is the
    // professional-dashboard literal { caller_id:
    // "www_professional_dashboard", music_picker_mode:
    // "PRE_CAPTURE", product: "FB_LASSO_BLUE" } — no
    // creation_tools_actor_id. The v3.0.5 lasso params
    // (creator actor + cpx caller + PRE_CAPTURE)
    // field_exception'd on the FB doc live, so the
    // lasso variant now rides the dashboard shape.
    return {
      params: {
        first: 20,
        product: "FB_LASSO_BLUE",
        music_picker_mode: "PRE_CAPTURE",
        search_text: String(query || ""),
        browse_session_id: String(opts.browseSessionId || igUuid()),
        caller_id: "www_professional_dashboard"
      }
    };
  }
  const params = {
    first: 20,
    creation_tools_actor_id: String(opts.actorId || ""),
    product: "CREATOR_STUDIO",
    search_text: String(query || ""),
    browse_session_id: String(opts.browseSessionId || igUuid())
  };
  // v3.0.10: caller_id rides only the FB-endpoint
  // params (harvested fbParams vs params split — the
  // plain doc's web call sends no caller_id). Callers
  // pass callerId: null for the plain doc.
  const callerId = opts.callerId === undefined ? "www_cpx_reel_composer" : opts.callerId;
  if (callerId) params.caller_id = String(callerId);
  return { params };
}

/**
 * Harvested MW typeahead variables (btarchive call
 * site): { params: { first, search_text }, product }
 * — product feeds the audio_library_product argument.
 */
function buildMwMusicVariables(query, limit, opts = {}) {
  void limit; // harvested data source pages 20 (limit:20)
  return {
    params: {
      first: 20,
      search_text: String(query || "")
    },
    product: String(opts.product || MW_MUSIC_PRODUCTS[0])
  };
}

/**
 * Harvested Stories music-selector search variables
 * (StoriesCreateMusicSelectorSearchBar push page):
 * { params: { first: 20, search_text }, product:
 * "FB_CAMERA" }.
 */
function buildStoriesMusicVariables(query, limit, opts = {}) {
  void limit;
  return {
    params: {
      first: 20,
      search_text: String(query || "")
    },
    product: String(opts.product || "FB_CAMERA")
  };
}

/**
 * Harvested ReelsComposerMusicLibrary entrypoint
 * variables: fbParams carries the FB-endpoint search
 * (product FB_REELS_COMET), params the plain one.
 */
function buildReelLibraryVariables(query, limit, opts = {}) {
  void limit; // harvested entrypoint defaults first:10
  const first = 10;
  return {
    fbParams: {
      caller_id: "www_reels_composer",
      first,
      product: "FB_REELS_COMET",
      search_text: String(query || "")
    },
    musicPickerUXImprovementsEnabled: false,
    params: {
      first,
      search_text: String(query || "")
    },
    // v3.0.10: the web entrypoint gates the endpoint
    // on justknob 5583, so both endpoint values are
    // tried (FB endpoint first, plain second).
    useFBEndpoint: opts.useFBEndpoint !== false
  };
}

/**
 * Parse a reel-picker response:
 * data.<container>.items[].item { display_id,
 * song_id, display_title { text }, display_subtitle
 * { text }, display_image { uri },
 * progressive_download [{ url }], duration_in_ms,
 * tags [{ name }] }. Both containers are read (the
 * FB doc answers fb_music_picker_container, the
 * plain doc music_picker_container); edges/node
 * spellings are tolerated. Tracks normalize with
 * source "facebook".
 */
function extractReelTracks(parsed, limit) {
  const tracks = [];
  const seen = new Set();
  const data = parsed && typeof parsed === "object" ? (parsed.data || parsed) : {};
  for (const containerName of ["fb_music_picker_container", "music_picker_container"]) {
    const container = data && data[containerName];
    if (!container || typeof container !== "object") continue;
    // v3.0.10: tolerate every nesting the picker
    // family uses — items[] (reel docs), a connection
    // items{edges[{node{item}}]}, container.edges[],
    // or container.results[] — so a container that
    // answered with items is never read as empty.
    const rawItems = Array.isArray(container.items)
      ? container.items
      : container.items && Array.isArray(container.items.edges)
        ? container.items.edges
        : Array.isArray(container.edges)
          ? container.edges
          : Array.isArray(container.results)
            ? container.results
            : [];
    for (const entry of rawItems) {
      if (tracks.length >= limit) break;
      let item = entry && typeof entry === "object"
        ? (entry.item || entry.node || entry)
        : null;
      if (item && typeof item === "object" && item.item && typeof item.item === "object")
        item = item.item;
      if (!item || typeof item !== "object") continue;
      // The library doc aliases its AudioAsset fields
      // under item.track (AliasedInlineFragmentSpread);
      // merge them under the item's own fields.
      const mergedItem = item.track && typeof item.track === "object"
        ? { ...item.track, ...item }
        : item;
      let displayId = displayIdOf(mergedItem);
      const songId = fbSongIdOf(mergedItem);
      // AudioAsset id fallback: an item carrying the
      // asset fields but no display_id (Stories shape)
      // still carries its asset id as id.
      if (!displayId && !songId && mergedItem.id != null
        && (mergedItem.display_title || mergedItem.title || mergedItem.progressive_download))
        displayId = String(mergedItem.id);
      if (!displayId && !songId) continue;
      const track = normalizeTrack(
        displayId && !mergedItem.display_id ? { ...mergedItem, display_id: displayId } : mergedItem,
        "facebook"
      );
      if (!track) continue;
      const key = displayId || songId || `${track.title}|${track.artist}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tracks.push(track);
    }
  }
  return tracks.slice(0, limit);
}

/**
 * Parse an MW typeahead response (harvested shape):
 * data.xfb_music_picker_connection_container.items
 * .edges[].node { item, sub_items[] } — item is a
 * TRACK (the song itself) or a TAG section whose
 * sub_items are the songs. Item fields match the
 * reel picker (display_id, song_id, display_title,
 * ...), so tracks normalize with source "facebook".
 */
function extractMwTracks(parsed, limit) {
  const tracks = [];
  const seen = new Set();
  const data = parsed && typeof parsed === "object" ? (parsed.data || parsed) : {};
  const container = data && data.xfb_music_picker_connection_container;
  const items = container && typeof container === "object" ? container.items : null;
  const edges = items && Array.isArray(items.edges)
    ? items.edges
    : Array.isArray(items)
      ? items
      : [];
  const pushItem = (item) => {
    if (!item || typeof item !== "object" || tracks.length >= limit) return;
    let displayId = displayIdOf(item);
    const songId = fbSongIdOf(item);
    // v3.0.10: Stories-selector sub_items carry no
    // display_id selection — the AudioAsset id rides
    // as id beside title/display_artist { text }. An
    // asset-shaped item's id is its display id.
    if (!displayId && !songId && item.id != null
      && (item.__typename === "AudioAsset" || item.title || item.display_artist || item.progressive_download))
      displayId = String(item.id);
    if (!displayId && !songId) return;
    const track = normalizeTrack(
      displayId && !item.display_id ? { ...item, display_id: displayId } : item,
      "facebook"
    );
    if (!track) return;
    const key = displayId || songId || `${track.title}|${track.artist}`;
    if (seen.has(key)) return;
    seen.add(key);
    tracks.push(track);
  };
  for (const edge of edges) {
    if (tracks.length >= limit) break;
    const node = edge && typeof edge === "object" ? (edge.node || edge) : null;
    if (!node || typeof node !== "object") continue;
    const item = node.item && typeof node.item === "object" ? node.item : null;
    const subItems = Array.isArray(node.sub_items) ? node.sub_items : [];
    if (item && item.display_item_type === "TAG") {
      for (const sub of subItems) pushItem(sub);
    } else {
      pushItem(item || node);
      for (const sub of subItems) pushItem(sub);
    }
  }
  return tracks.slice(0, limit);
}

/**
 * v3.0.10: picker-specific sanitized shape for the
 * zero-track log line. The generic describeFbShape
 * stops at depth 2 ("data.fb_music_picker_container:
 * object"), which cannot tell an empty items list
 * from items the parser dropped. This names, per
 * known container, the items/edges count and the
 * first item's typename + key names — structure
 * only, never values.
 */
function describePickerShape(parsed) {
  const data = parsed && typeof parsed === "object" ? (parsed.data || parsed) : null;
  if (!data || typeof data !== "object") return "non-object";
  const parts = [];
  const firstItemOf = (container) => {
    if (!container || typeof container !== "object") return null;
    const items = Array.isArray(container.items)
      ? container.items
      : container.items && Array.isArray(container.items.edges)
        ? container.items.edges
        : Array.isArray(container.edges)
          ? container.edges
          : Array.isArray(container.results)
            ? container.results
            : null;
    if (!items) return { count: -1, item: null, subs: null };
    const entry = items[0];
    // sub_items rides on the displayable container
    // node beside item (MW/Stories shape), so the
    // count is read before unwrapping to the item.
    const node = entry && typeof entry === "object" ? (entry.node || entry) : null;
    const subs = node && Array.isArray(node.sub_items) ? node.sub_items.length : null;
    let item = entry && typeof entry === "object" ? (entry.item || entry.node || entry) : null;
    if (item && typeof item === "object" && item.item && typeof item.item === "object") item = item.item;
    return { count: items.length, item, subs };
  };
  for (const name of ["xfb_music_picker_connection_container", "fb_music_picker_container", "music_picker_container"]) {
    const container = data[name];
    if (!container || typeof container !== "object") continue;
    const { count, item, subs } = firstItemOf(container);
    let detail = `${name}:items=${count < 0 ? "none" : count}`;
    if (item && typeof item === "object") {
      const typename = typeof item.__typename === "string" ? item.__typename : "?";
      const keys = Object.keys(item).slice(0, 10).join("|");
      detail += ` first=${typename}[${keys}]${subs != null ? ` subs=${subs}` : ""}`;
    }
    parts.push(detail);
  }
  return parts.length ? parts.join(",") : describeFbShape(parsed);
}

/**
 * FB picker search over the session GraphQL surface
 * (v3.0.10 route order: MW typeahead under the
 * Messenger sticker products, Stories selector,
 * reel docs, reel LASSO params, reel library on
 * both endpoints). Returns tracks[] ([] on any
 * non-fatal failure; session-dead throws, rate-limit
 * throws rateLimitedError so the caller stops FB
 * routes but keeps EAAD/IG). Logs one line per route
 * attempt with tracks count + first error class,
 * inside the picker budget.
 */
async function searchMusicFbReel(query, { limit = 5, graphql, deps = {}, log, actorId } = {}) {
  const mlog = typeof log === "function" ? log : (() => {});
  if (!graphql || typeof graphql.postGraphql !== "function") return [];
  const budgetMs = Number(deps.reelSearchBudgetMs) > 0 ? Number(deps.reelSearchBudgetMs) : REEL_SEARCH_BUDGET_MS;
  const startedAt = Date.now();
  const browseSessionId = igUuid();
  const mwDoc = mwMusicDoc(deps);
  const storiesDoc = storiesMusicDoc(deps);
  const libraryDoc = reelLibraryDoc(deps);
  const reelDocs = reelMusicDocs(deps);
  // v3.0.10: actor presence is named once per search
  // — an empty creation_tools_actor_id answers an
  // empty reel container with no error, so the log
  // must say whether the reel routes carried an actor.
  mlog(`fb-picker-search start actor=${actorId ? "yes" : "no"}`);
  const routes = [
    ...MW_MUSIC_PRODUCTS.map((product) => ({
      route: `mw-${product.toLowerCase()}`,
      doc: mwDoc,
      variables: buildMwMusicVariables(query, limit, { product }),
      extract: extractMwTracks
    })),
    {
      route: "stories-fb_camera",
      doc: storiesDoc,
      variables: buildStoriesMusicVariables(query, limit),
      extract: extractMwTracks
    },
    ...reelDocs.map((doc) => ({
      route: doc.name,
      doc,
      variables: buildReelMusicVariables(query, limit, {
        actorId,
        browseSessionId,
        callerId: doc.name === "fb-reel" ? "www_cpx_reel_composer" : null
      }),
      extract: extractReelTracks
    })),
    ...reelDocs.map((doc) => ({
      route: `${doc.name}-lasso`,
      doc,
      variables: buildReelMusicVariables(query, limit, { actorId, browseSessionId, variant: "lasso" }),
      extract: extractReelTracks
    })),
    {
      route: libraryDoc.name,
      doc: libraryDoc,
      variables: buildReelLibraryVariables(query, limit, { useFBEndpoint: true }),
      extract: extractReelTracks
    },
    {
      route: `${libraryDoc.name}-plain`,
      doc: libraryDoc,
      variables: buildReelLibraryVariables(query, limit, { useFBEndpoint: false }),
      extract: extractReelTracks
    }
  ];
  let routesTried = 0;
  for (const attempt of routes) {
    if (typeof deps.shouldStop === "function" && deps.shouldStop()) {
      mlog(`fb-picker-search done routes=${routesTried} pickerMs=${Date.now() - startedAt} stopped=yes`);
      return [];
    }
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      mlog(`fb-picker-search budget exhausted after ${budgetMs}ms routes=${routesTried} pickerMs=${Date.now() - startedAt}`);
      return [];
    }
    routesTried++;
    try {
      const parsed = await withTimeout(
        graphql.postGraphql({
          friendlyName: attempt.doc.friendlyName,
          docId: attempt.doc.docId,
          variables: attempt.variables
        }),
        Math.min(PICKER_ROUTE_TIMEOUT_MS, remaining),
        "Facebook music picker search"
      );
      const tracks = attempt.extract(parsed, limit);
      if (tracks.length) {
        mlog(`fb-picker-search route=${attempt.route} tracks=${tracks.length} doc=${attempt.doc.friendlyName} idfield=${fbXmaIdField(deps)} pickerMs=${Date.now() - startedAt}`);
        return tracks;
      }
      const gqlError = firstGraphqlError(parsed);
      mlog(`fb-picker-search route=${attempt.route} tracks=0 doc=${attempt.doc.friendlyName} shape=${describePickerShape(parsed)}${gqlError ? ` error=${gqlError}` : ""}`);
    } catch (err) {
      const reason = errorText(err).slice(0, 200);
      mlog(`fb-picker-search route=${attempt.route} FAIL doc=${attempt.doc.friendlyName} class=${err.zkErrorClass || "unknown"} reason=${reason}`);
      if (isSessionDead(err)) throw err;
      if (isRateLimited(err)) throw rateLimitedError(errorText(err) || undefined);
      // A rejected doc/params variant must not end
      // the route set: the next variant may answer.
    }
  }
  mlog(`fb-picker-search done routes=${routesTried} pickerMs=${Date.now() - startedAt}`);
  return [];
}

function createMusic(session, http, graphql, sender, deps = {}) {
  // v3.0.4: the reel-picker $params need the viewer
  // id as creation_tools_actor_id — resolve it from
  // deps/session without assuming one shape.
  const getBotUid = () => {
    try {
      if (typeof deps.getCurrentUserID === "function") {
        const id = deps.getCurrentUserID();
        if (id) return String(id);
      }
      if (session && typeof session.getCurrentUserID === "function") {
        const id = session.getCurrentUserID();
        if (id) return String(id);
      }
      const raw = (session && (session.userID || session.userId || session.uid)) || deps.botId || process.env.ZK_BOT_UID || "";
      return raw ? String(raw) : "";
    } catch (_) {
      return "";
    }
  };
  const fetchImpl = deps.fetchImpl || null;
  const lsTask = typeof deps.lsTask === "function" ? deps.lsTask : null;
  // v2.9.30: fetch-back verification. verifySent(threadID,
  // messageID) resolves true (message exists + renderable),
  // false (missing or attachment-less), or null (verify
  // unavailable — caller decides how much to trust the ack).
  const verifySent = typeof deps.verifySent === "function" ? deps.verifySent : null;
  const log = typeof deps.log === "function" ? deps.log : ((line) => console.log(line));
  const mlog = (line) => { try { log(`[ZK Music] ${line}`); } catch (_) { /* logging must never break a send */ } };
  // v2.9.41: ONE quick verify attempt (800ms). The old
  // 2-attempt/6s verify could add ~7.5s after the user
  // already had the audio. A slow history fetch now
  // resolves "unavailable" (the ack is trusted for the
  // proven single-attachment/native shapes); only a fast
  // confirmed-invisible verdict triggers the caller's
  // alternate-route resend.
  const verifyTimeoutMs = Number(deps.verifyTimeoutMs) > 0 ? Number(deps.verifyTimeoutMs) : VERIFY_TIMEOUT_MS;

  async function verifyVisible(threadID, messageID, stage) {
    if (!verifySent || !messageID) return null;
    let verdict;
    try {
      verdict = await withTimeout(
        verifySent(String(threadID), String(messageID)),
        verifyTimeoutMs,
        "Music send verify"
      );
    } catch (err) {
      mlog(`${stage} verify unavailable reason=${errorText(err).slice(0, 80)}`);
      return null;
    }
    if (verdict === true) {
      mlog(`${stage} verify=visible messageID=${messageID}`);
      return true;
    }
    if (verdict === null) {
      mlog(`${stage} verify=unavailable messageID=${messageID}`);
      return null;
    }
    mlog(`${stage} verify=not-visible messageID=${messageID}`);
    return false;
  }
  // v2.9.46 send-first-verify-later: the send ack is
  // returned to the caller immediately and the
  // fetch-back verify runs in the background. Only a
  // confirmed-invisible verdict triggers the alternate
  // route resend (onInvisible). User-perceived latency
  // is therefore search + upload only; the verify's
  // 800ms never sits in front of the audio. The
  // returned promise is attached to the send result as
  // pendingVerify so tests (and shutdown hooks) can
  // await the resend chain.
  function scheduleVerify(threadID, messageID, stage, onInvisible) {
    const p = (async () => {
      const verdict = await verifyVisible(threadID, messageID, stage);
      if (verdict === false && typeof onInvisible === "function") {
        mlog(`${stage} async resend start`);
        return onInvisible();
      }
      return verdict;
    })().catch((err) => {
      mlog(`${stage} async verify FAIL reason=${errorText(err).slice(0, 80)}`);
      return null;
    });
    return p;
  }

  // Boot warm-up (DNS + TLS) for the music hosts —
  // skipped under the test runner and when a fetch is
  // injected, so tests never touch the network.
  if (!deps.fetchImpl && deps.warmConnections !== false && !process.env.NODE_TEST_CONTEXT && process.env.ZK_MUSIC_WARM !== "0") {
    warmMusicConnections().catch(() => {});
  }

  const fbSearchTimeoutMs = Number(deps.fbSearchTimeoutMs) > 0
    ? Number(deps.fbSearchTimeoutMs)
    : FB_SEARCH_TIMEOUT_MS;

  // v2.9.41: per-query result cache (10 min; empty
  // results 60s so a transient miss cannot stick).
  // In-flight searches dedupe onto one promise.
  const searchCache = new Map();

  async function searchMusicImpl(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) throw validationError("Please pass a song name to search");
    const limit = Math.min(Math.max(Number(opts.limit) || 5, 1), 25);
    const cacheKey = `${q.toLowerCase()}|${limit}`;
    const cached = searchCache.get(cacheKey);
    if (cached) {
      if (cached.promise) {
        mlog(`search cache wait query="${q}"`);
        return cached.promise;
      }
      const ttl = cached.result.tracks.length ? SEARCH_CACHE_TTL_MS : SEARCH_EMPTY_CACHE_TTL_MS;
      if (Date.now() - cached.at < ttl) {
        mlog(`search cache hit query="${q}" source=${cached.result.source} tracks=${cached.result.tracks.length} searchMs=0`);
        return {
          tracks: [...cached.result.tracks],
          source: cached.result.source,
          rateLimited: cached.result.rateLimited
        };
      }
      searchCache.delete(cacheKey);
    }
    const promise = runSearch(q, limit, opts);
    searchCache.set(cacheKey, { promise });
    try {
      const result = await promise;
      if (searchCache.size > SEARCH_CACHE_MAX) {
        searchCache.delete(searchCache.keys().next().value);
      }
      searchCache.set(cacheKey, { at: Date.now(), result });
      return result;
    } catch (err) {
      searchCache.delete(cacheKey);
      throw err;
    }
  }

  async function runSearch(q, limit, opts) {
    const startedAt = Date.now();
    let rateLimited = false;
    // Set when the race decides: the background native
    // probe stops between strategies instead of running
    // out its budget against Facebook for nothing.
    let decided = false;
    const finish = (result) => {
      decided = true;
      const out = {
        tracks: (result && result.tracks) || [],
        source: (result && result.source) || "itunes",
        rateLimited: Boolean(result && result.rateLimited != null ? result.rateLimited : rateLimited)
      };
      mlog(`search done query="${q}" source=${out.source} tracks=${out.tracks.length} searchMs=${Date.now() - startedAt}`);
      return out;
    };

    // Facebook catalog search (bounded multi-strategy
    // probe, v2.9.32; shape logging v2.9.35). Order
    // inside the native side: a configured persisted doc
    // / captured query first, then the Instagram catalog
    // (when an IG session is configured), then the FB
    // text strategies. Session-dead verdicts are
    // authoritative and stop the probe; a rate limit
    // stops FB attempts and marks the result.
    const fbBudgetMs = Number(deps.fbSearchBudgetMs) > 0 ? Number(deps.fbSearchBudgetMs) : FB_SEARCH_BUDGET_MS;
    const fbStartedAt = startedAt;
    const runFbStrategies = async (strategies) => {
      for (const strategy of strategies) {
        if (decided) return null;
        const remaining = fbBudgetMs - (Date.now() - fbStartedAt);
        if (remaining <= 0) {
          mlog(`fb-search budget exhausted after ${fbBudgetMs}ms`);
          return null;
        }
        const timeoutMs = Math.min(fbSearchTimeoutMs > 0 && deps.fbSearchTimeoutMs ? fbSearchTimeoutMs : FB_STRATEGY_TIMEOUT_MS, remaining);
        try {
          const parsed = await withTimeout(
            graphql.postGraphql({
              friendlyName: strategy.friendlyName,
              docId: strategy.docId,
              variables: strategy.variables,
              query: strategy.query
            }),
            timeoutMs,
            "Facebook music search"
          );
          const tracks = extractFbTracks(parsed, limit);
          if (tracks.length) {
            mlog(`fb-search strategy=${strategy.name} tracks=${tracks.length}`);
            return tracks;
          }
          // v2.9.35: a zero-track answer logs its
          // sanitized shape (+ first GraphQL error when
          // the surface returns one without throwing),
          // so one live run shows what FB answered.
          const gqlError = firstGraphqlError(parsed);
          mlog(`fb-search strategy=${strategy.name} tracks=0 shape=${describeFbShape(parsed)}${gqlError ? ` error=${gqlError}` : ""}`);
        } catch (err) {
          // 200 chars: GraphQL "Did you mean" field
          // suggestions are the discovery payload.
          const reason = errorText(err).slice(0, 200);
          mlog(`fb-search strategy=${strategy.name} FAIL class=${err.zkErrorClass || "unknown"} reason=${reason}`);
          if (isSessionDead(err)) throw err;
          if (isRateLimited(err)) {
            rateLimited = true;
            return null;
          }
          // v3.0.0: "Incorrect Query" = the persisted doc
          // was rejected (stale/rotated doc_id or raw text
          // on a persisted-only surface). Every remaining
          // strategy would fail the same way — stop burning
          // Facebook hits and name the fix.
          if (/incorrect query/i.test(reason)) {
            mlog("fb-search doc rejected reason=incorrect-query (doc_id stale/rotated — recapture ZK_MUSIC_SEARCH_DOC_ID)");
            return null;
          }
          // otherwise try the next strategy
        }
      }
      return null;
    };

    const hasGraphql = Boolean(graphql && typeof graphql.postGraphql === "function" && !opts.itunesOnly);
    const fbStrategies = hasGraphql
      ? buildFbSearchStrategies(q, limit, deps)
      : [];
    // v3.0.4 order: env doc capture outranks the
    // harvested reel route; reel runs before EAAD/IG;
    // the text probe follows.
    const envDocStrategies = hasGraphql
      ? buildFbDocStrategies(q, limit, fbDocCandidates(deps))
      : [];
    const envQueryStrategies = fbStrategies.filter((s) => s.name === "env-query");
    const textStrategies = fbStrategies.filter((s) => !s.name.startsWith("doc") && s.name !== "env-query");
    if (!hasGraphql && !opts.itunesOnly)
      mlog("fb-search skipped reason=no-graphql (no session GraphQL surface for the FB music routes)");

    // Native-id sources, in priority order. Resolves
    // { tracks, source } or null; session-dead throws.
    const nativeSearch = async () => {
      if (opts.itunesOnly) return null;
      // 0a) Env doc capture (ZK_MUSIC_SEARCH_DOC_ID /
      // captured query) — a fresh manual capture
      // outranks every built-in route, reel included.
      if (envDocStrategies.length || envQueryStrategies.length) {
        const tracks = await runFbStrategies([...envDocStrategies, ...envQueryStrategies]);
        if (tracks) return { tracks, source: "facebook" };
      }
      if (decided) return null;
      // 0b) Harvested reel-composer route (v3.0.4) —
      // FIRST built-in native route, before EAAD/IG:
      // FB web's own audio picker doc_ids with the
      // $params shape; display_id/song_id native ids.
      if (hasGraphql && !rateLimited) {
        try {
          const reelTracks = await searchMusicFbReel(q, {
            limit,
            graphql,
            deps: { ...deps, shouldStop: () => decided },
            log: mlog,
            actorId: getBotUid()
          });
          if (reelTracks && reelTracks.length) return { tracks: reelTracks, source: "facebook" };
        } catch (err) {
          // An FB rate limit stops FB routes but must
          // not mask EAAD/IG (same rule as the doc
          // strategies); session-dead stays fatal.
          if (isRateLimited(err)) rateLimited = true;
          else throw err;
        }
      }
      if (decided) return null;
      // 0c) EAAD token route (v3.0.2): a first-party
      // FB token on Graph's documented /ig_audio edge
      // returns real audio asset ids with no doc_id
      // and no IG session cookie. Runs only when
      // ZK_FB_ACCESS_TOKEN is configured; every
      // failure falls through (a token problem must
      // never mask the FB cookie session).
      const eaadTracks = await searchMusicEaad(q, {
        limit,
        fetchImpl,
        deps,
        log: mlog
      });
      if (eaadTracks && eaadTracks.length) return { tracks: eaadTracks, source: "eaad" };
      if (decided) return null;
      // 1) Instagram catalog (v2.9.35) — the documented
      // Meta catalog wire. Runs only with an IG session
      // configured; every IG failure falls through (an
      // IG auth problem must never mask the FB session).
      const igTracks = await searchMusicInstagram(q, { limit, fetchImpl, deps, log: mlog });
      if (igTracks && igTracks.length) return { tracks: igTracks, source: "instagram" };
      if (decided) return null;
      // 2) FB text-strategy probe.
      if (textStrategies.length && !rateLimited) {
        const tracks = await runFbStrategies(textStrategies);
        if (tracks) return { tracks, source: "facebook" };
      }
      return null;
    };

    // v2.9.41: native sources and iTunes run
    // CONCURRENTLY. A native hit wins the moment it
    // lands; an iTunes hit waits only SEARCH_GRACE_MS
    // for a native hit before winning; the whole race
    // is capped at SEARCH_BUDGET_MS. Session-dead from
    // the native side stays authoritative (it throws
    // even when iTunes already answered, as long as it
    // lands before the decision).
    const budgetMs = Number(deps.searchBudgetMs) > 0 ? Number(deps.searchBudgetMs) : SEARCH_BUDGET_MS;
    const graceMs = Number(deps.searchGraceMs) >= 0 ? Number(deps.searchGraceMs) : SEARCH_GRACE_MS;
    const itunesTimeoutMs = Number(deps.itunesTimeoutMs) > 0 ? Number(deps.itunesTimeoutMs) : ITUNES_TIMEOUT_MS;
    const deadlineAt = startedAt + budgetMs;

    let native = null;
    let itunes = null;
    let itunesAt = 0;
    const nativeSettled = (async () => {
      try {
        return { ok: true, value: await nativeSearch() };
      } catch (err) {
        return { ok: false, error: err };
      }
    })();
    const itunesSettled = (async () => {
      try {
        return { ok: true, value: await searchMusicItunes(q, { limit, fetchImpl, timeoutMs: itunesTimeoutMs }) };
      } catch (err) {
        return { ok: false, error: err };
      }
    })();

    while (!native || !itunes) {
      const now = Date.now();
      if (native && !native.ok && isSessionDead(native.error)) throw native.error;
      if (native && native.ok && native.value && native.value.tracks.length) return finish(native.value);
      if (itunes && itunes.ok && itunes.value.length) {
        if (native) return finish({ tracks: itunes.value, source: "itunes" });
        if (now >= itunesAt + graceMs || now >= deadlineAt) return finish({ tracks: itunes.value, source: "itunes" });
      }
      if (now >= deadlineAt) break;
      const waits = [];
      if (!native) waits.push(nativeSettled.then((r) => { native = r; }));
      if (!itunes) waits.push(itunesSettled.then((r) => { itunes = r; itunesAt = Date.now(); }));
      let wakeAt = deadlineAt;
      if (itunes && itunes.ok && itunes.value.length && !native) {
        wakeAt = Math.min(wakeAt, itunesAt + graceMs);
      }
      waits.push(new Promise((resolve) => setTimeout(resolve, Math.max(1, wakeAt - now))));
      await Promise.race(waits);
    }

    // v3.0.6: never give up before the iTunes
    // fallback has had its attempt — if the race
    // deadline hit while iTunes was still in flight,
    // give it a final bounded window (the search
    // deadline is separate from the send deadline).
    if (!itunes) {
      mlog(`search deadline reached — awaiting iTunes fallback attempt`);
      itunes = await Promise.race([
        itunesSettled,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000))
      ]);
      if (itunes) itunesAt = Date.now();
    }
    if (native && !native.ok && isSessionDead(native.error)) throw native.error;
    if (native && native.ok && native.value && native.value.tracks.length) return finish(native.value);
    if (itunes && itunes.ok && itunes.value.length) return finish({ tracks: itunes.value, source: "itunes" });
    if (itunes && !itunes.ok) {
      if (rateLimited && !isRateLimited(itunes.error)) throw rateLimitedError();
      throw classifiedError(itunes.error);
    }
    if (native && !native.ok && isRateLimited(native.error)) rateLimited = true;
    return finish({ tracks: [], source: "itunes", rateLimited });
  }

  function searchMusic(query, opts, callback) {
    if (typeof opts === "function") {
      callback = opts;
      opts = {};
    }
    return dual(searchMusicImpl(query, opts || {}).catch((e) => { throw classifiedError(e); }), callback);
  }

  // v2.9.46: native ack -> return at once; the
  // fetch-back verify runs async and only a
  // confirmed-invisible verdict continues the chain
  // (onInvisible). With asyncVerify off the old
  // blocking verify runs inline (kept for callers
  // that need a settled verdict).
  async function sendNativeLsTask(attempt, threadID, { asyncVerify = true, onInvisible = null } = {}) {
    const ackStartedAt = Date.now();
    const ack = await withTimeout(lsTask(attempt.lsTaskOpts), LS_TASK_TIMEOUT_MS, "Music sticker LS task");
    const uploadMs = Date.now() - ackStartedAt;
    const ackMessageID = ack && (ack.messageID || ack.messageId || ack.mid);
    const messageID = ackMessageID || attempt.otid;
    mlog(`native ${attempt.kind} ack messageID=${messageID} ackId=${ackMessageID ? "real" : "otid-fallback"} uploadMs=${uploadMs}`);
    const result = {
      threadID: String(threadID),
      messageID: String(messageID),
      timestamp: Date.now(),
      via: attempt.kind.startsWith("sticker") ? "music-sticker-ls" : "music-media-ls",
      verified: null,
      uploadMs
    };
    if (!asyncVerify) {
      const verdict = await verifyVisible(threadID, messageID, `native-${attempt.kind}`);
      if (verdict === false) {
        const err = new Error(`Native music ${attempt.kind} acked but not visible in thread`);
        err.zkErrorClass = "network";
        err.code = "ZK_NOT_VISIBLE";
        throw err;
      }
      result.verified = verdict === true;
      return result;
    }
    result.pendingVerify = scheduleVerify(threadID, messageID, `native-${attempt.kind}`, onInvisible);
    return result;
  }

  async function sendNativeSenderSticker(track, threadID, opts, { asyncVerify = true, onInvisible = null } = {}) {
    const t = normalizeTrack(track, track && track.source) || {};
    const form = { sticker: String(t.mediaContentFbid || fbXmaIdOf(t, opts) || t.audioAssetId || t.fbMusicId), body: "" };
    const reply = opts.replyToMessage || null;
    // FCA ZK: OldMessage is the proven HTTP sticker_id path.
    // nx shim: sendMessage's sticker path (LS + HTTP fallback
    // inside the former nx engine). Either way a rejection degrades to the
    // audio fallback below.
    const send = typeof sender.OldMessage === "function"
      ? () => sender.OldMessage(form, threadID, null, reply, opts.isSingleUser)
      : () => sender.sendMessage(form, threadID, null, reply, opts.isSingleUser);
    const ackStartedAt = Date.now();
    const result = await send();
    const uploadMs = Date.now() - ackStartedAt;
    mlog(`native sender-sticker ack messageID=${(result && result.messageID) || "?"} uploadMs=${uploadMs}`);
    const out = { ...result, via: "music-sticker", verified: null, uploadMs };
    if (!asyncVerify) {
      const verdict = await verifyVisible(threadID, result && result.messageID, "native-sender-sticker");
      if (verdict === false) {
        const err = new Error("Sender music sticker acked but not visible in thread");
        err.zkErrorClass = "network";
        err.code = "ZK_NOT_VISIBLE";
        throw err;
      }
      out.verified = verdict === true;
      return out;
    }
    out.pendingVerify = scheduleVerify(threadID, result && result.messageID, "native-sender-sticker", onInvisible);
    return out;
  }

  async function sendMusicStickerImpl(track, threadID, opts = {}) {
    const sendStartedAt = Date.now();
    try {
      const result = await doSendMusicSticker(track, threadID, opts);
      mlog(`send done via=${(result && result.via) || "unknown"} uploadMs=${(result && result.uploadMs) != null ? result.uploadMs : "?"} sendMs=${Date.now() - sendStartedAt}`);
      return result;
    } catch (err) {
      mlog(`send FAIL sendMs=${Date.now() - sendStartedAt} reason=${errorText(err).slice(0, 80)}`);
      throw err;
    }
  }

  async function doSendMusicSticker(track, threadID, opts = {}) {
    if (threadID == null || String(threadID).trim() === "") {
      throw validationError("Please pass a threadID to send the music sticker to");
    }
    const normalized = normalizeTrack(track, track && track.source);
    if (!normalized) throw validationError("Please pass a track from searchMusic");
    const tid = String(threadID);
    const asyncVerify = opts.asyncVerify !== false;
    mlog(`send start title="${normalized.title}" artist="${normalized.artist}" source=${normalized.source || "unknown"} fbMusicId=${normalized.fbMusicId ? "yes" : "no"} mediaFbid=${normalized.mediaContentFbid ? "yes" : "no"} audioAsset=${normalized.audioAssetId ? "yes" : "no"} attachmentFbid=${normalized.attachmentFbid ? "yes" : "no"} cover=${normalized.coverUrl ? "yes" : "no"} preview=${normalized.previewUrl ? "yes" : "no"}`);

    if (!sender || typeof sender.sendMessage !== "function") {
      const err = new Error("Sender unavailable for music fallback send");
      err.zkErrorClass = "network";
      throw err;
    }

    // v2.9.41/v2.9.46 AUDIO-ONLY fallback: the 30s
    // preview as ONE attachment with the one-line
    // caption — no cover picture. Route A hands the
    // preview URL to the sender (the nx shim streams
    // it into the upload; FCA ZK fetches it) and
    // returns on ack; the fetch-back verify runs
    // async and only a confirmed-invisible verdict
    // resends via route B (an in-core fetched stream),
    // then the caption text floor guarantees _music
    // never ends silent.
    const caption = buildMusicCaption(normalized);
    const parts = [];
    const sendPart = async (form, stage) => {
      const partStartedAt = Date.now();
      const result = await sender.sendMessage(form, tid, null, opts.replyToMessage || null, opts.isSingleUser);
      const uploadMs = Date.now() - partStartedAt;
      parts.push({ stage, messageID: (result && result.messageID) || null, uploadMs });
      mlog(`${stage} sent messageID=${(result && result.messageID) || "?"} uploadMs=${uploadMs}`);
      return { result, uploadMs };
    };
    const captionFloor = async () => {
      const result = await sender.sendMessage(
        { body: caption },
        tid,
        null,
        opts.replyToMessage || null,
        opts.isSingleUser
      );
      mlog(`fallback-text sent messageID=${(result && result.messageID) || "?"}`);
      return { ...result, via: "fallback-text", verified: false, parts };
    };
    const confirmOrResend = async (sent, stage, onInvisible) => {
      if (!asyncVerify) {
        const verdict = await verifyVisible(tid, sent.result && sent.result.messageID, stage);
        if (verdict !== false) {
          return { threadID: tid, messageID: sent.result.messageID, via: "fallback", verified: verdict === true, uploadMs: sent.uploadMs, parts };
        }
        return onInvisible();
      }
      const pendingVerify = scheduleVerify(tid, sent.result && sent.result.messageID, stage, onInvisible);
      return { threadID: tid, messageID: sent.result.messageID, via: "fallback", verified: null, uploadMs: sent.uploadMs, parts, pendingVerify };
    };
    const routeB = async (routeAAcked) => {
      try {
        const streamStartedAt = Date.now();
        const stream = await fetchPreviewStream(normalized.previewUrl);
        mlog(`audio-alt streamMs=${Date.now() - streamStartedAt}`);
        const sentB = await sendPart({ body: caption, attachment: stream }, "audio-alt");
        return confirmOrResend(sentB, "audio-alt", captionFloor);
      } catch (err) {
        if (isSessionDead(err)) throw err;
        mlog(`audio-alt FAIL reason=${errorText(err).slice(0, 80)}`);
        // Stream fetch failed before any send — one last
        // URL-form attempt so a transient stream problem
        // cannot silence the command.
        if (!routeAAcked) {
          try {
            const retry = await sendPart({ body: caption, attachment: normalized.previewUrl }, "audio-retry");
            return confirmOrResend(retry, "audio-retry", captionFloor);
          } catch (retryErr) {
            if (isSessionDead(retryErr)) throw retryErr;
            mlog(`audio-retry FAIL reason=${errorText(retryErr).slice(0, 80)}`);
          }
        }
      }
      return captionFloor();
    };
    const audioFallback = async () => {
      if (!normalized.previewUrl) return captionFloor();
      let routeA = null;
      try {
        routeA = await sendPart({ body: caption, attachment: normalized.previewUrl }, "audio");
      } catch (err) {
        if (isSessionDead(err)) throw err;
        mlog(`audio FAIL reason=${errorText(err).slice(0, 80)}`);
      }
      if (routeA) return confirmOrResend(routeA, "audio", () => routeB(true));
      return routeB(false);
    };

    if ((normalized.fbMusicId || normalized.attachmentFbid) && !opts.forceFallback) {
      const attempts = lsTask ? buildNativeMusicTasks(normalized, tid, opts) : [];
      let nativeTimedOut = false;
      const nativeChain = async (fromIndex) => {
        for (let i = fromIndex; i < attempts.length; i++) {
          try {
            return await sendNativeLsTask(attempts[i], tid, {
              asyncVerify,
              onInvisible: () => nativeChain(i + 1)
            });
          } catch (err) {
            if (isSessionDead(err)) throw err;
            if (isRateLimited(err)) throw rateLimitedError(errorText(err) || undefined);
            if (isTimeoutError(err)) {
              // The sticker may already exist server-side —
              // further native attempts could duplicate it.
              nativeTimedOut = true;
              break;
            }
            // hard failure (or sync-mode ZK_NOT_VISIBLE):
            // try the next native shape
          }
        }
        if (!nativeTimedOut && sender && (typeof sender.sendMessage === "function" || typeof sender.OldMessage === "function")) {
          try {
            return await sendNativeSenderSticker(normalized, tid, opts, {
              asyncVerify,
              onInvisible: audioFallback
            });
          } catch (err) {
            if (isSessionDead(err)) throw err;
            if (isRateLimited(err)) throw rateLimitedError(errorText(err) || undefined);
            // fall through to the audio fallback
          }
        }
        return audioFallback();
      };
      return nativeChain(0);
    }

    return audioFallback();
  }

  // v2.9.41 route B: fetch the preview as a Node stream
  // with filename/contentType hints (the former nx engine keys the
  // upload media type off them; FCA ZK reads the same
  // properties). Headers must land inside 1.5s so a dead
  // preview host cannot stall the resend.
  async function fetchPreviewStream(url) {
    const fetchFn = getMusicFetch(fetchImpl);
    if (!fetchFn) {
      const err = new Error("fetch is not available for the music preview stream");
      err.zkErrorClass = "network";
      throw err;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;
    if (timer && typeof timer.unref === "function") timer.unref();
    let res;
    try {
      res = await fetchFn(url, {
        headers: { "User-Agent": "ZKBot/2.9" },
        redirect: "follow",
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      if (controller && controller.signal.aborted) {
        const timeoutErr = new Error("Music preview stream timed out after 1500ms");
        timeoutErr.zkErrorClass = "network";
        timeoutErr.code = "ZK_TIMEOUT";
        throw timeoutErr;
      }
      throw classifiedError(err);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res || !res.ok) {
      const err = new Error(`Music preview stream failed (HTTP ${res ? res.status : "no response"})`);
      err.zkErrorClass = "network";
      throw err;
    }
    const contentType = res.headers && typeof res.headers.get === "function"
      ? String(res.headers.get("content-type") || "")
      : "";
    const { Readable } = require("node:stream");
    let stream;
    if (res.body && typeof res.body.getReader === "function") {
      stream = Readable.fromWeb(res.body);
    } else if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
      stream = Readable.from(res.body);
    } else if (typeof res.arrayBuffer === "function") {
      stream = Readable.from([Buffer.from(await res.arrayBuffer())]);
    } else {
      const err = new Error("Music preview stream body could not be read");
      err.zkErrorClass = "network";
      throw err;
    }
    const ext = contentType.includes("audio/mpeg") ? ".mp3" : ".m4a";
    stream.filename = `zk-music-preview${ext}`;
    stream.contentType = contentType || "audio/mp4";
    return stream;
  }

  function sendMusicSticker(track, threadID, opts, callback) {
    if (typeof opts === "function") {
      callback = opts;
      opts = {};
    }
    return dual(
      sendMusicStickerImpl(track, threadID, opts || {}).catch((e) => { throw classifiedError(e); }),
      callback
    );
  }

  return { searchMusic, sendMusicSticker };
}

module.exports = {
  createMusic,
  normalizeTrack,
  formatDuration,
  buildMusicCaption,
  buildMusicAudioCaption,
  buildMusicFallbackMessage,
  hasNativeMusicIds,
  buildMusicLsPayload,
  buildNativeMusicTasks,
  ATTACHMENT_TYPE,
  XMA_FIELD_INDEX,
  MUSIC_CATALOG_CATEGORIES,
  readXmaFields,
  buildFbSearchStrategies,
  buildFbDocStrategies,
  fbDocCandidates,
  fbMusicVariables,
  fbMusicParamsVariables,
  audioAssetIdOf,
  mediaContentFbidOf,
  attachmentFbidOf,
  fbMusicIdOf,
  searchMusicItunes,
  extractFbTracks,
  describeFbShape,
  igMusicConfig,
  buildIgAuthHeaders,
  parseIgCookieString,
  parseIgCookies,
  buildIgCookieHeader,
  igAuthSummary,
  igChallengeType,
  extractIgTracks,
  igEndpointPlans,
  igXmaIdField,
  xmaAudioIdOf,
  igCatalogState,
  IG_CATALOG_CACHE_TTL_MS,
  IG_PARK_MS,
  searchMusicInstagram,
  eaadConfig,
  eaadErrorClass,
  extractEaadTracks,
  searchMusicEaad,
  REEL_MUSIC_DOCS,
  REEL_SEARCH_BUDGET_MS,
  reelMusicDocs,
  buildReelMusicVariables,
  extractReelTracks,
  searchMusicFbReel,
  MW_MUSIC_DOC,
  MW_MUSIC_PRODUCTS,
  STORIES_MUSIC_DOC,
  REEL_LIBRARY_DOC,
  mwMusicDoc,
  storiesMusicDoc,
  reelLibraryDoc,
  buildMwMusicVariables,
  buildStoriesMusicVariables,
  buildReelLibraryVariables,
  extractMwTracks,
  describePickerShape,
  displayIdOf,
  fbSongIdOf,
  fbXmaIdField,
  fbXmaIdOf,
  eaadState,
  EAAD_CATALOG_CACHE_TTL_MS,
  EAAD_AUTH_PARK_MS,
  EAAD_RATE_PARK_MS,
  warmMusicConnections,
  isRateLimited,
  isTimeoutError,
  ITUNES_TIMEOUT_MS,
  FB_SEARCH_TIMEOUT_MS,
  FB_SEARCH_BUDGET_MS,
  FB_STRATEGY_TIMEOUT_MS,
  IG_SEARCH_BUDGET_MS,
  IG_ENDPOINT_TIMEOUT_MS,
  SEARCH_BUDGET_MS,
  SEARCH_GRACE_MS,
  SEARCH_CACHE_TTL_MS,
  VERIFY_TIMEOUT_MS,
  LS_TASK_TIMEOUT_MS,
  LS_SEND_LABEL,
  SEND_TYPE_STICKER,
  SEND_TYPE_MEDIA
};
