"use strict";

/**
 * zkPackText.js — ZK Bot text tools pack
 * Author : ZK Zihad
 *
 * Original local text transforms and encoders. No APIs.
 * Missing args reply with short usage; invalid input throws
 * so the handler reacts ❌.
 */

const crypto = require("crypto");
const { simpleBox } = require("./zkBox.js");

const MAX_INPUT = 500;
const MAX_OUTPUT = 6000;

class UsageError extends Error {}

function ctxArgs(ctx) {
  if (ctx && Array.isArray(ctx.args)) return ctx.args.map(String);
  if (ctx && typeof ctx.text === "string" && ctx.text.trim()) {
    return ctx.text.trim().split(/\s+/);
  }
  return [];
}

function ctxText(ctx) {
  if (ctx && typeof ctx.text === "string" && ctx.text.trim()) return ctx.text.trim();
  return ctxArgs(ctx).join(" ");
}

function needText(ctx, guide) {
  const text = ctxText(ctx);
  if (!text) throw new UsageError(`Usage: ${guide}`);
  return text;
}

// Split an optional leading "encode"/"decode" word off the args.
function modeText(ctx, guide) {
  const args = ctxArgs(ctx);
  let mode = "encode";
  if (args.length && /^(encode|decode)$/i.test(args[0])) {
    mode = args.shift().toLowerCase();
  }
  const text = args.join(" ").trim();
  if (!text) throw new UsageError(`Usage: ${guide}`);
  return { mode, text };
}

function mapChars(text, fn) {
  return [...text].map(fn).join("");
}

// Shift a letter into a mathematical alphanumeric block.
function mathLetter(ch, upperBase, lowerBase, digitBase) {
  const code = ch.codePointAt(0);
  if (code >= 65 && code <= 90) return String.fromCodePoint(upperBase + code - 65);
  if (code >= 97 && code <= 122) return String.fromCodePoint(lowerBase + code - 97);
  if (digitBase && code >= 48 && code <= 57) {
    return String.fromCodePoint(digitBase + code - 48);
  }
  return ch;
}

function caesarShift(text, shift) {
  const s = ((shift % 26) + 26) % 26;
  return mapChars(text, (ch) => {
    const code = ch.codePointAt(0);
    if (code >= 65 && code <= 90) return String.fromCharCode(65 + ((code - 65 + s) % 26));
    if (code >= 97 && code <= 122) return String.fromCharCode(97 + ((code - 97 + s) % 26));
    return ch;
  });
}

const SMALLCAPS = "ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡxʏᴢ";

const FLIP = {
  a: "ɐ", b: "q", c: "ɔ", d: "p", e: "ǝ", f: "ɟ", g: "ƃ", h: "ɥ",
  i: "ᴉ", j: "ɾ", k: "ʞ", l: "l", m: "ɯ", n: "u", o: "o", p: "d",
  q: "b", r: "ɹ", s: "s", t: "ʇ", u: "n", v: "ʌ", w: "ʍ", x: "x",
  y: "ʎ", z: "z",
  A: "∀", B: "𐐒", C: "Ɔ", D: "ᗡ", E: "Ǝ", F: "Ⅎ", G: "⅁", H: "H",
  I: "I", J: "ſ", K: "ʞ", L: "˥", M: "W", N: "N", O: "O", P: "Ԁ",
  Q: "Ό", R: "ᴚ", S: "S", T: "⊥", U: "∩", V: "Λ", W: "M", X: "X",
  Y: "⅄", Z: "Z",
  0: "0", 1: "Ɩ", 2: "ᄅ", 3: "Ɛ", 4: "ㄣ", 5: "ϛ", 6: "9", 7: "ㄥ",
  8: "8", 9: "6",
  ".": "˙", ",": "'", "?": "¿", "!": "¡", "'": ",", '"': "„",
  "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{",
  "<": ">", ">": "<", "&": "⅋", "_": "‾"
};

const LEET = { a: "4", b: "8", e: "3", g: "6", i: "1", l: "1", o: "0", s: "5", t: "7", z: "2" };

const ZALGO_MARKS = [
  "̀", "́", "̂", "̃", "̄", "̆", "̇", "̈",
  "̊", "̋", "̌", "̓", "̔", "̴", "̵", "̶"
];

const MORSE = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.",
  H: "....", I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.",
  O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-",
  V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
  0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-",
  5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.",
  ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.",
  "!": "-.-.--", "/": "-..-.", "(": "-.--.", ")": "-.--.-",
  "&": ".-...", ":": "---...", ";": "-.-.-.", "=": "-...-",
  "+": ".-.-.", "-": "-....-", _: "..--.-", '"': ".-..-.",
  $: "...-..-", "@": ".--.-."
};
const MORSE_REVERSE = Object.fromEntries(
  Object.entries(MORSE).map(([ch, code]) => [code, ch])
);

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(text) {
  const bytes = Buffer.from(text, "utf8");
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  while (out.length % 8) out += "=";
  return out;
}

function base32Decode(text) {
  const clean = text.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z2-7]+={0,6}$/.test(clean)) throw new Error("Invalid base32");
  const body = clean.replace(/=+$/, "");
  if ([1, 3, 6].includes(body.length % 8)) throw new Error("Invalid base32");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of body) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return decodeUtf8(Buffer.from(bytes), "base32");
}

// Strict UTF-8: invalid bytes throw instead of
// replying with replacement characters.
function decodeUtf8(bytes, label) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (_) {
    throw new Error(`Invalid ${label}`);
  }
}

function hashHex(algorithm, text) {
  return crypto.createHash(algorithm).update(text, "utf8").digest("hex");
}

function randomFrom(charset, length) {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += charset[crypto.randomInt(charset.length)];
  }
  return out;
}

function optionalLength(ctx, guide, fallback, min, max) {
  const args = ctxArgs(ctx);
  if (!args.length) return fallback;
  if (args.length > 1 || !/^\d+$/.test(args[0])) {
    throw new UsageError(`Usage: ${guide}`);
  }
  const length = Number(args[0]);
  if (length < min || length > max) {
    throw new Error(`Length must be ${min}-${max}`);
  }
  return length;
}

function permutations(word, cap) {
  const seen = new Set();
  const out = [];
  const chars = [...word];
  const used = new Array(chars.length).fill(false);
  const current = [];
  (function walk() {
    if (out.length >= cap) return;
    if (current.length === chars.length) {
      const item = current.join("");
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
      return;
    }
    // Skip a letter already tried at this level, or a
    // word like "aaaaaaaaaa" walks all 10! orders to
    // find its single distinct permutation.
    const tried = new Set();
    for (let i = 0; i < chars.length; i++) {
      if (used[i] || tried.has(chars[i])) continue;
      tried.add(chars[i]);
      used[i] = true;
      current.push(chars[i]);
      walk();
      current.pop();
      used[i] = false;
      if (out.length >= cap) return;
    }
  })();
  return out;
}

// Registry entry builder: run(ctx) with input/output caps.
function def(desc, guide, fn) {
  return {
    desc,
    guide,
    category: "utility",
    run(ctx) {
      if (ctxText(ctx).length > MAX_INPUT) {
        throw new Error(`Text too long (max ${MAX_INPUT} chars)`);
      }
      const out = String(fn(ctx, guide));
      if (out.length > MAX_OUTPUT) throw new Error("Result too long");
      return out;
    }
  };
}

const registry = {
  reverse: def("Reverse text", "{pn} <text>", (ctx, guide) =>
    [...needText(ctx, guide)].reverse().join("")
  ),
  upper: def("Make text uppercase", "{pn} <text>", (ctx, guide) =>
    needText(ctx, guide).toUpperCase()
  ),
  lower: def("Make text lowercase", "{pn} <text>", (ctx, guide) =>
    needText(ctx, guide).toLowerCase()
  ),
  titlecase: def("Make text Title Case", "{pn} <text>", (ctx, guide) =>
    needText(ctx, guide)
      .toLowerCase()
      // Capitalise a letter only at a word start, so
      // "don't" stays "Don't", not "Don'T".
      .replace(/(^|[^a-z'])([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase())
  ),
  sentencecase: def("Make text Sentence case", "{pn} <text>", (ctx, guide) =>
    needText(ctx, guide)
      .toLowerCase()
      .replace(/(^\s*[a-z]|[.!?]\s*[a-z])/g, (m) => m.toUpperCase())
  ),
  alternating: def("Make text aLtErNaTiNg", "{pn} <text>", (ctx, guide) => {
    let i = 0;
    return mapChars(needText(ctx, guide), (ch) =>
      /[a-z]/i.test(ch) ? (i++ % 2 ? ch.toUpperCase() : ch.toLowerCase()) : ch
    );
  }),
  mocktext: def("Make mocking text", "{pn} <text>", (ctx, guide) => {
    const text = needText(ctx, guide);
    // Seeded by the text so the same input mocks the same way.
    let seed = 0;
    for (const ch of text) seed = (seed * 31 + ch.codePointAt(0)) >>> 0;
    return mapChars(text, (ch) => {
      if (!/[a-z]/i.test(ch)) return ch;
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 16) % 2 ? ch.toUpperCase() : ch.toLowerCase();
    });
  }),
  vaporwave: def("Make vaporwave text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => {
      const code = ch.codePointAt(0);
      if (ch === " ") return "　";
      if (code >= 33 && code <= 126) return String.fromCodePoint(code - 33 + 0xff01);
      return ch;
    })
  ),
  boldtext: def("Make bold text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => mathLetter(ch, 0x1d400, 0x1d41a, 0x1d7ce))
  ),
  italictext: def("Make italic text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) =>
      ch === "h" ? "ℎ" : mathLetter(ch, 0x1d434, 0x1d44e, 0)
    )
  ),
  monospace: def("Make monospace text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => mathLetter(ch, 0x1d670, 0x1d68a, 0x1d7f6))
  ),
  smallcaps: def("Make small caps text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide).toLowerCase(), (ch) => {
      const code = ch.codePointAt(0);
      return code >= 97 && code <= 122 ? SMALLCAPS[code - 97] : ch;
    })
  ),
  bubbletext: def("Make bubble text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => {
      const code = ch.codePointAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x24b6 + code - 65);
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x24d0 + code - 97);
      if (ch === "0") return "⓪";
      if (code >= 49 && code <= 57) return String.fromCodePoint(0x2460 + code - 49);
      return ch;
    })
  ),
  fliptext: def("Flip text upside down", "{pn} <text>", (ctx, guide) =>
    [...needText(ctx, guide)].reverse().map((ch) => FLIP[ch] || ch).join("")
  ),
  zalgo: def("Make zalgo text", "{pn} <text>", (ctx, guide) => {
    let i = 0;
    return mapChars(needText(ctx, guide), (ch) => {
      if (ch === " ") return ch;
      let out = ch;
      for (let j = 0; j < 3; j++) {
        out += ZALGO_MARKS[(i * 3 + j) % ZALGO_MARKS.length];
      }
      i++;
      return out;
    });
  }),
  leet: def("Make leet text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => LEET[ch.toLowerCase()] || ch)
  ),
  binary: def("Text to binary and back", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    if (mode === "encode") {
      return [...Buffer.from(text, "utf8")]
        .map((byte) => byte.toString(2).padStart(8, "0"))
        .join(" ");
    }
    const clean = text.replace(/\s+/g, "");
    if (!/^[01]+$/.test(clean) || clean.length % 8 !== 0) {
      throw new Error("Invalid binary");
    }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 8) {
      bytes.push(parseInt(clean.slice(i, i + 8), 2));
    }
    return decodeUtf8(Buffer.from(bytes), "binary");
  }),
  morse: def("Text to morse code and back", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    if (mode === "encode") {
      return text
        .toUpperCase()
        .split(/\s+/)
        .map((word) =>
          [...word]
            .map((ch) => {
              if (!MORSE[ch]) throw new Error("Unsupported character");
              return MORSE[ch];
            })
            .join(" ")
        )
        .join(" / ");
    }
    const words = text.split("/").map((word) => word.trim());
    // A bare or trailing "/" has no word on one side:
    // invalid, not a blank reply.
    if (words.some((word) => !word)) throw new Error("Invalid morse code");
    return words
      .map((word) =>
        word
          .split(/\s+/)
          .map((code) => {
            if (!MORSE_REVERSE[code]) throw new Error("Invalid morse code");
            return MORSE_REVERSE[code];
          })
          .join("")
      )
      .join(" ");
  }),
  base64: def("Text to base64 and back", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    if (mode === "encode") return Buffer.from(text, "utf8").toString("base64");
    const clean = text.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) {
      throw new Error("Invalid base64");
    }
    const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, "=");
    return decodeUtf8(Buffer.from(padded, "base64"), "base64");
  }),
  base32: def("Text to base32 and back", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    return mode === "encode" ? base32Encode(text) : base32Decode(text);
  }),
  hexencode: def("Text to hex and back", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    if (mode === "encode") return Buffer.from(text, "utf8").toString("hex");
    const clean = text.replace(/\s+/g, "");
    if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
      throw new Error("Invalid hex");
    }
    return decodeUtf8(Buffer.from(clean, "hex"), "hex");
  }),
  urlencode: def("URL encode and decode text", "{pn} [decode] <text>", (ctx, guide) => {
    const { mode, text } = modeText(ctx, guide);
    if (mode === "encode") return encodeURIComponent(text);
    try {
      return decodeURIComponent(text);
    } catch (_) {
      throw new Error("Invalid URL encoding");
    }
  }),
  rot13: def("ROT13 encode text", "{pn} <text>", (ctx, guide) =>
    caesarShift(needText(ctx, guide), 13)
  ),
  caesar: def("Caesar cipher with a shift", "{pn} [decode] <shift> <text>", (ctx, guide) => {
    const args = ctxArgs(ctx);
    let sign = 1;
    if (args.length && /^(encode|decode)$/i.test(args[0])) {
      if (args.shift().toLowerCase() === "decode") sign = -1;
    }
    if (args.length < 2 || !/^-?\d+$/.test(args[0])) {
      throw new UsageError(`Usage: ${guide}`);
    }
    const shift = Number(args.shift());
    return caesarShift(args.join(" "), sign * shift);
  }),
  atbash: def("Atbash cipher text", "{pn} <text>", (ctx, guide) =>
    mapChars(needText(ctx, guide), (ch) => {
      const code = ch.codePointAt(0);
      if (code >= 65 && code <= 90) return String.fromCharCode(155 - code);
      if (code >= 97 && code <= 122) return String.fromCharCode(219 - code);
      return ch;
    })
  ),
  repeat: def("Repeat text", "{pn} <count> <text>", (ctx, guide) => {
    const args = ctxArgs(ctx);
    if (args.length < 2 || !/^\d+$/.test(args[0])) {
      throw new UsageError(`Usage: ${guide}`);
    }
    const count = Number(args.shift());
    if (count < 1 || count > 20) throw new Error("Count must be 1-20");
    return Array(count).fill(args.join(" ")).join("\n");
  }),
  countwords: def("Count words in text", "{pn} <text>", (ctx, guide) =>
    `Words: ${needText(ctx, guide).split(/\s+/).filter(Boolean).length}`
  ),
  countchars: def("Count characters in text", "{pn} <text>", (ctx, guide) => {
    const text = needText(ctx, guide);
    return [
      `Characters: ${[...text].length}`,
      `Without spaces: ${[...text.replace(/\s/g, "")].length}`
    ].join("\n");
  }),
  removespaces: def("Remove spaces from text", "{pn} <text>", (ctx, guide) =>
    needText(ctx, guide).replace(/\s+/g, "")
  ),
  slugify: def("Make a URL slug", "{pn} <text>", (ctx, guide) => {
    const slug = needText(ctx, guide)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!slug) throw new Error("Nothing to slugify");
    return slug;
  }),
  passwordgen: def("Generate a strong password", "{pn} [length]", (ctx, guide) => {
    const length = optionalLength(ctx, guide, 16, 4, 64);
    return randomFrom(
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*",
      length
    );
  }),
  uuid: def("Generate a UUID", "{pn}", (ctx, guide) => {
    if (ctxArgs(ctx).length) throw new UsageError(`Usage: ${guide}`);
    return crypto.randomUUID();
  }),
  hash: def("SHA1 hash of text", "{pn} <text>", (ctx, guide) =>
    hashHex("sha1", needText(ctx, guide))
  ),
  md5: def("MD5 hash of text", "{pn} <text>", (ctx, guide) =>
    hashHex("md5", needText(ctx, guide))
  ),
  sha256: def("SHA256 hash of text", "{pn} <text>", (ctx, guide) =>
    hashHex("sha256", needText(ctx, guide))
  ),
  randomstring: def("Generate a random string", "{pn} [length]", (ctx, guide) => {
    const length = optionalLength(ctx, guide, 12, 1, 64);
    return randomFrom(
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
      length
    );
  }),
  anagram: def(
    "Check anagrams or list permutations",
    "{pn} <word> [word]",
    (ctx, guide) => {
      const args = ctxArgs(ctx);
      if (!args.length || args.length > 2) {
        throw new UsageError(`Usage: ${guide}`);
      }
      if (args.length === 2) {
        const clean = (word) => word.toLowerCase().replace(/[^a-z]/g, "");
        const [a, b] = args.map(clean);
        if (!a || !b) throw new Error("Letters only");
        const sorted = (word) => [...word].sort().join("");
        return sorted(a) === sorted(b) ? "Yes, anagram" : "No, not anagram";
      }
      const word = args[0].toLowerCase();
      if (!/^[a-z]+$/.test(word)) throw new Error("Letters only");
      if (word.length > 10) throw new Error("Word too long (max 10 letters)");
      return permutations(word, 20).join("\n");
    }
  ),
  palindrome: def("Check if text is a palindrome", "{pn} <text>", (ctx, guide) => {
    const clean = needText(ctx, guide).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!clean) throw new Error("Letters or numbers only");
    return clean === [...clean].reverse().join("")
      ? "Yes, palindrome"
      : "No, not palindrome";
  })
};

const names = Object.keys(registry);

function command(name) {
  const entry = registry[name];
  if (!entry) throw new Error(`Unknown text command: ${name}`);
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: 2,
      role: 0,
      description: { en: entry.desc },
      shortDescription: entry.desc,
      category: "utility",
      guide: { en: entry.guide }
    },
    onStart: async function (ctx) {
      const args = (ctx && ctx.args) || [];
      try {
        const out = entry.run({ args, text: args.join(" ") });
        return ctx.message.reply(simpleBox(title, [out]));
      } catch (err) {
        if (err instanceof UsageError) {
          const prefix = (ctx && ctx.prefix) || "_";
          const usage = err.message.replace("{pn}", `${prefix}${name}`);
          return ctx.message.reply(simpleBox(title, [usage]));
        }
        throw err;
      }
    },
    _test: { run: entry.run }
  };
}

module.exports = {
  command,
  _test: { registry, names }
};
