import { useId, useRef, useState, type KeyboardEvent } from "react";
import { ParametrosListaApi } from "@rotacerta/contratos/api";
import { dataCivilSaoPaulo, formatarData } from "../formato.ts";
import "./filtro-data-hora.css";

const formatoMes = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const formatoDia = new Intl.DateTimeFormat("pt-BR", { dateStyle: "full", timeZone: "UTC" });
const diasDaSemana = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const esquema = ParametrosListaApi.shape.atualizado_desde;

// O calendário usa dias civis. UTC serve só para a aritmética, sem converter o horário escolhido.
const dataUtc = (dia: string) => new Date(`${dia}T00:00:00Z`);
const diaIso = (data: Date) => data.toISOString().slice(0, 10);
const inicioDoMes = (dia: string) => `${dia.slice(0, 7)}-01`;

function somarMeses(data: Date, meses: number): Date {
  const dia = data.getUTCDate();
  data.setUTCDate(1);
  data.setUTCMonth(data.getUTCMonth() + meses + 1, 0);
  data.setUTCDate(Math.min(dia, data.getUTCDate()));
  return data;
}

function lerDia(texto: string): string {
  const partes = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto.trim()) ?? /^(\d{2})(\d{2})(\d{4})$/.exec(texto.trim());
  if (!partes) return "";
  const [, dia, mes, ano] = partes;
  const iso = `${ano}-${mes.padStart(2, "0")}-${dia.padStart(2, "0")}`;
  return esquema.safeParse(`${iso}T00:00`).success ? iso : "";
}

function lerHora(texto: string): string {
  const partes = /^(\d{1,2}):?(\d{2})$/.exec(texto.trim());
  return partes ? `${partes[1].padStart(2, "0")}:${partes[2]}` : "";
}

export function FiltroDataHora({ inicial }: { inicial: string }) {
  const id = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const gatilho = useRef<HTMLButtonElement>(null);
  const campoDia = useRef<HTMLInputElement>(null);
  const campoHora = useRef<HTMLInputElement>(null);
  const hoje = dataCivilSaoPaulo(Date.now());
  const [valor, setValor] = useState(inicial);
  const [data, setData] = useState(() => formatarData(inicial.slice(0, 10) || hoje));
  const [hora, setHora] = useState(() => inicial.slice(11) || "00:00");
  const [diaEmFoco, setDiaEmFoco] = useState(() => inicial.slice(0, 10) || hoje);
  const [erro, setErro] = useState<"data" | "hora" | null>(null);
  const diaSelecionado = lerDia(data);
  const primeiro = dataUtc(inicioDoMes(diaEmFoco));
  const ultimo = new Date(primeiro);
  ultimo.setUTCMonth(primeiro.getUTCMonth() + 1, 0);

  function focar(dia: string) {
    requestAnimationFrame(() => caixa.current?.querySelector<HTMLButtonElement>(`[data-dia="${dia}"]`)?.focus());
  }

  function preparar() {
    const dia = valor.slice(0, 10) || hoje;
    setDiaEmFoco(dia);
    setData(formatarData(dia));
    setHora(valor.slice(11) || "00:00");
    setErro(null);
  }

  function concluir(novoValor: string) {
    setValor(novoValor);
    caixa.current?.hidePopover();
    gatilho.current?.focus();
  }

  function confirmar() {
    if (!diaSelecionado) {
      setErro("data");
      campoDia.current?.focus();
      return;
    }
    const novoValor = `${diaSelecionado}T${lerHora(hora)}`;
    if (!esquema.safeParse(novoValor).success) {
      setErro("hora");
      campoHora.current?.focus();
      return;
    }
    concluir(novoValor);
  }

  function moverDia(evento: KeyboardEvent<HTMLButtonElement>, dia: string) {
    const destino = dataUtc(dia);
    const semana = destino.getUTCDay();
    switch (evento.key) {
      case "ArrowLeft": destino.setUTCDate(destino.getUTCDate() - 1); break;
      case "ArrowRight": destino.setUTCDate(destino.getUTCDate() + 1); break;
      case "ArrowUp": destino.setUTCDate(destino.getUTCDate() - 7); break;
      case "ArrowDown": destino.setUTCDate(destino.getUTCDate() + 7); break;
      case "Home": destino.setUTCDate(destino.getUTCDate() - semana); break;
      case "End": destino.setUTCDate(destino.getUTCDate() + 6 - semana); break;
      case "PageUp": somarMeses(destino, evento.shiftKey ? -12 : -1); break;
      case "PageDown": somarMeses(destino, evento.shiftKey ? 12 : 1); break;
      default: return;
    }
    evento.preventDefault();
    if (destino.getUTCFullYear() < 1 || destino.getUTCFullYear() > 9999) return;
    const iso = diaIso(destino);
    setDiaEmFoco(iso);
    focar(iso);
  }

  if (typeof HTMLElement.prototype.showPopover !== "function") {
    return (
      <label className="campo">
        <span>Atualizadas desde</span>
        <input type="datetime-local" name="desde" defaultValue={inicial} aria-label="Atualizadas desde, no horário de Brasília" />
      </label>
    );
  }

  return (
    <div className="campo filtro-data">
      <span id={`${id}-rotulo`}>Atualizadas desde</span>
      <button
        ref={gatilho}
        className="filtro-data-gatilho"
        type="button"
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-labelledby={`${id}-rotulo ${id}-valor`}
        onClick={preparar}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <rect x="3.5" y="5.5" width="17" height="15" rx="2.5" />
          <path d="M7.5 3.5v4m9-4v4M3.5 10h17M8 14h2m4 0h2m-8 3h2" />
        </svg>
        <span id={`${id}-valor`} data-vazio={!valor}>{valor ? `${formatarData(valor.slice(0, 10))} às ${valor.slice(11)}` : "Data e hora"}</span>
      </button>
      <input type="hidden" name="desde" value={valor} />
      <div
        ref={caixa}
        id={id}
        popover="auto"
        className="filtro-data-painel"
        role="dialog"
        aria-labelledby={`${id}-rotulo`}
        aria-describedby={`${id}-fuso`}
        onToggle={(evento) => { if (evento.newState === "open") focar(diaEmFoco); }}
        onKeyDown={(evento) => {
          if (evento.key === "Enter" && evento.target instanceof HTMLInputElement) {
            evento.preventDefault();
            confirmar();
          }
        }}
      >
        <div className="filtro-data-mes">
          <button
            type="button" aria-label="Mês anterior" disabled={diaIso(primeiro) === "0001-01-01"}
            onClick={() => setDiaEmFoco(diaIso(somarMeses(primeiro, -1)))}
          ><span aria-hidden="true" /></button>
          <strong id={`${id}-mes`} aria-live="polite">{formatoMes.format(primeiro)}</strong>
          <button
            type="button" aria-label="Próximo mês" disabled={diaIso(primeiro) === "9999-12-01"}
            onClick={() => setDiaEmFoco(diaIso(somarMeses(primeiro, 1)))}
          ><span aria-hidden="true" /></button>
        </div>
        <div className="filtro-data-calendario" role="group" aria-labelledby={`${id}-mes`}>
          {diasDaSemana.map((nome) => <span key={nome} className="filtro-data-semana" aria-hidden="true">{nome}</span>)}
          {Array.from({ length: ultimo.getUTCDate() }, (_, indice) => {
            const dia = `${diaIso(primeiro).slice(0, 7)}-${String(indice + 1).padStart(2, "0")}`;
            return (
              <button
                key={dia}
                type="button"
                data-dia={dia}
                aria-label={formatoDia.format(dataUtc(dia))}
                aria-pressed={diaSelecionado === dia}
                aria-current={dia === hoje ? "date" : undefined}
                tabIndex={dia === diaEmFoco ? 0 : -1}
                style={indice === 0 ? { gridColumnStart: primeiro.getUTCDay() + 1 } : undefined}
                onKeyDown={(evento) => moverDia(evento, dia)}
                onClick={() => { setData(formatarData(dia)); setDiaEmFoco(dia); setErro(null); }}
              >
                {indice + 1}
              </button>
            );
          })}
        </div>
        <div className="filtro-data-edicao">
          <label>
            <span>Data</span>
            <input
              ref={campoDia}
              type="text" inputMode="numeric" placeholder="DD/MM/AAAA" maxLength={10}
              value={data} aria-invalid={erro === "data"}
              aria-describedby={erro === "data" ? `${id}-erro` : undefined}
              onChange={(evento) => {
                const texto = evento.target.value;
                setData(texto);
                const dia = lerDia(texto);
                if (dia) setDiaEmFoco(dia);
                setErro(null);
              }}
            />
          </label>
          <label>
            <span>Hora</span>
            <input
              ref={campoHora}
              type="text" inputMode="numeric" placeholder="HH:MM" maxLength={5}
              value={hora} aria-invalid={erro === "hora"}
              aria-describedby={erro === "hora" ? `${id}-erro` : `${id}-fuso`}
              onChange={(evento) => { setHora(evento.target.value); setErro(null); }}
            />
          </label>
        </div>
        {erro && (
          <span id={`${id}-erro`} role="alert" className="filtro-data-erro">
            {erro === "data" ? "Digite uma data válida (DD/MM/AAAA)." : "Digite uma hora entre 00:00 e 23:59."}
          </span>
        )}
        <p id={`${id}-fuso`} className="filtro-data-fuso">Horário de Brasília</p>
        <div className="filtro-data-acoes">
          {valor && <button type="button" onClick={() => concluir("")}>Limpar data</button>}
          <button type="button" className="filtro-data-confirmar" onClick={confirmar}>Confirmar</button>
        </div>
      </div>
    </div>
  );
}
