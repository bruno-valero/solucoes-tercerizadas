# RotaCerta Sync

Aplicação local que sincroniza as entregas de uma empresa a partir do **portal do embarcador da RotaCerta Logística**, guarda numa base própria e as mostra numa interface web, mantendo tudo atualizado em tempo próximo ao real.

O portal **não tem API pública nem documentação**: descobrir como ele funciona faz parte do desafio. O enunciado completo está em [`desafio.md`](desafio.md).

> **Status:** em construção. A fase de investigação e planejamento terminou. A construção segue a sequência de [etapas](docs/plano/etapas.md) do plano. Este README é um documento vivo e cresce a cada etapa concluída.

## Documentação

| Documento | O que é |
|---|---|
| [`desafio.md`](desafio.md) | O manual do candidato (transcrição fiel do PDF): o que construir, o que entregar, como será avaliado |
| [`docs/plano/`](docs/plano/README.md) | **O plano**, dividido por assunto: o que sabemos do portal, as decisões técnicas com o porquê de cada uma (arquitetura, sincronização, dados, interface) e a sequência de etapas. Passou por revisões críticas independentes de três modelos |
| [`docs/modelo/`](docs/modelo/README.md) | **O modelo formal:** máquina de estados da entrega, grafo de rotas, invariantes (sincronização × domínio), princípio de paginação, modelo de carga e **registro de incertezas** |
| [`docs/jornada.md`](docs/jornada.md) | **O diário:** como o raciocínio evoluiu e como foi a interação entre o candidato e a IA. Registra o que foi pedido, o que a IA errou, como os erros foram percebidos e o que cada revisão encontrou |
| `docs/plans/` *(se necessário)* | Planos específicos de uma etapa, quando ela precisar, formando uma linha do tempo dos planejamentos |

Cada pasta de `docs/` tem um `README.md` com o índice e "leia quando": quem procura uma decisão abre só o arquivo do assunto.

## Como o funcionamento do portal foi descoberto

1. **Navegação como usuário e leitura do HTML.** O código-fonte da página é quase vazio (`<div id="root">`): é uma aplicação React, e todo o comportamento está num único bundle JavaScript.
2. **Análise estática do bundle, sem tráfego.** O bundle foi salvo localmente ([`bundle/`](bundle/)). Lendo o bundle, descobrimos:
   - as rotas de página;
   - as chamadas à API que cada página faz, com parâmetros e frequência;
   - o fluxo de autenticação (JWT de ~3–4 min renovado por cookie de 8 h);
   - os códigos de erro;
   - os status de entrega e seus rótulos;
   - os filtros, incluindo `atualizado_desde`, que permite buscar só o que mudou.
3. **Poucas requisições reais, espaçadas.** Foram feitas apenas para o que o bundle não revela:
   - os tipos de ocorrência, que só aparecem nos dados;
   - os cabeçalhos de limite (`X-RateLimit-*`);
   - o formato exato das respostas.

   As respostas estão em [`amostras-api/`](amostras-api/), com tokens e links sensíveis redigidos.
4. **Tipagem e validação.** Schemas Zod de todas as rotas ([`packages/contratos`](packages/contratos/src/portal.ts)). Cada campo está marcado como *observado* (visto em resposta real) ou *inferido* (deduzido do bundle). Os schemas são validados contra todas as amostras.
5. **Lote de validação.** 18 requisições somente leitura responderam às dúvidas que travavam o desenho do coletor: o `X-RC-Client` é obrigatório, a renovação troca o cookie, `por_pagina` é recortado para 50, `atualizado_desde` é inclusivo, as ordens decrescentes funcionam, um segundo login não derruba o primeiro, e **o limite mudou de 20 para 40 requisições por janela** durante a semana. Veja o [relatório](amostras-api/validacao/README.md).
6. **O que ainda não se sabe** fica no [registro de incertezas](docs/modelo/incertezas.md), com o tratamento de cada item.

Os detalhes, incluindo os erros e as correções pelo caminho, estão no [diário](docs/jornada.md).

## Estrutura do repositório

```
desafio.md               enunciado do desafio
docs/                    plano, diário e modelo formal
bundle/                  cópia do front-end do portal (servível localmente)
amostras-api/            respostas reais da API, com segredos redigidos
packages/contratos/      schemas Zod da API do portal e hash da reconciliação
packages/banco/          schema SQL (migrações) e migrador
apps/portal-falso/       simulador do portal com falhas injetáveis (contingência e testes)
apps/                    (em construção) coletor, API e interface
```

## Comandos disponíveis hoje

Requisitos: Node 24+ e pnpm 10+.

```bash
pnpm install
pnpm typecheck              # checagem de tipos em todos os pacotes
pnpm verificar-amostras     # valida cada resposta real contra os schemas Zod

# ver o front-end original do portal, offline (a API não responde: nada chega ao portal real)
cd bundle && python3 -m http.server 8080   # abrir http://localhost:8080
```

Com Docker (o coletor ainda não sincroniza; o esqueleto sobe banco, migração, API e coletor):

```bash
make ajuda        # lista os alvos
make local        # exige RC_LOGIN e RC_SENHA no .env (senha com caracteres especiais: aspas simples)
make falso        # contingência: tudo do zero contra o portal falso, em projeto e base separados
make testar       # typecheck, amostras e testes
```

As instruções completas para subir a aplicação do zero entram aqui quando o coletor estiver pronto.
