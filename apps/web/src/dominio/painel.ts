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

/** Abaixo desta fração das entregues com histórico avaliado, a média ainda não representa o período. */
export const COBERTURA_MINIMA_TEMPO_MEDIO = 0.9;
const decimalUmaCasa = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const inteiro = new Intl.NumberFormat("pt-BR");
const porcento = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 0 });

/**
 * Como mostrar o tempo médio de entrega (da coleta à entrega, 30 dias). Em **dias**, como o portal
 * ("0,9 dias"). A coleta só existe no histórico, que chega uma entrega por vez, das mais recentes
 * para as mais antigas: no começo da carga a média sai de poucas entregas recentes, de ciclo curto
 * (horas), e engana. Por isso, abaixo da cobertura mínima, mostra quanto já chegou em vez do número.
 */
export function exibicaoTempoMedio(t: { horas: number | null; avaliadas: number; elegiveis: number }): {
  valor: string;
  unidade?: string;
  detalhe: string;
} {
  if (t.elegiveis === 0) return { valor: "—", detalhe: "Nenhuma entrega concluída nos últimos 30 dias." };
  const cobertura = t.avaliadas / t.elegiveis;
  const contagem = `${inteiro.format(t.avaliadas)} de ${inteiro.format(t.elegiveis)} entregas concluídas`;
  if (t.horas === null || cobertura < COBERTURA_MINIMA_TEMPO_MEDIO) {
    return {
      valor: "—",
      unidade: `aguardando históricos (${porcento.format(cobertura)})`,
      detalhe: `${contagem} já têm o histórico com a coleta. A média aparece quando chegar a ${porcento.format(COBERTURA_MINIMA_TEMPO_MEDIO)}: antes disso ela viria só das entregas mais recentes, de ciclo curto.`,
    };
  }
  const dias = t.horas / 24;
  return {
    valor: decimalUmaCasa.format(dias),
    unidade: dias === 1 ? "dia" : "dias",
    detalhe: `Média de ${contagem} com o histórico em dia e a coleta registrada.`,
  };
}
