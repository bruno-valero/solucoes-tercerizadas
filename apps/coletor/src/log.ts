/**
 * Log do coletor: uma linha por evento, `AAAA-MM-DD HH:MM:SS [componente] mensagem`.
 * A demo mostra estes logs, então eles precisam ser legíveis sem contexto.
 *
 * Segredos (senha, token, cookie) nunca são passados ao log de propósito. Como segunda
 * barreira, `proteger` registra valores que, se aparecerem numa mensagem por engano, saem
 * como `<REDIGIDO>`; qualquer coisa com cara de JWT também é redigida.
 *
 * Texto vindo do portal (status, códigos) entra nas mensagens. Uma quebra de linha nele forjaria
 * uma linha falsa no terminal (ex.: `[sessao] login nº 99`), e um ESC mexeria no terminal. Por isso,
 * depois de redigir, os caracteres de controle saem visíveis (`\n`, `\r`, `\u001b`); o tab fica.
 */

export interface Log {
  (componente: string, mensagem: string): void;
  /** Registra um segredo. `fixo` = vale para sempre (senha); senão, só os últimos rotativos. */
  proteger(segredo: string | null | undefined, fixo?: boolean): void;
}

const MAX_ROTATIVOS = 16;
const JWT = /eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g;
// Controles C0 (menos o tab), DEL, controles C1 e os separadores de linha do Unicode.
const CONTROLES = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Caracteres de controle visíveis: uma mensagem é sempre uma linha só. */
export function umaLinha(texto: string): string {
  return texto.replace(CONTROLES, (c) => (c === "\n" ? "\\n" : c === "\r" ? "\\r" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
}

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
    texto = umaLinha(texto.replace(JWT, "<REDIGIDO>"));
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
