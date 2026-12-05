import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./tooltip.css";

interface TooltipProps {
  conteudo: ReactNode;
  alinhamento?: "inicio" | "centro" | "fim";
  posicao?: "abaixo" | "acima";
  rotulo: string;
  children?: ReactNode;
  classe?: string;
  tabIndex?: number;
  seletorHover?: string;
  onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onFocus?: () => void;
  onAcionar?: () => void;
}

type Ponto = { x: number; y: number };
type Origem = "ponteiro" | "ancora";

// Um novo balão assume o foco visual, inclusive ao trocar do teclado para o mouse.
let ativo: { id: string; ocultar: () => void } | null = null;

const MARGEM = 8;
const DISTANCIA_MOUSE = 14;
const DISTANCIA_CONTROLE = 6;

export function Tooltip({
  conteudo, alinhamento = "centro", posicao = "abaixo", rotulo, children,
  classe, tabIndex, seletorHover, onKeyDown, onFocus, onAcionar,
}: TooltipProps) {
  const id = useId();
  const ancora = useRef<HTMLButtonElement>(null);
  const caixa = useRef<HTMLSpanElement>(null);
  const ponteiro = useRef<Ponto | null>(null);
  const mover = useRef<(() => void) | null>(null);
  const tocado = useRef(false);
  const origemAtual = useRef<Origem | null>(null);
  const [modo, abrir] = useState<Origem | null>(null);
  const aberto = modo !== null;

  const ocultar = useCallback(() => {
    if (ativo?.id === id) ativo = null;
    origemAtual.current = null;
    abrir(null);
  }, [id]);

  const mostrar = useCallback((origem: Origem) => {
    if (ativo?.id !== id) {
      ativo?.ocultar();
      ativo = { id, ocultar };
    }
    origemAtual.current = origem;
    abrir(origem);
  }, [id, ocultar]);

  useEffect(() => () => {
    if (ativo?.id === id) ativo = null;
  }, [id]);

  useEffect(() => {
    const gatilho = ancora.current;
    const alvo = (seletorHover && gatilho?.closest(seletorHover)) || gatilho;
    if (!alvo) return;
    function acompanhar(evento: Event) {
      if (!(evento instanceof PointerEvent) || evento.pointerType !== "mouse") return;
      ponteiro.current = { x: evento.clientX, y: evento.clientY };
      if (evento.type === "pointerenter") mostrar("ponteiro");
      else mover.current?.();
    }
    function sair(evento: Event) {
      if (!(evento instanceof PointerEvent) || evento.pointerType !== "mouse") return;
      ponteiro.current = null;
      if (origemAtual.current === "ponteiro") ocultar();
    }
    alvo.addEventListener("pointerenter", acompanhar);
    alvo.addEventListener("pointermove", acompanhar);
    alvo.addEventListener("pointerleave", sair);
    return () => {
      alvo.removeEventListener("pointerenter", acompanhar);
      alvo.removeEventListener("pointermove", acompanhar);
      alvo.removeEventListener("pointerleave", sair);
    };
  }, [seletorHover, mostrar, ocultar]);

  useEffect(() => {
    if (!aberto) return;
    function tecla(evento: KeyboardEvent) {
      if (evento.key === "Escape") ocultar();
    }
    function fora(evento: PointerEvent) {
      if (evento.target instanceof Node && !ancora.current?.contains(evento.target)) ocultar();
    }
    window.addEventListener("keydown", tecla);
    window.addEventListener("pointerdown", fora);
    return () => {
      window.removeEventListener("keydown", tecla);
      window.removeEventListener("pointerdown", fora);
    };
  }, [aberto, ocultar]);

  useLayoutEffect(() => {
    const gatilho = ancora.current;
    const balao = caixa.current;
    if (!modo || !gatilho || !balao) return;

    // Mede quando a caixa muda de tamanho, sem reconsultar o layout a cada movimento.
    let largura = balao.offsetWidth;
    let altura = balao.offsetHeight;
    const posicionar = () => {
      const mouse = modo === "ponteiro" ? ponteiro.current : null;
      const direita = document.documentElement.clientWidth - MARGEM;
      const base = document.documentElement.clientHeight - MARGEM;
      let x: number;
      let y: number;
      if (mouse) {
        x = mouse.x + DISTANCIA_MOUSE;
        y = mouse.y + DISTANCIA_MOUSE;
        if (x + largura > direita) x = mouse.x - largura - DISTANCIA_MOUSE;
        if (y + altura > base) y = mouse.y - altura - DISTANCIA_MOUSE;
      } else {
        const rect = gatilho.getBoundingClientRect();
        if (alinhamento === "inicio") x = rect.left;
        else if (alinhamento === "fim") x = rect.right - largura;
        else x = (rect.left + rect.right - largura) / 2;
        const cabeAcima = rect.top - altura - DISTANCIA_CONTROLE >= MARGEM;
        const cabeAbaixo = rect.bottom + altura + DISTANCIA_CONTROLE <= base;
        const acima = cabeAcima && (posicao === "acima" || !cabeAbaixo);
        y = acima ? rect.top - altura - DISTANCIA_CONTROLE : rect.bottom + DISTANCIA_CONTROLE;
      }
      x = Math.max(MARGEM, Math.min(x, direita - largura));
      y = Math.max(MARGEM, Math.min(y, base - altura));
      balao.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };
    const atualizarMedidas = () => {
      largura = balao.offsetWidth;
      altura = balao.offsetHeight;
      posicionar();
    };
    if (modo === "ponteiro") mover.current = posicionar;
    posicionar();
    const observador = new ResizeObserver(atualizarMedidas);
    observador.observe(balao);
    window.addEventListener("resize", atualizarMedidas);
    window.addEventListener("scroll", ocultar, true);
    return () => {
      mover.current = null;
      observador.disconnect();
      window.removeEventListener("resize", atualizarMedidas);
      window.removeEventListener("scroll", ocultar, true);
    };
  }, [modo, alinhamento, posicao, ocultar]);

  return (
    <span className="tooltip" data-aberto={aberto}>
      <button
        ref={ancora}
        type="button"
        className={classe}
        tabIndex={tabIndex}
        aria-label={rotulo}
        aria-describedby={id}
        onPointerDown={(evento) => { tocado.current = evento.pointerType !== "mouse"; }}
        onFocus={(evento) => {
          onFocus?.();
          if (evento.currentTarget.matches(":focus-visible") && !tocado.current) mostrar("ancora");
        }}
        onBlur={() => {
          tocado.current = false;
          if (origemAtual.current === "ancora") ocultar();
        }}
        onClick={(evento) => {
          if (onAcionar) {
            ocultar();
            onAcionar();
            return;
          }
          if (tocado.current) {
            if (origemAtual.current === "ancora") ocultar();
            else mostrar("ancora");
          } else {
            mostrar(evento.detail === 0 || !ponteiro.current ? "ancora" : "ponteiro");
          }
          tocado.current = false;
        }}
        onKeyDown={onKeyDown}
      >
        {children}
      </button>
      {createPortal(
        <span ref={caixa} id={id} role="tooltip" hidden={!aberto} className="tooltip-posicao">
          <span className="tooltip-conteudo">{conteudo}</span>
        </span>,
        document.body,
      )}
    </span>
  );
}
