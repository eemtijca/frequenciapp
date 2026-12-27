// Importação do formulário com conta, arquivos e docentes sintéticos.
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarGoogleFalso, type GoogleFalso } from "../../helpers/google-falso";

const base = process.env.APP_URL ?? "http://localhost:3000";
const formulario = "/api/gerador-horarios/formulario";
const respostas = `${formulario}/respostas`;
const semana = { dias: [1], tempos: [{ id: 6, inicio: "07:20", fim: "08:10" }] };
const id = "planilha-formulario-sintetica";
const aba = "QA Respostas";
const cabecalho = [
  "Carimbo de data/hora",
  "Endereço de e-mail",
  "Segunda-feira [07:20 - 08:10]",
  "Texto livre",
];
const escolha = { id, abaId: 2, semana };
const origem = { arquivo: "Planilha de teste", aba };
const banco = new pg.Client({ connectionString: process.env.DATABASE_URL });
let admin = "";
let coordenacao = "";
let google: GoogleFalso;
let acessoAnterior: boolean;
let duranteLeitura: (() => Promise<void>) | undefined;

function chamar(cookie: string, rota: string, method = "GET", dados?: unknown, origin = base) {
  return fetch(`${base}${rota}`, {
    method,
    headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
    body: dados === undefined ? undefined : JSON.stringify(dados),
    redirect: "manual",
  });
}

async function entrar(login: string, senha: string) {
  const resposta = await chamar("", "/api/auth/entrar", "POST", { login, senha, lembrar: false });
  expect(resposta.status).toBe(200);
  return resposta.headers.get("set-cookie")?.split(";")[0] ?? "";
}

async function liberar(ativar: boolean) {
  await banco.query(
    "update configuracoes set gerador_para_coordenacao = $1 where id = 'principal'",
    [ativar],
  );
}

async function ler(resposta: Response, status = 200) {
  const texto = await resposta.text();
  expect(resposta.status, texto).toBe(status);
  return JSON.parse(texto) as unknown;
}

beforeAll(async () => {
  await banco.connect();
  admin = await entrar(
    process.env.TESTE_ADMIN_EMAIL ?? "direcao@escola.exemplo",
    process.env.TESTE_ADMIN_SENHA ?? "DirecaoFrequencia2026",
  );
  coordenacao = await entrar(
    process.env.TESTE_EMAIL ?? "demo@escola.exemplo",
    process.env.TESTE_SENHA ?? "DemoFrequencia2026",
  );
  const resultado = await banco.query(
    "select gerador_para_coordenacao from configuracoes where id = 'principal'",
  );
  acessoAnterior = resultado.rows[0].gerador_para_coordenacao;
});

beforeEach(async () => {
  await liberar(true);
  duranteLeitura = undefined;
  google = await criarGoogleFalso({
    antesDeResponderFormulario: async () => {
      await duranteLeitura?.();
    },
  });
  google.definirAba("QA Outra", [["Aba fora da seleção"]]);
  google.definirAba(aba, [
    cabecalho,
    ["01/02", "QA@escola.exemplo", "Indisponível", "Informação fora da prévia"],
    ["02/02", "qa@escola.exemplo", "Disponível"],
    ["03/02", "docente@escola.exemplo", ""],
  ]);
  await google.conectar(banco);
  await banco.query(
    "update integracoes_planilha set formulario_horarios = null where id = 'principal'",
  );
});

afterEach(async () => {
  await google.fechar();
  await banco.query(`update integracoes_planilha set ativa = false, google_refresh_token = null,
    google_planilha_id = null, google_planilha_nome = null, formulario_horarios = null where id = 'principal'`);
});

afterAll(async () => {
  if (acessoAnterior !== undefined) await liberar(acessoAnterior);
  await banco.end();
});

describe("formulário de disponibilidade semanal", () => {
  it("exige administração para vincular e confere a autorização do gerador em cada leitura", async () => {
    expect((await chamar("", formulario)).status).toBe(401);
    for (const metodo of ["POST", "PUT", "DELETE"]) {
      expect((await chamar(coordenacao, formulario, metodo, escolha)).status).toBe(403);
      expect(
        (await chamar(admin, formulario, metodo, escolha, "https://outra.exemplo")).status,
      ).toBe(403);
    }
    expect(
      (await chamar(coordenacao, respostas, "POST", { semana }, "https://outra.exemplo")).status,
    ).toBe(403);
    expect(google.chamadas()).toEqual([]);
    await ler(await chamar(admin, formulario, "PUT", escolha));
    await liberar(false);
    expect((await chamar(coordenacao, formulario)).status).toBe(403);
    expect((await chamar(coordenacao, respostas, "POST", { semana })).status).toBe(403);
    await liberar(true);
    expect((await chamar(coordenacao, respostas, "POST", escolha)).status).toBe(400);
    expect(
      (await chamar(coordenacao, respostas, "POST", { semana: { ...semana, dias: [1, 1] } }))
        .status,
    ).toBe(400);
  });

  it("limita a leitura à aba autorizada por ID, preserva pendências e não altera a grade", async () => {
    const rascunho = await ler(await chamar(admin, "/api/gerador-horarios"));
    expect(await ler(await chamar(admin, formulario))).toEqual({ origem: null, conectado: true });
    expect(await ler(await chamar(admin, formulario, "POST", { id }))).toEqual({
      abas: [
        { id: 1, nome: "QA Outra" },
        { id: 2, nome: aba },
      ],
    });
    expect(await ler(await chamar(admin, formulario, "PUT", escolha))).toEqual({ origem });
    expect(await ler(await chamar(coordenacao, formulario))).toEqual({ origem });
    google.renomearAba(aba, "QA Renomeada");
    google.definirAba(aba, [cabecalho, ["", "outro@escola.exemplo", "Disponível"]]);
    const retorno = await chamar(coordenacao, respostas, "POST", { semana });
    expect(retorno.headers.get("cache-control")).toBe("no-store");
    expect(await ler(retorno)).toEqual({
      origem,
      respostas: [
        { linha: 2, email: "qa@escola.exemplo", indisponiveis: [{ dia: 1, tempoId: 6 }] },
        { linha: 3, email: "qa@escola.exemplo", indisponiveis: [] },
        { linha: 4, email: "docente@escola.exemplo", indisponiveis: null },
      ],
    });
    expect(await ler(await chamar(admin, "/api/gerador-horarios"))).toEqual(rascunho);
    expect(google.chamadas()).not.toContain("gravar");
    expect(await ler(await chamar(admin, formulario, "DELETE"))).toEqual({ origem: null });
    expect((await chamar(coordenacao, respostas, "POST", { semana })).status).toBe(409);
    const atual = await banco.query(
      "select ativa, google_planilha_id from integracoes_planilha where id = 'principal'",
    );
    expect(atual.rows[0]).toEqual({ ativa: true, google_planilha_id: "planilha-sintetica" });
  });

  it("rejeita arquivos de registro, cabeçalho incompatível e perda de acesso", async () => {
    const salvar = (dados: unknown) => chamar(admin, formulario, "PUT", dados);
    expect((await salvar({ ...escolha, id: "planilha-sintetica" })).status).toBe(409);
    expect((await salvar(escolha)).status).toBe(200);
    expect((await salvar({ ...escolha, abaId: 1 })).status).toBe(400);
    expect((await salvar({ ...escolha, abaId: 999 })).status).toBe(400);
    expect((await chamar(admin, "/api/planilha/google/selecionar", "POST", { id })).status).toBe(
      409,
    );
    expect(await ler(await chamar(admin, formulario))).toEqual({ origem, conectado: true });
    google.definirValor(aba, 1, 3, "Terça-feira [07:20 - 08:10]");
    expect((await chamar(admin, respostas, "POST", { semana })).status).toBe(400);
    google.recusarLeituras(true);
    expect((await chamar(coordenacao, respostas, "POST", { semana })).status).toBe(409);
    await ler(await chamar(admin, "/api/planilha/desconectar", "POST"));
    expect(await ler(await chamar(admin, formulario))).toEqual({ origem: null, conectado: false });
    const atual = await banco.query(
      "select formulario_horarios from integracoes_planilha where id = 'principal'",
    );
    expect(atual.rows[0].formulario_horarios).toBeNull();
  });

  it("recusa respostas calculadas por fórmula e leituras que excedem o limite", async () => {
    await ler(await chamar(admin, formulario, "PUT", escolha));
    google.definirFormula(aba, 2, 3, '="Indisponível"');
    const consultar = () => chamar(admin, respostas, "POST", { semana });
    expect(await ler(await consultar())).toMatchObject({
      respostas: [{ indisponiveis: null }, {}, {}],
    });
    google.definirValor(aba, 1002, 2, "qa@escola.exemplo");
    expect((await consultar()).status).toBe(400);
    google.definirValor(aba, 4, 4, "a".repeat(4 * 1024 * 1024));
    expect((await consultar()).status).toBe(413);
  });

  it("recusa a entrega se a autorização ou o vínculo mudar durante a leitura", async () => {
    await ler(await chamar(admin, formulario, "PUT", escolha));
    const consultar = () => chamar(coordenacao, respostas, "POST", { semana });
    duranteLeitura = () => liberar(false);
    expect((await consultar()).status).toBe(403);
    await liberar(true);
    duranteLeitura = async () => {
      await banco.query(
        "update integracoes_planilha set formulario_horarios = null where id = 'principal'",
      );
    };
    expect((await consultar()).status).toBe(409);
  });
});
