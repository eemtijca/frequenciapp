// Acesso direto ao banco da suíte de ponta a ponta: contas fixas, contagens e
// limpeza da massa com prefixo E2E. Nunca usa dados reais.
import pg from "pg";
import { hashearSenha } from "../../../src/infra/auth/hash";
import { selecionarSchema } from "../../../src/infra/schema-postgres.mjs";
import { exigirAmbienteE2E } from "./isolamento";
import { diaDeChamada } from "./dia";

/** Papel de quem faz a frequência; acompanha o enum do schema. */
const PAPEL_COORDENACAO = "COORDENACAO";

export const ADMIN_E2E = {
  email: "direcao@escola.exemplo",
  senha: "DirecaoFrequencia2026",
  nome: "Direção",
};

export const COORD_E2E = {
  email: "demo@escola.exemplo",
  senha: "DemoFrequencia2026",
  nome: "Demo",
};

function urlDoBanco(): string {
  return process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "";
}

/** Abre uma conexão, executa a operação e fecha, mesmo em falha. */
export async function comBanco<T>(operacao: (cliente: pg.Client) => Promise<T>): Promise<T> {
  // A guarda roda antes de abrir a conexão e vale para toda a suíte.
  exigirAmbienteE2E();
  const cliente = new pg.Client({ connectionString: urlDoBanco() });
  let erroOperacao: unknown;
  let falhou = false;
  try {
    await cliente.connect();
    await selecionarSchema(cliente, process.env.DATABASE_URL ?? urlDoBanco());
    return await operacao(cliente);
  } catch (erro) {
    erroOperacao = erro;
    falhou = true;
    throw erro;
  } finally {
    try {
      await cliente.end();
    } catch (erroFechamento) {
      if (falhou)
        throw new AggregateError(
          [erroOperacao, erroFechamento],
          "Falha na operação e no fechamento do banco.",
        );
      throw erroFechamento;
    }
  }
}

async function garantirConta(
  cliente: pg.Client,
  conta: { email: string; senha: string; nome: string },
  papel: string,
): Promise<void> {
  const senhaHash = await hashearSenha(conta.senha);
  await cliente.query(
    `insert into usuarios (email, senha_hash, nome, papel, ativo, criado_em, atualizado_em)
     values ($1, $2, $3, $4, true, now(), now())
     on conflict (lower(email)) do update
       set senha_hash = excluded.senha_hash,
           nome = excluded.nome,
           papel = excluded.papel,
           ativo = true,
           atualizado_em = now()`,
    [conta.email, senhaHash, conta.nome, papel],
  );
}

/** Cria ou redefine as contas fixas usadas pelos testes de ponta a ponta. */
export async function garantirContasDeTeste(): Promise<void> {
  await comBanco(async (cliente) => {
    await garantirConta(cliente, ADMIN_E2E, "ADMIN");
    await garantirConta(cliente, COORD_E2E, PAPEL_COORDENACAO);
  });
}

/** Total de turmas: usado para pular o cenário de banco vazio em bases com dados. */
export async function contarTurmas(): Promise<number> {
  return comBanco(async (cliente) => {
    const resultado = await cliente.query("select count(*)::int as total from turmas");
    return resultado.rows[0]?.total ?? 0;
  });
}

/** Total de séries, para o cenário de banco vazio. */
export async function contarSeries(): Promise<number> {
  return comBanco(async (cliente) => {
    const resultado = await cliente.query("select count(*)::int as total from series");
    return resultado.rows[0]?.total ?? 0;
  });
}

/**
 * Detecta a massa de demonstração da semente. As suítes contam com a base
 * limpa, com apenas a própria massa; a semente é para uso manual e capturas.
 */
export async function massaDeDemonstracaoPresente(): Promise<boolean> {
  return comBanco(async (cliente) => {
    const resultado = await cliente.query("select count(*)::int as total from alunos");
    return (resultado.rows[0]?.total ?? 0) > 300;
  });
}

/**
 * Cria a massa da suíte de frequência: série E2E Ano, turma A, três aulas
 * de segunda a sábado e dois alunos existentes no dia da chamada.
 */
export async function criarMassaE2E(): Promise<void> {
  const criadoEm = `${diaDeChamada()}T12:00:00Z`;
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = 'E2E Ano'))",
    );
    await cliente.query("delete from alunos where nome like 'E2E %'");
    await cliente.query("delete from liberadores where codigo like 'E2E%'");
    // Contas de diretor da massa saem antes das turmas, que o vínculo protege.
    await cliente.query("delete from usuarios where email like 'e2e-%'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = 'E2E Ano')",
    );
    await cliente.query("delete from series where nome = 'E2E Ano'");
    const serie = await cliente.query(
      "insert into series (nome, ordem) values ('E2E Ano', 99) returning id",
    );
    const serieId = serie.rows[0]?.id as string;
    const turma = await cliente.query(
      "insert into turmas (serie_id, nome, criado_em) values ($1, 'A', $2) returning id",
      [serieId, criadoEm],
    );
    const turmaId = turma.rows[0]?.id as string;
    const aulas: [number, string, string][] = [
      [1, "07:00", "07:50"],
      [2, "07:50", "08:40"],
      [3, "08:40", "09:30"],
    ];
    for (const [ordem, inicio, fim] of aulas) {
      await cliente.query(
        "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, $2, $3, $4, $5, true)",
        [turmaId, ordem, inicio, fim, [1, 2, 3, 4, 5, 6]],
      );
    }
    await cliente.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em) values ('E2E Aluno Um', $1, $1, 1, true, $2), ('E2E Aluno Dois', $1, $1, 2, true, $2)",
      [turmaId, criadoEm],
    );
  });
}

/** Cria os liberadores da suíte. A migração não semeia nomes; cada spec usa os seus. */
export async function criarLiberadoresE2E(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query("delete from liberadores where codigo like 'E2E%'");
    await cliente.query(
      `insert into liberadores (codigo, rotulo) values
         ('E2EDIRETOR', 'Diretor E2E'),
         ('E2ECOORD', 'Coordenadora E2E')`,
    );
  });
}

/** Remove a massa da suíte de frequência, incluindo as frequências criadas. */
export async function limparMassaE2E(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = 'E2E Ano'))",
    );
    await cliente.query("delete from alunos where nome like 'E2E %'");
    await cliente.query("delete from liberadores where codigo like 'E2E%'");
    await cliente.query("delete from trabalhos where tipo = 'PLANILHA_MENSAL_PREPARAR'");
    // Contas de diretor da massa saem antes das turmas, que o vínculo protege.
    await cliente.query("delete from usuarios where email like 'e2e-%'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = 'E2E Ano')",
    );
    await cliente.query("delete from series where nome = 'E2E Ano'");
  });
}

/** Volta os parâmetros de acesso aos padrões da migração. */
export async function restaurarParametrosAcessoE2E(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query(
      `update parametros_acesso set validade_palavra_dias = 90, sessao_diretor_horas = 12,
         tentativas_por_origem = 10, tentativas_por_login = 30, janela_minutos = 15,
         categorias_diretor = '{faltas}', limite_risco_percentual = 25
       where id = 'principal'`,
    );
  });
}
