/**
 * ZK Bot — deploy-target audit pins (by ZK Zihad, 2026-12-22).
 *
 * The bot must run on Render, Railway, Replit and VPS. Pins:
 * every target's config exists/parses, start commands point at the
 * real entry (index.js), PORT env is respected on 0.0.0.0, Node 20
 * is pinned everywhere (undici 7 needs >= 20.18.1), and the
 * zero-env fork rule holds (account.txt + config.json only).
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

test("entry: package.json main + start point at index.js, which spawns Goat.js", () => {
	const pkg = require("../package.json");
	assert.equal(pkg.main, "index.js");
	assert.match(pkg.scripts.start, /node .*index\.js/);
	assert.ok(exists("index.js") && exists("Goat.js"));
	assert.match(read("index.js"), /spawn\("node", \["Goat\.js"\]/);
});

test("node pin: engines >=20, .nvmrc 20, Docker/Replit/VPS all Node 20", () => {
	assert.match(require("../package.json").engines.node, />=20/);
	assert.equal(read(".nvmrc").trim(), "20");
	assert.match(read("Dockerfile"), /FROM node:20/);
	assert.match(read("replit.nix"), /nodejs_20/);
	assert.match(read("install-vps.sh"), /setup_20\.x/);
	assert.match(read("install-vps.sh"), /-lt 20/);
	assert.match(read("run.sh"), /-lt 20/);
});

test("render: render.yaml docker web service, /healthz, no env prompts", () => {
	const y = read("render.yaml");
	assert.match(y, /type: web/);
	assert.match(y, /runtime: docker/);
	assert.match(y, /dockerfilePath: \.\/Dockerfile/);
	assert.match(y, /healthCheckPath: \/healthz/);
	assert.doesNotMatch(y, /envVars:/, "zero-env fork: blueprint prompts for nothing");
});

test("railway: railway.json parses, Dockerfile builder, run.sh start, /healthz", () => {
	const r = JSON.parse(read("railway.json"));
	assert.equal(r.build.builder, "DOCKERFILE");
	assert.equal(r.deploy.startCommand, "bash run.sh");
	assert.equal(r.deploy.numReplicas, 1);
	assert.equal(r.deploy.healthcheckPath, "/healthz");
	assert.equal(r.deploy.sleepApplication, false);
});

test("replit: .replit run/deployment + nix ffmpeg/yt-dlp parity", () => {
	const r = read(".replit");
	assert.match(r, /entrypoint = "index\.js"/);
	assert.match(r, /run = "bash run\.sh"/);
	assert.match(r, /deploymentTarget = "vm"/);
	const nix = read("replit.nix");
	assert.match(nix, /pkgs\.ffmpeg/);
	assert.match(nix, /pkgs\.yt-dlp/);
});

test("vps: compose + pm2 + systemd + installer all start index.js, zero-env", () => {
	const compose = read("docker-compose.yml");
	assert.match(compose, /restart: unless-stopped/);
	assert.match(compose, /127\.0\.0\.1:3001\/healthz/);
	assert.match(compose, /required: false/, ".env optional");
	const eco = require("../ecosystem.config.js");
	assert.equal(eco.apps[0].script, "index.js");
	assert.equal(eco.apps[0].instances, 1);
	const unit = read("deploy/zk-bot.service");
	assert.match(unit, /ExecStart=\/usr\/bin\/node index\.js/);
	assert.match(unit, /EnvironmentFile=-\/opt\/zk-bot\/\.env/, ".env optional (zero-env fork)");
	const inst = read("install-vps.sh");
	assert.match(inst, /yt-dlp/);
	assert.match(inst, /ffmpeg/);
	assert.match(read("Procfile"), /^web: node index\.js/m);
});

test("dockerfile: ffmpeg + yt-dlp baked, PORT default, healthcheck /healthz", () => {
	const d = read("Dockerfile");
	assert.match(d, /\bffmpeg\b/);
	assert.match(d, /yt-dlp/);
	assert.match(d, /ENV PORT=3001/);
	assert.match(d, /HEALTHCHECK[\s\S]*\/healthz/);
	assert.match(d, /CMD \["node", "index\.js"\]/);
	assert.doesNotMatch(d, /ENV NODE_ENV=/, "NODE_ENV stays unset (dev-config switch)");
});

test("PORT respected: health server binds process.env.PORT on 0.0.0.0", async () => {
	const hs = require("../bot/healthServer.js");
	assert.match(read("bot/healthServer.js"), /process\.env\.PORT \|\| 3001/);
	assert.match(read("bot/healthServer.js"), /listen\(port, "0\.0\.0\.0"/);
	// Grab a free port, then prove the env value is the one bound.
	const probe = http.createServer();
	await new Promise((res) => probe.listen(0, "127.0.0.1", res));
	const freePort = probe.address().port;
	await new Promise((res) => probe.close(res));
	const prev = process.env.PORT;
	process.env.PORT = String(freePort);
	try {
		const inst = hs.startHealthServer({});
		await new Promise((res) => inst.server.once("listening", res));
		assert.equal(inst.server.address().port, freePort);
		assert.equal(inst.server.address().address, "0.0.0.0");
		const body = await new Promise((resolve, reject) => {
			http.get(`http://127.0.0.1:${freePort}/healthz`, (r) => {
				let b = "";
				r.on("data", (c) => (b += c));
				r.on("end", () => resolve({ status: r.statusCode, b }));
			}).on("error", reject);
		});
		assert.equal(body.status, 200);
	} finally {
		hs._resetForTests();
		if (prev === undefined) delete process.env.PORT;
		else process.env.PORT = prev;
	}
});

test("zero-env fork: no required env in any deploy config", () => {
	for (const f of ["render.yaml", ".replit", "docker-compose.yml", "ecosystem.config.js"]) {
		assert.doesNotMatch(read(f), /FB_COOKIE\s*[:=]\s*\S|FB_PASSWORD\s*[:=]\s*\S/, `${f} must not require credentials`);
	}
	assert.ok(exists("account.txt.example"), "cookie goes in account.txt");
	const cfg = JSON.parse(read("config.json"));
	assert.ok("nickNameBot" in cfg && "prefix" in cfg && "adminBot" in cfg);
});

test("generic docker: Dockerfile any-host (Koyeb/Fly/Heroku-container/Pterodactyl)", () => {
	const d = read("Dockerfile");
	assert.match(d, /FROM node:20/);
	assert.match(d, /CMD \["node", "index\.js"\]/);
	assert.match(d, /EXPOSE 3001/);
	assert.match(d, /HEALTHCHECK[\s\S]*\/healthz/);
	assert.match(d, /ffmpeg/);
	assert.match(d, /yt-dlp/);
});

test("heroku-style: Procfile + app.json button, zero required env", () => {
	assert.match(read("Procfile"), /^web: node index\.js$/m);
	const app = JSON.parse(read("app.json"));
	assert.equal(app.stack, "container");
	assert.deepEqual(app.env, {}, "no required env vars");
	assert.equal(app.formation.web.quantity, 1);
	assert.equal(app.healthcheck, "/healthz");
});

test("fly: fly.toml docker build, PORT + /healthz check, always-on", () => {
	const f = read("fly.toml");
	assert.match(f, /dockerfile = "Dockerfile"/);
	assert.match(f, /internal_port = 8080/);
	assert.match(f, /PORT = "8080"/);
	assert.match(f, /path = "\/healthz"/);
	assert.match(f, /auto_stop_machines = "off"/);
	assert.match(f, /min_machines_running = 1/);
});

test("any Node 20 host: npm start + bash run.sh, PORT respected", () => {
	const pkg = require("../package.json");
	assert.match(pkg.scripts.start, /node .*index\.js/);
	assert.equal(pkg.scripts.run, "bash run.sh");
	assert.match(read("run.sh"), /exec node index\.js/);
	assert.match(read("bot/healthServer.js"), /process\.env\.PORT \|\| 3001/);
	assert.match(read("bot/healthServer.js"), /listen\(port, "0\.0\.0\.0"/);
});

test("pm2/panels: ecosystem single instance, autorestart, no env block", () => {
	const eco = require("../ecosystem.config.js");
	assert.equal(eco.apps[0].script, "index.js");
	assert.equal(eco.apps[0].instances, 1);
	assert.equal(eco.apps[0].autorestart, true);
	assert.equal(eco.apps[0].env, undefined, "zero-env fork");
});
