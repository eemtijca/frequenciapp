// Contexto da folha "Mais": matriz de papel, configuração, dia e rascunhos sobre dados sintéticos.
import { describe, expect, it } from "vitest";
import {
  construirContextoFolhaMais,
  juntarGruposUnitarios,
  type EntradaContextoFolhaMais,
} from "@/components/layout/contexto-folha-mais";
function entrada(base: Partial<EntradaContextoFolhaMais> = {}): EntradaContextoFolhaMais {
  return {
    usuario: {
      id: "u1",
      nome: "Ana",
      email: "ana@escola.exemplo",
      papel: "COORDENACAO",
      ativo: true,
    },
    diaCorrente: "2026-12-16",
    fuso: "America/Fortaleza",
    carregadoEm: "2026-12-16T12:30:00.000Z",
    online: true,
    visaoAtual: "painel",
    emConfiguracoes: false,
    cadastroAtual: "series",
    destinoConfiguracoesAtual: "geral",
    destinoRelatoriosAtual: "resumo",
    saidaAntecipada: false,
    provasNaNavegacao: false,
    feriados: [],
    turmas: [
      { id: "t1", serieId: "s1", nome: "A", rotulo: "1A", serieNome: "1", horarios: [] },
      { id: "t2", serieId: "s1", nome: "B", rotulo: "1B", serieNome: "1", horarios: [] },
    ],
    alunos: [
      { id: "a1", nome: "Ana", turmaId: "t1", turmaOriginalId: "t1", ordem: 1, ativo: true },
      { id: "a2", nome: "Bia", turmaId: "t2", turmaOriginalId: "t2", ordem: 1, ativo: true },
    ],
    frequencias: [
      {
        dia: "2026-12-16",
        turmaId: "t1",
        revisao: 1,
        atualizadoEm: "",
        atualizadoPorNome: null,
        faltas: [],
      },
    ],
    pendenteParcial: false,
    pendenteHorarios: false,
    pendenteGerador: false,
    geradorParaCoordenacao: false,
    pendenteConfiguracao: false,
    rascunhoChamada: false,
    ...base,
  };
}

function rotulos(contexto: ReturnType<typeof construirContextoFolhaMais>): string[] {
  return contexto.grupos.flatMap((grupo) => grupo.itens.map((item) => item.titulo));
}

describe("construirContextoFolhaMais", () => {
  it("monta os grupos da coordenação sem Gestão nem Saídas quando a opção está desligada", () => {
    const contexto = construirContextoFolhaMais(entrada());
    expect(rotulos(contexto)).toEqual([
      "Horários",
      "Alunos",
      "Resumo",
      "Histórico",
      "Grade",
      "Por aluno",
      "Saídas e Entradas",
      "FrequenciBI",
    ]);
    expect(contexto.grupos.map((grupo) => grupo.titulo)).toEqual(["Acadêmico", "Análise"]);
  });

  it("libera o gerador e o retorno ao rascunho da coordenação somente com autorização", () => {
    const opcoes = { pendenteGerador: true, visaoAtual: "gerador-horarios" as const };
    const bloqueado = construirContextoFolhaMais(entrada(opcoes));
    expect(rotulos(bloqueado)).not.toContain("Gerador de horários");
    expect(bloqueado.rascunhosPendentes).toBe(false);
    const liberado = construirContextoFolhaMais(
      entrada({ ...opcoes, geradorParaCoordenacao: true }),
    );
    expect(rotulos(liberado)).toContain("Gerador de horários");
    expect(liberado.cartao).toMatchObject({
      tipo: "rascunho",
      destino: { visao: "gerador-horarios" },
    });
    expect(liberado.rascunhosPendentes).toBe(true);
  });

  it("mostra Provas no grupo Acadêmico quando a administração liga a área", () => {
    const contexto = construirContextoFolhaMais(entrada({ provasNaNavegacao: true }));
    expect(rotulos(contexto)).toContain("Provas");
    const academico = contexto.grupos.find((grupo) => grupo.titulo === "Acadêmico");
    expect(academico?.itens.map((item) => item.titulo)).toEqual(["Horários", "Provas", "Alunos"]);
  });

  it("mostra Provas para a consulta somente quando a área está ligada", () => {
    const secretaria = {
      id: "u3",
      nome: "Secretaria",
      email: "s@escola.exemplo",
      papel: "SECRETARIA" as const,
      ativo: true,
    };
    expect(rotulos(construirContextoFolhaMais(entrada({ usuario: secretaria })))).toEqual([
      "Grade",
      "Por aluno",
    ]);
    expect(
      rotulos(
        construirContextoFolhaMais(entrada({ usuario: secretaria, provasNaNavegacao: true })),
      ),
    ).toEqual(["Provas", "Grade", "Por aluno"]);
  });

  it("inclui Saídas no Diário e Gestão/Configurações para administração", () => {
    const contexto = construirContextoFolhaMais(
      entrada({
        usuario: {
          id: "u2",
          nome: "Direção",
          email: "d@escola.exemplo",
          papel: "ADMIN",
          ativo: true,
        },
        saidaAntecipada: true,
      }),
    );
    expect(rotulos(contexto)).toContain("Gerador de horários");
    expect(contexto.grupos.map((grupo) => grupo.titulo)).toEqual([
      "Diário",
      "Acadêmico",
      "Análise",
      "Gestão",
      "Configurações: Escola",
      "Configurações: Horários",
      "Configurações: Acesso e avisos",
      "Configurações: Planilhas e dados",
    ]);
    expect(contexto.grupos.at(-1)?.itens.map((item) => item.acessivel)).toEqual([
      "Configurações: Planilhas",
      "Configurações: Dados",
    ]);
    expect(
      contexto.grupos.find((grupo) => grupo.titulo === "Configurações: Escola")?.itens[0]
        ?.acessivel,
    ).toBe("Escola: Geral");
    expect(rotulos(contexto)).toContain("Saídas e Entradas");
    expect(rotulos(contexto)).toContain("Séries");
    expect(rotulos(contexto)).toContain("Planilhas");
  });

  it("restringe quem só consulta a Relatórios e FrequenciBI", () => {
    const contexto = construirContextoFolhaMais(
      entrada({
        usuario: {
          id: "u3",
          nome: "Secretaria",
          email: "s@escola.exemplo",
          papel: "SECRETARIA",
          ativo: true,
        },
        saidaAntecipada: true,
      }),
    );
    expect(rotulos(contexto)).toEqual(["Grade", "Por aluno"]);
  });

  it("prioriza rascunho pendente no cartão de contexto", () => {
    const contexto = construirContextoFolhaMais(entrada({ pendenteParcial: true }));
    expect(contexto.cartao?.tipo).toBe("rascunho");
    expect(contexto.rascunhosPendentes).toBe(true);
    expect(contexto.textoRascunhos).toContain("pendente");
  });

  it.each([
    { pendenteHorarios: true, pendenteConfiguracao: false, destino: "aulas" },
    { pendenteHorarios: false, pendenteConfiguracao: true, destino: "dados" },
  ] as const)("leva o cartão de rascunho à seção $destino da Gestão", (caso) => {
    const contexto = construirContextoFolhaMais(
      entrada({
        usuario: { ...entrada().usuario, papel: "ADMIN" },
        visaoAtual: "painel",
        cadastroAtual: "turmas",
        destinoConfiguracoesAtual: "dados",
        pendenteHorarios: caso.pendenteHorarios,
        pendenteConfiguracao: caso.pendenteConfiguracao,
      }),
    );
    expect(contexto.cartao).toMatchObject({
      tipo: "rascunho",
      destino: { visao: "gestao", configuracao: caso.destino },
    });
  });

  it("mostra feriado em vez de cobrar chamada do dia", () => {
    const contexto = construirContextoFolhaMais(
      entrada({ feriados: [{ dia: "2026-12-16", nome: "Recesso escolar" }] }),
    );
    expect(contexto.cartao).toMatchObject({ tipo: "feriado", texto: "Recesso escolar" });
  });

  it("calcula a cobertura da chamada de hoje a partir das frequências", () => {
    const contexto = construirContextoFolhaMais(entrada());
    expect(contexto.cartao).toMatchObject({
      tipo: "chamada-hoje",
      texto: "1 de 2 turmas já chamadas hoje",
      destino: { visao: "chamada", alvoChamada: { dia: "2026-12-16", turmaId: "t2" } },
    });
  });

  it("não cobra turma vazia, inativa ou composta só por desistentes no dia", () => {
    const dados = entrada();
    const [alunaPresente, alunaDesistente] = dados.alunos;
    if (!alunaPresente || !alunaDesistente) throw new Error("A massa precisa de duas alunas");
    const contexto = construirContextoFolhaMais(
      entrada({
        turmas: [
          ...dados.turmas,
          { id: "t3", serieId: "s1", nome: "C", rotulo: "1C", serieNome: "1", horarios: [] },
        ],
        alunos: [
          alunaPresente,
          { ...alunaDesistente, desistenteEm: dados.diaCorrente },
          { ...alunaDesistente, id: "a3", ativo: false },
        ],
      }),
    );
    expect(contexto.cartao).toBeNull();
  });

  it("não oferece cartão de chamada quando todas as turmas já foram chamadas", () => {
    const contexto = construirContextoFolhaMais(
      entrada({
        frequencias: [
          {
            dia: "2026-12-16",
            turmaId: "t1",
            revisao: 1,
            atualizadoEm: "",
            atualizadoPorNome: null,
            faltas: [],
          },
          {
            dia: "2026-12-16",
            turmaId: "t2",
            revisao: 1,
            atualizadoEm: "",
            atualizadoPorNome: null,
            faltas: [],
          },
        ],
      }),
    );
    expect(contexto.cartao).toBeNull();
    expect(contexto.textoRascunhos).toBe("Nenhum rascunho pendente de envio");
  });

  it("reflete offline no texto de rascunhos e formata data e atualização", () => {
    const contexto = construirContextoFolhaMais(entrada({ online: false }));
    expect(contexto.textoRascunhos).toContain("Sem conexão");
    expect(contexto.dataRotulo).toContain("dezembro");
    expect(contexto.atualizadoRotulo).toContain("Atualizado às");
  });

  it("marca destino atual e pendências nos itens", () => {
    const contexto = construirContextoFolhaMais(
      entrada({ visaoAtual: "horarios", pendenteHorarios: true }),
    );
    const horarios = contexto.grupos
      .flatMap((grupo) => grupo.itens)
      .find((item) => item.titulo === "Horários");
    expect(horarios?.ativo).toBe(true);
    expect(horarios?.pendente).toBe(true);
  });

  it("move Painel, Chamada e Chamada Parcial para Diário quando saem da barra inferior", () => {
    const contexto = construirContextoFolhaMais(
      entrada({
        visoesNaBarra: ["relatorios", "alunos"],
        rascunhoChamada: true,
        pendenteParcial: true,
      }),
    );
    const diario = contexto.grupos.find((grupo) => grupo.titulo === "Diário");
    expect(diario?.itens.map((item) => item.titulo)).toEqual([
      "Painel",
      "Chamada",
      "Chamada Parcial",
    ]);
    expect(diario?.itens.find((item) => item.titulo === "Chamada")?.pendente).toBe(true);
    expect(diario?.itens.find((item) => item.titulo === "Chamada Parcial")?.pendente).toBe(true);

    const secretaria = construirContextoFolhaMais(
      entrada({
        usuario: {
          id: "u3",
          nome: "Secretaria",
          email: "s@escola.exemplo",
          papel: "SECRETARIA",
          ativo: true,
        },
        visoesNaBarra: [],
        saidaAntecipada: true,
      }),
    );
    expect(
      secretaria.grupos.find((grupo) => grupo.titulo === "Diário")?.itens.map((i) => i.titulo),
    ).toEqual(["Painel"]);
  });
});

describe("juntarGruposUnitarios", () => {
  const item = construirContextoFolhaMais(entrada()).grupos[0]?.itens[0];
  if (!item) throw new Error("O contexto precisa de um item");
  const grupo = (titulo: string, total: number) => ({ titulo, itens: Array(total).fill(item) });
  const resumo = (...grupos: ReturnType<typeof grupo>[]) =>
    juntarGruposUnitarios(grupos).map(({ titulo, itens }) => [titulo, itens.length]);

  it("une dois vizinhos de um item e preserva os demais", () => {
    expect(resumo(grupo("Diário", 1), grupo("Acadêmico", 1), grupo("Análise", 6))).toEqual([
      ["Diário e Acadêmico", 2],
      ["Análise", 6],
    ]);
  });

  it("não une quando um dos vizinhos tem mais itens nem mais de dois por vez", () => {
    expect(resumo(grupo("Diário", 1), grupo("Acadêmico", 2))).toEqual([
      ["Diário", 1],
      ["Acadêmico", 2],
    ]);
    expect(resumo(grupo("A", 1), grupo("B", 1), grupo("C", 1))).toEqual([
      ["A e B", 2],
      ["C", 1],
    ]);
  });
});
