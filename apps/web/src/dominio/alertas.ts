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
  ["gravacao_recusada", {
    titulo: "Dado recusado pelo banco",
    impacto: "O portal mandou um valor que o banco não aceita (por exemplo, um caractere nulo num texto). Essa entrega ou o histórico dela não foi gravado; os detalhes mostram o erro. O coletor tenta de novo e segue com as outras.",
    tom: "erro",
  }],
  ["regressao_atualizado_em", {
    titulo: "Data de atualização voltou no tempo",
    impacto: "O detalhe do portal confirmou um horário de atualização anterior ao que estava registrado na base.",
    tom: "alerta",
  }],
  ["historico_reescrito", {
    titulo: "Evento sumiu do histórico",
    impacto: "Um evento que já estava registrado não veio mais no histórico do portal. A base passou a seguir o portal; os detalhes mostram o que sumiu.",
    tom: "alerta",
  }],
  ["historico_inicio", {
    titulo: "Início do histórico inesperado",
    impacto: "O primeiro evento não corresponde ao registro esperado da entrega.",
    tom: "alerta",
  }],
  // Regra antiga: a ordem recebida não é mais alerta (o coletor ordena e só registra no log).
  // Fica para os alertas antigos guardados continuarem legíveis; o coletor os resolve na partida.
  ["historico_ordem", {
    titulo: "Sequência do histórico (regra antiga)",
    impacto: "Alerta de uma regra que não existe mais: o coletor passou a ordenar o histórico por data e o resolveu automaticamente.",
    tom: "neutro",
  }],
  ["ausente_no_portal", {
    titulo: "Entrega ausente no portal",
    impacto: "A entrega não apareceu na varredura completa e o detalhe respondeu que ela não existe. A base mantém os dados guardados; a marca some se ela reaparecer.",
    tom: "alerta",
  }],
  ["varredura_suspeita", {
    titulo: "Varredura suspeita: nenhuma ausência marcada",
    impacto: "A varredura deixou de ver entregas demais de uma vez (ou o portal informou zero entregas). Por segurança, nenhuma foi marcada como ausente.",
    tom: "alerta",
  }],
  ["contagem_divergente", {
    titulo: "Contagem diferente do painel do portal",
    impacto: "A contagem por status da base difere do painel do portal com a mesma diferença em duas varreduras seguidas. Os detalhes mostram os status afetados.",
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
