/** Consultas compartilhadas (TanStack Query) e o intervalo da atualização automática. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { buscarSincronizacao, buscarStatus } from "./adaptadores/api.ts";
import { agoraServidor, registrarRelogioServidor } from "./formato.ts";

/** Atualização automática: entre 3 e 5 s, como pede o desafio ("tempo próximo ao real"). */
export const INTERVALO_MS = 4_000;

/** Chave da consulta da sincronização (quem atualiza o cache a partir de outra resposta usa esta). */
export const CHAVE_SINCRONIZACAO = ["sincronizacao"] as const;

export function useSincronizacao() {
  const consulta = useQuery({
    queryKey: CHAVE_SINCRONIZACAO,
    queryFn: buscarSincronizacao,
    refetchInterval: INTERVALO_MS,
  });
  const agora = consulta.data?.agora;
  useEffect(() => {
    if (agora) registrarRelogioServidor(agora);
  }, [agora]);
  return consulta;
}

/** Os totais do filtro acompanham "mostrar ausentes", como a lista. */
export function useStatus(incluirAusentes: boolean) {
  return useQuery({ queryKey: ["status", incluirAusentes], queryFn: () => buscarStatus(incluirAusentes), refetchInterval: INTERVALO_MS });
}

/** Relógio do servidor, em ms, atualizado a cada segundo (para os "há X s" andarem sozinhos). */
export function useAgora(): number {
  const [agora, setAgora] = useState(agoraServidor);
  useEffect(() => {
    const id = setInterval(() => setAgora(agoraServidor()), 1000);
    return () => clearInterval(id);
  }, []);
  return agora;
}
