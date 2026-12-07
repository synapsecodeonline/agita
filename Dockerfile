# ---------- build do frontend ----------
FROM node:20-slim AS client-build
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ---------- backend + estáticos ----------
FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production

# ffmpeg: normaliza mensagens de voz pra mp4/aac — iPhone não toca webm/opus
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# litestream: replica o SQLite pro R2 — disco do Render é efêmero
ARG LITESTREAM_VERSION=0.5.19
RUN curl -fsSL "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz" \
  | tar -xz -C /usr/local/bin litestream

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev --no-audit --no-fund

COPY server/ ./server/
COPY site/ ./site/
COPY litestream.yml ./litestream.yml
COPY scripts/docker-entrypoint.sh ./docker-entrypoint.sh
COPY --from=client-build /app/client/dist ./client/dist
COPY client/Agita.apk ./client/dist/Agita.apk
RUN chmod +x /app/docker-entrypoint.sh

WORKDIR /app/server
ENV DB_PATH=/app/server/data/agita.db
EXPOSE 3000
VOLUME ["/app/server/data"]
CMD ["/app/docker-entrypoint.sh"]
