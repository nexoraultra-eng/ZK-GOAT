# ZK Bot v2 — by ZK Zihad
FROM node:20-bookworm-slim

# Canvas native dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl python3 make g++ pkg-config \
    libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
    fonts-noto fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --no-audit --no-fund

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
      [ -f "$f" ] || curl -fsSL "https://raw.githubusercontent.com/ntkhang03/Goat-Bot-V2/main/$f" -o "$f" || true; \
    done

ENV NODE_ENV=production
EXPOSE 3001

CMD ["node", "index.js"]
