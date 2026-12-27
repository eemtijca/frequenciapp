// Exercita a liberação, a concorrência entre perfis e a vigência da grade publicada com dados QA.
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  diaDaSemanaIso,
  diaLocal,
  diaSeguinte,
  horariosDoDia,
  type Frequencia,
  type Horario,
  type Turma,
} from "@/domain/frequencia";
import {
  planoInicial,
  type PlanoSemanal,
  type RascunhoSemanal,
} from "@/domain/gerador-horarios/plano";
import type { PreviaPublicacao } from "@/domain/gerador-horarios/publicacao";

const base = process.env.APP_URL ?? "http://localhost:3000";
const caminho = "/api/gerador-horarios";
const publicar = `${caminho}/publicar`;
const hoje = diaLocal(new Date(), process.env.TZ_APP ?? "America/Fortaleza");
const inicio = diaSeguinte(hoje, 8 - diaDaSemanaIso(hoje));
const anterior = diaSeguinte(inicio, -14);
const banco = new pg.Client({ connectionString: process.env.DATABASE_URL });
let administrador = "";
let coordenacao = "";
let acessoOriginal: boolean | undefined;
let turma: Turma;
let outra: Turma;

function chamar(cookie: string, rota: string, method = "GET", dados?: unknown) {
  return fetch(`${base}${rota}`, {
    method,
    headers: { Origin: base, Cookie: cookie, "Content-Type": "application/json" },
    body: dados === undefined ? undefined : JSON.stringify(dados),
    redirect: "manual",
  });
}

async function ler<T>(resposta: Response, status = 200): Promise<T> {
  const texto = await resposta.text();
  expect(resposta.status, texto).toBe(status);
  return JSON.parse(texto) as T;
}

async function entrar(login: string, senha: string) {
  const resposta = await chamar("", "/api/auth/entrar", "POST", { login, senha, lembrar: false });
  expect(resposta.status).toBe(200);
  return resposta.headers.get("set-cookie")?.split(";")[0] ?? "";
}

async function liberar(geradorParaCoordenacao: boolean) {
  await ler(await chamar(administrador, "/api/configuracoes", "PATCH", { geradorParaCoordenacao }));
}

async function limpar() {
  const turmas =
    "select id from turmas where serie_id in (select id from series where nome = 'QA Grade semanal')";
  await banco.query(`delete from frequencias where turma_id in (${turmas})`);
  await banco.query(`delete from alunos where turma_id in (${turmas})`);
  await banco.query(`delete from turmas where id in (${turmas})`);
  await banco.query("delete from series where nome = 'QA Grade semanal'");
  await banco.query(
    "delete from planejamentos_semanais where plano #>> '{professores,0,nome}' = 'QA Docente'",
  );
}

function plano(): PlanoSemanal {
  return {
    ...planoInicial(),
    professores: [
      { id: 1, nome: "QA Docente", limiteSemanal: 1, indisponiveis: [{ dia: 2, tempoId: 1 }] },
    ],
    cargas: [
      { id: 1, professorId: 1, turmaId: turma.id, disciplina: "Matemática", aulasSemanais: 1 },
    ],
    aulas: [{ dia: 1, tempoId: 1, cargaId: 1, fixa: true }],
  };
}

async function previa(revisao: number, data = inicio) {
  const resultado = await ler<{ previa: PreviaPublicacao }>(
    await chamar(administrador, publicar, "POST", { revisao, inicio: data }),
  );
  return resultado.previa;
}

async function turmasDaEscola() {
  return (await ler<{ turmas: Turma[] }>(await chamar(administrador, "/api/turmas"))).turmas;
}

beforeAll(async () => {
  await banco.connect();
  administrador = await entrar(
    process.env.TESTE_ADMIN_EMAIL ?? "direcao@escola.exemplo",
    process.env.TESTE_ADMIN_SENHA ?? "DirecaoFrequencia2026",
  );
  coordenacao = await entrar(
    process.env.TESTE_EMAIL ?? "demo@escola.exemplo",
    process.env.TESTE_SENHA ?? "DemoFrequencia2026",
  );
  const { configuracoes } = await ler<{ configuracoes: { geradorParaCoordenacao: boolean } }>(
    await chamar(administrador, "/api/configuracoes"),
  );
  acessoOriginal = configuracoes.geradorParaCoordenacao;
});

beforeEach(async () => {
  await limpar();
  const rascunho = await ler<RascunhoSemanal>(await chamar(administrador, caminho));
  expect(rascunho).toEqual({ plano: planoInicial(), revisao: 0, ultimaPublicacao: null });
  const { serie } = await ler<{ serie: { id: string } }>(
    await chamar(administrador, "/api/series", "POST", { nome: "QA Grade semanal", ordem: 937 }),
    201,
  );
  const criar = async (nome: string) =>
    (
      await ler<{ turma: Turma }>(
        await chamar(administrador, "/api/turmas", "POST", { nome, serieId: serie.id }),
        201,
      )
    ).turma;
  turma = await criar("A");
  outra = await criar("B");
});

afterAll(async () => {
  try {
    if (acessoOriginal !== undefined) await liberar(acessoOriginal);
    await limpar();
  } finally {
    await banco.end();
  }
});

describe("planejamento de horários", () => {
  it("confere o acesso em cada operação e evita sobrescrever o trabalho de outro acesso", async () => {
    await liberar(false);
    expect((await chamar("", caminho)).status).toBe(401);
    expect((await chamar(coordenacao, caminho)).status).toBe(403);
    expect((await chamar(coordenacao, caminho, "PUT", {})).status).toBe(403);
    const registrar = () =>
      chamar(coordenacao, "/api/exportacoes/registro", "POST", {
        tipo: "horarios",
        formato: "zip",
      });
    expect((await registrar()).status).toBe(403);
    await liberar(true);
    expect((await registrar()).status).toBe(200);
    expect((await chamar(coordenacao, caminho)).status).toBe(200);
    const dados = { revisao: 0, plano: plano() };
    const tentativas = await Promise.all(
      [coordenacao, administrador].map((cookie) => chamar(cookie, caminho, "PUT", dados)),
    );
    expect(tentativas.map((r) => r.status).sort()).toEqual([200, 409]);
    const salva = await ler<RascunhoSemanal>(await chamar(coordenacao, caminho));
    expect(salva).toMatchObject({ revisao: 1, plano: dados.plano });
    expect((await chamar(coordenacao, publicar, "POST", { revisao: 1, inicio })).status).toBe(403);
    await ler(await chamar(coordenacao, caminho, "PUT", { ...dados, revisao: 1 }));
    await liberar(false);
    expect((await chamar(coordenacao, caminho, "PUT", { ...dados, revisao: 2 })).status).toBe(403);
    expect((await chamar(coordenacao, caminho)).status).toBe(403);
    expect((await chamar(administrador, publicar, "POST", { revisao: 1, inicio })).status).toBe(
      409,
    );
  });

  it("ordena dias e tempos sem deslocar as aulas fixas nem os bloqueios", async () => {
    const entrada = plano();
    entrada.dias.reverse();
    entrada.tempos.reverse();
    const salvo = await ler<RascunhoSemanal>(
      await chamar(administrador, caminho, "PUT", { plano: entrada, revisao: 0 }),
    );
    expect(salvo.plano).toEqual(plano());
    expect((await ler<RascunhoSemanal>(await chamar(administrador, caminho))).plano).toEqual(
      plano(),
    );
  });

  it("valida os dados no servidor e distingue rascunho de grade publicável", async () => {
    const salvar = (plano: PlanoSemanal, revisao = 0) =>
      chamar(administrador, caminho, "PUT", { plano, revisao });
    const carga = plano().cargas[0];
    if (!carga) throw new Error("Carga de teste ausente.");
    expect(
      (await salvar({ ...plano(), aulas: [{ dia: 2, tempoId: 1, cargaId: 1, fixa: false }] }))
        .status,
    ).toBe(400);
    expect(
      (await salvar({ ...plano(), cargas: [{ ...carga, turmaId: crypto.randomUUID() }] })).status,
    ).toBe(400);
    expect((await salvar({ ...plano(), aulas: [...plano().aulas, ...plano().aulas] })).status).toBe(
      400,
    );
    await ler(await salvar({ ...plano(), aulas: [] }));
    expect((await chamar(administrador, publicar, "POST", { revisao: 1, inicio })).status).toBe(
      400,
    );
    await ler(
      await salvar(
        {
          ...plano(),
          cargas: [{ ...carga, aulasSemanais: 2 }],
          aulas: [...plano().aulas, { dia: 3, tempoId: 1, cargaId: 1, fixa: false }],
        },
        1,
      ),
    );
    expect((await chamar(administrador, publicar, "POST", { revisao: 2, inicio })).status).toBe(
      400,
    );
    expect(
      (await chamar(administrador, publicar, "POST", { revisao: 2, inicio: anterior })).status,
    ).toBe(400);
  });

  it("exige nova prévia se a grade mudar e preserva as chamadas, o outro turno e as demais turmas", async () => {
    const { aluno } = await ler<{ aluno: { id: string } }>(
      await chamar(administrador, "/api/alunos", "POST", {
        turmaId: turma.id,
        nome: "QA Estudante",
      }),
      201,
    );
    const { frequencia } = await ler<{ frequencia: Frequencia }>(
      await chamar(coordenacao, "/api/frequencias", "POST", {
        dia: anterior,
        turmaId: turma.id,
        revisao: 0,
        faltas: [aluno.id],
        confirmarHistorico: true,
        motivo: "QA Histórico da grade semanal",
      }),
    );
    expect(frequencia.aulas).toEqual([turma.horarios[0]?.id]);
    await ler(await chamar(administrador, caminho, "PUT", { revisao: 0, plano: plano() }));
    const primeira = await previa(1);
    expect((await turmasDaEscola()).find((t) => t.id === turma.id)).toEqual(turma);
    await ler(
      await chamar(administrador, "/api/horarios", "POST", {
        turmaId: turma.id,
        ordem: 6,
        inicio: "13:00",
        fim: "13:50",
        diasSemana: [1],
        disciplinas: { "1": "Artes" },
      }),
      201,
    );
    const confirmar = (confirmacao: string) =>
      chamar(administrador, publicar, "POST", { revisao: 1, inicio, confirmacao });
    expect((await confirmar(primeira.confirmacao)).status).toBe(409);
    const nova = await previa(1);
    expect(nova.turmas).toEqual([
      { turma: turma.rotulo, planejadas: 1, retiradas: 6, mantidas: 1 },
    ]);
    const resultado = await ler<{ rascunho: RascunhoSemanal }>(await confirmar(nova.confirmacao));
    expect(resultado.rascunho.ultimaPublicacao).toEqual({ revisao: 2, inicio });
    expect((await confirmar(nova.confirmacao)).status).toBe(409);
    const turmas = await turmasDaEscola();
    expect(turmas.find((t) => t.id === outra.id)).toEqual(outra);
    const horarios = turmas.find((t) => t.id === turma.id)?.horarios ?? [];
    expect(horariosDoDia(horarios, anterior).map((h) => h.inicio)).toEqual(["00:00", "13:00"]);
    expect(horariosDoDia(horarios, inicio).map((h) => h.disciplinas?.["1"])).toEqual([
      "Matemática",
      "Artes",
    ]);
    const agendada = horariosDoDia(horarios, inicio)[0];
    expect(agendada?.vigenteDesde).toBe(inicio);
    expect(
      (await chamar(administrador, `/api/horarios/${agendada?.id}`, "PATCH", { ativo: false }))
        .status,
    ).toBe(409);
    const { horario } = await ler<{ horario: Horario }>(
      await chamar(administrador, "/api/horarios", "POST", {
        turmaId: turma.id,
        ordem: 7,
        inicio: "14:00",
        fim: "14:50",
        diasSemana: [1],
      }),
      201,
    );
    expect(horario.vigenteAte).toBe(inicio);
    const historico = await ler<{ frequencia: Frequencia }>(
      await chamar(coordenacao, `/api/frequencias?dia=${anterior}&turmaId=${turma.id}`),
    );
    expect(historico.frequencia).toEqual(frequencia);
  });

  it("protege a numeração da presença parcial sem bloquear uma justificativa de dia inteiro", async () => {
    const { aluno } = await ler<{ aluno: { id: string } }>(
      await chamar(administrador, "/api/alunos", "POST", {
        turmaId: turma.id,
        nome: "QA Presença parcial",
      }),
      201,
    );
    await ler(await chamar(administrador, caminho, "PUT", { revisao: 0, plano: plano() }));
    const semParcial = await previa(1, hoje);
    await banco.query(
      `insert into frequencias_parciais
      (aluno_id, turma_id, aluno_nome, turma_nome, dia, tipo, aulas, atualizado_em)
      values ($1, $2, 'QA Presença parcial', $3, $4, 'AULAS', array[1], now()),
             ($1, $2, 'QA Presença parcial', $3, $5, 'JUSTIFICADA', '{}', now())`,
      [aluno.id, turma.id, turma.rotulo, hoje, inicio],
    );
    const conflito = await chamar(administrador, publicar, "POST", {
      revisao: 1,
      inicio: hoje,
      confirmacao: semParcial.confirmacao,
    });
    expect(conflito.status).toBe(409);
    expect(await conflito.text()).toContain("frequência parcial");
    expect((await previa(1)).turmas).toHaveLength(1);
  });

  it("considera tempos vagos na numeração máxima das aulas publicadas", async () => {
    await ler(await chamar(administrador, caminho, "PUT", { revisao: 0, plano: plano() }));
    await banco.query(
      `insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo)
       select $1, i, '13:00', '13:50', array[1], false from generate_series(2, 96) as i`,
      [turma.id],
    );
    const resposta = await chamar(administrador, publicar, "POST", { revisao: 1, inicio });
    expect(resposta.status).toBe(400);
    expect(await resposta.text()).toContain("limite de 99");
  });

  it("bloqueia vigência sobre chamadas salvas e não apaga uma versão futura ao republicar", async () => {
    await ler(await chamar(administrador, caminho, "PUT", { revisao: 0, plano: plano() }));
    await banco.query("insert into frequencias (turma_id,dia,atualizado_em) values ($1,$2,now())", [
      turma.id,
      hoje,
    ]);
    expect(
      (await chamar(administrador, publicar, "POST", { revisao: 1, inicio: hoje })).status,
    ).toBe(409);
    const { confirmacao } = await previa(1);
    await ler(await chamar(administrador, publicar, "POST", { revisao: 1, inicio, confirmacao }));
    await ler(await chamar(administrador, caminho, "PUT", { revisao: 2, plano: plano() }));
    if (diaSeguinte(hoje, 1) < inicio)
      expect(
        (
          await chamar(administrador, publicar, "POST", {
            revisao: 3,
            inicio: diaSeguinte(hoje, 1),
          })
        ).status,
      ).toBe(409);
    const nova = await previa(3);
    await ler(
      await chamar(administrador, publicar, "POST", {
        revisao: 3,
        inicio,
        confirmacao: nova.confirmacao,
      }),
    );
    const horarios = (await turmasDaEscola()).find((t) => t.id === turma.id)?.horarios ?? [];
    expect(horariosDoDia(horarios, inicio)).toHaveLength(1);
    expect(horariosDoDia(horarios, anterior)).toHaveLength(1);
  });
});
