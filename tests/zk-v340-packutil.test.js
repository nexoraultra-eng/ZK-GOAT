"use strict";

/**
 * ZK Bot — utility / math / converter pack (zkPackUtil).
 * Every command: one deterministic known-value success and
 * one invalid-input failure, plus usage on missing args.
 * Local only, no network. Failure throws (bot reacts ❌).
 * Run: node --test tests/zk-v340-packutil.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pack = require("../scripts/cmds/assets/zkPackUtil.js");

const EXPECTED = [
  "agecalc", "bmi", "tempconvert", "weightconvert", "lengthconvert",
  "areaconvert", "volumeconvert", "speedconvert", "timeconvert",
  "dataconvert", "percentage", "percentchange", "discount", "tipcalc",
  "loancalc", "interestcalc", "compoundinterest", "romannumeral",
  "primecheck", "factorial", "fibonacci", "gcd", "lcm", "squareroot",
  "power", "logarithm", "average", "median", "mode", "range", "stddev",
  "quadratic", "trianglearea", "circlearea", "rectanglearea",
  "pythagoras", "fraction", "binarytodecimal", "decimaltobinary",
  "octalconvert", "hexconvert", "numberwords", "countdown", "datediff",
  "dayofweek", "leapyear", "randomnumber", "randomcolor", "rgbtohex",
  "hextorgb"
];

const NOW = { now: "2026-12-22" };

// [name, args, expected substring, opts?]
const SUCCESS = [
  ["agecalc", ["2000-01-15"], "Age: 26 years, 11 months, 7 days", NOW],
  ["bmi", ["70", "175"], "BMI: 22.86"],
  ["tempconvert", ["100", "c", "f"], "100 °C = 212 °F"],
  ["weightconvert", ["1", "kg", "g"], "1 kg = 1000 g"],
  ["lengthconvert", ["1", "km", "m"], "1 km = 1000 m"],
  ["areaconvert", ["1", "m2", "cm2"], "1 m2 = 10000 cm2"],
  ["volumeconvert", ["1", "l", "ml"], "1 l = 1000 ml"],
  ["speedconvert", ["36", "kmph", "mps"], "36 km/h = 10 m/s"],
  ["timeconvert", ["2", "h", "min"], "2 h = 120 min"],
  ["dataconvert", ["1", "gb", "mb"], "1 GB = 1000 MB"],
  ["percentage", ["25", "200"], "25 of 200 = 12.5%"],
  ["percentchange", ["100", "150"], "Change: +50% (increase)"],
  ["discount", ["200", "25"], "Final price: 150.00"],
  ["tipcalc", ["100", "10", "2"], "Per person (2): 55.00"],
  ["loancalc", ["10000", "12", "1"], "Monthly payment: 888.49"],
  ["interestcalc", ["1000", "5", "2"], "Simple interest: 100.00"],
  ["compoundinterest", ["1000", "10", "2"], "Amount: 1210.00"],
  ["romannumeral", ["2024"], "2024 = MMXXIV"],
  ["primecheck", ["97"], "97 is prime"],
  ["factorial", ["5"], "5! = 120"],
  ["fibonacci", ["10"], "F(10) = 55"],
  ["gcd", ["12", "18"], "GCD(12, 18) = 6"],
  ["lcm", ["4", "6"], "LCM(4, 6) = 12"],
  ["squareroot", ["144"], "√144 = 12"],
  ["power", ["2", "10"], "2^10 = 1024"],
  ["logarithm", ["1000"], "log10(1000) = 3"],
  ["average", ["2", "4", "6"], "Average: 4"],
  ["median", ["1", "3", "2"], "Median: 2"],
  ["mode", ["1", "2", "2", "3"], "Mode: 2"],
  ["range", ["3", "9", "5"], "Range: 6"],
  ["stddev", ["2", "4", "4", "4", "5", "5", "7", "9"], "Population std dev: 2"],
  ["quadratic", ["1", "-5", "6"], "x1 = 3"],
  ["trianglearea", ["10", "5"], "Area: 25"],
  ["circlearea", ["7"], "Area: 153.93804"],
  ["rectanglearea", ["5", "4"], "Area: 20"],
  ["pythagoras", ["3", "4"], "Hypotenuse: 5"],
  ["fraction", ["6/8"], "Fraction: 3/4"],
  ["binarytodecimal", ["1010"], "1010 (binary) = 10 (decimal)"],
  ["decimaltobinary", ["10"], "10 (decimal) = 1010 (binary)"],
  ["octalconvert", ["17", "octal", "decimal"], "17 (octal) = 15 (decimal)"],
  ["hexconvert", ["ff", "hex", "decimal"], "FF (hex) = 255 (decimal)"],
  ["numberwords", ["123"], "123 = One hundred twenty-three"],
  ["countdown", ["2026-12-25"], "Days left: 3", NOW],
  ["datediff", ["2026-12-22", "2026-12-25"], "Days: 3"],
  ["dayofweek", ["2026-12-22"], "2026-12-22 is a Tuesday"],
  ["leapyear", ["2024"], "2024 is a leap year"],
  ["randomnumber", ["1", "100", "42"], "Random number (1-100): 61"],
  ["randomcolor", ["42"], "Color: #9972DA"],
  ["rgbtohex", ["255", "0", "0"], "rgb(255, 0, 0) = #FF0000"],
  ["hextorgb", ["#FF0000"], "#FF0000 = rgb(255, 0, 0)"]
];

// [name, args] — must throw, never reply with an error text.
const INVALID = [
  ["agecalc", ["2999-01-01"]],
  ["bmi", ["abc", "175"]],
  ["tempconvert", ["100", "c", "x"]],
  ["weightconvert", ["-1", "kg", "g"]],
  ["lengthconvert", ["1", "km", "xx"]],
  ["areaconvert", ["-1", "m2", "cm2"]],
  ["volumeconvert", ["1", "l", "xx"]],
  ["speedconvert", ["-5", "kmph", "mps"]],
  ["timeconvert", ["1", "h", "xx"]],
  ["dataconvert", ["1", "gb", "xx"]],
  ["percentage", ["25", "0"]],
  ["percentchange", ["0", "100"]],
  ["discount", ["200", "101"]],
  ["tipcalc", ["100", "10", "0"]],
  ["loancalc", ["-1000", "12", "1"]],
  ["interestcalc", ["1000", "5", "-1"]],
  ["compoundinterest", ["1000", "10", "2", "0"]],
  ["romannumeral", ["4000"]],
  ["primecheck", ["-7"]],
  ["factorial", ["-1"]],
  ["fibonacci", ["-1"]],
  ["gcd", ["0", "0"]],
  ["lcm", ["0", "5"]],
  ["squareroot", ["-4"]],
  ["power", ["0", "-1"]],
  ["logarithm", ["0"]],
  ["average", ["a", "b"]],
  ["median", ["x"]],
  ["mode", ["x", "y"]],
  ["range", ["x"]],
  ["stddev", ["a", "b"]],
  ["quadratic", ["0", "2", "1"]],
  ["trianglearea", ["1", "2", "10"]],
  ["circlearea", ["-7"]],
  ["rectanglearea", ["5", "-4"]],
  ["pythagoras", ["-3", "4"]],
  ["fraction", ["1/0"]],
  ["binarytodecimal", ["102"]],
  ["decimaltobinary", ["1.5"]],
  ["octalconvert", ["18", "octal", "decimal"]],
  ["hexconvert", ["gg", "hex", "decimal"]],
  ["numberwords", ["1.5"]],
  ["countdown", ["2000-01-01"]],
  ["datediff", ["2026-13-01", "2026-12-01"]],
  ["dayofweek", ["22-12-2026"]],
  ["leapyear", ["abc"]],
  ["randomnumber", ["100", "1"]],
  ["randomcolor", ["abc"]],
  ["rgbtohex", ["256", "0", "0"]],
  ["hextorgb", ["#GGGGGG"]]
];

test("registry holds exactly the pack commands, in order", () => {
  assert.deepEqual(pack.names, EXPECTED);
  assert.deepEqual(pack._test.names, EXPECTED);
  assert.deepEqual(Object.keys(pack.registry), EXPECTED);
  assert.deepEqual(Object.keys(pack._test.registry), EXPECTED);
  assert.equal(EXPECTED.length, 50);
  assert.throws(() => pack.command("nosuchcommand"), /Unknown command/);
});

test("success and invalid tables cover every command", () => {
  assert.deepEqual(SUCCESS.map(([name]) => name), EXPECTED);
  assert.deepEqual(INVALID.map(([name]) => name), EXPECTED);
});

test("every wrapper file is the thin pack wrapper with valid config", () => {
  for (const name of EXPECTED) {
    const file = path.join(__dirname, "..", "scripts", "cmds", `${name}.js`);
    assert.equal(
      fs.readFileSync(file, "utf8"),
      `"use strict";\nconst pack = require("./assets/zkPackUtil.js");\nmodule.exports = pack.command("${name}");\n`,
      `${name} wrapper content`
    );
    const cmd = require(file);
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(cmd.config.countDown, 2);
    assert.equal(cmd.config.role, 0);
    assert.equal(cmd.config.category, "utility");
    assert.ok(cmd.config.description.en.length > 0, `${name} description`);
    assert.ok(cmd.config.shortDescription.length > 0, `${name} shortDescription`);
    assert.ok(cmd.config.guide.en.includes("{pn}"), `${name} guide`);
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd._test.run, "function");
    assert.deepEqual(cmd._test.names, EXPECTED);
  }
});

test("converter guides document their units", () => {
  for (const name of ["tempconvert", "weightconvert", "lengthconvert", "areaconvert",
    "volumeconvert", "speedconvert", "timeconvert", "dataconvert"]) {
    const cmd = require(path.join(__dirname, "..", "scripts", "cmds", `${name}.js`));
    assert.match(cmd.config.guide.en, /Units: /, name);
    assert.match(cmd.config.guide.en, /\{pn\} \S+ \S+ \S+/, name);
  }
  for (const name of ["octalconvert", "hexconvert"]) {
    const cmd = require(path.join(__dirname, "..", "scripts", "cmds", `${name}.js`));
    assert.match(cmd.config.guide.en, /Bases: binary, octal, decimal, hex/, name);
  }
});

for (const [name, args, expected, opts] of SUCCESS) {
  test(`${name}: known-value success`, () => {
    const out = pack._test.run(name, args, opts);
    assert.ok(out.includes(expected), `${name} output missing "${expected}":\n${out}`);
    assert.ok(!/NaN|Infinity/.test(out), `${name} leaked NaN/Infinity`);
  });
}

for (const [name, args] of INVALID) {
  test(`${name}: invalid input throws`, () => {
    assert.throws(() => pack._test.run(name, args), Error, name);
  });
}

test("missing args reply with usage (randomcolor needs none)", () => {
  for (const name of EXPECTED) {
    const out = pack._test.run(name, []);
    if (name === "randomcolor") {
      assert.match(out, /Color: #[0-9A-F]{6}/);
    } else {
      assert.ok(out.includes("Usage:"), `${name} usage`);
      assert.ok(out.includes(`_${name}`), `${name} usage name`);
    }
  }
  assert.ok(pack._test.run("bmi", ["70"]).includes("Usage:"));
  assert.ok(pack._test.run("tempconvert", ["100", "c"]).includes("Usage:"));
  assert.ok(pack._test.run("stddev", ["5"]).includes("Usage:"));
  assert.throws(() => pack._test.run("bmi", ["70", "175", "extra"]), /Too many arguments/);
});

test("extra known values", () => {
  const run = (name, args, opts) => pack._test.run(name, args, opts);
  assert.ok(run("bmi", ["70", "1.75"]).includes("BMI: 22.86"));
  assert.ok(run("bmi", ["70", "175cm"]).includes("Category: Normal"));
  assert.ok(run("tempconvert", ["32", "f", "c"]).includes("32 °F = 0 °C"));
  assert.ok(run("tempconvert", ["0", "c", "k"]).includes("0 °C = 273.15 K"));
  assert.throws(() => run("tempconvert", ["-300", "c", "f"]), /absolute zero/);
  assert.ok(run("dataconvert", ["1", "gib", "mib"]).includes("1 GiB = 1024 MiB"));
  assert.ok(run("percentage", ["20", "of", "150"]).includes("20% of 150 = 30"));
  assert.ok(run("percentchange", ["200", "150"]).includes("-25% (decrease)"));
  assert.ok(run("loancalc", ["1200", "0", "1"]).includes("Monthly payment: 100.00"));
  assert.ok(run("compoundinterest", ["1000", "12", "1", "12"]).includes("Amount: 1126.83"));
  assert.ok(run("romannumeral", ["MMXXIV"]).includes("MMXXIV = 2024"));
  assert.throws(() => run("romannumeral", ["IIII"]), /Invalid Roman/);
  assert.ok(run("primecheck", ["91"]).includes("91 = 7 × 13"));
  assert.ok(run("primecheck", ["1"]).includes("1 is not prime"));
  assert.ok(run("factorial", ["0"]).includes("0! = 1"));
  assert.ok(run("factorial", ["20"]).includes("2432902008176640000"));
  assert.ok(run("gcd", ["12", "18", "30"]).includes("= 6"));
  assert.ok(run("squareroot", ["27", "3"]).includes("= 3"));
  assert.ok(run("logarithm", ["8", "2"]).includes("log2(8) = 3"));
  assert.ok(run("median", ["1", "2", "3", "4"]).includes("Median: 2.5"));
  assert.ok(run("mode", ["1", "2", "3"]).includes("Mode: none"));
  assert.ok(run("quadratic", ["1", "-5", "6"]).includes("x2 = 2"));
  assert.ok(run("quadratic", ["1", "-2", "5"]).includes("x1 = 1 + 2i"));
  assert.ok(run("trianglearea", ["3", "4", "5"]).includes("Area: 6"));
  assert.ok(run("fraction", ["0.75"]).includes("Fraction: 3/4"));
  assert.ok(run("fraction", ["6", "8"]).includes("Fraction: 3/4"));
  assert.ok(run("hexconvert", ["255", "decimal", "hex"]).includes("= FF (hex)"));
  assert.ok(run("numberwords", ["0"]).includes("0 = Zero"));
  assert.ok(run("numberwords", ["1000000"]).includes("One million"));
  assert.ok(run("countdown", ["2026-12-22"], NOW).includes("is today"));
  assert.throws(() => run("countdown", ["2026-12-21"], NOW), /past/);
  assert.throws(() => run("agecalc", ["2023-02-29"], NOW), /Invalid birth date/);
  assert.ok(run("leapyear", ["1900"]).includes("1900 is not a leap year"));
  assert.ok(run("leapyear", ["2000"]).includes("2000 is a leap year"));
  assert.ok(run("hextorgb", ["#f00"]).includes("rgb(255, 0, 0)"));
  assert.throws(() => run("power", ["-2", "0.5"]), /not a real/);
  assert.throws(() => run("power", ["10", "400"]), /too large/);
});

test("seeded random is repeatable, unseeded stays in range", () => {
  assert.equal(
    pack._test.run("randomnumber", ["1", "100", "42"]),
    pack._test.run("randomnumber", ["1", "100", "42"])
  );
  assert.equal(
    pack._test.run("randomcolor", ["7"]),
    pack._test.run("randomcolor", ["7"])
  );
  for (let i = 0; i < 20; i++) {
    const out = pack._test.run("randomnumber", ["5", "5"]);
    assert.ok(out.includes(": 5"), out);
    assert.match(pack._test.run("randomcolor", []), /Color: #[0-9A-F]{6}/);
  }
});

test("onStart replies with result, usage, and throws on invalid", async () => {
  const bmi = require("../scripts/cmds/bmi.js");
  const makeCtx = (args) => {
    const replies = [];
    return {
      args,
      replies,
      message: { reply: async (msg) => { replies.push(msg); return { messageID: "m1" }; } }
    };
  };

  const ok = makeCtx(["70", "175"]);
  await bmi.onStart(ok);
  assert.ok(ok.replies[0].includes("BMI: 22.86"));

  const empty = makeCtx([]);
  await bmi.onStart(empty);
  assert.ok(empty.replies[0].includes("Usage:"));

  await assert.rejects(() => bmi.onStart(makeCtx(["abc", "175"])), /Invalid weight/);
});
