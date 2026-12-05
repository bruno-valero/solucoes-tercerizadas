/** Apresentação: faixa no topo de todas as telas quando o portal falhou, mudou ou anunciou uma descontinuação. */
import { useFaixasDoPortal } from "../aplicacao/useFaixasDoPortal.ts";
import { Aviso } from "../componentes.tsx";

export function FaixaDoPortal() {
  const faixas = useFaixasDoPortal();
  if (faixas.length === 0) return null;
  return (
    <div className="faixa-portal">
      {faixas.map((f) => (
        <Aviso key={f.chave} tipo={f.gravidade}>
          <strong>{f.titulo}.</strong> {f.texto}
        </Aviso>
      ))}
    </div>
  );
}
