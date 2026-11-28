// Contratos das abas mensais de frequência: destino por mês, histórico legado,
// preparação idempotente e envio automático contra a Sheets API sintética.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { rotuloData } from "@/domain/frequencia";
import { diasDaPlanilhaMensal } from "@/domain/planilha-mensal";
import { CHAVE_TRAVA_FREQUENCIA } from "@/infra/trava-planilha-frequencia";
import { criarGoogleFalso, type GoogleFalso } from "../../helpers/google-falso";
import type { PreviaAntiga, ResolucaoAntiga } from "@/domain/planilha-legado";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const EMAIL_ADMIN = process.env.TESTE_ADMIN_EMAIL ?? "direcao@escola.exemplo";
const SENHA_ADMIN = process.env.TESTE_ADMIN_SENHA ?? "DirecaoFrequencia2026";
const LEGADA = "QA Mensal A";
const PERIODO = { de: "2026-09-30", ate: "2026-10-01" };
const MES_CALENDARIO = "2024-02";
const daSerie =
  "select id from turmas where serie_id in (select id from series where nome = 'QA Mensal')";

interface Mensal {
  aba: string;
  mes: string;
  turmaOriginalId: string;
  destino: string;
  criada: boolean;
  atualizada: boolean;
}

interface Plano {
  aba: string;
  turmaOriginalId: string;
  dias: string[];
  semEnvio: boolean;
  planoHashTurma: string;
}

interface Esquema {
  planilha: unknown;
  abas: unknown[];
  mapa: { aba: string; turmaOriginalId: string; mes?: string; destino?: string }[];
}

let banco: pg.Client;
let google: GoogleFalso;
let cookieAdmin = "";
let cookieCoordenacao = "";
const turmas = { A: "", B: "" };
const alunos = { A: "", B: "" };
const mensais: Record<string, Mensal> = {};

function chamar(
  caminho: string,
  metodo: "GET" | "POST" | "PATCH" | "DELETE" = "POST",
  corpo?: unknown,
  cookie = cookieAdmin,
) {
  return fetch(`${APP_URL}${caminho}`, {
    method: metodo,
    headers: {
      Origin: APP_URL,
      Cookie: cookie,
      ...(corpo === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
}

async function dados<T>(resposta: Response, status = 200): Promise<T> {
  expect(resposta.status).toBe(status);
  return (await resposta.json()) as T;
}

async function limpar() {
  await banco.query("delete from trabalhos where tipo = 'PLANILHA_MENSAL_PREPARAR'");
  await banco.query(
    "delete from tentativas_entrada where chave like 'planilha:%' || (select id::text from usuarios where email = $1)",
    [EMAIL_ADMIN],
  );
  await banco.query("delete from indices_chamada where planilha_id = 'planilha-sintetica'");
  await banco.query(
    "delete from feriados where nome like 'QA Mensal Calendário%' and dia between '2024-02-01' and '2024-02-29'",
  );
  await banco.query(`delete from sincronizacoes_planilha where turma_original_id in (${daSerie})`);
  await banco.query(
    `update integracoes_planilha set ativa = false, google_refresh_token = null,
       google_planilha_id = null, google_planilha_nome = null, esquema = null,
       assinatura_esquema = null, esquema_em = null, modo = 'CONSERVADOR',
       modo_completo_ate = null, envio_automatico = false where id = 'principal'`,
  );
  await banco.query(`delete from frequencias where turma_id in (${daSerie})`);
  await banco.query(`delete from alunos where turma_id in (${daSerie})`);
  await banco.query(`delete from turmas where id in (${daSerie})`);
  await banco.query("delete from series where nome = 'QA Mensal'");
}

function cabecalho(aba: string) {
  return Array.from({ length: 36 }, (_, indice) => google.valor(aba, 1, indice + 1));
}

function marca(aba: string, data: string) {
  const coluna = cabecalho(aba).indexOf(data) + 1;
  expect(coluna).toBeGreaterThan(0);
  return google.valor(aba, 2, coluna);
}

function preparar(mes: string, turmaOriginalId = turmas.A) {
  return chamar("/api/planilha/mensal", "POST", { turmaOriginalId, mes });
}

async function simular(periodo = PERIODO) {
  return dados<{ planos: Plano[] }>(
    await chamar("/api/planilha/simular", "POST", {
      turmaOriginalId: turmas.A,
      ...periodo,
    }),
  );
}

async function lerEsquema() {
  const { integracao } = await dados<{ integracao: { esquema: Esquema } }>(
    await chamar("/api/planilha", "GET"),
  );
  return integracao.esquema;
}

async function aplicar(plano: Plano, periodo = PERIODO, somenteAlteradas?: boolean) {
  return dados<{ resultados: { aba: string; resultado: string }[] }>(
    await chamar("/api/planilha/aplicar", "POST", {
      turmaOriginalId: turmas.A,
      aba: plano.aba,
      ...periodo,
      planoHashGeral: plano.planoHashTurma,
      ...(somenteAlteradas === undefined ? {} : { somenteAlteradas }),
    }),
  );
}

function planoDaAba(planos: Plano[], aba: string) {
  const plano = planos.find((item) => item.aba === aba);
  expect(plano).toBeDefined();
  if (!plano) throw new Error("Prévia mensal ausente.");
  return plano;
}

async function salvar(dia: string, faltas: string[], turmaId = turmas.A) {
  expect(
    (
      await chamar("/api/frequencias", "POST", {
        turmaId,
        dia,
        faltas,
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste sintético da planilha mensal",
      })
    ).status,
  ).toBe(200);
}

async function diaLivreDoCalendario(): Promise<string> {
  const ocupadas = await banco.query<{ dia: string }>(
    `select to_char(dia, 'YYYY-MM-DD') as dia from frequencias
      where dia between '2024-02-01' and '2024-02-29'
     union select to_char(dia, 'YYYY-MM-DD') as dia from frequencias_parciais
      where dia between '2024-02-01' and '2024-02-29'
     union select to_char(dia, 'YYYY-MM-DD') as dia from feriados
      where dia between '2024-02-01' and '2024-02-29'`,
  );
  const salvas = new Set(ocupadas.rows.map((linha) => linha.dia));
  const dia = diasDaPlanilhaMensal(MES_CALENDARIO)
    .slice(1, -1)
    .find((data) => !salvas.has(data));
  if (!dia) throw new Error("Data útil livre ausente na massa mensal de teste.");
  return dia;
}

async function restaurarFormatoAntigo(mensal: Mensal) {
  const datas = Array.from(
    { length: 31 },
    (_, indice) => `${String(indice + 1).padStart(2, "0")}/10/2026`,
  );
  const anterior = cabecalho(mensal.aba);
  const vinculos = google.vinculos(mensal.aba);
  const valores = [
    ["Aluno", "Turma atual", ...datas],
    ...vinculos.map(({ linha }) => [
      google.valor(mensal.aba, linha, 1),
      LEGADA,
      ...datas.map((dia) => {
        const coluna = anterior.indexOf(dia) + 1;
        return coluna ? google.valor(mensal.aba, linha, coluna) : "";
      }),
    ]),
  ];
  google.definirAba(mensal.aba, valores, {
    mensal: {
      turmaOriginalId: mensal.turmaOriginalId,
      mes: mensal.mes,
      geracao: mensal.destino.split(":")[2] ?? "",
      vinculos,
    },
  });
  const antiga = `${LEGADA} · 10-2026`;
  google.renomearAba(mensal.aba, antiga);
  const estrutura = await dados<{ planilha: unknown; abas: unknown[] }>(
    await chamar("/api/planilha/estrutura", "POST", {}),
  );
  const esquema = await lerEsquema();
  await dados(
    await chamar("/api/planilha/mapa", "POST", {
      ...estrutura,
      mapa: esquema.mapa.map((item) =>
        item.destino === mensal.destino ? { ...item, aba: antiga } : item,
      ),
    }),
  );
  return antiga;
}

beforeAll(async () => {
  banco = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await banco.connect();
  await limpar();
  google = await criarGoogleFalso();
  for (const perfil of ["admin", "coordenacao"]) {
    const entrada = await chamar("/api/auth/entrar", "POST", {
      login: perfil === "admin" ? EMAIL_ADMIN : "demo@escola.exemplo",
      senha: perfil === "admin" ? SENHA_ADMIN : "DemoFrequencia2026",
      lembrar: false,
    });
    expect(entrada.status).toBe(200);
    const cookie = entrada.headers.get("set-cookie")?.split(";")[0] ?? "";
    if (perfil === "admin") cookieAdmin = cookie;
    else cookieCoordenacao = cookie;
  }
  const { serie } = await dados<{ serie: { id: string } }>(
    await chamar("/api/series", "POST", { nome: "QA Mensal", ordem: 99 }),
    201,
  );
  for (const nome of ["A", "B"] as const) {
    const { turma } = await dados<{ turma: { id: string } }>(
      await chamar("/api/turmas", "POST", { serieId: serie.id, nome }),
      201,
    );
    turmas[nome] = turma.id;
    const { aluno } = await dados<{ aluno: { id: string } }>(
      await chamar("/api/alunos", "POST", {
        turmaId: turma.id,
        nome: `QA Mensal Aluno ${nome}`,
      }),
      201,
    );
    alunos[nome] = aluno.id;
  }
  google.definirAba(
    LEGADA,
    [
      ["Aluno", "Turma atual", "30/09/2026", "Total"],
      ["QA Mensal Aluno A", LEGADA, "", ""],
    ],
    { formulas: { D2: '=COUNTIF(C2:C2;"F")' } },
  );
  await google.conectar(banco);
  const estrutura = await dados<{ planilha: unknown; abas: unknown[] }>(
    await chamar("/api/planilha/estrutura", "POST", {}),
  );
  await dados(
    await chamar("/api/planilha/mapa", "POST", {
      ...estrutura,
      mapa: [{ aba: LEGADA, turmaOriginalId: turmas.A }],
    }),
  );
  await salvar("2026-09-30", [alunos.A]);
  await salvar("2026-10-01", []);
});

afterAll(async () => {
  if (banco) {
    await limpar();
    await banco.end();
  }
  if (google) await google.fechar();
});

describe("frequência organizada por turma e mês", () => {
  it("exige administração e valida o mês sem criar abas", async () => {
    const corpo = { turmaOriginalId: turmas.A, mes: "2026-09" };
    expect((await chamar("/api/planilha/mensal", "POST", corpo, "")).status).toBe(401);
    expect((await chamar("/api/planilha/mensal", "POST", corpo, cookieCoordenacao)).status).toBe(
      403,
    );
    for (const mes of ["2026-00", "2026-13", "2026-9", "setembro"]) {
      expect((await preparar(mes)).status).toBe(400);
    }
    expect(google.abas()).toEqual([LEGADA]);
  });

  it("impede reorganização durante outro envio da frequência", async () => {
    const antes = google.chamadas();
    await banco.query("begin");
    try {
      await banco.query("select pg_advisory_xact_lock($1::int, $2::int)", [
        CHAVE_TRAVA_FREQUENCIA.namespace,
        CHAVE_TRAVA_FREQUENCIA.recurso,
      ]);
      expect((await preparar("2026-09")).status).toBe(409);
      expect(google.chamadas()).toEqual(antes);
    } finally {
      await banco.query("rollback");
    }
    // Os preparos posteriores prosseguem normalmente após liberar a trava.
  });

  it("confirma o envio legado antes da preparação mensal", async () => {
    const periodo = { de: "2026-09-30", ate: "2026-09-30" };
    const previa = await simular(periodo);
    const resultado = await aplicar(planoDaAba(previa.planos, LEGADA), periodo);
    expect(resultado.resultados).toMatchObject([{ aba: LEGADA, resultado: "sucesso" }]);
    expect(marca(LEGADA, "30/09/2026")).toBe("F");
    expect((await simular(periodo)).planos[0]?.semEnvio).toBe(true);
  });

  it("informa a autorização revogada sem perder a sessão, o mapa ou as frequências", async () => {
    const esquema = await lerEsquema();
    const abas = google.abas();
    const chamadas = google.chamadas();
    google.recusarAutorizacao(true);
    try {
      const resposta = await preparar("2026-09");
      expect(await dados(resposta, 409)).toMatchObject({ codigo: "GOOGLE_RECONECTAR" });
      expect(await lerEsquema()).toEqual(esquema);
      expect(google.abas()).toEqual(abas);
      expect(google.chamadas()).toEqual(chamadas);
      expect(marca(LEGADA, "30/09/2026")).toBe("F");
      const frequencias = await banco.query("select id from frequencias where turma_id = $1", [
        turmas.A,
      ]);
      expect(frequencias.rows).toHaveLength(2);
    } finally {
      google.recusarAutorizacao(false);
    }
  });

  it("prepara meses recentes primeiro, com dias úteis e sem alterar a aba antiga", async () => {
    for (const [mes, nome, uteis] of [
      ["2026-09", "Setembro", "01 02 03 04 07 08 09 10 11 14 15 16 17 18 21 22 23 24 25 28 29 30"],
      ["2026-10", "Outubro", "01 02 05 06 07 08 09 12 13 14 15 16 19 20 21 22 23 26 27 28 29 30"],
    ] as const) {
      const mensal = await dados<Mensal>(await preparar(mes));
      mensais[mes] = mensal;
      expect(mensal).toMatchObject({
        aba: `${LEGADA} · ${nome}`,
        mes,
        turmaOriginalId: turmas.A,
        criada: true,
        atualizada: false,
      });
      expect(mensal.destino).toBeTruthy();
      const sufixo = `${mes.slice(5)}/${mes.slice(0, 4)}`;
      expect(cabecalho(mensal.aba).filter(Boolean)).toEqual([
        "Aluno",
        ...uteis.split(" ").map((dia) => `${dia}/${sufixo}`),
      ]);
      expect(google.valor(mensal.aba, 2, 1)).toBe("QA Mensal Aluno A");
      expect(google.vinculos(mensal.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
    }
    expect(google.abas()).toEqual([LEGADA, mensais["2026-10"]?.aba, mensais["2026-09"]?.aba]);
    expect(cabecalho(LEGADA).filter(Boolean)).toEqual([
      "Aluno",
      "Turma atual",
      "30/09/2026",
      "Total",
    ]);
    expect(marca(LEGADA, "30/09/2026")).toBe("F");
    expect(google.formulaDe(LEGADA, 2, 4)).toBe('=COUNTIF(C2:C2;"F")');
  });

  it("reutiliza o destino preparado e não duplica abas ou alunos", async () => {
    const antes = google.abas();
    const repetida = await dados<Mensal>(await preparar("2026-09"));
    expect(repetida).toMatchObject({
      ...mensais["2026-09"],
      criada: false,
      trabalhoId: expect.any(String),
    });
    expect(google.abas()).toEqual(antes);
    expect(google.vinculos(repetida.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
  });

  it("salva a mesma turma em meses distintos e recusa duplicidade do mesmo período", async () => {
    const esquema = await lerEsquema();
    const estrutura = await dados<Record<string, unknown>>(
      await chamar("/api/planilha/estrutura", "POST", {}),
    );
    const setembro = esquema.mapa.find((item) => item.mes === "2026-09");
    const outubro = esquema.mapa.find((item) => item.mes === "2026-10");
    expect(setembro?.turmaOriginalId).toBe(turmas.A);
    expect(outubro?.turmaOriginalId).toBe(turmas.A);
    expect(
      (
        await chamar("/api/planilha/mapa", "POST", {
          ...estrutura,
          mapa: [...esquema.mapa, setembro],
        })
      ).status,
    ).toBe(400);
    expect(
      (await chamar("/api/planilha/mapa", "POST", { ...estrutura, mapa: esquema.mapa })).status,
    ).toBe(200);
  });

  it("mantém uma única aba ao preparar o mesmo mês simultaneamente", async () => {
    const esquemaAnterior = await lerEsquema();
    const estruturaAnterior = await dados<Record<string, unknown>>(
      await chamar("/api/planilha/estrutura", "POST", {}),
    );
    const respostas = await Promise.all([
      preparar("2026-10", turmas.B),
      preparar("2026-10", turmas.B),
    ]);
    expect(respostas.some((resposta) => resposta.status === 200)).toBe(true);
    const repetida = await dados<Mensal>(await preparar("2026-10", turmas.B));
    expect(repetida).toMatchObject({ criada: false, turmaOriginalId: turmas.B, mes: "2026-10" });
    expect(google.abas().filter((nome) => nome === repetida.aba)).toHaveLength(1);
    expect(google.vinculos(repetida.aba)).toEqual([{ linha: 2, alunoId: alunos.B }]);
    // A leitura antiga não sobrescreve o mês preparado por outra sessão.
    expect(
      (
        await chamar("/api/planilha/mapa", "POST", {
          ...estruturaAnterior,
          mapa: esquemaAnterior.mapa,
        })
      ).status,
    ).toBe(409);
    const preservado = await lerEsquema();
    expect(preservado.mapa).toContainEqual({
      aba: repetida.aba,
      turmaOriginalId: turmas.B,
      mes: "2026-10",
      destino: repetida.destino,
    });
    expect(preservado.abas).toContainEqual(expect.objectContaining({ nome: repetida.aba }));
  });

  it("separa 30/09 e 01/10 e envia o mês novo mesmo com sucesso no legado", async () => {
    const setembro = mensais["2026-09"];
    const outubro = mensais["2026-10"];
    if (!setembro || !outubro) throw new Error("Abas mensais ausentes.");
    const previa = await simular();
    expect(previa.planos).toHaveLength(2);
    const planoSetembro = planoDaAba(previa.planos, setembro.aba);
    const planoOutubro = planoDaAba(previa.planos, outubro.aba);
    expect(planoSetembro.dias).toEqual(["2026-09-30"]);
    expect(planoOutubro.dias).toEqual(["2026-10-01"]);
    expect(planoSetembro.semEnvio).toBe(false);
    expect(planoOutubro.semEnvio).toBe(false);
    expect(
      (
        await chamar("/api/planilha/aplicar", "POST", {
          turmaOriginalId: turmas.A,
          aba: outubro.aba,
          ...PERIODO,
          planoHashGeral: planoSetembro.planoHashTurma,
        })
      ).status,
    ).toBe(409);
    expect((await aplicar(planoSetembro)).resultados).toMatchObject([
      { aba: setembro.aba, resultado: "sucesso" },
    ]);
    expect(marca(setembro.aba, "30/09/2026")).toBe("F");
    expect(marca(outubro.aba, "01/10/2026")).toBe("");
    expect((await aplicar(planoOutubro)).resultados).toMatchObject([
      { aba: outubro.aba, resultado: "sucesso" },
    ]);
    expect(marca(outubro.aba, "01/10/2026")).toBe("P");
    expect(cabecalho(setembro.aba)).not.toContain("01/10/2026");
    expect(cabecalho(outubro.aba)).not.toContain("30/09/2026");
    expect((await simular()).planos.every((plano) => plano.semEnvio)).toBe(true);
    const historico = await banco.query<{ destino: string | null }>(
      "select destino from sincronizacoes_planilha where turma_original_id = $1 and resultado = 'SUCESSO'",
      [turmas.A],
    );
    expect(historico.rows.map((item) => item.destino)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^frequencia:/),
        setembro.destino,
        outubro.destino,
      ]),
    );
  });

  it("recusa mês sem aba preparada em vez de enviar para o legado", async () => {
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    const resposta = await chamar("/api/planilha/simular", "POST", {
      turmaOriginalId: turmas.A,
      de: "2026-11-01",
      ate: "2026-11-30",
      somenteAlteradas: false,
    });
    expect(resposta.status).toBe(400);
    expect((await resposta.json()) as { error: string }).toMatchObject({
      error: expect.stringMatching(/prepar/i),
    });
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
    expect(cabecalho(LEGADA)).not.toContain("01/11/2026");
  });

  it("preserva uma aba manual com o nome mensal em vez de assumir sua autoria", async () => {
    const nome = "QA Mensal A · Novembro";
    google.definirAba(nome, [["Anotações da escola"], ["Conteúdo manual"]]);
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    expect((await preparar("2026-11")).status).toBe(409);
    expect(google.valor(nome, 2, 1)).toBe("Conteúdo manual");
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
  });

  it("bloqueia uma aba mensal com data de outro mês sem escrever", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    const ultimaColuna = cabecalho(outubro.aba).indexOf("30/10/2026") + 1;
    expect(ultimaColuna).toBeGreaterThan(0);
    google.definirValor(outubro.aba, 1, ultimaColuna, "30/09/2026");
    try {
      const resposta = await chamar("/api/planilha/simular", "POST", {
        turmaOriginalId: turmas.A,
        de: "2026-10-01",
        ate: "2026-10-01",
        somenteAlteradas: false,
      });
      expect(resposta.status).toBe(409);
      expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
      expect(marca(outubro.aba, "01/10/2026")).toBe("P");
    } finally {
      google.definirValor(outubro.aba, 1, ultimaColuna, "30/10/2026");
    }
    // A próxima conferência recupera o esquema após a correção manual.
    await dados(
      await chamar("/api/planilha/simular", "POST", {
        turmaOriginalId: turmas.A,
        de: "2026-10-01",
        ate: "2026-10-01",
        somenteAlteradas: false,
      }),
    );
  });

  it("envia a chamada de outubro somente à aba de outubro", async () => {
    const outubro = mensais["2026-10"];
    const setembro = mensais["2026-09"];
    if (!outubro || !setembro) throw new Error("Abas mensais ausentes.");
    await dados(await chamar("/api/planilha", "PATCH", { envioAutomatico: true }));
    await salvar("2026-10-02", [alunos.A]);
    await expect
      .poll(
        async () => {
          const registro = await banco.query<{ resultado: string }>(
            `select resultado from sincronizacoes_planilha where turma_original_id = $1
           and destino = $2 and de = '2026-10-02'::date order by criado_em desc limit 1`,
            [turmas.A, outubro.destino],
          );
          return registro.rows[0]?.resultado;
        },
        { timeout: 15_000 },
      )
      .toBe("SUCESSO");
    expect(marca(outubro.aba, "02/10/2026")).toBe("F");
    expect(cabecalho(setembro.aba)).not.toContain("02/10/2026");
    expect(cabecalho(LEGADA)).not.toContain("02/10/2026");
    expect(marca(setembro.aba, "30/09/2026")).toBe("F");
  });

  it("atualiza a aba antiga com dados e histórico de envio, preservando seu destino", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    const antiga = await restaurarFormatoAntigo(outubro);
    expect((await lerEsquema()).mapa).toContainEqual(expect.objectContaining({ aba: antiga }));
    expect(marca(antiga, "01/10/2026")).toBe("P");
    expect(marca(antiga, "02/10/2026")).toBe("F");
    // O descarte pedido das colunas de fim de semana não altera as datas úteis.
    google.definirValor(antiga, 2, cabecalho(antiga).indexOf("03/10/2026") + 1, "FJ");
    const atualizada = await dados<Mensal>(await preparar("2026-10"));
    mensais["2026-10"] = atualizada;
    expect(atualizada).toMatchObject({
      ...outubro,
      criada: false,
      atualizada: true,
      trabalhoId: expect.any(String),
    });
    expect(google.abas()).not.toContain(antiga);
    expect(marca(atualizada.aba, "01/10/2026")).toBe("P");
    expect(marca(atualizada.aba, "02/10/2026")).toBe("F");
    expect(cabecalho(atualizada.aba)).not.toContain("Turma atual");
    expect(cabecalho(atualizada.aba)).not.toContain("03/10/2026");
    expect(cabecalho(atualizada.aba)).not.toContain("04/10/2026");
    expect(google.vinculos(atualizada.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
    const esquema = await lerEsquema();
    expect(esquema.mapa.filter((item) => item.destino === outubro.destino)).toEqual([
      { aba: outubro.aba, mes: "2026-10", turmaOriginalId: turmas.A, destino: outubro.destino },
    ]);
    expect(esquema.abas).not.toContainEqual(expect.objectContaining({ nome: antiga }));
    const periodo = { de: "2026-10-01", ate: "2026-10-02" };
    expect((await simular(periodo)).planos.every((plano) => plano.semEnvio)).toBe(true);
    const escritas = google.chamadas().filter((acao) => acao === "gravar").length;
    expect(await dados<Mensal>(await preparar("2026-10"))).toMatchObject({
      ...atualizada,
      atualizada: false,
      trabalhoId: expect.any(String),
    });
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas);
  });

  it("não informa sucesso ao recusar atualização e confere uma resposta perdida", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    const antiga = await restaurarFormatoAntigo(outubro);
    const esquema = await lerEsquema();
    google.recusarGravacoes(true);
    try {
      expect((await preparar("2026-10")).ok).toBe(false);
      expect(google.abas()).toContain(antiga);
      expect(cabecalho(antiga)).toContain("Turma atual");
      expect(await lerEsquema()).toEqual(esquema);
    } finally {
      google.recusarGravacoes(false);
    }
    google.perderProximaResposta();
    const confirmada = await dados<Mensal>(await preparar("2026-10"));
    expect(confirmada).toMatchObject({
      aba: outubro.aba,
      destino: outubro.destino,
      criada: false,
      atualizada: true,
    });
    expect(google.abas()).not.toContain(antiga);
    expect(cabecalho(confirmada.aba)).not.toContain("Turma atual");
    expect(marca(confirmada.aba, "02/10/2026")).toBe("F");
  });

  it("envia o sábado registrado, preserva sua coluna e deixa um domingo antigo apenas no app", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    await dados(await chamar("/api/planilha", "PATCH", { envioAutomatico: false }));
    const antes = await dados<{ estado: { alteradasDepois: number } }>(
      await chamar("/api/planilha/estado", "GET"),
    );
    await salvar("2026-10-03", [alunos.A]);
    // A API não aceita mais chamada de domingo; a linha antiga entra direto no banco.
    await banco.query(
      "insert into frequencias (turma_id, dia, revisao, atualizado_em) values ($1, '2026-10-04', 1, now())",
      [turmas.A],
    );
    const pendente = await dados<{ estado: { alteradasDepois: number } }>(
      await chamar("/api/planilha/estado", "GET"),
    );
    expect(pendente.estado.alteradasDepois).toBe(antes.estado.alteradasDepois + 1);
    const periodo = { de: "2026-10-01", ate: "2026-10-04" };
    const previa = await dados<{ planos: Plano[] }>(
      await chamar("/api/planilha/simular", "POST", {
        turmaOriginalId: turmas.A,
        ...periodo,
        somenteAlteradas: false,
      }),
    );
    const plano = planoDaAba(previa.planos, outubro.aba);
    expect(plano.dias).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
    expect((await aplicar(plano, periodo, false)).resultados).toMatchObject([
      { aba: outubro.aba, resultado: "sucesso" },
    ]);
    expect(marca(outubro.aba, "03/10/2026")).toBe("F");
    expect(cabecalho(outubro.aba).filter(Boolean)).toEqual([
      "Aluno",
      ...diasDaPlanilhaMensal("2026-10", ["2026-10-03"]).map(rotuloData),
    ]);
    expect(cabecalho(outubro.aba)).not.toContain("04/10/2026");
    expect(cabecalho(outubro.aba)).not.toContain("Turma atual");
    const chamadas = await banco.query(
      "select dia from frequencias where turma_id = $1 and dia between '2026-10-03' and '2026-10-04'",
      [turmas.A],
    );
    expect(chamadas.rows).toHaveLength(2);
    const fimDeSemana = await simular({ de: "2026-10-03", ate: "2026-10-04" });
    expect(fimDeSemana.planos).toMatchObject([{ dias: [], semEnvio: true }]);
    const reparada = await dados<Mensal>(await preparar("2026-10"));
    expect(reparada.destino).toBe(outubro.destino);
    expect(marca(outubro.aba, "03/10/2026")).toBe("F");
    expect(cabecalho(outubro.aba)).not.toContain("04/10/2026");
    expect(cabecalho(outubro.aba)).not.toContain("10/10/2026");
    const depois = await dados<{ estado: { alteradasDepois: number } }>(
      await chamar("/api/planilha/estado", "GET"),
    );
    expect(depois.estado.alteradasDepois).toBe(antes.estado.alteradasDepois);
  });

  it("insere automaticamente somente o sábado registrado e mantém as marcas ao preparar", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    await dados(await chamar("/api/planilha", "PATCH", { envioAutomatico: true }));
    try {
      await salvar("2026-10-10", []);
      await expect
        .poll(
          async () => {
            const registro = await banco.query<{ resultado: string }>(
              `select resultado from sincronizacoes_planilha where turma_original_id = $1
               and destino = $2 and de = '2026-10-10'::date order by criado_em desc limit 1`,
              [turmas.A, outubro.destino],
            );
            const fila = await banco.query<{ estado: string }>(
              `select estado from fila_planilha where turma_id = $1 and dia = '2026-10-10'::date
               and tipo = 'FREQUENCIA' order by sequencia desc limit 1`,
              [turmas.A],
            );
            return `${registro.rows[0]?.resultado}:${fila.rows[0]?.estado}`;
          },
          { timeout: 15_000 },
        )
        .toBe("SUCESSO:CONCLUIDO");
      expect(marca(outubro.aba, "10/10/2026")).toBe("P");
      expect(cabecalho(outubro.aba).filter(Boolean)).toEqual([
        "Aluno",
        ...diasDaPlanilhaMensal("2026-10", ["2026-10-03", "2026-10-10"]).map(rotuloData),
      ]);
      expect(cabecalho(outubro.aba)).not.toContain("11/10/2026");
      expect(cabecalho(outubro.aba)).not.toContain("17/10/2026");
      await dados<Mensal>(await preparar("2026-10"));
      expect(marca(outubro.aba, "03/10/2026")).toBe("F");
      expect(marca(outubro.aba, "10/10/2026")).toBe("P");
    } finally {
      await dados(await chamar("/api/planilha", "PATCH", { envioAutomatico: false }));
    }
  });

  it("não libera sábados de outra origem nem recebe calendário externo no preparo", async () => {
    const preparada = await dados<Mensal>(
      await chamar("/api/planilha/mensal", "POST", {
        turmaOriginalId: turmas.B,
        mes: "2026-10",
        sabadosLetivos: ["2026-10-03", "2026-10-10"],
      }),
    );
    expect(cabecalho(preparada.aba)).not.toContain("03/10/2026");
    expect(cabecalho(preparada.aba)).not.toContain("10/10/2026");
    const previa = await dados<{ planos: Plano[] }>(
      await chamar("/api/planilha/simular", "POST", {
        turmaOriginalId: turmas.B,
        de: "2026-10-03",
        ate: "2026-10-04",
        somenteAlteradas: false,
        sabadosLetivos: ["2026-10-03"],
      }),
    );
    expect(previa.planos).toMatchObject([{ dias: [], semEnvio: true }]);
  });

  it("reenvia o histórico ao preparar novamente uma aba mensal excluída", async () => {
    const anterior = mensais["2026-09"];
    if (!anterior) throw new Error("Aba mensal ausente.");
    const periodo = { de: "2026-09-30", ate: "2026-09-30" };
    expect((await simular(periodo)).planos[0]?.semEnvio).toBe(true);
    expect(marca(anterior.aba, "30/09/2026")).toBe("F");

    google.removerAba(anterior.aba);
    const recriada = await dados<Mensal>(await preparar("2026-09"));
    mensais["2026-09"] = recriada;
    expect(recriada).toMatchObject({ aba: anterior.aba, criada: true });
    expect(recriada.destino).not.toBe(anterior.destino);
    expect(marca(recriada.aba, "30/09/2026")).toBe("");
    const previa = await simular(periodo);
    const plano = planoDaAba(previa.planos, recriada.aba);
    expect(plano.semEnvio).toBe(false);
    expect(plano.dias).toEqual(["2026-09-30"]);
    expect((await aplicar(plano, periodo)).resultados).toMatchObject([
      { aba: recriada.aba, resultado: "sucesso" },
    ]);
    expect(marca(recriada.aba, "30/09/2026")).toBe("F");
    expect((await simular(periodo)).planos[0]?.semEnvio).toBe(true);
    const historico = await banco.query<{ destino: string }>(
      `select destino from sincronizacoes_planilha where turma_original_id = $1
         and resultado = 'SUCESSO' and de = '2026-09-30'::date`,
      [turmas.A],
    );
    expect(historico.rows.map((item) => item.destino)).toEqual(
      expect.arrayContaining([anterior.destino, recriada.destino]),
    );
  });
  it("mantém aluno transferido na aba de origem sem recriar turma atual", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    await dados(await chamar(`/api/alunos/${alunos.A}`, "PATCH", { turmaId: turmas.B }));
    await salvar("2026-10-05", [alunos.A], turmas.B);
    const periodo = { de: "2026-10-05", ate: "2026-10-05" };
    const plano = planoDaAba((await simular(periodo)).planos, outubro.aba);
    expect((await aplicar(plano, periodo)).resultados).toMatchObject([
      { aba: outubro.aba, resultado: "sucesso" },
    ]);
    expect(marca(outubro.aba, "05/10/2026")).toBe("F");
    expect(google.vinculos(outubro.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
    expect(cabecalho(outubro.aba)).not.toContain("Turma atual");
    expect(await dados<Mensal>(await preparar("2026-10"))).toMatchObject({
      aba: outubro.aba,
      destino: outubro.destino,
      criada: false,
      atualizada: false,
    });
    const setembro = mensais["2026-09"];
    if (!setembro) throw new Error("Aba mensal ausente.");
    await salvar("2026-09-26", [alunos.A], turmas.B);
    const sabado = { de: "2026-09-26", ate: "2026-09-26" };
    const planoSabado = planoDaAba((await simular(sabado)).planos, setembro.aba);
    expect(planoSabado.dias).toEqual(["2026-09-26"]);
    expect((await aplicar(planoSabado, sabado)).resultados).toMatchObject([
      { aba: setembro.aba, resultado: "sucesso" },
    ]);
    expect(marca(setembro.aba, "26/09/2026")).toBe("F");
    await dados<Mensal>(await preparar("2026-09"));
    expect(marca(setembro.aba, "26/09/2026")).toBe("F");
  });
  it("ordena meses já existentes, preserva o conteúdo e mantém o envio histórico disponível", async () => {
    google.definirAba("QA Anotações", [["Anotações"], ["Preservar"]]);
    for (const [corpo, cookie, status] of [
      [{ mes: "2026-10" }, cookieCoordenacao, 403],
      [{ mes: "2026-13" }, cookieAdmin, 400],
      [{ mes: "2026-08" }, cookieAdmin, 409],
    ] as const)
      expect(
        (await chamar("/api/planilha/mensal/visibilidade", "POST", corpo, cookie)).status,
      ).toBe(status);
    expect(
      (await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-10" }, "")).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${APP_URL}/api/planilha/mensal/visibilidade`, {
          method: "POST",
          headers: {
            Origin: "https://origem-invalida.exemplo",
            Cookie: cookieAdmin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ mes: "2026-10" }),
        })
      ).status,
    ).toBe(403);
    expect(google.abasVisiveis()).toContain(LEGADA);
    const outubro = mensais["2026-10"]?.aba ?? "";
    const setembro = mensais["2026-09"]?.aba ?? "";
    google.moverAba(setembro, google.abas().indexOf(outubro));
    google.moverAba("QA Anotações", google.abas().indexOf(outubro));
    const posicaoManual = google.abas().indexOf("QA Anotações");
    const posicaoLegada = google.abas().indexOf(LEGADA);
    const nomesPreservados = [LEGADA, outubro, setembro, "QA Anotações"];
    const conteudoAntes = nomesPreservados.map((nome) => [
      google.linha(nome, 1),
      google.linha(nome, 2),
    ]);
    expect(google.abas().indexOf(setembro)).toBeLessThan(google.abas().indexOf(outubro));
    await dados(await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-10" }));
    expect(google.abas().indexOf(outubro)).toBeLessThan(google.abas().indexOf(setembro));
    expect(google.abas()[posicaoManual]).toBe("QA Anotações");
    expect(google.abas()[posicaoLegada]).toBe(LEGADA);
    expect(nomesPreservados.map((nome) => [google.linha(nome, 1), google.linha(nome, 2)])).toEqual(
      conteudoAntes,
    );
    expect(google.abasVisiveis().sort()).toEqual([...google.abas()].sort());
    expect(marca(LEGADA, "30/09/2026")).toBe("F");
    expect(google.formulaDe(LEGADA, 2, 4)).toBe('=COUNTIF(C2:C2;"F")');
    const previa = await dados<{ planos: Plano[] }>(
      await chamar("/api/planilha/simular", "POST", {
        turmaOriginalId: turmas.A,
        ...PERIODO,
        somenteAlteradas: false,
      }),
    );
    expect(previa.planos.map((plano) => plano.aba).sort()).toEqual([setembro, outubro].sort());
    const periodo = { de: "2026-09-30", ate: "2026-09-30" };
    expect(
      (
        await aplicar(
          planoDaAba(
            (
              await dados<{ planos: Plano[] }>(
                await chamar("/api/planilha/simular", "POST", {
                  turmaOriginalId: turmas.A,
                  ...periodo,
                  somenteAlteradas: false,
                }),
              )
            ).planos,
            setembro,
          ),
          periodo,
          false,
        )
      ).resultados,
    ).toMatchObject([{ aba: setembro, resultado: "sucesso" }]);
    expect(marca(setembro, "30/09/2026")).toBe("F");
    expect(google.abasVisiveis()).toContain(setembro);
    const ordem = google.abas();
    const escritas = google.chamadas().filter((acao) => acao === "gravar").length;
    await dados(await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-09" }));
    expect(google.abas()).toEqual(ordem);
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas);
    expect(google.abasVisiveis().sort()).toEqual([...google.abas()].sort());
    await dados(await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-10" }));
    google.removerAba("QA Anotações");
  });

  it("prepara sem feriado e recria a data liberada no envio da chamada", async () => {
    const dia = await diaLivreDoCalendario();
    const nome = "QA Mensal Calendário livre";
    const periodo = { de: dia, ate: dia };
    let feriadoCriado = false;
    await dados(await chamar("/api/planilha", "PATCH", { envioAutomatico: false }));
    try {
      await dados(await chamar("/api/calendario-letivo", "POST", { dia, nome }), 201);
      feriadoCriado = true;
      const preparada = await dados<Mensal>(await preparar(MES_CALENDARIO));
      expect(preparada).toMatchObject({ mes: MES_CALENDARIO, criada: true });
      const datas = diasDaPlanilhaMensal(MES_CALENDARIO, [], [dia]).map(rotuloData);
      expect(cabecalho(preparada.aba).filter(Boolean)).toEqual(["Aluno", ...datas]);
      expect(google.feriadosDaAba(preparada.aba)).toEqual([dia]);
      expect(google.vinculos(preparada.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
      const bloqueada = await dados<{ planos: Plano[] }>(
        await chamar("/api/planilha/simular", "POST", {
          turmaOriginalId: turmas.A,
          ...periodo,
          somenteAlteradas: false,
          feriados: [],
        }),
      );
      expect(bloqueada.planos).toMatchObject([{ dias: [], semEnvio: true }]);
      await dados(await chamar(`/api/calendario-letivo/${dia}`, "DELETE"));
      feriadoCriado = false;
      // O marcador da omissão mantém a aba válida após remover o feriado.
      expect(await dados<Mensal>(await preparar(MES_CALENDARIO))).toMatchObject({
        destino: preparada.destino,
        criada: false,
        atualizada: false,
      });
      expect(cabecalho(preparada.aba).filter(Boolean)).toEqual(["Aluno", ...datas]);
      const cadastro = await banco.query<{ turma_id: string }>(
        "select turma_id from alunos where id = $1",
        [alunos.A],
      );
      const turmaAtual = cadastro.rows[0]?.turma_id;
      if (!turmaAtual) throw new Error("Turma atual ausente na massa mensal de teste.");
      await salvar(dia, [alunos.A], turmaAtual);
      const previa = await simular(periodo);
      const plano = planoDaAba(previa.planos, preparada.aba);
      expect(plano.dias).toEqual([dia]);
      expect((await aplicar(plano, periodo)).resultados).toMatchObject([
        { aba: preparada.aba, resultado: "sucesso" },
      ]);
      expect(marca(preparada.aba, rotuloData(dia))).toBe("F");
      expect(cabecalho(preparada.aba).filter(Boolean)).toEqual([
        "Aluno",
        ...diasDaPlanilhaMensal(MES_CALENDARIO).map(rotuloData),
      ]);
      expect(
        cabecalho(preparada.aba).filter((valor) => valor && valor !== rotuloData(dia)),
      ).toEqual(["Aluno", ...datas]);
      expect(google.vinculos(preparada.aba)).toEqual([{ linha: 2, alunoId: alunos.A }]);
      const revisada = await dados<Mensal>(await preparar(MES_CALENDARIO));
      expect(revisada).toMatchObject({ destino: preparada.destino, atualizada: false });
      expect(marca(preparada.aba, rotuloData(dia))).toBe("F");
    } finally {
      if (feriadoCriado) await dados(await chamar(`/api/calendario-letivo/${dia}`, "DELETE"));
    }
  });

  it("recusa retirar feriado com lançamento manual e preserva a coluna", async () => {
    const dia = await diaLivreDoCalendario();
    const preparada = await dados<Mensal>(await preparar(MES_CALENDARIO));
    const coluna = cabecalho(preparada.aba).indexOf(rotuloData(dia)) + 1;
    expect(coluna).toBeGreaterThan(0);
    google.definirValor(preparada.aba, 2, coluna, "FJ");
    let feriadoCriado = false;
    try {
      await dados(
        await chamar("/api/calendario-letivo", "POST", {
          dia,
          nome: "QA Mensal Calendário manual",
        }),
        201,
      );
      feriadoCriado = true;
      const cabecalhoAnterior = cabecalho(preparada.aba);
      const vinculosAnteriores = google.vinculos(preparada.aba);
      const escritas = google.chamadas().filter((acao) => acao === "gravar").length;
      expect(await dados(await preparar(MES_CALENDARIO), 409)).toMatchObject({
        error: expect.stringContaining("Há registros na coluna de um feriado"),
      });
      expect(cabecalho(preparada.aba)).toEqual(cabecalhoAnterior);
      expect(marca(preparada.aba, rotuloData(dia))).toBe("FJ");
      expect(google.vinculos(preparada.aba)).toEqual(vinculosAnteriores);
      expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas);
      const cabecalhoRestante = cabecalhoAnterior.filter(
        (valor) => valor && valor !== rotuloData(dia),
      );
      const valoresRestantes = cabecalhoRestante.map((data) =>
        google.valor(preparada.aba, 2, cabecalhoAnterior.indexOf(data) + 1),
      );
      // A conferência manual libera somente esta coluna depois de retirar seu conteúdo.
      google.definirValor(preparada.aba, 2, coluna, "");
      expect(await dados<Mensal>(await preparar(MES_CALENDARIO))).toMatchObject({
        destino: preparada.destino,
        criada: false,
        atualizada: true,
      });
      expect(cabecalho(preparada.aba).filter(Boolean)).toEqual(cabecalhoRestante);
      expect(
        cabecalhoRestante.map((_, indice) => google.valor(preparada.aba, 2, indice + 1)),
      ).toEqual(valoresRestantes);
      expect(google.feriadosDaAba(preparada.aba)).toContain(dia);
    } finally {
      if (feriadoCriado) await dados(await chamar(`/api/calendario-letivo/${dia}`, "DELETE"));
    }
  });
  it("lista meses com links diretos sem escrever e protege o acesso administrativo", async () => {
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    const catalogo = await dados<{
      abas: { mes: string; url: string }[];
      legadas: { aba: string }[];
    }>(await chamar("/api/planilha/mensal/visibilidade", "GET"));
    expect(catalogo.abas.some((aba) => aba.mes === "2026-09")).toBe(true);
    expect(
      catalogo.abas.every((aba) =>
        /^https:\/\/docs\.google\.com\/spreadsheets\/d\/planilha-sintetica\/edit#gid=\d+$/.test(
          aba.url,
        ),
      ),
    ).toBe(true);
    expect(catalogo.legadas).toEqual(
      expect.arrayContaining([expect.objectContaining({ aba: LEGADA })]),
    );
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
    for (const [cookie, status] of [
      ["", 401],
      [cookieCoordenacao, 403],
    ] as const) {
      expect(
        (await chamar("/api/planilha/mensal/visibilidade", "GET", undefined, cookie)).status,
      ).toBe(status);
      expect(
        (await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA }, cookie)).status,
      ).toBe(status);
    }
    expect(
      (await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA, impressao: "injetada" }))
        .status,
    ).toBe(400);
    const negada = await fetch(`${APP_URL}/api/planilha/mensal/legado`, {
      method: "POST",
      headers: {
        Origin: "https://origem-invalida.exemplo",
        Cookie: cookieAdmin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ aba: LEGADA }),
    });
    expect(negada.status).toBe(403);
  });
  it("preserva conteúdo especial e abas sem vínculo", async () => {
    expect(
      (await chamar("/api/planilha/mensal/legado", "POST", { aba: "QA Não mapeada" })).status,
    ).toBe(409);
    const { previa } = await dados<{
      previa: { planoHash: string; complementos: { formulas: number } };
    }>(await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA }));
    expect(previa.complementos.formulas).toBe(1);
    expect(
      (
        await chamar("/api/planilha/mensal/legado", "POST", {
          aba: LEGADA,
          planoHash: previa.planoHash,
        })
      ).status,
    ).toBe(409);
    expect(google.abas()).toContain(LEGADA);
  });
  it("move duas datas antigas para seus meses e só então retira a aba sem mês", async () => {
    // Um vínculo explícito permite conferir o legado anterior ao OAuth, sem autoria.
    google.definirAba(
      LEGADA,
      [
        ["Aluno", "30/09/2026", "01/10/2026", "Total"],
        ["QA Mensal Aluno A", "FJ", "P", "1"],
      ],
      { formulas: { D2: '=COUNTIF(B2:C2;"FJ")' }, notas: { A2: "QA Nota original" } },
    );
    const setembro = mensais["2026-09"]?.aba ?? "";
    const outubro = mensais["2026-10"]?.aba ?? "";
    google.definirValor(setembro, 2, cabecalho(setembro).indexOf("30/09/2026") + 1, "");
    google.definirValor(outubro, 2, cabecalho(outubro).indexOf("01/10/2026") + 1, "");
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    const { previa } = await dados<{
      previa: { planoHash: string; preenchidas: number; destinos: unknown[] };
    }>(await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA }));
    expect(previa.preenchidas).toBe(2);
    expect(previa.destinos).toHaveLength(2);
    expect(google.abas()).toContain(LEGADA);
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
    const confirmar = (planoHash: string, opcoes: object = {}) =>
      chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA, planoHash, ...opcoes });
    expect((await confirmar(previa.planoHash)).status).toBe(409);
    expect((await confirmar(previa.planoHash, { descartarComplementos: true })).status).toBe(400);
    expect(
      (
        await confirmar(previa.planoHash, {
          descartarComplementos: true,
          senha: "QA senha incorreta",
        })
      ).status,
    ).toBe(400);
    expect(google.abas()).toContain(LEGADA);
    google.definirNota(LEGADA, 2, 1, "QA Nota corrigida sem mudar a posição");
    expect(
      (await confirmar(previa.planoHash, { descartarComplementos: true, senha: SENHA_ADMIN }))
        .status,
    ).toBe(409);
    google.definirValor(LEGADA, 2, 2, "F");
    expect(
      (
        await chamar("/api/planilha/mensal/legado", "POST", {
          aba: LEGADA,
          planoHash: previa.planoHash,
        })
      ).status,
    ).toBe(409);
    const atualizada = await dados<{ previa: { planoHash: string } }>(
      await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA }),
    );
    await dados(
      await confirmar(atualizada.previa.planoHash, {
        descartarComplementos: true,
        senha: SENHA_ADMIN,
      }),
    );
    expect(google.abas()).not.toContain(LEGADA);
    expect(marca(setembro, "30/09/2026")).toBe("F");
    expect(marca(outubro, "01/10/2026")).toBe("P");
    expect((await lerEsquema()).mapa.some((aba) => aba.aba === LEGADA)).toBe(false);
    expect(
      (
        await chamar("/api/planilha/mensal/legado", "POST", {
          aba: LEGADA,
          planoHash: atualizada.previa.planoHash,
        })
      ).status,
    ).toBe(409);
  });

  it("resolve homônimo e marcas divergentes com nova prévia, senha e confirmação atômica", async () => {
    google.definirAba(LEGADA, [
      ["Aluno", "30/09/2026", "01/10/2026"],
      ["QA Mensal Aluno A", "FJ", "P"],
    ]);
    const estrutura = await dados<{ planilha: unknown; abas: unknown[] }>(
      await chamar("/api/planilha/estrutura", "POST", {}),
    );
    const esquema = await lerEsquema();
    await dados(
      await chamar("/api/planilha/mapa", "POST", {
        ...estrutura,
        mapa: [...esquema.mapa, { aba: LEGADA, turmaOriginalId: turmas.A }],
      }),
    );
    const setembro = mensais["2026-09"]?.aba ?? "";
    const outubro = mensais["2026-10"]?.aba ?? "";
    const colunaSetembro = cabecalho(setembro).indexOf("30/09/2026") + 1;
    const colunaOutubro = cabecalho(outubro).indexOf("01/10/2026") + 1;
    google.definirValor(setembro, 2, colunaSetembro, "F");
    google.definirValor(outubro, 2, colunaOutubro, "F");
    google.definirValor(outubro, 3, 1, "QA Mensal Aluno A");
    google.definirValor(outubro, 3, colunaOutubro, "FJ");
    type Previa = PreviaAntiga & { planoHash: string };
    const conferir = async (resolucoes: ResolucaoAntiga[] = []) =>
      (
        await dados<{ previa: Previa }>(
          await chamar("/api/planilha/mensal/legado", "POST", { aba: LEGADA, resolucoes }),
        )
      ).previa;
    const bloqueada = await conferir();
    expect(bloqueada.totalPendencias).toBe(2);
    expect(bloqueada.pendencias).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: "aluno",
          aluno: "QA Mensal Aluno A",
          opcoes: [expect.objectContaining({ linha: 2 }), expect.objectContaining({ linha: 3 })],
        }),
        expect.objectContaining({
          tipo: "frequencia",
          dia: "2026-09-30",
          antiga: "FJ",
          mensal: "F",
        }),
      ]),
    );
    expect(
      (
        await chamar("/api/planilha/mensal/legado", "POST", {
          aba: LEGADA,
          planoHash: bloqueada.planoHash,
        })
      ).status,
    ).toBe(409);
    const resolucoes: ResolucaoAntiga[] = [
      { tipo: "aluno", mes: "2026-10", linhaAntiga: 2, linhaMensal: 2 },
      { tipo: "frequencia", mes: "2026-09", celulaAntiga: "B2", manter: "antiga" },
      { tipo: "frequencia", mes: "2026-10", celulaAntiga: "C2", manter: "mensal" },
    ];
    const previa = await conferir(resolucoes);
    expect(previa).toMatchObject({
      totalPendencias: 0,
      substituidas: 1,
      mantidas: 1,
      resolucoesAplicadas: 3,
    });
    const confirmar = (extra: object = {}) =>
      chamar("/api/planilha/mensal/legado", "POST", {
        aba: LEGADA,
        planoHash: previa.planoHash,
        resolucoes,
        ...extra,
      });
    expect((await confirmar()).status).toBe(400);
    expect((await confirmar({ resolucoes: [] })).status).toBe(409);
    expect((await confirmar({ resolucoes: [...resolucoes, resolucoes[0]] })).status).toBe(400);
    expect((await confirmar({ senha: "QA Incorreta" })).status).toBe(400);
    expect(google.abas()).toContain(LEGADA);
    const escritas = google.chamadas().filter((acao) => acao === "gravar").length;
    await dados(await confirmar({ senha: SENHA_ADMIN }));
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas + 1);
    expect(google.abas()).not.toContain(LEGADA);
    expect(google.valor(setembro, 2, colunaSetembro)).toBe("FJ");
    expect(google.valor(outubro, 2, colunaOutubro)).toBe("F");
    expect(google.valor(outubro, 3, colunaOutubro)).toBe("FJ");
  });
  it("recoloca o dia 28 antes do 29 no preparo, preservando colunas completas e posições manuais", async () => {
    const outubro = mensais["2026-10"];
    if (!outubro) throw new Error("Aba mensal ausente.");
    const original = cabecalho(outubro.aba).filter(Boolean);
    const coluna28 = original.indexOf("28/10/2026") + 1;
    const coluna29 = original.indexOf("29/10/2026") + 1;
    expect(coluna28).toBeGreaterThan(0);
    expect(coluna29).toBeGreaterThan(coluna28);
    google.definirValor(outubro.aba, 2, coluna28, "F");
    google.definirNota(outubro.aba, 2, coluna28, "QA Nota de 28/10");
    google.definirValor(outubro.aba, 2, coluna29, "FJ");
    google.definirFormula(outubro.aba, 2, coluna29, '="FJ"');
    // Reproduz a coluna retroativa acrescentada depois dos dias já existentes.
    google.moverColuna(outubro.aba, coluna28, original.length);
    const manual = original.length + 1;
    const posicaoManual = coluna28 + 1;
    google.definirValor(outubro.aba, 1, manual, "QA Observações");
    google.definirValor(outubro.aba, 2, manual, "QA Complemento");
    google.definirNota(outubro.aba, 2, manual, "QA Nota manual");
    google.moverColuna(outubro.aba, manual, posicaoManual);
    const esperado = [...original];
    esperado.splice(posicaoManual - 1, 0, "QA Observações");
    expect(cabecalho(outubro.aba).indexOf("29/10/2026")).toBeLessThan(
      cabecalho(outubro.aba).indexOf("28/10/2026"),
    );
    const vinculos = google.vinculos(outubro.aba);
    const escritas = google.chamadas().filter((acao) => acao === "gravar").length;
    google.perderProximaResposta();
    expect(await dados<Mensal>(await preparar("2026-10"))).toMatchObject({
      destino: outubro.destino,
      criada: false,
      atualizada: true,
    });
    expect(cabecalho(outubro.aba).filter(Boolean)).toEqual(esperado);
    expect(marca(outubro.aba, "28/10/2026")).toBe("F");
    expect(marca(outubro.aba, "29/10/2026")).toBe("FJ");
    const atual28 = esperado.indexOf("28/10/2026") + 1;
    const atual29 = esperado.indexOf("29/10/2026") + 1;
    expect(google.notaDe(outubro.aba, 2, atual28)).toBe("QA Nota de 28/10");
    expect(google.formulaDe(outubro.aba, 2, atual29)).toBe('="FJ"');
    expect(google.valor(outubro.aba, 2, posicaoManual)).toBe("QA Complemento");
    expect(google.notaDe(outubro.aba, 2, posicaoManual)).toBe("QA Nota manual");
    expect(google.vinculos(outubro.aba)).toEqual(vinculos);
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas + 1);
    expect(await dados<Mensal>(await preparar("2026-10"))).toMatchObject({
      destino: outubro.destino,
      criada: false,
      atualizada: false,
    });
    expect(cabecalho(outubro.aba).filter(Boolean)).toEqual(esperado);
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(escritas + 1);
  });

  it("cria um único Google Docs, atualiza os meses e preserva texto manual", async () => {
    const rota = "/api/planilha/mensal/indice";
    for (const cookie of ["", cookieCoordenacao]) {
      expect((await chamar(rota, "GET", undefined, cookie)).status).toBe(cookie ? 403 : 401);
      expect((await chamar(rota, "POST", {}, cookie)).status).toBe(cookie ? 403 : 401);
    }
    expect(
      (await chamar(rota, "POST", { documentoUrl: "https://fora.exemplo/arquivo" })).status,
    ).toBe(400);
    const indevida = await fetch(`${APP_URL}${rota}`, {
      method: "POST",
      headers: {
        Origin: "https://fora.exemplo",
        Cookie: cookieAdmin,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(indevida.status).toBe(403);
    expect(
      (
        await chamar(rota, "POST", {
          documentoUrl: "https://docs.google.com/document/d/documento-qa-inexistente/edit",
        })
      ).status,
    ).toBe(409);
    expect(google.documentos()).toHaveLength(0);
    expect(await dados(await chamar(rota, "GET"))).toEqual({ url: null, pendente: false });
    const antes = google.chamadas().filter((acao) => acao === "gravar").length;
    const criado = await dados<{ url: string }>(await chamar(rota, "POST", {}));
    expect(criado.url).toMatch(/^https:\/\/docs\.google\.com\/document\/d\/documento-qa-1\/edit$/);
    expect(google.documentos()).toEqual(["documento-qa-1"]);
    const documento = google.documento("documento-qa-1");
    expect(documento?.texto).toContain("Índice das chamadas");
    expect(documento?.texto.indexOf("Outubro de 2026")).toBeLessThan(
      documento?.texto.indexOf("Setembro de 2026") ?? 0,
    );
    const links = documento?.pedidos.filter((pedido) => pedido.updateTextStyle) ?? [];
    expect(links.length).toBeGreaterThan(1);
    expect(JSON.stringify(links)).toContain(
      "https://docs.google.com/spreadsheets/d/planilha-sintetica/edit#gid=",
    );
    expect(await dados(await chamar(rota, "POST", {}))).toEqual({ ...criado, pendente: false });
    expect(google.chamadas().filter((acao) => acao === "gravar_documento")).toHaveLength(1);
    expect(google.chamadas().filter((acao) => acao === "gravar")).toHaveLength(antes);
    await dados(await preparar("2026-08"));
    await dados(await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-10" }));
    expect(google.documento("documento-qa-1")?.texto).toContain("Agosto de 2026");
    expect(google.documentos()).toHaveLength(1);
    const manual = `${google.documento("documento-qa-1")?.texto}QA Nota manual\n`;
    google.editarDocumento("documento-qa-1", manual);
    expect((await chamar(rota, "POST", {})).status).toBe(409);
    const visibilidade = await dados<{ avisoIndice: string }>(
      await chamar("/api/planilha/mensal/visibilidade", "POST", { mes: "2026-10" }),
    );
    expect(visibilidade.avisoIndice).toContain("editado");
    expect(google.documento("documento-qa-1")?.texto).toBe(manual);
  });

  it("libera o vínculo quando o documento do índice some do Drive", async () => {
    const rota = "/api/planilha/mensal/indice";
    await banco.query("delete from indices_chamada where planilha_id = 'planilha-sintetica'");
    await dados(await chamar(rota, "POST", {}));
    const id = google.documentos().at(-1);
    if (!id) throw new Error("Documento do índice ausente.");
    google.removerDocumento(id);
    expect((await chamar(rota, "POST", {})).status).toBe(409);
    expect(await dados(await chamar(rota, "GET"))).toEqual({ url: null, pendente: true });
    const recriado = await dados<{ url: string }>(await chamar(rota, "POST", { recriar: true }));
    expect(recriado.url).toContain("documento-qa-");
    expect(await dados(await chamar(rota, "GET"))).toEqual({
      url: recriado.url,
      pendente: false,
    });
  });

  it("recupera criação incerta sem duplicar o documento e não repete uma recusa", async () => {
    const rota = "/api/planilha/mensal/indice";
    await banco.query("delete from indices_chamada where planilha_id = 'planilha-sintetica'");
    google.falharCriacaoDocumento(403);
    expect((await chamar(rota, "POST", {})).status).toBe(502);
    expect(await dados(await chamar(rota, "GET"))).toEqual({ url: null, pendente: false });
    const anteriores = google.documentos().length;
    google.falharCriacaoDocumento("perder");
    expect((await chamar(rota, "POST", {})).status).toBe(502);
    expect(google.documentos()).toHaveLength(anteriores + 1);
    expect(await dados(await chamar(rota, "GET"))).toEqual({ url: null, pendente: true });
    google.falharCriacaoDocumento(null);
    expect((await chamar(rota, "POST", {})).status).toBe(409);
    expect(google.documentos()).toHaveLength(anteriores + 1);
    const id = google.documentos().at(-1);
    const documentoUrl = `https://docs.google.com/document/u/0/d/${id}/edit`;
    expect(await dados(await chamar(rota, "POST", { documentoUrl }))).toEqual({
      url: `https://docs.google.com/document/d/${id}/edit`,
      pendente: false,
    });
    expect(google.documentos()).toHaveLength(anteriores + 1);
    expect((await chamar(rota, "POST", { recriar: true })).status).toBe(409);
    await banco.query("delete from indices_chamada where planilha_id = 'planilha-sintetica'");
    google.falharCriacaoDocumento(503);
    expect((await chamar(rota, "POST", {})).status).toBe(502);
    expect((await chamar(rota, "POST", {})).status).toBe(409);
    google.falharCriacaoDocumento(null);
    await dados(await chamar(rota, "POST", { recriar: true }));
    expect(google.documentos()).toHaveLength(anteriores + 2);
  });
});
