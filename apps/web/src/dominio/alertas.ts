type TomDoAlerta = "neutro" | "alerta" | "erro";

const ALERTAS = new Map<string, { titulo: string; impacto: string; tom: TomDoAlerta }>([
  ["mudanca_no_portal", {
    titulo: "Mudança técnica no portal",
    impacto: "Uma resposta do portal mudou. Os dados da rota afetada podem estar desatualizados.",
    tom: "erro",
  }],
  ["portal_descontinuacao", {
    titulo: "Descontinuação anunciada pelo portal",
    impacto: "O portal sinalizou que um recurso será descontinuado. Os detalhes mostram o aviso recebido.",
    tom: "alerta",
  }],
  ["carga_incompleta", {
    titulo: "Carga inicial com entregas faltantes",
    impacto: "A carga encontrou menos entregas do que o portal informou. A conferência ainda precisa ser concluída.",
    tom: "alerta",
  }],
  ["sessao", {
    titulo: "Portal não devolveu a sessão esperada",
    impacto: "O coletor não conseguiu confirmar a sessão nessa tentativa de acesso.",
    tom: "alerta",
  }],
  ["formato_inesperado", {
    titulo: "Campo com formato inesperado",
    impacto: "Um campo da entrega veio em um formato diferente do esperado. Veja nos detalhes quais campos foram afetados.",
    tom: "alerta",
  }],
  ["regressao_atualizado_em", {
    titulo: "Data de atualização voltou no tempo",
    impacto: "O detalhe do portal confirmou um horário de atualização anterior ao que estava registrado na base.",
    tom: "alerta",
  }],
  ["historico_reescrito", {
    titulo: "Histórico modificado pelo portal",
    impacto: "O histórico recebido mudou em relação ao que já estava registrado na base.",
    tom: "alerta",
  }],
  ["historico_inicio", {
    titulo: "Início do histórico inesperado",
    impacto: "O primeiro evento não corresponde ao registro esperado da entrega.",
    tom: "alerta",
  }],
  ["historico_ordem", {
    titulo: "Divergência na sequência do histórico",
    impacto: "Há eventos fora da ordem de datas ou o último evento diverge do resumo enviado pelo portal.",
    tom: "alerta",
  }],
]);

export function descreverAlerta(tipo: string) {
  return ALERTAS.get(tipo) ?? {
    titulo: "Alerta do coletor",
    impacto: "Abra os detalhes para consultar o tipo do alerta e a evidência disponível.",
    tom: "neutro" as const,
  };
}
