#!/bin/bash
# Wrapper do Ollama CLI dentro da VM do Kaggle.
# Uso:  bash kaggle/ia-cli.sh run qwen2.5-coder:32b
#       bash kaggle/ia-cli.sh list
#       bash kaggle/ia-cli.sh ps
export PATH="/kaggle/working/ollama/bin:$PATH"
export OLLAMA_HOST="127.0.0.1:11434"
export OLLAMA_MODELS="/kaggle/temp/ollama-models"
exec ollama "$@"
