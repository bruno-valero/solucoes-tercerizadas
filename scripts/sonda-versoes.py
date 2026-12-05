"""Sonda mínima de versões da API (decisão do candidato, jornada entrada 21).

Pergunta: existem versões paralelas da rota de entregas (/v1, /v3) além da /v2 que o
front-end usa? Serve para estar preparado caso a versão mude durante a demo.

3 requisições, somente leitura, 5 s entre elas: login, GET /v1/entregas?por_pagina=1 e
GET /v3/entregas?por_pagina=1. Para em qualquer 429 ou 5xx. Token redigido; cookies só em
memória. Registra também cabeçalhos de versão/descontinuação, se houver.

Uso: RC_LOGIN=... RC_SENHA=... python3 -I scripts/sonda-versoes.py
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
CABECALHOS_INTERESSE = ("x-ratelimit", "retry-after", "deprecation", "sunset", "link", "x-api", "api-version", "content-type")
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
for _v in ("RC_LOGIN", "RC_SENHA"):
    if not os.environ.get(_v, "").strip():
        sys.exit(f"{_v} vazio: nada foi enviado ao portal (um login vazio gastaria o limite de login).")
segredos: list[str] = [os.environ["RC_SENHA"]]
token = None


def pedir(nome, caminho, metodo="GET", corpo=None):
    h = dict(HEADERS)
    if token:
        h["Authorization"] = f"Bearer {token}"
    dados = json.dumps(corpo).encode() if corpo else None
    if corpo:
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + caminho, data=dados, method=metodo, headers=h)
    try:
        with opener.open(req, timeout=20) as r:
            st, hd, b = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        st, hd, b = e.code, e.headers, e.read()
    try:
        c = json.loads(b)
    except ValueError:
        c = b.decode("utf-8", "replace")[:300]
    if isinstance(c, dict) and "access_token" in c:
        segredos.append(c["access_token"])
    cab = {k: v for k, v in hd.items() if k.lower().startswith(CABECALHOS_INTERESSE)}
    texto = json.dumps({"status": st, "headers": {**cab, "Date": hd.get("Date")}, "corpo": c}, ensure_ascii=False, indent=2)
    for s in segredos:
        if s:
            texto = texto.replace(s, "<REDIGIDO>")
    (SAIDA / f"versoes-{nome}.json").write_text(texto + "\n")
    resumo = texto if caminho != "/auth/sessao" else f'{{"status": {st}}}'
    print(f"{metodo} {caminho} -> {st}\n{resumo[:600]}", flush=True)
    if st == 429 or st >= 500:
        print("Parando: o portal pediu para esperar ou falhou.", flush=True)
        sys.exit(1)
    return st, c


st, c = pedir("1-login", "/auth/sessao", "POST", {"login": os.environ["RC_LOGIN"], "senha": os.environ["RC_SENHA"]})
if st != 200:
    sys.exit(1)
token = c["access_token"]
time.sleep(5)
pedir("2-v1-entregas", "/v1/entregas?por_pagina=1")
time.sleep(5)
pedir("3-v3-entregas", "/v3/entregas?por_pagina=1")
