// Cobertura de hoje na folha Mais entre leituras de meses diferentes.
import { describe, expect, it } from "vitest";
import {
  construirContextoFolhaMais,
  manterLeituraDoMesCorrente,
  type EntradaContextoFolhaMais,
} from "@/components/layout/contexto-folha-mais";
import type { Frequencia } from "@/domain/frequencia";

const hoje = "2026-12-16";
const turmaId = "t1";

function chamada(dia: string): Frequencia {
  return { dia, turmaId, revisao: 1, atualizadoEm: "", atualizadoPorNome: null, faltas: [] };
}

function cartao(frequencias: EntradaContextoFolhaMais["frequencias"]) {
  return construirContextoFolhaMais({
    usuario: {
      id: "u1",
      nome: "Ana",
      email: "ana@escola.exemplo",
      papel: "COORDENACAO",
      ativo: true,
    },
    diaCorrente: hoje,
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
      { id: turmaId, serieId: "s1", nome: "A", rotulo: "1A", serieNome: "1", horarios: [] },
      { id: "t2", serieId: "s1", nome: "B", rotulo: "1B", serieNome: "1", horarios: [] },
    ],
    alunos: [
      { id: "a1", nome: "Ana", turmaId, turmaOriginalId: turmaId, ordem: 1, ativo: true },
      { id: "a2", nome: "Bia", turmaId: "t2", turmaOriginalId: "t2", ordem: 1, ativo: true },
    ],
    frequencias,
    pendenteParcial: false,
    pendenteHorarios: false,
    pendenteGerador: false,
    geradorParaCoordenacao: false,
    pendenteConfiguracao: false,
    rascunhoChamada: false,
  }).cartao;
}

describe("Chamada de hoje na folha Mais", () => {
  it("distingue uma leitura ausente de um mês atual lido sem registros de hoje", () => {
    expect(cartao(null)).toBeNull();
    expect(cartao([])).toMatchObject({
      tipo: "chamada-hoje",
      texto: "0 de 2 turmas já chamadas hoje",
    });
  });

  it("preserva o indicador de hoje ao consultar outro mês", () => {
    const corrente = manterLeituraDoMesCorrente(null, "2026-12", {
      mes: "2026-12",
      frequencias: [chamada(hoje)],
    });
    const anterior = { mes: "2026-11", frequencias: [chamada("2026-11-15")] };
    const depois = manterLeituraDoMesCorrente(corrente, "2026-12", anterior);
    expect(cartao(depois?.frequencias ?? null)).toMatchObject({
      tipo: "chamada-hoje",
      texto: "1 de 2 turmas já chamadas hoje",
    });
    expect(
      cartao(manterLeituraDoMesCorrente(null, "2026-12", anterior)?.frequencias ?? null),
    ).toBeNull();
  });

  it("usa apenas os registros do dia no mês atual e aponta para a turma pendente", () => {
    expect(cartao([chamada("2026-12-15"), chamada(hoje)])).toMatchObject({
      tipo: "chamada-hoje",
      texto: "1 de 2 turmas já chamadas hoje",
      destino: { visao: "chamada", alvoChamada: { dia: hoje, turmaId: "t2" } },
    });
  });
});
