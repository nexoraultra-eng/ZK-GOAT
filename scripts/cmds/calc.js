"use strict";

/**
 * Calc — ZK Bot (by ZK Zihad)
 * Safe math calculator. No eval: a small tokenizer +
 * recursive-descent parser written for ZK Bot.
 *
 * Supports: + - * / % ^, parentheses, unary +/-, pi, e,
 * sqrt, abs, floor, ceil, round, sin, cos, tan, log, ln,
 * min, max. Angles for sin/cos/tan are radians.
 *
 * Usage: _calc (12+8)*3/4
 */

const { zkBox, simpleBox, errorBox } = require("./assets/zkBox.js");

const CONSTANTS = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };
const FUNCTIONS = {
  sqrt: { arity: 1, fn: Math.sqrt },
  abs: { arity: 1, fn: Math.abs },
  floor: { arity: 1, fn: Math.floor },
  ceil: { arity: 1, fn: Math.ceil },
  round: { arity: 1, fn: Math.round },
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  tan: { arity: 1, fn: Math.tan },
  log: { arity: 1, fn: Math.log10 },
  ln: { arity: 1, fn: Math.log },
  min: { arity: 2, fn: Math.min },
  max: { arity: 2, fn: Math.max }
};

function tokenize(input) {
  const text = String(input || "").replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let dots = 0;
      while (j < text.length && /[0-9.]/.test(text[j])) {
        if (text[j] === ".") dots++;
        j++;
      }
      // Scientific notation: 1.5e3, 2E-2 (only when digits follow).
      if ((text[j] === "e" || text[j] === "E") && /[0-9]/.test(text[j + 1] || "") || ((text[j] === "e" || text[j] === "E") && (text[j + 1] === "+" || text[j + 1] === "-") && /[0-9]/.test(text[j + 2] || ""))) {
        j++;
        if (text[j] === "+" || text[j] === "-") j++;
        while (j < text.length && /[0-9]/.test(text[j])) j++;
      }
      const raw = text.slice(i, j);
      if (dots > 1 || raw === ".") throw new Error(`Invalid number: ${raw}`);
      tokens.push({ type: "number", value: Number(raw) });
      i = j;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < text.length && /[a-zA-Z]/.test(text[j])) j++;
      tokens.push({ type: "name", value: text.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if ("+-*/%^(),".includes(ch)) {
      tokens.push({ type: ch, value: ch });
      i++;
      continue;
    }
    throw new Error(`Unsupported character: ${ch}`);
  }
  tokens.push({ type: "eof", value: "" });
  return tokens;
}

function createParser(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = (type) => {
    const token = tokens[pos];
    if (type && token.type !== type) throw new Error(`Expected ${type}, got ${token.value || token.type}`);
    pos++;
    return token;
  };
  const match = (type) => {
    if (peek().type !== type) return false;
    pos++;
    return true;
  };

  function parseExpression() {
    let value = parseTerm();
    while (peek().type === "+" || peek().type === "-") {
      const op = consume().type;
      const rhs = parseTerm();
      value = op === "+" ? value + rhs : value - rhs;
    }
    return value;
  }

  function parseTerm() {
    let value = parsePower();
    while (["*", "/", "%"].includes(peek().type)) {
      const op = consume().type;
      const rhs = parsePower();
      if ((op === "/" || op === "%") && rhs === 0) throw new Error("Division by zero");
      if (op === "*") value *= rhs;
      else if (op === "/") value /= rhs;
      else value %= rhs;
    }
    return value;
  }

  function parsePower() {
    let value = parseUnary();
    if (match("^")) {
      const exponent = parsePower(); // right-associative
      if (Math.abs(exponent) > 1000) throw new Error("Exponent too large");
      value = Math.pow(value, exponent);
    }
    return value;
  }

  function parseUnary() {
    if (match("+")) return parseUnary();
    if (match("-")) return -parseUnary();
    return parsePrimary();
  }

  function parsePrimary() {
    const token = peek();
    if (token.type === "number") {
      consume();
      return token.value;
    }
    if (match("(")) {
      const value = parseExpression();
      consume(")");
      return value;
    }
    if (token.type === "name") {
      const name = consume().value;
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, name)) return CONSTANTS[name];
      const spec = FUNCTIONS[name];
      if (!spec) throw new Error(`Unknown name: ${name}`);
      consume("(");
      const args = [];
      if (peek().type !== ")") {
        do {
          args.push(parseExpression());
        } while (match(","));
      }
      consume(")");
      if (args.length !== spec.arity) throw new Error(`${name} needs ${spec.arity} argument(s)`);
      return spec.fn(...args);
    }
    throw new Error(`Unexpected token: ${token.value || token.type}`);
  }

  return {
    parse() {
      const value = parseExpression();
      if (peek().type !== "eof") throw new Error(`Unexpected extra input: ${peek().value}`);
      return value;
    }
  };
}

function calculate(expression) {
  const text = String(expression || "").trim();
  if (!text) throw new Error("Enter an expression");
  if (text.length > 300) throw new Error("Expression is too long");
  const result = createParser(tokenize(text)).parse();
  if (!Number.isFinite(result)) throw new Error("Result is not finite (overflow or invalid operation)");
  return result;
}

function formatResult(value) {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const rounded = Number(value.toPrecision(12));
  return String(rounded);
}

function formatCalc(expression, result) {
  return zkBox({
    title: "Calculator",
    icon: "🧮",
    sections: [
      {
        lines: [
          { label: "Expression", value: expression },
          { label: "Result", value: formatResult(result) }
        ]
      }
    ]
  });
}

async function run(ctx) {
  const expression = (ctx.args || []).join(" ").trim();
  if (!expression) {
    return ctx.message.reply(simpleBox("Calculator", [
      "Usage:",
      "_calc (12+8)*3/4",
      "_calc sqrt(144)+2^3",
      "_calc min(5,9)+max(2,7)"
    ], "🧮"));
  }
  try {
    return ctx.message.reply(formatCalc(expression, calculate(expression)));
  } catch (err) {
    return ctx.message.reply(errorBox("Calculator", `Could not calculate: ${err.message || err}`));
  }
}

module.exports = {
  config: {
    name: "calc",
    aliases: ["calculate", "math"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 2,
    role: 0,
    description: {
      en: "Safe math calculator (no eval)"
    },
    shortDescription: "Math calculator",
    longDescription:
      "Calculate math expressions safely with ZK Bot's own parser: + - * / % ^, parentheses, pi/e, sqrt/abs/floor/ceil/round/sin/cos/tan/log/ln/min/max. Angles are radians.",
    category: "utility",
    guide: {
      en: "{pn} <expression>\nExample: {pn} (12+8)*3/4"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { tokenize, calculate, formatResult, formatCalc, run }
};
