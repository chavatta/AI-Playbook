#!/usr/bin/env bash
# Para o painel iniciado por gestao/iniciar.sh
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDF="/tmp/gestao-$(basename "$ROOT").pid"
if [ -f "$PIDF" ] && kill "$(cat "$PIDF")" 2>/dev/null; then
  rm -f "$PIDF"; echo "Painel parado"
else
  rm -f "$PIDF"; echo "Painel não estava rodando"
fi
