// Lista da prova: número estável, marca da Chamada e contraste do estado marcado.
import { createElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { estilosMarca } from "@/components/chamada/estilos-marca";
import {
  apresentacaoDaFrequencia,
  ListaAlunosDaProva,
  type ListaAlunosDaProvaProps,
} from "@/components/provas/lista-alunos-prova";
import { numerarAlunos } from "@/domain/numeracao-alunos";
import type { MarcaDaProva, ParticipanteDaProva } from "@/domain/provas-especificas";
import { tema } from "@/theme/tema";
import { contraste, hexParaRgb, hslParaRgb, lerHsl, type Rgb } from "../../helpers/cor";

const CONTRASTE_TEXTO = 4.5;

function participante(alunoId: string, nome: string, presente: MarcaDaProva): ParticipanteDaProva {
  return {
    alunoId,
    nome,
    turmaId: "turma-1",
    presente,
    local: "Campus Norte",
    latitude: null,
    longitude: null,
  };
}

const ana = participante("ana", "Ana Lima", true);
const bruno = participante("bruno", "Bruno Souza", false);
const carla = participante("carla", "Carla Dias", null);
const ordem = [ana.alunoId, bruno.alunoId, carla.alunoId];

function renderizar(elemento: ReactNode): string {
  return renderToStaticMarkup(createElement(ThemeProvider, { theme: tema }, elemento));
}

function lista(
  props: Partial<ListaAlunosDaProvaProps> & Pick<ListaAlunosDaProvaProps, "participantes">,
) {
  return renderizar(
    createElement(ListaAlunosDaProva, {
      ordemCompleta: ordem,
      prova: { local: "Escola Central", latitude: null, longitude: null },
      rotuloTurma: () => "1º ano A",
      gravar: true,
      ocupado: false,
      selecionados: [],
      onSelecionar: () => undefined,
      onSelecionarVisiveis: () => undefined,
      onMarcar: () => undefined,
      onEditarLocal: () => undefined,
      ...props,
    }),
  );
}

function rgbDe(valor: string | undefined, rotulo: string): Rgb {
  if (!valor) throw new Error(`Cor ${rotulo} ausente no tema`);
  return valor.startsWith("#") ? hexParaRgb(valor) : hslParaRgb(...lerHsl(valor));
}

function paleta(esquema: "light" | "dark") {
  const atual = tema.colorSchemes[esquema]?.palette;
  if (!atual) throw new Error(`Esquema ${esquema} ausente no tema`);
  return atual;
}

function pressionado(html: string, nome: string, rotulo: "Presente" | "Ausente"): string {
  const grupo = new RegExp(`aria-label="Frequência de ${nome}"[\\s\\S]*?</div>`).exec(html)?.[0];
  if (!grupo) throw new Error(`Grupo de ${nome} ausente`);
  const marca = new RegExp(`aria-label="${rotulo}"[^>]*aria-pressed="(true|false)"`).exec(
    grupo,
  )?.[1];
  if (!marca) throw new Error(`Marca ${rotulo} de ${nome} ausente`);
  return marca;
}

describe("numeração da lista da prova", () => {
  it("numera a lista completa com dois dígitos", () => {
    const numeros = numerarAlunos(ordem);
    expect(numeros.get("ana")).toBe("01");
    expect(numeros.get("bruno")).toBe("02");
    expect(numeros.get("carla")).toBe("03");
    const centoEUm = Array.from({ length: 101 }, (_, indice) => `id-${indice}`);
    expect(numerarAlunos(centoEUm).get("id-100")).toBe("101");
  });

  it("mostra o número original quando a busca esconde alunos", () => {
    const html = lista({ participantes: [carla, ana] });
    expect(html).toContain('data-numero="03"');
    expect(html).toContain('data-numero="01"');
    expect(html).not.toContain('data-numero="02"');
    const posicaoCarla = html.indexOf('data-numero="03"');
    const posicaoAna = html.indexOf('data-numero="01"');
    expect(posicaoCarla).toBeGreaterThan(-1);
    expect(posicaoAna).toBeGreaterThan(posicaoCarla);
  });
});

describe("marcas da lista da prova", () => {
  const html = lista({ participantes: [ana, bruno, carla] });

  it("monta o cartão com cabeçalho e a lista", () => {
    expect(html).toContain("Alunos da prova");
    expect(html).toContain('aria-label="Alunos da prova"');
    expect(html).toContain("1º ano A");
    expect(html).toContain("Campus Norte");
  });

  it("marca presente e ausência sem perder o sem registro", () => {
    expect(pressionado(html, "Ana Lima", "Presente")).toBe("true");
    expect(pressionado(html, "Ana Lima", "Ausente")).toBe("false");
    expect(pressionado(html, "Bruno Souza", "Presente")).toBe("false");
    expect(pressionado(html, "Bruno Souza", "Ausente")).toBe("true");
    expect(pressionado(html, "Carla Dias", "Presente")).toBe("false");
    expect(pressionado(html, "Carla Dias", "Ausente")).toBe("false");
    expect(html).toContain('data-registro="presente"');
    expect(html).toContain('data-registro="ausente"');
    expect(html).toContain('data-registro="sem-registro"');
    expect(html).toContain("Sem registro");
    expect(html).toContain('data-estado="P"');
    expect(html).toContain('data-estado="F"');
    expect(html).toContain('data-estado="vazio"');
  });

  it("deixa o nome em negrito só na ausência e em caixa alta", () => {
    expect(apresentacaoDaFrequencia(true)).toEqual({ pesoNome: 500, registro: "presente" });
    expect(apresentacaoDaFrequencia(false)).toEqual({ pesoNome: 600, registro: "ausente" });
    expect(apresentacaoDaFrequencia(null)).toEqual({ pesoNome: 500, registro: "sem-registro" });
    expect(html).toContain("text-transform:uppercase");
    expect(html).toContain("font-weight:600");
    expect(html).toContain("font-weight:500");
  });

  it("consulta só leitura anuncia o estado e esconde a edição", () => {
    const leitura = lista({ participantes: [carla], gravar: false });
    expect(leitura).toContain("Sem registro");
    expect(leitura).not.toContain("Alterar local");
    expect(leitura).not.toContain("Selecionar os alunos visíveis");
    expect(leitura).toContain('data-estado="vazio"');
  });

  it("reutiliza a marca da chamada e não o botão de sucesso contornado", () => {
    const fonte = readFileSync(
      path.resolve("src/components/provas/lista-alunos-prova.tsx"),
      "utf8",
    );
    expect(fonte).toContain("estilosMarca");
    expect(fonte).not.toContain("success.");
    expect(fonte).not.toContain('variante="contorno"');
  });
});

describe.each([
  { esquema: "light", nome: "claro" },
  { esquema: "dark", nome: "escuro" },
] as const)("contraste da marca no tema $nome", ({ esquema }) => {
  const atual = paleta(esquema);
  const papel = rgbDe(atual.background?.paper, "papel");

  it("mantém o P marcado legível sobre o papel, com o verde suave da presença", () => {
    const estilo = estilosMarca(tema, "P");
    expect(estilo.backgroundColor).toBe("#DCFCE7");
    expect(estilo.color).toBe("#14532D");
    expect(
      contraste(rgbDe("#14532D", "texto do presente"), rgbDe("#DCFCE7", "fundo do presente")),
    ).toBeGreaterThanOrEqual(CONTRASTE_TEXTO);
    expect(JSON.stringify(estilo)).toContain("#052E16");
    expect(JSON.stringify(estilo)).toContain("#BBF7D0");
  });

  it("mantém o F marcado com o texto e o fundo suaves da falta", () => {
    const estilo = estilosMarca(tema, "F");
    if (!("backgroundColor" in estilo)) throw new Error("A falta precisa de fundo.");
    expect(estilo.backgroundColor).toBe(tema.vars.palette.falta.fraco);
    expect(estilo.color).toBe(tema.vars.palette.falta.texto);
    expect(
      contraste(
        rgbDe(atual.falta?.texto, "texto da falta"),
        rgbDe(atual.falta?.fraco, "fundo da falta"),
      ),
    ).toBeGreaterThanOrEqual(CONTRASTE_TEXTO);
  });

  it("distingue o sem registro com fundo transparente e texto legível", () => {
    const estilo = estilosMarca(tema, "vazio");
    if (!("backgroundColor" in estilo) || !("border" in estilo)) {
      throw new Error("O sem registro precisa de fundo e borda.");
    }
    expect(estilo.backgroundColor).toBe("transparent");
    expect(estilo.color).toBe(tema.vars.palette.text.secondary);
    expect(estilo.border).toBe(`1px dashed ${tema.vars.palette.bordaControle}`);
    expect(
      contraste(rgbDe(atual.text?.secondary, "texto secundário"), papel),
    ).toBeGreaterThanOrEqual(CONTRASTE_TEXTO);
  });
});
