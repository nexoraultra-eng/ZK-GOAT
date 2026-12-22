"use strict";

/**
 * ZK Bot v3.4.0 pack D — info/API commands.
 * Mocked fetch per command: success with fixtures shaped
 * like the real APIs, failure (fetch throws / bad shape
 * -> throws, no reply), and usage on missing args.
 *
 * Run: node --test tests/zk-v340-packinfo.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");
const pack = require(path.join(FORK, "scripts/cmds/assets/zkPackInfo.js"));
const { registry, names, APIS } = pack._test;

const EXPECTED = (
  "countryinfo capitalinfo ipinfo domaininfo timezoneinfo worldclock " +
  "cryptoprice bitcoinprice ethereumprice goldprice airquality uvindex " +
  "sunriseinfo sunsetinfo earthquake booksearch moviesearch tvsearch " +
  "animesearch mangasearch pokemoninfo dogpic catpic foxpic duckpic apod " +
  "isslocation peopleinspace randomuser universitysearch githubuser " +
  "npmsearch wikisearch urbandictionary holidayinfo flaginfo currencylist"
).split(" ");

// Commands that must show usage with no arguments.
const NEEDS_ARGS = [
  "countryinfo", "capitalinfo", "domaininfo", "timezoneinfo",
  "cryptoprice", "airquality", "uvindex", "sunriseinfo", "sunsetinfo",
  "booksearch", "moviesearch", "tvsearch", "animesearch", "mangasearch",
  "pokemoninfo", "universitysearch", "githubuser", "npmsearch",
  "wikisearch", "urbandictionary", "holidayinfo", "flaginfo"
];

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(2000, 1)
]);

// mledoze dataset shape (no population, no flag image —
// population comes from the World Bank, flag from FlagCDN).
const countryFixture = [{
  name: { common: "Bangladesh", official: "People's Republic of Bangladesh" },
  capital: ["Dhaka"],
  region: "Asia",
  subregion: "Southern Asia",
  currencies: { BDT: { name: "Bangladeshi taka", symbol: "৳" } },
  languages: { ben: "Bengali" },
  cca2: "BD",
  cca3: "BGD",
  altSpellings: ["BD"],
  flag: "🇧🇩",
  area: 147570,
  timezones: ["UTC+06:00"]
}];

const populationFixture = [
  { page: 1, pages: 1, per_page: 5, total: 1 },
  [{ indicator: { id: "SP.POP.TOTL" }, country: { id: "BD" }, date: "2025", value: 173562364 }]
];

const countryRoutes = [
  ["mledoze/countries", countryFixture],
  ["api.worldbank.org", populationFixture]
];

const geocodeFixture = {
  results: [{
    name: "Dhaka", latitude: 23.7104, longitude: 90.40744,
    country: "Bangladesh", admin1: "Dhaka Division", timezone: "Asia/Dhaka"
  }]
};

const forecastFixture = {
  timezone: "Asia/Dhaka",
  daily: {
    time: ["2026-12-22"],
    uv_index_max: [5.4],
    sunrise: ["2026-12-22T06:38"],
    sunset: ["2026-12-22T17:22"]
  }
};

const cryptoFixture = (id, usd) => ({
  [id]: { usd, eur: usd * 0.92, bdt: usd * 122, usd_24h_change: 1.25 }
});

// Per command: args, url-substring -> fixture routes,
// expected text, image flag.
const CASES = {
  countryinfo: {
    args: ["Bangladesh"],
    routes: countryRoutes,
    expect: /Bangladesh[\s\S]*Capital: Dhaka[\s\S]*Population: 173,562,364/
  },
  capitalinfo: {
    args: ["Bangladesh"],
    routes: countryRoutes,
    expect: /Capital: Dhaka/
  },
  ipinfo: {
    args: ["8.8.8.8"],
    routes: [["ipwho.is", {
      ip: "8.8.8.8", success: true, country: "United States",
      region: "Virginia", city: "Ashburn", postal: "20149",
      latitude: 39.03, longitude: -77.5,
      timezone: { id: "America/New_York" },
      connection: { isp: "Google LLC", org: "Google Public DNS" }
    }]],
    expect: /IP: 8\.8\.8\.8[\s\S]*City: Ashburn/
  },
  domaininfo: {
    args: ["example.com"],
    routes: [
      ["type=MX", { Status: 0, Answer: [{ name: "example.com.", type: 15, data: "10 mail.example.com." }] }],
      ["type=NS", { Status: 0, Answer: [{ name: "example.com.", type: 2, data: "ns1.example.com." }] }],
      ["type=A", { Status: 0, Answer: [{ name: "example.com.", type: 1, data: "93.184.215.14" }] }]
    ],
    expect: /A: 93\.184\.215\.14[\s\S]*MX: 10 mail\.example\.com/
  },
  timezoneinfo: {
    args: ["Dhaka"],
    routes: [["geocoding-api.open-meteo.com", geocodeFixture]],
    expect: /Timezone: Asia\/Dhaka[\s\S]*Local time:/
  },
  worldclock: {
    args: [],
    routes: [],
    expect: /Dhaka:[\s\S]*London:[\s\S]*Tokyo:/
  },
  cryptoprice: {
    args: ["bitcoin"],
    routes: [["api.coingecko.com", cryptoFixture("bitcoin", 97000)]],
    expect: /Price: USD 97,000[\s\S]*24h change: 1\.25%/
  },
  bitcoinprice: {
    args: [],
    routes: [["api.coingecko.com", cryptoFixture("bitcoin", 97000)]],
    expect: /Bitcoin \(BTC\)[\s\S]*USD 97,000/
  },
  ethereumprice: {
    args: [],
    routes: [["api.coingecko.com", cryptoFixture("ethereum", 3400)]],
    expect: /Ethereum \(ETH\)[\s\S]*USD 3,400/
  },
  goldprice: {
    args: [],
    routes: [["api.coingecko.com", cryptoFixture("tether-gold", 2650)]],
    expect: /Tether Gold \(XAUT\)[\s\S]*Per gram: USD/
  },
  airquality: {
    args: ["Dhaka"],
    routes: [
      ["geocoding-api.open-meteo.com", geocodeFixture],
      ["air-quality-api.open-meteo.com", {
        current: {
          time: "2026-12-22T10:00", us_aqi: 168, european_aqi: 92,
          pm2_5: 88.4, pm10: 120.1, nitrogen_dioxide: 41.2, ozone: 30.5
        }
      }]
    ],
    expect: /US AQI: 168 \(Unhealthy\)[\s\S]*PM2\.5: 88\.4/
  },
  uvindex: {
    args: ["Dhaka"],
    routes: [
      ["geocoding-api.open-meteo.com", geocodeFixture],
      ["api.open-meteo.com/v1/forecast", forecastFixture]
    ],
    expect: /Today max UV: 5\.4 \(Moderate\)/
  },
  sunriseinfo: {
    args: ["Dhaka"],
    routes: [
      ["geocoding-api.open-meteo.com", geocodeFixture],
      ["api.open-meteo.com/v1/forecast", forecastFixture]
    ],
    expect: /Sunrise: 06:38/
  },
  sunsetinfo: {
    args: ["Dhaka"],
    routes: [
      ["geocoding-api.open-meteo.com", geocodeFixture],
      ["api.open-meteo.com/v1/forecast", forecastFixture]
    ],
    expect: /Sunset: 17:22/
  },
  earthquake: {
    args: [],
    routes: [["earthquake.usgs.gov", {
      type: "FeatureCollection",
      features: [{
        properties: {
          mag: 5.6, place: "10km SSE of Example Town", time: 1766361600000,
          tsunami: 0, type: "earthquake"
        },
        geometry: { type: "Point", coordinates: [90.4, 23.7, 35.2] }
      }]
    }]],
    expect: /M5\.6 — 10km SSE of Example Town[\s\S]*depth 35\.2 km/
  },
  booksearch: {
    args: ["Harry", "Potter"],
    routes: [["openlibrary.org", {
      numFound: 1,
      docs: [{
        title: "Harry Potter and the Philosopher's Stone",
        author_name: ["J. K. Rowling"], first_publish_year: 1997, edition_count: 120
      }]
    }]],
    expect: /1\. Harry Potter and the Philosopher's Stone \(1997\)[\s\S]*Author: J\. K\. Rowling/
  },
  moviesearch: {
    args: ["Inception"],
    routes: [["v3-cinemeta.strem.io", {
      metas: [{
        id: "tt1375666", type: "movie", name: "Inception", releaseInfo: "2010"
      }]
    }]],
    expect: /1\. Inception \(2010\)/
  },
  tvsearch: {
    args: ["Breaking", "Bad"],
    routes: [["api.tvmaze.com", [{
      score: 0.99,
      show: {
        name: "Breaking Bad", genres: ["Drama", "Crime"], status: "Ended",
        premiered: "2008-01-20", rating: { average: 9.2 }
      }
    }]]],
    expect: /1\. Breaking Bad \(2008\)[\s\S]*Rating 9\.2/
  },
  animesearch: {
    args: ["Naruto"],
    routes: [["kitsu.io/api/edge/anime", {
      data: [{
        id: "11", type: "anime",
        attributes: {
          canonicalTitle: "Naruto", titles: { en: "Naruto" },
          startDate: "2002-10-03", subtype: "TV", episodeCount: 220,
          averageRating: "80.23", status: "finished"
        }
      }]
    }]],
    expect: /1\. Naruto \(2002\)[\s\S]*220 episodes[\s\S]*Score 8\.0/
  },
  mangasearch: {
    args: ["One", "Piece"],
    routes: [["kitsu.io/api/edge/manga", {
      data: [{
        id: "38", type: "manga",
        attributes: {
          canonicalTitle: "One Piece", titles: { en: "One Piece" },
          startDate: "1997-07-22", subtype: "manga", chapterCount: 1100,
          volumeCount: 108, averageRating: "92.0", status: "current"
        }
      }]
    }]],
    expect: /1\. One Piece[\s\S]*1100 chapters[\s\S]*Score 9\.2[\s\S]*Publishing/
  },
  pokemoninfo: {
    args: ["pikachu"],
    image: true,
    routes: [["pokeapi.co", {
      id: 25, name: "pikachu", height: 4, weight: 60,
      types: [{ slot: 1, type: { name: "electric" } }],
      abilities: [{ ability: { name: "static" } }],
      stats: [
        { base_stat: 35, stat: { name: "hp" } },
        { base_stat: 55, stat: { name: "attack" } },
        { base_stat: 40, stat: { name: "defense" } },
        { base_stat: 90, stat: { name: "speed" } }
      ],
      sprites: {
        front_default: "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/25.png",
        other: { "official-artwork": { front_default: "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/25.png" } }
      }
    }]],
    expect: /Name: pikachu \(#25\)[\s\S]*Type: electric[\s\S]*HP 35/
  },
  dogpic: {
    args: [],
    image: true,
    routes: [["dog.ceo", { message: "https://images.dog.ceo/breeds/hound/dog.jpg", status: "success" }]],
    expect: /Dog Picture/
  },
  catpic: {
    args: [],
    image: true,
    routes: [["api.thecatapi.com", [{ id: "abc", url: "https://cdn2.thecatapi.com/images/abc.jpg", width: 800, height: 600 }]]],
    expect: /Cat Picture/
  },
  foxpic: {
    args: [],
    image: true,
    routes: [["randomfox.ca", { image: "https://randomfox.ca/images/12.jpg", link: "https://randomfox.ca/?i=12" }]],
    expect: /Fox Picture/
  },
  duckpic: {
    args: [],
    image: true,
    routes: [["random-d.uk", { url: "http://random-d.uk/api/12.jpg", message: "Powered by random-d.uk" }]],
    expect: /Duck Picture/
  },
  apod: {
    args: [],
    image: true,
    routes: [["api.nasa.gov", {
      date: "2026-12-22", media_type: "image",
      title: "Example Nebula", explanation: "A bright nebula in space.",
      url: "https://apod.nasa.gov/apod/image/example.jpg",
      hdurl: "https://apod.nasa.gov/apod/image/example_big.jpg"
    }]],
    expect: /Title: Example Nebula/
  },
  isslocation: {
    args: [],
    routes: [["api.wheretheiss.at", {
      name: "iss", id: 25544, latitude: 12.34, longitude: 56.78,
      altitude: 418.5, velocity: 27580.5, visibility: "eclipsed",
      timestamp: 1766361600
    }]],
    expect: /Latitude: 12\.34[\s\S]*Altitude: 419 km/
  },
  peopleinspace: {
    args: [],
    routes: [["api.open-notify.org", {
      message: "success", number: 2,
      people: [
        { name: "Example One", craft: "ISS" },
        { name: "Example Two", craft: "Tiangong" }
      ]
    }]],
    expect: /Total: 2[\s\S]*Example One \(ISS\)/
  },
  randomuser: {
    args: [],
    routes: [["randomuser.me", {
      results: [{
        gender: "female",
        name: { title: "Ms", first: "Jane", last: "Doe" },
        location: { city: "Dhaka", state: "Dhaka", country: "Bangladesh" },
        login: { username: "janedoe" },
        dob: { age: 28 },
        nat: "BD"
      }]
    }]],
    expect: /Name: Ms Jane Doe[\s\S]*Age: 28/
  },
  universitysearch: {
    args: ["Dhaka"],
    routes: [["api.ror.org", {
      number_of_results: 1,
      items: [{
        names: [
          { lang: null, types: ["acronym"], value: "DU" },
          { lang: "en", types: ["ror_display", "label"], value: "University of Dhaka" }
        ],
        types: ["education"],
        locations: [{ geonames_details: { country_name: "Bangladesh", country_code: "BD" } }]
      }]
    }]],
    expect: /1\. University of Dhaka[\s\S]*Bangladesh • BD/
  },
  githubuser: {
    args: ["octocat"],
    routes: [["api.github.com", {
      login: "octocat", name: "The Octocat", bio: "GitHub mascot",
      public_repos: 8, followers: 10000, following: 9,
      location: "San Francisco", company: "@github",
      created_at: "2011-01-25T18:44:36Z"
    }]],
    expect: /Username: octocat[\s\S]*Public repos: 8[\s\S]*Joined: 2011-01-25/
  },
  npmsearch: {
    args: ["express"],
    routes: [["registry.npmjs.org", {
      total: 1,
      objects: [{
        package: {
          name: "express", version: "4.21.2",
          description: "Fast, unopinionated, minimalist web framework",
          publisher: { username: "dougwilson" }
        },
        score: { final: 0.9 }
      }]
    }]],
    expect: /1\. express@4\.21\.2/
  },
  wikisearch: {
    args: ["Bangladesh"],
    routes: [["en.wikipedia.org", {
      query: {
        search: [{
          title: "Bangladesh",
          snippet: "<span class=\"searchmatch\">Bangladesh</span> is a country in South Asia."
        }]
      }
    }]],
    expect: /1\. Bangladesh[\s\S]*country in South Asia/
  },
  urbandictionary: {
    args: ["yeet"],
    routes: [["api.urbandictionary.com", {
      list: [{
        word: "yeet", definition: "To [throw] something with force.",
        example: "Just [yeet] it.", author: "example",
        thumbs_up: 1000, thumbs_down: 50
      }]
    }]],
    expect: /Word: yeet[\s\S]*To throw something with force\./
  },
  holidayinfo: {
    args: ["US", "2026"],
    routes: [["date.nager.at", [
      { date: "2026-01-01", localName: "New Year's Day", name: "New Year's Day", countryCode: "US" },
      { date: "2026-12-25", localName: "Christmas Day", name: "Christmas Day", countryCode: "US" }
    ]]],
    expect: /2026-12-25 — Christmas Day/
  },
  flaginfo: {
    args: ["Bangladesh"],
    image: true,
    routes: countryRoutes,
    expect: /Country: Bangladesh[\s\S]*Capital: Dhaka/
  },
  currencylist: {
    args: [],
    routes: [["api.frankfurter.dev/v2/currencies", [
      { iso_code: "USD", name: "United States Dollar", type: "currency", end_date: "2026-12-22" },
      { iso_code: "BDT", name: "Bangladeshi Taka", type: "currency", end_date: "2026-12-22" },
      { iso_code: "EUR", name: "Euro", type: "currency", end_date: "2026-12-22" },
      { iso_code: "BTC", name: "Bitcoin", type: "crypto", end_date: "2026-12-22" }
    ]]],
    expect: /Total: 3[\s\S]*BDT — Bangladeshi Taka/
  }
};

function makeCtx(args) {
  const replies = [];
  const reactions = [];
  return {
    args,
    event: { messageID: "m1", threadID: "t1" },
    message: {
      reply: async (payload) => { replies.push(payload); return { messageID: "r1" }; },
      reaction: async (emoji, id) => { reactions.push([emoji, id]); }
    },
    replies,
    reactions
  };
}

function mockDeps(routes) {
  const calls = [];
  return {
    calls,
    now: new Date("2026-12-22T04:00:00Z"),
    env: {},
    fetchJson: async (url) => {
      calls.push(url);
      const hit = routes.find(([needle]) => url.includes(needle));
      if (!hit) throw new Error(`No mock route for ${url}`);
      return structuredClone(hit[1]);
    },
    fetchBuffer: async (url) => {
      calls.push(url);
      return PNG;
    },
    fetchText: async (url) => {
      calls.push(url);
      throw new Error(`No mock text route for ${url}`);
    }
  };
}

function bodyOf(payload) {
  return typeof payload === "string" ? payload : payload.body;
}

// ---------- registry / wrappers / APIS ----------

test("registry holds exactly the listed commands", () => {
  assert.deepEqual([...names].sort(), [...EXPECTED].sort());
  assert.equal(Object.keys(registry).length, EXPECTED.length);
  for (const name of EXPECTED) assert.ok(CASES[name], `missing test case ${name}`);
});

test("every wrapper loads with ZK Zihad info config", () => {
  for (const name of EXPECTED) {
    const file = path.join(FORK, "scripts/cmds", `${name}.js`);
    assert.ok(fs.existsSync(file), `missing wrapper ${name}.js`);
    const cmd = require(file);
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(cmd.config.countDown, 5);
    assert.equal(cmd.config.role, 0);
    assert.equal(cmd.config.category, "info");
    assert.ok(cmd.config.description.en);
    assert.ok(cmd.config.shortDescription);
    assert.ok(cmd.config.guide.en.includes("{pn}"));
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd._test.run, "function");
  }
  assert.throws(() => pack.command("nope-not-a-command"));
});

test("APIS lists name/url/keyEnv; only NASA needs a key env", () => {
  assert.ok(APIS.length >= 25);
  for (const api of APIS) {
    assert.equal(typeof api.name, "string");
    assert.match(api.url, /^https?:\/\//);
    assert.ok(api.keyEnv === null || typeof api.keyEnv === "string");
  }
  const keyed = APIS.filter((api) => api.keyEnv !== null);
  assert.deepEqual(keyed.map((api) => api.keyEnv), ["NASA_API_KEY"]);
});

// ---------- success ----------

for (const name of EXPECTED) {
  test(`${name}: success replies once with real data`, async () => {
    const spec = CASES[name];
    const ctx = makeCtx(spec.args);
    const deps = mockDeps(spec.routes);
    await pack.command(name)._test.run(ctx, deps);
    assert.equal(ctx.replies.length, 1, `${name} should reply once`);
    assert.match(bodyOf(ctx.replies[0]), spec.expect);
    assert.match(bodyOf(ctx.replies[0]), /┌─────/);
    if (spec.image) {
      assert.ok(ctx.replies[0].attachment, `${name} should attach an image stream`);
      assert.equal(typeof ctx.replies[0].attachment.pipe, "function");
    }
    if (name !== "worldclock") assert.ok(deps.calls.length >= 1, `${name} should call its API`);
  });
}

// ---------- failure: throws, no reply ----------

for (const name of EXPECTED) {
  test(`${name}: fetch failure throws with no reply`, async () => {
    const spec = CASES[name];
    // worldclock with no arg is local; give it a place so
    // the failure path goes through the geocoding fetch.
    const args = name === "worldclock" ? ["Dhaka"] : spec.args;
    const ctx = makeCtx(args);
    const deps = {
      now: new Date("2026-12-22T04:00:00Z"),
      env: {},
      fetchJson: async () => { throw new Error("network down"); },
      fetchBuffer: async () => { throw new Error("network down"); },
      fetchText: async () => { throw new Error("network down"); }
    };
    await assert.rejects(() => pack.command(name)._test.run(ctx, deps));
    assert.equal(ctx.replies.length, 0, `${name} must not reply on failure`);
  });

  test(`${name}: bad response shape throws with no reply`, async () => {
    const spec = CASES[name];
    const args = name === "worldclock" ? ["Dhaka"] : spec.args;
    const ctx = makeCtx(args);
    const deps = {
      now: new Date("2026-12-22T04:00:00Z"),
      env: {},
      fetchJson: async () => ({}),
      fetchBuffer: async () => Buffer.from("not an image"),
      fetchText: async () => ""
    };
    await assert.rejects(() => pack.command(name)._test.run(ctx, deps));
    assert.equal(ctx.replies.length, 0, `${name} must not reply on bad shape`);
  });
}

// ---------- usage ----------

for (const name of NEEDS_ARGS) {
  test(`${name}: missing args shows usage, no API call`, async () => {
    const ctx = makeCtx([]);
    const deps = mockDeps([]);
    await pack.command(name)._test.run(ctx, deps);
    assert.equal(ctx.replies.length, 1);
    assert.match(bodyOf(ctx.replies[0]), new RegExp(`Usage: _${name}`));
    assert.equal(deps.calls.length, 0);
  });
}

// ---------- onStart ❌ behaviour ----------

test("onStart failure reacts ❌ only, no error text", async () => {
  // Invalid APOD date throws before any network call.
  const ctx = makeCtx(["not-a-date"]);
  await pack.command("apod").onStart(ctx);
  assert.equal(ctx.replies.length, 0);
  assert.deepEqual(ctx.reactions, [["❌", "m1"]]);
});

test("onStart worldclock replies without network", async () => {
  const ctx = makeCtx([]);
  await pack.command("worldclock").onStart(ctx);
  assert.equal(ctx.replies.length, 1);
  assert.match(bodyOf(ctx.replies[0]), /Dhaka:/);
  assert.equal(ctx.reactions.length, 0);
});

test("apod uses NASA_API_KEY env when set, DEMO_KEY otherwise", async () => {
  const spec = CASES.apod;
  const withKey = mockDeps(spec.routes);
  withKey.env = { NASA_API_KEY: "test-key-123" };
  await pack.command("apod")._test.run(makeCtx([]), withKey);
  assert.ok(withKey.calls[0].includes("api_key=test-key-123"));

  const withoutKey = mockDeps(spec.routes);
  await pack.command("apod")._test.run(makeCtx([]), withoutKey);
  assert.ok(withoutKey.calls[0].includes("api_key=DEMO_KEY"));
});

// ---------- live-fix fallbacks (2026-12-22) ----------

test("countryinfo: World Bank failure still replies, no population line", async () => {
  const ctx = makeCtx(["Bangladesh"]);
  const deps = mockDeps([["mledoze/countries", countryFixture]]);
  await pack.command("countryinfo")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /Capital: Dhaka/);
  assert.doesNotMatch(bodyOf(ctx.replies[0]), /Population:/);
});

test("flaginfo: flag image comes from FlagCDN by country code", async () => {
  const ctx = makeCtx(["Bangladesh"]);
  const deps = mockDeps(countryRoutes);
  await pack.command("flaginfo")._test.run(ctx, deps);
  assert.ok(deps.calls.includes("https://flagcdn.com/w320/bd.png"));
});

test("ipinfo: falls back to ip-api when ipwho.is fails", async () => {
  const ctx = makeCtx(["8.8.8.8"]);
  const deps = mockDeps([["ip-api.com", {
    status: "success", country: "United States", regionName: "Virginia",
    city: "Ashburn", zip: "20149", lat: 39.03, lon: -77.5,
    timezone: "America/New_York", isp: "Google LLC", org: "Google Public DNS",
    query: "8.8.8.8"
  }]]);
  await pack.command("ipinfo")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /IP: 8\.8\.8\.8[\s\S]*City: Ashburn/);
});

test("uvindex: falls back to Current UV Index on Open-Meteo 429", async () => {
  const ctx = makeCtx(["Dhaka"]);
  const deps = mockDeps([
    ["geocoding-api.open-meteo.com", geocodeFixture],
    ["currentuvindex.com", {
      ok: true,
      now: { time: "2026-12-22T04:00:00Z", uvi: 2 },
      forecast: [
        { time: "2026-12-22T06:00:00Z", uvi: 5.4 },
        { time: "2026-12-22T20:00:00Z", uvi: 9 }
      ]
    }]
  ]);
  await pack.command("uvindex")._test.run(ctx, deps);
  // 20:00Z is already 2026-12-23 in Dhaka, so max is 5.4.
  assert.match(bodyOf(ctx.replies[0]), /Today max UV: 5\.4 \(Moderate\)/);
});

test("sunriseinfo: falls back to sunrise-sunset.org", async () => {
  const ctx = makeCtx(["Dhaka"]);
  const deps = mockDeps([
    ["geocoding-api.open-meteo.com", geocodeFixture],
    ["api.sunrise-sunset.org", {
      results: {
        sunrise: "2026-12-22T06:36:34+06:00",
        sunset: "2026-12-22T17:17:02+06:00"
      },
      status: "OK"
    }]
  ]);
  await pack.command("sunriseinfo")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /Sunrise: 06:36[\s\S]*Sunset: 17:17/);
});

test("moviesearch: falls back to iTunes when Cinemeta fails", async () => {
  const ctx = makeCtx(["Inception"]);
  const deps = mockDeps([["itunes.apple.com", {
    resultCount: 1,
    results: [{
      trackName: "Inception", releaseDate: "2010-07-16T07:00:00Z",
      primaryGenreName: "Sci-Fi", contentAdvisoryRating: "PG-13",
      country: "USA", trackTimeMillis: 8880000
    }]
  }]]);
  await pack.command("moviesearch")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /1\. Inception \(2010\)[\s\S]*Runtime: 148 min/);
});

test("animesearch: falls back to Jikan when Kitsu fails", async () => {
  const ctx = makeCtx(["Naruto"]);
  const deps = mockDeps([["api.jikan.moe/v4/anime", {
    data: [{
      title: "Naruto", type: "TV", episodes: 220, score: 8.0,
      status: "Finished Airing", year: 2002
    }]
  }]]);
  await pack.command("animesearch")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /1\. Naruto \(2002\)[\s\S]*220 episodes/);
});

test("duckpic: http image URL is upgraded to https", async () => {
  const ctx = makeCtx([]);
  const deps = mockDeps(CASES.duckpic.routes);
  await pack.command("duckpic")._test.run(ctx, deps);
  assert.ok(deps.calls.includes("https://random-d.uk/api/12.jpg"));
});

test("peopleinspace: retries once after a failed first call", async () => {
  const ctx = makeCtx([]);
  let attempts = 0;
  const deps = {
    now: new Date("2026-12-22T04:00:00Z"),
    env: {},
    fetchJson: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("timeout");
      return {
        message: "success", number: 1,
        people: [{ name: "Example One", craft: "ISS" }]
      };
    },
    fetchBuffer: async () => PNG,
    fetchText: async () => ""
  };
  await pack.command("peopleinspace")._test.run(ctx, deps);
  assert.equal(attempts, 2);
  assert.match(bodyOf(ctx.replies[0]), /Total: 1[\s\S]*Example One \(ISS\)/);
});

test("universitysearch: falls back to Hipolabs when ROR fails", async () => {
  const ctx = makeCtx(["Dhaka"]);
  const deps = mockDeps([["universities.hipolabs.com", [{
    name: "University of Dhaka", country: "Bangladesh", alpha_two_code: "BD"
  }]]]);
  await pack.command("universitysearch")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /1\. University of Dhaka[\s\S]*Bangladesh • BD/);
});

test("githubuser: falls back to profile HTML on API rate limit", async () => {
  const ctx = makeCtx(["octocat"]);
  const html = [
    '<meta property="og:description" content="octocat has 8 repositories available. Follow their code on GitHub." />',
    '<meta property="profile:username" content="octocat" />',
    '<span class="p-name vcard-fullname d-block overflow-hidden" itemprop="name">The Octocat</span>',
    '<div class="p-note user-profile-bio" data-bio-text="GitHub mascot"></div>',
    '<span class="text-bold color-fg-default">10k</span> followers',
    '<span class="text-bold color-fg-default">9</span> following',
    '<li itemprop="worksFor" aria-label="Organization: @github"></li>',
    '<li itemprop="homeLocation" aria-label="Home location: San Francisco"></li>'
  ].join("\n");
  const deps = {
    now: new Date("2026-12-22T04:00:00Z"),
    env: {},
    fetchJson: async () => { throw new Error("HTTP 403 rate limit"); },
    fetchBuffer: async () => PNG,
    fetchText: async () => html
  };
  await pack.command("githubuser")._test.run(ctx, deps);
  assert.match(
    bodyOf(ctx.replies[0]),
    /Username: octocat[\s\S]*Public repos: 8[\s\S]*Followers: 10k[\s\S]*Location: San Francisco/
  );
});

test("currencylist: search taka finds BDT in Frankfurter v2", async () => {
  const ctx = makeCtx(["taka"]);
  const deps = mockDeps(CASES.currencylist.routes);
  await pack.command("currencylist")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /Total: 1[\s\S]*BDT — Bangladeshi Taka/);
});

test("currencylist: falls back to Frankfurter v1 map", async () => {
  const ctx = makeCtx([]);
  const deps = mockDeps([["api.frankfurter.app", {
    USD: "United States Dollar", EUR: "Euro"
  }]]);
  await pack.command("currencylist")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /Total: 2[\s\S]*USD — United States Dollar/);
});

test("wikisearch: numeric entities in snippets are decoded", async () => {
  const ctx = makeCtx(["Bangladesh"]);
  const deps = mockDeps([["en.wikipedia.org", {
    query: {
      search: [{
        title: "Bangladesh",
        snippet: "the People&#039;s Republic of Bangladesh"
      }]
    }
  }]]);
  await pack.command("wikisearch")._test.run(ctx, deps);
  assert.match(bodyOf(ctx.replies[0]), /People's Republic/);
});
