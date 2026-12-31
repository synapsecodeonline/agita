#!/usr/bin/env python3
"""
ia-agent.py — agente de código com ferramentas dentro da VM do Kaggle.

Uso (dentro da VM, via SSH):
    python3 kaggle/ia-agent.py                 # chat interativo agente
    python3 kaggle/ia-agent.py "sua tarefa"    # uma tarefa e sai
    python3 kaggle/ia-agent.py --model qwen3-coder:30b "tarefa"

Backends:
    ollama (default, local na VM):
        python3 kaggle/ia-agent.py --backend ollama --model qwen3-coder:30b
    openai-compat (GitHub Models, Groq, Gemini — modelo MUITO mais forte,
    gratis, nao gasta GPU):
        IA_BACKEND=openai IA_API_BASE=https://models.github.ai/inference \
        IA_API_KEY=SEU_PAT IA_MODEL=openai/gpt-4o \
        python3 kaggle/ia-agent.py "tarefa"

O agente roda na pasta do projeto (ou --dir), tem ferramentas de
shell/leitura/escrita e pode editar código, rodar testes e fazer
git commit/push. O contexto do projeto (kaggle/CONTEXTO.md + AGENTS.md)
é injetado automaticamente no system prompt.

Git push: o notebook grava /kaggle/working/.ghtoken a partir do Kaggle
Secret GH_TOKEN e configura o git credential.helper — `git push` funciona
sem pedir credencial. Sem o secret, o push falha com 401.
"""

import json, os, subprocess, sys, urllib.request, urllib.error

MODEL = "qwen3-coder:30b"
API = "http://127.0.0.1:11434/api/chat"
BACKEND = "ollama"           # "ollama" | "openai" (API compativel: GitHub Models, Groq, Gemini...)
API_BASE = ""                # ex: https://models.github.ai/inference
API_KEY = ""                 # bearer token (PAT do GitHub, GROQ_API_KEY etc.)
MAX_STEPS = 80          # limite de idas e vindas modelo<->ferramentas
OUT_LIMIT = 12000       # trunca saida de comandos muito longos
CTX = 32768             # janela de contexto (qwen3-coder aguenta; KV cabe na VRAM)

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

import re

def parse_text_tools(text):
    """Parseia tool calls em formato texto (qwen/hermes):
    <function=shell>\\n<parameter=command>pwd</parameter>\\n</function>
    Usado quando o modelo nao emite tool_calls estruturados."""
    calls = []
    for m in re.finditer(r"<function=(\w+)>(.*?)</function>", text or "", re.S):
        name, body = m.group(1), m.group(2)
        args = {}
        for pm in re.finditer(r"<parameter=(\w+)>(.*?)</parameter>", body, re.S):
            args[pm.group(1)] = pm.group(2).strip()
        calls.append({"function": {"name": name, "arguments": args}})
    return calls

# ---------- system prompt ----------

def build_system(cwd):
    parts = [
        "Voce e um agente de engenharia de software senior trabalhando DENTRO de uma VM Linux.",
        f"Diretorio de trabalho: {cwd}",
        "Voce tem ferramentas reais: shell (bash), read_file, write_file. USE-AS — nao responda que nao tem acesso; execute os comandos.",
        "Fluxo de trabalho: explore o codigo -> entenda -> faca a mudanca pedida -> rode a verificacao do projeto (typecheck/testes/build) -> se o usuario pedir, git commit e git push.",
        "Eficiencia IMPORTANTE: nao releia o mesmo arquivo; use grep/shell para trechos especificos em vez de read_file de arquivos grandes; quando tiver informacao suficiente, responda ou aja — nao explore infinito.",
        "Responda em portugues. Seja direto e execute a tarefa ate o fim.",
        "",
        "=== CONTEXTO DO PROJETO ===",
    ]
    for f in ("kaggle/CONTEXTO.md", "AGENTS.md", "README.md"):
        fp = os.path.join(cwd, f)
        if os.path.exists(fp):
            try:
                parts.append(f"\n--- {f} ---\n" + open(fp, encoding="utf-8", errors="replace").read()[:9000])
            except Exception:
                pass
    return "\n".join(parts)

# ---------- loop do agente ----------

def _post(url, body, headers=None, timeout=600):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json",
                                          **(headers or {})})
    try:
        return json.load(urllib.request.urlopen(req, timeout=timeout))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:800]
        raise RuntimeError(f"API HTTP {e.code}: {detail}")

def chat(messages, cwd):
    """Chama o backend e retorna a mensagem do assistente normalizada."""
    if BACKEND == "openai":
        body = {"model": MODEL, "messages": messages, "tools": TOOLS,
                "temperature": 0.2}
        r = _post(API_BASE.rstrip("/") + "/chat/completions", body,
                  {"Authorization": "Bearer " + API_KEY})
        msg = r["choices"][0]["message"]
        # normaliza tool_calls p/ o formato interno {function:{name,arguments}}
        calls = []
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function", {})
            calls.append({"id": tc.get("id", ""),
                          "function": {"name": fn.get("name", ""),
                                       "arguments": fn.get("arguments", {})}})
        return {"content": msg.get("content") or "", "tool_calls": calls}

    body = {"model": MODEL, "messages": messages, "tools": TOOLS,
            "stream": False, "keep_alive": "24h",
            "options": {"num_ctx": CTX, "temperature": 0.2}}
    r = _post(API, body)
    msg = r.get("message", {})
    return {"content": msg.get("content", ""),
            "tool_calls": msg.get("tool_calls") or []}

def run_agent(user_input, cwd, history=None):
    messages = history or [{"role": "system", "content": build_system(cwd)}]
    messages.append({"role": "user", "content": user_input})
    steps = 0
    seen_reads = {}
    while steps < MAX_STEPS:
        steps += 1
        print(f"[agente] pensando... (passo {steps}) — 1ª vez pode demorar: modelo carregando na GPU", flush=True)
        try:
            msg = chat(messages, cwd)
        except Exception as e:
            # retry 1x — primeira chamada pode falhar enquanto o modelo carrega
            print(f"[agente] falhou ({e}) — tentando de novo em 10s...", flush=True)
            import time; time.sleep(10)
            msg = chat(messages, cwd)
        calls = msg.get("tool_calls") or []
        text_fallback = False
        if not calls and BACKEND == "ollama":
            calls = parse_text_tools(msg.get("content", ""))
            text_fallback = bool(calls)
        # guarda a mensagem do assistente no formato do backend ativo
        if BACKEND == "openai":
            amsg = {"role": "assistant", "content": msg.get("content", "")}
            if calls:
                amsg["tool_calls"] = [
                    {"id": c.get("id") or f"call_{steps}_{i}", "type": "function",
                     "function": {"name": c["function"]["name"],
                                  "arguments": c["function"].get("arguments", {})
                                  if isinstance(c["function"].get("arguments"), str)
                                  else json.dumps(c["function"].get("arguments", {}))}}
                    for i, c in enumerate(calls)]
            messages.append(amsg)
        else:
            messages.append({"role": "assistant", "content": msg.get("content", ""),
                             **({"tool_calls": calls} if calls and not text_fallback else {})})
        if not calls:
            return msg.get("content", ""), messages
        for i, call in enumerate(calls):
            fn = call.get("function", {})
            name, args = fn.get("name", ""), fn.get("arguments", {})
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except Exception:
                    args = {}
            print(f"\n[agente] {name}({json.dumps(args, ensure_ascii=False)[:200]})", flush=True)
            if name == "read_file" and args.get("path") in seen_reads:
                result = "(este arquivo ja foi lido nesta tarefa — use o conteudo que ja esta no contexto)"
            else:
                result = DISPATCH.get(name, lambda a, c: f"ferramenta desconhecida: {name}")(args, cwd)
                if name == "read_file":
                    seen_reads[args.get("path")] = True
            result = str(result)[:OUT_LIMIT]
            if BACKEND == "openai":
                messages.append({"role": "tool",
                                 "tool_call_id": call.get("id") or f"call_{steps}_{i}",
                                 "content": result})
            else:
                messages.append({"role": "tool", "content": result})
    return "(limite de passos atingido)", messages

# ---------- CLI ----------

OLLAMA_BIN = "/kaggle/working/ollama/bin/ollama"

def ensure_model():
    """Garante que MODEL existe no Ollama: lista, puxa se faltar,
    e cai p/ fallback se nao conseguir."""
    global MODEL
    if BACKEND != "ollama":
        return
    try:
        tags = json.load(urllib.request.urlopen(API.replace("/api/chat", "/api/tags"), timeout=15))
        names = [m.get("name", "") for m in tags.get("models", [])]
    except Exception:
        names = []
    if any(MODEL.split(":")[0] in n for n in names):
        return
    print(f"[agente] modelo {MODEL} nao encontrado — baixando (~18GB, pode demorar)...", flush=True)
    env = dict(os.environ, OLLAMA_MODELS="/kaggle/temp/ollama-models", OLLAMA_HOST="127.0.0.1:11434")
    env["PATH"] = "/kaggle/working/ollama/bin:" + env.get("PATH", "")
    try:
        r = subprocess.run(f"{OLLAMA_BIN} pull {MODEL}", shell=True, env=env,
                           capture_output=True, text=True, timeout=7200)
        if r.returncode == 0:
            print("[agente] modelo pronto", flush=True)
            return
    except Exception as e:
        print(f"[agente] pull falhou: {e}", flush=True)
    # fallback: qualquer modelo coder ja baixado
    for cand in ("qwen2.5-coder:32b", "qwen2.5-coder:14b"):
        if any(cand.split(":")[0] in n for n in names):
            print(f"[agente] usando fallback {cand}", flush=True)
            MODEL = cand
            return
    print(f"[agente] AVISO: nenhum modelo encontrado — rode '{OLLAMA_BIN} pull {MODEL}'", flush=True)

def main():
    global MODEL, BACKEND, API_BASE, API_KEY
    # env vars tem precedencia sobre os defaults
    BACKEND = os.environ.get("IA_BACKEND", "ollama")
    API_BASE = os.environ.get("IA_API_BASE", "")
    API_KEY = os.environ.get("IA_API_KEY", "")
    MODEL = os.environ.get("IA_MODEL", MODEL)
    ensure_model()

    args = sys.argv[1:]
    positional = []
    cwd = os.getcwd()
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--model" and i + 1 < len(args):
            MODEL = args[i + 1]; i += 2
        elif a == "--backend" and i + 1 < len(args):
            BACKEND = args[i + 1]; i += 2
        elif a == "--base" and i + 1 < len(args):
            API_BASE = args[i + 1]; i += 2
        elif a == "--key" and i + 1 < len(args):
            API_KEY = args[i + 1]; i += 2
        elif a == "--key-file" and i + 1 < len(args):
            API_KEY = open(args[i + 1]).read().strip(); i += 2
        elif a == "--dir" and i + 1 < len(args):
            cwd = os.path.abspath(args[i + 1]); i += 2
        else:
            positional.append(a); i += 1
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
