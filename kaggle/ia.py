#!/usr/bin/env python3
"""Cliente file-based para o Ollama da VM do Kaggle.

Nao precisa digitar nada no terminal da VM: a pergunta vai num ARQUIVO
e a resposta sai num ARQUIVO (ou stdout). Funciona nos 3 projetos —
e independente por VM (cada notebook tem seu proprio Ollama).

Uso basico (dentro da VM, na raiz do repo clonado):

    # pergunta direta como argumento
    python3 kaggle/ia.py "explique o que faz server/index.js"

    # pergunta vinda de arquivo -> resposta em arquivo
    python3 kaggle/ia.py --prompt-file /tmp/pergunta.txt --out /tmp/resposta.txt

    # pergunta via stdin (echo/arquivo redirecionado)
    echo "liste 5 melhorias" | python3 kaggle/ia.py

    # com contexto do projeto (le CONTEXTO.md + README.md do repo)
    python3 kaggle/ia.py --ctx --prompt-file /tmp/pergunta.txt --out /tmp/resposta.txt

    # multi-turno: historico persiste em chat-history.json
    echo "e agora compara com o client?" | python3 kaggle/ia.py --ctx --chat

Do seu PC (WSL), sem abrir shell interativo na VM:

    scp -i ~/.ssh/kaggle_devin -P <PORTA> pergunta.txt root@<HOST>:/tmp/
    ssh -i ~/.ssh/kaggle_devin -p <PORTA> root@<HOST> \\
      "cd /kaggle/working/<repo> && python3 kaggle/ia.py --ctx --prompt-file /tmp/pergunta.txt --out /tmp/resposta.txt"
    scp -i ~/.ssh/kaggle_devin -P <PORTA> root@<HOST>:/tmp/resposta.txt ./
"""

import argparse
import json
import sys
import urllib.request
from pathlib import Path

OLLAMA = "http://127.0.0.1:11434"
MODEL = "qwen3-coder:30b"
REPO = Path("/kaggle/working")


def ctx_text(repo_name: str) -> str:
    """Monta o system prompt com os .md do projeto."""
    parts = []
    base = REPO / repo_name
    for rel in ("kaggle/CONTEXTO.md", "README.md", "AGENTS.md", "PRD.md"):
        p = base / rel
        if p.exists():
            txt = p.read_text(errors="replace")
            parts.append(f"===== {rel} =====\n{txt[:12000]}")
    return (
        "Voce e um engenheiro sênior trabalhando neste repositorio. "
        "Responda em português, seja direto e traga codigo quando pedido. "
        "Respeite as regras documentadas abaixo.\n\n" + "\n\n".join(parts)
    )


BACKEND = __import__("os").environ.get("IA_BACKEND", "ollama")
API_BASE = __import__("os").environ.get("IA_API_BASE", "")
API_KEY = __import__("os").environ.get("IA_API_KEY", "")


def call(messages: list[dict]) -> str:
    if BACKEND == "openai":
        req = urllib.request.Request(
            f"{API_BASE}/chat/completions",
            data=json.dumps(
                {"model": MODEL, "messages": messages, "temperature": 0.3}
            ).encode(),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {API_KEY}",
            },
        )
        return json.load(urllib.request.urlopen(req, timeout=300))[
            "choices"
        ][0]["message"]["content"]
    req = urllib.request.Request(
        f"{OLLAMA}/api/chat",
        data=json.dumps(
            {
                "model": MODEL,
                "messages": messages,
                "stream": False,
                "options": {"num_ctx": 16384, "temperature": 0.3},
            }
        ).encode(),
        headers={"Content-Type": "application/json"},
    )
    return json.load(urllib.request.urlopen(req, timeout=900))["message"]["content"]


def main() -> None:
    global MODEL
    ap = argparse.ArgumentParser(description="Chat file-based com o Ollama do Kaggle")
    ap.add_argument("prompt", nargs="?", help="pergunta direta")
    ap.add_argument("--prompt-file", help="le a pergunta de um arquivo")
    ap.add_argument("--out", help="grava a resposta neste arquivo")
    ap.add_argument("--ctx", action="store_true", help="inclui CONTEXTO.md/README como contexto")
    ap.add_argument("--chat", action="store_true", help="multi-turno (historico em chat-history.json)")
    ap.add_argument("--history", default="chat-history.json", help="arquivo de historico do --chat")
    ap.add_argument("--model", default=None)
    args = ap.parse_args()

    MODEL = args.model or __import__("os").environ.get("IA_MODEL") or ("openai/gpt-4o" if BACKEND == "openai" else "qwen3-coder:30b")

    # descobre o repo: o cwd dentro de /kaggle/working/<repo>
    cwd = Path.cwd()
    repo_name = cwd.name if cwd.parent == REPO else cwd.name

    if args.prompt_file:
        prompt = Path(args.prompt_file).read_text(errors="replace").strip()
    elif args.prompt:
        prompt = args.prompt
    elif not sys.stdin.isatty():
        prompt = sys.stdin.read().strip()
    else:
        ap.error("forneca a pergunta como argumento, --prompt-file ou stdin")
    if not prompt:
        ap.error("pergunta vazia")

    hist_path = Path(args.history)
    history: list[dict] = []
    if args.chat and hist_path.exists():
        try:
            history = json.loads(hist_path.read_text())
        except Exception:
            history = []

    system = ctx_text(repo_name) if args.ctx else (
        "Voce e um engenheiro senior. Responda em portugues."
    )
    messages = [{"role": "system", "content": system}] + history
    messages.append({"role": "user", "content": prompt})

    answer = call(messages)

    if args.chat:
        history += [
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": answer},
        ]
        # mantem no max ~20 turnos pra caber na janela
        hist_path.write_text(json.dumps(history[-40:]))

    if args.out:
        Path(args.out).write_text(answer)
    else:
        print(answer)


if __name__ == "__main__":
    main()
