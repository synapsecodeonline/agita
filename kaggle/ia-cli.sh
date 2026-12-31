#!/bin/bash
# Wrapper do Ollama CLI + agente dentro da VM do Kaggle.
#
# CHAT simples (sem ferramentas):
#   bash kaggle/ia-cli.sh run qwen2.5-coder:32b
#   bash kaggle/ia-cli.sh run qwen2.5-coder:32b "sua pergunta"
#
# AGENTE (executa comandos, edita arquivos, roda testes, git commit/push):
#   bash kaggle/ia-cli.sh agent                     # chat interativo agente
#   bash kaggle/ia-cli.sh agent "tarefa"            # uma tarefa e sai
#
# Utilidades:
#   bash kaggle/ia-cli.sh list
#   bash kaggle/ia-cli.sh ps
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$1" = "agent" ]; then
  shift
  exec python3 "$DIR/ia-agent.py" "$@"
fi

export PATH="/kaggle/working/ollama/bin:$PATH"
export OLLAMA_HOST="127.0.0.1:11434"
export OLLAMA_MODELS="/kaggle/temp/ollama-models"
exec ollama "$@"
