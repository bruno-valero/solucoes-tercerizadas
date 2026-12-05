/** Divisões arredondadas em inteiros, com uma faixa de folga acima da primeira marca que cobre o pico. */
export function escalaDeContagens(pico: number) {
  const alvo = Math.max(1, pico / 3);
  const ordem = 10 ** Math.floor(Math.log10(alvo));
  const opcoes = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].map((fator) => Math.ceil(fator * ordem));
  // Passos próximos preservam as mesmas marcas quando o pico ultrapassa ligeiramente uma delas.
  const passo = opcoes.reduce((melhor, opcao) =>
    Math.abs(opcao - alvo) < Math.abs(melhor - alvo) ? opcao : melhor,
  );
  const intervalos = Math.ceil(pico / passo) + 1;
  return {
    topo: intervalos * passo,
    marcas: Array.from({ length: intervalos + 1 }, (_, i) => (intervalos - i) * passo),
  };
}
