"use strict";

/**
 * ZK Bot v3.2.6 — Running counts from process boot.
 *
 * User rules (2026-12-22 07:34 +06, supersede v3.2.4/v3.2.5
 * uptime rules; other forks work this way):
 *   1. _restart -> FULL process restart + Running reset.
 *   2. GitHub push / deploy -> Running reset too.
 *   3. GoatStore install -> hot-load, NO restart, Running
 *      does NOT reset.
 *   4. No auto-restart (removed v3.2.4, pin kept).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FORK = path.join(__dirname, "..");
const DAY = 86400000;
const MIN = 60000;

const runStart = require(path.join(FORK, "bot/login/zkRunStart.js"));
const uptime = require(path.join(FORK, "scripts/cmds/uptime.js"));
const restartCmd = require(path.join(FORK, "scripts/cmds/restart.js"));
const core = require(path.join(FORK, "scripts/cmds/assets/zkGoatStore.js"));

test("boot resets the count (restart and deploy alike)", () => {
	const boot = Date.parse("2026-12-22T08:00:00+06:00");
	// Whatever an older version recorded is ignored.
	assert.equal(
		runStart.resolveRunStartedAt({ env: {}, bootMs: boot, mirrorValue: boot - 10 * DAY, localValue: boot - 10 * DAY }),
		boot
	);
	runStart._resetForTests(boot);
	assert.equal(runStart.getRunStartedAtMs(), boot);
	assert.equal(runStart.formatRunning(boot, boot + 2 * DAY + 3 * 3600000 + 4 * MIN), "2d 3h 4m");
	const fields = runStart.runStartFields(boot + 1.5 * DAY);
	assert.equal(fields.runStartedAt, new Date(boot).toISOString());
	assert.equal(fields.runningDays, 1.5);
	// Env override still available for forks.
	assert.equal(
		runStart.resolveRunStartedAt({ env: { ZK_RUN_STARTED_AT: String(boot - DAY) }, bootMs: boot }),
		boot - DAY
	);
});

test("uptime card format unchanged", () => {
	const start = Date.parse("2026-12-22T08:00:00+06:00");
	const text = uptime._test.buildUptimeReport({}, start + 10 * DAY + 3 * 3600000 + 25 * MIN, {
		uptimeSec: 10 * 86400 + 3 * 3600 + 25 * 60 + 13, commands: 97, users: 5, threads: 3, runStartedAtMs: start
	});
	assert.match(text, /Running: 10d 3h 25m 13s/);
	assert.match(text, /Commands: 97/);
});

test("_restart: admin-only, replies, then FULL process exit", async () => {
	assert.equal(restartCmd.config.name, "restart");
	assert.equal(restartCmd.config.role, 2, "bot-admin only");
	const replies = [];
	const exits = [];
	const realExit = process.exit;
	process.exit = (code) => { exits.push(code); };
	try {
		await restartCmd.onStart({
			message: { reply: async (t) => { replies.push(String(t)); } },
			event: { threadID: "t1" },
			getLang: (k) => restartCmd.langs.en[k]
		});
	} finally {
		process.exit = realExit;
		// onStart leaves tmp/restart.txt for the next boot's
		// onLoad notice — clean it up in tests.
		try { fs.unlinkSync(path.join(FORK, "scripts/cmds/tmp/restart.txt")); } catch { /* absent */ }
	}
	assert.deepEqual(replies, ["🔄 | Restarting bot..."]);
	assert.deepEqual(exits, [2], "full process exit — host restarts a fresh process, Running resets");
});

test("GoatStore install: hot-loads, never exits, Running untouched", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "zk-v326-"));
	fs.mkdirSync(path.join(root, "scripts/cmds"), { recursive: true });
	fs.mkdirSync(path.join(root, "database"), { recursive: true });
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: {} }));
	const deps = {
		rootDir: root,
		indexPath: path.join(root, "database/zk-goatstore-index.json"),
		installedPath: path.join(root, "database/zk-goatstore-installed.json"),
		cmdsDir: path.join(root, "scripts/cmds"),
		eventsDir: path.join(root, "scripts/events"),
		cloud: false
	};
	fs.writeFileSync(deps.indexPath, JSON.stringify({ version: 1, entries: [] }));
	const code = `"use strict";
module.exports = {
  config: { name: "hellov326", version: "1.0", author: "Store Tester", countDown: 3, role: 0,
    description: { en: "hi" }, category: "fun", guide: { en: "{pn}" } },
  onStart: async function ({ message }) { return message.reply("hi"); }
};
`;
	const boot = Date.parse("2026-12-22T08:00:00+06:00");
	runStart._resetForTests(boot);
	const exits = [];
	const realExit = process.exit;
	process.exit = (code_) => { exits.push(code_); };
	let done;
	try {
		done = await core.installEntry(
			{ name: "hellov326", author: "Store Tester", version: "1.0", category: "fun", aliases: [], url: "https://paste.example/hellov326", source: "local" },
			{
				...deps,
				fetchImpl: async () => ({ ok: true, status: 200, text: async () => code }),
				loadScriptsImpl: () => ({ status: "success" })
			}
		);
	} finally {
		process.exit = realExit;
	}
	assert.equal(done.hotLoaded, true, "installed command hot-loads in-process");
	assert.equal(done.restartNeeded, false);
	assert.deepEqual(exits, [], "install never restarts the process");
	assert.equal(runStart.getRunStartedAtMs(), boot, "Running count does not reset on install");
	// Source pin: no restart path anywhere in the store.
	for (const f of ["scripts/cmds/assets/zkGoatStore.js", "scripts/cmds/goatstore.js"]) {
		const src = fs.readFileSync(path.join(FORK, f), "utf8");
		assert.doesNotMatch(src, /process\.exit/, `${f} has no process.exit`);
	}
});

test("no auto-restart pin still green", () => {
	const goatSrc = fs.readFileSync(path.join(FORK, "Goat.js"), "utf8");
	assert.doesNotMatch(goatSrc, /cron\.schedule/);
	assert.doesNotMatch(goatSrc, /config\.autoRestart\.time/);
	const config = JSON.parse(fs.readFileSync(path.join(FORK, "config.json"), "utf8"));
	assert.equal(config.autoRestart.time, null);
});

test("version pins: 3.4.0", () => {
	assert.equal(require(path.join(FORK, "package.json")).version, "3.4.4");
	assert.match(fs.readFileSync(path.join(FORK, "README.md"), "utf8"), /Bot-v3.4.4/);
});
