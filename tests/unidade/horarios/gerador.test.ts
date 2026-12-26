// Exercita o planejamento semanal com professores compartilhados e tempos bloqueados.
import { describe, expect, it } from "vitest";
import { gerarHorario } from "@/domain/gerador-horarios/gerar";
import {
  gradeParaCsv,
  mesmaPosicao,
  moverAula,
  planoInicial,
  problemaNoPlano,
  problemaParaPublicar,
  type PlanoSemanal,
} from "@/domain/gerador-horarios/plano";

function exemplo(): PlanoSemanal {
  return {
    ...planoInicial(),
    professores: [
      { id: 1, nome: "Ana", limiteSemanal: 10, indisponiveis: [{ dia: 1, tempoId: 1 }] },
      { id: 2, nome: "Beto", limiteSemanal: null, indisponiveis: [] },
    ],
    cargas: [
      { id: 1, turmaId: "a", disciplina: "Matemática", professorId: 1, aulasSemanais: 5 },
      { id: 2, turmaId: "b", disciplina: "Matemática", professorId: 1, aulasSemanais: 5 },
      { id: 3, turmaId: "a", disciplina: "História", professorId: 2, aulasSemanais: 2 },
    ],
    aulas: [{ dia: 1, tempoId: 3, cargaId: 2, fixa: true }],
  };
}

const rotulos = { a: "1º A", b: "1º B" };
describe("gerador de horários", () => {
  it("distribui as cargas pela semana, mantém fixas e respeita a disponibilidade", () => {
    const plano = exemplo();
    const resultado = gerarHorario(plano, rotulos);
    expect(resultado.situacao).toBe("gerada");
    if (resultado.situacao !== "gerada") return;
    expect(resultado.aulas).toHaveLength(12);
    expect(resultado.aulas).toContainEqual(plano.aulas[0]);
    expect(
      resultado.aulas.filter((a) => a.cargaId < 3 && a.dia === 1 && a.tempoId === 1),
    ).toHaveLength(0);
    expect(new Set(resultado.aulas.filter((a) => a.cargaId === 1).map((a) => a.dia)).size).toBe(5);
    expect(problemaParaPublicar({ ...plano, aulas: resultado.aulas })).toBeNull();
    expect(plano).toEqual(exemplo());
  });

  it("explica quando uma disponibilidade ou limite impede a carga", () => {
    const plano = exemplo();
    plano.dias = [1, 2];
    expect(gerarHorario(plano, rotulos)).toMatchObject({
      situacao: "inviavel",
      motivo: expect.stringMatching(/Ana.*9 aulas.*8 tempos/),
    });
    plano.professores[0] = { id: 1, nome: "Ana", limiteSemanal: 8, indisponiveis: [] };
    expect(gerarHorario(plano, rotulos)).toMatchObject({
      situacao: "inviavel",
      motivo: expect.stringContaining("limite semanal de 8"),
    });
  });

  it("detecta bloqueios, conflitos por professor e turma e aulas excedentes", () => {
    const plano = exemplo();
    const verificar = (cargaId: number, tempoId = 3) =>
      problemaNoPlano({
        ...plano,
        aulas: [...plano.aulas, { cargaId, dia: 1, tempoId, fixa: false }],
      });
    expect(verificar(1, 1)).toMatch(/indisponível/);
    expect(verificar(1)).toMatch(/professor já tem/);
    expect(verificar(3)).toBeNull();
    plano.aulas.push({ dia: 1, tempoId: 2, cargaId: 1, fixa: false });
    expect(verificar(3, 2)).toMatch(/turma já tem/);
    plano.aulas.push(
      { dia: 3, tempoId: 4, cargaId: 3, fixa: true },
      { dia: 2, tempoId: 4, cargaId: 3, fixa: false },
    );
    expect(verificar(3, 4)).toMatch(/carga semanal/);
    expect(problemaParaPublicar(plano)).toMatch(/todas as aulas/);
  });

  it("troca duas aulas da turma em conjunto e respeita as fixadas", () => {
    const plano = exemplo();
    const primeira = { dia: 2, tempoId: 2, cargaId: 1, fixa: false };
    const segunda = { dia: 1, tempoId: 2, cargaId: 3, fixa: false };
    plano.aulas.push(primeira, segunda);
    expect(moverAula(plano, primeira, segunda).plano?.aulas).toEqual([
      plano.aulas[0],
      { ...primeira, dia: 1 },
      { ...segunda, dia: 2 },
    ]);
    expect(moverAula(plano, primeira, { dia: 1, tempoId: 3 }).erro).toMatch(/professor/);
    segunda.fixa = true;
    expect(moverAula(plano, primeira, segunda).erro).toMatch(/Desafixe/);
  });

  it("recusa sobreposição de tempos, identificadores ambíguos e referência inexistente", () => {
    const plano = exemplo();
    plano.tempos.push({ id: 6, inicio: "08:09", fim: "08:11" });
    expect(problemaNoPlano(plano)).toMatch(/coincide/);
    plano.tempos.pop();
    plano.professores.push({ id: 3, nome: "ANA", limiteSemanal: null, indisponiveis: [] });
    expect(problemaNoPlano(plano)).toMatch(/homônimos/);
    plano.professores.pop();
    plano.aulas.push({ dia: 6, tempoId: 32, cargaId: 123, fixa: true });
    expect(problemaNoPlano(plano)).toMatch(/fora do planejamento/);
  });

  it("exporta a semana com escape de fórmulas e campos compostos", () => {
    const csv = gradeParaCsv(exemplo(), [{ id: "b", rotulo: "=B;teste" }]);
    expect(csv).toContain(`"'=B;teste";segunda-feira;09:20;10:10;Matemática;Ana`);
  });

  it("identifica três turmas que disputam só dois professores mesmo com outros docentes livres", () => {
    const plano = planoInicial();
    plano.dias = [1];
    plano.tempos = plano.tempos.slice(0, 3);
    // No primeiro tempo, A, B e C dependem de 1 ou 2. Os docentes 6, 7 e 8
    // têm aulas só em D. Somar a disponibilidade de todos esconde o conflito.
    for (let id = 1; id <= 8; id++) {
      plano.professores.push({
        id,
        nome: `Docente ${id}`,
        limiteSemanal: null,
        indisponiveis: id >= 3 && id <= 5 ? [{ dia: 1, tempoId: 1 }] : [],
      });
    }
    for (const [turmaId, ids] of Object.entries({
      a: [1, 2, 3],
      b: [1, 2, 4],
      c: [1, 2, 5],
      d: [6, 7, 8],
    })) {
      for (const professorId of ids) {
        plano.cargas.push({
          id: plano.cargas.length + 1,
          turmaId,
          professorId,
          disciplina: `Disciplina ${professorId}`,
          aulasSemanais: 1,
        });
      }
    }
    const turmas = { ...rotulos, c: "1º C", d: "1º D" };
    expect(gerarHorario(plano, turmas)).toMatchObject({
      situacao: "inviavel",
      motivo: expect.stringMatching(/segunda-feira às 07:20.*1º C/),
    });
    // Uma única liberação torna o pareamento possível.
    plano.professores = plano.professores.map((p) =>
      p.id === 5 ? { ...p, indisponiveis: [] } : p,
    );
    const resultado = gerarHorario(plano, turmas);
    expect(resultado.situacao).toBe("gerada");
    if (resultado.situacao !== "gerada") return;
    expect(problemaParaPublicar({ ...plano, aulas: resultado.aulas })).toBeNull();
    expect(resultado.aulas).toContainEqual({ dia: 1, tempoId: 1, cargaId: 9, fixa: false });
  });

  it("completa 225 aulas de 9 turmas sem sobrepor os 9 professores", () => {
    const plano = planoInicial();
    for (let i = 1; i <= 9; i++) {
      plano.professores.push({ id: i, nome: `Docente ${i}`, limiteSemanal: 25, indisponiveis: [] });
      for (let d = 0; d < 5; d++) {
        plano.cargas.push({
          id: i * 10 + d,
          professorId: i,
          disciplina: `Matéria ${i}`,
          turmaId: String((i + d) % 9),
          aulasSemanais: 5,
        });
      }
    }
    const resultado = gerarHorario(plano, {});
    expect(resultado.situacao).toBe("gerada");
    if (resultado.situacao !== "gerada") return;
    expect(resultado.aulas).toHaveLength(225);
    for (const aula of resultado.aulas) {
      expect(resultado.aulas.filter((outra) => mesmaPosicao(aula, outra))).toHaveLength(9);
    }
    expect(problemaParaPublicar({ ...plano, aulas: resultado.aulas })).toBeNull();
  });
});
