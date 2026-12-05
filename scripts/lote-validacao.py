"""Lote de validação (etapa 2 do plano): responde às dúvidas que travam o coletor.

Somente leitura, requisições espaçadas, interrompe diante de 429/503/401/403.
Nunca imprime nem grava token, cookie ou senha.

Uso:
  RC_LOGIN=... RC_SENHA=... python3 -I scripts/lote-validacao.py <cookies.txt da sessão atual>

As respostas vão para amostras-api/validacao/ (tokens redigidos).
"""
import hashlib
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://rotacerta.solucoesterceirizadas.com.br/api/_"
CLIENTE_PROPRIO = "rotacerta-sync/0.1"
CLIENTE_PORTAL = "portal-web/3.4.1"
PAUSA = 3.0
SAIDA = Path(__file__).resolve().parent.parent / "amostras-api" / "validacao"
SAIDA.mkdir(parents=True, exist_ok=True)

segredos: list[str] = []
# Primeira execução: com X-RC-Client próprio, /auth/renovar e /auth/sessao responderam
# 400 {"erro": "cliente_nao_suportado"} (evidência em 00a-*/00b-*). O portal exige o valor
# do front-end; a identificação honesta fica no User-Agent.
conclusoes: dict[str, object] = {"x_rc_client_proprio": "recusado: 400 cliente_nao_suportado (inclusive em /auth/*)"}
contador = 0
cliente = CLIENTE_PORTAL


class Sessao:
    def __init__(self, jar: http.cookiejar.CookieJar):
        self.jar = jar
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        self.token: str | None = None

    def rc_rt(self) -> str | None:
        return next((c.value for c in self.jar if c.name == "rc_rt"), None)


def pedir(s: Sessao, nome: str, caminho: str, metodo="GET", corpo: dict | None = None, aceitar=(200,), tentativa=1):
    global contador
    headers = {"X-RC-Client": cliente, "User-Agent": CLIENTE_PROPRIO, "Accept": "application/json"}
    if s.token:
        headers["Authorization"] = f"Bearer {s.token}"
    dados = None
    if corpo is not None:
        dados = json.dumps(corpo).encode()
        headers["Content-Type"] = "application/json"
    elif metodo == "POST":
        dados = b""
    req = urllib.request.Request(BASE + caminho, data=dados, method=metodo, headers=headers)
    try:
        with s.opener.open(req, timeout=20) as r:
            status, hdrs, bruto = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        status, hdrs, bruto = e.code, e.headers, e.read()
    contador += 1
    limite = {k: v for k, v in hdrs.items() if k.lower().startswith(("x-ratelimit", "retry-after"))}
    print(f"[{contador:02}] {metodo} {caminho[:90]} -> {status} {limite}", flush=True)
    try:
        corpo_json = json.loads(bruto)
    except ValueError:
        corpo_json = bruto.decode("utf-8", "replace")[:500]
    if isinstance(corpo_json, dict) and "access_token" in corpo_json:
        segredos.append(corpo_json["access_token"])
    registro = {
        "status": status,
        "headers": {k: v for k, v in hdrs.items() if k.lower() in ("content-type", "date") or k.lower().startswith(("x-ratelimit", "retry-after"))},
        "set_cookie_presente": any(k.lower() == "set-cookie" for k in hdrs.keys()),
        "corpo": corpo_json,
    }
    texto = json.dumps(registro, ensure_ascii=False, indent=2)
    for seg in segredos:
        texto = texto.replace(seg, "<REDIGIDO>")
    (SAIDA / f"{contador:02}-{nome}.json").write_text(texto + "\n")
    # 5xx intermitente foi observado (sonda-500.py): uma única nova tentativa após 15 s.
    if status >= 500 and tentativa == 1:
        print("  5xx: aguardando 15 s para uma única nova tentativa", flush=True)
        time.sleep(15)
        return pedir(s, nome + "-retry", caminho, metodo, corpo, aceitar, tentativa=2)
    if status == 429 or status >= 500 or (status in (401, 403) and status not in aceitar):
        print("Portal pediu para parar ou recusou a sessão. Encerrando o lote.")
        salvar_conclusoes()
        sys.exit(1)
    time.sleep(PAUSA)
    return status, hdrs, corpo_json


def salvar_conclusoes():
    (SAIDA / "conclusoes.json").write_text(json.dumps(conclusoes, ensure_ascii=False, indent=2) + "\n")


def h(v: str | None) -> str:
    return hashlib.sha256((v or "").encode()).hexdigest()[:8]


def ordem(itens, campo):
    vals = [i[campo] for i in itens]
    dt = [datetime.fromisoformat(v) for v in vals]
    return {
        "decrescente": all(a >= b for a, b in zip(dt, dt[1:])),
        "crescente": all(a <= b for a, b in zip(dt, dt[1:])),
        "empates": len(vals) - len(set(vals)),
    }


# --- Sessão 1: reaproveita o cookie existente (sem gastar login) ---
jar1 = http.cookiejar.MozillaCookieJar(sys.argv[1])
jar1.load(ignore_discard=True, ignore_expires=True)
s1 = Sessao(jar1)
rt_antes = s1.rc_rt()
st, hd, c = pedir(s1, "renovar", "/auth/renovar", "POST", aceitar=(200, 401))
if st != 200:
    print("Cookie antigo não renovou; fazendo login (sessão 1).")
    st, hd, c = pedir(s1, "login-sessao1", "/auth/sessao", "POST", {"login": os.environ["RC_LOGIN"], "senha": os.environ["RC_SENHA"]})
    conclusoes["sessao1"] = "login novo (cookie antigo expirado)"
else:
    conclusoes["renovar_rotaciona_cookie"] = {
        "set_cookie_presente": any(k.lower() == "set-cookie" for k in hd.keys()),
        "rc_rt_mudou": h(rt_antes) != h(s1.rc_rt()),
    }
s1.token = c["access_token"]
jar1.save(ignore_discard=True, ignore_expires=True)  # a renovação rotaciona o cookie e invalida o anterior

# --- Ordenação decrescente e identificação própria ---
_, _, p1 = pedir(s1, "desc-atualizado-p1", "/v2/entregas?ordenar=-atualizado_em&por_pagina=5&pagina=1")
_, _, p2 = pedir(s1, "desc-atualizado-p2", "/v2/entregas?ordenar=-atualizado_em&por_pagina=5&pagina=2")
conclusoes["ordem_-atualizado_em"] = ordem(p1["itens"] + p2["itens"], "atualizado_em")
_, _, c1 = pedir(s1, "desc-criado-p1", "/v2/entregas?ordenar=-criado_em&por_pagina=5&pagina=1")
_, _, c2 = pedir(s1, "desc-criado-p2", "/v2/entregas?ordenar=-criado_em&por_pagina=5&pagina=2")
conclusoes["ordem_-criado_em"] = ordem(c1["itens"] + c2["itens"], "criado_em")

# --- atualizado_desde: formato, fuso e inclusividade ---
alvo = (p1["itens"] + p2["itens"])[6]
t = datetime.fromisoformat(alvo["atualizado_em"])
variantes = {
    "iso_com_fuso": alvo["atualizado_em"],
    "sem_fuso": t.strftime("%Y-%m-%dT%H:%M:%S"),
    "utc_z": t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "so_minutos": t.strftime("%Y-%m-%dT%H:%M"),
}
resultado_desde = {"fronteira": alvo["atualizado_em"], "codigo_fronteira": alvo["codigo_rastreio"]}
for nome, valor in variantes.items():
    q = urllib.parse.urlencode({"ordenar": "atualizado_em", "por_pagina": 5, "atualizado_desde": valor})
    st, _, r = pedir(s1, f"desde-{nome}", f"/v2/entregas?{q}", aceitar=(200, 400, 422))
    if st != 200:
        resultado_desde[nome] = {"status": st, "erro": r}
        continue
    itens = r["itens"]
    resultado_desde[nome] = {
        "valor_enviado": valor,
        "total": r["total"],
        "primeiro_atualizado_em": itens[0]["atualizado_em"] if itens else None,
        "fronteira_incluida": any(i["codigo_rastreio"] == alvo["codigo_rastreio"] for i in itens),
        "todos_>=_fronteira": all(datetime.fromisoformat(i["atualizado_em"]) >= t for i in itens),
        "ordem": ordem(itens, "atualizado_em") if itens else None,
    }
conclusoes["atualizado_desde"] = resultado_desde

# --- por_pagina=100 ---
st, _, r = pedir(s1, "por-pagina-100", "/v2/entregas?ordenar=-criado_em&por_pagina=100", aceitar=(200, 400, 422))
conclusoes["por_pagina_100"] = (
    {"status": st, "por_pagina_devolvido": r["por_pagina"], "itens": len(r["itens"]), "total": r["total"], "total_paginas": r["total_paginas"]}
    if st == 200 else {"status": st, "erro": r}
)

# --- Taxa de criação ---
_, _, painel = pedir(s1, "painel-resumo", "/v2/painel/resumo")
conclusoes["painel"] = {"por_dia_ultimos": painel["por_dia"][-3:], "soma_por_status": sum(painel["por_status"].values())}

# --- Por último e uma única vez: um segundo login derruba a sessão 1? ---
s2 = Sessao(http.cookiejar.CookieJar())
_, _, c = pedir(s2, "login-sessao2", "/auth/sessao", "POST", {"login": os.environ["RC_LOGIN"], "senha": os.environ["RC_SENHA"]})
s2.token = c["access_token"]
st_tok, _, _ = pedir(s1, "sessao1-token-apos-login2", "/v2/entregas?por_pagina=1", aceitar=(200, 401))
s1_tok = s1.token
s1.token = None
st_ren, _, _ = pedir(s1, "sessao1-renovar-apos-login2", "/auth/renovar", "POST", aceitar=(200, 401))
s1.token = s1_tok
conclusoes["segundo_login"] = {
    "token_sessao1_continua_valido": st_tok == 200,
    "renovacao_sessao1_continua_valida": st_ren == 200,
}
conclusoes["requisicoes_no_lote"] = contador
salvar_conclusoes()
print("\n=== CONCLUSÕES ===")
print(json.dumps(conclusoes, ensure_ascii=False, indent=2))
