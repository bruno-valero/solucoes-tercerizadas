"""Sonda mínima após os 500 do lote de validação (ver amostras-api/validacao/02-03).

Responde, com no máximo 4 requisições e após uma pausa de bom cliente:
1. A renovação rotaciona o cookie e invalida o anterior? (renovar com o cookie antigo)
2. O 500 é geral (instabilidade) ou específico de ordenar=-atualizado_em?

Uso: RC_LOGIN=... RC_SENHA=... python3 -I scripts/sonda-500.py <cookies.txt antigo>
"""
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://rotacerta.solucoesterceirizadas.com.br/api/_"
HEADERS = {"X-RC-Client": "portal-web/3.4.1", "User-Agent": "rotacerta-sync/0.1", "Accept": "application/json"}
SAIDA = Path(__file__).resolve().parent.parent / "amostras-api" / "validacao"
jar = http.cookiejar.MozillaCookieJar(sys.argv[1])
jar.load(ignore_discard=True, ignore_expires=True)
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
segredos: list[str] = []
token = None
n = 0


def pedir(nome, caminho, metodo="GET", corpo=None):
    global n
    h = dict(HEADERS)
    if token:
        h["Authorization"] = f"Bearer {token}"
    dados = json.dumps(corpo).encode() if corpo else (b"" if metodo == "POST" else None)
    if corpo:
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + caminho, data=dados, method=metodo, headers=h)
    try:
        with opener.open(req, timeout=20) as r:
            st, hd, b = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        st, hd, b = e.code, e.headers, e.read()
    n += 1
    try:
        c = json.loads(b)
    except ValueError:
        c = b.decode("utf-8", "replace")[:300]
    if isinstance(c, dict) and "access_token" in c:
        segredos.append(c["access_token"])
    lim = {k: v for k, v in hd.items() if k.lower().startswith(("x-ratelimit", "retry-after"))}
    texto = json.dumps({"status": st, "headers": {**lim, "Date": hd.get("Date")}, "corpo": c}, ensure_ascii=False, indent=2)
    for s in segredos:
        texto = texto.replace(s, "<REDIGIDO>")
    (SAIDA / f"sonda-{n}-{nome}.json").write_text(texto + "\n")
    print(f"[sonda {n}] {metodo} {caminho} -> {st} {lim} {texto if st >= 400 else ''}"[:400], flush=True)
    time.sleep(3)
    return st, c


print("Pausa de 90 s antes de voltar ao portal (bom cliente após erro 5xx)...", flush=True)
time.sleep(90)

st, c = pedir("renovar-cookie-antigo", "/auth/renovar", "POST")
print("=> cookie antigo após rotação:", "AINDA VÁLIDO (não invalida)" if st == 200 else "INVÁLIDO (rotação invalida o anterior)")
if st != 200:
    st, c = pedir("login", "/auth/sessao", "POST", {"login": os.environ["RC_LOGIN"], "senha": os.environ["RC_SENHA"]})
    if st != 200:
        sys.exit("login falhou; encerrando")
token = c["access_token"]
jar.save(ignore_discard=True, ignore_expires=True)  # guarda o cookie rotacionado (só no scratchpad)

st, c = pedir("lista-padrao-da-tela", "/v2/entregas?pagina=1&por_pagina=20&ordenar=-criado_em")
if st >= 500:
    sys.exit("=> 500 também na consulta padrão: instabilidade geral do portal. Encerrando; tentar mais tarde.")
st, c = pedir("lista-painel-atualizado", "/v2/entregas?ordenar=-atualizado_em&por_pagina=8")
print("=> ordenar=-atualizado_em:", "funciona (o 500 anterior foi intermitente)" if st == 200 else f"falha com {st} mesmo na consulta do painel do portal")
