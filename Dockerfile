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
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev --no-audit --no-fund

COPY server/ ./server/
COPY site/ ./site/
COPY --from=client-build /app/client/dist ./client/dist
COPY client/Agita.apk ./client/dist/Agita.apk

WORKDIR /app/server
EXPOSE 3000
VOLUME ["/app/server/data"]
CMD ["node", "index.js"]
