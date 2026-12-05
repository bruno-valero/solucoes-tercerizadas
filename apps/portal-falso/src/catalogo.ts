/** Cidades, unidades e nomes que imitam o que aparece nas amostras reais. */

export interface Cidade {
  cidade: string;
  uf: string;
}

/** Unidades de despacho observadas nas amostras. */
export const ORIGENS: readonly Cidade[] = [
  { cidade: "Joinville", uf: "SC" },
  { cidade: "Goiânia", uf: "GO" },
  { cidade: "Curitiba", uf: "PR" },
  { cidade: "Campinas", uf: "SP" },
  { cidade: "Contagem", uf: "MG" },
  { cidade: "Belo Horizonte", uf: "MG" },
  { cidade: "Recife", uf: "PE" },
  { cidade: "Guarulhos", uf: "SP" },
];

/** Cidades de destino: as observadas nas amostras mais algumas para cobrir mais UFs. */
export const DESTINOS: readonly Cidade[] = [
  ...[
    "Piracicaba/SP", "Rio de Janeiro/RJ", "Campina Grande/PB", "Blumenau/SC", "Joinville/SC", "Santos/SP",
    "Brasília/DF", "Anápolis/GO", "Bauru/SP", "Petrópolis/RJ", "Sorocaba/SP", "Curitiba/PR", "Florianópolis/SC",
    "Feira de Santana/BA", "Fortaleza/CE", "Palmas/TO", "Juiz de Fora/MG", "Salvador/BA", "Dourados/MS",
    "São Luís/MA", "Rio Branco/AC", "Vila Velha/ES", "Cuiabá/MT", "Maringá/PR", "Porto Alegre/RS", "Teresina/PI",
    "Rondonópolis/MT", "Manaus/AM", "Chapecó/SC", "João Pessoa/PB", "Belo Horizonte/MG", "Ponta Grossa/PR",
    "Cascavel/PR", "Belém/PA", "Niterói/RJ", "Ribeirão Preto/SP",
    // acrescentadas para cobrir as UFs que o painel real mostra
    "Natal/RN", "Aracaju/SE", "Macapá/AP", "Recife/PE", "Campo Grande/MS", "São Paulo/SP", "Londrina/PR",
    "Uberlândia/MG", "Caxias do Sul/RS", "Goiânia/GO", "Maceió/AL", "Porto Velho/RO", "Boa Vista/RR",
  ].map((s) => {
    const [cidade, uf] = s.split("/") as [string, string];
    return { cidade, uf };
  }),
];

export const TIPOS_NEGOCIO = [
  "Drogaria", "Farmácia", "Supermercado", "Comercial", "Casa", "Mercado", "Materiais de Construção",
  "Atacado", "Magazine", "Distribuidora", "Loja", "Empório",
];

export const SOBRENOMES = [
  "Almeida", "Alves", "Andrade", "Aragão", "Araújo", "Borges", "Caldeira", "Camargo", "Campos", "Carvalho",
  "Cassiano", "Castro", "Cirino", "Costa", "Cunha", "Dias", "Farias", "Fernandes", "Ferreira", "Fogaça",
  "Fonseca", "Freitas", "Gonçalves", "Guerra", "Macedo", "Machado", "Martins", "Moraes", "Mota", "Neves",
  "Nogueira", "Novaes", "Nunes", "Pacheco", "Peixoto", "Pereira", "Pimenta", "Porto", "Ribeiro", "Rios",
  "Rocha", "Sá", "Silva", "Silveira", "Siqueira", "Souza", "Vasconcelos", "Viana", "Vieira",
];

/** Sobrenomes que aparecem com artigo (“Casa da Luz”). */
export const COM_ARTIGO: readonly string[] = ["da Costa", "da Cunha", "da Luz", "da Mota", "das Neves", "da Silva", "do Vale"];

export const SUFIXOS = ["Ltda.", "Ltda.", "Ltda.", "S.A.", "EIRELI", "ME"];
