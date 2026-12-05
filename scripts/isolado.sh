#!/usr/bin/env bash
# Ambiente Docker isolado, sempre contra o PORTAL FALSO, para agentes e testes que não
# podem interferir no projeto real (make local) nem em outros ambientes.
#
# Isola tudo: projeto do Compose (rotacerta-iso-<nome>), imagem (rotacerta-iso-<nome>),
# volume do banco, rede e portas no host. Não lê o .env (credenciais reais): usa um
# arquivo de ambiente vazio, e o coletor recebe demo/demo123 do docker-compose.falso.yml.
#
# Uso:
#   scripts/isolado.sh <nome> subir     [porta_api] [porta_db] [porta_falso]
#   scripts/isolado.sh <nome> logs      (logs do coletor, seguindo)
#   scripts/isolado.sh <nome> estado
#   scripts/isolado.sh <nome> remover   (para e apaga containers, volume, rede e a imagem)
# Portas padrão: api 3101, db 5601, falso 4101. Sempre remova ao terminar: nada fica para trás.
set -euo pipefail

NOME="${1:-}"; ACAO="${2:-}"
[[ "$NOME" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || { echo "uso: $0 <nome: minúsculas, números, hífen> subir|logs|estado|remover" >&2; exit 2; }

PORTA_API="${3:-3101}"; PORTA_DB="${4:-5601}"; PORTA_FALSO="${5:-4101}"
# Portas do projeto real, da contingência (make falso) e dos bancos de teste dos agentes.
for p in "$PORTA_API" "$PORTA_DB" "$PORTA_FALSO"; do
  case "$p" in
    3000|3001|4010|5432|5544|5545|5546|5547) echo "porta $p reservada (projeto real, contingência ou testes)" >&2; exit 2 ;;
  esac
done

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
PROJETO="rotacerta-iso-$NOME"
export IMAGEM_ISOLADA="rotacerta-iso-$NOME"
export PORTA_API="$PORTA_API" PORTA_DB_HOST="$PORTA_DB" PORTA_FALSO_HOST="$PORTA_FALSO"
AMBIENTE_VAZIO="$(mktemp)"; trap 'rm -f "$AMBIENTE_VAZIO"' EXIT

C=(docker compose --env-file "$AMBIENTE_VAZIO" -p "$PROJETO"
   -f "$RAIZ/docker-compose.yml" -f "$RAIZ/docker-compose.falso.yml" -f "$RAIZ/docker-compose.isolado.yml")

recursos() { free -m | awk 'NR==2{printf "memória disponível %s MB; ", $7}'; uptime | sed 's/.*load average/carga/'; }

case "$ACAO" in
  subir)
    echo ">> $PROJETO: imagem $IMAGEM_ISOLADA; api :$PORTA_API, banco :$PORTA_DB, portal falso :$PORTA_FALSO"
    recursos
    "${C[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
    "${C[@]}" up -d --build --wait
    recursos
    echo ">> interface e API: http://localhost:$PORTA_API · portal falso e /_controle: http://localhost:$PORTA_FALSO"
    ;;
  logs)    "${C[@]}" logs -f coletor ;;
  estado)  "${C[@]}" ps; recursos ;;
  remover)
    "${C[@]}" down --volumes --remove-orphans
    docker image rm "$IMAGEM_ISOLADA" >/dev/null 2>&1 && echo ">> imagem $IMAGEM_ISOLADA removida" || true
    ;;
  *) echo "ação desconhecida: $ACAO (subir|logs|estado|remover)" >&2; exit 2 ;;
esac
