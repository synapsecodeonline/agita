#!/usr/bin/env python3
"""
ia-agent.py — agente de código com ferramentas dentro da VM do Kaggle.

Uso (dentro da VM, via SSH):
    python3 kaggle/ia-agent.py                 # chat interativo agente
    python3 kaggle/ia-agent.py "sua tarefa"    # uma tarefa e sai
    python3 kaggle/ia-agent.py --model qwen2.5-coder:32b "tarefa"

O agente roda na pasta do projeto (ou --dir), tem ferramentas de
shell/leitura/escrita e pode editar código, rodar testes e fazer
git commit/push. O contexto do projeto (kaggle/CONTEXTO.md + AGENTS.md)
é injetado automaticamente no system prompt.

Git push: se existir /kaggle/working/.ghtoken (token do GitHub), o
agente usa ele nas URLs de push. Crie com:
    echo -n SEU_TOKEN > /kaggle/working/.ghtoken && chmod 600 /kaggle/working/.ghtoken
"""

import json, os, subprocess, sys, urllib.request

MODEL = "qwen2.5-coder:32b"
API = "http://127.0.0.1:11434/api/chat"
MAX_STEPS = 40          # limite de idas e vindas modelo<->ferramentas
OUT_LIMIT = 12000       # trunca saida de comandos muito longos

# ---------- ferramentas ----------

def sh(cmd, cwd, timeout=300):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True,
                           timeout=timeout, cwd=cwd)
        out = (r.stdout or "") + (("\n[stderr]\n" + r.stderr) if r.stderr else "")
        return f"exit={r.returncode}\n" + (out[:OUT_LIMIT] or "(sem saida)")
    except subprocess.TimeoutExpired:
        return f"exit=timeout ({timeout}s)"
    except Exception as e:
        return f"exit=erro: {e}"

def tool_shell(args, cwd):
    return sh(args.get("command", ""), cwd)

def tool_read(args, cwd):
    p = args.get("path", "")
    fp = p if os.path.isabs(p) else os.path.join(cwd, p)
    try:
        data = open(fp, encoding="utf-8", errors="replace").read()
        return data[:OUT_LIMIT] if data else "(arquivo vazio)"
    except Exception as e:
        return f"erro ao ler: {e}"

def tool_write(args, cwd):
    p = args.get("path", "")
    fp = p if os.path.isabs(p) else os.path.join(cwd, p)
    try:
        os.makedirs(os.path.dirname(fp) or ".", exist_ok=True)
        open(fp, "w", encoding="utf-8").write(args.get("content", ""))
        return f"gravado: {fp}"
    except Exception as e:
        return f"erro ao gravar: {e}"

TOOLS = [
    {"type": "function", "function": {
        "name": "shell",
        "description": "Executa um comando bash no diretorio do projeto e retorna stdout+stderr. Use para ler arquivos (cat/ls/grep), rodar testes/build, git, etc.",
        "parameters": {"type": "object", "properties": {
            "command": {"type": "string", "description": "comando bash"}},
            "required": ["command"]}}},
    {"type": "function", "function": {
        "name": "read_file",
        "description": "Le um arquivo inteiro e retorna o conteudo.",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string", "description": "caminho relativo ao projeto ou absoluto"}},
            "required": ["path"]}}},
    {"type": "function", "function": {
        "name": "write_file",
        "description": "Grava/sobrescreve um arquivo com o conteudo dado (caminho relativo ao projeto ou absoluto).",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string"},
            "content": {"type": "string"}},
            "required": ["path", "content"]}}},
]

DISPATCH = {"shell": tool_shell, "read_file": tool_read, "write_file": tool_write}

# ---------- system prompt ----------

def build_system(cwd):
    parts = [
        "Voce e um agente de engenharia de software senior trabalhando DENTRO de uma VM Linux.",
        f"Diretorio de trabalho: {cwd}",
        "Voce tem ferramentas reais: shell (bash), read_file, write_file. USE-AS — nao responda que nao tem acesso; execute os comandos.",
        "Fluxo de trabalho: explore o codigo -> entenda -> faca a mudanca pedida -> rode a verificacao do projeto (typecheck/testes/build) -> se o usuario pedir, git commit e git push.",
        "Responda em portugues. Seja direto e execute a tarefa ate o fim.",
        "",
        "=== CONTEXTO DO PROJETO ===",
    ]
    for f in ("kaggle/CONTEXTO.md", "AGENTS.md", "README.md"):
        fp = os.path.join(cwd, f)
        if os.path.exists(fp):
            try:
                parts.append(f"\n--- {f} ---\n" + open(fp, encoding="utf-8", errors="replace").read()[:12000])
            except Exception:
                pass
    return "\n".join(parts)

# ---------- loop do agente ----------

def chat(messages, cwd):
    body = {"model": MODEL, "messages": messages, "tools": TOOLS,
            "stream": False, "options": {"num_ctx": 32768, "temperature": 0.2}}
    req = urllib.request.Request(API, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=600))

def run_agent(user_input, cwd, history=None):
    messages = history or [{"role": "system", "content": build_system(cwd)}]
    messages.append({"role": "user", "content": user_input})
    steps = 0
    while steps < MAX_STEPS:
        steps += 1
        r = chat(messages, cwd)
        msg = r.get("message", {})
        messages.append({"role": "assistant", "content": msg.get("content", ""),
                         **({"tool_calls": msg["tool_calls"]} if msg.get("tool_calls") else {})})
        calls = msg.get("tool_calls") or []
        if not calls:
            return msg.get("content", ""), messages
        for call in calls:
            fn = call.get("function", {})
            name, args = fn.get("name", ""), fn.get("arguments", {})
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except Exception:
                    args = {}
            print(f"\n[agente] {name}({json.dumps(args, ensure_ascii=False)[:200]})", flush=True)
            result = DISPATCH.get(name, lambda a, c: f"ferramenta desconhecida: {name}")(args, cwd)
            messages.append({"role": "tool", "content": str(result)[:OUT_LIMIT]})
    return "(limite de passos atingido)", messages

# ---------- CLI ----------

def main():
    global MODEL
    args = sys.argv[1:]
    model = MODEL
    if args[:1] == ["--model"] and len(args) > 2:
        model, args = args[1], args[2:]
    MODEL = model
    cwd = os.getcwd()
    positional = []
    i = 0
    while i < len(args):
        if args[i] == "--dir" and i + 1 < len(args):
            cwd = os.path.abspath(args[i + 1])
            i += 2
        else:
            positional.append(args[i])
            i += 1
    task = " ".join(positional).strip()

    if not task:
        # modo interativo
        print(f"ia-agent ({MODEL}) — agente com shell/leitura/escrita em {cwd}")
        print("Digite a tarefa e Enter. 'sair' para encerrar.\n")
        history = None
        while True:
            try:
                q = input("voce> ").strip()
            except (EOFError, KeyboardInterrupt):
                break
            if not q or q.lower() in ("sair", "exit", "quit"):
                break
            try:
                ans, history = run_agent(q, cwd, history)
                print("\nia> " + ans + "\n")
            except Exception as e:
                print(f"\nia> erro: {e}\n")
        return

    ans, _ = run_agent(task, cwd)
    print("\nia> " + ans)

if __name__ == "__main__":
    main()
