// Contratos da integração com Google Planilhas, contra a Sheets API sintética
// com a planilha em memória e autorização OAuth simulada.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { criarGoogleFalso, type GoogleFalso } from "../../helpers/google-falso";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const EMAIL_ADMIN = process.env.TESTE_ADMIN_EMAIL ?? "direcao@escola.exemplo";
const SENHA_ADMIN = process.env.TESTE_ADMIN_SENHA ?? "DirecaoFrequencia2026";
const DIA = "2026-09-10";

let cookieAdmin = "";
let banco: pg.Client | null = null;
let google: GoogleFalso | null = null;
let serieId = "";
let turmaAId = "";
let aulaId = "";
let alunoBId = "";

async function conectarBanco(): Promise<pg.Client | null> {
  const conexao = process.env.DATABASE_URL;
  if (!conexao || !conexao.startsWith("postgresql://")) return null;
  const cliente = new pg.Client({ connectionString: conexao });
  await cliente.connect();
  return cliente;
}

async function limparMassa() {
  if (!banco) return;
  await banco.query(
    "delete from sincronizacoes_planilha where turma_original_id in (select id from turmas where serie_id in (select id from series where nome = 'QP Ano'))",
  );
  await banco.query(
    `insert into integracoes_planilha (id, ativa, modo, atualizado_em)
     values ('principal', false, 'CONSERVADOR', now())
     on conflict (id) do update set
       ativa = false,
       google_refresh_token = null, google_planilha_id = null, google_planilha_nome = null,
       esquema = null,
       assinatura_esquema = null,
       esquema_em = null,
       envio_automatico = false,
       modo = 'CONSERVADOR',
       modo_completo_ate = null,
       atualizado_em = now()`,
  );
  await banco.query(
    "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = 'QP Ano'))",
  );
  await banco.query("delete from alunos where nome like 'QP %'");
  await banco.query(
    "delete from turmas where serie_id in (select id from series where nome = 'QP Ano')",
  );
  await banco.query("delete from series where nome = 'QP Ano'");
}

async function requisicao(caminho: string, opcoes: RequestInit = {}): Promise<Response> {
  const cabecalhos = new Headers(opcoes.headers);
  cabecalhos.set("Origin", APP_URL);
  if (opcoes.body) cabecalhos.set("Content-Type", "application/json");
  return fetch(`${APP_URL}${caminho}`, { ...opcoes, headers: cabecalhos });
}

async function autenticado(caminho: string, opcoes: RequestInit = {}): Promise<Response> {
  const cabecalhos = new Headers(opcoes.headers);
  cabecalhos.set("Origin", APP_URL);
  cabecalhos.set("Cookie", cookieAdmin);
  if (opcoes.body) cabecalhos.set("Content-Type", "application/json");
  return fetch(`${APP_URL}${caminho}`, { ...opcoes, headers: cabecalhos });
}

async function json<T>(resposta: Response): Promise<T> {
  return (await resposta.json()) as T;
}

beforeAll(async () => {
  banco = await conectarBanco();
  await limparMassa();
  google = await criarGoogleFalso();

  const entrada = await requisicao("/api/auth/entrar", {
    method: "POST",
    body: JSON.stringify({ email: EMAIL_ADMIN, senha: SENHA_ADMIN }),
  });
  cookieAdmin = entrada.headers.get("set-cookie")?.split(";")[0] ?? "";

  const serie = await autenticado("/api/series", {
    method: "POST",
    body: JSON.stringify({ nome: "QP Ano", ordem: 90 }),
  });
  serieId = ((await json<{ serie: { id: string } }>(serie)).serie ?? { id: "" }).id;

  const turmaA = await json<{ turma: { id: string; horarios: { id: string }[] } }>(
    await autenticado("/api/turmas", {
      method: "POST",
      body: JSON.stringify({ serieId, nome: "A" }),
    }),
  );
  turmaAId = turmaA.turma.id;
  aulaId = turmaA.turma.horarios[0]?.id ?? "";

  await autenticado("/api/alunos", {
    method: "POST",
    body: JSON.stringify({ nome: "QP Alice", turmaId: turmaAId }),
  });

  const alunoB = await json<{ aluno: { id: string } }>(
    await autenticado("/api/alunos", {
      method: "POST",
      body: JSON.stringify({
        nome: "QP Bruno",
        turmaId: turmaAId,
      }),
    }),
  );
  alunoBId = alunoB.aluno.id;

  await autenticado("/api/frequencias", {
    method: "POST",
    body: JSON.stringify({
      dia: DIA,
      turmaId: turmaAId,
      revisao: 0,
      confirmarHistorico: true,
      motivo: "Teste sintético da integração com a planilha",
      faltas: [{ alunoId: alunoBId, horarios: [aulaId] }],
    }),
  });

  google.definirAba(
    "QP Ano A",
    [
      ["Aluno", "Turma atual", "10/09/2026", "Total"],
      ["QP Alice", "QP Ano A", "P", ""],
      ["QP Bruno", "QP Ano A", "", ""],
    ],
    { formulas: { D2: '=CONT.SE(C2:C3;"F")' } },
  );
});

afterAll(async () => {
  await autenticado("/api/planilha/desconectar", {
    method: "POST",
    body: JSON.stringify({}),
  }).catch(() => undefined);
  await limparMassa();
  await google?.fechar();
  if (banco) await banco.end();
});

describe("integração com a planilha", () => {
  it("coordenação não configura a integração", async () => {
    const entrada = await requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({
        email: "demo@escola.exemplo",
        senha: "DemoFrequencia2026",
        lembrar: false,
      }),
    });
    const cookieCoord = entrada.headers.get("set-cookie")?.split(";")[0] ?? "";
    const resposta = await fetch(`${APP_URL}/api/planilha`, {
      headers: { Cookie: cookieCoord, Origin: APP_URL },
    });
    expect(resposta.status).toBe(403);
  });

  it("usa a planilha autorizada pela conta Google", async () => {
    if (!google || !banco) throw new Error("Google sintético indisponível.");
    await google.conectar(banco);
    const resposta = await autenticado("/api/planilha");
    expect(resposta.status).toBe(200);
    const dados = await json<{ integracao: Record<string, unknown> }>(resposta);
    expect(dados.integracao.googleConectado).toBe(true);
    for (const campo of ["endpoint", "token", "versaoScript", "provedor"])
      expect(dados.integracao).not.toHaveProperty(campo);
  });

  it("as rotas antigas de publicação e segredo não existem", async () => {
    for (const base of ["planilha", "planilha-saidas"])
      for (const caminho of ["token", "testar"])
        expect(
          (await autenticado(`/api/${base}/${caminho}`, { method: "POST", body: "{}" })).status,
        ).toBe(404);
  });

  it("recusa configuração antiga sem trocar a conexão Google", async () => {
    expect(
      (
        await autenticado("/api/planilha", {
          method: "PATCH",
          body: JSON.stringify({ endpoint: "https://exemplo.invalid/exec" }),
        })
      ).status,
    ).toBe(400);
  });

  it("exige estrutura salva antes de habilitar o envio automático", async () => {
    const resposta = await autenticado("/api/planilha", {
      method: "PATCH",
      body: JSON.stringify({ envioAutomatico: true }),
    });
    expect(resposta.status).toBe(409);
    const estado = await json<{ integracao: { envioAutomatico: boolean } }>(
      await autenticado("/api/planilha"),
    );
    expect(estado.integracao.envioAutomatico).toBe(false);
  });

  it("confere a apresentação sem escrever e aplica só após a confirmação", async () => {
    const corpo = { aba: "QP Ano A" };
    const chamadas = google?.chamadas().filter((acao) => acao === "gravar").length ?? 0;
    const resposta = await autenticado("/api/planilha/organizar", {
      method: "POST",
      body: JSON.stringify(corpo),
    });
    expect(resposta.status).toBe(200);
    const dados = await json<{ previa: { planoHash: string; colunas: { rotulo: string }[] } }>(
      resposta,
    );
    expect(dados.previa.colunas.some((coluna) => coluna.rotulo === "Aluno")).toBe(true);
    expect(google?.chamadas().filter((acao) => acao === "gravar").length).toBe(chamadas);
    const confirmado = await autenticado("/api/planilha/organizar", {
      method: "POST",
      body: JSON.stringify({ ...corpo, planoHash: dados.previa.planoHash }),
    });
    expect(confirmado.status).toBe(200);
    expect(google?.chamadas().filter((acao) => acao === "gravar").length).toBe(chamadas + 1);
    expect(google?.valor("QP Ano A", 2, 1)).toBe("QP Alice");
  });

  it("recusa uma autorização Google revogada sem escrever", async () => {
    google?.recusarAutorizacao(true);
    const antes = google?.chamadas().filter((acao) => acao === "gravar").length;
    const leitura = await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" });
    expect(leitura.status).toBe(409);
    expect(await leitura.json()).toMatchObject({ codigo: "GOOGLE_RECONECTAR" });
    expect(google?.chamadas().filter((acao) => acao === "gravar").length).toBe(antes);
    google?.recusarAutorizacao(false);
  });

  it("lê a estrutura e salva o mapa por turma de origem", async () => {
    const estrutura = await autenticado("/api/planilha/estrutura", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(estrutura.status).toBe(200);
    const dados = await json<{
      conferenciaHash: string;
      planilha: { nome: string; url: string; fuso: string };
      abas: unknown[];
      sugestoes: { aba: string; turmaOriginalId: string | null }[];
    }>(estrutura);
    expect(dados.abas).toHaveLength(1);
    const sugestao = dados.sugestoes.find((item) => item.aba === "QP Ano A");
    expect(sugestao?.turmaOriginalId).toBe(turmaAId);

    const repetido = await autenticado("/api/planilha/mapa", {
      method: "POST",
      body: JSON.stringify({
        conferenciaHash: dados.conferenciaHash,
        planilha: dados.planilha,
        abas: dados.abas,
        mapa: [
          { aba: "QP Ano A", turmaOriginalId: turmaAId },
          { aba: "QP Ano A", turmaOriginalId: turmaAId },
        ],
      }),
    });
    expect(repetido.status).toBe(400);

    const salvo = await autenticado("/api/planilha/mapa", {
      method: "POST",
      body: JSON.stringify({
        conferenciaHash: dados.conferenciaHash,
        planilha: dados.planilha,
        abas: dados.abas,
        mapa: [{ aba: "QP Ano A", turmaOriginalId: turmaAId }],
      }),
    });
    expect(salvo.status).toBe(200);
  });

  it("exige conferência íntegra e recusa duas gravações da mesma revisão", async () => {
    const estrutura = await json<{
      conferenciaHash: string;
      planilha: { nome: string; url: string; fuso: string };
      abas: unknown[];
    }>(await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }));
    const mapa = [{ aba: "QP Ano A", turmaOriginalId: turmaAId }];
    const enviar = (corpo: unknown) =>
      autenticado("/api/planilha/mapa", { method: "POST", body: JSON.stringify(corpo) });
    expect(
      (await enviar({ planilha: estrutura.planilha, abas: estrutura.abas, mapa })).status,
    ).toBe(400);
    expect((await enviar({ ...estrutura, conferenciaHash: "0".repeat(64), mapa })).status).toBe(
      409,
    );
    expect(
      (
        await enviar({
          ...estrutura,
          planilha: { ...estrutura.planilha, nome: "Conferência alterada" },
          mapa,
        })
      ).status,
    ).toBe(409);
    expect(
      (await enviar({ ...estrutura, abas: [...estrutura.abas, { nome: "QP Injetada" }], mapa }))
        .status,
    ).toBe(409);
    const respostas = await Promise.all([
      enviar({ ...estrutura, mapa }),
      enviar({ ...estrutura, mapa }),
    ]);
    expect(respostas.map((resposta) => resposta.status).sort()).toEqual([200, 409]);
    const atual = await json<{ integracao: { esquema: { mapa: unknown[] } } }>(
      await autenticado("/api/planilha"),
    );
    expect(atual.integracao.esquema.mapa).toEqual(mapa);
  });

  it("recusa uma conferência anterior à reconexão sem alterar o mapa salvo", async () => {
    if (!google || !banco) throw new Error("Google sintético indisponível.");
    const estrutura = await json<Record<string, unknown>>(
      await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }),
    );
    const mapa = [{ aba: "QP Ano A", turmaOriginalId: turmaAId }];
    await google.conectar(banco);
    const resposta = await autenticado("/api/planilha/mapa", {
      method: "POST",
      body: JSON.stringify({ ...estrutura, mapa }),
    });
    expect(resposta.status).toBe(409);
    const estado = await json<{ integracao: { esquema: { mapa: unknown[] } } }>(
      await autenticado("/api/planilha"),
    );
    expect(estado.integracao.esquema.mapa).toEqual(mapa);
  });

  it("recusa a conferência de outro arquivo e exige nova leitura após a troca", async () => {
    const estrutura = await json<Record<string, unknown>>(
      await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }),
    );
    const mapa = [{ aba: "QP Ano A", turmaOriginalId: turmaAId }];
    const trocar = (id: string) =>
      autenticado("/api/planilha/google/selecionar", {
        method: "POST",
        body: JSON.stringify({ id }),
      });
    const ativar = () =>
      autenticado("/api/planilha", { method: "PATCH", body: JSON.stringify({ ativa: true }) });
    expect((await trocar("planilha-sintetica-nova")).status).toBe(200);
    expect((await ativar()).status).toBe(200);
    expect(
      (
        await autenticado("/api/planilha/mapa", {
          method: "POST",
          body: JSON.stringify({ ...estrutura, mapa }),
        })
      ).status,
    ).toBe(409);
    const estado = await json<{ integracao: { esquema: unknown } }>(
      await autenticado("/api/planilha"),
    );
    expect(estado.integracao.esquema).toBeNull();
    expect((await trocar("planilha-sintetica")).status).toBe(200);
    expect((await ativar()).status).toBe(200);
    const conferida = await json<Record<string, unknown>>(
      await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }),
    );
    expect(
      (
        await autenticado("/api/planilha/mapa", {
          method: "POST",
          body: JSON.stringify({ ...conferida, mapa }),
        })
      ).status,
    ).toBe(200);
  });

  it("permite pausar a automação e exige integração ativa para retomá-la", async () => {
    const configurar = (corpo: unknown) =>
      autenticado("/api/planilha", { method: "PATCH", body: JSON.stringify(corpo) });
    expect((await configurar({ envioAutomatico: true })).status).toBe(200);
    expect((await configurar({ ativa: false })).status).toBe(200);
    expect((await configurar({ envioAutomatico: true })).status).toBe(409);
    expect((await configurar({ envioAutomatico: false })).status).toBe(200);
    expect((await configurar({ ativa: true, envioAutomatico: true })).status).toBe(200);
    expect((await configurar({ envioAutomatico: false })).status).toBe(200);
  });

  it("corrige a aba mapeada sem criar backup, conserva fórmulas e relê o esquema sem perder o mapa", async () => {
    google?.definirAba(
      "QP Ano A",
      [
        ["Frequência · QP Ano A"],
        ["P = presente · F = falta. Atualize as marcações no aplicativo."],
        [],
        ["Aluno", "Turma atual", "10/09", "Total"],
        ["QP Alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "", ""],
      ],
      { formulas: { D5: '=CONT.SE(C5;"F")' } },
    );
    const corpo = { aba: "QP Ano A", ajustarCabecalho: true, anoReferencia: 2026 };
    const resposta = await autenticado("/api/planilha/organizar", {
      method: "POST",
      body: JSON.stringify(corpo),
    });
    expect(resposta.status).toBe(200);
    const dados = await json<{
      previa: { planoHash: string; ajusteCabecalho: { linhasRemover: number } };
    }>(resposta);
    expect(dados.previa.ajusteCabecalho.linhasRemover).toBe(3);
    expect(google?.valor("QP Ano A", 5, 1)).toBe("QP Alice");
    const aplicado = await autenticado("/api/planilha/organizar", {
      method: "POST",
      body: JSON.stringify({ ...corpo, planoHash: dados.previa.planoHash }),
    });
    expect(aplicado.status).toBe(200);
    expect(google?.valor("QP Ano A", 1, 3)).toBe("10/09/2026");
    expect(google?.valor("QP Ano A", 2, 1)).toBe("QP Alice");
    expect(google?.formulaDe("QP Ano A", 2, 4)).toBe('=CONT.SE(C5;"F")');
    expect(google?.abas().some((nome) => nome.startsWith("_frequenciapp_backup_QP Ano A_"))).toBe(
      false,
    );
    const estado = await json<{
      integracao: {
        esquema: {
          mapa: { aba: string; turmaOriginalId: string }[];
          abas: { nome: string; cabecalho: number }[];
        };
      };
    }>(await autenticado("/api/planilha"));
    expect(estado.integracao.esquema.mapa).toEqual([
      { aba: "QP Ano A", turmaOriginalId: turmaAId },
    ]);
    expect(estado.integracao.esquema.abas.find((aba) => aba.nome === "QP Ano A")?.cabecalho).toBe(
      1,
    );
    // Restaura a fórmula sintética usada nos contratos seguintes.
    google?.definirAba(
      "QP Ano A",
      [
        ["Aluno", "Turma atual", "10/09/2026", "Total"],
        ["QP Alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "", ""],
      ],
      { formulas: { D2: '=CONT.SE(C2:C3;"F")' } },
    );
  });

  it("corrige duas abas com as prévias originais após a primeira renovar o cache", async () => {
    const criada = await json<{ turma: { id: string } }>(
      await autenticado("/api/turmas", {
        method: "POST",
        body: JSON.stringify({ serieId, nome: "B" }),
      }),
    );
    google?.definirAba(
      "QP Ano A",
      [
        ["Frequência · QP Ano A"],
        ["P = presente · F = falta"],
        [],
        ["Aluno", "Turma atual", "10/09", "Total"],
        ["QP Alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "", ""],
      ],
      { formulas: { D5: '=CONT.SE(C5:C6;"F")' } },
    );
    google?.definirAba("QP Ano B", [
      ["Frequência · QP Ano B"],
      ["P = presente · F = falta"],
      [],
      ["Aluno", "Turma atual", "29/09", "Total"],
      ["QP Aluno Lote", "QP Ano B", "P", ""],
    ]);
    const estrutura = await json<{ planilha: unknown; abas: unknown[] }>(
      await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }),
    );
    const mapa = [
      { aba: "QP Ano A", turmaOriginalId: turmaAId },
      { aba: "QP Ano B", turmaOriginalId: criada.turma.id },
    ];
    const salvo = await autenticado("/api/planilha/mapa", {
      method: "POST",
      body: JSON.stringify({ ...estrutura, mapa }),
    });
    expect(salvo.status).toBe(200);
    const previas: { aba: string; planoHash: string }[] = [];
    for (const { aba } of mapa) {
      const resposta = await autenticado("/api/planilha/organizar", {
        method: "POST",
        body: JSON.stringify({ aba, emLote: true, ajustarCabecalho: true, anoReferencia: 2026 }),
      });
      expect(resposta.status, await resposta.clone().text()).toBe(200);
      const dados = await json<{ previa: { planoHash: string } }>(resposta);
      previas.push({ aba, planoHash: dados.previa.planoHash });
    }
    for (const previa of previas) {
      const resposta = await autenticado("/api/planilha/organizar", {
        method: "POST",
        body: JSON.stringify({
          ...previa,
          emLote: true,
          ajustarCabecalho: true,
          anoReferencia: 2026,
        }),
      });
      expect(resposta.status, await resposta.clone().text()).toBe(200);
    }
    expect(google?.valor("QP Ano A", 1, 3)).toBe("10/09/2026");
    expect(google?.valor("QP Ano B", 1, 3)).toBe("29/09/2026");
    expect(google?.valor("QP Ano B", 2, 3)).toBe("P");
    expect(google?.formulaDe("QP Ano A", 2, 4)).toContain("CONT.SE");
    const estado = await json<{
      integracao: { esquema: { planilha: unknown; abas: unknown[]; mapa: unknown[] } };
    }>(await autenticado("/api/planilha"));
    expect(estado.integracao.esquema.mapa).toEqual(mapa);
    const conferida = await json<Record<string, unknown>>(
      await autenticado("/api/planilha/estrutura", { method: "POST", body: "{}" }),
    );
    const restaurado = await autenticado("/api/planilha/mapa", {
      method: "POST",
      body: JSON.stringify({ ...conferida, mapa: [mapa[0]] }),
    });
    expect(restaurado.status).toBe(200);
    expect((await autenticado(`/api/turmas/${criada.turma.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
  });

  it("simula e aplica somente lacunas, preservando ocupadas e fórmulas", async () => {
    const simulado = await json<{
      modalidade: string;
      planoHashGeral: string;
      planos: { resumo: { preencher: number; puladasFormula: number }; avisos: string[] }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulado.modalidade).toBe("conservador");
    expect(simulado.planos[0]?.resumo.preencher).toBe(1);

    const aplicado = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        ate: DIA,
        permitirInserirColunas: true,
        permitirNovosAlunos: true,
        planoHashGeral: simulado.planoHashGeral,
      }),
    });
    expect(aplicado.status).toBe(200);
    const resultado = await json<{ resumo: { sucesso: number; falhas: number } }>(aplicado);
    expect(resultado.resumo).toMatchObject({ sucesso: 1, falhas: 0 });

    expect(google?.valor("QP Ano A", 3, 3)).toBe("F");
    expect(google?.valor("QP Ano A", 2, 3)).toBe("P");
    expect(google?.formulaDe("QP Ano A", 2, 4)).toContain("CONT.SE");
  });

  it("grava o código dos alunos e acha pelo código depois de renomear na planilha", async () => {
    const vinculos = google?.vinculos("QP Ano A") ?? [];
    expect(vinculos.map((item) => item.linha)).toEqual([2, 3]);
    expect(vinculos.find((item) => item.linha === 3)?.alunoId).toBe(alunoBId);

    google?.definirValor("QP Ano A", 3, 1, "B. Renomeado");
    const simulado = await json<{
      planos: { resumo: { novosAlunos: number; vincular: number; ambiguidades: number } }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulado.planos[0]?.resumo).toMatchObject({
      novosAlunos: 0,
      vincular: 0,
      ambiguidades: 0,
    });
    google?.definirValor("QP Ano A", 3, 1, "QP Bruno");
  });

  it("simula o mês de todas as turmas mapeadas", async () => {
    const simulado = await json<{
      modalidade: string;
      planos: { turmaOriginalId: string }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          todas: true,
          de: DIA,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulado.modalidade).toBe("conservador");
    expect(simulado.planos).toHaveLength(1);
    expect(simulado.planos[0]?.turmaOriginalId).toBe(turmaAId);
  });

  it("registra falha de recusa e mostra o último erro", async () => {
    google?.definirAba(
      "QP Ano A",
      [
        ["Aluno", "Turma atual", "10/09/2026", "Total"],
        ["QP Alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "", ""],
      ],
      { formulas: { D2: '=CONT.SE(C2:C3;"F")' } },
    );
    const simulado = await json<{
      planoHashGeral: string;
      planos: { resumo: { preencher: number } }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulado.planos[0]?.resumo.preencher).toBe(1);

    google?.recusarGravacoes(true);
    const aplicado = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        somenteAlteradas: false,
        ate: DIA,
        permitirInserirColunas: true,
        permitirNovosAlunos: true,
        planoHashGeral: simulado.planoHashGeral,
      }),
    });
    google?.recusarGravacoes(false);
    expect(aplicado.status).toBe(200);
    const resultado = await json<{ resumo: { falhas: number } }>(aplicado);
    expect(resultado.resumo.falhas).toBe(1);
    expect(google?.valor("QP Ano A", 3, 3)).toBe("");

    const config = await json<{
      integracao: {
        alteradasDepois: number;
        ultimoErro: { resultado: string; erro: string | null; turma: string | null } | null;
      };
    }>(await autenticado("/api/planilha"));
    expect(config.integracao.alteradasDepois).toBeGreaterThanOrEqual(0);
    expect(config.integracao.ultimoErro?.resultado).toBe("FALHA");
    expect(config.integracao.ultimoErro?.turma).toBe("QP Ano A");
    expect(config.integracao.ultimoErro?.erro).toContain("Gravação sintética recusada");
  });

  it("recusa prévia com hash diferente", async () => {
    const resposta = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        somenteAlteradas: false,
        ate: DIA,
        planoHashGeral: "hash-que-nao-confere",
      }),
    });
    expect(resposta.status).toBe(409);
  });

  it("destrava o modo completo com frase, senha e duração", async () => {
    const curta = await autenticado("/api/planilha/modo-completo", {
      method: "POST",
      body: JSON.stringify({ frase: "EDITAR PLANILHA", senha: SENHA_ADMIN, duracaoMinutos: 7 }),
    });
    expect(curta.status).toBe(400);

    const errada = await autenticado("/api/planilha/modo-completo", {
      method: "POST",
      body: JSON.stringify({ frase: "outra frase", senha: SENHA_ADMIN, duracaoMinutos: 5 }),
    });
    expect(errada.status).toBe(400);

    const ok = await autenticado("/api/planilha/modo-completo", {
      method: "POST",
      body: JSON.stringify({ frase: "EDITAR PLANILHA", senha: SENHA_ADMIN, duracaoMinutos: 5 }),
    });
    expect(ok.status).toBe(200);
    const estado = await json<{ estado: { modo: string } }>(
      await autenticado("/api/planilha/estado"),
    );
    expect(estado.estado.modo).toBe("completo");
  });

  it("permite desligar a automação no modo completo e impede habilitá-la", async () => {
    const configurar = (envioAutomatico: boolean) =>
      autenticado("/api/planilha", {
        method: "PATCH",
        body: JSON.stringify({ envioAutomatico }),
      });
    expect((await configurar(true)).status).toBe(409);
    expect((await configurar(false)).status).toBe(200);
    if (!banco) throw new Error("Banco de teste indisponível.");
    await banco.query(
      "update integracoes_planilha set ativa = false, envio_automatico = true where id = 'principal'",
    );
    const manual = await autenticado("/api/planilha", {
      method: "PATCH",
      body: JSON.stringify({ ativa: true, envioAutomatico: false }),
    });
    expect(manual.status).toBe(200);
    expect((await json<{ integracao: unknown }>(manual)).integracao).toMatchObject({
      ativa: true,
      envioAutomatico: false,
      modo: "completo",
    });
  });

  it("substitui divergência no modo completo sem criar cópia", async () => {
    const simulado = await json<{
      modalidade: string;
      planoHashGeral: string;
      planos: { resumo: { substituir: number } }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          substituirDivergencias: true,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    // Nada diverge ainda: Alice está P e Bruno agora está F.
    expect(simulado.modalidade).toBe("completo");
    expect(simulado.planos[0]?.resumo.substituir).toBe(0);

    // Divergência manual: a planilha marca presença onde o app registrou falta
    // e mantém o nome antigo em caixa diferente.
    google?.definirAba(
      "QP Ano A",
      [
        ["Aluno", "Turma atual", "10/09/2026", "Total"],
        ["qp alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "P", ""],
      ],
      { formulas: { D2: '=CONT.SE(C2:C3;"F")' } },
    );

    const comDivergencia = await json<{
      planoHashGeral: string;
      planos: { resumo: { substituir: number } }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          substituirDivergencias: true,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(comDivergencia.planos[0]?.resumo.substituir).toBe(2);

    const aplicado = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        somenteAlteradas: false,
        ate: DIA,
        substituirDivergencias: true,
        permitirInserirColunas: true,
        permitirNovosAlunos: true,
        planoHashGeral: comDivergencia.planoHashGeral,
      }),
    });
    expect(aplicado.status).toBe(200);
    expect(google?.valor("QP Ano A", 3, 3)).toBe("F");
    expect(google?.valor("QP Ano A", 2, 1)).toBe("QP Alice");
    expect(google?.abas().some((nome) => nome.startsWith("_frequenciapp_backup_"))).toBe(false);

    // O sucesso da mesma turma apaga a falha registrada antes para ela.
    const config = await json<{
      integracao: { ultimoErro: { turma: string | null } | null };
    }>(await autenticado("/api/planilha"));
    expect(config.integracao.ultimoErro?.turma ?? null).not.toBe("QP Ano A");
  });

  it("remove linha criada pela integração no modo completo", async () => {
    const simulacao = await json<{
      planoHashGeral: string;
      planos: { candidatosRemocaoLinhas: { linha: number; nome: string }[] }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulacao.planos[0]?.candidatosRemocaoLinhas).toHaveLength(0);

    // A integração havia criado a linha do Bruno (marcada); ela é candidata.
    google?.marcarLinha("QP Ano A", 3);
    google?.definirAba(
      "QP Ano A",
      [
        ["Aluno", "Turma atual", "10/09/2026", "Total"],
        ["QP Alice", "QP Ano A", "P", ""],
        ["QP Bruno", "QP Ano A", "F", ""],
        ["QP Carla", "QP Ano A", "P", ""],
      ],
      { formulas: { D2: '=CONT.SE(C2:C3;"F")' } },
    );
    google?.marcarLinha("QP Ano A", 4);
    const depois = await json<{
      planoHashGeral: string;
      planos: { candidatosRemocaoLinhas: { linha: number; nome: string }[] }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(depois.planos[0]?.candidatosRemocaoLinhas).toEqual([{ linha: 4, nome: "QP Carla" }]);

    const comRemocao = await json<{
      planoHashGeral: string;
      planos: { removerLinhas: { linha: number; nome: string }[] }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
          removerLinhas: [4],
        }),
      }),
    );
    expect(comRemocao.planos[0]?.removerLinhas).toEqual([{ linha: 4, nome: "QP Carla" }]);

    const aplicado = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        somenteAlteradas: false,
        ate: DIA,
        permitirInserirColunas: true,
        permitirNovosAlunos: true,
        removerLinhas: [4],
        planoHashGeral: comRemocao.planoHashGeral,
      }),
    });
    expect(aplicado.status).toBe(200);
    expect(google?.valor("QP Ano A", 4, 1)).toBe("");
  });

  it("remove coluna criada pela integração no modo completo", async () => {
    google?.marcarColuna("QP Ano A", 3);
    const simulacao = await json<{
      planoHashGeral: string;
      planos: { candidatosRemocaoColunas: { coluna: number; rotulo: string }[] }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulacao.planos[0]?.candidatosRemocaoColunas).toEqual([
      { coluna: 3, letra: "C", rotulo: "10/09/2026", data: "2026-09-10" },
    ]);

    const comRemocao = await json<{ planoHashGeral: string }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
          removerColunas: [3],
        }),
      }),
    );
    const aplicado = await autenticado("/api/planilha/aplicar", {
      method: "POST",
      body: JSON.stringify({
        turmaOriginalId: turmaAId,
        de: DIA,
        somenteAlteradas: false,
        ate: DIA,
        permitirInserirColunas: true,
        permitirNovosAlunos: true,
        removerColunas: [3],
        planoHashGeral: comRemocao.planoHashGeral,
      }),
    });
    expect(aplicado.status).toBe(200);
    expect(google?.valor("QP Ano A", 1, 3)).toBe("Total");
  });

  it("cria aba para turma sem aba e só remove a que a integração criou", async () => {
    const criada = await autenticado("/api/planilha/criar-aba", {
      method: "POST",
      body: JSON.stringify({ nome: "QP Nova" }),
    });
    expect(criada.status).toBe(200);
    expect(google?.abas()).toContain("QP Nova");

    const recusada = await autenticado("/api/planilha/remover-aba", {
      method: "POST",
      body: JSON.stringify({ aba: "QP Nova", frase: "EDITAR PLANILHA", senha: "senha-errada" }),
    });
    expect(recusada.status).toBe(400);

    const removida = await autenticado("/api/planilha/remover-aba", {
      method: "POST",
      body: JSON.stringify({ aba: "QP Nova", frase: "EDITAR PLANILHA", senha: SENHA_ADMIN }),
    });
    expect(removida.status).toBe(200);
    expect(google?.abas()).not.toContain("QP Nova");

    google?.definirAba("QP Manual", [["Aluno"], ["QP Alice"]]);
    const manual = await autenticado("/api/planilha/remover-aba", {
      method: "POST",
      body: JSON.stringify({ aba: "QP Manual", frase: "EDITAR PLANILHA", senha: SENHA_ADMIN }),
    });
    expect(manual.status).toBe(409);
    expect(google?.abas()).toContain("QP Manual");
  });

  it("remove a linha da origem anterior após a transferência, sem recriar no reenvio", async () => {
    const criada = await json<{ aluno: { id: string } }>(
      await autenticado("/api/alunos", {
        method: "POST",
        body: JSON.stringify({ nome: "QP Transferida", turmaId: turmaAId }),
      }),
    );
    const destino = await json<{ turma: { id: string } }>(
      await autenticado("/api/turmas", {
        method: "POST",
        body: JSON.stringify({ serieId, nome: "Destino" }),
      }),
    );
    const entrada = {
      turmaOriginalId: turmaAId,
      de: "2026-09-25",
      ate: "2026-09-25",
      somenteAlteradas: false,
    };
    type Previa = {
      planoHashGeral: string;
      planos: {
        semEnvio: boolean;
        candidatosRemocaoLinhas: { linha: number; nome: string }[];
        removerLinhas: { linha: number; nome: string }[];
      }[];
    };
    const simular = async (corpo: object) => {
      const resposta = await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify(corpo),
      });
      expect(resposta.status).toBe(200);
      return json<Previa>(resposta);
    };
    const aplicar = (corpo: object, previa: Previa) =>
      autenticado("/api/planilha/aplicar", {
        method: "POST",
        body: JSON.stringify({ ...corpo, planoHashGeral: previa.planoHashGeral }),
      });
    const antes = await simular(entrada);
    expect((await aplicar(entrada, antes)).status).toBe(200);
    const linhaAntiga = google
      ?.vinculos("QP Ano A")
      .find((item) => item.alunoId === criada.aluno.id);
    if (!linhaAntiga) throw new Error("Linha da aluna sintética não foi criada.");
    google?.definirValor("QP Ano A", linhaAntiga.linha, 3, "P");

    expect(
      (
        await autenticado(`/api/alunos/${criada.aluno.id}`, {
          method: "PATCH",
          body: JSON.stringify({ turmaId: destino.turma.id, turmaOriginalId: destino.turma.id }),
        })
      ).status,
    ).toBe(200);
    const pendentes = await simular({ ...entrada, somenteAlteradas: true });
    expect(pendentes.planos[0]?.semEnvio).toBe(true);
    const completa = await simular(entrada);
    expect(completa.planos[0]?.candidatosRemocaoLinhas).toContainEqual({
      linha: linhaAntiga.linha,
      nome: "QP Transferida",
    });
    expect(completa.planos[0]?.removerLinhas).toEqual([]);
    expect(google?.valor("QP Ano A", linhaAntiga.linha, 3)).toBe("P");
    const corpo = { ...entrada, removerLinhas: [linhaAntiga.linha] };
    const confirmada = await simular(corpo);
    expect((await aplicar(corpo, confirmada)).status).toBe(200);
    expect(google?.vinculos("QP Ano A").some((item) => item.alunoId === criada.aluno.id)).toBe(
      false,
    );
    expect(google?.valor("QP Ano A", linhaAntiga.linha, 1)).not.toBe("QP Transferida");
    expect(google?.valor("QP Ano A", 2, 1)).toBe("QP Alice");
    const outraPrevia = await simular(entrada);
    expect((await aplicar(entrada, outraPrevia)).status).toBe(200);
    expect(google?.vinculos("QP Ano A").some((item) => item.alunoId === criada.aluno.id)).toBe(
      false,
    );
  });

  it("recusa operação destrutiva depois de a janela expirar", async () => {
    await banco?.query(
      "update integracoes_planilha set modo = 'COMPLETO', modo_completo_ate = now() - interval '1 minute' where id = 'principal'",
    );
    const simulado = await json<{
      modalidade: string;
      planos: { resumo: { substituir: number } }[];
    }>(
      await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({
          turmaOriginalId: turmaAId,
          de: DIA,
          somenteAlteradas: false,
          ate: DIA,
          substituirDivergencias: true,
          permitirInserirColunas: true,
          permitirNovosAlunos: true,
        }),
      }),
    );
    expect(simulado.modalidade).toBe("conservador");
    expect(simulado.planos[0]?.resumo.substituir).toBe(0);

    const escritasAntes = google?.chamadas().filter((acao) => acao === "gravar").length;
    for (const remocao of [{ removerLinhas: [3] }, { removerColunas: [3] }]) {
      const resposta = await autenticado("/api/planilha/simular", {
        method: "POST",
        body: JSON.stringify({ turmaOriginalId: turmaAId, de: DIA, ate: DIA, ...remocao }),
      });
      expect(resposta.status).toBe(409);
      expect(await resposta.json()).toMatchObject({
        error: "Libere o modo completo na Gestão antes de remover linhas ou colunas.",
      });
    }
    expect(google?.chamadas().filter((acao) => acao === "gravar").length).toBe(escritasAntes);

    const remocao = await autenticado("/api/planilha/remover-aba", {
      method: "POST",
      body: JSON.stringify({ aba: "QP Manual", frase: "EDITAR PLANILHA", senha: SENHA_ADMIN }),
    });
    expect(remocao.status).toBe(400);
  });

  it("remove cópias antigas com prévia e senha, preservando as abas das turmas", async () => {
    const normais = google?.abas() ?? [];
    google?.criarCopiaAntiga("QP Ano A");
    google?.criarCopiaAntiga("QP Manual");
    const antes = google?.valor("QP Ano A", 2, 1);
    const previa = await autenticado("/api/planilha/limpar-copias", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(previa.status).toBe(200);
    const dados = await json<{ previa: { planoHash: string; copias: string[] } }>(previa);
    expect(dados.previa.copias).toHaveLength(2);
    const semSenha = await autenticado("/api/planilha/limpar-copias", {
      method: "POST",
      body: JSON.stringify({ planoHash: dados.previa.planoHash }),
    });
    expect(semSenha.status).toBe(400);
    expect(google?.abas().filter((nome) => nome.startsWith("_frequenciapp_backup_"))).toHaveLength(
      2,
    );
    const aplicada = await autenticado("/api/planilha/limpar-copias", {
      method: "POST",
      body: JSON.stringify({
        planoHash: dados.previa.planoHash,
        senha: SENHA_ADMIN,
        frase: "EDITAR PLANILHA",
      }),
    });
    expect(aplicada.status).toBe(200);
    expect(await json(aplicada)).toEqual({ removidas: 2 });
    expect(google?.abas()).toEqual(normais);
    expect(google?.valor("QP Ano A", 2, 1)).toBe(antes);
  });

  it("volta ao conservador e desconecta", async () => {
    const conservador = await autenticado("/api/planilha/modo-conservador", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(conservador.status).toBe(200);

    const desconectado = await autenticado("/api/planilha/desconectar", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(desconectado.status).toBe(200);
    const config = await json<{ integracao: { ativa: boolean; googleConectado: boolean } }>(
      await autenticado("/api/planilha"),
    );
    expect(config.integracao).toMatchObject({ ativa: false, googleConectado: false });
  });
});
