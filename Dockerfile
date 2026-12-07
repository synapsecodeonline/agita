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

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev --no-audit --no-fund

COPY server/ ./server/
COPY site/ ./site/
COPY --from=client-build /app/client/dist ./client/dist
COPY client/Agita.apk ./client/dist/Agita.apk

WORKDIR /app/server
# sem TURSO_*: SQLite local em DB_PATH (docker-compose/dev)
# com TURSO_*: banco remoto, DB_PATH é ignorado
ENV DB_PATH=/app/server/data/agita.db
EXPOSE 3000
CMD ["node", "index.js"]
