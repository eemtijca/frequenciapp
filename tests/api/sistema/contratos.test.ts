// Contratos da API contra o aplicativo no ar (APP_URL), com banco migrado e
// contas de teste. A suíte cria e limpa a própria massa em dias isolados.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { Configuracoes } from "@/domain/frequencia";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const EMAIL_ADMIN = process.env.TESTE_ADMIN_EMAIL ?? "direcao@escola.exemplo";
const SENHA_ADMIN = process.env.TESTE_ADMIN_SENHA ?? "DirecaoFrequencia2026";
const EMAIL_COORD = process.env.TESTE_EMAIL ?? "demo@escola.exemplo";
const SENHA_COORD = process.env.TESTE_SENHA ?? "DemoFrequencia2026";
const DIAS_TESTE = ["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"];
const DIA_TESTE = DIAS_TESTE[0] as string;
const DIA_TESTE_2 = DIAS_TESTE[1] as string;
const DIA_TESTE_3 = DIAS_TESTE[2] as string;
const DIA_TESTE_4 = DIAS_TESTE[3] as string;
const DIA_TESTE_5 = DIAS_TESTE[4] as string;

let cookieAdmin = "";
let cookieCoord = "";
let banco: pg.Client | null = null;

async function limparMassa() {
  const conexao = process.env.DATABASE_URL;
  if (!conexao || !conexao.startsWith("postgresql://")) return;
  banco = new pg.Client({ connectionString: conexao });
  await banco.connect();
  await banco.query("delete from tentativas_entrada where chave like 'entrada:%'");
  await banco.query("delete from frequencias where dia = any($1::date[])", [DIAS_TESTE]);
  await banco.query("delete from alunos where nome like 'QA%'");
  await banco.query("delete from liberadores where codigo like 'QA%'");
  await banco.query(
    "delete from sessoes where usuario_id in (select id from usuarios where email like 'qa-%')",
  );
  await banco.query("delete from usuarios where email like 'qa-%'");
  await banco.query(
    "delete from turmas where serie_id in (select id from series where nome = 'QA Ano')",
  );
  await banco.query("delete from series where nome = 'QA Ano'");
  await banco.query("delete from auditoria where alvo like '%qa-%' or alvo like 'QA%'");
}

// A migração não semeia quem libera; a suíte cria e limpa a própria massa.
const LIBERADORES_QA = [
  { codigo: "QADIR", rotulo: "QA Diretor" },
  { codigo: "QACOR1", rotulo: "QA Coordenadora" },
  { codigo: "QACOR2", rotulo: "QA Supervisora" },
];

async function prepararLiberadores() {
  if (!banco) return;
  for (const item of LIBERADORES_QA) {
    await banco.query(
      "insert into liberadores (codigo, rotulo) values ($1, $2) on conflict do nothing",
      [item.codigo, item.rotulo],
    );
  }
}

async function requisicao(caminho: string, opcoes: RequestInit = {}): Promise<Response> {
  const cabecalhos = new Headers(opcoes.headers);
  cabecalhos.set("Origin", APP_URL);
  if (opcoes.body) cabecalhos.set("Content-Type", "application/json");
  return fetch(`${APP_URL}${caminho}`, { ...opcoes, headers: cabecalhos });
}

/** Requisição autenticada com o cookie indicado. */
async function autenticado(
  cookie: string,
  caminho: string,
  opcoes: RequestInit = {},
): Promise<Response> {
  const cabecalhos = new Headers(opcoes.headers);
  cabecalhos.set("Origin", APP_URL);
  cabecalhos.set("Cookie", cookie);
  if (opcoes.body) cabecalhos.set("Content-Type", "application/json");
  return fetch(`${APP_URL}${caminho}`, { ...opcoes, headers: cabecalhos });
}

async function entrar(email: string, senha: string): Promise<{ status: number; cookie: string }> {
  const resposta = await fetch(`${APP_URL}/api/auth/entrar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: APP_URL },
    body: JSON.stringify({ email, senha }),
  });
  const bruto = resposta.headers.get("set-cookie") ?? "";
  return { status: resposta.status, cookie: bruto.split(";")[0] ?? "" };
}

/** Validade da sessão criada por uma resposta de login, em milissegundos. */
async function validadeDaSessaoDoCookie(bruto: string): Promise<number> {
  if (!banco) return 0;
  const valor = bruto.split(";")[0]?.split("=")[1] ?? "";
  const token = valor.split(".")[0] ?? "";
  const hash = createHash("sha256").update(token).digest("hex");
  const { rows } = await banco.query<{ expira_em: Date }>(
    "select expira_em from sessoes where token_hash = $1",
    [hash],
  );
  const expiraEm = rows[0]?.expira_em;
  return expiraEm ? expiraEm.getTime() - Date.now() : 0;
}

interface Serie {
  id: string;
  nome: string;
}
interface HorarioApi {
  id: string;
  turmaId: string;
  ordem: number;
  inicio: string;
  fim: string;
  diasSemana: number[];
  ativo: boolean;
}
interface TurmaApi {
  id: string;
  nome: string;
  rotulo: string;
  serieId: string;
  horarios: HorarioApi[];
}
interface AlunoApi {
  id: string;
  nome: string;
  turmaId: string;
  turmaOriginalId: string;
  ordem: number;
  ativo: boolean;
}
interface UsuarioApi {
  id: string;
  nome: string;
  email: string;
  papel: "ADMIN" | "COORDENACAO";
  ativo: boolean;
}
interface FrequenciaApi {
  dia: string;
  turmaId: string;
  revisao: number;
  atualizadoPorNome: string | null;
  faltas: { alunoId: string; horarios: string[]; justificativa?: string | null }[];
  aulas: string[];
}

let serieQA: Serie | null = null;
let turmaQA: TurmaApi | null = null;
let turmaQB: TurmaApi | null = null;
let aulaQA: HorarioApi | null = null;
let coordQA: UsuarioApi | null = null;
let alunoQA: AlunoApi | null = null;
let saidaQA: { id: string; alunoId: string; momento: string } | null = null;

beforeAll(async () => {
  await limparMassa();
  await prepararLiberadores();
});

afterAll(async () => {
  await limparMassa();
  if (banco) await banco.end();
});

describe("autenticação", () => {
  it("recusa stream de entrada acima do limite sem Content-Length", async () => {
    let enviados = 0;
    const fluxo = new ReadableStream<Uint8Array>({
      pull(c) {
        if (enviados++ < 4) c.enqueue(new Uint8Array(60_000).fill(32));
        else c.close();
      },
    });
    const opcoes: RequestInit & { duplex: "half" } = {
      method: "POST",
      body: fluxo,
      duplex: "half",
      headers: { Origin: APP_URL, "Content-Type": "application/json" },
    };
    const resposta = await fetch(`${APP_URL}/api/auth/entrar`, opcoes);
    expect(resposta.status).toBe(413);
    expect(await resposta.json()).toMatchObject({
      error: "O conteúdo enviado é grande demais para processar.",
    });
  });

  it("logout confirmado invalida o token anterior e aceita repetição", async () => {
    const sessao = await entrar(EMAIL_ADMIN, SENHA_ADMIN);
    expect(sessao.status).toBe(200);
    const saida = await autenticado(sessao.cookie, "/api/auth/sair", { method: "POST" });
    expect(saida.status).toBe(200);
    expect(await saida.json()).toEqual({ ok: true });
    expect(saida.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await autenticado(sessao.cookie, "/api/turmas")).status).toBe(401);
    expect((await autenticado(sessao.cookie, "/api/auth/sair", { method: "POST" })).status).toBe(
      200,
    );
  });
  it("recusa credenciais erradas com mensagem genérica", async () => {
    const resposta = await requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL_COORD, senha: "errada" }),
    });
    expect(resposta.status).toBe(401);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toBe("E-mail, identificador ou senha incorretos.");
  });

  it("entra com o admin e devolve o papel", async () => {
    const resposta = await requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL_ADMIN, senha: SENHA_ADMIN }),
    });
    expect(resposta.status).toBe(200);
    const bruto = resposta.headers.get("set-cookie") ?? "";
    expect(bruto).toContain("frequenciapp_sessao=");
    expect(bruto).toContain("HttpOnly");
    cookieAdmin = bruto.split(";")[0] ?? "";
    const dados = (await resposta.json()) as { usuario: UsuarioApi };
    expect(dados.usuario.papel).toBe("ADMIN");
  });

  it("entra com a coordenação de teste", async () => {
    const resultado = await entrar(EMAIL_COORD, SENHA_COORD);
    expect(resultado.status).toBe(200);
    cookieCoord = resultado.cookie;
    const resposta = await autenticado(cookieCoord, "/api/auth/sessao");
    const dados = (await resposta.json()) as { usuario: UsuarioApi | null };
    expect(dados.usuario?.papel).toBe("COORDENACAO");
  });

  it("mantém a sessão por 30 dias quando pede para lembrar", async () => {
    const resposta = await requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL_COORD, senha: SENHA_COORD, lembrar: true }),
    });
    expect(resposta.status).toBe(200);
    const bruto = resposta.headers.get("set-cookie") ?? "";
    expect(bruto).toMatch(/Expires=/i);
    const validade = await validadeDaSessaoDoCookie(bruto);
    expect(validade).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  });

  it("usa cookie de sessão e validade curta sem lembrar", async () => {
    const resposta = await requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL_COORD, senha: SENHA_COORD, lembrar: false }),
    });
    expect(resposta.status).toBe(200);
    const bruto = resposta.headers.get("set-cookie") ?? "";
    expect(bruto).not.toMatch(/Expires=/i);
    expect(bruto).not.toMatch(/Max-Age=/i);
    const validade = await validadeDaSessaoDoCookie(bruto);
    expect(validade).toBeGreaterThan(11 * 60 * 60 * 1000);
    expect(validade).toBeLessThan(13 * 60 * 60 * 1000);
  });

  it("não deixa sessão sobreviver à desativação concorrente", async () => {
    const email = "qa-corrida@escola.exemplo";
    const senha = "CorridaFrequencia2026";
    const criado = await autenticado(cookieAdmin, "/api/usuarios", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Corrida", email, senha, papel: "COORDENACAO" }),
    });
    expect(criado.status).toBe(201);
    const { usuario } = (await criado.json()) as { usuario: UsuarioApi };
    const login = requisicao("/api/auth/entrar", {
      method: "POST",
      body: JSON.stringify({ login: email, senha }),
    });
    await new Promise((resolver) => setTimeout(resolver, 5));
    let desativar: Response | null = null;
    for (let tentativa = 0; tentativa < 3; tentativa += 1) {
      desativar = await autenticado(cookieAdmin, `/api/usuarios/${usuario.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ativo: false }),
      });
      if (desativar.status === 200) break;
      expect(desativar.status).toBe(409);
    }
    if (!desativar) throw new Error("Desativação não executada.");
    expect(desativar.status).toBe(200);
    const respostaLogin = await login;
    if (respostaLogin.status === 200) {
      const cookie = (respostaLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const sessao = await autenticado(cookie, "/api/auth/sessao");
      const dados = (await sessao.json()) as { usuario: UsuarioApi | null };
      expect(dados.usuario).toBeNull();
    } else {
      expect([401, 403, 409]).toContain(respostaLogin.status);
    }
  });

  it("exige sessão para listar turmas", async () => {
    const resposta = await requisicao("/api/turmas");
    expect(resposta.status).toBe(401);
  });

  it("recusa JSON inválido com mensagem clara", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: "{isso não é json",
    });
    expect(resposta.status).toBe(400);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("Não foi possível ler os dados");
  });

  it("recusa corpo grande demais", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({ x: "a".repeat(300000) }),
    });
    expect(resposta.status).toBe(413);
  });

  it("bloqueia mutações de origem externa (CSRF)", async () => {
    const resposta = await fetch(`${APP_URL}/api/frequencias`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://externo.example",
        Cookie: cookieCoord,
      },
      body: JSON.stringify({ dia: DIA_TESTE, turmaId: "x", faltas: [], revisao: 0 }),
    });
    expect(resposta.status).toBe(403);
  });
});

describe("gestão de séries e turmas (admin)", () => {
  it("coordenação não cria série", async () => {
    const resposta = await autenticado(cookieCoord, "/api/series", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Ano", ordem: 9 }),
    });
    expect(resposta.status).toBe(403);
  });

  it("admin cria a série de teste", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/series", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Ano", ordem: 9 }),
    });
    expect(resposta.status).toBe(201);
    const dados = (await resposta.json()) as { serie: Serie };
    serieQA = dados.serie;
    expect(serieQA?.nome).toBe("QA Ano");
  });

  it("recusa série duplicada mesmo com caixa diferente", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/series", {
      method: "POST",
      body: JSON.stringify({ nome: "qa ano", ordem: 10 }),
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("série");
  });

  it("recusa série com dados inválidos", async () => {
    const semNome = await autenticado(cookieAdmin, "/api/series", {
      method: "POST",
      body: JSON.stringify({ nome: "", ordem: 1 }),
    });
    expect(semNome.status).toBe(400);
    const ordemQuebrada = await autenticado(cookieAdmin, "/api/series", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Outro", ordem: "dois" }),
    });
    expect(ordemQuebrada.status).toBe(400);
  });

  it("cria duas turmas na série com aula padrão", async () => {
    const respostaA = await autenticado(cookieAdmin, "/api/turmas", {
      method: "POST",
      body: JSON.stringify({ serieId: serieQA?.id, nome: "A" }),
    });
    expect(respostaA.status).toBe(201);
    turmaQA = ((await respostaA.json()) as { turma: TurmaApi }).turma;
    expect(turmaQA?.rotulo).toBe("QA Ano A");
    expect(turmaQA?.horarios).toHaveLength(1);
    expect(turmaQA?.horarios[0]?.ordem).toBe(1);
    expect(turmaQA?.horarios[0]?.inicio).toBe("00:00");
    expect(turmaQA?.horarios[0]?.fim).toBe("23:59");
    // Sem aula no domingo: a grade padrão vai de segunda a sábado.
    expect(turmaQA?.horarios[0]?.diasSemana).toEqual([1, 2, 3, 4, 5, 6]);
    aulaQA = turmaQA?.horarios[0] ?? null;

    const respostaB = await autenticado(cookieAdmin, "/api/turmas", {
      method: "POST",
      body: JSON.stringify({ serieId: serieQA?.id, nome: "B" }),
    });
    expect(respostaB.status).toBe(201);
    turmaQB = ((await respostaB.json()) as { turma: TurmaApi }).turma;
  });

  it("recusa turma duplicada na mesma série mesmo com caixa diferente", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/turmas", {
      method: "POST",
      body: JSON.stringify({ serieId: serieQA?.id, nome: "a" }),
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("turma");
  });

  it("recusa turma em série inexistente", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/turmas", {
      method: "POST",
      body: JSON.stringify({ serieId: "00000000-0000-0000-0000-000000000000", nome: "Z" }),
    });
    expect(resposta.status).toBe(404);
  });
});

describe("gestão de aulas (admin)", () => {
  it("coordenação não cria aula", async () => {
    const resposta = await autenticado(cookieCoord, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 2,
        inicio: "07:00",
        fim: "07:50",
        diasSemana: [1, 2, 3, 4, 5],
      }),
    });
    expect(resposta.status).toBe(403);
  });

  it("admin cria aula com horário e dias da semana", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 2,
        inicio: "07:00",
        fim: "07:50",
        diasSemana: [1, 2, 3, 4, 5],
      }),
    });
    expect(resposta.status).toBe(201);
    const dados = (await resposta.json()) as { horario: HorarioApi };
    expect(dados.horario.ordem).toBe(2);
    expect(dados.horario.diasSemana).toEqual([1, 2, 3, 4, 5]);
    aulaQA = dados.horario;
  });

  it("recusa horário invertido, dias vazios e ordem repetida", async () => {
    const invertido = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 3,
        inicio: "10:00",
        fim: "09:00",
        diasSemana: [1],
      }),
    });
    expect(invertido.status).toBe(400);
    const semDias = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 3,
        inicio: "09:00",
        fim: "09:50",
        diasSemana: [],
      }),
    });
    expect(semDias.status).toBe(400);
    const repetida = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 2,
        inicio: "09:00",
        fim: "09:50",
        diasSemana: [1],
      }),
    });
    expect(repetida.status).toBe(409);
  });

  it("recusa aula no domingo ao criar e ao editar", async () => {
    const criada = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 8,
        inicio: "13:00",
        fim: "13:50",
        diasSemana: [1, 7],
      }),
    });
    expect(criada.status).toBe(400);
    expect(((await criada.json()) as { error: string }).error).toBe("Domingo não tem aula.");
    const editada = await autenticado(cookieAdmin, `/api/horarios/${aulaQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ diasSemana: [7] }),
    });
    expect(editada.status).toBe(400);
    expect(((await editada.json()) as { error: string }).error).toBe("Domingo não tem aula.");
  });

  it("admin edita a janela e desativa a aula", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/horarios/${aulaQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ inicio: "07:10", ativo: false }),
    });
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { horario: HorarioApi };
    expect(dados.horario.inicio).toBe("07:10");
    expect(dados.horario.ativo).toBe(false);

    const reativar = await autenticado(cookieAdmin, `/api/horarios/${aulaQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
    expect(reativar.status).toBe(200);
  });
});

describe("gestão de equipe (admin)", () => {
  it("coordenação não lista usuários", async () => {
    const resposta = await autenticado(cookieCoord, "/api/usuarios");
    expect(resposta.status).toBe(403);
  });

  it("recusa senha fora da política", async () => {
    const curta = await autenticado(cookieAdmin, "/api/usuarios", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Equipe", email: "qa-equipe@escola.exemplo", senha: "123" }),
    });
    expect(curta.status).toBe(400);

    const semNumero = await autenticado(cookieAdmin, "/api/usuarios", {
      method: "POST",
      body: JSON.stringify({
        nome: "QA Equipe",
        email: "qa-equipe@escola.exemplo",
        senha: "semnumeros",
      }),
    });
    expect(semNumero.status).toBe(400);
  });

  it("cria conta de coordenação de teste", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/usuarios", {
      method: "POST",
      body: JSON.stringify({
        nome: "QA Equipe",
        email: "qa-equipe@escola.exemplo",
        senha: "QaEquipe2026",
      }),
    });
    expect(resposta.status).toBe(201);
    coordQA = ((await resposta.json()) as { usuario: UsuarioApi }).usuario;
    expect(coordQA?.papel).toBe("COORDENACAO");
  });

  it("recusa e-mail duplicado mesmo com caixa diferente", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/usuarios", {
      method: "POST",
      body: JSON.stringify({
        nome: "QA Equipe",
        email: "QA-EQUIPE@escola.exemplo",
        senha: "QaEquipe2026",
      }),
    });
    expect(resposta.status).toBe(409);
  });

  it("atualiza o nome da conta", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ nome: "QA Equipe Dois" }),
    });
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { usuario: UsuarioApi };
    expect(dados.usuario.nome).toBe("QA Equipe Dois");
  });

  it("admin não rebaixa nem desativa a própria conta", async () => {
    const lista = await autenticado(cookieAdmin, "/api/usuarios");
    const usuarios = ((await lista.json()) as { usuarios: UsuarioApi[] }).usuarios;
    const eu = usuarios.find((usuario) => usuario.email === EMAIL_ADMIN);
    expect(eu).toBeDefined();

    const demove = await autenticado(cookieAdmin, `/api/usuarios/${eu?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ papel: "COORDENACAO" }),
    });
    expect(demove.status).toBe(400);
    const desativa = await autenticado(cookieAdmin, `/api/usuarios/${eu?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    expect(desativa.status).toBe(400);
    // A própria senha muda só pela troca com a senha atual, que as reconfirmações exigem.
    const redefine = await autenticado(cookieAdmin, `/api/usuarios/${eu?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ senha: "QaTomada2026" }),
    });
    expect(redefine.status).toBe(400);
  });

  it("redefinir a senha pela Gestão encerra os acessos abertos da conta", async () => {
    const aberta = await entrar("qa-equipe@escola.exemplo", "QaEquipe2026");
    expect(aberta.status).toBe(200);
    const redefine = await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ senha: "QaRedefinida2026" }),
    });
    expect(redefine.status).toBe(200);
    const sessao = await autenticado(aberta.cookie, "/api/auth/sessao");
    expect(((await sessao.json()) as { usuario: unknown | null }).usuario).toBe(null);

    const volta = await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ senha: "QaEquipe2026" }),
    });
    expect(volta.status).toBe(200);
  });

  it("conta desativada não entra e volta ao reativar", async () => {
    await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    const tentativa = await entrar("qa-equipe@escola.exemplo", "QaEquipe2026");
    expect(tentativa.status).toBe(403);

    await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
    const reativada = await entrar("qa-equipe@escola.exemplo", "QaEquipe2026");
    expect(reativada.status).toBe(200);
  });

  it("limita as tentativas de senha atual na troca de senha", async () => {
    const sessao = await entrar("qa-equipe@escola.exemplo", "QaEquipe2026");
    expect(sessao.status).toBe(200);
    const trocar = (senhaAtual: string) =>
      autenticado(sessao.cookie, "/api/conta/senha", {
        method: "POST",
        body: JSON.stringify({ senhaAtual, senhaNova: "QaEquipe2027" }),
      });
    for (let i = 0; i < 5; i++) expect((await trocar("QaErrada2026")).status).toBe(400);
    // Bloqueada a janela, nem a senha certa passa: a sessão não vira oráculo.
    expect((await trocar("QaEquipe2026")).status).toBe(429);
  });
});

describe("gestão de alunos (admin)", () => {
  it("coordenação não cadastra aluno", async () => {
    const resposta = await autenticado(cookieCoord, "/api/alunos", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Aluno", turmaId: turmaQA?.id }),
    });
    expect(resposta.status).toBe(403);
  });

  it("admin cadastra aluno com origem padrão na própria turma", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/alunos", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Aluno Um", turmaId: turmaQA?.id }),
    });
    expect(resposta.status).toBe(201);
    alunoQA = ((await resposta.json()) as { aluno: AlunoApi }).aluno;
    expect(alunoQA?.turmaOriginalId).toBe(turmaQA?.id);
    expect(alunoQA?.ordem).toBe(1);
  });

  it("cadastra segundo aluno na ordem seguinte", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/alunos", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Aluno Dois", turmaId: turmaQA?.id }),
    });
    const aluno = ((await resposta.json()) as { aluno: AlunoApi }).aluno;
    expect(aluno.ordem).toBe(2);
  });

  it("move o aluno de turma preservando a origem", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/alunos/${alunoQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ turmaId: turmaQB?.id }),
    });
    expect(resposta.status).toBe(200);
    const aluno = ((await resposta.json()) as { aluno: AlunoApi }).aluno;
    expect(aluno.turmaId).toBe(turmaQB?.id);
    expect(aluno.turmaOriginalId).toBe(turmaQA?.id);

    await autenticado(cookieAdmin, `/api/alunos/${alunoQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ turmaId: turmaQA?.id }),
    });
  });

  it("recusa aluno em turma inexistente", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/alunos", {
      method: "POST",
      body: JSON.stringify({
        nome: "QA Aluno Três",
        turmaId: "00000000-0000-0000-0000-000000000000",
      }),
    });
    expect(resposta.status).toBe(404);
  });

  it("coordenação não define origem em massa", async () => {
    const resposta = await autenticado(cookieCoord, "/api/alunos", {
      method: "PATCH",
      body: JSON.stringify({ ids: [alunoQA?.id], turmaOriginalId: turmaQB?.id }),
    });
    expect(resposta.status).toBe(403);
  });

  it("define a turma de origem em massa sem mover a turma atual", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/alunos", {
      method: "PATCH",
      body: JSON.stringify({ ids: [alunoQA?.id], turmaOriginalId: turmaQB?.id }),
    });
    expect(resposta.status).toBe(200);
    const resultado = (await resposta.json()) as { atualizados: number };
    expect(resultado.atualizados).toBe(1);
    const listagem = await autenticado(cookieAdmin, "/api/alunos", { method: "GET" });
    const alunos = (await listagem.json()) as { alunos: AlunoApi[] };
    const aluno = alunos.alunos.find((item) => item.id === alunoQA?.id);
    expect(aluno?.turmaOriginalId).toBe(turmaQB?.id);
    expect(aluno?.turmaId).toBe(turmaQA?.id);
  });

  it("recusa origem em massa sem seleção ou com aluno inexistente", async () => {
    const vazio = await autenticado(cookieAdmin, "/api/alunos", {
      method: "PATCH",
      body: JSON.stringify({ ids: [], turmaOriginalId: turmaQB?.id }),
    });
    expect(vazio.status).toBe(400);
    const sumido = await autenticado(cookieAdmin, "/api/alunos", {
      method: "PATCH",
      body: JSON.stringify({
        ids: ["00000000-0000-0000-0000-000000000000"],
        turmaOriginalId: turmaQB?.id,
      }),
    });
    expect(sumido.status).toBe(404);
  });
});

describe("frequências (uma por turma e dia)", () => {
  it("coordenação de QA entra", async () => {
    const resultado = await entrar("qa-equipe@escola.exemplo", "QaEquipe2026");
    expect(resultado.status).toBe(200);
    cookieCoord = resultado.cookie;
  });

  it("salva a frequência do dia com falta em todas as aulas", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE,
        turmaId: turmaQA?.id,
        faltas: [alunoQA?.id],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { frequencia: FrequenciaApi };
    expect(dados.frequencia.revisao).toBe(1);
    expect(dados.frequencia.atualizadoPorNome).toBe("QA Equipe Dois");
    expect(dados.frequencia.faltas).toHaveLength(1);
    expect(dados.frequencia.faltas[0]?.alunoId).toBe(alunoQA?.id);
    expect(dados.frequencia.faltas[0]?.horarios.length).toBeGreaterThan(1);
    expect(dados.frequencia.aulas).toContain(aulaQA?.id);
    expect(dados.frequencia.aulas).toContain(turmaQA?.horarios[0]?.id);
  });

  it("bloqueia duplicata do mesmo dia e turma com conflito 409", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({ dia: DIA_TESTE, turmaId: turmaQA?.id, faltas: [], revisao: 0 }),
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { conflito: boolean };
    expect(dados.conflito).toBe(true);
  });

  it("salvamentos concorrentes: apenas um vence, o outro recebe 409", async () => {
    const corpo = JSON.stringify({
      dia: DIA_TESTE_2,
      turmaId: turmaQA?.id,
      faltas: [],
      revisao: 0,
      confirmarHistorico: true,
      motivo: "Teste de contrato concorrente com dados sintéticos",
    });
    const [primeira, segunda] = await Promise.all([
      fetch(`${APP_URL}/api/frequencias`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_URL, Cookie: cookieCoord },
        body: corpo,
      }),
      fetch(`${APP_URL}/api/frequencias`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_URL, Cookie: cookieCoord },
        body: corpo,
      }),
    ]);
    const codigos = [primeira.status, segunda.status].sort();
    expect(codigos).toEqual([200, 409]);
  });

  it("atualiza com a revisão vigente e recusa revisão obsoleta", async () => {
    const atualizacao = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({ dia: DIA_TESTE, turmaId: turmaQA?.id, faltas: [], revisao: 1 }),
    });
    expect(atualizacao.status).toBe(200);
    const dados = (await atualizacao.json()) as { frequencia: FrequenciaApi };
    expect(dados.frequencia.revisao).toBe(2);
    expect(dados.frequencia.faltas).toEqual([]);

    const obsoleta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE,
        turmaId: turmaQA?.id,
        faltas: [alunoQA?.id],
        revisao: 1,
      }),
    });
    expect(obsoleta.status).toBe(409);
  });

  it("salva falta apenas nas aulas informadas", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_3,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, horarios: [aulaQA?.id] }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { frequencia: FrequenciaApi };
    expect(dados.frequencia.faltas).toEqual([{ alunoId: alunoQA?.id, horarios: [aulaQA?.id] }]);
  });

  it("recusa aula de outra turma", async () => {
    const aulaDeFora = turmaQB?.horarios[0]?.id;
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_4,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, horarios: [aulaDeFora] }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(400);
  });

  it("recusa aula que não acontece no dia da semana", async () => {
    const criada = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 9,
        inicio: "12:00",
        fim: "12:50",
        diasSemana: [6],
      }),
    });
    expect(criada.status).toBe(201);
    const aulaDeSabado = ((await criada.json()) as { horario: HorarioApi }).horario;
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_5,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, horarios: [aulaDeSabado.id] }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(400);
  });

  it("aceita aluno desativado que já tinha falta registrada", async () => {
    await autenticado(cookieAdmin, `/api/alunos/${alunoQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_3,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, horarios: [aulaQA?.id] }],
        revisao: 1,
      }),
    });
    expect(resposta.status).toBe(200);
    await autenticado(cookieAdmin, `/api/alunos/${alunoQA?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
  });

  it("congela o retrato das aulas e ignora aula criada depois", async () => {
    const antes = await autenticado(
      cookieCoord,
      `/api/frequencias?dia=${DIA_TESTE_3}&turmaId=${turmaQA?.id}`,
    );
    const dadosAntes = (await antes.json()) as { frequencia: FrequenciaApi | null };
    const retratoAntes = dadosAntes.frequencia?.aulas ?? [];
    expect(retratoAntes).toContain(aulaQA?.id);

    const criada = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQA?.id,
        ordem: 11,
        inicio: "13:00",
        fim: "13:50",
        diasSemana: [1, 2, 3, 4, 5],
      }),
    });
    expect(criada.status).toBe(201);
    const nova = ((await criada.json()) as { horario: HorarioApi }).horario;

    const atualizada = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_3,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, horarios: [aulaQA?.id] }],
        revisao: 2,
      }),
    });
    expect(atualizada.status).toBe(200);
    const dadosAtualizada = (await atualizada.json()) as { frequencia: FrequenciaApi };
    expect(dadosAtualizada.frequencia.aulas).toEqual(retratoAntes);
    expect(dadosAtualizada.frequencia.aulas).not.toContain(nova.id);

    const removida = await autenticado(cookieAdmin, `/api/horarios/${nova.id}`, {
      method: "DELETE",
    });
    expect(removida.status).toBe(200);
  });

  it("recusa falta de aluno desativado sem registro anterior", async () => {
    const criado = await autenticado(cookieAdmin, "/api/alunos", {
      method: "POST",
      body: JSON.stringify({ nome: "QA Aluno Inativo", turmaId: turmaQA?.id }),
    });
    const inativo = ((await criado.json()) as { aluno: AlunoApi }).aluno;
    await autenticado(cookieAdmin, `/api/alunos/${inativo.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_4,
        turmaId: turmaQA?.id,
        faltas: [inativo.id],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(400);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("lista de alunos mudou");
  });

  it("recusa dia inválido e turma inválida", async () => {
    const diaInvalido = await autenticado(
      cookieCoord,
      `/api/frequencias?dia=2026-02-30&turmaId=${turmaQA?.id}`,
    );
    expect(diaInvalido.status).toBe(400);
    const turmaInvalida = await autenticado(
      cookieCoord,
      `/api/frequencias?dia=${DIA_TESTE}&turmaId=abc`,
    );
    expect(turmaInvalida.status).toBe(400);
  });

  it("recusa chamada em domingo, mesmo com a grade padrão da turma", async () => {
    // 2026-06-14 é um domingo.
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({ dia: "2026-06-14", turmaId: turmaQA?.id, faltas: [], revisao: 0 }),
    });
    expect(resposta.status).toBe(400);
    expect(((await resposta.json()) as { error: string }).error).toBe(
      "Domingo não tem aula nem chamada.",
    );
    const gravadas = await banco?.query(
      "select 1 from frequencias where turma_id = $1 and dia = '2026-06-14'",
      [turmaQA?.id],
    );
    expect(gravadas?.rowCount).toBe(0);
  });

  it("recusa registro em dia futuro", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: "2099-06-15",
        turmaId: turmaQA?.id,
        faltas: [],
        revisao: 0,
      }),
    });
    expect(resposta.status).toBe(400);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("dia futuro");
  });

  it("consulta por dia e por mês com filtros", async () => {
    const porDia = await autenticado(
      cookieCoord,
      `/api/frequencias?dia=${DIA_TESTE}&turmaId=${turmaQA?.id}`,
    );
    expect(porDia.status).toBe(200);
    const dadosDia = (await porDia.json()) as { frequencia: FrequenciaApi | null };
    expect(dadosDia.frequencia?.revisao).toBe(2);

    const porMes = await autenticado(cookieCoord, "/api/frequencias?mes=2026-06");
    expect(porMes.status).toBe(200);
    const dadosMes = (await porMes.json()) as { frequencias: FrequenciaApi[] };
    expect(dadosMes.frequencias.some((frequencia) => frequencia.dia === DIA_TESTE)).toBe(true);

    const porTurma = await autenticado(
      cookieCoord,
      `/api/frequencias?mes=2026-06&turmaId=${turmaQB?.id}`,
    );
    const dadosTurma = (await porTurma.json()) as { frequencias: FrequenciaApi[] };
    expect(dadosTurma.frequencias.every((frequencia) => frequencia.turmaId === turmaQB?.id)).toBe(
      true,
    );

    const listaUsuarios = await autenticado(cookieAdmin, "/api/usuarios");
    const usuarios = ((await listaUsuarios.json()) as { usuarios: UsuarioApi[] }).usuarios;
    const autora = usuarios.find((usuario) => usuario.email === "qa-equipe@escola.exemplo");
    const porAutoria = await autenticado(
      cookieCoord,
      `/api/frequencias?mes=2026-06&registradoPor=${autora?.id}`,
    );
    expect(porAutoria.status).toBe(200);
    const dadosAutoria = (await porAutoria.json()) as { frequencias: FrequenciaApi[] };
    expect(dadosAutoria.frequencias.length).toBeGreaterThan(0);
  });

  it("preserva o histórico ao excluir a conta autora", async () => {
    const excluir = await autenticado(cookieAdmin, `/api/usuarios/${coordQA?.id}`, {
      method: "DELETE",
    });
    expect(excluir.status).toBe(200);
    const consulta = await autenticado(
      cookieAdmin,
      `/api/frequencias?dia=${DIA_TESTE}&turmaId=${turmaQA?.id}`,
    );
    const dados = (await consulta.json()) as { frequencia: FrequenciaApi | null };
    expect(dados.frequencia).not.toBeNull();
    expect(dados.frequencia?.atualizadoPorNome).toBe(null);
    coordQA = null;
  });
});

describe("remoções com histórico", () => {
  it("turma com alunos não é excluída", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/turmas/${turmaQA?.id}`, {
      method: "DELETE",
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("Mova ou exclua");
  });

  it("série com turmas não é excluída", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/series/${serieQA?.id}`, {
      method: "DELETE",
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("turmas");
  });

  it("aula com faltas registradas não é excluída", async () => {
    const resposta = await autenticado(cookieAdmin, `/api/horarios/${aulaQA?.id}`, {
      method: "DELETE",
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("Desative");
  });

  it("aula sem histórico é excluída", async () => {
    const criada = await autenticado(cookieAdmin, "/api/horarios", {
      method: "POST",
      body: JSON.stringify({
        turmaId: turmaQB?.id,
        ordem: 2,
        inicio: "08:00",
        fim: "08:50",
        diasSemana: [1],
      }),
    });
    const aula = ((await criada.json()) as { horario: HorarioApi }).horario;
    const resposta = await autenticado(cookieAdmin, `/api/horarios/${aula.id}`, {
      method: "DELETE",
    });
    expect(resposta.status).toBe(200);
  });
});

describe("chamada com justificativa, período e acumulado", () => {
  beforeAll(async () => {
    // A conta de coordenação de QA foi excluída na bateria anterior;
    // aqui voltamos à conta fixa de demonstração.
    const reentrada = await entrar(EMAIL_COORD, SENHA_COORD);
    cookieCoord = reentrada.cookie;
  });

  it("salva falta justificada com o código do catálogo", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_4,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, justificativa: "D", observacao: null }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { frequencia: FrequenciaApi };
    expect(dados.frequencia.faltas[0]?.justificativa).toBe("D");
  });

  it("recusa justificativa fora do catálogo", async () => {
    const resposta = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_5,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, justificativa: "X" }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(resposta.status).toBe(400);
  });

  it("consulta o dia inteiro sem turma", async () => {
    const resposta = await autenticado(cookieCoord, `/api/frequencias?dia=${DIA_TESTE_4}`);
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { frequencias: FrequenciaApi[] };
    expect(Array.isArray(dados.frequencias)).toBe(true);
    expect(dados.frequencias.some((frequencia) => frequencia.turmaId === turmaQA?.id)).toBe(true);
  });

  it("consulta por período e recusa período invertido", async () => {
    const resposta = await autenticado(
      cookieCoord,
      `/api/frequencias?de=${DIA_TESTE_4}&ate=${DIA_TESTE_5}`,
    );
    expect(resposta.status).toBe(200);
    const invertido = await autenticado(
      cookieCoord,
      `/api/frequencias?de=${DIA_TESTE_5}&ate=${DIA_TESTE_4}`,
    );
    expect(invertido.status).toBe(400);
  });

  it("devolve o acumulado por aluno", async () => {
    const resposta = await autenticado(cookieCoord, `/api/frequencias/resumo?ate=${DIA_TESTE_4}`);
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as {
      resumo: {
        diasLetivos: number;
        porAluno: { alunoId: string; faltas: number; faltasJustificadas: number }[];
      };
    };
    expect(dados.resumo.diasLetivos).toBeGreaterThan(0);
    const acumulado = dados.resumo.porAluno.find((item) => item.alunoId === alunoQA?.id);
    expect(acumulado?.faltasJustificadas).toBeGreaterThanOrEqual(1);
  });
});

describe("saídas antecipadas", () => {
  it("recusa saída com data de domingo", async () => {
    const resposta = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: "2026-06-14",
        momento: "aula_2",
        justificativa: "CM",
        liberadoPorCodigo: "QADIR",
      }),
    });
    expect(resposta.status).toBe(400);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("Domingo não tem aula");
  });

  it("aceita saída no sábado anterior ao domingo corrente", async () => {
    const resposta = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: "2026-06-13",
        momento: "aula_2",
        justificativa: "CM",
        liberadoPorCodigo: "QADIR",
        confirmarHistorico: true,
        motivo: "Teste sintético de saída no sábado",
      }),
    });
    expect(resposta.status).toBe(201);
  });

  it("coordenação registra a saída com quem liberou", async () => {
    const resposta = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_4,
        momento: "aula_2",
        justificativa: "CM",
        observacao: null,
        liberadoPorCodigo: "QADIR",
        confirmarHistorico: true,
        motivo: "Teste sintético de saída histórica",
      }),
    });
    expect(resposta.status).toBe(201);
    const dados = (await resposta.json()) as {
      saida: {
        id: string;
        alunoId: string;
        momento: string;
        horario: string | null;
        liberadoPorCodigo: string | null;
        liberadoPorNome: string | null;
      };
    };
    expect(dados.saida.momento).toBe("aula_2");
    expect(dados.saida.horario).toBe("08:30");
    expect(dados.saida.liberadoPorCodigo).toBe("QADIR");
    expect(dados.saida.liberadoPorNome).toBe("QA Diretor");
    saidaQA = { id: dados.saida.id, alunoId: dados.saida.alunoId, momento: dados.saida.momento };
  });

  it("recusa saída repetida no mesmo dia", async () => {
    const resposta = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_4,
        momento: "aula_3",
        justificativa: "D",
        liberadoPorCodigo: "QACOR1",
        confirmarHistorico: true,
        motivo: "Teste sintético de saída repetida",
      }),
    });
    expect(resposta.status).toBe(409);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("já tem uma saída");
  });

  it("exige um horário válido na saída", async () => {
    for (const horario of [undefined, "", "8:30", "24:00", "08:60", "meio-dia"]) {
      const resposta = await autenticado(cookieCoord, "/api/saidas", {
        method: "POST",
        body: JSON.stringify({
          ...(horario === undefined ? {} : { horario }),
          alunoId: alunoQA?.id,
          dia: DIA_TESTE_5,
          momento: "aula_1",
          justificativa: "D",
          liberadoPorCodigo: "QACOR2",
        }),
      });
      expect(resposta.status).toBe(400);
    }
  });

  it("recusa momento, justificativa e dia futuro inválidos", async () => {
    const momento = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "madrugada",
        justificativa: "D",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(momento.status).toBe(400);
    const justificativa = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "aula_1",
        justificativa: "X",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(justificativa.status).toBe(400);
    const futuro = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: "2099-06-15",
        momento: "aula_1",
        justificativa: "D",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(futuro.status).toBe(400);
  });

  it("lista saídas por dia e por período", async () => {
    const porDia = await autenticado(cookieCoord, `/api/saidas?dia=${DIA_TESTE_4}`);
    expect(porDia.status).toBe(200);
    const dadosDia = (await porDia.json()) as { saidas: { id: string }[] };
    expect(dadosDia.saidas.some((saida) => saida.id === saidaQA?.id)).toBe(true);

    const porPeriodo = await autenticado(
      cookieCoord,
      `/api/saidas?de=${DIA_TESTE_4}&ate=${DIA_TESTE_5}`,
    );
    expect(porPeriodo.status).toBe(200);
    const dadosPeriodo = (await porPeriodo.json()) as { saidas: unknown[] };
    expect(dadosPeriodo.saidas.length).toBeGreaterThan(0);
  });

  it("remove a saída para correção", async () => {
    const resposta = await autenticado(cookieCoord, `/api/saidas/${saidaQA?.id}`, {
      method: "DELETE",
    });
    expect(resposta.status).toBe(200);
    const conferencia = await autenticado(cookieCoord, `/api/saidas?dia=${DIA_TESTE_4}`);
    const dados = (await conferencia.json()) as { saidas: { id: string }[] };
    expect(dados.saidas.some((saida) => saida.id === saidaQA?.id)).toBe(false);
  });

  it("recusa texto fora de aula, acima de 100 e observação em aula", async () => {
    const foraDeAula = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "intervalo_1",
        justificativa: "D",
        texto: "Saiu para beber água",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(foraDeAula.status).toBe(400);

    const longo = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "aula_1",
        justificativa: "D",
        texto: "a".repeat(101),
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(longo.status).toBe(400);
    expect(((await longo.json()) as { error: string }).error).toContain("100 caracteres");

    const observacao = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "aula_1",
        justificativa: "O",
        observacao: "Na aula use o texto",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(observacao.status).toBe(400);
  });

  it("registra saída durante a aula com o texto opcional", async () => {
    const resposta = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "aula_1",
        justificativa: "D",
        texto: "Saiu para a coordenação",
        liberadoPorCodigo: "QACOR1",
        confirmarHistorico: true,
        motivo: "Teste sintético de saída durante a aula",
      }),
    });
    expect(resposta.status).toBe(201);
    const criada = (await resposta.json()) as {
      saida: { id: string; texto: string | null; observacao: string | null };
    };
    expect(criada.saida.texto).toBe("Saiu para a coordenação");
    expect(criada.saida.observacao).toBeNull();

    const lista = await autenticado(cookieCoord, `/api/saidas?dia=${DIA_TESTE_5}`);
    const dados = (await lista.json()) as { saidas: { id: string; texto: string | null }[] };
    expect(dados.saidas.find((item) => item.id === criada.saida.id)?.texto).toBe(
      "Saiu para a coordenação",
    );

    await autenticado(cookieCoord, `/api/saidas/${criada.saida.id}`, { method: "DELETE" });
  });

  it("mantém Outros sem texto na aula e preserva o texto na cópia JSON", async () => {
    const semTexto = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_4,
        momento: "aula_3",
        justificativa: "O",
        liberadoPorCodigo: "QADIR",
        confirmarHistorico: true,
        motivo: "Teste sintético de saída sem texto",
      }),
    });
    expect(semTexto.status).toBe(201);
    const criada = (await semTexto.json()) as { saida: { id: string; texto: string | null } };
    expect(criada.saida.texto).toBeNull();

    const copia = await autenticado(cookieAdmin, "/api/backup/exportar", {
      method: "POST",
      body: JSON.stringify({ senha: SENHA_ADMIN }),
    });
    expect(copia.status).toBe(200);
    const documento = (await copia.json()) as {
      saidas: { id: string; texto?: string | null; liberadoPorCodigo?: string | null }[];
    };
    const naCopia = documento.saidas.find((item) => item.id === criada.saida.id);
    expect(naCopia?.texto ?? null).toBeNull();
    expect(naCopia?.liberadoPorCodigo).toBe("QADIR");

    await autenticado(cookieCoord, `/api/saidas/${criada.saida.id}`, { method: "DELETE" });
  });

  it("registra justificativa escrita e recusa responsável fora da lista", async () => {
    const escrita = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE,
        momento: "intervalo_1",
        texto: "Foi buscar o irmão",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(escrita.status).toBe(201);
    const criada = (await escrita.json()) as {
      saida: {
        id: string;
        justificativa: string | null;
        texto: string | null;
        liberadoPorNome: string | null;
      };
    };
    expect(criada.saida.justificativa).toBeNull();
    expect(criada.saida.texto).toBe("Foi buscar o irmão");
    expect(criada.saida.liberadoPorNome).toBe("QA Supervisora");
    await autenticado(cookieCoord, `/api/saidas/${criada.saida.id}`, { method: "DELETE" });

    const semMotivo = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE,
        momento: "aula_1",
        liberadoPorCodigo: "QADIR",
      }),
    });
    expect(semMotivo.status).toBe(400);

    const foraDaLista = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE,
        momento: "aula_1",
        texto: "Consulta",
        liberadoPorCodigo: "demo",
      }),
    });
    expect(foraDaLista.status).toBe(400);
  });
});

describe("configurações e responsáveis", () => {
  it("coordenação lê mas não altera as configurações", async () => {
    const leitura = await autenticado(cookieCoord, "/api/configuracoes");
    expect(leitura.status).toBe(200);
    const alteracao = await autenticado(cookieCoord, "/api/configuracoes", {
      method: "PATCH",
      body: JSON.stringify({ frequenciaPorAula: true }),
    });
    expect(alteracao.status).toBe(403);
  });

  it("administração alterna os recursos e volta ao padrão", async () => {
    const ligar = await autenticado(cookieAdmin, "/api/configuracoes", {
      method: "PATCH",
      body: JSON.stringify({ frequenciaPorAula: true }),
    });
    expect(ligar.status).toBe(200);
    const dadosLigar = (await ligar.json()) as { configuracoes: { frequenciaPorAula: boolean } };
    expect(dadosLigar.configuracoes.frequenciaPorAula).toBe(true);

    const desligar = await autenticado(cookieAdmin, "/api/configuracoes", {
      method: "PATCH",
      body: JSON.stringify({ frequenciaPorAula: false }),
    });
    expect(desligar.status).toBe(200);
    const dadosDesligar = (await desligar.json()) as {
      configuracoes: { frequenciaPorAula: boolean };
    };
    expect(dadosDesligar.configuracoes.frequenciaPorAula).toBe(false);
  });

  it("valida e grava os limites de infrequência", async () => {
    const antes = await autenticado(cookieAdmin, "/api/configuracoes");
    const inicial = (await antes.json()) as { configuracoes: Configuracoes };
    try {
      for (const corpo of [
        { infrequenciaAtencaoPercentual: 20, infrequenciaCriticaPercentual: 20 },
        { infrequenciaAtencaoPercentual: 30, infrequenciaCriticaPercentual: 20 },
        { infrequenciaAtencaoPercentual: -1, infrequenciaCriticaPercentual: 20 },
        { infrequenciaAtencaoPercentual: 10, infrequenciaCriticaPercentual: 101 },
      ]) {
        const resposta = await autenticado(cookieAdmin, "/api/configuracoes", {
          method: "PATCH",
          body: JSON.stringify(corpo),
        });
        expect(resposta.status).toBe(400);
      }
      const valido = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          infrequenciaAtencaoPercentual: 5,
          infrequenciaCriticaPercentual: 15,
        }),
      });
      expect(valido.status).toBe(200);
      const dados = (await valido.json()) as {
        configuracoes: {
          infrequenciaAtencaoPercentual: number;
          infrequenciaCriticaPercentual: number;
        };
      };
      expect(dados.configuracoes.infrequenciaAtencaoPercentual).toBe(5);
      expect(dados.configuracoes.infrequenciaCriticaPercentual).toBe(15);
    } finally {
      const atual = await autenticado(cookieAdmin, "/api/configuracoes");
      const corpoAtual = (await atual.json()) as { configuracoes: Configuracoes };
      const restaurar = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          infrequenciaAtencaoPercentual: inicial.configuracoes.infrequenciaAtencaoPercentual,
          infrequenciaCriticaPercentual: inicial.configuracoes.infrequenciaCriticaPercentual,
          atualizadoEm: corpoAtual.configuracoes.atualizadoEm,
        }),
      });
      expect(restaurar.status).toBe(200);
    }
  });

  it("valida e grava os botões da barra inferior por classe", async () => {
    const antes = await autenticado(cookieAdmin, "/api/configuracoes");
    const inicial = (await antes.json()) as { configuracoes: Configuracoes };
    try {
      for (const corpo of [
        { barraInferior: {} },
        { barraInferior: { DIRETOR_TURMA: ["painel"] } },
        {
          barraInferior: { ADMIN: ["painel", "chamada", "chamada-parcial", "horarios", "gestao"] },
        },
        { barraInferior: { COORDENACAO: ["painel", "painel"] } },
        { barraInferior: { SECRETARIA: ["chamada"] } },
      ]) {
        const resposta = await autenticado(cookieAdmin, "/api/configuracoes", {
          method: "PATCH",
          body: JSON.stringify(corpo),
        });
        expect(resposta.status).toBe(400);
      }
      const valido = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          barraInferior: {
            COORDENACAO: ["chamada", "saidas", "alunos", "relatorios"],
          },
        }),
      });
      expect(valido.status).toBe(200);
      const dados = (await valido.json()) as { configuracoes: Configuracoes };
      expect(dados.configuracoes.barraInferior.COORDENACAO).toEqual([
        "chamada",
        "saidas",
        "alunos",
        "relatorios",
      ]);
      expect(dados.configuracoes.barraInferior.ADMIN).toEqual(
        inicial.configuracoes.barraInferior.ADMIN,
      );
      expect(dados.configuracoes.barraInferior.SECRETARIA).toEqual(
        inicial.configuracoes.barraInferior.SECRETARIA,
      );
    } finally {
      const atual = await autenticado(cookieAdmin, "/api/configuracoes");
      const corpoAtual = (await atual.json()) as { configuracoes: Configuracoes };
      const restaurar = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          barraInferior: inicial.configuracoes.barraInferior,
          atualizadoEm: corpoAtual.configuracoes.atualizadoEm,
        }),
      });
      expect(restaurar.status).toBe(200);
    }
  });

  it("lista a equipe ativa como responsável", async () => {
    const resposta = await autenticado(cookieCoord, "/api/responsaveis");
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { responsaveis: { nome: string }[] };
    expect(dados.responsaveis.length).toBeGreaterThan(0);
  });

  it("persiste a seleção de origem e preserva os dados ao desligar e religar", async () => {
    const cliente = banco;
    if (!cliente) throw new Error("O banco isolado é obrigatório para conferir a preservação.");
    const leitura = await autenticado(cookieAdmin, "/api/configuracoes");
    const inicial = (await leitura.json()) as { configuracoes: Configuracoes };
    const serieId = serieQA?.id ?? "";
    const turmaId = turmaQA?.id ?? "";
    const alunosAntes = await cliente.query(
      "select id, nome, turma_id, turma_original_id from alunos where nome like 'QA%' order by id",
    );
    const frequenciasAntes = await cliente.query(
      "select id, turma_id, dia, revisao from frequencias where dia = any($1::date[]) order by id",
      [DIAS_TESTE],
    );
    try {
      const selecionar = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          origemNaChamada: true,
          origemNaChamadaSerieIds: [serieId, serieId],
          origemNaChamadaTurmaIds: [turmaId],
        }),
      });
      expect(selecionar.status).toBe(200);
      const configurada = (await selecionar.json()) as { configuracoes: Configuracoes };
      expect(configurada.configuracoes.origemNaChamadaSerieIds).toEqual([serieId]);
      expect(configurada.configuracoes.origemNaChamadaTurmaIds).toEqual([turmaId]);
      for (const ligada of [false, true]) {
        const alternar = await autenticado(cookieAdmin, "/api/configuracoes", {
          method: "PATCH",
          body: JSON.stringify({ origemNaChamada: ligada }),
        });
        expect(alternar.status).toBe(200);
        const recarregar = await autenticado(cookieCoord, "/api/configuracoes");
        const dados = (await recarregar.json()) as { configuracoes: Configuracoes };
        const { atualizadoEm: _atualizadoEm, ...base } = configurada.configuracoes;
        expect(dados.configuracoes).toMatchObject({
          ...base,
          origemNaChamada: ligada,
        });
      }
      const alunosDepois = await cliente.query(
        "select id, nome, turma_id, turma_original_id from alunos where nome like 'QA%' order by id",
      );
      const frequenciasDepois = await cliente.query(
        "select id, turma_id, dia, revisao from frequencias where dia = any($1::date[]) order by id",
        [DIAS_TESTE],
      );
      expect(alunosDepois.rows).toEqual(alunosAntes.rows);
      expect(frequenciasDepois.rows).toEqual(frequenciasAntes.rows);
      const copia = await autenticado(cookieAdmin, "/api/backup/exportar", {
        method: "POST",
        body: JSON.stringify({ senha: SENHA_ADMIN }),
      });
      const exportada = (await copia.json()) as { configuracoes: Configuracoes };
      const { atualizadoEm: _exportadaEm, ...exportadaSemVersao } = exportada.configuracoes;
      const { atualizadoEm: _configuradaEm, ...configuradaSemVersao } = configurada.configuracoes;
      expect(exportadaSemVersao).toEqual(configuradaSemVersao);
    } finally {
      const atual = await autenticado(cookieAdmin, "/api/configuracoes");
      const atualBody = (await atual.json()) as { configuracoes: Configuracoes };
      const restaurar = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify({
          ...inicial.configuracoes,
          atualizadoEm: atualBody.configuracoes.atualizadoEm,
        }),
      });
      expect(restaurar.status).toBe(200);
    }
  });

  it("recusa seleções inválidas ou inexistentes sem alterar a configuração", async () => {
    const antes = await autenticado(cookieAdmin, "/api/configuracoes");
    const inicial = await antes.json();
    for (const corpo of [
      { origemNaChamadaSerieIds: ["inválido"] },
      { origemNaChamadaTurmaIds: ["00000000-0000-4000-8000-000000000000"] },
      { origemNaChamada: true, origemNaChamadaSerieIds: ["00000000-0000-4000-8000-000000000000"] },
    ]) {
      const resposta = await autenticado(cookieAdmin, "/api/configuracoes", {
        method: "PATCH",
        body: JSON.stringify(corpo),
      });
      expect(resposta.status).toBe(400);
    }
    const coordenacao = await autenticado(cookieCoord, "/api/configuracoes", {
      method: "PATCH",
      body: JSON.stringify({ origemNaChamada: true }),
    });
    expect(coordenacao.status).toBe(403);
    const depois = await autenticado(cookieAdmin, "/api/configuracoes");
    expect(await depois.json()).toEqual(inicial);
  });
});

describe("cópia de segurança", () => {
  it("coordenação não exporta a cópia", async () => {
    const resposta = await autenticado(cookieCoord, "/api/backup/exportar", {
      method: "POST",
      body: JSON.stringify({ senha: SENHA_ADMIN }),
    });
    expect(resposta.status).toBe(403);
  });

  it("administração exporta e importa a própria cópia sem conflitos", async () => {
    const exportacao = await autenticado(cookieAdmin, "/api/backup/exportar", {
      method: "POST",
      body: JSON.stringify({ senha: SENHA_ADMIN }),
    });
    expect(exportacao.status).toBe(200);
    const copia = (await exportacao.json()) as {
      formato: string;
      versao: number;
      series: unknown[];
    };
    expect(copia.formato).toBe("frequenciapp");
    expect(copia.versao).toBe(1);
    expect(copia.series.length).toBeGreaterThan(0);

    const importacao = await autenticado(cookieAdmin, "/api/backup", {
      method: "POST",
      body: JSON.stringify(copia),
    });
    expect(importacao.status).toBe(200);
    const resultado = (await importacao.json()) as {
      adicionadas: number;
      identicas: number;
      conflitos: number;
    };
    expect(resultado.adicionadas).toBe(0);
    expect(resultado.conflitos).toBe(0);
    expect(resultado.identicas).toBeGreaterThan(0);
  });

  it("recusa arquivo em outro formato", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/backup", {
      method: "POST",
      body: JSON.stringify({ formato: "outro" }),
    });
    expect(resposta.status).toBe(400);
    const dados = (await resposta.json()) as { error: string };
    expect(dados.error).toContain("formato do FrequenciApp");
  });
});

describe("catálogo de justificativas", () => {
  it("coordenação lê o catálogo em ordem alfabética", async () => {
    const resposta = await autenticado(cookieCoord, "/api/justificativas");
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as {
      justificativas: { codigo: string; rotulo: string; ativo: boolean }[];
    };
    expect(dados.justificativas.length).toBeGreaterThanOrEqual(12);
    const rotulos = dados.justificativas.map((item) => item.rotulo);
    const ordenados = [...rotulos].sort((a, b) =>
      a.localeCompare(b, "pt-BR", { sensitivity: "base" }),
    );
    expect(rotulos).toEqual(ordenados);
    expect(dados.justificativas.some((item) => item.codigo === "D")).toBe(true);
  });

  it("coordenação não cria, edita nem exclui", async () => {
    const criar = await autenticado(cookieCoord, "/api/justificativas", {
      method: "POST",
      body: JSON.stringify({ codigo: "QA", rotulo: "QA Justificativa" }),
    });
    expect(criar.status).toBe(403);
    const editar = await autenticado(cookieCoord, "/api/justificativas/D", {
      method: "PATCH",
      body: JSON.stringify({ rotulo: "Outro" }),
    });
    expect(editar.status).toBe(403);
    const excluir = await autenticado(cookieCoord, "/api/justificativas/QA", {
      method: "DELETE",
    });
    expect(excluir.status).toBe(403);
  });

  it("administração cria e recusa duplicata e dados inválidos", async () => {
    const criar = await autenticado(cookieAdmin, "/api/justificativas", {
      method: "POST",
      body: JSON.stringify({ codigo: "QA", rotulo: "QA Justificativa" }),
    });
    expect(criar.status).toBe(201);
    const dados = (await criar.json()) as { justificativa: { codigo: string; ativo: boolean } };
    expect(dados.justificativa.codigo).toBe("QA");
    expect(dados.justificativa.ativo).toBe(true);

    const duplicada = await autenticado(cookieAdmin, "/api/justificativas", {
      method: "POST",
      body: JSON.stringify({ codigo: "qa", rotulo: "Outra" }),
    });
    expect(duplicada.status).toBe(409);

    const codigoInvalido = await autenticado(cookieAdmin, "/api/justificativas", {
      method: "POST",
      body: JSON.stringify({ codigo: "1x", rotulo: "Inválida" }),
    });
    expect(codigoInvalido.status).toBe(400);

    const rotuloCurto = await autenticado(cookieAdmin, "/api/justificativas", {
      method: "POST",
      body: JSON.stringify({ codigo: "QQ", rotulo: "a" }),
    });
    expect(rotuloCurto.status).toBe(400);
  });

  it("administração edita o rótulo e alterna a situação", async () => {
    const editar = await autenticado(cookieAdmin, "/api/justificativas/QA", {
      method: "PATCH",
      body: JSON.stringify({ rotulo: "QA Justificativa Editada" }),
    });
    expect(editar.status).toBe(200);
    const dadosEditar = (await editar.json()) as {
      justificativa: { rotulo: string; ativo: boolean };
    };
    expect(dadosEditar.justificativa.rotulo).toBe("QA Justificativa Editada");

    const desativar = await autenticado(cookieAdmin, "/api/justificativas/QA", {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    expect(desativar.status).toBe(200);
    expect(
      ((await desativar.json()) as { justificativa: { ativo: boolean } }).justificativa.ativo,
    ).toBe(false);

    const inexistente = await autenticado(cookieAdmin, "/api/justificativas/ZZ", {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
    expect(inexistente.status).toBe(404);
  });

  it("recusa justificativa fora do catálogo na chamada e na saída", async () => {
    const chamada = await autenticado(cookieCoord, "/api/frequencias", {
      method: "POST",
      body: JSON.stringify({
        dia: DIA_TESTE_5,
        turmaId: turmaQA?.id,
        faltas: [{ alunoId: alunoQA?.id, justificativa: "ZZZ" }],
        revisao: 0,
        confirmarHistorico: true,
        motivo: "Teste de contrato com dados sintéticos",
      }),
    });
    expect(chamada.status).toBe(400);
    const dadosChamada = (await chamada.json()) as { error: string };
    expect(dadosChamada.error).toContain("não está no catálogo");

    const saida = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_5,
        momento: "aula_1",
        justificativa: "ZZZ",
        liberadoPorCodigo: "QACOR2",
      }),
    });
    expect(saida.status).toBe(400);
  });

  it("exclusão bloqueada em uso e permitida sem histórico", async () => {
    const emUso = await autenticado(cookieAdmin, "/api/justificativas/D", { method: "DELETE" });
    expect(emUso.status).toBe(409);
    const dadosEmUso = (await emUso.json()) as { error: string };
    expect(dadosEmUso.error).toContain("em uso");

    const semUso = await autenticado(cookieAdmin, "/api/justificativas/QA", { method: "DELETE" });
    expect(semUso.status).toBe(200);
  });

  it("a cópia de segurança inclui os catálogos", async () => {
    const resposta = await autenticado(cookieAdmin, "/api/backup/exportar", {
      method: "POST",
      body: JSON.stringify({ senha: SENHA_ADMIN }),
    });
    expect(resposta.status).toBe(200);
    const copia = (await resposta.json()) as {
      justificativas?: unknown[];
      liberadores?: unknown[];
    };
    expect(Array.isArray(copia.justificativas)).toBe(true);
    expect(copia.justificativas?.length ?? 0).toBeGreaterThanOrEqual(12);
    expect(copia.liberadores?.length ?? 0).toBeGreaterThanOrEqual(3);
  });
});

describe("catálogo de quem libera as saídas", () => {
  it("coordenação lê o catálogo em ordem alfabética", async () => {
    const resposta = await autenticado(cookieCoord, "/api/liberadores");
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as {
      liberadores: { codigo: string; rotulo: string; ativo: boolean }[];
    };
    expect(dados.liberadores.length).toBeGreaterThanOrEqual(3);
    const rotulos = dados.liberadores.map((item) => item.rotulo);
    const ordenados = [...rotulos].sort((a, b) =>
      a.localeCompare(b, "pt-BR", { sensitivity: "base" }),
    );
    expect(rotulos).toEqual(ordenados);
    expect(dados.liberadores.find((item) => item.codigo === "QADIR")?.rotulo).toBe("QA Diretor");
  });

  it("coordenação não cria, edita nem exclui", async () => {
    const criar = await autenticado(cookieCoord, "/api/liberadores", {
      method: "POST",
      body: JSON.stringify({ codigo: "QAL", rotulo: "QA Liberador" }),
    });
    expect(criar.status).toBe(403);
    const editar = await autenticado(cookieCoord, "/api/liberadores/QADIR", {
      method: "PATCH",
      body: JSON.stringify({ rotulo: "Outro" }),
    });
    expect(editar.status).toBe(403);
    const excluir = await autenticado(cookieCoord, "/api/liberadores/QAL", {
      method: "DELETE",
    });
    expect(excluir.status).toBe(403);
  });

  it("administração cria e recusa duplicata e dados inválidos", async () => {
    const criar = await autenticado(cookieAdmin, "/api/liberadores", {
      method: "POST",
      body: JSON.stringify({ codigo: "QAL", rotulo: "QA Liberador" }),
    });
    expect(criar.status).toBe(201);
    const dados = (await criar.json()) as { liberador: { codigo: string; ativo: boolean } };
    expect(dados.liberador.codigo).toBe("QAL");
    expect(dados.liberador.ativo).toBe(true);

    const duplicado = await autenticado(cookieAdmin, "/api/liberadores", {
      method: "POST",
      body: JSON.stringify({ codigo: "qal", rotulo: "Outro" }),
    });
    expect(duplicado.status).toBe(409);

    const codigoInvalido = await autenticado(cookieAdmin, "/api/liberadores", {
      method: "POST",
      body: JSON.stringify({ codigo: "1x", rotulo: "Inválido" }),
    });
    expect(codigoInvalido.status).toBe(400);

    const rotuloCurto = await autenticado(cookieAdmin, "/api/liberadores", {
      method: "POST",
      body: JSON.stringify({ codigo: "QQ", rotulo: "a" }),
    });
    expect(rotuloCurto.status).toBe(400);
  });

  it("administração edita o rótulo e alterna a situação", async () => {
    const editar = await autenticado(cookieAdmin, "/api/liberadores/QAL", {
      method: "PATCH",
      body: JSON.stringify({ rotulo: "QA Porteiro" }),
    });
    expect(editar.status).toBe(200);
    const dadosEditar = (await editar.json()) as { liberador: { rotulo: string } };
    expect(dadosEditar.liberador.rotulo).toBe("QA Porteiro");

    const desativar = await autenticado(cookieAdmin, "/api/liberadores/QAL", {
      method: "PATCH",
      body: JSON.stringify({ ativo: false }),
    });
    expect(desativar.status).toBe(200);
    expect(((await desativar.json()) as { liberador: { ativo: boolean } }).liberador.ativo).toBe(
      false,
    );

    const reativar = await autenticado(cookieAdmin, "/api/liberadores/QAL", {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
    expect(reativar.status).toBe(200);

    const inexistente = await autenticado(cookieAdmin, "/api/liberadores/ZZ", {
      method: "PATCH",
      body: JSON.stringify({ ativo: true }),
    });
    expect(inexistente.status).toBe(404);
  });

  it("exclusão bloqueada em uso e permitida sem histórico", async () => {
    const saida = await autenticado(cookieCoord, "/api/saidas", {
      method: "POST",
      body: JSON.stringify({
        horario: "08:30",
        alunoId: alunoQA?.id,
        dia: DIA_TESTE_2,
        momento: "aula_1",
        justificativa: "D",
        liberadoPorCodigo: "QAL",
        confirmarHistorico: true,
        motivo: "Teste sintético do catálogo de liberadores",
      }),
    });
    expect(saida.status).toBe(201);
    const criada = (await saida.json()) as {
      saida: { id: string; liberadoPorNome: string | null };
    };
    expect(criada.saida.liberadoPorNome).toBe("QA Porteiro");

    const emUso = await autenticado(cookieAdmin, "/api/liberadores/QAL", { method: "DELETE" });
    expect(emUso.status).toBe(409);
    expect(((await emUso.json()) as { error: string }).error).toContain("em uso");

    await autenticado(cookieCoord, `/api/saidas/${criada.saida.id}`, { method: "DELETE" });
    const semUso = await autenticado(cookieAdmin, "/api/liberadores/QAL", { method: "DELETE" });
    expect(semUso.status).toBe(200);
  });
});

describe("conta: troca de senha", () => {
  beforeAll(async () => {
    // As baterias de frequência usam a conta QA; aqui voltamos à conta fixa.
    const reentrada = await entrar(EMAIL_COORD, SENHA_COORD);
    cookieCoord = reentrada.cookie;
  });

  it("recusa senha atual errada", async () => {
    const resposta = await autenticado(cookieCoord, "/api/conta/senha", {
      method: "POST",
      body: JSON.stringify({ senhaAtual: "errada", senhaNova: "NovaSenha2026" }),
    });
    expect(resposta.status).toBe(400);
  });

  it("troca a senha e desconecta outros dispositivos", async () => {
    const outroAparelho = await entrar(EMAIL_COORD, SENHA_COORD);
    expect(outroAparelho.status).toBe(200);

    const resposta = await autenticado(cookieCoord, "/api/conta/senha", {
      method: "POST",
      body: JSON.stringify({ senhaAtual: SENHA_COORD, senhaNova: "NovaSenha2026" }),
    });
    expect(resposta.status).toBe(200);

    const comNova = await entrar(EMAIL_COORD, "NovaSenha2026");
    expect(comNova.status).toBe(200);
    const comAntiga = await entrar(EMAIL_COORD, SENHA_COORD);
    expect(comAntiga.status).toBe(401);

    const sessaoDoOutro = await autenticado(outroAparelho.cookie, "/api/auth/sessao");
    const dados = (await sessaoDoOutro.json()) as { usuario: unknown | null };
    expect(dados.usuario).toBe(null);

    // Volta a senha original para o restante das baterias.
    cookieCoord = comNova.cookie;
    const voltar = await autenticado(cookieCoord, "/api/conta/senha", {
      method: "POST",
      body: JSON.stringify({ senhaAtual: "NovaSenha2026", senhaNova: SENHA_COORD }),
    });
    expect(voltar.status).toBe(200);
    const reentrada = await entrar(EMAIL_COORD, SENHA_COORD);
    cookieCoord = reentrada.cookie;
    expect(reentrada.status).toBe(200);
  });
});

describe("trilha de auditoria", () => {
  it("registrou as ações administrativas sem nomes de alunos", async () => {
    // Sem DATABASE_URL a consulta direta ao banco não existe e o
    // resultado vazio geraria falso negativo sem explicação.
    expect(banco, "DATABASE_URL é obrigatória para os contratos (ver tests/README.md)").not.toBe(
      null,
    );
    const resultado = await banco?.query(
      "select acao, alvo from auditoria where acao in ('serie.criar', 'usuario.criar', 'aluno.criar', 'usuario.excluir', 'horario.criar') order by acao",
    );
    const linhas = (resultado?.rows ?? []) as { acao: string; alvo: string }[];
    const acoes = linhas.map((linha) => linha.acao);
    expect(acoes).toContain("serie.criar");
    expect(acoes).toContain("usuario.criar");
    expect(acoes).toContain("aluno.criar");
    expect(acoes).toContain("usuario.excluir");
    expect(acoes).toContain("horario.criar");
    expect(linhas.every((linha) => !linha.alvo.includes("QA Aluno"))).toBe(true);
  });
});

describe("limite de tentativas de entrada", () => {
  it("bloqueia após excesso de erros de logins distintos na mesma origem", async () => {
    const origem = `qa-rate-${Date.now()}`;
    let ultima = 0;
    for (let tentativa = 0; tentativa < 12; tentativa += 1) {
      const resposta = await fetch(`${APP_URL}/api/auth/entrar`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_URL,
          "X-Forwarded-For": origem,
        },
        body: JSON.stringify({ email: `qa-rate-${tentativa}@escola.exemplo`, senha: "errada" }),
      });
      ultima = resposta.status;
    }
    expect(ultima).toBe(429);
  });
});

describe("saída", () => {
  it("encerra a sessão e bloqueia a listagem", async () => {
    const resposta = await autenticado(cookieCoord, "/api/auth/sair", { method: "POST" });
    expect(resposta.status).toBe(200);
    const aposSair = await autenticado(cookieCoord, "/api/turmas");
    expect(aposSair.status).toBe(401);
  });

  it("saúde responde ok", async () => {
    const resposta = await requisicao("/api/saude");
    expect(resposta.status).toBe(200);
    const dados = (await resposta.json()) as { ok: boolean };
    expect(dados.ok).toBe(true);
  });
});
