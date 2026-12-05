/** Utilitários dos testes: subir o portal falso, chamar a API como o coletor chamaria e conferir invariantes. */
import { after } from "node:test";
import { CLIENTE_PORTAL, STATUS_FINAIS } from "@rotacerta/contratos";
import { criarPortalFalso, type OpcoesPortalFalso, type PortalFalso } from "../src/index.ts";
import { STATUS_POR_TIPO } from "../src/index.ts";

export interface Resp<T = any> {
  status: number;
  headers: Headers;
  /** Corpo já interpretado como JSON, ou o texto cru se não for JSON. */
  corpo: T;
  texto: string;
  /** Valor do cookie `rc_rt` definido nesta resposta, se houver. */
  cookie: string | undefined;
}

export interface Pedido {
  corpo?: unknown;
  token?: string;
  cookie?: string;
  /** Substitui o cabeçalho de cliente. `null` = não enviar. */
  cliente?: string | null;
  cabecalhos?: Record<string, string>;
}

export interface Cliente {
  portal: PortalFalso;
  pedir(metodo: string, caminho: string, p?: Pedido): Promise<Resp>;
  get(caminho: string, token: string, p?: Pedido): Promise<Resp>;
  /** Faz login com as credenciais padrão e devolve token e cookie. */
  entrar(): Promise<{ token: string; cookie: string }>;
}

/**
 * O tempo do protocolo (token, cookie, janela do limite, duração das falhas) só anda com
 * `controle.avancar`. Os testes que vencem token, cookie ou janela sem esperar usam isto; o padrão
 * do portal é o protocolo em tempo real (relógio híbrido).
 */
export const PROTOCOLO_MANUAL = { relogio: { protocolo: "manual" } } as const satisfies OpcoesPortalFalso;

/** Sobe um portal falso pequeno e determinístico; fecha ao fim do arquivo de teste. */
export async function subir(opcoes: OpcoesPortalFalso = {}): Promise<Cliente> {
  const portal = await criarPortalFalso({
    totalGeradas: 300,
    limiteRequisicoes: { max: 100_000, janelaMs: 2000 },
    limiteLogin: { max: 100_000, janelaMs: 300_000 },
    ...opcoes,
  });
  after(() => portal.fechar());
  const pedir: Cliente["pedir"] = async (metodo, caminho, p = {}) => {
    const cabecalhos: Record<string, string> = { Accept: "application/json", ...p.cabecalhos };
    if (p.cliente !== null) cabecalhos["X-RC-Client"] = p.cliente ?? CLIENTE_PORTAL;
    if (p.token) cabecalhos.Authorization = `Bearer ${p.token}`;
    if (p.cookie) cabecalhos.Cookie = `rc_rt=${p.cookie}`;
    if (p.corpo !== undefined) cabecalhos["Content-Type"] = "application/json";
    const r = await fetch(portal.url + caminho, {
      method: metodo,
      headers: cabecalhos,
      ...(p.corpo !== undefined ? { body: JSON.stringify(p.corpo) } : {}),
    });
    const texto = await r.text();
    let corpo: unknown = texto;
    try {
      corpo = JSON.parse(texto);
    } catch {
      /* não é JSON */
    }
    const setCookie = r.headers.getSetCookie().find((c) => c.startsWith("rc_rt="));
    return { status: r.status, headers: r.headers, corpo, texto, cookie: setCookie?.split(";")[0]?.slice("rc_rt=".length) };
  };
  return {
    portal,
    pedir,
    get: (caminho, token, p) => pedir("GET", caminho, { ...p, token }),
    async entrar() {
      const r = await pedir("POST", "/api/_/auth/sessao", { corpo: { login: "demo", senha: "demo123" } });
      if (r.status !== 200 || !r.cookie) throw new Error(`login falhou: ${r.status} ${r.texto}`);
      return { token: r.corpo.access_token, cookie: r.cookie };
    },
  };
}

/** Quebra das invariantes de docs/modelo/invariantes.md (I1, I3 a I7) para uma entrega no formato do detalhe. */
export function violacoes(e: any): string[] {
  const v: string[] = [];
  const oc: any[] = e.ocorrencias;
  const ms = (s: string) => Date.parse(s);
  if (oc.length === 0) return ["sem ocorrências"];
  for (let i = 1; i < oc.length; i++) if (ms(oc[i].ocorrido_em) < ms(oc[i - 1].ocorrido_em)) v.push("I3: fora de ordem cronológica");
  if (JSON.stringify(oc[oc.length - 1]) !== JSON.stringify(e.ultima_ocorrencia)) v.push("I3: última ocorrência difere");
  const ultima = oc[oc.length - 1];
  if (e.atualizado_em !== ultima.ocorrido_em) v.push("I4: atualizado_em difere da última ocorrência");
  if (STATUS_POR_TIPO[ultima.tipo] !== e.status) v.push(`I5: status ${e.status} não segue ${ultima.tipo}`);
  const realizada = oc.find((o) => o.tipo === "entrega_realizada");
  if (e.status === "entregue") {
    if (!realizada || e.entregue_em !== realizada.ocorrido_em) v.push("I6: entregue_em não coincide com entrega_realizada");
  } else if (e.entregue_em !== null) v.push("I6: entregue_em fora do status entregue");
  if (oc[0].tipo !== "entrega_registrada" || oc[0].ocorrido_em !== e.criado_em) v.push("I7: primeira ocorrência incorreta");
  if (oc.some((o) => o.tipo === "entrega_realizada") !== (e.status === "entregue")) v.push("I6: entrega_realizada x status");
  return v;
}

export const ehFinal = (status: string) => (STATUS_FINAIS as readonly string[]).includes(status);

/** Diferença em segundos entre dois instantes ISO. */
export const segundosEntre = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 1000;
