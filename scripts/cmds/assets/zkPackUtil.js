"use strict";

/**
 * zkPackUtil.js — ZK Bot utility / math / converter pack
 * Author : ZK Zihad
 *
 * One original engine behind 50 small utility commands.
 * Every command is pure local math: no network, no files.
 * Missing arguments reply with usage; invalid input throws
 * (the bot reacts ❌). Results are never NaN or Infinity.
 */

const { simpleBox } = require("./zkBox.js");

/* ---------------- helpers ---------------- */

function fail(message) {
  throw new Error(message);
}

function fmt(value) {
  if (typeof value === "bigint") return value.toString();
  if (!Number.isFinite(value)) fail("Result is too large");
  const n = Object.is(value, -0) ? 0 : value;
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(parseFloat(n.toPrecision(8)));
}

function fmt2(value) {
  if (!Number.isFinite(value)) fail("Result is too large");
  const text = value.toFixed(2);
  return text === "-0.00" ? "0.00" : text;
}

const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER_RE = /^[+-]?\d+$/;

function num(raw, label) {
  const text = String(raw ?? "").trim();
  if (!NUMBER_RE.test(text)) fail(`Invalid ${label || "number"}: ${text || "(empty)"}`);
  const value = Number(text);
  if (!Number.isFinite(value)) fail(`Invalid ${label || "number"}: ${text}`);
  return value;
}

function int(raw, label) {
  const text = String(raw ?? "").trim();
  if (!INTEGER_RE.test(text)) fail(`Invalid ${label || "integer"}: ${text || "(empty)"}`);
  const value = Number(text);
  if (!Number.isSafeInteger(value)) fail(`${label || "Integer"} is too large`);
  return value;
}

function range(value, min, max, label) {
  if (value < min || value > max) fail(`${label} must be between ${min} and ${max}`);
  return value;
}

// Split "1,2,3" style lists as well as space separated args.
function listArgs(args) {
  return args.flatMap((a) => String(a).split(",")).map((s) => s.trim()).filter(Boolean);
}

function numberList(args, minCount) {
  const parts = listArgs(args);
  if (parts.length < minCount) fail(`Enter at least ${minCount} numbers`);
  if (parts.length > 100) fail("Too many numbers (max 100)");
  return parts.map((p) => range(num(p), -1e15, 1e15, "Number"));
}

/* ---------------- dates ---------------- */

const DAY_MS = 86400000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function makeUTC(year, month, day) {
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return date.getTime();
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseDate(raw, label) {
  const text = String(raw ?? "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) fail(`Invalid ${label || "date"}: use YYYY-MM-DD`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    fail(`Invalid ${label || "date"}: ${text}`);
  }
  return { year, month, day, ms: makeUTC(year, month, day), text };
}

// Today as a UTC date. opts.now (Date | ms | YYYY-MM-DD) is
// injectable so tests are deterministic.
function todayMs(opts) {
  const now = opts && opts.now;
  if (now !== undefined && now !== null) {
    if (typeof now === "string") return parseDate(now, "date").ms;
    const date = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(date.getTime())) fail("Invalid current date");
    return makeUTC(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }
  const date = new Date();
  return makeUTC(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function isLeap(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/* ---------------- converters ---------------- */

// Linear converters: factor = how many base units one unit is.
const LINEAR = {
  weightconvert: {
    base: "g",
    units: { mg: 0.001, g: 1, kg: 1000, t: 1e6, oz: 28.349523125, lb: 453.59237, stone: 6350.29318 },
    aliases: { milligram: "mg", milligrams: "mg", gram: "g", grams: "g", kilogram: "kg", kilograms: "kg", tonne: "t", tonnes: "t", ounce: "oz", ounces: "oz", pound: "lb", pounds: "lb", lbs: "lb" }
  },
  lengthconvert: {
    base: "m",
    units: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
    aliases: { millimeter: "mm", centimeter: "cm", meter: "m", metre: "m", meters: "m", kilometer: "km", inch: "in", inches: "in", foot: "ft", feet: "ft", yard: "yd", yards: "yd", mile: "mi", miles: "mi" }
  },
  areaconvert: {
    base: "m2",
    units: { mm2: 1e-6, cm2: 1e-4, m2: 1, km2: 1e6, ha: 1e4, acre: 4046.8564224, in2: 0.00064516, ft2: 0.09290304, yd2: 0.83612736, mi2: 2589988.110336 },
    aliases: { hectare: "ha", hectares: "ha", acres: "acre" }
  },
  volumeconvert: {
    base: "l",
    units: { ml: 0.001, cl: 0.01, l: 1, cm3: 0.001, m3: 1000, tsp: 0.00492892159375, tbsp: 0.01478676478125, floz: 0.0295735295625, cup: 0.2365882365, pint: 0.473176473, quart: 0.946352946, gal: 3.785411784 },
    aliases: { milliliter: "ml", liter: "l", litre: "l", liters: "l", gallon: "gal", gallons: "gal", cups: "cup" }
  },
  speedconvert: {
    base: "mps",
    units: { mps: 1, kmph: 1 / 3.6, mph: 0.44704, knot: 0.5144444444444445, fps: 0.3048 },
    aliases: { "m/s": "mps", "km/h": "kmph", kph: "kmph", knots: "knot", "ft/s": "fps" },
    labels: { mps: "m/s", kmph: "km/h", mph: "mph", knot: "knots", fps: "ft/s" }
  },
  timeconvert: {
    base: "s",
    // month/year are averages: year = 365.25 days, month = year / 12.
    units: { ms: 0.001, s: 1, min: 60, h: 3600, day: 86400, week: 604800, month: 2629746, year: 31557600 },
    aliases: { sec: "s", second: "s", seconds: "s", minute: "min", minutes: "min", hour: "h", hours: "h", days: "day", weeks: "week", months: "month", years: "year" }
  },
  dataconvert: {
    base: "byte",
    units: { bit: 0.125, byte: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15, kib: 1024, mib: 1048576, gib: 1073741824, tib: 1099511627776 },
    aliases: { bits: "bit", bytes: "byte" },
    labels: { bit: "bit", byte: "byte", kb: "KB", mb: "MB", gb: "GB", tb: "TB", pb: "PB", kib: "KiB", mib: "MiB", gib: "GiB", tib: "TiB" }
  }
};

function resolveUnit(spec, raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  const canonical = spec.units[key] !== undefined ? key : spec.aliases && spec.aliases[key];
  if (!canonical) fail(`Unknown unit: ${raw}. Units: ${Object.keys(spec.units).join(", ")}`);
  return canonical;
}

function unitLabel(spec, canonical) {
  return (spec.labels && spec.labels[canonical]) || canonical;
}

function linearHandler(spec) {
  return (args) => {
    const value = num(args[0], "value");
    if (value < 0) fail("Value cannot be negative");
    const from = resolveUnit(spec, args[1]);
    const to = resolveUnit(spec, args[2]);
    const result = (value * spec.units[from]) / spec.units[to];
    return [`${fmt(value)} ${unitLabel(spec, from)} = ${fmt(result)} ${unitLabel(spec, to)}`];
  };
}

function tempHandler(args) {
  const value = num(args[0], "temperature");
  const norm = (raw) => {
    const key = String(raw ?? "").trim().toLowerCase().replace(/^°/, "");
    const map = { c: "c", celsius: "c", f: "f", fahrenheit: "f", k: "k", kelvin: "k" };
    if (!map[key]) fail(`Unknown unit: ${raw}. Units: c, f, k`);
    return map[key];
  };
  const from = norm(args[1]);
  const to = norm(args[2]);
  const celsius = from === "c" ? value : from === "f" ? ((value - 32) * 5) / 9 : value - 273.15;
  if (celsius < -273.15 - 1e-9) fail("Temperature is below absolute zero");
  const result = to === "c" ? celsius : to === "f" ? (celsius * 9) / 5 + 32 : celsius + 273.15;
  const label = { c: "°C", f: "°F", k: "K" };
  return [`${fmt(value)} ${label[from]} = ${fmt(result)} ${label[to]}`];
}

/* ---------------- number bases ---------------- */

const BASES = { binary: 2, octal: 8, decimal: 10, hex: 16 };
const BASE_ALIASES = { bin: "binary", oct: "octal", dec: "decimal", hexadecimal: "hex", 2: "binary", 8: "octal", 10: "decimal", 16: "hex" };

function resolveBase(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  const canonical = BASES[key] !== undefined ? key : BASE_ALIASES[key];
  if (!canonical) fail(`Unknown base: ${raw}. Bases: binary, octal, decimal, hex`);
  return canonical;
}

function parseBaseValue(raw, baseName) {
  const base = BASES[baseName];
  let text = String(raw ?? "").trim().toLowerCase();
  let sign = 1n;
  if (text.startsWith("-")) { sign = -1n; text = text.slice(1); }
  else if (text.startsWith("+")) text = text.slice(1);
  if (!text || text.length > 128) fail(`Invalid ${baseName} value: ${raw}`);
  let value = 0n;
  for (const ch of text) {
    const digit = parseInt(ch, 16);
    if (Number.isNaN(digit) || digit >= base) fail(`Invalid ${baseName} value: ${raw}`);
    value = value * BigInt(base) + BigInt(digit);
  }
  return sign * value;
}

function baseConvertLine(rawValue, fromName, toName) {
  const value = parseBaseValue(rawValue, fromName);
  const shown = String(rawValue).trim().toUpperCase();
  const result = value.toString(BASES[toName]).toUpperCase();
  return `${shown} (${fromName}) = ${result} (${toName})`;
}

/* ---------------- registry ---------------- */

const registry = {};
const names = [];

function def(name, title, description, shortDescription, usage, extra, minArgs, maxArgs, run) {
  registry[name] = { name, title, description, shortDescription, usage, extra, minArgs, maxArgs, run };
  names.push(name);
}

function converterDef(name, title, description, example) {
  const spec = LINEAR[name];
  def(name, title, description, title, "<value> <from> <to>",
    `Units: ${Object.keys(spec.units).join(", ")}\nExample: {pn} ${example}`,
    3, 3, linearHandler(spec));
}

/* ----- age / bmi ----- */

def("agecalc", "Age Calculator", "Calculate age from a birth date", "Age from birth date",
  "<YYYY-MM-DD>", "Example: {pn} 2000-01-15", 1, 1,
  (args, opts) => {
    const birth = parseDate(args[0], "birth date");
    const now = todayMs(opts);
    if (birth.ms > now) fail("Birth date is in the future");
    const nowDate = new Date(now);
    let totalMonths = (nowDate.getUTCFullYear() - birth.year) * 12 + (nowDate.getUTCMonth() + 1 - birth.month);
    const addMonths = (count) => {
      const y = birth.year + Math.floor((birth.month - 1 + count) / 12);
      const m = ((birth.month - 1 + count) % 12) + 1;
      return makeUTC(y, m, Math.min(birth.day, daysInMonth(y, m)));
    };
    if (addMonths(totalMonths) > now) totalMonths -= 1;
    const years = Math.floor(totalMonths / 12);
    const months = totalMonths % 12;
    const days = Math.round((now - addMonths(totalMonths)) / DAY_MS);
    return [
      `Born: ${birth.text}`,
      `Age: ${years} years, ${months} months, ${days} days`,
      `Total days: ${Math.round((now - birth.ms) / DAY_MS)}`
    ];
  });

def("bmi", "BMI Calculator", "Calculate body mass index", "Body mass index",
  "<weight kg> <height cm|m>", "Example: {pn} 70 175\nExample: {pn} 70 1.75", 2, 2,
  (args) => {
    const weight = range(num(String(args[0]).replace(/kg$/i, ""), "weight"), 1, 500, "Weight (kg)");
    const heightRaw = String(args[1]).trim().toLowerCase();
    let heightM;
    if (heightRaw.endsWith("cm")) heightM = num(heightRaw.slice(0, -2), "height") / 100;
    else if (heightRaw.endsWith("m")) heightM = num(heightRaw.slice(0, -1), "height");
    else {
      const h = num(heightRaw, "height");
      heightM = h <= 3 ? h : h / 100;
    }
    range(heightM, 0.5, 2.72, "Height (m)");
    const bmi = weight / (heightM * heightM);
    const category = bmi < 18.5 ? "Underweight" : bmi < 25 ? "Normal" : bmi < 30 ? "Overweight" : "Obese";
    return [`BMI: ${fmt2(bmi)}`, `Category: ${category}`];
  });

/* ----- converters ----- */

def("tempconvert", "Temperature Converter", "Convert temperature units", "Convert temperature",
  "<value> <from> <to>", "Units: c, f, k\nExample: {pn} 100 c f", 3, 3, tempHandler);
converterDef("weightconvert", "Weight Converter", "Convert weight units", "1 kg g");
converterDef("lengthconvert", "Length Converter", "Convert length units", "1 km m");
converterDef("areaconvert", "Area Converter", "Convert area units", "1 m2 cm2");
converterDef("volumeconvert", "Volume Converter", "Convert volume units", "1 l ml");
converterDef("speedconvert", "Speed Converter", "Convert speed units", "36 kmph mps");
converterDef("timeconvert", "Time Converter", "Convert time units", "2 h min");
converterDef("dataconvert", "Data Converter", "Convert data size units", "1 gb mb");

/* ----- money / percent ----- */

def("percentage", "Percentage", "Percentage of a whole, or percent of a value", "Percentage",
  "<part> <whole> | <percent> of <value>", "Example: {pn} 25 200\nExample: {pn} 20 of 150", 2, 3,
  (args) => {
    if (args.length === 3) {
      if (String(args[1]).toLowerCase() !== "of") fail("Use: <percent> of <value>");
      const percent = num(args[0], "percent");
      const value = num(args[2], "value");
      return [`${fmt(percent)}% of ${fmt(value)} = ${fmt((percent / 100) * value)}`];
    }
    const part = num(args[0], "part");
    const whole = num(args[1], "whole");
    if (whole === 0) fail("Whole cannot be zero");
    return [`${fmt(part)} of ${fmt(whole)} = ${fmt((part / whole) * 100)}%`];
  });

def("percentchange", "Percent Change", "Percent change from old to new value", "Percent change",
  "<old> <new>", "Example: {pn} 100 150", 2, 2,
  (args) => {
    const oldValue = num(args[0], "old value");
    const newValue = num(args[1], "new value");
    if (oldValue === 0) fail("Old value cannot be zero");
    const change = ((newValue - oldValue) / Math.abs(oldValue)) * 100;
    const word = change > 0 ? "increase" : change < 0 ? "decrease" : "no change";
    return [
      `Change: ${change > 0 ? "+" : ""}${fmt(change)}% (${word})`,
      `Difference: ${fmt(newValue - oldValue)}`
    ];
  });

def("discount", "Discount Calculator", "Price after a percent discount", "Discount price",
  "<price> <percent off>", "Example: {pn} 200 25", 2, 2,
  (args) => {
    const price = range(num(args[0], "price"), 0, 1e12, "Price");
    const percent = range(num(args[1], "percent off"), 0, 100, "Percent off");
    const saved = (price * percent) / 100;
    return [
      `Price: ${fmt2(price)}`,
      `Discount: ${fmt(percent)}% (-${fmt2(saved)})`,
      `Final price: ${fmt2(price - saved)}`
    ];
  });

def("tipcalc", "Tip Calculator", "Tip and total, split by people", "Tip and split",
  "<bill> <tip percent> [people]", "Example: {pn} 100 10 2", 2, 3,
  (args) => {
    const bill = range(num(args[0], "bill"), 0, 1e12, "Bill");
    const percent = range(num(args[1], "tip percent"), 0, 1000, "Tip percent");
    const people = args.length === 3 ? range(int(args[2], "people"), 1, 1000, "People") : 1;
    const tip = (bill * percent) / 100;
    const lines = [`Tip: ${fmt2(tip)}`, `Total: ${fmt2(bill + tip)}`];
    if (people > 1) lines.push(`Per person (${people}): ${fmt2((bill + tip) / people)}`);
    return lines;
  });

def("loancalc", "Loan Calculator", "Monthly loan payment", "Loan payment",
  "<principal> <annual rate %> <years>", "Example: {pn} 10000 12 1", 3, 3,
  (args) => {
    const principal = range(num(args[0], "principal"), 0.01, 1e12, "Principal");
    const rate = range(num(args[1], "annual rate"), 0, 100, "Annual rate (%)");
    const years = num(args[2], "years");
    const months = Math.round(years * 12);
    if (months < 1 || months > 600 || Math.abs(years * 12 - months) > 1e-9) {
      fail("Years must give 1 to 600 whole months");
    }
    const monthlyRate = rate / 1200;
    const payment = monthlyRate === 0
      ? principal / months
      : (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -months));
    const total = payment * months;
    return [
      `Monthly payment: ${fmt2(payment)}`,
      `Months: ${months}`,
      `Total paid: ${fmt2(total)}`,
      `Total interest: ${fmt2(total - principal)}`
    ];
  });

def("interestcalc", "Interest Calculator", "Simple interest", "Simple interest",
  "<principal> <rate %> <years>", "Example: {pn} 1000 5 2", 3, 3,
  (args) => {
    const principal = range(num(args[0], "principal"), 0, 1e12, "Principal");
    const rate = range(num(args[1], "rate"), 0, 100, "Rate (%)");
    const years = range(num(args[2], "years"), 0, 100, "Years");
    const interest = (principal * rate * years) / 100;
    return [`Simple interest: ${fmt2(interest)}`, `Total amount: ${fmt2(principal + interest)}`];
  });

def("compoundinterest", "Compound Interest", "Compound interest amount", "Compound interest",
  "<principal> <rate %> <years> [times/year]", "Example: {pn} 1000 10 2", 3, 4,
  (args) => {
    const principal = range(num(args[0], "principal"), 0, 1e12, "Principal");
    const rate = range(num(args[1], "rate"), 0, 100, "Rate (%)");
    const years = range(num(args[2], "years"), 0, 100, "Years");
    const times = args.length === 4 ? range(int(args[3], "times per year"), 1, 365, "Times per year") : 1;
    const amount = principal * Math.pow(1 + rate / 100 / times, times * years);
    if (!Number.isFinite(amount)) fail("Result is too large");
    return [`Amount: ${fmt2(amount)}`, `Interest earned: ${fmt2(amount - principal)}`];
  });

/* ----- number theory ----- */

const ROMAN_TABLE = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
];

def("romannumeral", "Roman Numeral", "Number to Roman numeral and back", "Roman numerals",
  "<number 1-3999 | roman>", "Example: {pn} 2024\nExample: {pn} MMXXIV", 1, 1,
  (args) => {
    const text = String(args[0]).trim().toUpperCase();
    if (/^\d+$/.test(text)) {
      let value = range(int(text, "number"), 1, 3999, "Number");
      let roman = "";
      for (const [amount, symbol] of ROMAN_TABLE) {
        while (value >= amount) { roman += symbol; value -= amount; }
      }
      return [`${text} = ${roman}`];
    }
    if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(text) || !text) {
      fail(`Invalid Roman numeral: ${args[0]}`);
    }
    const values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    let total = 0;
    for (let i = 0; i < text.length; i++) {
      const current = values[text[i]];
      const next = values[text[i + 1]] || 0;
      total += current < next ? -current : current;
    }
    return [`${text} = ${total}`];
  });

def("primecheck", "Prime Check", "Check if a number is prime", "Is it prime?",
  "<integer>", "Example: {pn} 97", 1, 1,
  (args) => {
    const value = range(int(args[0], "number"), 0, 1e12, "Number");
    if (value < 2) return [`${value} is not prime`];
    let factor = 0;
    for (let d = 2; d * d <= value; d += d === 2 ? 1 : 2) {
      if (value % d === 0) { factor = d; break; }
    }
    if (!factor) return [`${value} is prime`];
    return [`${value} is not prime`, `${value} = ${factor} × ${value / factor}`];
  });

def("factorial", "Factorial", "Factorial of a number", "Factorial n!",
  "<integer 0-100>", "Example: {pn} 5", 1, 1,
  (args) => {
    const value = range(int(args[0], "number"), 0, 100, "Number");
    let result = 1n;
    for (let i = 2n; i <= BigInt(value); i++) result *= i;
    return [`${value}! = ${result.toString()}`];
  });

def("fibonacci", "Fibonacci", "Fibonacci number F(n)", "Fibonacci F(n)",
  "<integer 0-200>", "Example: {pn} 10", 1, 1,
  (args) => {
    const value = range(int(args[0], "number"), 0, 200, "Number");
    let a = 0n;
    let b = 1n;
    const sequence = [0n];
    for (let i = 0; i < value; i++) {
      const next = a + b;
      a = b;
      b = next;
      sequence.push(a);
    }
    const lines = [`F(${value}) = ${a.toString()}`];
    if (value <= 20) lines.push(`Sequence: ${sequence.join(", ")}`);
    return lines;
  });

function bigIntList(args) {
  const parts = listArgs(args);
  if (parts.length < 2) fail("Enter at least 2 integers");
  if (parts.length > 20) fail("Too many numbers (max 20)");
  return parts.map((p) => {
    if (!INTEGER_RE.test(p) || p.replace(/^[+-]/, "").length > 15) fail(`Invalid integer: ${p}`);
    return BigInt(p);
  });
}

function bigGcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}

def("gcd", "GCD", "Greatest common divisor", "Greatest common divisor",
  "<a> <b> [more...]", "Example: {pn} 12 18", 2, 20,
  (args) => {
    const values = bigIntList(args);
    const result = values.reduce(bigGcd);
    if (result === 0n) fail("GCD of all zeros is undefined");
    return [`GCD(${values.join(", ")}) = ${result.toString()}`];
  });

def("lcm", "LCM", "Least common multiple", "Least common multiple",
  "<a> <b> [more...]", "Example: {pn} 4 6", 2, 20,
  (args) => {
    const values = bigIntList(args);
    if (values.some((v) => v === 0n)) fail("LCM with zero is undefined");
    let result = 1n;
    for (const value of values) {
      result = (result / bigGcd(result, value)) * (value < 0n ? -value : value);
      if (result.toString().length > 100) fail("Result is too large");
    }
    return [`LCM(${values.join(", ")}) = ${result.toString()}`];
  });

def("squareroot", "Square Root", "Square root, or nth root", "Square root",
  "<number> [root]", "Example: {pn} 144\nExample: {pn} 27 3", 1, 2,
  (args) => {
    const value = num(args[0], "number");
    const root = args.length === 2 ? range(int(args[1], "root"), 2, 10, "Root") : 2;
    if (value < 0 && root % 2 === 0) fail("Even root of a negative number is not real");
    const result = Math.sign(value) * Math.pow(Math.abs(value), 1 / root);
    const label = root === 2 ? `√${fmt(value)}` : `${root}√${fmt(value)}`;
    return [`${label} = ${fmt(result)}`];
  });

def("power", "Power", "Base to the power of exponent", "Power x^y",
  "<base> <exponent>", "Example: {pn} 2 10", 2, 2,
  (args) => {
    const base = num(args[0], "base");
    const exponent = range(num(args[1], "exponent"), -1000, 1000, "Exponent");
    if (base === 0 && exponent < 0) fail("Zero to a negative power is undefined");
    if (base < 0 && !Number.isInteger(exponent)) fail("Result is not a real number");
    const result = Math.pow(base, exponent);
    if (!Number.isFinite(result)) fail("Result is too large");
    return [`${fmt(base)}^${fmt(exponent)} = ${fmt(result)}`];
  });

def("logarithm", "Logarithm", "Logarithm, base 10 by default", "Logarithm",
  "<value> [base]", "Example: {pn} 1000\nExample: {pn} 8 2", 1, 2,
  (args) => {
    const value = num(args[0], "value");
    if (value <= 0) fail("Value must be greater than zero");
    const baseRaw = args.length === 2 ? String(args[1]).trim().toLowerCase() : "10";
    const base = baseRaw === "e" ? Math.E : num(baseRaw, "base");
    if (base <= 0 || base === 1) fail("Base must be positive and not 1");
    const result = Math.log(value) / Math.log(base);
    return [`log${baseRaw === "e" ? "e" : fmt(base)}(${fmt(value)}) = ${fmt(result)}`];
  });

/* ----- statistics ----- */

function statDef(name, title, description, example, minCount, handler) {
  def(name, title, description, title, "<numbers...>",
    `Example: {pn} ${example}`, minCount, 100,
    (args) => handler(numberList(args, minCount)));
}

statDef("average", "Average", "Average of numbers", "2 4 6", 1, (values) => {
  const sum = values.reduce((a, b) => a + b, 0);
  return [`Count: ${values.length}`, `Sum: ${fmt(sum)}`, `Average: ${fmt(sum / values.length)}`];
});

statDef("median", "Median", "Median of numbers", "1 3 2", 1, (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return [`Median: ${fmt(median)}`];
});

statDef("mode", "Mode", "Most frequent number", "1 2 2 3", 1, (values) => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  const best = Math.max(...counts.values());
  if (best === 1 && values.length > 1) return ["Mode: none (all appear once)"];
  const modes = [...counts.entries()].filter(([, c]) => c === best).map(([v]) => fmt(v));
  return [`Mode: ${modes.join(", ")}`, `Appears: ${best} time${best === 1 ? "" : "s"}`];
});

statDef("range", "Range", "Range of numbers (max - min)", "3 9 5", 1, (values) => {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return [`Min: ${fmt(min)}`, `Max: ${fmt(max)}`, `Range: ${fmt(max - min)}`];
});

statDef("stddev", "Standard Deviation", "Standard deviation of numbers", "2 4 4 4 5 5 7 9", 2, (values) => {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const squared = values.reduce((a, b) => a + (b - mean) ** 2, 0);
  const population = Math.sqrt(squared / values.length);
  const sample = Math.sqrt(squared / (values.length - 1));
  return [
    `Mean: ${fmt(mean)}`,
    `Population std dev: ${fmt(population)}`,
    `Sample std dev: ${fmt(sample)}`
  ];
});

/* ----- geometry / algebra ----- */

def("quadratic", "Quadratic Equation", "Solve ax² + bx + c = 0", "Solve quadratic",
  "<a> <b> <c>", "Example: {pn} 1 -5 6", 3, 3,
  (args) => {
    const a = num(args[0], "a");
    const b = num(args[1], "b");
    const c = num(args[2], "c");
    if (a === 0) fail("a cannot be zero");
    const discriminant = b * b - 4 * a * c;
    const signed = (value, suffix) =>
      value === 0 ? "" : ` ${value < 0 ? "-" : "+"} ${fmt(Math.abs(value))}${suffix}`;
    const lines = [`${fmt(a)}x²${signed(b, "x")}${signed(c, "")} = 0`];
    if (discriminant > 0) {
      const root = Math.sqrt(discriminant);
      lines.push(`x1 = ${fmt((-b + root) / (2 * a))}`, `x2 = ${fmt((-b - root) / (2 * a))}`);
    } else if (discriminant === 0) {
      lines.push(`x = ${fmt(-b / (2 * a))} (double root)`);
    } else {
      const real = -b / (2 * a);
      const imag = Math.sqrt(-discriminant) / Math.abs(2 * a);
      lines.push(`x1 = ${fmt(real)} + ${fmt(imag)}i`, `x2 = ${fmt(real)} - ${fmt(imag)}i`);
    }
    return lines;
  });

def("trianglearea", "Triangle Area", "Triangle area from base/height or 3 sides", "Triangle area",
  "<base> <height> | <a> <b> <c>", "Example: {pn} 10 5\nExample: {pn} 3 4 5", 2, 3,
  (args) => {
    if (args.length === 2) {
      const base = range(num(args[0], "base"), 0, 1e9, "Base");
      const height = range(num(args[1], "height"), 0, 1e9, "Height");
      return [`Area: ${fmt(0.5 * base * height)}`];
    }
    const [a, b, c] = args.map((raw, i) => range(num(raw, `side ${i + 1}`), 0.000001, 1e9, `Side ${i + 1}`));
    if (a + b <= c || a + c <= b || b + c <= a) fail("Those sides cannot form a triangle");
    const s = (a + b + c) / 2;
    return [`Area: ${fmt(Math.sqrt(s * (s - a) * (s - b) * (s - c)))}`];
  });

def("circlearea", "Circle Area", "Circle area and circumference", "Circle area",
  "<radius>", "Example: {pn} 7", 1, 1,
  (args) => {
    const radius = range(num(args[0], "radius"), 0, 1e9, "Radius");
    return [
      `Area: ${fmt(Math.PI * radius * radius)}`,
      `Circumference: ${fmt(2 * Math.PI * radius)}`
    ];
  });

def("rectanglearea", "Rectangle Area", "Rectangle area and perimeter", "Rectangle area",
  "<length> <width>", "Example: {pn} 5 4", 2, 2,
  (args) => {
    const length = range(num(args[0], "length"), 0, 1e9, "Length");
    const width = range(num(args[1], "width"), 0, 1e9, "Width");
    return [`Area: ${fmt(length * width)}`, `Perimeter: ${fmt(2 * (length + width))}`];
  });

def("pythagoras", "Pythagoras", "Hypotenuse from two legs", "Hypotenuse",
  "<leg a> <leg b>", "Example: {pn} 3 4", 2, 2,
  (args) => {
    const a = range(num(args[0], "leg a"), 0, 1e12, "Leg a");
    const b = range(num(args[1], "leg b"), 0, 1e12, "Leg b");
    return [`Hypotenuse: ${fmt(Math.hypot(a, b))}`];
  });

def("fraction", "Fraction", "Simplify a fraction or decimal", "Simplify fraction",
  "<a/b> | <a> <b> | <decimal>", "Example: {pn} 6/8\nExample: {pn} 0.75", 1, 2,
  (args) => {
    let numerator;
    let denominator;
    if (args.length === 2) {
      numerator = int(args[0], "numerator");
      denominator = int(args[1], "denominator");
    } else if (String(args[0]).includes("/")) {
      const parts = String(args[0]).split("/");
      if (parts.length !== 2) fail("Use a fraction like 6/8");
      numerator = int(parts[0], "numerator");
      denominator = int(parts[1], "denominator");
    } else {
      const text = String(args[0]).trim();
      num(text, "decimal"); // shape check
      // Exact decimal parse, exponent included:
      // 1e-3 is 1/1000, 2.5e-1 is 1/4 (a float
      // round-trip used to turn both into 0).
      const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
      const digits = (m[2] + (m[3] || "")).replace(/^0+(?=\d)/, "");
      const scale = (m[3] || "").length - Number(m[4] || 0);
      if (digits.length > 15 || Math.abs(scale) > 15) fail("Too many decimal places (max 15)");
      numerator = Number(digits) * (m[1] === "-" ? -1 : 1);
      denominator = 1;
      if (scale > 0) denominator = 10 ** scale;
      else if (scale < 0) numerator *= 10 ** -scale;
      if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
        fail("Decimal is too large");
      }
    }
    if (denominator === 0) fail("Denominator cannot be zero");
    if (denominator < 0) { numerator = -numerator; denominator = -denominator; }
    let x = Math.abs(numerator);
    let y = denominator;
    while (y !== 0) { const t = x % y; x = y; y = t; }
    const divisor = x || 1;
    const simpleNum = numerator / divisor;
    const simpleDen = denominator / divisor;
    const fractionText = simpleDen === 1 ? String(simpleNum) : `${simpleNum}/${simpleDen}`;
    return [
      `Fraction: ${fractionText}`,
      `Decimal: ${fmt(simpleNum / simpleDen)}`
    ];
  });

/* ----- bases / words ----- */

def("binarytodecimal", "Binary to Decimal", "Convert binary to decimal", "Binary to decimal",
  "<binary>", "Example: {pn} 1010", 1, 1,
  (args) => [baseConvertLine(args[0], "binary", "decimal")]);

def("decimaltobinary", "Decimal to Binary", "Convert decimal to binary", "Decimal to binary",
  "<decimal>", "Example: {pn} 10", 1, 1,
  (args) => [baseConvertLine(args[0], "decimal", "binary")]);

def("octalconvert", "Octal Converter", "Convert between number bases", "Convert octal",
  "<value> <from> <to>", "Bases: binary, octal, decimal, hex\nExample: {pn} 17 octal decimal", 3, 3,
  (args) => [baseConvertLine(args[0], resolveBase(args[1]), resolveBase(args[2]))]);

def("hexconvert", "Hex Converter", "Convert between number bases", "Convert hex",
  "<value> <from> <to>", "Bases: binary, octal, decimal, hex\nExample: {pn} ff hex decimal", 3, 3,
  (args) => [baseConvertLine(args[0], resolveBase(args[1]), resolveBase(args[2]))]);

const WORD_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const WORD_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const WORD_SCALES = ["", " thousand", " million", " billion", " trillion"];

function chunkWords(value) {
  const parts = [];
  if (value >= 100) parts.push(`${WORD_ONES[Math.floor(value / 100)]} hundred`);
  const rest = value % 100;
  if (rest >= 20) parts.push(WORD_TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${WORD_ONES[rest % 10]}` : ""));
  else if (rest > 0) parts.push(WORD_ONES[rest]);
  return parts.join(" ");
}

def("numberwords", "Number to Words", "Write a number in English words", "Number in words",
  "<integer>", "Example: {pn} 123", 1, 1,
  (args) => {
    const value = int(args[0], "number");
    if (Math.abs(value) >= 1e15) fail("Number is too large (under 1 quadrillion)");
    if (value === 0) return [`${value} = Zero`];
    let rest = Math.abs(value);
    const chunks = [];
    let scale = 0;
    while (rest > 0) {
      const chunk = rest % 1000;
      if (chunk) chunks.unshift(chunkWords(chunk) + WORD_SCALES[scale]);
      rest = Math.floor(rest / 1000);
      scale += 1;
    }
    const words = (value < 0 ? "minus " : "") + chunks.join(" ");
    return [`${value} = ${words[0].toUpperCase()}${words.slice(1)}`];
  });

/* ----- calendar ----- */

def("countdown", "Countdown", "Days left until a date", "Days until date",
  "<YYYY-MM-DD>", "Example: {pn} 2027-01-01", 1, 1,
  (args, opts) => {
    const target = parseDate(args[0], "date");
    const days = Math.round((target.ms - todayMs(opts)) / DAY_MS);
    if (days < 0) fail("That date is in the past");
    if (days === 0) return [`${target.text} is today`];
    return [
      `Date: ${target.text}`,
      `Days left: ${days}`,
      `That is ${Math.floor(days / 7)} weeks, ${days % 7} days`
    ];
  });

def("datediff", "Date Difference", "Days between two dates", "Days between dates",
  "<YYYY-MM-DD> <YYYY-MM-DD>", "Example: {pn} 2026-12-22 2026-12-25", 2, 2,
  (args) => {
    const first = parseDate(args[0], "first date");
    const second = parseDate(args[1], "second date");
    const days = Math.abs(Math.round((second.ms - first.ms) / DAY_MS));
    return [
      `Days: ${days}`,
      `That is ${Math.floor(days / 7)} weeks, ${days % 7} days`
    ];
  });

def("dayofweek", "Day of Week", "Weekday of a date", "Weekday of date",
  "<YYYY-MM-DD>", "Example: {pn} 2026-12-22", 1, 1,
  (args) => {
    const date = parseDate(args[0], "date");
    return [`${date.text} is a ${WEEKDAYS[new Date(date.ms).getUTCDay()]}`];
  });

def("leapyear", "Leap Year", "Check if a year is a leap year", "Leap year check",
  "<year>", "Example: {pn} 2024", 1, 1,
  (args) => {
    const year = range(int(args[0], "year"), 1, 9999, "Year");
    return [`${year} is ${isLeap(year) ? "" : "not "}a leap year`];
  });

/* ----- random / color ----- */

// Small seeded RNG so an optional seed gives a repeatable result.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

def("randomnumber", "Random Number", "Random integer in a range", "Random number",
  "<min> <max> [seed]", "Example: {pn} 1 100", 2, 3,
  (args) => {
    const min = range(int(args[0], "min"), -1e9, 1e9, "Min");
    const max = range(int(args[1], "max"), -1e9, 1e9, "Max");
    if (min > max) fail("Min cannot be greater than max");
    const random = args.length === 3 ? seededRandom(int(args[2], "seed")) : Math.random;
    const result = min + Math.floor(random() * (max - min + 1));
    return [`Random number (${min}-${max}): ${result}`];
  });

def("randomcolor", "Random Color", "Random hex color", "Random color",
  "[seed]", "Example: {pn}", 0, 1,
  (args) => {
    const random = args.length === 1 ? seededRandom(int(args[0], "seed")) : Math.random;
    const [r, g, b] = [0, 0, 0].map(() => Math.floor(random() * 256));
    const hex = [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    return [`Color: #${hex}`, `RGB: rgb(${r}, ${g}, ${b})`];
  });

def("rgbtohex", "RGB to Hex", "Convert RGB color to hex", "RGB to hex",
  "<r> <g> <b>", "Example: {pn} 255 0 0", 3, 3,
  (args) => {
    const parts = listArgs(args);
    if (parts.length !== 3) fail("Enter red, green and blue (0-255)");
    const values = parts.map((p, i) => range(int(p, ["red", "green", "blue"][i]), 0, 255, ["Red", "Green", "Blue"][i]));
    const hex = values.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    return [`rgb(${values.join(", ")}) = #${hex}`];
  });

def("hextorgb", "Hex to RGB", "Convert hex color to RGB", "Hex to RGB",
  "<#RRGGBB>", "Example: {pn} #FF0000", 1, 1,
  (args) => {
    let text = String(args[0]).trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(text)) text = [...text].map((ch) => ch + ch).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(text)) fail("Use a hex color like #FF0000");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(text.slice(i, i + 2), 16));
    return [`#${text.toUpperCase()} = rgb(${r}, ${g}, ${b})`];
  });

/* ---------------- command factory ---------------- */

function usageText(spec) {
  const lines = ["Usage:", `_${spec.name} ${spec.usage}`.trim()];
  if (spec.extra) {
    for (const line of spec.extra.split("\n")) {
      lines.push(line.replace(/\{pn\}/g, `_${spec.name}`));
    }
  }
  return simpleBox(spec.title, lines);
}

function run(name, args, opts) {
  const spec = registry[name];
  if (!spec) fail(`Unknown command: ${name}`);
  const list = (Array.isArray(args) ? args : []).map((a) => String(a));
  if (list.length < spec.minArgs) return usageText(spec);
  if (list.length > spec.maxArgs) fail(`Too many arguments. Usage: _${spec.name} ${spec.usage}`);
  const lines = spec.run(list, opts || {});
  const text = simpleBox(spec.title, Array.isArray(lines) ? lines : [String(lines)]);
  if (/NaN|Infinity/.test(text)) fail("Result is not a valid number");
  return text;
}

function command(name) {
  const spec = registry[name];
  if (!spec) fail(`Unknown command: ${name}`);
  const guide = `{pn} ${spec.usage}` + (spec.extra ? `\n${spec.extra}` : "");
  return {
    config: {
      name: spec.name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 2,
      role: 0,
      description: { en: spec.description },
      shortDescription: spec.shortDescription,
      category: "utility",
      guide: { en: guide }
    },
    onStart: async function (ctx) {
      return ctx.message.reply(run(name, (ctx && ctx.args) || []));
    },
    _test: {
      run: (args, opts) => run(name, args, opts),
      registry,
      names
    }
  };
}

module.exports = {
  command,
  registry,
  names,
  _test: { registry, names, command, run }
};
