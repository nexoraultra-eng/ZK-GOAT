# ZK Bot v2.1 — Messenger chatbot fork of Goat-Bot-V2 by NTKhang, customized by ZK Zihad
# Used by: Railway, Render, VPS (docker-compose / plain docker run)
FROM node:20-bookworm-slim

# Canvas native dependencies + build tools (canvas/sqlite3/bcrypt fall back
# to node-gyp source builds when no prebuilt binary matches).
# ffmpeg: v2.9.9 video downloads mux separate audio+video streams
# (Piped/Invidious/Innertube pairs) and convert Pinterest HLS to MP4.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl python3 make g++ pkg-config ffmpeg \
    libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
    fonts-noto fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp: v2.9.21 video/audio downloads use yt-dlp as the lead
# direct source (client rotation + decipher tracking). The
# standalone binary needs no Python; --js-runtimes node in
# zkMedia points it at the bot's own Node for EJS solving.
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
      -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp \
    && yt-dlp --version

WORKDIR /app

# Install dependencies first (better layer caching).
# --omit=dev: eslint/pm2/etc. are not needed at runtime inside Docker.
# fca-zk is an npm workspace package (ZK Zihad's FCA ZK engine,
# "fca-zk": "^2.5.0") — its package.json must exist before
# npm install or workspace resolution fails; the engine
# sources arrive with COPY . . below (the node_modules/fca-zk
# workspace symlink then resolves to them).
COPY package*.json ./
COPY fb-chat-api/fca-zk/package.json ./fb-chat-api/fca-zk/
RUN npm install --omit=dev --no-audit --no-fund

COPY . .

# Binary assets (fonts/images) are fetched from upstream Goat-Bot-V2 at build
# time so the GitHub repo itself stays text-only and fork-friendly.
RUN mkdir -p scripts/cmds/assets/font scripts/cmds/assets/image dashboard/images && \
    for f in \
      scripts/cmds/assets/font/BeVietnamPro-Bold.ttf \
      scripts/cmds/assets/font/BeVietnamPro-Regular.ttf \
      scripts/cmds/assets/font/BeVietnamPro-SemiBold.ttf \
      scripts/cmds/assets/font/Kanit-SemiBoldItalic.ttf \
      scripts/cmds/assets/image/bgWeather.jpg \
      dashboard/images/logo-non-bg-.png \
      dashboard/images/logo-non-bg.png \
      dashboard/images/logo.png ; do \
      if [ ! -f "$f" ]; then \
        curl -fsSL "https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2/main/$f" -o "$f" \
          || echo "WARNING: could not fetch asset $f (some image commands may degrade)"; \
      fi; \
    done

# account.txt must exist at boot (login.js stats it). Fork-ready
# (v3.1.3): the cookie lives in account.txt in the (private) repo
# and is copied in with the source; an optional FB_COOKIE/
# FB_APPSTATE env var overrides it at startup via zkEnv.js.
# Keep the repo private — the cookie is a live session.
RUN touch account.txt account.dev.txt

# NOTE: do not set NODE_ENV=production here. Goat-Bot-V2 switches to
# *.dev.json config files in production mode; zkEnv.js mirrors them if a
# platform sets NODE_ENV anyway, but the tested default path is unset.

# Dashboard/uptime server binds process.env.PORT (Railway/Render/Replit
# inject their own); 3001 is the local/VPS default.
ENV PORT=3001
EXPOSE 3001

# ZK Bot v2.3.7: cap the V8 old-space below the 512MB free-host
# limit so GC runs before the platform OOM-kills the bot (live
# v2.3.6 evidence: "Ran out of memory (used over 512MB)").
ENV NODE_OPTIONS=--max-old-space-size=384

# Lets Docker/VPS see whether the process is actually serving.
# /healthz is answered by bot/healthServer.js from process start
# (before Facebook login), so the start-period only covers Node
# boot + dependency load, not the login flow.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1

CMD ["node", "index.js"]
