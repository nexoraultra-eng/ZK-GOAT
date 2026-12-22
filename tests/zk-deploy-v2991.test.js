/**
 * ZK Bot v2.9.91 — deploy/run files (by ZK Zihad).
 *
 * Pins the shell/npm run surface ZK Zihad asked for ("Shell, npm,
 * run file banao"): run.sh, Procfile, .replit/replit.nix,
 * railway.json, install-vps.sh, scripts/*.sh utility scripts, and
 * the package.json script entries. File-content asserts only —
 * the scripts themselves are syntax-checked with `bash -n`, never
 * executed against a live bot here.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

test("constants: v2.9.91", () => {
	assert.equal(require("../package.json").version, "3.2.5");
	assert.equal(require("../package.json").main, "index.js");
	assert.ok(exists("index.js"), "npm start entry index.js exists");
});

test("package.json scripts: start/run/install:prod/test/checks", () => {
	const scripts = require("../package.json").scripts;
	assert.match(scripts.start, /node .*index\.js/);
	assert.equal(scripts.run, "bash run.sh");
	assert.match(scripts["install:prod"], /npm install --omit=dev/);
	assert.match(scripts.test, /node --test tests\/\*\.test\.js/);
	assert.equal(scripts["test:commands"], "bash scripts/test-commands.sh");
	assert.equal(scripts["test:apis"], "bash scripts/test-apis.sh");
	assert.equal(scripts["test:login"], "bash scripts/test-login.sh");
	assert.equal(scripts["test:all"], "bash scripts/test-all.sh");
	assert.equal(scripts["check:fca"], "bash scripts/check-fca.sh");
	assert.equal(scripts["check:all"], "bash scripts/check-all.sh");
	assert.equal(scripts.status, "bash scripts/status.sh");
	assert.equal(scripts.update, "bash scripts/update.sh");
	assert.equal(scripts["setup:vps"], "bash install-vps.sh");
	// existing scripts kept
	assert.ok(scripts.dev && scripts.prod);
});

test("run.sh: node>=18 check, prod install, exec node index.js", () => {
	const s = read("run.sh");
	assert.match(s, /#!\/usr\/bin\/env bash/);
	assert.match(s, /NODE_MAJOR.*-lt 18/);
	assert.match(s, /npm install --omit=dev/);
	assert.match(s, /node_modules\/fca-zk/, "workspace link checked before skipping install");
	assert.match(s, /exec node .*index\.js/);
	assert.match(s, /--max-old-space-size=384/);
});

test("Procfile: web node index.js", () => {
	assert.equal(read("Procfile").trim(), "web: node index.js");
});

test(".replit: run = bash run.sh (dev + deployment), replit.nix node 20", () => {
	const s = read(".replit");
	assert.match(s, /run = "bash run\.sh"/);
	assert.match(s, /run = \["bash", "run\.sh"\]/);
	assert.match(read("replit.nix"), /nodejs_20/);
});

test("railway.json: valid JSON, startCommand bash run.sh, 1 replica", () => {
	const r = JSON.parse(read("railway.json"));
	assert.equal(r.deploy.startCommand, "bash run.sh");
	assert.equal(r.deploy.numReplicas, 1);
	assert.equal(r.build.builder, "DOCKERFILE");
});

test("install-vps.sh: Node 20 nodesource, pm2, clone hint, next steps", () => {
	const s = read("install-vps.sh");
	assert.match(s, /deb\.nodesource\.com\/setup_20\.x/);
	assert.match(s, /npm install -g pm2/);
	assert.match(s, /git clone/);
	assert.match(s, /npm install --omit=dev/);
	assert.match(s, /pm2 start ecosystem\.config\.js/);
	assert.match(s, /pm2 save/);
	assert.match(s, /pm2 startup/);
	assert.match(s, /account\.txt/);
	assert.match(s, /config\.json/);
	// v3.1.3 fork-ready: no env vars needed (FCA ZK default)
	assert.match(s, /no env vars/i);
	assert.doesNotMatch(s, /ZK_FCA_ENGINE=zk/);
	assert.match(s, /adminBot/);
});

test("scripts/check-fca.sh: npm list grep fca + require load test", () => {
	const s = read("scripts/check-fca.sh");
	assert.match(s, /node -v/);
	assert.match(s, /npm list.*grep -i fca/);
	assert.match(s, /npm ls fca-zk/);
	assert.match(s, /require\('fca-zk'\)/);
	assert.match(s, /fb-chat-api\/fca-zk\/package\.json/);
	assert.match(s, /pkg\.version/);
	assert.match(s, /pkg\.author/);
});

test("scripts/test.sh: node --test tests/*.test.js", () => {
	assert.match(read("scripts/test.sh"), /node --test tests\/\*\.test\.js/);
});

test("scripts/status.sh: /uptime curl + BOT_URL + process check", () => {
	const s = read("scripts/status.sh");
	assert.match(s, /BOT_URL/);
	assert.match(s, /localhost:10000/);
	assert.match(s, /\/uptime/);
	assert.match(s, /curl -fsS/);
	assert.match(s, /pgrep/);
});

test("scripts/update.sh: git pull + prod install + pm2 restart hint", () => {
	const s = read("scripts/update.sh");
	assert.match(s, /git pull/);
	assert.match(s, /npm install --omit=dev/);
	assert.match(s, /pm2 restart zk-bot/);
});

test("scripts/check-all.sh: fca + config sanity + tests, never prints cookie", () => {
	const s = read("scripts/check-all.sh");
	assert.match(s, /scripts\/check-fca\.sh/);
	assert.match(s, /config\.json.*valid JSON/s);
	assert.match(s, /\[ -s account\.txt \]/);
	assert.match(s, /scripts\/test\.sh/);
	assert.doesNotMatch(s, /cat account\.txt/);
});

test("scripts/test-commands.sh: node --check over cmds+events with counts", () => {
	const s = read("scripts/test-commands.sh");
	assert.match(s, /find scripts\/cmds scripts\/events -name '\*\.js'/);
	assert.match(s, /node --check/);
	assert.match(s, /OK  :/);
	assert.match(s, /FAIL:/);
});

test("scripts/test-apis.sh: GoatStore total + Piped + TikWM pings", () => {
	const s = read("scripts/test-apis.sh");
	assert.match(s, /zk-goatstore-api\.onrender\.com/);
	assert.match(s, /\/healthz/);
	assert.match(s, /catalog total/);
	assert.match(s, /pipedapi\.cmf\.sh/);
	assert.match(s, /tikwm\.com\/api\//);
	assert.match(s, /--max-time/);
});

test("scripts/test-login.sh: key names only, config fields, ready verdict", () => {
	const s = read("scripts/test-login.sh");
	assert.match(s, /account\.txt/);
	assert.match(s, /c_user/);
	assert.match(s, /nickNameBot/);
	assert.match(s, /adminBot/);
	assert.match(s, /READY/);
	assert.doesNotMatch(s, /cat account\.txt/);
	assert.doesNotMatch(s, /console\.log\([^)]*\.value/);
});

test("scripts/test-all.sh: runs every test + summary table", () => {
	const s = read("scripts/test-all.sh");
	for (const step of ["check-fca.sh", "test-commands.sh", "test-apis.sh", "test-login.sh"]) {
		assert.ok(s.includes(step), step);
	}
	assert.match(s, /npm test/);
	assert.match(s, /SUMMARY/);
});

test("shell scripts are bash -n clean and executable", () => {
	const files = [
		"run.sh",
		"install-vps.sh",
		"scripts/check-fca.sh",
		"scripts/test.sh",
		"scripts/status.sh",
		"scripts/update.sh",
		"scripts/check-all.sh",
		"scripts/test-commands.sh",
		"scripts/test-apis.sh",
		"scripts/test-login.sh",
		"scripts/test-all.sh"
	];
	for (const f of files) {
		execFileSync("bash", ["-n", path.join(ROOT, f)]);
		const mode = fs.statSync(path.join(ROOT, f)).mode;
		assert.ok(mode & 0o111, `${f} is executable`);
	}
});

test("README deploy sections name the set-first items", () => {
	for (const f of ["README.md"]) { // README_ZK merged into README.md (cleanup 2026-12-20)
		const s = read(f);
		// v3.1.3 fork-ready: FCA ZK is the default engine — the
		// README names it without asking for any env var.
		assert.match(s, /FCA ZK is the default engine/, `${f}: engine`);
		assert.doesNotMatch(s, /ZK_FCA_ENGINE=zk/, `${f}: no engine env ask`);
		assert.match(s, /account\.txt/, `${f}: cookie file`);
		assert.match(s, /adminBot/, `${f}: admin UID field`);
		assert.match(s, /run\.sh/, `${f}: run file`);
		assert.match(s, /scripts\/check-fca\.sh/, `${f}: utility scripts`);
	}
});

test("JSON files valid: package.json, railway.json, config.json", () => {
	for (const f of ["package.json", "railway.json", "config.json"]) {
		assert.doesNotThrow(() => JSON.parse(read(f)), f);
	}
});
