"use client";

// Fallback quando o layout raiz falha. Usa estilos próprios para não depender do CSS.
import { useEffect } from "react";
import Link from "next/link";
import { PAPEIS_CLARO, PAPEIS_ESCURO } from "@/theme/paleta";

function cores(paleta: typeof PAPEIS_CLARO) {
  return `
    --fundo: ${paleta.fundoPagina};
    --superficie: ${paleta.fundoCartao};
    --tinta: ${paleta.naSuperficie};
    --tinta-fraca: ${paleta.naSuperficieVariante};
    --borda: ${paleta.contornoVariante};
    --verde: ${paleta.primaria};
    --verde-texto: ${paleta.naPrimaria};
    --emblema-fundo: ${paleta.secundariaContainer};
    --emblema-texto: ${paleta.naSecundariaContainer};
  `;
}

export default function ErroGlobal({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Falha no layout raiz:", error);
  }, [error]);

  return (
    <html lang="pt-BR">
      <head>
        <title>Algo saiu do esperado · FrequenciApp</title>
        <style>{`
          :root {
            color-scheme: light dark;
            ${cores(PAPEIS_CLARO)}
          }
          @media (prefers-color-scheme: dark) {
            :root { ${cores(PAPEIS_ESCURO)} }
          }
          *, *::before, *::after { box-sizing: border-box; }
          body { background: var(--fundo); color: var(--tinta); }
          .cartao {
            display: grid;
            justify-items: center;
            width: min(100%, 432px);
            gap: 12px;
            padding: 24px;
            background: var(--superficie);
            border: 1px solid var(--borda);
            border-radius: 16px;
          }
          .texto { color: var(--tinta-fraca); }
          .emblema {
            display: flex;
            width: 56px;
            height: 56px;
            align-items: center;
            justify-content: center;
            border-radius: 12px;
            background: var(--emblema-fundo);
            color: var(--emblema-texto);
          }
          .acao {
            margin-top: 8px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 10px 18px;
            min-height: 48px;
            border-radius: 8px;
            border: none;
            background: var(--verde);
            color: var(--verde-texto);
            font-size: 15px;
            font-weight: 600;
            text-decoration: none;
            cursor: pointer;
          }
          .acao:focus-visible { outline: 3px solid var(--verde); outline-offset: 2px; }
          @media (forced-colors: active) {
            .acao { border: 1px solid ButtonText; }
            .acao:focus-visible { outline-color: Highlight; }
          }
          .secundaria {
            background: transparent;
            color: var(--tinta);
            border: 1px solid var(--borda);
          }
        `}</style>
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",

          padding: 24,
          fontFamily: "system-ui, sans-serif",
          textAlign: "center",
        }}
      >
        <main className="cartao">
          <span aria-hidden="true" className="emblema">
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v4M12 16h.01" />
            </svg>
          </span>
          <span
            className="texto"
            style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, fontWeight: 600 }}
          >
            Erro 500
          </span>
          <h1 style={{ margin: 0, fontSize: 22 }}>Algo saiu do esperado</h1>
          <p className="texto" style={{ margin: 0, maxWidth: 420, fontSize: 14, lineHeight: 1.6 }}>
            Não foi possível carregar a aplicação. Tente novamente em instantes.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
            <button type="button" className="acao" onClick={reset}>
              Tentar novamente
            </button>
            <Link href="/" className="acao secundaria">
              Ir para o início
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
