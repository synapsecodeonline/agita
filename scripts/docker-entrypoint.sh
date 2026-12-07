#!/bin/sh
# Mantido por compat: o banco agora é @libsql/client —
# local (file:) no docker-compose ou Turso (libsql://) no Render.
# O Litestream foi removido: disco efêmero do Render não importa mais.
exec node index.js
