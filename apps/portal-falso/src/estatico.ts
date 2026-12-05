/** Serve o front-end do portal (`bundle/`), com fallback para `index.html` (SPA). */
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const TIPOS: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function naoEncontrado(res: ServerResponse): void {
  const corpo = JSON.stringify({ erro: "nao_encontrado", mensagem: "Não encontrado." });
  res.writeHead(404, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(corpo) });
  res.end(corpo);
}

async function enviarArquivo(req: IncomingMessage, res: ServerResponse, arquivo: string): Promise<boolean> {
  try {
    if (!(await stat(arquivo)).isFile()) return false;
    const dados = await readFile(arquivo);
    res.writeHead(200, {
      "Content-Type": TIPOS[extname(arquivo)] ?? "application/octet-stream",
      "Content-Length": dados.length,
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : dados);
    return true;
  } catch {
    return false;
  }
}

export async function servirEstatico(
  req: IncomingMessage,
  res: ServerResponse,
  diretorio: string | null,
  caminho: string,
): Promise<void> {
  if (!diretorio || (req.method !== "GET" && req.method !== "HEAD")) return naoEncontrado(res);
  let relativo: string;
  try {
    relativo = normalize(decodeURIComponent(caminho));
  } catch {
    return naoEncontrado(res);
  }
  const arquivo = join(diretorio, relativo);
  const dentro = arquivo === diretorio || arquivo.startsWith(diretorio + sep);
  if (dentro && relativo !== "/" && (await enviarArquivo(req, res, arquivo))) return;
  // Rota da SPA (sem extensão): devolve o index.html e deixa o roteador do front-end decidir.
  if (extname(relativo) === "" && (await enviarArquivo(req, res, join(diretorio, "index.html")))) return;
  naoEncontrado(res);
}
