// ZK Bot v2 — PM2 process config (VPS hosting) by ZK Zihad
// Usage: pm2 start ecosystem.config.js && pm2 save && pm2 startup
module.exports = {
  apps: [
    {
      name: "zk-bot",
      script: "index.js",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production"
      }
    }
  ]
};
