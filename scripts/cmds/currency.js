"use strict";

/**
 * Currency — ZK Bot (by ZK Zihad)
 * Currency converter with free live exchange rates.
 *
 * Source: https://open.er-api.com/v6/latest/<BASE> (no key)
 *
 * Usage:
 *   _currency 100 USD BDT
 *   _currency USD BDT
 *   _currency 100 usd to bdt
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");
const { fetchJson, safeErrorMessage } = require("./assets/zkWeb.js");

const CACHE_TTL_MS = 60 * 60 * 1000;
const rateCache = new Map();

function parseCurrencyArgs(args = []) {
  const tokens = args
    .join(" ")
    .replace(/,/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => t.toLowerCase() !== "to");

  let amount = 1;
  let rest = tokens;
  if (tokens.length && Number.isFinite(Number(tokens[0]))) {
    amount = Number(tokens[0]);
    rest = tokens.slice(1);
  }

  const from = String(rest[0] || "").toUpperCase();
  const to = String(rest[1] || "").toUpperCase();
  return { amount, from, to };
}

function isCurrencyCode(code) {
  return /^[A-Z]{3}$/.test(String(code || ""));
}

async function getRates(base, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const cached = rateCache.get(base);
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.data;

  const data = await fetchJson(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`, {
    timeoutMs: deps.timeoutMs ?? 8000,
    label: "Currency API",
    fetchImpl: deps.fetchImpl
  });
  if (data?.result !== "success" || !data?.rates) {
    throw new Error("Exchange rate not found");
  }
  rateCache.set(base, { at: now, data });
  return data;
}

function formatMoney(amount, code) {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      maximumFractionDigits: amount >= 100 ? 2 : 4
    }).format(amount);
  } catch (_) {
    return `${amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${code}`;
  }
}

function formatConversion({ amount, from, to, rate, updated }) {
  const converted = amount * rate;
  const lines = [
    { label: "From", value: formatMoney(amount, from) },
    { label: "To", value: formatMoney(converted, to) },
    { label: "Rate", value: `1 ${from} = ${rate.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${to}` }
  ];
  if (updated) lines.push({ label: "Updated", value: updated });
  return zkBox({
    title: "Currency Converter",
    icon: "💱",
    sections: [{ lines }]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message } = ctx;
  const { amount, from, to } = parseCurrencyArgs(args);

  if (!isCurrencyCode(from) || !isCurrencyCode(to) || !Number.isFinite(amount) || amount < 0) {
    return message.reply(simpleBox("Currency Converter", [
      "Usage:",
      "_currency 100 USD BDT",
      "_currency USD BDT",
      "_currency 100 usd to bdt"
    ], "💱"));
  }

  try {
    const data = await getRates(from, deps);
    const rate = Number(data.rates[to]);
    if (!Number.isFinite(rate)) {
      return message.reply(simpleBox("Currency Converter", [`"${to}" currency code not found. Enter a valid 3-letter code (USD, BDT, EUR...).`], "❌"));
    }
    return message.reply(formatConversion({
      amount,
      from,
      to,
      rate,
      updated: data.time_last_update_utc || ""
    }));
  } catch (err) {
    return message.reply(errorBox("Currency Converter", safeErrorMessage(err, "Could not fetch the exchange rate")));
  }
}

module.exports = {
  config: {
    name: "currency",
    aliases: ["curr", "convert", "exchange"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Convert currency with live exchange rates"
    },
    shortDescription: "Currency converter",
    longDescription:
      "Convert money between currencies using free live exchange rates from open.er-api.com. Rates are cached for one hour.",
    category: "utility",
    guide: {
      en: "{pn} <amount> <FROM> <TO>\nExample: {pn} 100 USD BDT"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { parseCurrencyArgs, isCurrencyCode, getRates, formatMoney, formatConversion, run, rateCache }
};
