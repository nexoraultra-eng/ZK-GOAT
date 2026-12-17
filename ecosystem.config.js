// ZK Bot v2.1 — PM2 process config (VPS hosting) by ZK Zihad
// Base: Goat-Bot-V2 by NTKhang
//
// Usage:
//   cp .env.example .env   # fill FB_COOKIE + ADMIN_UID first
//   pm2 start ecosystem.config.js
//   pm2 save && pm2 startup   # survive reboots
//   pm2 restart zk-bot --update-env   # after editing .env
//   pm2 logs zk-bot
//
// Secrets are loaded from .env via Node's --env-file flag (Node >= 20.6),
// then applied by zkEnv.js. PM2 itself does not read .env files.
// NODE_ENV is intentionally left unset: Goat-Bot-V2 switches to *.dev.json
// config files when NODE_ENV=production/development; zkEnv.js mirrors them
// if you set it in .env, but the tested default path is unset.
module.exports = {
  apps: [
    {
      name: "zk-bot",
      script: "index.js",
      cwd: __dirname,
      // --max-old-space-size: GC before the host OOM-kills the bot
      // on small (512MB) instances (ZK Bot v2.3.7).
      node_args: "--env-file=.env --max-old-space-size=384",
      instances: 1, // a Messenger bot must run exactly one instance
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      restart_delay: 5000,
      min_uptime: "10s",
      max_restarts: 100
      // No env block: PORT (default 3001) and all secrets come from .env
      // via --env-file above; a PM2 env block would override .env values.
    }
  ]
};
