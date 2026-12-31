"use client";

// Monta uma visualização quando ela se aproxima da tela e a conserva pronta mesmo oculta.
import LimiteErroGrafico from "./limite-erro-grafico";
import { useGraficosVisiveis } from "./visibilidade-graficos";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";

export default function GraficoSobDemanda({
  children,
  espera,
}: {
  children: ReactNode;
  espera: ReactNode;
}) {
  const elemento = useRef<HTMLDivElement>(null);
  const [pronto, setPronto] = useState(false);
  const visivel = useGraficosVisiveis();
  useEffect(() => {
    const alvo = elemento.current;
    if (pronto || !alvo) return;
    let cancelado = false;
    if (typeof IntersectionObserver === "undefined") {
      // Navegadores sem observação continuam exibindo o gráfico após a hidratação.
      queueMicrotask(() => {
        if (!cancelado) setPronto(true);
      });
      return () => {
        cancelado = true;
      };
    }
    const observador = new IntersectionObserver(
      (entradas) => {
        if (!cancelado && entradas.some((entrada) => entrada.isIntersecting)) {
          setPronto(true);
          observador.disconnect();
        }
      },
      { rootMargin: "160px 0px", threshold: 0 },
    );
    observador.observe(alvo);
    return () => {
      cancelado = true;
      observador.disconnect();
    };
  }, [pronto]);

  return (
    <div ref={elemento} data-grafico-sob-demanda={pronto ? "visitado" : "aguardando"}>
      {/* Mantém a falha; o gráfico oculto desmonta para não medir um ancestral sem dimensões. */}
      <LimiteErroGrafico>
        {!visivel ? null : pronto ? <Suspense fallback={espera}>{children}</Suspense> : espera}
      </LimiteErroGrafico>
    </div>
  );
}
