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

# agente com GitHub Models (GPT-4o etc, gratis, nao gasta GPU)
# usa /kaggle/working/.ghtoken como API key — crie uma vez:
#   echo -n SEU_PAT > /kaggle/working/.ghtoken && chmod 600 /kaggle/working/.ghtoken
if [ "$1" = "gh" ]; then
  shift
  KEY=$(cat /kaggle/working/.ghtoken 2>/dev/null || true)
  if [ -z "$KEY" ]; then echo "crie /kaggle/working/.ghtoken com seu PAT do GitHub"; exit 1; fi
  exec env IA_BACKEND=openai \
    IA_API_BASE="https://models.github.ai/inference" \
    IA_API_KEY="$KEY" IA_MODEL="${IA_MODEL:-openai/gpt-4o}" \
    python3 "$DIR/ia-agent.py" "$@"
fi

export PATH="/kaggle/working/ollama/bin:$PATH"
export OLLAMA_HOST="127.0.0.1:11434"
export OLLAMA_MODELS="/kaggle/temp/ollama-models"
exec ollama "$@"
