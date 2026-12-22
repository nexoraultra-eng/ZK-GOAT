"use strict";

/**
 * ZK Bot v3.4.1 — boot loader simulation pin.
 *
 * Live v3.4.0 showed LOADED 332 of 334 with no load errors: the boot
 * filter in bot/login/loadScripts.js excluded any file ending "eg.js"
 * (example files) and, in production, /(dev)\.js$/ (dev files) — which
 * silently swallowed the real commands beg.js and stddev.js.
 *
 * This test replays the exact boot filter (production) + registration
 * checks (config/category/name/onStart, duplicate name/alias) over
 * every scripts/cmds/*.js and asserts all of them register, so a
 * future command name can never be silently skipped again.
 *
 * Run: node --test tests/zk-v341-loader.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FORK = path.join(__dirname, "..");

// Universal stub so command modules that destructure global.utils /
// global.GoatBot at require time load exactly like they do at boot
// (where the real globals exist).
function stub(name) {
	const fn = function () { return stub(name + "()"); };
	return new Proxy(fn, {
		get(t, p) {
			if (p === Symbol.toPrimitive) return () => 0;
			if (p === Symbol.iterator) return function* () { };
			if (p === "then") return undefined;
			if (p in t) return t[p];
			return stub(name + "." + String(p));
		},
		apply() { return stub(name + "()"); },
		construct() { return stub("new " + name); }
	});
}

function installGlobals() {
	const config = require(path.join(FORK, "config.json"));
	const configCommands = require(path.join(FORK, "configCommands.json"));
	global.GoatBot = {
		config,
		configCommands,
		commands: new Map(),
		aliases: new Map(),
		eventCommands: new Map(),
		onChat: [],
		onFirstChat: [],
		onEvent: [],
		onAnyEvent: []
	};
	global.utils = new Proxy({}, {
		get(t, p) {
			if (p in t) return t[p];
			return stub("utils." + String(p));
		}
	});
	global.db = stub("db");
	global.client = stub("client");
	global.temp = { contentScripts: { cmds: {}, events: {} } };
	return configCommands;
}

test("v3.4.1 loader: every scripts/cmds/*.js registers (LOADED = file count)", () => {
	const configCommands = installGlobals();
	const dir = path.join(FORK, "scripts/cmds");

	let bootIgnore = new Set();
	try {
		bootIgnore = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"))
			.bootIgnoreFiles("command", { rootDir: FORK });
	} catch (_) { /* guard must never break boot */ }

	const all = fs.readdirSync(dir).filter(file => file.endsWith(".js"));
	// Exact boot filter from bot/login/loadScripts.js, production mode.
	const files = all.filter(file =>
		!bootIgnore.has(file.toLowerCase()) &&
		file.endsWith(".js") &&
		!file.endsWith(".eg.js") &&
		!file.endsWith(".dev.js") &&
		!configCommands["commandUnload"]?.includes(file)
	);
	assert.deepEqual(
		all.filter(file => !files.includes(file)),
		[],
		"boot filter must not silently skip any command file"
	);

	const names = new Map();
	const aliases = new Map();
	for (const file of files) {
		const command = require(path.join(dir, file));
		const cfg = command.config;
		assert.ok(cfg && typeof cfg === "object", `${file}: config undefined`);
		assert.ok(cfg.category, `${file}: category undefined`);
		assert.ok(cfg.name, `${file}: name undefined`);
		assert.equal(typeof command.onStart, "function", `${file}: onStart must be a function`);
		assert.ok(!names.has(cfg.name.toLowerCase()), `${file}: duplicate command name "${cfg.name}"`);
		for (const alias of cfg.aliases || [])
			assert.ok(!aliases.has(alias), `${file}: duplicate alias "${alias}"`);
		for (const alias of cfg.aliases || [])
			aliases.set(alias, cfg.name);
		names.set(cfg.name.toLowerCase(), file);
	}

	assert.equal(names.size, all.length, "LOADED must equal the command file count");
	assert.equal(names.size, 334, "LOADED expect 334");
	// The two commands v3.4.0 silently skipped:
	assert.equal(names.get("beg"), "beg.js");
	assert.equal(names.get("stddev"), "stddev.js");
});

test("v3.4.1 loader: example/dev suffixes still excluded, real names not", () => {
	const isExample = file => file.endsWith(".eg.js");
	const isDev = file => file.endsWith(".dev.js");
	assert.ok(isExample("newcommand.eg.js"));
	assert.ok(isDev("handlerEvents.dev.js"));
	assert.ok(!isExample("beg.js"), "beg.js is a real command");
	assert.ok(!isDev("stddev.js"), "stddev.js is a real command");

	// Source pin: boot loader + loadall reload paths use the dotted suffixes.
	for (const rel of ["bot/login/loadScripts.js", "scripts/cmds/cmd.js", "scripts/cmds/event.js"]) {
		const src = fs.readFileSync(path.join(FORK, rel), "utf8");
		assert.ok(src.includes('endsWith(".eg.js")'), `${rel}: .eg.js filter`);
		assert.ok(src.includes('endsWith(".dev.js")'), `${rel}: .dev.js filter`);
		assert.ok(!src.includes('endsWith("eg.js")'), `${rel}: no bare eg.js filter`);
		assert.ok(!src.includes("/(dev)\\.js$/"), `${rel}: no bare dev.js filter`);
		assert.ok(!src.includes("/(eg)\\.js$/"), `${rel}: no bare eg.js regex`);
	}
});
