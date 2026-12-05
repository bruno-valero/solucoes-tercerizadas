const TRACOS = {
  caixa: "m3.5 7 8.5-4 8.5 4v10L12 21l-8.5-4V7Zm0 0L12 11l8.5-4M12 11v10M8 5l8.5 4",
  destino: "M19 10c0 5-7 10-7 10s-7-5-7-10a7 7 0 1 1 14 0Z M14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  origem: "M3 20h18V9l-9-5-9 5v11Zm5 0v-6h8v6M10 10h4",
  carga: "M5 8h14l2 12H3L5 8Zm10 0V7a3 3 0 1 0-6 0v1",
  historico: "M3 12a9 9 0 1 0 3-6.7L3 8m0-4v4h4m5-1v5l3 2",
  alerta: "M12 3.5 22 20H2L12 3.5ZM12 9.5V14m0 3v.1",
  relogio: "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM12 7v5l3 2",
  check: "m5 12 4 4L19 6",
  transito: "M4 17H2V6h12v11H8m6-8h4l4 4v4h-3m-4 0h-1M8 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm11 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  info: "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM12 10.5v5m0-8v.15",
} as const;

export type NomeIconeDoDetalhe = keyof typeof TRACOS;

export function IconeDoDetalhe({ nome }: { nome: NomeIconeDoDetalhe }) {
  return (
    <svg width="1.15em" height="1.15em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={TRACOS[nome]} />
    </svg>
  );
}
