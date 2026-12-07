# Modelo de carga

Números de 04/12, 21:20 (validados):
- 1.756 entregas;
- +27 em ~2 h (o salto de criadas por dia 20 → 138 → 402 era o histórico gerado na criação da conta, não aceleração);
- limite de 40 (era 20 às 19:30: sempre ler dos cabeçalhos); a cota se recompõe a ~40 por minuto ([medida em 06/12](../plano/portal.md#limite-de-requisições));
- `por_pagina` máximo de 50.

| Grandeza | Valor | Conta |
|---|---|---|
| Entregas na demo | ~2,5–3 mil | 1.756 + ~13/h até a demo; dimensionar para o dobro |
| Fase A (lista completa) | ~36–60 páginas | `total ÷ 50` |
| Fase B (históricos) | ~1 detalhe por entrega | o histórico só existe no detalhe |
| Vazão com concorrência 1 | ~0,67 requisição/s, medida em 06/12: limitada pela recomposição da cota, não pela latência (~20 ms) | estimativa anterior, `1 / latência`, ~3–10/s: errada |
| Teto do limitador | metade da cota ÷ `Reset`, nunca mais que 10 requisições/s; em regime, a recomposição da cota | bom cliente |
| Tempo da fase A | ~1 min, medido (2.201 entregas, 06/12; 2.613 em 1 min 13 s, 07/12) | ~45 páginas, a maior parte com a cota ainda cheia |
| Tempo da fase B | **~83 min**, medido (2.280 históricos, 06/12); ~110 min estimados para as 2.613 de 07/12; a estimativa de 6–10 min partia da vazão errada | por isso a fase B é priorizada e o detalhe é buscado sob demanda |
| Incremental em regime | 1 página a cada ~10 s com a interface ativa e ~30 s sem ela (o dobro com `MODO_COLETOR=repouso`), mais ~1 detalhe por mudança | ~13 mudanças/h ⇒ carga desprezível |
| Reconciliação completa | ~36–60 páginas | a cada 15 min (`demo`) ou 30 min (`repouso`); ~2 min no real |
