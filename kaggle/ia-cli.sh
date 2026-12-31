#!/bin/bash
# Chat + agente de codigo na VM do Kaggle — backend: GitHub Models (gratis).
#
# CHAT simples (sem ferramentas, com contexto do projeto):
#   bash kaggle/ia-cli.sh chat "sua pergunta"
#   bash kaggle/ia-cli.sh chat --ctx "sua pergunta"
#
# AGENTE (executa comandos, edita arquivos, roda testes, git commit/push):
#   bash kaggle/ia-cli.sh agent                  # chat interativo agente
#   bash kaggle/ia-cli.sh agent "tarefa"         # uma tarefa e sai
#
# Modelo: IA_MODEL (default openai/gpt-4o). Outras opcoes do GitHub Models:
#   openai/gpt-4.1, meta/llama-3.3-70b-instruct, mistral-ai/codestral-2501...
#   IA_MODEL=meta/llama-3.3-70b-instruct bash kaggle/ia-cli.sh agent
#
# Ollama local (fallback — so funciona se as celulas antigas de modelo rodaram):
#   bash kaggle/ia-cli.sh local run qwen3-coder:30b
#   bash kaggle/ia-cli.sh agent-local "tarefa"
#
# Utilidades ollama:  bash kaggle/ia-cli.sh local list | ps | pull <modelo>
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

gh_env() {
  KEY=$(cat /kaggle/working/.ghtoken 2>/dev/null || true)
  if [ -z "$KEY" ]; then
    echo "crie /kaggle/working/.ghtoken com seu PAT do GitHub"
    echo "(a celula 1 do notebook ja faz isso a partir do secret GH_TOKEN)"
    exit 1
  fi
  export IA_BACKEND=openai \
         IA_API_BASE="https://models.github.ai/inference" \
         IA_API_KEY="$KEY" \
         IA_MODEL="${IA_MODEL:-openai/gpt-4o}"
}

case "$1" in
  local|ollama)
    shift
    export PATH="/kaggle/working/ollama/bin:$PATH"
    export OLLAMA_HOST="127.0.0.1:11434"
    export OLLAMA_MODELS="/kaggle/temp/ollama-models"
    exec ollama "$@"
    ;;
  agent-local)
    shift
    exec python3 "$DIR/ia-agent.py" "$@"
    ;;
  chat)
    shift
    gh_env
    exec python3 "$DIR/ia.py" "$@"
    ;;
  agent)
    shift
    gh_env
    exec python3 "$DIR/ia-agent.py" "$@"
    ;;
  *)
    gh_env
    if [ $# -eq 0 ]; then
      exec python3 "$DIR/ia-agent.py"
    fi
    exec python3 "$DIR/ia-agent.py" "$@"
    ;;
esac
