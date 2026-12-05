import { useQuery } from "@tanstack/react-query";
import { buscarPainel } from "../adaptadores/api.ts";
import { INTERVALO_MS } from "../consultas.ts";

export function usePainel() {
  return useQuery({ queryKey: ["painel"], queryFn: buscarPainel, refetchInterval: INTERVALO_MS });
}
