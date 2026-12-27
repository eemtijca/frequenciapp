// Vincula uma aba de respostas à conta da frequência e lê disponibilidades sem gravar o plano.
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import { lerRespostasFormulario } from "@/domain/gerador-horarios/formulario";
import { temCapacidade, type Identidade } from "@/domain/usuarios";
import { auditar } from "@/infra/auditoria";
import { ErroHttp } from "@/infra/erros";
import { lerAbaFormulario } from "@/infra/google/formulario-horarios";
import { renovarAcesso } from "@/infra/google/oauth";
import { lerPlanilhaEscolhida } from "@/infra/google/planilhas";
import { comTransacao } from "@/infra/transacoes";
import { esquemaPlanoSemanal } from "./esquema-planejamento";
import { exigirAcessoAoGerador } from "./gerador-horarios";

const arquivo = z.strictObject({ id: z.string().regex(/^[\w-]{10,200}$/) });
const aba = arquivo.extend({ abaId: z.int().min(0).max(2_147_483_647) });
const vinculo = aba.extend({ arquivo: z.string().min(1), aba: z.string().min(1) });
const semana = z.strictObject({ dias: z.unknown(), tempos: z.unknown() });
const selecao = aba.extend({ semana });
const leitura = z.strictObject({ semana });
const principal = { id: "principal" };

function validarSemana(entrada: z.infer<typeof semana>) {
  const plano = esquemaPlanoSemanal.safeParse({
    ...entrada,
    professores: [],
    cargas: [],
    aulas: [],
  });
  if (!plano.success) throw new ErroHttp("Confira os dias e os tempos da semana.", 400);
  return plano.data;
}

function descrever(origem: z.infer<typeof vinculo>) {
  return { arquivo: origem.arquivo, aba: origem.aba };
}

async function conexao(tx: Prisma.TransactionClient, usuario: Identidade) {
  await exigirAcessoAoGerador(tx, usuario);
  const linha = await tx.integracaoPlanilha.findUnique({
    where: principal,
    select: { googleRefreshToken: true, formularioHorarios: true },
  });
  const dados = vinculo.safeParse(linha?.formularioHorarios);
  return { token: linha?.googleRefreshToken, origem: dados.success ? dados.data : null };
}

export async function consultarFormulario(usuario: Identidade) {
  const { token, origem } = await comTransacao((tx) => conexao(tx, usuario));
  return {
    origem: token && origem ? descrever(origem) : null,
    ...(temCapacidade(usuario.papel, "administrar") ? { conectado: Boolean(token) } : {}),
  };
}

// Nenhuma chamada ao Google mantém a transação aberta. A autorização e a
// origem são conferidas de novo antes de persistir o vínculo ou entregar dados.
async function conferir(
  tx: Prisma.TransactionClient,
  usuario: Identidade,
  anterior: Awaited<ReturnType<typeof conexao>>,
  id: string,
) {
  const atual = await conexao(tx, usuario);
  if (
    !atual.token ||
    atual.token !== anterior.token ||
    atual.origem?.id !== anterior.origem?.id ||
    atual.origem?.abaId !== anterior.origem?.abaId
  )
    throw new ErroHttp("A conexão ou a aba de respostas mudou. Atualize e tente novamente.", 409);
  if (
    (await tx.integracaoPlanilha.findFirst({
      where: { googlePlanilhaId: id },
      select: { id: true },
    })) ||
    (await tx.painelIndicadores.findFirst({
      where: { googlePlanilhaId: id },
      select: { id: true },
    }))
  )
    throw new ErroHttp("O formulário de horários precisa de uma planilha separada.", 409);
}

async function abrirPlanilha(admin: Identidade, id: string) {
  const anterior = await comTransacao((tx) => conexao(tx, admin));
  if (!anterior.token)
    throw new ErroHttp("Conecte a conta Google da frequência em Gestão > Planilhas.", 409);
  const acesso = await renovarAcesso(anterior.token);
  try {
    const planilha = await lerPlanilhaEscolhida(id, acesso);
    if (planilha.spreadsheetId !== id) throw new ErroHttp("Confira a planilha escolhida.", 409);
    return { anterior, acesso, planilha };
  } catch (erro) {
    if (erro instanceof ErroHttp && erro.status === 403) throw new ErroHttp(erro.message, 409);
    throw erro;
  }
}

export async function listarAbasFormulario(admin: Identidade, entrada: unknown) {
  const dados = arquivo.safeParse(entrada);
  if (!dados.success) throw new ErroHttp("Escolha uma planilha válida.", 400);
  const { anterior, planilha } = await abrirPlanilha(admin, dados.data.id);
  await comTransacao((tx) => conferir(tx, admin, anterior, dados.data.id));
  return {
    abas: planilha.sheets.map(({ properties }) => ({
      id: properties.sheetId,
      nome: properties.title,
    })),
  };
}

export async function vincularFormulario(admin: Identidade, entrada: unknown) {
  const dados = selecao.safeParse(entrada);
  if (!dados.success) throw new ErroHttp("Confira a aba da planilha e a semana.", 400);
  const { id, abaId } = dados.data;
  const plano = validarSemana(dados.data.semana);
  const { anterior, acesso, planilha } = await abrirPlanilha(admin, id);
  const escolhida = planilha.sheets.find(({ properties }) => properties.sheetId === abaId);
  if (!escolhida) throw new ErroHttp("Escolha uma aba existente na planilha.", 400);
  const linhas = await lerAbaFormulario(id, abaId, acesso, true);
  const resultado = lerRespostasFormulario(plano, linhas);
  if ("erro" in resultado) throw new ErroHttp(resultado.erro, 400);
  const origem = { id, abaId, arquivo: planilha.properties.title, aba: escolhida.properties.title };
  await comTransacao(async (tx) => {
    await conferir(tx, admin, anterior, id);
    await tx.integracaoPlanilha.update({
      where: principal,
      data: { formularioHorarios: origem, atualizadoPorId: admin.id },
    });
    await auditar(tx, admin.id, "horario.vincularFormulario", "planejamento semanal");
  });
  return { origem: descrever(origem) };
}

export async function desvincularFormulario(admin: Identidade) {
  await comTransacao(async (tx) => {
    await tx.integracaoPlanilha.updateMany({
      where: principal,
      data: { formularioHorarios: Prisma.DbNull, atualizadoPorId: admin.id },
    });
    await auditar(tx, admin.id, "horario.desvincularFormulario", "planejamento semanal");
  });
  return { origem: null };
}

export async function consultarRespostas(usuario: Identidade, entrada: unknown) {
  const anterior = await comTransacao((tx) => conexao(tx, usuario));
  const dados = leitura.safeParse(entrada);
  if (!dados.success) throw new ErroHttp("Confira a semana do planejamento.", 400);
  const plano = validarSemana(dados.data.semana);
  const { origem, token } = anterior;
  if (!origem || !token)
    throw new ErroHttp("A administração precisa vincular a aba de respostas.", 409);
  const linhas = await lerAbaFormulario(origem.id, origem.abaId, await renovarAcesso(token));
  const resultado = lerRespostasFormulario(plano, linhas);
  if ("erro" in resultado) throw new ErroHttp(resultado.erro, 400);
  await comTransacao(async (tx) => {
    await conferir(tx, usuario, anterior, origem.id);
    await auditar(tx, usuario.id, "horario.lerFormulario", "planejamento semanal");
  });
  return { origem: descrever(origem), respostas: resultado.respostas };
}
