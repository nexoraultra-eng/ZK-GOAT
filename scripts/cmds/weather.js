const { httpGetJson } = require("./assets/zkFca.js");

/**
 * Weather — ZK Bot v2 (by ZK Zihad)
 * Data source: Open-Meteo (free, no API key needed)
 * https://open-meteo.com
 */

const WEATHER_CODES = {
  0: ["☀️", "Clear sky"],
  1: ["🌤️", "Mainly clear"],
  2: ["⛅", "Partly cloudy"],
  3: ["☁️", "Overcast"],
  45: ["🌫️", "Fog"],
  48: ["🌫️", "Depositing rime fog"],
  51: ["🌦️", "Light drizzle"],
  53: ["🌦️", "Drizzle"],
  55: ["🌧️", "Dense drizzle"],
  56: ["🌧️", "Freezing drizzle"],
  57: ["🌧️", "Freezing drizzle"],
  61: ["🌧️", "Light rain"],
  63: ["🌧️", "Rain"],
  65: ["🌧️", "Heavy rain"],
  66: ["🌧️", "Freezing rain"],
  67: ["🌧️", "Freezing rain"],
  71: ["🌨️", "Light snow"],
  73: ["🌨️", "Snow"],
  75: ["❄️", "Heavy snow"],
  77: ["🌨️", "Snow grains"],
  80: ["🌦️", "Light rain showers"],
  81: ["🌧️", "Rain showers"],
  82: ["⛈️", "Violent rain showers"],
  85: ["🌨️", "Snow showers"],
  86: ["🌨️", "Snow showers"],
  95: ["⛈️", "Thunderstorm"],
  96: ["⛈️", "Thunderstorm with hail"],
  99: ["⛈️", "Thunderstorm with hail"]
};

function codeInfo(code) {
  return WEATHER_CODES[code] || ["🌡️", "Unknown"];
}

function fmtTime(iso) {
  if (!iso) return "--:--";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
}

function fmtDay(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

module.exports = {
  config: {
    name: "weather",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "View current weather and 5-day forecast (Open-Meteo, no API key)"
    },
    category: "other",
    guide: {
      en: "{pn} <location>\nExample: {pn} Dhaka"
    }
  },

  onStart: async function ({ args, message }) {
    const area = args.join(" ").trim();
    if (!area) return message.reply("🌤️ Location er naam dao:\n/weather Dhaka");

    try {
      const geo = await httpGetJson("https://geocoding-api.open-meteo.com/v1/search", {
        name: area, count: 1, language: "en", format: "json"
      });
      const place = geo?.results?.[0];
      if (!place) return message.reply(`❌ "${area}" location khuje pawa jayni. Sothik naam diye try koro.`);

      const fc = await httpGetJson("https://api.open-meteo.com/v1/forecast", {
        latitude: place.latitude,
        longitude: place.longitude,
        current: "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m",
        daily: "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
        timezone: place.timezone || "auto",
        forecast_days: 6
      });

      const cur = fc.current;
      const daily = fc.daily;
      const [curEmoji, curLabel] = codeInfo(cur.weather_code);
      const placeName = [place.name, place.admin1, place.country].filter(Boolean).join(", ");

      let msg =
        `🌤️ Weather: ${placeName}\n`
        + "━━━━━━━━━━━━━━━━━━━━\n"
        + `${curEmoji} ${curLabel}\n`
        + `🌡️ Temperature: ${Math.round(cur.temperature_2m)}°C (feels ${Math.round(cur.apparent_temperature)}°C)\n`
        + `💧 Humidity: ${cur.relative_humidity_2m}%\n`
        + `💨 Wind: ${Math.round(cur.wind_speed_10m)} km/h\n`
        + `🌅 Sunrise: ${fmtTime(daily.sunrise[0])} | 🌄 Sunset: ${fmtTime(daily.sunset[0])}\n\n`
        + "📅 Next 5 days:\n";

      for (let i = 1; i < Math.min(6, daily.time.length); i++) {
        const [emoji, label] = codeInfo(daily.weather_code[i]);
        const rain = daily.precipitation_probability_max?.[i];
        msg += `${emoji} ${fmtDay(daily.time[i])}: ${Math.round(daily.temperature_2m_min[i])}°–${Math.round(daily.temperature_2m_max[i])}°C, ${label}${rain != null ? `, 🌧️ ${rain}%` : ""}\n`;
      }

      return message.reply(msg.trim());
    } catch (err) {
      return message.reply(`❌ Weather ante parlam na: ${err.message || err}`);
    }
  }
};
