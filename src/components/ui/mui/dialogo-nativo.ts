"use client";

// Ciclo de vida de um <dialog> nativo modal: abertura com showModal, Escape,
// transição de entrada e saída e devolução do foco ao ponto de origem.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { obterModalAtivo, registrarModal, retirarModal } from "@/theme/camada-modal";

export interface OpcoesDialogoNativo {
  aberto: boolean;
  /** Pedido de fechamento (Escape, véu ou botão); o estado de quem chama decide. */
  onFechar: () => void;
  /** Chamado depois da saída, quando o diálogo já saiu da camada superior. */
  onFechado?: (porPonteiro: boolean) => void;
  /** Elemento que recebe o foco ao abrir; sem ele, vale o primeiro focável. */
  focoInicial?: (dialogo: HTMLDialogElement) => HTMLElement | null;
  /** Devolve o foco a quem estava focado antes de abrir (padrão: sim). */
  devolverFoco?: boolean;
  /** Duração da saída em milissegundos, quando as animações estão ativas. */
  duracaoSaida?: number;
}

export interface EstadoDialogoNativo {
  ref: RefObject<HTMLDialogElement | null>;
  /** O conteúdo existe no DOM (aberto ou saindo). */
  montado: boolean;
  /** A entrada terminou de ser pedida; serve de gatilho às transições. */
  visivel: boolean;
  animado: boolean;
  aoTeclar: (evento: KeyboardEvent<HTMLElement>) => void;
}

const FOCO_CANDIDATO =
  'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable="true"]';

function controlesNaOrdem(dialogo: HTMLDialogElement, reverso: boolean) {
  const ordem = (alvo: HTMLElement) =>
    alvo.tabIndex > 0 ? alvo.tabIndex : Number.MAX_SAFE_INTEGER;
  const visiveis = Array.from(dialogo.querySelectorAll<HTMLElement>(FOCO_CANDIDATO)).filter(
    (alvo) =>
      (alvo.tabIndex >= 0 || (alvo.isContentEditable && !alvo.hasAttribute("tabindex"))) &&
      alvo.closest("dialog") === dialogo &&
      !alvo.matches(":disabled") &&
      !alvo.closest("[hidden], [inert]") &&
      alvo.getClientRects().length > 0 &&
      getComputedStyle(alvo).visibility === "visible",
  );
  return visiveis
    .filter((alvo) => {
      if (!(alvo instanceof HTMLInputElement) || alvo.type !== "radio" || !alvo.name) return true;
      const grupo = visiveis.filter(
        (item): item is HTMLInputElement =>
          item instanceof HTMLInputElement &&
          item.type === "radio" &&
          item.name === alvo.name &&
          item.form === alvo.form,
      );
      return alvo === (grupo.find((item) => item.checked) ?? grupo.at(reverso ? -1 : 0));
    })
    .sort((a, b) => ordem(a) - ordem(b));
}

/** Abre e fecha um <dialog> modal mantendo a árvore React como fonte de verdade. */
export function useDialogoNativo({
  aberto,
  onFechar,
  onFechado,
  focoInicial,
  devolverFoco = true,
  duracaoSaida = 150,
}: OpcoesDialogoNativo): EstadoDialogoNativo {
  const ref = useRef<HTMLDialogElement | null>(null);
  const { animacoesAtivas } = useAnimacoesDaInterface();
  const [montado, setMontado] = useState(aberto);
  const [visivel, setVisivel] = useState(false);
  const origemRef = useRef<HTMLElement | null>(null);
  // Fechar por ponteiro não deve herdar, na origem, o anel de foco aberto pelo teclado.
  const porPonteiroRef = useRef(false);
  const saindoRef = useRef(false);
  const onFecharRef = useRef(onFechar);
  const onFechadoRef = useRef(onFechado);
  const focoInicialRef = useRef(focoInicial);
  const devolverFocoRef = useRef(devolverFoco);

  useLayoutEffect(() => {
    onFecharRef.current = onFechar;
    onFechadoRef.current = onFechado;
    focoInicialRef.current = focoInicial;
    devolverFocoRef.current = devolverFoco;
  });

  // Desmontar com o diálogo aberto ou saindo também devolve o foco à origem, como no fechamento.
  // A origem fica guardada: o modo estrito desmonta e remonta os efeitos com o diálogo aberto.
  useLayoutEffect(
    () => () => {
      const origem = origemRef.current;
      if (!origem || !devolverFocoRef.current) return;
      queueMicrotask(() => {
        const ativo = document.activeElement;
        if (origem.isConnected && (!ativo || ativo === document.body)) {
          origem.focus({ preventScroll: true });
        }
      });
    },
    [],
  );

  if (aberto && !montado) setMontado(true);
  if (!aberto && visivel) setVisivel(false);

  useLayoutEffect(() => {
    const dialogo = ref.current;
    if (!dialogo || !montado) return;
    function aoCancelar(evento: Event) {
      evento.preventDefault();
      onFecharRef.current();
    }
    const aoApontar = () => {
      porPonteiroRef.current = true;
    };
    const aoTeclarNoDialogo = () => {
      porPonteiroRef.current = false;
    };
    dialogo.addEventListener("cancel", aoCancelar);
    dialogo.addEventListener("pointerdown", aoApontar, true);
    dialogo.addEventListener("keydown", aoTeclarNoDialogo, true);
    return () => {
      dialogo.removeEventListener("cancel", aoCancelar);
      dialogo.removeEventListener("pointerdown", aoApontar, true);
      dialogo.removeEventListener("keydown", aoTeclarNoDialogo, true);
      retirarModal(dialogo);
    };
  }, [montado]);

  useLayoutEffect(() => {
    const dialogo = ref.current;
    if (!dialogo || !montado) return;
    if (aberto) {
      const abriu = !dialogo.open;
      if (abriu) {
        origemRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        porPonteiroRef.current = false;
        dialogo.showModal();
      }
      // Reaberta durante a saída, a janela pode trazer outra decisão: o foco recomeça.
      if (abriu || saindoRef.current) {
        focoInicialRef.current?.(dialogo)?.focus({ preventScroll: true });
      }
      saindoRef.current = false;
      registrarModal(dialogo);
      let quadro = requestAnimationFrame(() => {
        quadro = requestAnimationFrame(() => setVisivel(true));
      });
      return () => cancelAnimationFrame(quadro);
    }
    saindoRef.current = true;
    const terminar = () => {
      saindoRef.current = false;
      const focoDentro = dialogo.contains(document.activeElement);
      // O Chromium repassa o :focus-visible do elemento ativo ao foco programático seguinte.
      if (focoDentro && porPonteiroRef.current && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (dialogo.open) dialogo.close();
      retirarModal(dialogo);
      setMontado(false);
      const origem = origemRef.current;
      origemRef.current = null;
      if (
        devolverFoco &&
        origem?.isConnected &&
        (focoDentro || document.activeElement === document.body)
      ) {
        origem.focus({ preventScroll: true });
      }
      onFechadoRef.current?.(porPonteiroRef.current);
    };
    if (!animacoesAtivas) {
      terminar();
      return;
    }
    const espera = window.setTimeout(terminar, duracaoSaida);
    return () => window.clearTimeout(espera);
  }, [aberto, montado, animacoesAtivas, devolverFoco, duracaoSaida]);

  // A camada nativa torna o fundo inerte, mas o Tab ainda pode ir para a barra do navegador.
  // Intervém só nas pontas da sequência do modal ativo, depois dos controles e menus internos.
  function aoTeclar(evento: KeyboardEvent<HTMLElement>) {
    const dialogo = ref.current;
    if (
      !dialogo ||
      obterModalAtivo() !== dialogo ||
      !dialogo.open ||
      evento.key !== "Tab" ||
      evento.defaultPrevented ||
      evento.altKey ||
      evento.ctrlKey ||
      evento.metaKey ||
      !(evento.target instanceof Node) ||
      !dialogo.contains(evento.target)
    )
      return;
    const ativo = dialogo.ownerDocument.activeElement;
    if (!ativo || !dialogo.contains(ativo)) return;
    const alvos = controlesNaOrdem(dialogo, evento.shiftKey);
    const primeiro = alvos[0];
    const ultimo = alvos.at(-1);
    const limite = evento.shiftKey ? primeiro : ultimo;
    if (limite && ativo !== limite && ativo !== dialogo) {
      if (alvos.some((alvo) => alvo === ativo)) return;
      const vizinho = evento.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
      if (!(limite.compareDocumentPosition(ativo) & vizinho)) return;
    }
    evento.preventDefault();
    (evento.shiftKey ? ultimo : primeiro)?.focus();
  }

  return {
    ref,
    montado,
    visivel: aberto && (!animacoesAtivas || visivel),
    animado: animacoesAtivas,
    aoTeclar,
  };
}
