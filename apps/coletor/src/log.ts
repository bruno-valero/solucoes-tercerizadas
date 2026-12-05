/**
 * Log do coletor: uma linha por evento, `AAAA-MM-DD HH:MM:SS [componente] mensagem`.
 * A demo mostra estes logs, então eles precisam ser legíveis sem contexto.
 *
 * Segredos (senha, token, cookie) nunca são passados ao log de propósito. Como segunda
 * barreira, `proteger` registra valores que, se aparecerem numa mensagem por engano, saem
 * como `<REDIGIDO>`; qualquer coisa com cara de JWT também é redigida.
 */

export interface Log {
  (componente: string, mensagem: string): void;
  /** Registra um segredo. `fixo` = vale para sempre (senha); senão, só os últimos rotativos. */
  proteger(segredo: string | null | undefined, fixo?: boolean): void;
}

const MAX_ROTATIVOS = 16;
const JWT = /eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g;

function carimbo(d: Date): string {
  // sv-SE formata como `2026-12-05 10:02:11`, no fuso local do processo.
  return d.toLocaleString("sv-SE", { hour12: false });
}

export function criarLog(saida: (linha: string) => void = (l) => console.log(l)): Log {
  const fixos = new Set<string>();
  const rotativos: string[] = [];
  const log = ((componente: string, mensagem: string) => {
    let texto = mensagem;
    for (const s of [...fixos, ...rotativos]) texto = texto.split(s).join("<REDIGIDO>");
    texto = texto.replace(JWT, "<REDIGIDO>");
    saida(`${carimbo(new Date())} [${componente}] ${texto}`);
  }) as Log;
  log.proteger = (segredo, fixo = false) => {
    if (!segredo) return;
    // A senha configurada é redigida qualquer que seja o tamanho; os rotativos (token, cookie) são longos.
    if (fixo) fixos.add(segredo);
    else if (segredo.length < 4) return;
    else {
      rotativos.push(segredo);
      if (rotativos.length > MAX_ROTATIVOS) rotativos.shift();
    }
  };
  return log;
}

/** Log que só guarda as linhas (testes). */
export function criarLogMemoria(): Log & { linhas: string[] } {
  const linhas: string[] = [];
  const log = criarLog((l) => linhas.push(l)) as Log & { linhas: string[] };
  log.linhas = linhas;
  return log;
}
