/** Aplicação: caso de uso "acompanhar os avisos do portal". Junta a consulta com a regra de domínio. */
import { faixasDoPortal, type Faixa } from "../dominio/avisosPortal.ts";
import { useSincronizacao } from "../consultas.ts";
import { formatarHoraMinuto } from "../formato.ts";

/** As faixas de aviso do portal, atualizadas pelo mesmo polling da sincronização. */
export function useFaixasDoPortal(): Faixa[] {
  const { data } = useSincronizacao();
  return faixasDoPortal(data?.avisos_portal ?? [], formatarHoraMinuto);
}
