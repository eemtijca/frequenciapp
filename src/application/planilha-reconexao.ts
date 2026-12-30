// Renova a autorização das planilhas existentes sem apagar vínculos ou preferências.
// O estado assinado identifica a conexão para recusar retornos de uma configuração antiga.
import { createHash } from "node:crypto";
import { ErroHttp } from "@/infra/erros";
import { renovarAcesso } from "@/infra/google/oauth";
import { lerPlanilhaEscolhida } from "@/infra/google/planilhas";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { lerVinculoFormulario } from "./esquema-formulario";
import {
  idDaIntegracao,
  lerLinha,
  type FinalidadeIntegracao,
  type LinhaIntegracao,
} from "./planilha-comum";

type Conexao = Pick<
  LinhaIntegracao,
  "googlePlanilhaId" | "googleRefreshToken" | "formularioHorarios"
>;

function identificar(finalidade: FinalidadeIntegracao, linha: Conexao | null) {
  if (!linha?.googleRefreshToken) return null;
  const planilhaId = linha.googlePlanilhaId;
  const formulario =
    finalidade === "FREQUENCIA" ? lerVinculoFormulario(linha.formularioHorarios) : null;
  if (!planilhaId && !formulario) return null;

  // A frequência e o Forms compartilham a autorização, mesmo sem envio de frequência.
  const dados = [
    finalidade,
    planilhaId,
    linha.googleRefreshToken,
    ...(formulario ? [formulario.id, formulario.abaId] : []),
  ];
  const vinculo = createHash("sha256").update(JSON.stringify(dados)).digest("hex");
  return { vinculo, planilhaId, formulario };
}

export async function iniciarReconexaoGoogle(finalidade: FinalidadeIntegracao) {
  const conexao = identificar(finalidade, await lerLinha(finalidade));
  if (!conexao) {
    throw new ErroHttp("Conecte a conta Google e escolha a planilha primeiro.", 400);
  }
  return { vinculo: conexao.vinculo };
}

function conferirVinculo(finalidade: FinalidadeIntegracao, linha: Conexao | null, vinculo: string) {
  const conexao = identificar(finalidade, linha);
  if (conexao?.vinculo !== vinculo) {
    throw new ErroHttp("A conexão da planilha mudou. Inicie a reconexão novamente.", 409);
  }
  return conexao;
}

async function conferirAcesso(id: string, acesso: string, abaId?: number) {
  const planilha = await lerPlanilhaEscolhida(id, acesso);
  if (
    planilha.spreadsheetId !== id ||
    (abaId !== undefined && !planilha.sheets.some(({ properties }) => properties.sheetId === abaId))
  ) {
    throw new ErroHttp("Não foi possível confirmar o acesso à planilha existente.", 409);
  }
}

export async function concluirReconexaoGoogle(
  admin: { id: string },
  finalidade: FinalidadeIntegracao,
  vinculo: string,
  tokenCifrado: string,
): Promise<void> {
  const linha = await lerLinha(finalidade);
  const { planilhaId, formulario } = conferirVinculo(finalidade, linha, vinculo);
  const acesso = await renovarAcesso(tokenCifrado);
  if (planilhaId) await conferirAcesso(planilhaId, acesso);
  if (formulario) await conferirAcesso(formulario.id, acesso, formulario.abaId);

  // A leitura externa não se repete dentro da transação. Qualquer troca de
  // arquivo, aba, conta ou desconexão durante o OAuth invalida esta confirmação.
  const id = idDaIntegracao(finalidade);
  await comTransacao(async (tx) => {
    const atual = await tx.integracaoPlanilha.findUnique({ where: { id } });
    conferirVinculo(finalidade, atual, vinculo);
    await tx.integracaoPlanilha.update({
      where: { id },
      data: { googleRefreshToken: tokenCifrado, atualizadoPorId: admin.id },
    });
    await auditar(tx, admin.id, "planilha.google.reconectar", `integracao:${id}`);
  });
}
