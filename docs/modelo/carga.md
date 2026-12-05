# Modelo de carga

Números de 04/12, 21:20 (validados):
- 1.756 entregas;
- +27 em ~2 h (o salto de criadas por dia 20 → 138 → 402 era o histórico gerado na criação da conta, não aceleração);
- limite de 40 por janela, com reset de 2 s (era 20 às 19:30: sempre ler dos cabeçalhos);
- `por_pagina` máximo de 50.

| Grandeza | Valor | Conta |
|---|---|---|
| Entregas na demo | ~2,5–3 mil | 1.756 + ~13/h até a demo; dimensionar para o dobro |
| Fase A (lista completa) | ~36–60 páginas | `total ÷ 50` |
| Fase B (históricos) | ~1 detalhe por entrega | o histórico só existe no detalhe |
| Vazão com concorrência 1 | `1 / latência` (a medir na etapa 8; ~3–10 requisições/s se a latência for de 100–300 ms) | uma requisição por vez |
| Teto do limitador | ≤ 50% do limite lido dos cabeçalhos (hoje ≤ 10 requisições/s) | bom cliente |
| Tempo da fase A | ~10–20 s | 60 páginas a ~5 requisições/s |
| Tempo da fase B | **~6–10 min** para 1.756–3.000 entregas a ~5 requisições/s | por isso a fase B é priorizada e o detalhe é buscado sob demanda |
| Incremental em regime | 1 página a cada 5–10 s, mais ~1 detalhe por mudança | ~13 mudanças/h ⇒ carga desprezível |
| Reconciliação completa | ~36–60 páginas | a cada 15–30 min no modo demo |
