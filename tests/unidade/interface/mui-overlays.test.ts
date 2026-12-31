// Overlays da Fase 2.4: diálogo, confirmação, popover, abas e acordeão,
// com foco, vínculos ARIA e guardrails de composição.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { tema } from "@/theme/tema";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { Abas, type AbasProps } from "@/components/ui/mui/abas";
import { Acordeao } from "@/components/ui/mui/acordeao";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { Popover, POSICOES_POPOVER } from "@/components/ui/mui/popover";
import { MenuAcoesLinha } from "@/components/ui/mui/menu-acoes-linha";

const DIRETORIO_OVERLAYS = fileURLToPath(
  new URL("../../../src/components/ui/mui/", import.meta.url),
);

const ARQUIVOS = [
  "dialogo.tsx",
  "dialogo-confirmacao.tsx",
  "popover.tsx",
  "abas.tsx",
  "acordeao.tsx",
] as const;

function criar<P extends object>(
  componente: (props: P) => ReactNode,
  props: Omit<NoInfer<P>, "children">,
  ...filhos: ReactNode[]
): ReactNode {
  // Os filhos vão como argumentos, como exige a regra do React no repositório.
  return createElement(componente, props as P, ...filhos);
}

function renderizar(elemento: ReactNode): string {
  return renderToStaticMarkup(createElement(ThemeProvider, { theme: tema }, elemento));
}

function fonte(nome: string): string {
  return readFileSync(path.join(DIRETORIO_OVERLAYS, nome), "utf8");
}

function extrairAtributo(html: string, atributo: string): string {
  const valor = html.match(new RegExp(`${atributo}="([^"]+)"`))?.[1];
  if (!valor) throw new Error(`Atributo ${atributo} ausente`);
  return valor;
}

type ValorAbaTeste = "resumo" | "historico";

function renderizarAbas(props: AbasProps<ValorAbaTeste>): string {
  return renderizar(createElement(Abas<ValorAbaTeste>, props));
}

describe("diálogo", () => {
  it("permanece fechado sem montar o conteúdo", () => {
    const html = renderizar(
      criar(
        Dialogo,
        { aberto: false, onFechar: () => {}, titulo: "Editar turma" },
        createElement("p", null, "Formulário"),
      ),
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("Formulário");
  });

  it("vincula título e descrição à superfície nativa sem abrir no servidor", () => {
    const html = renderizar(
      criar(
        Dialogo,
        {
          aberto: true,
          onFechar: () => {},
          titulo: "Editar turma",
          descricao: "Escolha a turma",
        },
        createElement("p", null, "Formulário"),
      ),
    );
    const tag = html.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag).not.toMatch(/\sopen(?:[=\s>])/);
    expect(tag).not.toContain('role="dialog"');
    expect(html).toContain(`id="${extrairAtributo(tag, "aria-labelledby")}"`);
    expect(html).toContain(`id="${extrairAtributo(tag, "aria-describedby")}"`);
    expect(html).toContain('aria-label="Fechar"');
  });

  it("aplica as medidas do sistema ao diálogo", () => {
    const html = renderizar(
      criar(
        Dialogo,
        {
          aberto: true,
          onFechar: () => {},
          titulo: "Editar turma",
        },
        createElement("p", null, "Formulário"),
      ),
    );
    expect(TOKENS_LAYOUT.dialogo).toEqual({ larguraMaxima: 560, padding: 20, raio: 24 });
    expect(html).toContain("max-width:560px");
    expect(html).toContain("padding:16px 16px 8px 20px");
    expect(html).toContain("border-radius:24px");
  });
});

describe("diálogo de confirmação", () => {
  it("permanece fechado sem montar o conteúdo", () => {
    const html = renderizar(
      criar(DialogoConfirmacao, {
        aberto: false,
        titulo: "Excluir turma",
        onConfirmar: () => {},
        onCancelar: () => {},
      }),
    );
    expect(html).not.toContain('role="alertdialog"');
    expect(html).not.toContain("Excluir turma");
  });

  it("preserva o papel de alerta e desativa as duas ações durante a operação", () => {
    const html = renderizar(
      criar(DialogoConfirmacao, {
        aberto: true,
        titulo: "Excluir turma",
        descricao: "Revise antes de confirmar",
        onConfirmar: () => {},
        onCancelar: () => {},
        ocupado: true,
        destrutivo: true,
      }),
    );
    const tag = html.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(tag).toContain('role="alertdialog"');
    expect(tag).toContain('aria-busy="true"');
    expect(tag).toContain('closedby="none"');
    expect(html).toContain(`id="${extrairAtributo(tag, "aria-labelledby")}"`);
    expect(html).toContain(`id="${extrairAtributo(tag, "aria-describedby")}"`);
    expect(html.match(/<button\b[^>]*\sdisabled(?:="")?/g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="Fechar"');
  });
});

describe("popover", () => {
  it("permanece fechado sem montar o conteúdo", () => {
    const html = renderizar(
      criar(
        Popover,
        { aberto: false, ancora: null, onFechar: () => {} },
        createElement("p", null, "Conteúdo"),
      ),
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("Conteúdo");
  });

  it("mapeia as seis posições para âncora e transformação", () => {
    expect(Object.keys(POSICOES_POPOVER)).toHaveLength(6);
    expect(POSICOES_POPOVER["inferior-inicio"]).toEqual({
      anchorOrigin: { vertical: "bottom", horizontal: "left" },
      transformOrigin: { vertical: "top", horizontal: "left" },
    });
    expect(POSICOES_POPOVER["superior-fim"]).toEqual({
      anchorOrigin: { vertical: "top", horizontal: "right" },
      transformOrigin: { vertical: "bottom", horizontal: "right" },
    });
  });

  it("não abre diálogo quando a âncora não está disponível", () => {
    const html = renderizar(
      criar(
        Popover,
        {
          aberto: true,
          ancora: null,
          onFechar: () => {},
          rotuloAcessivel: "Filtros",
        },
        createElement("p", null, "Opções"),
      ),
    );
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("Opções");
  });
});

describe("menu de ações de linha", () => {
  it("expõe um botão que anuncia o menu, sem renderizar as opções quando fechado", () => {
    const html = renderizar(
      criar(MenuAcoesLinha, {
        rotulo: "Ações de Dora Teste",
        itens: [{ chave: "editar", rotulo: "Editar", executar: () => {} }],
      }),
    );
    expect(html).toContain('aria-label="Ações de Dora Teste"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="menuitem"');
  });
});

describe("abas", () => {
  const itens = [
    {
      valor: "resumo",
      rotulo: "Resumo",
      conteudo: createElement("p", null, "Painel de resumo"),
    },
    {
      valor: "historico",
      rotulo: "Histórico",
      conteudo: createElement("p", null, "Painel de histórico"),
    },
  ] as const;

  it("renderiza tablist, aba ativa e apenas o painel visitado", () => {
    const html = renderizarAbas({
      itens,
      ativo: "resumo",
      onChange: () => {},
      rotuloAcessivel: "Seções do relatório",
      dataPager: "relatorios",
    });
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Seções do relatório"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain("Painel de resumo");
    expect(html).not.toContain("Painel de histórico");
    expect(html).toContain('data-pager="relatorios"');
    expect(html).toContain("MuiButtonBase-root");
  });

  it("expõe o nome completo quando o rótulo curto aparece no celular", () => {
    const html = renderizarAbas({
      itens: [
        {
          valor: "resumo",
          rotulo: "Saídas e Entradas",
          rotuloCurto: "Mov.",
          conteudo: "Painel de movimentações",
        },
      ],
      ativo: "resumo",
      onChange: () => {},
      rotuloAcessivel: "Seções do relatório",
    });
    expect(html).toContain('aria-label="Saídas e Entradas"');
    expect(html).toContain("Mov.");
  });

  it("liga cada aba ao seu painel e usa o painel visitado como foco", () => {
    const html = renderizarAbas({
      itens,
      ativo: "resumo",
      onChange: () => {},
      rotuloAcessivel: "Seções do relatório",
    });
    for (const { valor } of itens) {
      const aba = html.match(new RegExp(`<button[^>]* id="aba-${valor}"[^>]*>`))?.[0];
      expect(aba).toContain('role="tab"');
      expect(aba).toContain(`aria-controls="painel-${valor}"`);
    }
    const painel = html.match(/<div[^>]* id="painel-resumo"[^>]*>/)?.[0];
    expect(painel).toContain('role="tabpanel"');
    expect(painel).toContain('aria-labelledby="aba-resumo"');
    expect(painel).toContain('tabindex="0"');
    expect(painel).toContain('aria-hidden="false"');
  });

  it("omite data-pager quando não informado e usa variante padrão", () => {
    const html = renderizarAbas({
      itens,
      ativo: "resumo",
      onChange: () => {},
      rotuloAcessivel: "Seções",
    });
    expect(html).not.toContain("data-pager");
    expect(html).toContain("MuiButtonBase-root");
  });

  it("preserva painéis visitados e os marca como inertes fora de foco", () => {
    const texto = fonte("abas.tsx");
    expect(texto).toContain("visitados.has(item.valor)");
    expect(texto).toContain("inert={!selecionado}");
    expect(texto).toContain("hidden={!selecionado}");
    expect(texto).toContain("aria-hidden={!selecionado}");
    expect(texto).toContain(
      "aria-labelledby={ocultarTrilho && selecionado ? undefined : idAba(item.valor)}",
    );
    expect(texto).toContain("aria-controls={idPainel(item.valor)}");

    const html = renderizarAbas({
      itens,
      ativo: "resumo",
      onChange: () => {},
      rotuloAcessivel: "Seções do relatório",
      ocultarTrilho: true,
    });
    expect(html).toMatch(/<div[^>]*role="tablist"[^>]* hidden=""/);
    const painel = html.match(/<div[^>]* id="painel-resumo"[^>]*>/)?.[0];
    expect(painel).toContain('aria-hidden="false"');
    expect(painel).not.toMatch(/ (?:role|aria-labelledby|hidden|inert|tabindex)=/);
    expect(html).toContain("Painel de resumo");
    expect(html).not.toContain("Painel de histórico");
  });
});

describe("acordeão", () => {
  it("associa cabeçalho e região, com título e resumo", () => {
    const html = renderizar(
      criar(
        Acordeao,
        { titulo: "Configurações", resumo: "Escola e horários", aberto: false },
        createElement("p", null, "Conteúdo da seção"),
      ),
    );
    const controles = extrairAtributo(html, "aria-controls");
    const rotuloRegiao = extrairAtributo(html, "aria-labelledby");
    expect(html).toContain("<h3");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Configurações");
    expect(html).toContain("Escola e horários");
    expect(html).toContain('role="region"');
    expect(html).toContain(`id="${controles}"`);
    expect(html).toContain(`id="${rotuloRegiao}"`);
    expect(html).toContain("Conteúdo da seção");
  });

  it("reflete o estado aberto e permite trocar o nível do título", () => {
    const aberto = renderizar(
      criar(
        Acordeao,
        { titulo: "Configurações", aberto: true },
        createElement("p", null, "Conteúdo da seção"),
      ),
    );
    expect(aberto).toContain('aria-expanded="true"');
    expect(aberto).toContain("Mui-expanded");

    const nivel = renderizar(
      criar(
        Acordeao,
        { titulo: "Nível quatro", nivelTitulo: "h4" },
        createElement("p", null, "Conteúdo"),
      ),
    );
    expect(nivel).toContain("<h4");
  });

  it("expõe troca controlada e usa a altura de duas linhas", () => {
    const texto = fonte("acordeao.tsx");
    expect(texto).toContain("expanded={aberto}");
    expect(texto).toContain("onChange?.(expandido)");
    expect(texto).toContain("TOKENS_LAYOUT.lista.duasLinhas");
    expect(texto).toContain("slotProps={{ heading: { component: nivelTitulo } }}");
  });
});

describe("guardrails dos overlays", () => {
  it("mantém cabeçalho, ausência de any e nenhuma classe utilitária", () => {
    for (const nome of ARQUIVOS) {
      const texto = fonte(nome);
      const linhas = texto.split("\n");
      expect(linhas[0], nome).toBe('"use client";');
      expect(linhas[2]?.startsWith("// "), nome).toBe(true);
      expect(texto, nome).not.toMatch(/\bany\b/);
      expect(texto, nome).not.toContain("@ts-ignore");
      expect(texto, nome).not.toContain("className=");
      expect(texto, nome).not.toContain("@/components/ui/mui/botao");
      expect(texto, nome).not.toMatch(/from "(?:@radix|sonner|lucide|next-themes)/);
    }
  });

  it("não importa primitivas de outras subetapas da Fase 2", () => {
    for (const nome of ARQUIVOS) {
      const texto = fonte(nome);
      expect(texto, nome).not.toMatch(/@\/components\/ui\/mui\/(?:botao|campo|selecionar|selo)/);
    }
  });
});
