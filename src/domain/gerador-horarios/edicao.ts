// Mantém a grade compatível com mudanças na semana, na disponibilidade e nas cargas.
import {
  mesmaPosicao,
  problemaNoPlano,
  temposEmOrdem,
  type AjusteDaGrade,
  type AulaPlanejada,
  type PlanoSemanal,
  type Posicao,
} from "./plano";

export function proximoId(lista: { id: number }[]) {
  return lista.reduce((maior, item) => Math.max(maior, item.id), 0) + 1;
}

/** Os tempos têm identidade própria. Uma mudança de horário conserva a posição e o bloqueio.
 * Se faltar espaço, as aulas fixas têm preferência e qualquer retirada exige confirmação na tela. */
export function ajustarPlano(
  plano: PlanoSemanal,
  alteracoes: Partial<Omit<PlanoSemanal, "aulas">>,
): AjusteDaGrade {
  const dias = [...(alteracoes.dias ?? plano.dias)].sort((a, b) => a - b);
  const tempos = temposEmOrdem(alteracoes.tempos ?? plano.tempos);
  const existe = ({ dia, tempoId }: Posicao) =>
    dias.includes(dia) && tempos.some((t) => t.id === tempoId);
  const professores = (alteracoes.professores ?? plano.professores).map((p) => ({
    ...p,
    indisponiveis: p.indisponiveis.filter(existe),
  }));
  const porProfessor = new Map(professores.map((p) => [p.id, p]));
  const cargas = (alteracoes.cargas ?? plano.cargas).filter((c) => porProfessor.has(c.professorId));
  const porCarga = new Map(cargas.map((c) => [c.id, c]));
  const antigas = new Map(plano.cargas.map((c) => [c.id, c]));
  const aulas: AulaPlanejada[] = [];
  const quantidades = new Map<number, number>();
  for (const aula of [...plano.aulas].sort((a, b) => Number(b.fixa) - Number(a.fixa))) {
    const carga = porCarga.get(aula.cargaId);
    const antiga = antigas.get(aula.cargaId);
    if (!carga || !existe(aula)) continue;
    if (antiga?.turmaId !== carga.turmaId || antiga.professorId !== carga.professorId) continue;
    const professor = porProfessor.get(carga.professorId);
    if (professor?.indisponiveis.some((p) => mesmaPosicao(p, aula))) continue;
    const quantidade = quantidades.get(carga.id) ?? 0;
    if (quantidade >= carga.aulasSemanais) continue;
    quantidades.set(carga.id, quantidade + 1);
    aulas.push(aula);
  }
  const novo = { dias, tempos, professores, cargas, aulas };
  const erro = problemaNoPlano(novo);
  return erro ? { erro } : { plano: novo };
}
