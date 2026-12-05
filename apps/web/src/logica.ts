/**
 * Regras puras da interface (sem React), separadas para serem testadas com `node --test`:
 * destaque de linhas que mudaram, sincronização da caixa de busca, repetição do pedido de
 * atualização e texto de erro/espera.
 */

// ---------------------------------------------------------------------------
// Destaque de linhas que mudaram
// ---------------------------------------------------------------------------

/** Quanto tempo uma linha que mudou fica destacada. */
export const DESTAQUE_MS = 4_000;

/** Códigos cujo `sincronizado_em` mudou (ou que entraram na página) entre duas consultas da MESMA lista. */
export function codigosQueMudaram(anterior: ReadonlyMap<string, string> | null, atual: ReadonlyMap<string, string>): string[] {
  if (!anterior) return [];
  const mudaram: string[] = [];
  for (const [codigo, sincronizado] of atual) if (anterior.get(codigo) !== sincronizado) mudaram.push(codigo);
  return mudaram;
}

/**
 * Cada código tem o seu próprio prazo (instante em ms em que o destaque acaba). Não há timer que
 * cancele ou refaça remoções: o destaque vale enquanto `agora < prazo`, e prazos vencidos são
 * descartados aqui, a cada registro. Assim uma segunda atualização nunca deixa um destaque preso.
 */
export function registrarDestaques(
  prazos: ReadonlyMap<string, number>,
  codigos: readonly string[],
  agora: number,
  duracaoMs = DESTAQUE_MS,
): Map<string, number> {
  const novo = new Map<string, number>();
  for (const [codigo, prazo] of prazos) if (prazo > agora) novo.set(codigo, prazo);
  for (const codigo of codigos) novo.set(codigo, agora + duracaoMs);
  return novo;
}

export const destaquesAtivos = (prazos: ReadonlyMap<string, number>, agora: number): Set<string> =>
  new Set([...prazos].filter(([, prazo]) => prazo > agora).map(([codigo]) => codigo));

// ---------------------------------------------------------------------------
// Caixa de busca
// ---------------------------------------------------------------------------

/**
 * A caixa só se alinha à URL quando a mudança veio de fora (voltar no histórico, link). Se a URL
 * já tem o que a pessoa digitou (sem os espaços das pontas), mexer na caixa engoliria o espaço final.
 */
export const caixaPrecisaDeSincronizar = (buscaNaUrl: string, textoDaCaixa: string): boolean => buscaNaUrl !== textoDaCaixa.trim();

// ---------------------------------------------------------------------------
// Pedido de atualização ao abrir uma entrega com histórico pendente
// ---------------------------------------------------------------------------

export const MAX_PEDIDOS = 3;

export interface EstadoPedido {
  feitos: number;
  ultimoFalhou: boolean;
  emAndamento: boolean;
}

/**
 * Um pedido ao abrir; se ele falhar, repete no próximo ciclo de polling, no máximo
 * `MAX_PEDIDOS` por abertura. Pedido que deu certo não se repete (o coletor atende pela fila).
 */
export function deveSolicitar(pendente: boolean, e: EstadoPedido): boolean {
  if (!pendente || e.emAndamento) return false;
  if (e.feitos === 0) return true;
  return e.ultimoFalhou && e.feitos < MAX_PEDIDOS;
}

/** Pedido de detalhe de uma entrega na fila (como `GET /api/entregas/:codigo` informa). */
export interface FilaDaEntrega {
  estado: "pendente" | "esgotada";
  tentativas: number;
  proxima_tentativa_em: string;
}

/**
 * Se o portal falhou para esta entrega, o atraso não é do coletor: ele respeita o backoff.
 * Devolve o motivo da espera ("nova tentativa às HH:MM:SS") ou `null` quando não há falha a explicar.
 */
export function explicarEspera(fila: FilaDaEntrega | null, agora: number, formatarHora: (iso: string) => string): string | null {
  if (!fila || fila.tentativas === 0) return null;
  if (fila.estado === "esgotada") {
    return `O portal falhou ${fila.tentativas} vezes para esta entrega e o coletor desistiu por ora.`;
  }
  if (Date.parse(fila.proxima_tentativa_em) <= agora) return null;
  return `Nova tentativa às ${formatarHora(fila.proxima_tentativa_em)} (o portal falhou para esta entrega).`;
}

// ---------------------------------------------------------------------------
// Erros da API
// ---------------------------------------------------------------------------

/** Distingue API fora do ar, banco indisponível (503) e erro do servidor. */
export function descreverErro(status: number | undefined, mensagem: string): string {
  if (status === 0) return "A API está fora do ar ou inacessível.";
  if (status === 503) return "O banco de dados está indisponível.";
  if (status !== undefined && status >= 500) return `Erro no servidor (${status}).`;
  return mensagem;
}
