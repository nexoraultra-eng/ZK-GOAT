"use strict";

/**
 * zkPackInfo.js — ZK Bot info/API command pack
 * Author : ZK Zihad
 *
 * Original shared engine for the info commands
 * (_countryinfo, _ipinfo, _cryptoprice, _dogpic, ...).
 * Every source is a free API with no key, except NASA
 * APOD: it reads NASA_API_KEY from the environment and
 * falls back to NASA's public DEMO_KEY (rate-limited)
 * when the env var is not set.
 *
 * Live-checked 2026-12-22: REST Countries v3.1 is
 * deprecated (v5 needs a key), iTunes movie search
 * returns empty, Jikan/Hipolabs/ip-api time out, and
 * Open-Meteo/GitHub rate-limit shared IPs — those
 * commands use a working free route first (or as a
 * fallback) with the same reply style.
 *
 * Rules: simple minimal English replies in a simpleBox,
 * missing arguments show usage, and any failure throws
 * so the caller can react ❌ only — never error text,
 * never fake data. Fetch is injectable for tests via
 * deps.fetchJson(url) / deps.fetchBuffer(url), or
 * deps.fetchImpl passed through to zkWeb (8s timeout).
 */

const fs = require("fs-extra");
const path = require("path");
const { simpleBox } = require("./zkBox.js");
const {
  fetchJson: webFetchJson,
  fetchText: webFetchText,
  fetchBuffer: webFetchBuffer,
  cleanText,
  truncate,
  formatNumber
} = require("./zkWeb.js");

const TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// Every external API this pack talks to. keyEnv is null
// when no key is needed. _worldclock with no argument
// uses the local Intl timezone database (no API).
const APIS = [
  { name: "mledoze Countries dataset", url: "https://raw.githubusercontent.com/mledoze/countries/master/countries.json", keyEnv: null },
  { name: "World Bank API", url: "https://api.worldbank.org/v2/country", keyEnv: null },
  { name: "FlagCDN", url: "https://flagcdn.com", keyEnv: null },
  { name: "ipwho.is", url: "https://ipwho.is", keyEnv: null },
  { name: "ip-api", url: "http://ip-api.com/json", keyEnv: null },
  { name: "Google Public DNS", url: "https://dns.google/resolve", keyEnv: null },
  { name: "Open-Meteo Geocoding", url: "https://geocoding-api.open-meteo.com/v1/search", keyEnv: null },
  { name: "Open-Meteo Forecast", url: "https://api.open-meteo.com/v1/forecast", keyEnv: null },
  { name: "Open-Meteo Air Quality", url: "https://air-quality-api.open-meteo.com/v1/air-quality", keyEnv: null },
  { name: "Current UV Index", url: "https://currentuvindex.com/api/v1/uvi", keyEnv: null },
  { name: "Sunrise-Sunset", url: "https://api.sunrise-sunset.org/json", keyEnv: null },
  { name: "CoinGecko", url: "https://api.coingecko.com/api/v3/simple/price", keyEnv: null },
  { name: "USGS Earthquake Feed", url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson", keyEnv: null },
  { name: "Open Library", url: "https://openlibrary.org/search.json", keyEnv: null },
  { name: "Cinemeta (Stremio)", url: "https://v3-cinemeta.strem.io/catalog/movie/top", keyEnv: null },
  { name: "iTunes Search", url: "https://itunes.apple.com/search", keyEnv: null },
  { name: "TVMaze", url: "https://api.tvmaze.com/search/shows", keyEnv: null },
  { name: "Kitsu", url: "https://kitsu.io/api/edge", keyEnv: null },
  { name: "Jikan (MyAnimeList)", url: "https://api.jikan.moe/v4", keyEnv: null },
  { name: "PokeAPI", url: "https://pokeapi.co/api/v2/pokemon", keyEnv: null },
  { name: "Dog CEO", url: "https://dog.ceo/api", keyEnv: null },
  { name: "TheCatAPI", url: "https://api.thecatapi.com/v1/images/search", keyEnv: null },
  { name: "RandomFox", url: "https://randomfox.ca/floof/", keyEnv: null },
  { name: "random-d.uk", url: "https://random-d.uk/api/v2/random", keyEnv: null },
  { name: "NASA APOD", url: "https://api.nasa.gov/planetary/apod", keyEnv: "NASA_API_KEY" },
  { name: "Where The ISS At", url: "https://api.wheretheiss.at/v1/satellites/25544", keyEnv: null },
  { name: "Open Notify", url: "http://api.open-notify.org/astros.json", keyEnv: null },
  { name: "RandomUser", url: "https://randomuser.me/api/", keyEnv: null },
  { name: "ROR (Research Organization Registry)", url: "https://api.ror.org/v2/organizations", keyEnv: null },
  { name: "Hipolabs Universities", url: "http://universities.hipolabs.com/search", keyEnv: null },
  { name: "GitHub API", url: "https://api.github.com/users", keyEnv: null },
  { name: "npm Registry", url: "https://registry.npmjs.org/-/v1/search", keyEnv: null },
  { name: "Wikipedia API", url: "https://en.wikipedia.org/w/api.php", keyEnv: null },
  { name: "Urban Dictionary", url: "https://api.urbandictionary.com/v0/define", keyEnv: null },
  { name: "Nager.Date Holidays", url: "https://date.nager.at/api/v3/PublicHolidays", keyEnv: null },
  { name: "Frankfurter Currencies", url: "https://api.frankfurter.dev/v2/currencies", keyEnv: null }
];

// ---------- helpers ----------

const enc = encodeURIComponent;

function queryOf(ctx) {
  return (ctx.args || []).join(" ").trim();
}

async function getJson(deps, url, label, opts = {}) {
  if (deps && typeof deps.fetchJson === "function") return deps.fetchJson(url);
  return webFetchJson(url, {
    timeoutMs: opts.timeoutMs ?? deps?.timeoutMs ?? TIMEOUT_MS,
    fetchImpl: deps?.fetchImpl,
    headers: opts.headers,
    label: label || "API"
  });
}

async function getText(deps, url, label, opts = {}) {
  if (deps && typeof deps.fetchText === "function") return deps.fetchText(url);
  return webFetchText(url, {
    timeoutMs: opts.timeoutMs ?? deps?.timeoutMs ?? TIMEOUT_MS,
    fetchImpl: deps?.fetchImpl,
    label: label || "Website"
  });
}

// cleanText leaves numeric entities (&#039;) untouched.
function decodeEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

function req(value, label) {
  if (value === null || value === undefined || value === "")
    throw new Error(`Missing ${label || "data"} in API response`);
  return value;
}

function reqNum(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Missing ${label || "number"} in API response`);
  return n;
}

function reqArray(value, label) {
  if (!Array.isArray(value) || !value.length)
    throw new Error(`No ${label || "results"} in API response`);
  return value;
}

function replyBox(ctx, title, lines) {
  return ctx.message.reply(simpleBox(title, lines.filter((l) => l !== null && l !== undefined && l !== "")));
}

function usage(ctx, text) {
  return ctx.message.reply(text);
}

function money(value, code) {
  const n = reqNum(value, `${code} price`);
  const digits = n >= 100 ? 2 : n >= 1 ? 4 : 8;
  return `${code} ${n.toLocaleString("en-US", { maximumFractionDigits: digits })}`;
}

function nowOf(deps) {
  const now = deps?.now ? new Date(deps.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error("Bad clock value");
  return now;
}

function timeInZone(date, timeZone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).format(date);
}

function offsetInZone(date, timeZone) {
  const part = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    timeZoneName: "longOffset"
  }).formatToParts(date).find((p) => p.type === "timeZoneName");
  return part ? part.value : "";
}

// Image send mirrors zkAi.js: download bytes, write a temp
// file, reply { body, attachment: read stream }, clean up.
function imageExt(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100 || buffer.length > MAX_IMAGE_BYTES)
    throw new Error("Invalid image response");
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return ".jpg";
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return ".png";
  if (buffer.toString("ascii", 0, 3) === "GIF") return ".gif";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return ".webp";
  throw new Error("Invalid image response");
}

async function sendImage(ctx, deps, url, body) {
  req(url, "image url");
  let buffer;
  if (deps && typeof deps.fetchBuffer === "function") {
    const out = await deps.fetchBuffer(url);
    buffer = Buffer.isBuffer(out) ? out : out?.buffer;
  } else {
    const out = await webFetchBuffer(url, {
      timeoutMs: deps?.timeoutMs ?? TIMEOUT_MS,
      maxBytes: MAX_IMAGE_BYTES,
      fetchImpl: deps?.fetchImpl,
      label: "Image download"
    });
    buffer = out.buffer;
  }
  const ext = imageExt(buffer);
  const tmpPath = path.join(
    __dirname, "..", "tmp",
    `zkpackinfo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`
  );
  try {
    await fs.ensureDir(path.dirname(tmpPath));
    await fs.writeFile(tmpPath, buffer);
    return await ctx.message.reply({ body, attachment: fs.createReadStream(tmpPath) });
  } finally {
    await fs.remove(tmpPath).catch(() => {});
  }
}

// ---------- shared lookups ----------

// REST Countries v3.1 was deprecated (200 + success:false;
// v5 needs a key), so country data comes from the mledoze
// dataset it was built on, population from the World Bank,
// and the flag image from FlagCDN. The dataset is ~1.4MB,
// so it is cached in memory for 12h on real fetches only
// (mocked test deps always go through their fetchJson).
const COUNTRY_DATASET_URL =
  "https://raw.githubusercontent.com/mledoze/countries/master/countries.json";
let countryCache = null; // { at, list, population: Map }

async function countryDataset(deps) {
  const real = !(deps && typeof deps.fetchJson === "function");
  if (real && countryCache && Date.now() - countryCache.at < 12 * 60 * 60 * 1000)
    return countryCache.list;
  const data = await getJson(deps, COUNTRY_DATASET_URL, "Country data", {
    timeoutMs: deps?.timeoutMs ?? 20000
  });
  const list = reqArray(data, "country");
  if (real) countryCache = { at: Date.now(), list, population: new Map() };
  return list;
}

async function fetchPopulation(deps, cca2) {
  const real = !(deps && typeof deps.fetchJson === "function");
  if (real && countryCache?.population.has(cca2))
    return countryCache.population.get(cca2);
  const data = await getJson(
    deps,
    `https://api.worldbank.org/v2/country/${enc(cca2)}` +
      `/indicator/SP.POP.TOTL?format=json&per_page=5`,
    "World Bank"
  );
  const rows = Array.isArray(data?.[1]) ? data[1] : [];
  const hit = rows.find((row) => Number.isFinite(Number(row?.value)) && row.value !== null);
  const population = hit ? Number(hit.value) : null;
  if (real && countryCache) countryCache.population.set(cca2, population);
  return population;
}

async function fetchCountry(deps, name) {
  const list = await countryDataset(deps);
  const wanted = name.trim().toLowerCase();
  const country =
    list.find((c) =>
      String(c?.name?.common || "").toLowerCase() === wanted ||
      String(c?.name?.official || "").toLowerCase() === wanted ||
      String(c?.cca2 || "").toLowerCase() === wanted ||
      String(c?.cca3 || "").toLowerCase() === wanted) ||
    list.find((c) =>
      (Array.isArray(c?.altSpellings) ? c.altSpellings : [])
        .some((alt) => String(alt).toLowerCase() === wanted)) ||
    list.find((c) =>
      String(c?.name?.common || "").toLowerCase().includes(wanted) ||
      String(c?.name?.official || "").toLowerCase().includes(wanted));
  req(country?.name?.common, "country name");
  let population = Number.isFinite(Number(country.population)) && country.population != null
    ? Number(country.population)
    : null;
  if (population === null && country.cca2) {
    // Population is a bonus line: a World Bank failure
    // must not fail the whole country reply.
    try {
      population = await fetchPopulation(deps, country.cca2);
    } catch (_) {
      population = null;
    }
  }
  return {
    ...country,
    population,
    flags: {
      png: country.flags?.png ||
        (country.cca2 ? `https://flagcdn.com/w320/${country.cca2.toLowerCase()}.png` : undefined),
      svg: country.flags?.svg
    }
  };
}

function populationLine(country) {
  return country.population != null && Number.isFinite(Number(country.population))
    ? `Population: ${formatNumber(country.population)}`
    : null;
}

function currencyLines(country) {
  const entries = Object.entries(country.currencies || {});
  if (!entries.length) return null;
  return entries.map(([code, cur]) => `${cur?.name || code} (${code})`).join(", ");
}

async function geocode(deps, place) {
  const data = await getJson(
    deps,
    `https://geocoding-api.open-meteo.com/v1/search?name=${enc(place)}&count=1&language=en&format=json`,
    "Open-Meteo Geocoding"
  );
  const hit = reqArray(data?.results, "place")[0];
  return {
    name: req(hit.name, "place name"),
    country: hit.country || "",
    admin1: hit.admin1 || "",
    latitude: reqNum(hit.latitude, "latitude"),
    longitude: reqNum(hit.longitude, "longitude"),
    timezone: hit.timezone || ""
  };
}

function placeLabel(place) {
  return [place.name, place.admin1 !== place.name ? place.admin1 : "", place.country]
    .filter(Boolean).join(", ");
}

async function forecastDaily(deps, place, daily) {
  const data = await getJson(
    deps,
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      `&daily=${daily}&timezone=auto&forecast_days=1`,
    "Open-Meteo Forecast"
  );
  req(data?.daily, "daily forecast");
  return data;
}

// Open-Meteo forecast rate-limits shared IPs (429 daily
// limit live), so sun times fall back to sunrise-sunset.org
// in the place's own timezone.
async function sunTimes(deps, place) {
  try {
    const data = await forecastDaily(deps, place, "sunrise,sunset");
    const sunrise = req(reqArray(data.daily.sunrise, "sunrise")[0], "sunrise");
    const sunset = req(reqArray(data.daily.sunset, "sunset")[0], "sunset");
    return {
      date: String(sunrise).slice(0, 10),
      sunrise: String(sunrise).slice(11, 16),
      sunset: String(sunset).slice(11, 16),
      timezone: data.timezone || place.timezone || ""
    };
  } catch (_) {
    const tz = place.timezone ? `&tzid=${enc(place.timezone)}` : "";
    const data = await getJson(
      deps,
      `https://api.sunrise-sunset.org/json?lat=${place.latitude}` +
        `&lng=${place.longitude}&formatted=0${tz}`,
      "Sunrise-Sunset"
    );
    if (data?.status && data.status !== "OK") throw new Error("Sun times lookup failed");
    const sunrise = req(data?.results?.sunrise, "sunrise");
    const sunset = req(data?.results?.sunset, "sunset");
    return {
      date: String(sunrise).slice(0, 10),
      sunrise: String(sunrise).slice(11, 16),
      sunset: String(sunset).slice(11, 16),
      timezone: place.timezone || ""
    };
  }
}

async function cryptoPrice(deps, id) {
  const data = await getJson(
    deps,
    `https://api.coingecko.com/api/v3/simple/price?ids=${enc(id)}` +
      `&vs_currencies=usd,eur,bdt&include_24hr_change=true`,
    "CoinGecko"
  );
  const row = req(data?.[id], `${id} price`);
  reqNum(row.usd, "USD price");
  return row;
}

function cryptoLines(row) {
  const lines = [`Price: ${money(row.usd, "USD")}`];
  if (Number.isFinite(Number(row.eur))) lines.push(`EUR: ${money(row.eur, "EUR")}`);
  if (Number.isFinite(Number(row.bdt))) lines.push(`BDT: ${money(row.bdt, "BDT")}`);
  if (Number.isFinite(Number(row.usd_24h_change)))
    lines.push(`24h change: ${Number(row.usd_24h_change).toFixed(2)}%`);
  return lines;
}

// Jikan times out live (>20s), so anime/manga search
// uses the free no-key Kitsu API first (JSON:API Accept
// header required) and keeps Jikan as the fallback.
async function kitsuSearch(deps, kind, q) {
  const fields = kind === "anime"
    ? "canonicalTitle,titles,startDate,subtype,episodeCount,averageRating,status"
    : "canonicalTitle,titles,startDate,subtype,chapterCount,volumeCount,averageRating,status";
  const data = await getJson(
    deps,
    `https://kitsu.io/api/edge/${kind}?filter[text]=${enc(q)}` +
      `&page[limit]=5&fields[${kind}]=${fields}`,
    "Kitsu",
    { headers: { Accept: "application/vnd.api+json" } }
  );
  const rows = reqArray(data?.data, kind).slice(0, 5);
  return rows.map((row) => {
    const a = row?.attributes || {};
    const status = a.status === "current"
      ? (kind === "anime" ? "Airing" : "Publishing")
      : a.status
        ? a.status.charAt(0).toUpperCase() + a.status.slice(1)
        : "";
    return {
      title: req(a.titles?.en || a.canonicalTitle, `${kind} title`),
      year: String(a.startDate || "").slice(0, 4),
      type: a.subtype || "",
      episodes: a.episodeCount || null,
      chapters: a.chapterCount || null,
      volumes: a.volumeCount || null,
      score: Number.isFinite(Number(a.averageRating)) && a.averageRating !== null
        ? (Number(a.averageRating) / 10).toFixed(1)
        : null,
      status
    };
  });
}

// ---------- command registry ----------
// Each entry: description, guide, run(ctx, deps).
// run replies once, shows usage on missing args, and
// throws on any failure (onStart turns that into ❌).

const registry = {
  countryinfo: {
    description: "Country information",
    guide: "{pn} <country> — country information",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _countryinfo <country>");
      const c = await fetchCountry(deps, q);
      const languages = Object.values(c.languages || {}).join(", ");
      return replyBox(ctx, `${c.flag || ""} ${c.name.common}`.trim(), [
        c.name.official && c.name.official !== c.name.common ? `Official: ${c.name.official}` : null,
        Array.isArray(c.capital) && c.capital.length ? `Capital: ${c.capital.join(", ")}` : null,
        `Region: ${req(c.region, "region")}${c.subregion ? ` (${c.subregion})` : ""}`,
        populationLine(c),
        Number.isFinite(Number(c.area)) ? `Area: ${formatNumber(c.area)} km²` : null,
        currencyLines(c) ? `Currency: ${currencyLines(c)}` : null,
        languages ? `Languages: ${languages}` : null,
        Array.isArray(c.timezones) && c.timezones.length ? `Timezone: ${c.timezones[0]}` : null,
        c.cca2 ? `Code: ${c.cca2}` : null
      ]);
    }
  },

  capitalinfo: {
    description: "Capital city of a country",
    guide: "{pn} <country> — capital city of a country",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _capitalinfo <country>");
      const c = await fetchCountry(deps, q);
      const capital = reqArray(c.capital, "capital").join(", ");
      return replyBox(ctx, "Capital Info", [
        `Country: ${c.name.common}`,
        `Capital: ${capital}`,
        `Region: ${req(c.region, "region")}`,
        populationLine(c)
      ]);
    }
  },

  ipinfo: {
    description: "IP address information",
    guide: "{pn} [ip] — IP address information",
    async run(ctx, deps) {
      const ip = queryOf(ctx);
      if (ip && !/^[0-9a-fA-F:.]+$/.test(ip)) throw new Error("Invalid IP address");
      try {
        // ip-api (http only) times out live; ipwho.is is
        // the https free route, ip-api stays as fallback.
        const data = await getJson(deps, `https://ipwho.is/${enc(ip)}`, "ipwho.is");
        if (data?.success === false) throw new Error(data?.message || "IP lookup failed");
        const isp = data?.connection?.isp;
        const org = data?.connection?.org;
        return replyBox(ctx, "IP Info", [
          `IP: ${req(data?.ip, "ip")}`,
          `Country: ${req(data.country, "country")}`,
          data.region ? `Region: ${data.region}` : null,
          data.city ? `City: ${data.city}` : null,
          data.postal ? `ZIP: ${data.postal}` : null,
          Number.isFinite(Number(data.latitude)) && Number.isFinite(Number(data.longitude))
            ? `Location: ${data.latitude}, ${data.longitude}` : null,
          data.timezone?.id ? `Timezone: ${data.timezone.id}` : null,
          isp ? `ISP: ${isp}` : null,
          org && org !== isp ? `Org: ${org}` : null
        ]);
      } catch (_) {
        const fields = "status,message,country,regionName,city,zip,lat,lon,timezone,isp,org,query";
        const data = await getJson(deps, `http://ip-api.com/json/${enc(ip)}?fields=${fields}`, "ip-api");
        if (data?.status !== "success") throw new Error(data?.message || "IP lookup failed");
        return replyBox(ctx, "IP Info", [
          `IP: ${req(data.query, "ip")}`,
          `Country: ${req(data.country, "country")}`,
          data.regionName ? `Region: ${data.regionName}` : null,
          data.city ? `City: ${data.city}` : null,
          data.zip ? `ZIP: ${data.zip}` : null,
          Number.isFinite(Number(data.lat)) && Number.isFinite(Number(data.lon))
            ? `Location: ${data.lat}, ${data.lon}` : null,
          data.timezone ? `Timezone: ${data.timezone}` : null,
          data.isp ? `ISP: ${data.isp}` : null,
          data.org && data.org !== data.isp ? `Org: ${data.org}` : null
        ]);
      }
    }
  },

  domaininfo: {
    description: "Domain DNS records",
    guide: "{pn} <domain> — domain DNS records",
    async run(ctx, deps) {
      let domain = queryOf(ctx).toLowerCase()
        .replace(/^https?:\/\//, "").split("/")[0].trim();
      if (!domain) return usage(ctx, "Usage: _domaininfo <domain>");
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new Error("Invalid domain");
      const types = ["A", "MX", "NS"];
      const results = await Promise.all(types.map(async (type) => {
        const data = await getJson(
          deps,
          `https://dns.google/resolve?name=${enc(domain)}&type=${type}`,
          "Google DNS"
        );
        const answers = Array.isArray(data?.Answer) ? data.Answer : [];
        return answers.map((a) => String(a?.data || "").replace(/\.$/, "")).filter(Boolean);
      }));
      if (!results.some((r) => r.length)) throw new Error("No DNS records found");
      const lines = [`Domain: ${domain}`];
      types.forEach((type, i) => {
        if (results[i].length) lines.push(`${type}: ${results[i].slice(0, 5).join(", ")}`);
      });
      return replyBox(ctx, "Domain Info", lines);
    }
  },

  timezoneinfo: {
    description: "Timezone and local time of a place",
    guide: "{pn} <place> — timezone and local time",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _timezoneinfo <place>");
      const place = await geocode(deps, q);
      const tz = req(place.timezone, "timezone");
      const now = nowOf(deps);
      return replyBox(ctx, "Timezone Info", [
        `Place: ${placeLabel(place)}`,
        `Timezone: ${tz}`,
        `Local time: ${timeInZone(now, tz)}`,
        offsetInZone(now, tz) ? `Offset: ${offsetInZone(now, tz)}` : null
      ]);
    }
  },

  worldclock: {
    description: "Current time in major cities",
    guide: "{pn} [place] — world clock",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      const now = nowOf(deps);
      if (q) {
        const place = await geocode(deps, q);
        const tz = req(place.timezone, "timezone");
        return replyBox(ctx, "World Clock", [
          `Place: ${placeLabel(place)}`,
          `Timezone: ${tz}`,
          `Local time: ${timeInZone(now, tz)}`
        ]);
      }
      const cities = [
        ["Dhaka", "Asia/Dhaka"], ["Dubai", "Asia/Dubai"],
        ["London", "Europe/London"], ["Paris", "Europe/Paris"],
        ["New York", "America/New_York"], ["Los Angeles", "America/Los_Angeles"],
        ["Tokyo", "Asia/Tokyo"], ["Sydney", "Australia/Sydney"]
      ];
      return replyBox(ctx, "World Clock",
        cities.map(([city, tz]) => `${city}: ${timeInZone(now, tz)}`));
    }
  },

  cryptoprice: {
    description: "Cryptocurrency price",
    guide: "{pn} <coin> — cryptocurrency price, e.g. bitcoin",
    async run(ctx, deps) {
      const q = queryOf(ctx).toLowerCase().replace(/\s+/g, "-");
      if (!q) return usage(ctx, "Usage: _cryptoprice <coin>");
      if (!/^[a-z0-9-]+$/.test(q)) throw new Error("Invalid coin name");
      const row = await cryptoPrice(deps, q);
      return replyBox(ctx, `Crypto Price: ${q}`, cryptoLines(row));
    }
  },

  bitcoinprice: {
    description: "Bitcoin price",
    guide: "{pn} — Bitcoin price",
    async run(ctx, deps) {
      const row = await cryptoPrice(deps, "bitcoin");
      return replyBox(ctx, "Bitcoin (BTC)", cryptoLines(row));
    }
  },

  ethereumprice: {
    description: "Ethereum price",
    guide: "{pn} — Ethereum price",
    async run(ctx, deps) {
      const row = await cryptoPrice(deps, "ethereum");
      return replyBox(ctx, "Ethereum (ETH)", cryptoLines(row));
    }
  },

  goldprice: {
    description: "Gold price (Tether Gold token)",
    guide: "{pn} — gold price",
    async run(ctx, deps) {
      // No free no-key spot-gold API; Tether Gold (XAUT)
      // is a token backed 1:1 by one troy ounce of gold,
      // labelled honestly as such.
      const row = await cryptoPrice(deps, "tether-gold");
      const perGram = reqNum(row.usd, "USD price") / 31.1034768;
      return replyBox(ctx, "Gold Price", [
        "Source: Tether Gold (XAUT), 1 token = 1 troy ounce gold",
        ...cryptoLines(row),
        `Per gram: ${money(perGram, "USD")}`
      ]);
    }
  },

  airquality: {
    description: "Air quality of a city",
    guide: "{pn} <city> — air quality",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _airquality <city>");
      const place = await geocode(deps, q);
      const data = await getJson(
        deps,
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.latitude}` +
          `&longitude=${place.longitude}` +
          `&current=us_aqi,european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone`,
        "Open-Meteo Air Quality"
      );
      const cur = req(data?.current, "current air quality");
      const aqi = reqNum(cur.us_aqi, "US AQI");
      const label = aqi <= 50 ? "Good" : aqi <= 100 ? "Moderate"
        : aqi <= 150 ? "Unhealthy for sensitive groups" : aqi <= 200 ? "Unhealthy"
        : aqi <= 300 ? "Very unhealthy" : "Hazardous";
      const opt = (v, name, unit) =>
        Number.isFinite(Number(v)) && v !== null ? `${name}: ${v} ${unit}` : null;
      return replyBox(ctx, "Air Quality", [
        `Place: ${placeLabel(place)}`,
        `US AQI: ${aqi} (${label})`,
        opt(cur.european_aqi, "European AQI", ""),
        opt(cur.pm2_5, "PM2.5", "µg/m³"),
        opt(cur.pm10, "PM10", "µg/m³"),
        opt(cur.nitrogen_dioxide, "NO2", "µg/m³"),
        opt(cur.ozone, "Ozone", "µg/m³")
      ].map((l) => (l ? l.trim() : l)));
    }
  },

  uvindex: {
    description: "Today's maximum UV index of a city",
    guide: "{pn} <city> — UV index",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _uvindex <city>");
      const place = await geocode(deps, q);
      let uv;
      let date;
      try {
        const data = await forecastDaily(deps, place, "uv_index_max");
        uv = reqNum(reqArray(data.daily.uv_index_max, "UV index")[0], "UV index");
        date = data.daily.time?.[0];
      } catch (_) {
        // Open-Meteo forecast 429s on shared IPs; the
        // Current UV Index API is the free fallback. Its
        // hourly forecast gives today's remaining max.
        const data = await getJson(
          deps,
          `https://currentuvindex.com/api/v1/uvi?latitude=${place.latitude}` +
            `&longitude=${place.longitude}`,
          "Current UV Index"
        );
        const entries = [data?.now, ...(Array.isArray(data?.forecast) ? data.forecast : [])]
          .filter((entry) => entry && Number.isFinite(Number(entry.uvi)));
        if (!entries.length) throw new Error("No UV index in API response");
        const tz = place.timezone || "UTC";
        const localDate = (value) => new Intl.DateTimeFormat("en-CA", {
          timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit"
        }).format(new Date(value));
        date = localDate(nowOf(deps));
        const today = entries.filter((entry) => entry.time && localDate(entry.time) === date);
        const pool = today.length ? today : entries.slice(0, 24);
        uv = Math.max(...pool.map((entry) => Number(entry.uvi)));
      }
      const label = uv < 3 ? "Low" : uv < 6 ? "Moderate" : uv < 8 ? "High"
        : uv < 11 ? "Very high" : "Extreme";
      return replyBox(ctx, "UV Index", [
        `Place: ${placeLabel(place)}`,
        `Today max UV: ${uv} (${label})`,
        date ? `Date: ${date}` : null
      ]);
    }
  },

  sunriseinfo: {
    description: "Sunrise time of a city",
    guide: "{pn} <city> — sunrise time",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _sunriseinfo <city>");
      const place = await geocode(deps, q);
      const sun = await sunTimes(deps, place);
      return replyBox(ctx, "Sunrise Info", [
        `Place: ${placeLabel(place)}`,
        `Date: ${sun.date}`,
        `Sunrise: ${sun.sunrise}`,
        `Sunset: ${sun.sunset}`,
        sun.timezone ? `Timezone: ${sun.timezone}` : null
      ]);
    }
  },

  sunsetinfo: {
    description: "Sunset time of a city",
    guide: "{pn} <city> — sunset time",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _sunsetinfo <city>");
      const place = await geocode(deps, q);
      const sun = await sunTimes(deps, place);
      return replyBox(ctx, "Sunset Info", [
        `Place: ${placeLabel(place)}`,
        `Date: ${sun.date}`,
        `Sunset: ${sun.sunset}`,
        `Sunrise: ${sun.sunrise}`,
        sun.timezone ? `Timezone: ${sun.timezone}` : null
      ]);
    }
  },

  earthquake: {
    description: "Latest strong earthquakes",
    guide: "{pn} [min magnitude] — latest earthquakes",
    async run(ctx, deps) {
      const arg = queryOf(ctx);
      let minMag = 4.5;
      if (arg) {
        minMag = Number(arg);
        if (!Number.isFinite(minMag) || minMag < 0 || minMag > 10)
          throw new Error("Invalid magnitude");
      }
      const data = await getJson(
        deps,
        "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson",
        "USGS"
      );
      if (!Array.isArray(data?.features)) throw new Error("Missing earthquake data");
      const rows = data.features
        .filter((f) => Number(f?.properties?.mag) >= minMag)
        .sort((a, b) => Number(b.properties.mag) - Number(a.properties.mag))
        .slice(0, 5);
      if (!rows.length)
        return replyBox(ctx, "Earthquakes", [`No magnitude ${minMag}+ earthquakes in the last day.`]);
      const lines = [];
      rows.forEach((f, i) => {
        const p = f.properties;
        const depth = f.geometry?.coordinates?.[2];
        lines.push(`${i + 1}. M${reqNum(p.mag, "magnitude")} — ${req(p.place, "place")}`);
        lines.push(`   ${new Date(reqNum(p.time, "time")).toISOString().slice(0, 16).replace("T", " ")} UTC` +
          (Number.isFinite(Number(depth)) ? `, depth ${depth} km` : "") +
          (p.tsunami ? ", tsunami alert" : ""));
      });
      return replyBox(ctx, "Earthquakes (last day)", lines);
    }
  },

  booksearch: {
    description: "Search books",
    guide: "{pn} <title> — search books",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _booksearch <title>");
      const data = await getJson(
        deps,
        `https://openlibrary.org/search.json?title=${enc(q)}&limit=5` +
          `&fields=title,author_name,first_publish_year,edition_count`,
        "Open Library"
      );
      const docs = reqArray(data?.docs, "books").slice(0, 5);
      const lines = [];
      docs.forEach((doc, i) => {
        lines.push(`${i + 1}. ${req(doc.title, "book title")}` +
          (doc.first_publish_year ? ` (${doc.first_publish_year})` : ""));
        if (Array.isArray(doc.author_name) && doc.author_name.length)
          lines.push(`   Author: ${doc.author_name.slice(0, 2).join(", ")}`);
      });
      return replyBox(ctx, "Book Search", lines);
    }
  },

  moviesearch: {
    description: "Search movies",
    guide: "{pn} <title> — search movies",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _moviesearch <title>");
      try {
        // iTunes movie search now returns empty live, so
        // movies use the free no-key Cinemeta catalog;
        // iTunes stays as the fallback below.
        const data = await getJson(
          deps,
          `https://v3-cinemeta.strem.io/catalog/movie/top/search=${enc(q)}.json`,
          "Cinemeta"
        );
        const metas = reqArray(data?.metas, "movies").slice(0, 5);
        const lines = metas.map((movie, i) => {
          const year = String(movie?.releaseInfo || "").slice(0, 4);
          return `${i + 1}. ${req(movie?.name, "movie title")}` +
            (/^\d{4}$/.test(year) ? ` (${year})` : "");
        });
        return replyBox(ctx, "Movie Search", lines);
      } catch (_) {
        const data = await getJson(
          deps,
          `https://itunes.apple.com/search?term=${enc(q)}&media=movie&limit=5`,
          "iTunes Search"
        );
        const results = reqArray(data?.results, "movies").slice(0, 5);
        const lines = [];
        results.forEach((movie, i) => {
          const year = String(movie.releaseDate || "").slice(0, 4);
          lines.push(`${i + 1}. ${req(movie.trackName, "movie title")}${year ? ` (${year})` : ""}`);
          const meta = [movie.primaryGenreName, movie.contentAdvisoryRating, movie.country]
            .filter(Boolean).join(" • ");
          if (meta) lines.push(`   ${meta}`);
          if (Number.isFinite(Number(movie.trackTimeMillis)) && movie.trackTimeMillis)
            lines.push(`   Runtime: ${Math.round(movie.trackTimeMillis / 60000)} min`);
        });
        return replyBox(ctx, "Movie Search", lines);
      }
    }
  },

  tvsearch: {
    description: "Search TV shows",
    guide: "{pn} <title> — search TV shows",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _tvsearch <title>");
      const data = await getJson(
        deps,
        `https://api.tvmaze.com/search/shows?q=${enc(q)}`,
        "TVMaze"
      );
      const rows = reqArray(data, "TV shows").slice(0, 5);
      const lines = [];
      rows.forEach((row, i) => {
        const show = req(row?.show, "show");
        const year = String(show.premiered || "").slice(0, 4);
        lines.push(`${i + 1}. ${req(show.name, "show name")}${year ? ` (${year})` : ""}`);
        const meta = [
          Array.isArray(show.genres) && show.genres.length ? show.genres.join(", ") : "",
          show.status || "",
          Number.isFinite(Number(show.rating?.average)) && show.rating?.average !== null
            ? `Rating ${show.rating.average}` : ""
        ].filter(Boolean).join(" • ");
        if (meta) lines.push(`   ${meta}`);
      });
      return replyBox(ctx, "TV Search", lines);
    }
  },

  animesearch: {
    description: "Search anime",
    guide: "{pn} <title> — search anime",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _animesearch <title>");
      let rows;
      try {
        rows = await kitsuSearch(deps, "anime", q);
      } catch (_) {
        const data = await getJson(
          deps,
          `https://api.jikan.moe/v4/anime?q=${enc(q)}&limit=5&sfw=true`,
          "Jikan"
        );
        rows = reqArray(data?.data, "anime").slice(0, 5).map((anime) => ({
          title: req(anime.title, "anime title"),
          year: anime.year || String(anime.aired?.from || "").slice(0, 4),
          type: anime.type || "",
          episodes: anime.episodes || null,
          score: Number.isFinite(Number(anime.score)) && anime.score !== null
            ? anime.score : null,
          status: anime.status || ""
        }));
      }
      const lines = [];
      rows.forEach((anime, i) => {
        lines.push(`${i + 1}. ${anime.title}${anime.year ? ` (${anime.year})` : ""}`);
        const meta = [
          anime.type || "",
          anime.episodes ? `${anime.episodes} episodes` : "",
          anime.score !== null && anime.score !== undefined ? `Score ${anime.score}` : "",
          anime.status || ""
        ].filter(Boolean).join(" • ");
        if (meta) lines.push(`   ${meta}`);
      });
      return replyBox(ctx, "Anime Search", lines);
    }
  },

  mangasearch: {
    description: "Search manga",
    guide: "{pn} <title> — search manga",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _mangasearch <title>");
      let rows;
      try {
        rows = await kitsuSearch(deps, "manga", q);
      } catch (_) {
        const data = await getJson(
          deps,
          `https://api.jikan.moe/v4/manga?q=${enc(q)}&limit=5&sfw=true`,
          "Jikan"
        );
        rows = reqArray(data?.data, "manga").slice(0, 5).map((manga) => ({
          title: req(manga.title, "manga title"),
          author: Array.isArray(manga.authors) && manga.authors[0]?.name
            ? manga.authors[0].name : "",
          chapters: manga.chapters || null,
          volumes: manga.volumes || null,
          score: Number.isFinite(Number(manga.score)) && manga.score !== null
            ? manga.score : null,
          status: manga.status || ""
        }));
      }
      const lines = [];
      rows.forEach((manga, i) => {
        lines.push(`${i + 1}. ${manga.title}`);
        const meta = [
          manga.author || "",
          manga.chapters ? `${manga.chapters} chapters` : "",
          manga.volumes ? `${manga.volumes} volumes` : "",
          manga.score !== null && manga.score !== undefined ? `Score ${manga.score}` : "",
          manga.status || ""
        ].filter(Boolean).join(" • ");
        if (meta) lines.push(`   ${meta}`);
      });
      return replyBox(ctx, "Manga Search", lines);
    }
  },

  pokemoninfo: {
    description: "Pokemon information",
    guide: "{pn} <name or id> — Pokemon information",
    async run(ctx, deps) {
      const q = queryOf(ctx).toLowerCase().replace(/\s+/g, "-");
      if (!q) return usage(ctx, "Usage: _pokemoninfo <name or id>");
      if (!/^[a-z0-9-]+$/.test(q)) throw new Error("Invalid Pokemon name");
      const data = await getJson(
        deps,
        `https://pokeapi.co/api/v2/pokemon/${enc(q)}`,
        "PokeAPI"
      );
      const name = req(data?.name, "pokemon name");
      const types = reqArray(data.types, "types")
        .map((t) => t?.type?.name).filter(Boolean).join(", ");
      const abilities = (Array.isArray(data.abilities) ? data.abilities : [])
        .map((a) => a?.ability?.name).filter(Boolean).join(", ");
      const stat = (key) => {
        const row = (Array.isArray(data.stats) ? data.stats : [])
          .find((s) => s?.stat?.name === key);
        return row ? reqNum(row.base_stat, `${key} stat`) : null;
      };
      const lines = [
        `Name: ${name} (#${reqNum(data.id, "pokemon id")})`,
        `Type: ${req(types, "types")}`,
        Number.isFinite(Number(data.height)) ? `Height: ${data.height / 10} m` : null,
        Number.isFinite(Number(data.weight)) ? `Weight: ${data.weight / 10} kg` : null,
        abilities ? `Abilities: ${abilities}` : null,
        stat("hp") !== null
          ? `HP ${stat("hp")} • Attack ${stat("attack")} • Defense ${stat("defense")} • Speed ${stat("speed")}`
          : null
      ];
      const sprite = data.sprites?.other?.["official-artwork"]?.front_default
        || data.sprites?.front_default;
      const body = simpleBox("Pokemon Info", lines.filter(Boolean));
      if (sprite) return sendImage(ctx, deps, sprite, body);
      return ctx.message.reply(body);
    }
  },

  dogpic: {
    description: "Random dog picture",
    guide: "{pn} [breed] — random dog picture",
    async run(ctx, deps) {
      const breed = queryOf(ctx).toLowerCase().replace(/\s+/g, "/");
      if (breed && !/^[a-z/]+$/.test(breed)) throw new Error("Invalid breed");
      const url = breed
        ? `https://dog.ceo/api/breed/${breed}/images/random`
        : "https://dog.ceo/api/breeds/image/random";
      const data = await getJson(deps, url, "Dog CEO");
      if (data?.status !== "success") throw new Error("Dog picture lookup failed");
      return sendImage(ctx, deps, req(data.message, "dog image"),
        simpleBox("Dog Picture", [breed ? `Breed: ${breed.replace("/", " ")}` : "Random dog"]));
    }
  },

  catpic: {
    description: "Random cat picture",
    guide: "{pn} — random cat picture",
    async run(ctx, deps) {
      const data = await getJson(deps, "https://api.thecatapi.com/v1/images/search", "TheCatAPI");
      const hit = reqArray(data, "cat picture")[0];
      return sendImage(ctx, deps, req(hit?.url, "cat image"),
        simpleBox("Cat Picture", ["Random cat"]));
    }
  },

  foxpic: {
    description: "Random fox picture",
    guide: "{pn} — random fox picture",
    async run(ctx, deps) {
      const data = await getJson(deps, "https://randomfox.ca/floof/", "RandomFox");
      return sendImage(ctx, deps, req(data?.image, "fox image"),
        simpleBox("Fox Picture", ["Random fox"]));
    }
  },

  duckpic: {
    description: "Random duck picture",
    guide: "{pn} — random duck picture",
    async run(ctx, deps) {
      const data = await getJson(deps, "https://random-d.uk/api/v2/random", "random-d.uk");
      // The API returns an http:// image URL that times
      // out live; the same path works over https.
      const url = req(data?.url, "duck image")
        .replace(/^http:\/\/(random-d\.uk\/)/, "https://$1");
      return sendImage(ctx, deps, url,
        simpleBox("Duck Picture", ["Random duck"]));
    }
  },

  apod: {
    description: "NASA Astronomy Picture of the Day",
    guide: "{pn} [YYYY-MM-DD] — NASA picture of the day",
    async run(ctx, deps) {
      const date = queryOf(ctx);
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid date");
      const env = deps?.env || process.env;
      const key = env.NASA_API_KEY || "DEMO_KEY";
      const data = await getJson(
        deps,
        `https://api.nasa.gov/planetary/apod?api_key=${enc(key)}` +
          (date ? `&date=${enc(date)}` : ""),
        "NASA APOD"
      );
      const title = req(data?.title, "APOD title");
      const lines = [
        `Title: ${title}`,
        data.date ? `Date: ${data.date}` : null,
        data.explanation ? truncate(data.explanation, 600) : null,
        data.copyright ? `Credit: ${cleanText(data.copyright)}` : null
      ].filter(Boolean);
      const body = simpleBox("NASA Picture of the Day", lines);
      if (data.media_type === "image")
        return sendImage(ctx, deps, req(data.url, "APOD image"), body);
      if (data.url) lines.push(`Video: ${data.url}`);
      return ctx.message.reply(simpleBox("NASA Picture of the Day", lines));
    }
  },

  isslocation: {
    description: "Current ISS location",
    guide: "{pn} — current ISS location",
    async run(ctx, deps) {
      const data = await getJson(
        deps,
        "https://api.wheretheiss.at/v1/satellites/25544",
        "Where The ISS At"
      );
      return replyBox(ctx, "ISS Location", [
        `Latitude: ${reqNum(data?.latitude, "latitude").toFixed(2)}`,
        `Longitude: ${reqNum(data?.longitude, "longitude").toFixed(2)}`,
        Number.isFinite(Number(data.altitude)) ? `Altitude: ${Number(data.altitude).toFixed(0)} km` : null,
        Number.isFinite(Number(data.velocity)) ? `Speed: ${formatNumber(Math.round(data.velocity))} km/h` : null,
        data.visibility ? `Visibility: ${data.visibility}` : null
      ]);
    }
  },

  peopleinspace: {
    description: "People currently in space",
    guide: "{pn} — people currently in space",
    async run(ctx, deps) {
      // Open Notify is flaky (first call timed out live,
      // retry answered in ~3s), so try twice before ❌.
      let data;
      try {
        data = await getJson(deps, "http://api.open-notify.org/astros.json", "Open Notify");
      } catch (_) {
        data = await getJson(deps, "http://api.open-notify.org/astros.json", "Open Notify");
      }
      if (data?.message && data.message !== "success") throw new Error("Space data lookup failed");
      const people = reqArray(data?.people, "people in space");
      const lines = [`Total: ${reqNum(data.number, "people count")}`];
      people.slice(0, 15).forEach((person, i) => {
        lines.push(`${i + 1}. ${req(person?.name, "astronaut name")}` +
          (person.craft ? ` (${person.craft})` : ""));
      });
      return replyBox(ctx, "People in Space", lines);
    }
  },

  randomuser: {
    description: "Random fake user profile",
    guide: "{pn} — random fake user profile",
    async run(ctx, deps) {
      const data = await getJson(deps, "https://randomuser.me/api/", "RandomUser");
      const user = reqArray(data?.results, "random user")[0];
      const name = [user?.name?.title, user?.name?.first, user?.name?.last]
        .filter(Boolean).join(" ");
      return replyBox(ctx, "Random User", [
        `Name: ${req(name, "user name")}`,
        user.gender ? `Gender: ${user.gender}` : null,
        Number.isFinite(Number(user.dob?.age)) ? `Age: ${user.dob.age}` : null,
        user.location?.city || user.location?.country
          ? `Location: ${[user.location.city, user.location.state, user.location.country].filter(Boolean).join(", ")}`
          : null,
        user.login?.username ? `Username: ${user.login.username}` : null,
        user.nat ? `Nationality: ${user.nat}` : null
      ]);
    }
  },

  universitysearch: {
    description: "Search universities",
    guide: "{pn} <name> — search universities",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _universitysearch <name>");
      let rows;
      try {
        // Hipolabs times out live (http and https), so
        // search uses the free no-key ROR registry first.
        const data = await getJson(
          deps,
          `https://api.ror.org/v2/organizations?query=${enc(q)}&filter=types:education`,
          "ROR"
        );
        rows = reqArray(data?.items, "universities").slice(0, 5).map((item) => {
          const names = Array.isArray(item?.names) ? item.names : [];
          const display = names.find((n) =>
            Array.isArray(n?.types) && n.types.includes("ror_display"));
          const geo = item?.locations?.[0]?.geonames_details || {};
          return {
            name: req(display?.value || names[0]?.value, "university name"),
            country: geo.country_name || "",
            code: geo.country_code || ""
          };
        });
      } catch (_) {
        const data = await getJson(
          deps,
          `http://universities.hipolabs.com/search?name=${enc(q)}`,
          "Hipolabs Universities"
        );
        rows = reqArray(data, "universities").slice(0, 5).map((uni) => ({
          name: req(uni?.name, "university name"),
          country: uni.country || "",
          code: uni.alpha_two_code || ""
        }));
      }
      const lines = [];
      rows.forEach((uni, i) => {
        lines.push(`${i + 1}. ${uni.name}`);
        const meta = [uni.country, uni.code].filter(Boolean).join(" • ");
        if (meta) lines.push(`   ${meta}`);
      });
      return replyBox(ctx, "University Search", lines);
    }
  },

  githubuser: {
    description: "GitHub user information",
    guide: "{pn} <username> — GitHub user information",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _githubuser <username>");
      if (!/^[a-zA-Z0-9-]+$/.test(q)) throw new Error("Invalid GitHub username");
      try {
        const data = await getJson(deps, `https://api.github.com/users/${enc(q)}`, "GitHub API");
        return replyBox(ctx, "GitHub User", [
          `Username: ${req(data?.login, "GitHub login")}`,
          data.name ? `Name: ${data.name}` : null,
          data.bio ? truncate(data.bio, 200) : null,
          `Public repos: ${reqNum(data.public_repos, "public repos")}`,
          `Followers: ${formatNumber(reqNum(data.followers, "followers"))}`,
          `Following: ${formatNumber(reqNum(data.following, "following"))}`,
          data.location ? `Location: ${data.location}` : null,
          data.company ? `Company: ${data.company}` : null,
          data.created_at ? `Joined: ${String(data.created_at).slice(0, 10)}` : null
        ]);
      } catch (_) {
        // The unauthenticated API rate-limits shared IPs
        // (403 live), so fall back to the public profile
        // page and parse the same fields from its HTML.
        const html = await getText(deps, `https://github.com/${enc(q)}`, "GitHub profile");
        const grab = (re) => {
          const match = String(html || "").match(re);
          return match ? decodeEntities(cleanText(match[1])) : "";
        };
        const username = grab(/property="profile:username" content="([^"]*)"/);
        if (!username || username.toLowerCase() !== q.toLowerCase())
          throw new Error("GitHub profile not found");
        const repos = grab(/property="og:description" content="[^"]*? has ([\d,]+) repositor/);
        const followers = grab(/<span class="text-bold color-fg-default">([^<]+)<\/span>\s*followers/);
        const following = grab(/<span class="text-bold color-fg-default">([^<]+)<\/span>\s*following/);
        if (!repos && !followers) throw new Error("GitHub profile data missing");
        const name = grab(/itemprop="name"[^>]*>([^<]*)</);
        const bio = grab(/data-bio-text="([^"]*)"/);
        const location = grab(/itemprop="homeLocation"[^>]*aria-label="Home location: ([^"]*)"/);
        const company = grab(/itemprop="worksFor"[^>]*aria-label="Organization: ([^"]*)"/);
        return replyBox(ctx, "GitHub User", [
          `Username: ${username}`,
          name ? `Name: ${name}` : null,
          bio ? truncate(bio, 200) : null,
          repos ? `Public repos: ${repos}` : null,
          followers ? `Followers: ${followers}` : null,
          following ? `Following: ${following}` : null,
          location ? `Location: ${location}` : null,
          company ? `Company: ${company}` : null
        ]);
      }
    }
  },

  npmsearch: {
    description: "Search npm packages",
    guide: "{pn} <package> — search npm packages",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _npmsearch <package>");
      const data = await getJson(
        deps,
        `https://registry.npmjs.org/-/v1/search?text=${enc(q)}&size=5`,
        "npm Registry"
      );
      const rows = reqArray(data?.objects, "npm packages").slice(0, 5);
      const lines = [];
      rows.forEach((row, i) => {
        const pkg = req(row?.package, "package");
        lines.push(`${i + 1}. ${req(pkg.name, "package name")}` +
          (pkg.version ? `@${pkg.version}` : ""));
        if (pkg.description) lines.push(`   ${truncate(pkg.description, 140)}`);
      });
      return replyBox(ctx, "npm Search", lines);
    }
  },

  wikisearch: {
    description: "Search Wikipedia",
    guide: "{pn} <query> — search Wikipedia",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _wikisearch <query>");
      const data = await getJson(
        deps,
        `https://en.wikipedia.org/w/api.php?action=query&list=search` +
          `&srsearch=${enc(q)}&srlimit=5&format=json`,
        "Wikipedia API"
      );
      const rows = reqArray(data?.query?.search, "Wikipedia results").slice(0, 5);
      const lines = [];
      rows.forEach((row, i) => {
        lines.push(`${i + 1}. ${req(row?.title, "article title")}`);
        const snippet = decodeEntities(cleanText(row.snippet || ""));
        if (snippet) lines.push(`   ${truncate(snippet, 180)}`);
      });
      return replyBox(ctx, "Wikipedia Search", lines);
    }
  },

  urbandictionary: {
    description: "Urban Dictionary definition",
    guide: "{pn} <term> — Urban Dictionary definition",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _urbandictionary <term>");
      const data = await getJson(
        deps,
        `https://api.urbandictionary.com/v0/define?term=${enc(q)}`,
        "Urban Dictionary"
      );
      const hit = reqArray(data?.list, "definitions")[0];
      const clean = (text) => cleanText(String(text || "").replace(/[[\]]/g, ""));
      return replyBox(ctx, "Urban Dictionary", [
        `Word: ${req(hit?.word, "word")}`,
        truncate(clean(req(hit.definition, "definition")), 500),
        hit.example ? `Example: ${truncate(clean(hit.example), 200)}` : null,
        Number.isFinite(Number(hit.thumbs_up))
          ? `Likes: ${formatNumber(hit.thumbs_up)} • Dislikes: ${formatNumber(hit.thumbs_down || 0)}`
          : null,
        hit.author ? `Author: ${hit.author}` : null
      ]);
    }
  },

  holidayinfo: {
    description: "Public holidays of a country",
    guide: "{pn} <country code> [year] — public holidays, e.g. BD",
    async run(ctx, deps) {
      const args = ctx.args || [];
      const code = String(args[0] || "").toUpperCase();
      if (!code) return usage(ctx, "Usage: _holidayinfo <country code> [year]");
      if (!/^[A-Z]{2}$/.test(code)) throw new Error("Invalid country code");
      const now = nowOf(deps);
      const year = args[1] ? Number(args[1]) : now.getUTCFullYear();
      if (!Number.isInteger(year) || year < 2000 || year > 2100)
        throw new Error("Invalid year");
      const data = await getJson(
        deps,
        `https://date.nager.at/api/v3/PublicHolidays/${year}/${code}`,
        "Nager.Date"
      );
      if (!Array.isArray(data)) throw new Error("Missing holiday data");
      let rows = [...data].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      if (year === now.getUTCFullYear()) {
        const today = now.toISOString().slice(0, 10);
        rows = rows.filter((row) => String(row.date) >= today);
      }
      if (!rows.length)
        return replyBox(ctx, "Holiday Info", [`No more ${code} public holidays in ${year}.`]);
      const lines = [`Country: ${code} (${year})`];
      rows.slice(0, 8).forEach((row) => {
        lines.push(`${req(row.date, "holiday date")} — ${req(row.name, "holiday name")}` +
          (row.localName && row.localName !== row.name ? ` (${row.localName})` : ""));
      });
      return replyBox(ctx, "Holiday Info", lines);
    }
  },

  flaginfo: {
    description: "Flag of a country",
    guide: "{pn} <country> — flag of a country",
    async run(ctx, deps) {
      const q = queryOf(ctx);
      if (!q) return usage(ctx, "Usage: _flaginfo <country>");
      const c = await fetchCountry(deps, q);
      const body = simpleBox("Flag Info", [
        `Country: ${c.name.common}${c.flag ? ` ${c.flag}` : ""}`,
        Array.isArray(c.capital) && c.capital.length ? `Capital: ${c.capital.join(", ")}` : null,
        `Region: ${req(c.region, "region")}`,
        c.cca2 ? `Code: ${c.cca2}` : null
      ].filter(Boolean));
      return sendImage(ctx, deps, req(c.flags?.png || c.flags?.svg, "flag image"), body);
    }
  },

  currencylist: {
    description: "List of currency codes",
    guide: "{pn} [search] — list of currency codes",
    async run(ctx, deps) {
      const q = queryOf(ctx).toLowerCase();
      let entries;
      try {
        // Frankfurter v1 lists only ~30 currencies (no
        // BDT); v2 has the full list including taka.
        const data = await getJson(
          deps, "https://api.frankfurter.dev/v2/currencies", "Frankfurter");
        if (!Array.isArray(data)) throw new Error("Missing currency data");
        const byCode = new Map();
        for (const row of data) {
          if (row?.type !== "currency") continue;
          if (!/^[A-Z]{3}$/.test(row.iso_code || "") || typeof row.name !== "string") continue;
          const prev = byCode.get(row.iso_code);
          if (!prev || String(row.end_date || "") > String(prev.end_date || ""))
            byCode.set(row.iso_code, row);
        }
        entries = [...byCode.values()].map((row) => [row.iso_code, row.name]);
        if (!entries.length) throw new Error("Missing currency data");
      } catch (_) {
        const data = await getJson(deps, "https://api.frankfurter.app/currencies", "Frankfurter");
        if (!data || typeof data !== "object" || Array.isArray(data))
          throw new Error("Missing currency data");
        entries = Object.entries(data)
          .filter(([code, name]) => /^[A-Z]{3}$/.test(code) && typeof name === "string");
      }
      if (q)
        entries = entries.filter(([code, name]) =>
          code.toLowerCase().includes(q) || name.toLowerCase().includes(q));
      if (!entries.length) throw new Error("No currencies found");
      entries.sort(([a], [b]) => a.localeCompare(b));
      return replyBox(ctx, "Currency List", [
        `Total: ${entries.length}`,
        ...entries.map(([code, name]) => `${code} — ${name}`)
      ]);
    }
  }
};

const names = Object.keys(registry);

function command(name) {
  const entry = registry[name];
  if (!entry) throw new Error(`Unknown info command: ${name}`);
  async function onStart(ctx) {
    try {
      return await entry.run(ctx, {});
    } catch (_) {
      // Failure is a ❌ reaction only, never error text.
      try {
        if (ctx.message && typeof ctx.message.reaction === "function")
          await ctx.message.reaction("❌", ctx.event?.messageID);
      } catch (_) { /* reaction is best-effort */ }
      return undefined;
    }
  }
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 5,
      role: 0,
      description: { en: entry.description },
      shortDescription: entry.description,
      longDescription: entry.description,
      category: "info",
      guide: { en: entry.guide }
    },
    onStart,
    _test: {
      run(ctx, deps = {}) {
        return entry.run(ctx, deps);
      }
    }
  };
}

module.exports = {
  command,
  registry,
  names,
  APIS,
  _test: { registry, names, APIS }
};
