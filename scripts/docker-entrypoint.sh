#!/bin/sh
# Entrypoint do container:
#  - Com LITESTREAM_BUCKET definido (Render): restaura o banco do B2 se o
#    disco efêmero estiver vazio e sobe o app sob `litestream replicate`.
#  - Sem LITESTREAM_* (docker-compose local): sobe o node direto, igual antes.
set -e

if [ -z "$LITESTREAM_BUCKET" ]; then
  exec node index.js
fi

DB=${DB_PATH:-/app/server/data/agita.db}
mkdir -p "$(dirname "$DB")"

# restore só roda se não existir db local — o litestream se recusa a
# sobrescrever arquivo existente. -if-replica-exists sai 0 na 1ª vez
# (bucket ainda vazio) e o app cria o schema do zero.
if [ ! -f "$DB" ]; then
  echo "🗄️  Restaurando agita.db do B2 (se houver réplica)..."
  litestream restore -if-replica-exists -config /app/litestream.yml "$DB" || true
fi

# 1ª vez (bucket vazio): cria um SQLite válido em WAL pro litestream
# enxergar o path desde o boot — o db.js popula o schema em seguida.
if [ ! -f "$DB" ]; then
  echo "🆕 Banco novo — criando arquivo SQLite inicial..."
  node --input-type=module -e "import Database from 'better-sqlite3'; const d=new Database('$DB'); d.pragma('journal_mode=WAL'); d.close();"
fi

exec litestream replicate -config /app/litestream.yml -exec "node index.js"
