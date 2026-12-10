#!/usr/bin/env bash
# Deploy pro VPS Hostinger (agitaweb.tech).
# Uso: ./scripts/deploy.sh   (rode da raiz do repo, depois do npm run build)
#
# ATENÇÃO: docker-compose.override.yml e .env só existem no VPS — os excludes
# abaixo são obrigatórios pro rsync --delete não apagá-los (já aconteceu once).
set -euo pipefail

VPS="root@187.127.8.18"
KEY="$HOME/.ssh/hostinger_agita"
DEST="/opt/agita/"

rsync -az --delete \
  --exclude node_modules \
  --exclude .git \
  --exclude client/dist \
  --exclude data \
  --exclude '*.db*' \
  --exclude '.env' \
  --exclude 'docker-compose.override.yml' \
  -e "ssh -i $KEY -o StrictHostKeyChecking=no" \
  ./ "$VPS:$DEST"

ssh -i "$KEY" -o StrictHostKeyChecking=no "$VPS" "cd /opt/agita && docker compose build && docker compose up -d"

ssh -i "$KEY" -o StrictHostKeyChecking=no "$VPS" \
  "sleep 3; curl -s -o /dev/null -w 'app:%{http_code} ' http://localhost:3100/app; \
   curl -s -o /dev/null -w 'api:%{http_code}\n' http://localhost:3100/api/health"
