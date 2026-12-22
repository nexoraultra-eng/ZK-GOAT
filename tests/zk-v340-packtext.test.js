"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const pack = require("../scripts/cmds/assets/zkPackText.js");
const { registry, names } = pack._test;

const EXPECTED = [
  "reverse", "upper", "lower", "titlecase", "sentencecase", "alternating",
  "mocktext", "vaporwave", "boldtext", "italictext", "monospace",
  "smallcaps", "bubbletext", "fliptext", "zalgo", "leet", "binary",
  "morse", "base64", "base32", "hexencode", "urlencode", "rot13",
  "caesar", "atbash", "repeat", "countwords", "countchars",
  "removespaces", "slugify", "passwordgen", "uuid", "hash", "md5",
  "sha256", "randomstring", "anagram", "palindrome"
];

function run(name, text = "") {
  return registry[name].run({
    args: text ? text.split(" ") : [],
    text
  });
}

test("registry holds every text command", () => {
  assert.deepEqual(names, EXPECTED);
  for (const name of EXPECTED) {
    assert.equal(registry[name].category, "utility", name);
    assert.ok(registry[name].desc, name);
    assert.ok(registry[name].guide, name);
    assert.equal(typeof registry[name].run, "function", name);
  }
});

test("every wrapper exposes the standard config", () => {
  for (const name of EXPECTED) {
    const cmd = require(`../scripts/cmds/${name}.js`);
    assert.equal(cmd.config.name, name);
    assert.equal(cmd.config.version, "1.0");
    assert.equal(cmd.config.author, "ZK Zihad");
    assert.equal(cmd.config.countDown, 2);
    assert.equal(cmd.config.role, 0);
    assert.equal(cmd.config.category, "utility");
    assert.equal(cmd.config.description.en, registry[name].desc);
    assert.equal(cmd.config.shortDescription, registry[name].desc);
    assert.equal(cmd.config.guide.en, registry[name].guide);
    assert.equal(typeof cmd.onStart, "function");
    assert.equal(typeof cmd._test.run, "function");
  }
});

test("case and order transforms", () => {
  assert.equal(run("reverse", "hello"), "olleh");
  assert.equal(run("reverse", "ab cd"), "dc ba");
  assert.equal(run("upper", "hello World"), "HELLO WORLD");
  assert.equal(run("lower", "Hello WORLD"), "hello world");
  assert.equal(run("titlecase", "hELLO wORLD"), "Hello World");
  assert.equal(
    run("sentencecase", "hello world. how are you? fine"),
    "Hello world. How are you? Fine"
  );
  assert.equal(run("alternating", "hello"), "hElLo");
  assert.equal(run("alternating", "ab cd"), "aB cD");
  const mock = run("mocktext", "hello world");
  assert.equal(mock.toLowerCase(), "hello world");
  assert.notEqual(mock, "hello world");
  assert.notEqual(mock, "HELLO WORLD");
  assert.equal(run("mocktext", "hello world"), mock); // stable per input
});

test("unicode style transforms actually transform", () => {
  assert.equal(run("vaporwave", "hi"), "ｈｉ");
  assert.equal(run("vaporwave", "a b"), "ａ　ｂ");
  assert.equal(run("boldtext", "Ab1"), "𝐀𝐛𝟏");
  assert.equal(run("italictext", "Abh"), "𝐴𝑏ℎ");
  assert.equal(run("monospace", "Ab1"), "𝙰𝚋𝟷");
  assert.equal(run("smallcaps", "abcxyz"), "ᴀʙᴄxʏᴢ");
  assert.equal(run("smallcaps", "HELLO"), "ʜᴇʟʟᴏ");
  assert.equal(run("bubbletext", "Ab10"), "Ⓐⓑ①⓪");
  assert.equal(run("fliptext", "hello"), "ollǝɥ");
  assert.equal(run("fliptext", "abc"), "ɔqɐ");
  const zalgo = run("zalgo", "hi");
  assert.ok(zalgo.length > 2);
  assert.equal(zalgo.replace(/[̀-ͯ]/g, ""), "hi");
  assert.equal(run("leet", "leet"), "1337");
  assert.equal(run("leet", "hello"), "h3110");
});

test("encoders encode and decode", () => {
  assert.equal(run("binary", "A"), "01000001");
  assert.equal(run("binary", "hi"), "01101000 01101001");
  assert.equal(run("binary", "decode 01000001"), "A");
  assert.equal(run("binary", "decode 01101000 01101001"), "hi");

  assert.equal(run("morse", "SOS"), "... --- ...");
  assert.equal(run("morse", "hi there"), ".... .. / - .... . .-. .");
  assert.equal(run("morse", "decode ... --- ..."), "SOS");

  assert.equal(run("base64", "hello"), "aGVsbG8=");
  assert.equal(run("base64", "decode aGVsbG8="), "hello");
  assert.equal(run("base64", "encode hello"), "aGVsbG8=");

  assert.equal(run("base32", "hello"), "NBSWY3DP");
  assert.equal(run("base32", "f"), "MY======");
  assert.equal(run("base32", "decode NBSWY3DP"), "hello");
  assert.equal(run("base32", "decode MY======"), "f");

  assert.equal(run("hexencode", "hi"), "6869");
  assert.equal(run("hexencode", "decode 6869"), "hi");

  assert.equal(run("urlencode", "a b&c"), "a%20b%26c");
  assert.equal(run("urlencode", "decode a%20b"), "a b");
});

test("ciphers", () => {
  assert.equal(run("rot13", "hello"), "uryyb");
  assert.equal(run("rot13", run("rot13", "hello")), "hello");
  assert.equal(run("caesar", "3 hello"), "khoor");
  assert.equal(run("caesar", "decode 3 khoor"), "hello");
  assert.equal(run("caesar", "-1 bcd"), "abc");
  assert.equal(run("caesar", "29 abc"), "def");
  assert.equal(run("atbash", "abc xyz"), "zyx cba");
  assert.equal(run("atbash", "Hello"), "Svool");
});

test("text utilities", () => {
  assert.equal(run("repeat", "3 hi"), "hi\nhi\nhi");
  assert.equal(run("repeat", "2 hello world"), "hello world\nhello world");
  assert.equal(run("countwords", "one two three"), "Words: 3");
  assert.equal(run("countwords", "one"), "Words: 1");
  assert.equal(run("countchars", "a b"), "Characters: 3\nWithout spaces: 2");
  assert.equal(run("removespaces", "a b  c"), "abc");
  assert.equal(run("slugify", "Hello World!"), "hello-world");
  assert.equal(run("slugify", "Café Menu"), "cafe-menu");
});

test("generators and hashes", () => {
  assert.equal(run("passwordgen").length, 16);
  assert.equal(run("passwordgen", "20").length, 20);
  assert.equal(run("passwordgen", "64").length, 64);
  assert.match(
    run("uuid"),
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.equal(
    run("hash", "abc"),
    "a9993e364706816aba3e25717850c26c9cd0d89d"
  );
  assert.equal(run("md5", "abc"), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(
    run("sha256", "abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  assert.equal(run("randomstring").length, 12);
  assert.match(run("randomstring", "10"), /^[A-Za-z0-9]{10}$/);
});

test("anagram and palindrome", () => {
  assert.equal(run("anagram", "listen silent"), "Yes, anagram");
  assert.equal(run("anagram", "hello world"), "No, not anagram");
  const perms = run("anagram", "abc").split("\n");
  assert.deepEqual(perms, ["abc", "acb", "bac", "bca", "cab", "cba"]);
  const capped = run("anagram", "abcdefg").split("\n");
  assert.equal(capped.length, 20);
  assert.equal(new Set(capped).size, 20);

  assert.equal(run("palindrome", "racecar"), "Yes, palindrome");
  assert.equal(run("palindrome", "hello"), "No, not palindrome");
  assert.equal(
    run("palindrome", "A man a plan a canal Panama"),
    "Yes, palindrome"
  );
});

test("missing args throw short usage", () => {
  const optional = new Set(["passwordgen", "uuid", "randomstring"]);
  for (const name of EXPECTED) {
    if (optional.has(name)) continue;
    assert.throws(() => run(name), /Usage:/, name);
  }
  assert.throws(() => run("binary", "decode"), /Usage:/);
  assert.throws(() => run("caesar", "3"), /Usage:/);
  assert.throws(() => run("repeat", "3"), /Usage:/);
  assert.throws(() => run("uuid", "extra"), /Usage:/);
  assert.throws(() => run("anagram", "one two three"), /Usage:/);
});

test("invalid input throws", () => {
  assert.throws(() => run("binary", "decode 012"), /Invalid binary/);
  assert.throws(() => run("binary", "decode 0101"), /Invalid binary/);
  assert.throws(() => run("morse", "decode ......"), /Invalid morse/);
  assert.throws(() => run("morse", "héllo"), /Unsupported/);
  assert.throws(() => run("base64", "decode !!!"), /Invalid base64/);
  assert.throws(() => run("base32", "decode 0189"), /Invalid base32/);
  assert.throws(() => run("hexencode", "decode xyz"), /Invalid hex/);
  assert.throws(() => run("hexencode", "decode abc"), /Invalid hex/);
  assert.throws(() => run("urlencode", "decode %zz"), /Invalid URL/);
  assert.throws(() => run("caesar", "x hello"), /Usage:/);
  assert.throws(() => run("repeat", "0 hi"), /Count must be 1-20/);
  assert.throws(() => run("repeat", "21 hi"), /Count must be 1-20/);
  assert.throws(() => run("repeat", "x hi"), /Usage:/);
  assert.throws(() => run("slugify", "!!!"), /Nothing to slugify/);
  assert.throws(() => run("passwordgen", "3"), /Length must be 4-64/);
  assert.throws(() => run("passwordgen", "65"), /Length must be 4-64/);
  assert.throws(() => run("passwordgen", "abc"), /Usage:/);
  assert.throws(() => run("randomstring", "0"), /Length must be 1-64/);
  assert.throws(() => run("randomstring", "65"), /Length must be 1-64/);
  assert.throws(() => run("anagram", "abcdefghijk"), /too long/);
  assert.throws(() => run("anagram", "abc123"), /Letters only/);
  assert.throws(() => run("palindrome", "!!!"), /Letters or numbers/);
  assert.throws(() => run("reverse", "a".repeat(501)), /too long/);
});

test("onStart replies in a box, usage on missing args, throws on invalid", async () => {
  const reverse = require("../scripts/cmds/reverse.js");
  const sent = [];
  const message = { reply: (body) => sent.push(body) };

  await reverse.onStart({ args: ["hello"], message, prefix: "_" });
  assert.match(sent[0], /olleh/);
  assert.match(sent[0], /Reverse/);

  await reverse.onStart({ args: [], message, prefix: "_" });
  assert.match(sent[1], /Usage: _reverse <text>/);

  const base64 = require("../scripts/cmds/base64.js");
  await assert.rejects(
    () => base64.onStart({ args: ["decode", "!!!"], message, prefix: "_" }),
    /Invalid base64/
  );
});
