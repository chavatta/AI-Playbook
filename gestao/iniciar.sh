#!/usr/bin/env bash
# Inicia o painel em segundo plano (idempotente), independente da sessão do Claude Code.
# Uso: bash gestao/iniciar.sh   ->   http://localhost:4317 (abre no navegador do Windows)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORTA="${GESTAO_PORT:-4317}"
PIDF="/tmp/gestao-$(basename "$ROOT").pid"
if [ -f "$PIDF" ] && kill -0 "$(cat "$PIDF")" 2>/dev/null; then
  echo "Painel já está rodando em http://localhost:$PORTA"; exit 0
fi
cd "$ROOT"
# Senha do acesso externo (Cloudflare Tunnel), se configurada: ~/.config/gestao/senha
[ -f "$HOME/.config/gestao/senha" ] && export GESTAO_SENHA="$(cat "$HOME/.config/gestao/senha")"
nohup node gestao/serve.mjs >"/tmp/gestao-$(basename "$ROOT").log" 2>&1 &
echo $! > "$PIDF"
sleep 1
kill -0 "$(cat "$PIDF")" 2>/dev/null \
  && echo "Painel iniciado em http://localhost:$PORTA" \
  || { echo "Falhou; veja /tmp/gestao-$(basename "$ROOT").log"; exit 1; }
