// Google Planilhas: casos de uso da integração da frequência. Leitura do
// esquema, planejamento conservador, envio manual e modo completo.
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { banco, objetoDoBanco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { ErroHttp } from "@/infra/erros";
import { limiteDeTentativas } from "@/infra/auth/limite";
import { ambiente } from "@/infra/ambiente";
import { mensagemParaRegistro } from "@/infra/google/planilha-erros";
import { ehErroGoogle } from "@/infra/google/planilhas-escrita";
import { ErroLeituraGoogle, comCacheDeDocumentoGoogle } from "@/infra/google/planilhas-api";
import { listarTodosAlunos } from "@/application/alunos";
import { listarTodasTurmas } from "@/application/turmas";
import { listarFrequenciasDoPeriodo } from "@/application/frequencias";
import { feriadoDoDia, listarFeriados } from "@/application/calendario-letivo";
import { lerVinculoFormulario } from "@/application/esquema-formulario";
import {
  ativarModoCompleto as ativarModoCompletoComum,
  criarAba as criarAbaComum,
  desconectar,
  desativarModoCompleto as desativarModoCompletoComum,
  chamarIntegracao,
  idDaIntegracao,
  lerLinha,
  listarCopias as listarCopiasComum,
  modoCompletoAtivo,
  removerAba as removerAbaComum,
  restaurarCopia as restaurarCopiaComum,
  salvarConfiguracao,
  type LinhaIntegracao,
} from "@/application/planilha-comum";
import {
  detectarEsquema,
  erroVigente,
  hashTexto,
  montarTurmaPlanilha,
  planejarSincronizacao,
  blocosDeColunas,
  colunasNecessarias,
  leituraDosBlocos,
  type AbaEsquema,
  type CelulaPlano,
  type LeituraAba,
  type PlanoSincronizacao,
} from "@/domain/planilha";
import { diaDaSemanaIso, diasEntre, ehDiaValido, normalizar } from "@/domain/frequencia";
import { diasLimposDoEnvio, diasSemEnvioConfirmado } from "@/domain/planilha-envios";
import { diasDaPlanilhaMensal, mesValido } from "@/domain/planilha-mensal";
import { comPausasDeLeituraGoogle, ehLimiteGoogle } from "@/infra/google/planilhas-limites";
import { comTravaPlanilhaFrequencia } from "@/infra/trava-planilha-frequencia";

const FINALIDADE = "FREQUENCIA" as const;
const LIMITE_DIAS_ENVIO = 92;

export interface MapaAba {
  aba: string;
  turmaOriginalId: string;
  mes?: string;
  destino?: string;
}

export interface EsquemaSalvo {
  planilha: { nome: string; url: string; fuso: string };
  abas: AbaEsquema[];
  mapa: MapaAba[];
  atualizadoEm: string;
}

export interface EstadoPlanilha {
  ativa: boolean;
  modo: "conservador" | "completo";
  modoCompletoAte: string | null;
  podeEnviar: boolean;
  alteradasDepois: number;
}

const esquemaMapa = z.object({
  conferenciaHash: z
    .string("Confira a estrutura antes de salvar o mapa.")
    .regex(/^[a-f0-9]{64}$/, "Confira a estrutura antes de salvar o mapa."),
  planilha: z.object({
    nome: z.string().max(200),
    url: z.string().max(500),
    fuso: z.string().max(60),
  }),
  abas: z.array(z.record(z.string(), z.unknown())).min(1).max(1000),
  mapa: z
    .array(
      z.object({
        aba: z.string().min(1).max(200),
        turmaOriginalId: z.string().uuid(),
        mes: z.string().refine(mesValido, "Mês inválido.").optional(),
        destino: z.string().max(250).optional(),
      }),
    )
    .min(1)
    .max(1000),
});

const esquemaEnvio = z.object({
  turmaOriginalId: z.string().uuid().optional(),
  aba: z.string().min(1).max(200).optional(),
  todas: z.boolean().optional(),
  de: z.string().refine(ehDiaValido, "Data inicial inválida."),
  ate: z.string().refine(ehDiaValido, "Data final inválida."),
  permitirInserirColunas: z.boolean().optional(),
  permitirNovosAlunos: z.boolean().optional(),
  substituirDivergencias: z.boolean().optional(),
  limparCelulas: z.array(z.string().max(20)).max(2000).optional(),
  removerLinhas: z.array(z.number().int().min(1).max(100000)).max(500).optional(),
  removerColunas: z.array(z.number().int().min(1).max(2000)).max(200).optional(),
  planoHashGeral: z.string().max(64).optional(),
  // Padrão: só os dias com chamada ainda sem confirmação para a origem.
  // Falso envia o período inteiro, para conferência.
  somenteAlteradas: z.boolean().optional(),
});

type EntradaEnvio = z.infer<typeof esquemaEnvio>;

export function esquemaSalvo(linha: Pick<LinhaIntegracao, "esquema">): EsquemaSalvo | null {
  const bruto = linha.esquema;
  if (!bruto || typeof bruto !== "object") return null;
  const candidato = bruto as EsquemaSalvo;
  if (!Array.isArray(candidato.abas) || !Array.isArray(candidato.mapa)) return null;
  return candidato;
}

/** Identifica o destino real sem reaproveitar sucesso de outro arquivo ou aba. */
function destinoDoVinculo(linha: LinhaIntegracao, vinculo: MapaAba): string | null {
  if (vinculo.mes) return vinculo.destino ?? null;
  const aba = esquemaSalvo(linha)?.abas.find((item) => item.nome === vinculo.aba);
  if (!linha.googlePlanilhaId || aba?.abaId === undefined) return null;
  return `frequencia:${hashTexto(JSON.stringify([linha.googlePlanilhaId, aba.abaId]))}`;
}

/**
 * Chamadas sem sucesso completo posterior que cubra o dia de cada origem
 * da lista. Cada chamada conta uma vez, mesmo com alunos de várias origens.
 */
async function contarAlteradasDepois(linha: LinhaIntegracao): Promise<number> {
  const vinculos = JSON.stringify(
    (esquemaSalvo(linha)?.mapa ?? []).map((item) => ({
      ...item,
      destino: destinoDoVinculo(linha, item),
    })),
  );
  const contagem = await banco().$queryRaw<{ total: bigint }[]>`
    SELECT COUNT(*) AS total
    FROM ${objetoDoBanco("frequencias")} AS frequencia
    WHERE NOT EXISTS (
      SELECT 1 FROM ${objetoDoBanco("feriados")} AS feriado
      WHERE feriado.dia = frequencia.dia
    ) AND EXISTS (
      SELECT 1
      FROM ${objetoDoBanco("alunos_chamada")} AS chamada
      JOIN ${objetoDoBanco("alunos")} AS aluno ON aluno.id = chamada.aluno_id
      WHERE chamada.frequencia_id = frequencia.id
        AND (
          EXTRACT(ISODOW FROM frequencia.dia) <= 6
          OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(${vinculos}::jsonb) AS mensal
            WHERE mensal->>'turmaOriginalId' = aluno.turma_original_id::text
              AND mensal->>'mes' IS NOT NULL
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM ${objetoDoBanco("sincronizacoes_planilha")} AS envio
          WHERE envio.finalidade = ${FINALIDADE}::${objetoDoBanco("finalidade_integracao")}
            AND envio.turma_original_id = aluno.turma_original_id
            AND envio.resultado = 'SUCESSO'
            AND envio.puladas_ocupadas = 0
            AND envio.puladas_formula = 0
            AND envio.de <= frequencia.dia
            AND envio.ate >= frequencia.dia
            AND envio.criado_em > frequencia.atualizado_em
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(${vinculos}::jsonb) AS vinculo
              WHERE vinculo->>'turmaOriginalId' = aluno.turma_original_id::text
                AND vinculo->>'destino' = envio.destino
                AND (
                  vinculo->>'mes' = to_char(frequencia.dia, 'YYYY-MM')
                  OR (vinculo->>'mes' IS NULL AND NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(${vinculos}::jsonb) AS mensal
                    WHERE mensal->>'turmaOriginalId' = aluno.turma_original_id::text
                      AND mensal->>'mes' IS NOT NULL
                  ))
                )
            )
        )
    )
  `;
  return Number(contagem[0]?.total ?? 0n);
}

/** Estado público da integração, para o selo e o botão da Grade. */
export async function lerEstadoPlanilha(): Promise<EstadoPlanilha> {
  const linha = await lerLinha(FINALIDADE);
  const completo = modoCompletoAtivo(linha);
  if (linha.modo === "COMPLETO" && !completo) {
    await banco().integracaoPlanilha.update({
      where: { id: idDaIntegracao(FINALIDADE) },
      data: { modo: "CONSERVADOR", modoCompletoAte: null },
    });
  }
  return {
    ativa: linha.ativa,
    modo: completo ? "completo" : "conservador",
    modoCompletoAte: completo && linha.modoCompletoAte ? linha.modoCompletoAte.toISOString() : null,
    podeEnviar: Boolean(linha.ativa && linha.googleRefreshToken && linha.googlePlanilhaId),
    alteradasDepois: await contarAlteradasDepois(linha),
  };
}

/** Configuração administrativa da planilha, sem revelar credenciais Google. */
export async function lerIntegracaoAdmin() {
  const linha = await lerLinha(FINALIDADE);
  const sincronizacoes = await banco().sincronizacaoPlanilha.findMany({
    where: { finalidade: FINALIDADE },
    orderBy: { criadoEm: "desc" },
    take: 10,
    select: {
      id: true,
      turmaOriginalId: true,
      de: true,
      ate: true,
      modalidade: true,
      preenchidas: true,
      substituidas: true,
      limpas: true,
      removidasLinhas: true,
      removidasColunas: true,
      alunosCriados: true,
      colunasCriadas: true,
      puladasOcupadas: true,
      puladasFormula: true,
      resultado: true,
      erro: true,
      criadoEm: true,
    },
  });
  const ultimoErro = await lerErroVigente(linha);
  return {
    ativa: linha.ativa,
    googleConectado: Boolean(linha.googleRefreshToken),
    ...(linha.googleRefreshToken && lerVinculoFormulario(linha.formularioHorarios)
      ? { formularioHorariosVinculado: true }
      : {}),
    googlePlanilha: linha.googlePlanilhaId
      ? { id: linha.googlePlanilhaId, nome: linha.googlePlanilhaNome }
      : null,
    esquema: esquemaSalvo(linha),
    esquemaEm: linha.esquemaEm?.toISOString() ?? null,
    modo: modoCompletoAtivo(linha) ? ("completo" as const) : ("conservador" as const),
    modoCompletoAte: modoCompletoAtivo(linha)
      ? (linha.modoCompletoAte?.toISOString() ?? null)
      : null,
    envioAutomatico: linha.envioAutomatico,
    atualizadoEm: linha.atualizadoEm.toISOString(),
    fuso: ambiente.fuso,
    alteradasDepois: await contarAlteradasDepois(linha),
    ultimoErro: ultimoErro
      ? {
          erro: ultimoErro.erro,
          resultado: ultimoErro.resultado,
          criadoEm: ultimoErro.criadoEm.toISOString(),
          turma: ultimoErro.turmaOriginal
            ? `${ultimoErro.turmaOriginal.serie.nome} ${ultimoErro.turmaOriginal.nome}`
            : null,
        }
      : null,
    sincronizacoes: sincronizacoes.map((item) => ({
      ...item,
      de: item.de.toISOString().slice(0, 10),
      ate: item.ate.toISOString().slice(0, 10),
      criadoEm: item.criadoEm.toISOString(),
    })),
  };
}

/**
 * Erro vigente por turma e destino: um mês concluído não encobre a pendência
 * de outro mês. Duas consultas mantêm a leitura limitada aos envios recentes.
 */
async function lerErroVigente(linha: LinhaIntegracao) {
  const mapa = esquemaSalvo(linha)?.mapa ?? [];
  const destinos = mapa
    .filter(
      (item) =>
        item.mes || !mapa.some((par) => par.turmaOriginalId === item.turmaOriginalId && par.mes),
    )
    .map((item) => ({ ...item, destino: destinoDoVinculo(linha, item) }));
  const filtros = destinos.flatMap((item) => [
    ...(item.destino ? [{ turmaOriginalId: item.turmaOriginalId, destino: item.destino }] : []),
    ...(!item.mes ? [{ turmaOriginalId: item.turmaOriginalId, destino: null }] : []),
  ]);
  if (filtros.length === 0) return null;
  const ultimos = await banco().sincronizacaoPlanilha.groupBy({
    by: ["turmaOriginalId", "destino"],
    where: { finalidade: FINALIDADE, OR: filtros },
    _max: { criadoEm: true },
  });
  const limites = ultimos.flatMap((item) =>
    item.turmaOriginalId && item._max.criadoEm
      ? [
          {
            turmaOriginalId: item.turmaOriginalId,
            destino: item.destino,
            criadoEm: item._max.criadoEm,
          },
        ]
      : [],
  );
  if (limites.length === 0) return null;
  const registros = await banco().sincronizacaoPlanilha.findMany({
    where: { finalidade: FINALIDADE, OR: limites },
    select: {
      turmaOriginalId: true,
      destino: true,
      erro: true,
      resultado: true,
      criadoEm: true,
      turmaOriginal: { select: { nome: true, serie: { select: { nome: true } } } },
    },
  });
  const atuais = registros.flatMap((registro) =>
    registro.destino !== null
      ? [registro]
      : registro.resultado === "SUCESSO"
        ? []
        : destinos
            .filter((item) => !item.mes && item.turmaOriginalId === registro.turmaOriginalId)
            .map((item) => ({ ...registro, destino: item.destino })),
  );
  return erroVigente(atuais, (registro) =>
    registro.turmaOriginalId ? `${registro.turmaOriginalId}:${registro.destino ?? "legado"}` : null,
  );
}

/** Salva as preferências da planilha conectada pela conta Google. */
export async function salvarIntegracao(admin: { id: string }, entrada: unknown) {
  await salvarConfiguracao(admin, FINALIDADE, entrada);
  return lerIntegracaoAdmin();
}

/** Lê o esquema de todas as abas e sugere o mapa por turma de origem. */
export async function lerEstrutura(mes?: string) {
  if (mes !== undefined && !mesValido(mes)) throw new ErroHttp("Mês inválido.", 400);
  return comPausasDeLeituraGoogle(async () => {
    const linha = await lerLinha(FINALIDADE);
    const salvo = esquemaSalvo(linha);
    const estrutura = await chamarIntegracao<{
      planilha: EsquemaSalvo["planilha"];
      abas: { nome: string; mensal?: AbaEsquema["mensal"] }[];
    }>(linha, { acao: "catalogoFrequencia" });
    const turmas = await listarTodasTurmas();
    const abas: AbaEsquema[] = [];
    const problemas: { aba: string; erro: string }[] = [];
    for (const item of estrutura.abas) {
      try {
        // Relê o mês em revisão; os demais meses aproveitam a conferência salva
        // para não consultar todo o histórico ao corrigir uma única estrutura.
        const anterior =
          item.mensal && item.mensal.mes !== mes
            ? salvo?.abas.find(
                (aba) => aba.nome === item.nome && aba.mensal?.destino === item.mensal?.destino,
              )
            : undefined;
        const aba = anterior ?? (await detectarAba(linha, item.nome));
        abas.push({ ...aba, ...(item.mensal ? { mensal: item.mensal } : {}) });
      } catch (erro) {
        problemas.push({
          aba: item.nome,
          erro: erro instanceof ErroHttp ? erro.message : "Não foi possível ler a aba.",
        });
      }
    }
    const sugestoes = abas.map((aba) => ({
      aba: aba.nome,
      ...(aba.mensal
        ? { ...aba.mensal, confianca: "alta" as const }
        : sugerirTurma(aba.nome, turmas)),
    }));
    return {
      planilha: estrutura.planilha,
      abas,
      sugestoes,
      problemas,
      conferenciaHash: assinarConferencia(linha, estrutura.planilha, abas),
    };
  });
}

/** A conferência pertence ao arquivo, à conexão e à versão que foram lidos. */
function assinarConferencia(
  linha: LinhaIntegracao,
  planilha: EsquemaSalvo["planilha"],
  abas: unknown[],
): string {
  return createHmac("sha256", ambiente.authSecret)
    .update(
      JSON.stringify([
        "conferencia-frequencia-v1",
        linha.googlePlanilhaId,
        linha.googleRefreshToken,
        linha.atualizadoEm.toISOString(),
        linha.esquemaEm?.toISOString() ?? null,
        linha.assinaturaEsquema,
        linha.esquema,
        [planilha.nome, planilha.url, planilha.fuso],
        abas,
      ]),
    )
    .digest("hex");
}

function conferirAssinaturaDaEstrutura(
  linha: LinhaIntegracao,
  dados: z.infer<typeof esquemaMapa>,
): void {
  const esperado = assinarConferencia(linha, dados.planilha, dados.abas);
  if (!timingSafeEqual(Buffer.from(dados.conferenciaHash, "hex"), Buffer.from(esperado, "hex"))) {
    throw new ErroHttp(
      "A configuração ou a estrutura mudou. Confira a estrutura novamente antes de salvar.",
      409,
    );
  }
}

/** Sugere a turma de origem pelo nome da aba, com confiança. */
function sugerirTurma(nomeAba: string, turmas: { id: string; rotulo: string }[]) {
  const chave = chaveComparacao(nomeAba);
  for (const turma of turmas) {
    if (chave === chaveComparacao(turma.rotulo)) {
      return { turmaOriginalId: turma.id, confianca: "alta" as const };
    }
  }
  for (const turma of turmas) {
    const alvo = chaveComparacao(turma.rotulo);
    if (alvo !== "" && (chave.includes(alvo) || alvo.includes(chave))) {
      return { turmaOriginalId: turma.id, confianca: "media" as const };
    }
  }
  return { turmaOriginalId: null, confianca: "baixa" as const };
}

function chaveComparacao(texto: string): string {
  return normalizar(texto)
    .replace(/\bano\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Salva o esquema e o mapa aba por turma de origem. */
export async function salvarMapa(admin: { id: string }, entrada: unknown) {
  const dados = esquemaMapa.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Estrutura inválida.", 400);
  }
  const turmas = await listarTodasTurmas();
  const linha = await lerLinha(FINALIDADE);
  conferirAssinaturaDaEstrutura(linha, dados.data);
  const mensais = await chamarIntegracao<{ abas: MapaAba[] }>(linha, { acao: "abasMensais" });
  const mapa: MapaAba[] = [];
  const destinos = new Set<string>();
  const nomes = new Set<string>();
  for (const item of dados.data.mapa) {
    const turma = turmas.find((turma) => turma.id === item.turmaOriginalId);
    if (!turma) throw new ErroHttp("Turma de origem não encontrada.", 404);
    if (!dados.data.abas.some((aba) => aba.nome === item.aba)) {
      throw new ErroHttp("Aba mapeada não está na estrutura lida.", 400);
    }
    const mensal = mensais.abas.find((aba) => aba.aba === item.aba);
    if (
      mensal &&
      (mensal.turmaOriginalId !== item.turmaOriginalId || (item.mes && mensal.mes !== item.mes))
    ) {
      throw new ErroHttp("A turma e o mês devem corresponder à identificação da aba.", 400);
    }
    if (item.mes && !mensal) {
      throw new ErroHttp("Prepare a aba mensal na Gestão antes de salvar o mapa.", 400);
    }
    const vinculo: MapaAba = mensal ?? { aba: item.aba, turmaOriginalId: item.turmaOriginalId };
    const chave = `${vinculo.turmaOriginalId}:${vinculo.mes ?? "legado"}`;
    if (destinos.has(chave) || nomes.has(vinculo.aba)) {
      throw new ErroHttp(
        `A turma ${turma.rotulo} está em mais de uma aba para o mesmo período. Escolha só uma.`,
        400,
      );
    }
    destinos.add(chave);
    nomes.add(vinculo.aba);
    mapa.push(vinculo);
  }
  const abas = (dados.data.abas as unknown as AbaEsquema[]).map((aba) => {
    const estrutura = { ...aba };
    const mensal = mensais.abas.find((item) => item.aba === aba.nome);
    delete estrutura.mensal;
    if (mensal?.mes && mensal.destino) {
      estrutura.mensal = {
        mes: mensal.mes,
        turmaOriginalId: mensal.turmaOriginalId,
        destino: mensal.destino,
      };
    }
    return estrutura;
  });
  const salvo: EsquemaSalvo = {
    planilha: dados.data.planilha,
    abas,
    mapa,
    atualizadoEm: new Date().toISOString(),
  };
  await comTransacao(async (tx) => {
    const atual = await tx.integracaoPlanilha.findUnique({
      where: { id: idDaIntegracao(FINALIDADE) },
    });
    if (!atual || atual.googlePlanilhaId !== linha.googlePlanilhaId) {
      throw new ErroHttp("A conexão mudou. Confira a estrutura novamente.", 409);
    }
    conferirAssinaturaDaEstrutura(atual, dados.data);
    const vigente = esquemaSalvo(atual);
    const mapaFinal = [...mapa];
    const abasFinais = [...abas];
    // Uma conferência antiga não desfaz os meses preparados em outra tela.
    for (const mensal of vigente?.mapa.filter((item) => item.mes) ?? []) {
      const recebido = mapaFinal.find(
        (item) => item.turmaOriginalId === mensal.turmaOriginalId && item.mes === mensal.mes,
      );
      if (recebido && recebido.destino !== mensal.destino) {
        throw new ErroHttp("O destino mensal mudou. Confira a estrutura novamente.", 409);
      }
      if (recebido) continue;
      if (mapaFinal.some((item) => item.aba === mensal.aba)) {
        throw new ErroHttp("A identificação da aba mudou. Confira a estrutura novamente.", 409);
      }
      mapaFinal.push(mensal);
      const esquema = vigente?.abas.find((item) => item.nome === mensal.aba);
      if (esquema && !abasFinais.some((item) => item.nome === esquema.nome))
        abasFinais.push(esquema);
    }
    await tx.integracaoPlanilha.update({
      where: { id: idDaIntegracao(FINALIDADE) },
      data: {
        esquema: { ...salvo, mapa: mapaFinal, abas: abasFinais } as unknown as object,
        assinaturaEsquema: hashTexto(JSON.stringify(abasFinais.map((aba) => aba.assinatura))),
        esquemaEm: new Date(),
        atualizadoPorId: admin.id,
      },
    });
    await auditar(tx, admin.id, "planilha.mapear", `integracao:${idDaIntegracao(FINALIDADE)}`);
  });
  return lerIntegracaoAdmin();
}

/** Plano de uma turma, ou nulo quando não há dia a enviar. */
interface PlanoDaTurma {
  mes?: string;
  destino: string;
  turmaOriginalId: string;
  aba: string;
  rotulo: string;
  dias: string[];
  incremental: boolean;
  plano: PlanoSincronizacao | null;
  esquema: AbaEsquema;
}

interface SimulacaoInterna {
  modalidade: "conservador" | "completo";
  planos: PlanoDaTurma[];
  planoHashGeral: string;
}

/** Sábados registrados por alunos da origem, mesmo após mudar de turma atual. */
export async function sabadosComChamadaSalva(
  turmaOriginalId: string,
  de: string,
  ate: string,
): Promise<string[]> {
  if (!diasEntre(de, ate).some((dia) => diaDaSemanaIso(dia) === 6)) return [];
  const linhas = await banco().frequencia.findMany({
    where: {
      dia: { gte: new Date(`${de}T12:00:00Z`), lte: new Date(`${ate}T12:00:00Z`) },
      alunos: { some: { aluno: { turmaOriginalId } } },
    },
    select: { dia: true },
    orderBy: { dia: "asc" },
  });
  return [
    ...new Set(
      linhas
        .map((linha) => linha.dia.toISOString().slice(0, 10))
        .filter((dia) => diaDaSemanaIso(dia) === 6),
    ),
  ];
}

/**
 * Dias a enviar para uma turma original: com `somenteAlteradas`, os dias com
 * chamada sem sucesso posterior à sua atualização que cubra aquele dia,
 * em qualquer turma atual que tenha aluno dela na lista. Células puladas não
 * comprovam envio completo. Sem a opção, vale o período pedido inteiro.
 */
async function diasDoEnvio(
  turmaOriginalId: string,
  entrada: EntradaEnvio,
  incluirSituacao: boolean,
  destino: string,
): Promise<{ dias: string[]; incremental: boolean }> {
  const periodo = diasEntre(entrada.de, entrada.ate);
  if (entrada.somenteAlteradas === false) return { dias: periodo, incremental: false };
  const de = new Date(`${entrada.de}T12:00:00Z`);
  const ate = new Date(`${entrada.ate}T12:00:00Z`);
  const sucessoCompleto = {
    destino,
    finalidade: FINALIDADE,
    turmaOriginalId,
    resultado: "SUCESSO" as const,
    puladasOcupadas: 0,
    puladasFormula: 0,
  };
  const [linhas, envios, ultimo] = await Promise.all([
    banco().frequencia.findMany({
      where: {
        dia: { gte: de, lte: ate },
        alunos: { some: { aluno: { turmaOriginalId } } },
      },
      select: { dia: true, atualizadoEm: true },
      orderBy: { dia: "asc" },
    }),
    banco().sincronizacaoPlanilha.findMany({
      where: { ...sucessoCompleto, de: { lte: ate }, ate: { gte: de } },
      select: { de: true, ate: true, criadoEm: true },
    }),
    // A situação é conferida para toda a origem em qualquer período enviado.
    incluirSituacao
      ? banco().sincronizacaoPlanilha.findFirst({
          where: sucessoCompleto,
          orderBy: { criadoEm: "desc" },
          select: { criadoEm: true },
        })
      : Promise.resolve(null),
  ]);
  const situacaoPendente = incluirSituacao
    ? await banco().aluno.count({
        where: {
          turmaOriginalId,
          situacaoAtualizadaEm: ultimo ? { gt: ultimo.criadoEm } : { not: null },
        },
      })
    : 0;
  const dias = [
    ...new Set([
      ...diasSemEnvioConfirmado(linhas, envios),
      ...(situacaoPendente > 0 ? [entrada.ate] : []),
    ]),
  ].sort();
  // Mais que o limite de um envio: vão os mais recentes; o resto fica pendente.
  return { dias: dias.slice(-LIMITE_DIAS_ENVIO), incremental: true };
}

/** Prévia e envio compartilham trava, cache do documento e orçamento de leitura. */
function comEnvioProtegido<T>(tarefa: () => Promise<T>): Promise<T> {
  return comTravaPlanilhaFrequencia(() =>
    comCacheDeDocumentoGoogle(() => comPausasDeLeituraGoogle(tarefa)),
  );
}

type LeituraPlanilha = {
  abaId: number;
  valores: string[][];
  formula: boolean[][];
  linhaInicial: number;
  colunaInicial: number;
  linhasCriadas: number[];
  colunasCriadas: number[];
  alunosDasLinhas?: { linha: number; alunoId: string }[];
  ultimaLinha?: number;
  assinatura?: string;
  blocos?: { coluna: number; colunas: number; valores: string[][]; formula: boolean[][] }[];
  tempos?: Record<string, number>;
  mensal?: AbaEsquema["mensal"];
};

function conteudoDaLeitura(
  esquema: AbaEsquema,
  leitura: LeituraPlanilha,
): { conteudo: LeituraAba; assinatura: string | null } {
  if (esquema.abaId !== undefined && leitura.abaId !== esquema.abaId) {
    throw new ErroHttp("A aba foi substituída. Confira a estrutura antes de enviar.", 409);
  }
  if (
    esquema.mensal &&
    (leitura.mensal?.destino !== esquema.mensal.destino ||
      leitura.mensal?.mes !== esquema.mensal.mes ||
      leitura.mensal?.turmaOriginalId !== esquema.mensal.turmaOriginalId)
  ) {
    throw new ErroHttp("A identificação da aba mensal mudou. Confira a estrutura na Gestão.", 409);
  }
  if (!leitura.alunosDasLinhas) {
    throw new ErroHttp("Não foi possível conferir os vínculos dos alunos na planilha.", 502);
  }
  const base = leitura.blocos
    ? leituraDosBlocos(esquema.nome, leitura.linhaInicial, leitura.blocos)
    : {
        nome: esquema.nome,
        valores: leitura.valores,
        formula: leitura.formula,
        linhaInicial: leitura.linhaInicial,
        colunaInicial: leitura.colunaInicial,
      };
  return {
    conteudo: {
      ...base,
      linhasCriadas: leitura.linhasCriadas,
      colunasCriadas: leitura.colunasCriadas,
      alunosDasLinhas: leitura.alunosDasLinhas,
      ...(leitura.ultimaLinha !== undefined ? { ultimaLinhaAba: leitura.ultimaLinha } : {}),
    },
    assinatura: leitura.assinatura ?? null,
  };
}

/**
 * Lê as colunas necessárias e confere a assinatura e os vínculos dos alunos.
 */
async function lerParaPlano(
  linha: LinhaIntegracao,
  esquema: AbaEsquema,
  dias: string[],
): Promise<{ conteudo: LeituraAba; assinatura: string | null }> {
  const colunas = colunasNecessarias(esquema, dias);
  const leitura = await chamarIntegracao<LeituraPlanilha>(linha, {
    acao: "ler",
    aba: esquema.nome,
    linhaInicial: 1,
    colunaInicial: 1,
    colunas: Math.max(...colunas, 1),
    blocos: blocosDeColunas(colunas),
    cabecalhoLinha: esquema.cabecalho,
  });
  return conteudoDaLeitura(esquema, leitura);
}

/** Detecta de novo o esquema de uma aba, pela mesma regra da conferência de estrutura. */
export async function detectarAba(linha: LinhaIntegracao, nome: string): Promise<AbaEsquema> {
  // Estrutura e conteúdo vêm de uma leitura só, com o mesmo documento e tamanho.
  const item = await chamarIntegracao<{
    abaId: number;
    oculta: boolean;
    criada: boolean;
    linhas: number;
    colunas: number;
    congeladasLinhas: number;
    congeladasColunas: number;
    mesclagens: string[];
    mensal?: AbaEsquema["mensal"];
    valores: string[][];
    formula: boolean[][];
  }>(linha, { acao: "detectarAba", aba: nome });
  const esquema = detectarEsquema(
    {
      nome,
      valores: item.valores,
      formulas: item.formula.map((fileira) => fileira.map((tem) => (tem ? "=" : ""))),
      linhas: item.linhas,
      colunas: item.colunas,
      oculta: item.oculta,
      criada: item.criada,
      congeladasLinhas: item.congeladasLinhas,
      congeladasColunas: item.congeladasColunas,
      mesclagens: item.mesclagens,
    },
    new Date().getFullYear(),
  );
  return { ...esquema, abaId: item.abaId, ...(item.mensal ? { mensal: item.mensal } : {}) };
}

/** Troca o esquema de uma aba no esquema salvo, mantendo o mapa. */
async function salvarEsquemaDaAba(aba: AbaEsquema, referencia: LinhaIntegracao): Promise<void> {
  await comTransacao(async (tx) => {
    const linha = await tx.integracaoPlanilha.findUnique({
      where: { id: idDaIntegracao(FINALIDADE) },
    });
    const salvo = linha ? esquemaSalvo(linha) : null;
    const esperado = esquemaSalvo(referencia);
    if (
      !linha ||
      !salvo ||
      linha.googlePlanilhaId !== referencia.googlePlanilhaId ||
      linha.googleRefreshToken !== referencia.googleRefreshToken ||
      JSON.stringify(salvo.mapa.filter((item) => item.aba === aba.nome)) !==
        JSON.stringify(esperado?.mapa.filter((item) => item.aba === aba.nome))
    ) {
      throw new ErroHttp("A configuração mudou. Confira a estrutura novamente.", 409);
    }
    const abas = salvo.abas.map((item) => (item.nome === aba.nome ? aba : item));
    await tx.integracaoPlanilha.update({
      where: { id: linha.id },
      data: {
        esquema: { ...salvo, abas, atualizadoEm: new Date().toISOString() } as unknown as object,
        assinaturaEsquema: hashTexto(JSON.stringify(abas.map((item) => item.assinatura))),
        esquemaEm: new Date(),
      },
    });
  });
}

/** Relê o cabeçalho após correção sem alterar o mapa das turmas. */
export async function atualizarEsquemaDaAba(linha: LinhaIntegracao, nome: string): Promise<void> {
  await salvarEsquemaDaAba(await detectarAba(linha, nome), linha);
}

/** Monta os planos de todas as turmas mapeadas para o período. */
async function montarSimulacao(
  linha: LinhaIntegracao,
  entrada: EntradaEnvio,
): Promise<SimulacaoInterna> {
  const salvo = esquemaSalvo(linha);
  if (!salvo || salvo.mapa.length === 0) {
    throw new ErroHttp("Confira a estrutura da planilha antes de enviar.", 400);
  }
  const periodo = diasEntre(entrada.de, entrada.ate);
  if (periodo.length === 0 || periodo.length > LIMITE_DIAS_ENVIO) {
    throw new ErroHttp("Envie períodos de até três meses por vez.", 400);
  }
  const feriados = new Set(
    (
      await Promise.all(
        [...new Set(periodo.map((dia) => Number(dia.slice(0, 4))))].map((ano) =>
          listarFeriados(ano),
        ),
      )
    )
      .flat()
      .map((feriado) => feriado.dia),
  );
  const origens = entrada.todas
    ? [...new Set(salvo.mapa.map((item) => item.turmaOriginalId))]
    : [entrada.turmaOriginalId];
  const meses = [...new Set(periodo.map((dia) => dia.slice(0, 7)))];
  const pares: MapaAba[] = [];
  for (const origem of origens) {
    const vinculos = salvo.mapa.filter((item) => item.turmaOriginalId === origem);
    const mensais = vinculos.filter((item) => item.mes);
    if (mensais.length === 0) {
      pares.push(...vinculos.filter((item) => !entrada.aba || item.aba === entrada.aba));
      continue;
    }
    for (const mes of meses) {
      const mensal = mensais.find((item) => item.mes === mes);
      if (entrada.aba && mensal?.aba !== entrada.aba) continue;
      if (!mensal) {
        throw new ErroHttp(
          `Prepare o mês ${mes.slice(5)}/${mes.slice(0, 4)} na Gestão antes de enviar.`,
          400,
        );
      }
      pares.push(mensal);
    }
  }
  if (pares.length === 0) {
    throw new ErroHttp("Nenhuma aba preparada para a turma e o período do envio.", 400);
  }
  const diasPermitidosPorAba = new Map<string, Set<string>>();
  for (const par of pares) {
    const diasMensais = par.mes
      ? new Set(
          diasDaPlanilhaMensal(
            par.mes,
            await sabadosComChamadaSalva(par.turmaOriginalId, entrada.de, entrada.ate),
            [...feriados],
          ),
        )
      : null;
    diasPermitidosPorAba.set(
      par.aba,
      new Set(
        periodo.filter((dia) => !feriados.has(dia) && (!diasMensais || diasMensais.has(dia))),
      ),
    );
  }
  const catalogo = [...diasPermitidosPorAba.values()].some((dias) => dias.size > 0)
    ? await chamarIntegracao<{
        abas: { nome: string; abaId: number; mensal?: AbaEsquema["mensal"] }[];
      }>(linha, { acao: "catalogoFrequencia" })
    : { abas: [] };
  const destinos = new Map<string, string>();
  for (const par of pares) {
    if (!diasPermitidosPorAba.get(par.aba)?.size) {
      destinos.set(par.aba, destinoDoVinculo(linha, par) ?? "sem-envio");
      continue;
    }
    const atual = catalogo.abas.find((aba) => aba.nome === par.aba);
    if (!atual) throw new ErroHttp(`A aba ${par.aba} não foi encontrada na planilha.`, 409);
    if (
      Boolean(par.mes) !== Boolean(atual.mensal) ||
      (par.mes && atual.mensal?.destino !== par.destino)
    ) {
      throw new ErroHttp("A identificação da aba mudou. Confira a estrutura na Gestão.", 409);
    }
    const indice = salvo.abas.findIndex((aba) => aba.nome === par.aba);
    const anterior = salvo.abas[indice];
    if (!anterior) throw new ErroHttp(`A aba ${par.aba} não está mais na estrutura salva.`, 409);
    if (anterior.abaId !== undefined && anterior.abaId !== atual.abaId) {
      throw new ErroHttp("A aba foi substituída. Confira a estrutura antes de enviar.", 409);
    }
    if (anterior.abaId === undefined) {
      const detectada = await detectarAba(linha, par.aba);
      salvo.abas[indice] = detectada;
      await salvarEsquemaDaAba(detectada, linha);
    }
    const destino = destinoDoVinculo({ ...linha, esquema: salvo }, par);
    if (!destino) throw new ErroHttp("Confira a estrutura da planilha antes de enviar.", 409);
    destinos.set(par.aba, destino);
  }
  const diasPorAba = new Map<string, { dias: string[]; incremental: boolean }>();
  for (const par of pares) {
    const permitidos = diasPermitidosPorAba.get(par.aba) ?? new Set<string>();
    const diasPermitidos = (dia: string) => permitidos.has(dia);
    const diasDoDestino = [...permitidos];
    if (diasDoDestino.length === 0) {
      diasPorAba.set(par.aba, { dias: [], incremental: entrada.somenteAlteradas !== false });
      continue;
    }
    const envio = await diasDoEnvio(
      par.turmaOriginalId,
      {
        ...entrada,
        de: diasDoDestino[0] ?? entrada.de,
        ate: diasDoDestino.at(-1) ?? entrada.ate,
      },
      true,
      destinos.get(par.aba) ?? "",
    );
    // O calendário vale também para o envio incremental e para abas legadas.
    diasPorAba.set(par.aba, {
      ...envio,
      dias: envio.dias.filter(diasPermitidos),
    });
  }
  const todosOsDias = [...diasPorAba.values()].flatMap((item) => item.dias).sort();
  const [turmas, alunos, frequencias] = await Promise.all([
    listarTodasTurmas(),
    listarTodosAlunos(),
    todosOsDias.length > 0
      ? listarFrequenciasDoPeriodo(todosOsDias[0] ?? entrada.de, todosOsDias.at(-1) ?? entrada.ate)
      : Promise.resolve([]),
  ]);
  const rotuloDaTurma = (id: string) => turmas.find((turma) => turma.id === id)?.rotulo ?? "";
  const horarios = turmas.flatMap((turma) => turma.horarios);
  const completo = modoCompletoAtivo(linha);
  if (!completo && (entrada.removerLinhas?.length || entrada.removerColunas?.length)) {
    throw new ErroHttp("Libere o modo completo na Gestão antes de remover linhas ou colunas.", 409);
  }
  const modalidade = completo ? ("completo" as const) : ("conservador" as const);
  const opcoesBase = {
    modo: modalidade,
    permitirInserirColunas: entrada.permitirInserirColunas ?? true,
    permitirNovosAlunos: entrada.permitirNovosAlunos ?? true,
  };
  const pedidosDeLeitura = [
    ...new Map(
      pares.flatMap((par) => {
        if ((diasPorAba.get(par.aba)?.dias.length ?? 0) === 0) return [];
        const esquema = salvo.abas.find((aba) => aba.nome === par.aba);
        return esquema
          ? [[par.aba, { aba: par.aba, cabecalhoLinha: esquema.cabecalho }] as const]
          : [];
      }),
    ).values(),
  ];
  const leiturasEmLote =
    pedidosDeLeitura.length > 0
      ? await chamarIntegracao<Record<string, LeituraPlanilha>>(linha, {
          acao: "lerVarias",
          abas: pedidosDeLeitura,
        })
      : {};
  const planos: PlanoDaTurma[] = [];
  for (const par of pares) {
    let esquemaAba = salvo.abas.find((aba) => aba.nome === par.aba);
    if (!esquemaAba) throw new ErroHttp(`A aba ${par.aba} não está mais na estrutura salva.`, 409);
    const { dias, incremental } = diasPorAba.get(par.aba) ?? {
      dias: [],
      incremental: true,
    };
    const rotulo = rotuloDaTurma(par.turmaOriginalId) || par.aba;
    if (dias.length === 0) {
      planos.push({
        plano: null,
        esquema: esquemaAba,
        dias,
        incremental,
        rotulo,
        ...par,
        destino: destinos.get(par.aba) ?? "",
      });
      continue;
    }
    const turmaPlanilha = montarTurmaPlanilha(
      par.turmaOriginalId,
      rotulo,
      alunos,
      frequencias.filter((frequencia) => dias.includes(frequencia.dia)),
      horarios,
      dias,
      rotuloDaTurma,
    );
    const pronta = leiturasEmLote[par.aba];
    // A aba mudou desde a última conferência (por exemplo, um envio anterior
    // criou o dia e não chegou a responder): o esquema é detectado de novo e
    // salvo, e a prévia já mostra o plano sobre a estrutura atual.
    let estruturaAtualizada = false;
    if (pronta?.assinatura && pronta.assinatura !== esquemaAba.assinatura) {
      esquemaAba = await detectarAba(linha, par.aba);
      await salvarEsquemaDaAba(esquemaAba, linha);
      estruturaAtualizada = true;
    }
    const leitura =
      !estruturaAtualizada && pronta?.assinatura === esquemaAba.assinatura
        ? conteudoDaLeitura(esquemaAba, pronta)
        : await lerParaPlano(linha, esquemaAba, dias);
    if (
      par.mes &&
      (esquemaAba.mensal?.destino !== par.destino ||
        esquemaAba.colunas.some(
          (coluna) => coluna.tipo === "dia" && !coluna.data?.startsWith(par.mes ?? ""),
        ))
    ) {
      throw new ErroHttp(
        "A aba mensal contém datas de outro mês. Confira o cabeçalho antes de enviar.",
        409,
      );
    }
    const plano = planejarSincronizacao(esquemaAba, turmaPlanilha, leitura.conteudo, {
      ...opcoesBase,
      sinalizarSituacao: true,
      substituirDivergencias: completo && (entrada.substituirDivergencias ?? false),
      limparCelulas: completo ? (entrada.limparCelulas ?? []) : [],
      removerLinhas: completo ? (entrada.removerLinhas ?? []) : [],
      removerColunas: completo ? (entrada.removerColunas ?? []) : [],
    });
    if (estruturaAtualizada) {
      plano.avisos.unshift(
        "A estrutura da aba mudou desde a última conferência; a prévia já usa a atual.",
      );
    }
    planos.push({
      plano,
      esquema: esquemaAba,
      dias,
      incremental,
      rotulo,
      ...par,
      destino: destinos.get(par.aba) ?? "",
    });
  }
  return {
    modalidade,
    planos,
    planoHashGeral: hashDoEnvio(modalidade, entrada, planos),
  };
}

/**
 * Hash do envio: modalidade, período pedido e o hash de cada plano. Serve à
 * prévia de todas as turmas e, com um plano só, ao envio de cada turma.
 */
function hashDoEnvio(
  modalidade: "conservador" | "completo",
  entrada: EntradaEnvio,
  planos: PlanoDaTurma[],
): string {
  return hashTexto(
    JSON.stringify([
      modalidade,
      entrada.de,
      entrada.ate,
      entrada.somenteAlteradas !== false,
      planos.map((item) => [
        item.turmaOriginalId,
        item.aba,
        item.mes ?? null,
        item.destino ?? null,
        item.dias,
        item.plano?.planoHash ?? null,
      ]),
    ]),
  );
}

export interface ResultadoEnvioAutomatico extends Map<string, SituacaoEnvioAutomatico> {
  completo: boolean;
  semTrabalho: boolean;
  falhaPreparo: string | null;
  escopos: { origemId: string; destino: string | null }[];
}

export type SituacaoEnvioAutomatico =
  | "nao_processado"
  | "falha_preparo"
  | "enviado"
  | "desligado"
  | "sem_mapa"
  | "pendente_manual"
  | "sem_confirmacao"
  | "limite"
  | "falhou";

/**
 * Envia à planilha a chamada recém-salva de uma turma atual. Só roda com a
 * integração ativa e a chave ligada, em modo conservador, uma turma original
 * por vez e uma tentativa por salvamento. Nunca lança: o salvamento já foi
 * confirmado. Plano que precise de mais que preencher célula vazia, criar a
 * coluna do dia e vincular aluno, ou turma com envio ainda sem confirmação,
 * fica para o envio manual.
 */
export async function enviarAposSalvar(
  usuario: { id: string },
  turmaId: string,
  dia: string,
): Promise<ResultadoEnvioAutomatico> {
  const situacoes: ResultadoEnvioAutomatico = Object.assign(
    new Map<string, SituacaoEnvioAutomatico>(),
    {
      completo: true,
      semTrabalho: false,
      falhaPreparo: null as string | null,
      escopos: [] as { origemId: string; destino: string | null }[],
    },
  );
  try {
    const linha = await lerLinha(FINALIDADE);
    if (!linha.ativa || !linha.envioAutomatico || modoCompletoAtivo(linha)) {
      situacoes.set(turmaId, "desligado");
      return situacoes;
    }
    const salvo = esquemaSalvo(linha);
    const frequencia = await banco().frequencia.findFirst({
      where: { turmaId, dia: new Date(`${dia}T12:00:00Z`) },
      select: { alunos: { select: { aluno: { select: { turmaOriginalId: true } } } } },
    });
    if (!frequencia) {
      situacoes.completo = false;
      situacoes.falhaPreparo = "FREQUENCIA_AUSENTE";
      return situacoes;
    }
    if (frequencia.alunos.length === 0) {
      situacoes.semTrabalho = true;
      return situacoes;
    }
    const origens = new Set(frequencia.alunos.map((item) => item.aluno.turmaOriginalId));
    for (const origem of origens) {
      situacoes.set(origem, "nao_processado");
      const vinculos =
        salvo?.mapa.filter(
          (p) => p.turmaOriginalId === origem && (!p.mes || p.mes === dia.slice(0, 7)),
        ) ?? [];
      // Sem destino ou com mais de um, a conferência precisa da confirmação do operador.
      if (vinculos.length !== 1) situacoes.completo = false;
      if (!vinculos.length) situacoes.escopos.push({ origemId: origem, destino: null });
      for (const vinculo of vinculos)
        situacoes.escopos.push({ origemId: origem, destino: destinoDoVinculo(linha, vinculo) });
    }
    const feriado = await feriadoDoDia(dia);
    for (const origem of origens) {
      const vinculos = salvo?.mapa.filter((par) => par.turmaOriginalId === origem) ?? [];
      const mensais = vinculos.filter((par) => par.mes);
      if (
        feriado ||
        (mensais.length > 0 &&
          !diasDaPlanilhaMensal(dia.slice(0, 7), frequencia ? [dia] : []).includes(dia))
      ) {
        situacoes.set(origem, "desligado");
        continue;
      }
      if (
        vinculos.length === 0 ||
        (mensais.length > 0 && !mensais.some((par) => par.mes === dia.slice(0, 7)))
      ) {
        situacoes.set(origem, "sem_mapa");
        continue;
      }
      situacoes.set(origem, await enviarTurmaAutomatico(usuario, origem, dia));
    }
  } catch (erro) {
    situacoes.completo = false;
    situacoes.falhaPreparo = erro instanceof Error ? erro.name.slice(0, 120) : "Erro";
    console.error(
      "Envio automático à planilha não concluído.",
      erro instanceof Error ? erro.name : "",
    );
  }
  return situacoes;
}

interface CertezaDoEnvio {
  efeitoPossivel: boolean;
}

async function enviarTurmaAutomatico(
  usuario: { id: string },
  turmaOriginalId: string,
  dia: string,
): Promise<SituacaoEnvioAutomatico> {
  const certeza: CertezaDoEnvio = { efeitoPossivel: false };
  try {
    return await comEnvioProtegido(() =>
      enviarTurmaAutomaticoProtegido(usuario, turmaOriginalId, dia, certeza),
    );
  } catch (erro) {
    return certeza.efeitoPossivel ? "sem_confirmacao" : ehLimiteGoogle(erro) ? "limite" : "falhou";
  }
}

/**
 * Monta e aplica o plano sob a mesma trava: o plano conferido é o aplicado,
 * sem uma segunda simulação só para comparar o hash. A integração é relida
 * com a trava, para enxergar desligamento ou modo completo aberto na espera.
 */
async function enviarTurmaAutomaticoProtegido(
  usuario: { id: string },
  turmaOriginalId: string,
  dia: string,
  certeza: CertezaDoEnvio,
): Promise<SituacaoEnvioAutomatico> {
  try {
    const inicio = Date.now();
    const linha = await lerLinha(FINALIDADE);
    if (!linha.ativa || !linha.envioAutomatico || modoCompletoAtivo(linha)) return "desligado";
    const entrada: EntradaEnvio = {
      turmaOriginalId,
      de: dia,
      ate: dia,
      permitirInserirColunas: true,
      permitirNovosAlunos: false,
      somenteAlteradas: false,
    };
    const simulacao = await montarSimulacao(linha, entrada);
    const item = simulacao.planos[0];
    if (!item?.plano || simulacao.modalidade !== "conservador") return "pendente_manual";
    // O legado sem destino não permite deduzir onde a tentativa foi aplicada.
    // Só uma conferência manual posterior libera o envio automático.
    const ultimo = await banco().sincronizacaoPlanilha.findFirst({
      where: {
        finalidade: FINALIDADE,
        turmaOriginalId,
        OR: [
          { destino: item.destino },
          ...(!item.mes ? [{ destino: null, resultado: { not: "SUCESSO" as const } }] : []),
        ],
      },
      orderBy: { criadoEm: "desc" },
      select: { resultado: true },
    });
    if (ultimo?.resultado === "PARCIAL") return "sem_confirmacao";
    const { resumo } = item.plano;
    const naoSeguro =
      resumo.substituir + resumo.limpar + resumo.removerLinhas + resumo.removerColunas > 0 ||
      resumo.novosAlunos > 0 ||
      resumo.ambiguidades > 0 ||
      resumo.puladasOcupadas > 0 ||
      resumo.puladasFormula > 0 ||
      item.plano.avisos.length > 0;
    if (naoSeguro) return "pendente_manual";
    if (!(await limiteDeTentativas(`planilha:envio:${usuario.id}`, 60))) return "falhou";
    // Mesmo sem escrita, a conferência confirma a revisão recém-salva.
    const resposta = await aplicarSimulacao(usuario, linha, simulacao, inicio, certeza);
    const envio = resposta.resultados[0];
    const resultado = envio?.resultado;
    if (resultado === "sucesso" || resultado === "sem_envio") {
      const contagens = envio?.contagens;
      const puladas = ["puladasOcupadas", "puladasFormula", "puladasVinculo"].some(
        (chave) => Number(contagens?.[chave] ?? 0) > 0,
      );
      return puladas ? "pendente_manual" : "enviado";
    }
    if (resultado === "falha" && ehLimiteGoogle(new Error(envio?.erro ?? ""))) return "limite";
    return resultado === "parcial" ? "sem_confirmacao" : "falhou";
  } catch (erro) {
    return certeza.efeitoPossivel ? "sem_confirmacao" : ehLimiteGoogle(erro) ? "limite" : "falhou";
  }
}

const RESUMO_VAZIO = {
  preencher: 0,
  sinalizar: 0,
  substituir: 0,
  limpar: 0,
  novasColunas: 0,
  novosAlunos: 0,
  vincular: 0,
  removerLinhas: 0,
  removerColunas: 0,
  puladasFormula: 0,
  puladasOcupadas: 0,
  jaPresentes: 0,
  ambiguidades: 0,
};

/** Frase de envio sem confirmação: nunca afirma que nada mudou. */
export const ERRO_SEM_CONFIRMACAO =
  "Não foi possível confirmar o resultado na planilha. Confira a aba antes de reenviar; o reenvio não sobrescreve o que já foi gravado.";

/** Prévia do envio, sem gravar nada. */
export async function simularEnvio(usuario: { id: string }, entrada: unknown) {
  const dados = esquemaEnvio.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  if (!(await limiteDeTentativas(`planilha:simular:${usuario.id}`, 60))) {
    throw new ErroHttp("Muitas prévias em sequência. Aguarde alguns minutos.", 429);
  }
  const linha = await lerLinha(FINALIDADE);
  const simulacao = await comEnvioProtegido(() => montarSimulacao(linha, dados.data));
  return {
    modalidade: simulacao.modalidade,
    planoHashGeral: simulacao.planoHashGeral,
    planos: simulacao.planos.map((item) => {
      const { plano } = item;
      return {
        turmaOriginalId: item.turmaOriginalId,
        rotulo: item.rotulo,
        aba: item.aba,
        ...(item.mes ? { mes: item.mes } : {}),
        dias: item.dias,
        incremental: item.incremental,
        // Hash de uma turma só: o envio vai uma turma por requisição.
        planoHashTurma: hashDoEnvio(simulacao.modalidade, dados.data, [item]),
        semEnvio: plano === null,
        bloqueado: plano?.bloqueado ?? false,
        resumo: plano?.resumo ?? RESUMO_VAZIO,
        avisos: plano?.avisos.slice(0, 10) ?? [],
        novasColunas: plano?.novasColunas ?? [],
        novosAlunos: plano?.novosAlunos ?? [],
        substituir: plano?.substituir.slice(0, 20) ?? [],
        sinalizar: plano?.sinalizar?.slice(0, 20) ?? [],
        removerLinhas: plano?.removerLinhas ?? [],
        removerColunas: plano?.removerColunas ?? [],
        candidatosRemocaoLinhas: plano?.candidatosRemocaoLinhas ?? [],
        candidatosRemocaoColunas: plano?.candidatosRemocaoColunas ?? [],
        amostra: plano ? amostraDeCelulas(plano) : [],
        assinatura: plano?.assinatura ?? item.esquema.assinatura,
      };
    }),
  };
}

function amostraDeCelulas(plano: PlanoSincronizacao): CelulaPlano[] {
  return [...(plano.sinalizar ?? []), ...plano.substituir, ...plano.preencher].slice(0, 8);
}

interface ResultadoTurma {
  turmaOriginalId: string;
  rotulo: string;
  aba: string;
  resultado: "sucesso" | "parcial" | "falha" | "sem_envio";
  dias: string[];
  erro?: string;
  aviso?: string;
  contagens?: Record<string, unknown>;
}

/**
 * Aplica o plano revisado de uma turma. Recalcula tudo e exige o mesmo hash.
 * Uma turma por requisição: o envio de todas as turmas é uma sequência de
 * chamadas feita pela interface, para nenhuma estourar o tempo do servidor.
 * O registro nasce PARCIAL antes da chamada ao script e só vira SUCESSO com a
 * resposta: se a função for interrompida, fica a verdade, sem confirmação.
 */
export async function aplicarEnvio(usuario: { id: string }, entrada: unknown) {
  const dados = esquemaEnvio.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  if (dados.data.todas || !dados.data.turmaOriginalId) {
    throw new ErroHttp("Envie uma turma por vez.", 400);
  }
  if (!dados.data.planoHashGeral) {
    throw new ErroHttp("Faça a prévia antes de enviar.", 400);
  }
  if (!(await limiteDeTentativas(`planilha:envio:${usuario.id}`, 60))) {
    throw new ErroHttp("Muitos envios em sequência. Aguarde alguns minutos.", 429);
  }
  return comEnvioProtegido(() => aplicarEnvioProtegido(usuario, dados.data));
}

async function aplicarEnvioProtegido(usuario: { id: string }, entrada: EntradaEnvio) {
  const inicio = Date.now();
  const linha = await lerLinha(FINALIDADE);
  let simulacao: SimulacaoInterna;
  try {
    simulacao = await montarSimulacao(linha, entrada);
  } catch (erro) {
    if (erro instanceof ErroLeituraGoogle && erro.codigo === "GOOGLE_TEMPORARIO") {
      throw new ErroHttp(erro.message, 409, erro.codigo);
    }
    throw erro;
  }
  if (entrada.planoHashGeral !== simulacao.planoHashGeral) {
    throw new ErroHttp("Os dados mudaram desde a prévia. Revise o envio de novo.", 409);
  }
  return aplicarSimulacao(usuario, linha, simulacao, inicio);
}

/**
 * Aplica uma simulação montada sob a trava da frequência. `inicio` é o instante
 * anterior à leitura: chamadas salvas depois dele continuam pendentes.
 */
async function aplicarSimulacao(
  usuario: { id: string },
  linha: LinhaIntegracao,
  simulacao: SimulacaoInterna,
  inicio: number,
  certeza: CertezaDoEnvio = { efeitoPossivel: false },
) {
  const resultados: ResultadoTurma[] = [];
  for (const item of simulacao.planos) {
    const base = {
      turmaOriginalId: item.turmaOriginalId,
      rotulo: item.rotulo,
      aba: item.aba,
      dias: item.dias,
    };
    const { plano, esquema } = item;
    if (!plano) {
      resultados.push({ ...base, resultado: "sem_envio" });
      continue;
    }
    const operacoes = operacoesDoPlano(plano, esquema);
    const destrutiva = temDestrutiva(plano);
    const registro = await criarRegistro(
      usuario.id,
      item,
      plano,
      simulacao.modalidade,
      new Date(inicio),
    );
    if (operacoes.length === 0) {
      // Registra a conferência; células puladas continuam pendentes.
      await concluirRegistro(registro, plano, "SUCESSO", {});
      await registrarDiasReconciliados(
        usuario.id,
        item,
        plano,
        {},
        simulacao.modalidade,
        new Date(inicio),
      );
      const aviso = avisoDaConferencia(plano, {});
      resultados.push({
        ...base,
        resultado: "sucesso",
        contagens: {},
        ...(aviso ? { aviso } : {}),
      });
      continue;
    }
    const efeitoAnterior = certeza.efeitoPossivel;
    let transporteConcluido = false;
    try {
      certeza.efeitoPossivel = true;
      const contagens = await chamarIntegracao<Record<string, unknown>>(linha, {
        acao: "aplicar",
        aba: plano.aba,
        cabecalhoLinha: esquema.cabecalho,
        abaId: esquema.abaId,
        assinatura: plano.assinatura,
        ...(esquema.mensal ? { mensal: esquema.mensal } : {}),
        modoCompleto: destrutiva,
        operacoes,
      });
      transporteConcluido = true;
      await concluirRegistro(registro, plano, "SUCESSO", contagens);
      await registrarDiasReconciliados(
        usuario.id,
        item,
        plano,
        contagens,
        simulacao.modalidade,
        new Date(inicio),
      );
      // Coluna nova ou reordenada muda a assinatura: o esquema salvo acompanha,
      // para o próximo envio não pedir nova conferência de estrutura.
      if (
        Number(contagens.colunasCriadas ?? 0) > 0 ||
        Number(contagens.linhasCriadas ?? 0) > 0 ||
        Number(contagens.colunasOrdenadas ?? 0) > 0
      ) {
        try {
          await salvarEsquemaDaAba(await detectarAba(linha, plano.aba), linha);
        } catch {
          // A prévia seguinte detecta a mudança pela assinatura e reconfere.
        }
      }
      const aviso = avisoDaConferencia(plano, contagens);
      resultados.push({ ...base, resultado: "sucesso", contagens, ...(aviso ? { aviso } : {}) });
    } catch (erro) {
      // Só a recusa do próprio transporte prova ausência de efeito.
      const recusado = !transporteConcluido && ehErroGoogle(erro) && erro.recusado;
      if (recusado) certeza.efeitoPossivel = efeitoAnterior;
      const mensagem = recusado ? erro.message : ERRO_SEM_CONFIRMACAO;
      try {
        await concluirRegistro(
          registro,
          plano,
          recusado ? "FALHA" : "PARCIAL",
          {},
          mensagemParaRegistro(erro, mensagem),
        );
      } catch (falhaRegistro) {
        // A fila precisa receber a incerteza mesmo sem conseguir atualizar o recibo.
        console.error(
          "Conclusão do envio não registrada.",
          falhaRegistro instanceof Error ? falhaRegistro.name : "",
        );
      }
      resultados.push({ ...base, resultado: recusado ? "falha" : "parcial", erro: mensagem });
    }
  }
  const falhas = resultados.filter((item) => item.resultado === "falha").length;
  const parciais = resultados.filter((item) => item.resultado === "parcial").length;
  const semEnvio = resultados.filter((item) => item.resultado === "sem_envio").length;
  return {
    resultados,
    resumo: {
      turmas: resultados.length,
      falhas,
      parciais,
      semEnvio,
      sucesso: resultados.length - falhas - parciais - semEnvio,
    },
  };
}

function operacoesDoPlano(plano: PlanoSincronizacao, esquema: AbaEsquema) {
  const operacoes: Record<string, unknown>[] = [];
  const colunaAluno = esquema.colunas.find((coluna) => coluna.tipo === "aluno")?.indice ?? 1;
  const colunaTurma = esquema.colunas.find((coluna) => coluna.tipo === "turma")?.indice;
  // O vínculo vai primeiro, com as coordenadas exatamente como foram lidas.
  if (plano.vincular.length > 0) {
    operacoes.push({
      tipo: "vincularLinhas",
      itens: plano.vincular.map((item) => ({
        linha: item.linha,
        coluna: item.coluna,
        nome: item.nome,
        alunoId: item.alunoId,
      })),
    });
  }
  if (plano.novasColunas.length > 0) {
    const total = esquema.colunas.find((coluna) => coluna.tipo === "total");
    operacoes.push({
      tipo: "inserirColunas",
      antesDe: total?.indice ?? null,
      cabecalhoLinha: esquema.cabecalho,
      rotulos: plano.novasColunas.map((coluna) => coluna.rotulo),
    });
  }
  for (const aluno of plano.novosAlunos) {
    operacoes.push({
      tipo: "criarLinhas",
      itens: [
        {
          linha: aluno.linha,
          alunoId: aluno.alunoId,
          celulas: [
            { coluna: colunaAluno, valor: aluno.nome },
            ...(colunaTurma ? [{ coluna: colunaTurma, valor: aluno.turmaAtual }] : []),
          ],
        },
      ],
    });
  }
  for (const celula of plano.preencher) {
    operacoes.push({
      tipo: "preencher",
      linha: celula.linha,
      coluna: celula.coluna,
      valor: celula.valor,
      ...(celula.dia ? { dia: celula.dia } : {}),
    });
  }
  for (const celula of plano.sinalizar ?? []) {
    operacoes.push({
      tipo: "sinalizar",
      linha: celula.linha,
      coluna: celula.coluna,
      valor: celula.valor,
      anterior: celula.anterior,
      alunoId: celula.alunoId,
      nomeOriginal: celula.alunoNome,
    });
  }
  for (const celula of plano.substituir) {
    operacoes.push({
      tipo: "substituir",
      linha: celula.linha,
      coluna: celula.coluna,
      valor: celula.valor,
      anterior: celula.anterior,
    });
  }
  for (const celula of plano.limpar) {
    operacoes.push({
      tipo: "limpar",
      linha: celula.linha,
      coluna: celula.coluna,
      anterior: celula.anterior,
    });
  }
  if (plano.removerColunas.length > 0) {
    operacoes.push({
      tipo: "removerColunas",
      colunas: plano.removerColunas.map((item) => item.coluna).sort((a, b) => b - a),
    });
  }
  if (plano.removerLinhas.length > 0) {
    operacoes.push({
      tipo: "removerLinhas",
      linhas: plano.removerLinhas.map((item) => item.linha).sort((a, b) => b - a),
    });
  }
  // A ordenação é a última operação para preservar as coordenadas de escrita.
  operacoes.push({ tipo: "ordenarAlunos", coluna: colunaAluno });
  return operacoes;
}

function numeroContagem(contagens: Record<string, unknown>, chave: string): number {
  return typeof contagens[chave] === "number" ? (contagens[chave] as number) : 0;
}

function avisoDaConferencia(
  plano: PlanoSincronizacao,
  contagens: Record<string, unknown>,
): string | undefined {
  const puladas =
    plano.resumo.puladasOcupadas +
    plano.resumo.puladasFormula +
    numeroContagem(contagens, "puladasOcupadas") +
    numeroContagem(contagens, "puladasFormula") +
    numeroContagem(contagens, "puladasVinculo");
  const ja = plano.resumo.jaPresentes + numeroContagem(contagens, "jaPresentes");
  if (puladas > 0 && ja > 0) {
    return "Parte já estava na planilha. As divergências continuam pendentes.";
  }
  if (puladas > 0) return "Há divergências não sobrescritas. Essas chamadas continuam pendentes.";
  if (numeroContagem(contagens, "preenchidas") === 0 && ja > 0) return "Já estava na planilha.";
  return undefined;
}

/** Confirma os dias limpos quando o registro principal ficou com células puladas. */
async function registrarDiasReconciliados(
  usuarioId: string,
  item: PlanoDaTurma,
  plano: PlanoSincronizacao,
  contagens: Record<string, unknown>,
  modalidade: "conservador" | "completo",
  referencia: Date,
) {
  if (numeroContagem(contagens, "puladasVinculo") > 0) return;
  const puladasOcupadas =
    plano.resumo.puladasOcupadas + numeroContagem(contagens, "puladasOcupadas");
  const puladasFormula = plano.resumo.puladasFormula + numeroContagem(contagens, "puladasFormula");
  if (puladasOcupadas === 0 && puladasFormula === 0) return;
  const extras = Array.isArray(contagens.diasBloqueados)
    ? contagens.diasBloqueados.filter((dia): dia is string => typeof dia === "string")
    : [];
  const limpos = diasLimposDoEnvio(item.dias, [...plano.diasBloqueados, ...extras]);
  if (limpos.length === 0) return;
  try {
    await banco().sincronizacaoPlanilha.createMany({
      data: limpos.map((dia) => ({
        finalidade: FINALIDADE,
        turmaOriginalId: plano.turmaOriginalId,
        destino: item.destino,
        de: new Date(`${dia}T12:00:00Z`),
        ate: new Date(`${dia}T12:00:00Z`),
        modalidade: modalidade === "completo" ? ("COMPLETO" as const) : ("CONSERVADOR" as const),
        planoHash: plano.planoHash,
        resultado: "SUCESSO" as const,
        preenchidas: 0,
        puladasOcupadas: 0,
        puladasFormula: 0,
        autorId: usuarioId,
        criadoEm: referencia,
      })),
    });
  } catch (erro) {
    console.error(
      "Confirmação dos dias já presentes não foi gravada.",
      erro instanceof Error ? erro.name : "",
    );
  }
}

function temDestrutiva(plano: PlanoSincronizacao): boolean {
  return (
    plano.substituir.length > 0 ||
    plano.limpar.length > 0 ||
    plano.removerLinhas.length > 0 ||
    plano.removerColunas.length > 0
  );
}

/** Registro do envio de uma turma, criado como PARCIAL antes da chamada ao script. */
async function criarRegistro(
  usuarioId: string,
  item: PlanoDaTurma,
  plano: PlanoSincronizacao,
  modalidade: "conservador" | "completo",
  // Instante da leitura dos dados: chamada salva depois dele fica pendente.
  referencia: Date,
): Promise<string> {
  const de = item.dias[0] ?? new Date().toISOString().slice(0, 10);
  const ate = item.dias.at(-1) ?? de;
  const criado = await banco().sincronizacaoPlanilha.create({
    data: {
      turmaOriginalId: plano.turmaOriginalId,
      destino: item.destino,
      de: new Date(`${de}T12:00:00Z`),
      ate: new Date(`${ate}T12:00:00Z`),
      modalidade: modalidade === "completo" ? "COMPLETO" : "CONSERVADOR",
      planoHash: plano.planoHash,
      resultado: "PARCIAL",
      erro: ERRO_SEM_CONFIRMACAO.slice(0, 300),
      autorId: usuarioId,
      criadoEm: referencia,
    },
    select: { id: true },
  });
  return criado.id;
}

async function concluirRegistro(
  id: string,
  plano: PlanoSincronizacao,
  resultado: "SUCESSO" | "PARCIAL" | "FALHA",
  contagens: Record<string, unknown>,
  erro?: string,
) {
  const numero = (chave: string, padrao: number) =>
    typeof contagens[chave] === "number" ? (contagens[chave] as number) : padrao;
  const sucesso = resultado === "SUCESSO";
  await banco().sincronizacaoPlanilha.update({
    where: { id },
    data: {
      preenchidas: sucesso ? numero("preenchidas", plano.resumo.preencher) : 0,
      substituidas: sucesso
        ? numero("substituidas", plano.resumo.substituir) +
          numero("sinalizadas", plano.resumo.sinalizar ?? 0)
        : 0,
      limpas: sucesso ? numero("limpas", plano.resumo.limpar) : 0,
      removidasLinhas: sucesso ? numero("removidasLinhas", plano.resumo.removerLinhas) : 0,
      removidasColunas: sucesso ? numero("removidasColunas", plano.resumo.removerColunas) : 0,
      alunosCriados: sucesso ? plano.novosAlunos.length : 0,
      colunasCriadas: sucesso ? numero("colunasCriadas", plano.novasColunas.length) : 0,
      // Nome alterado impede o vínculo da linha e também mantém o dia pendente.
      puladasOcupadas:
        plano.resumo.puladasOcupadas + numero("puladasOcupadas", 0) + numero("puladasVinculo", 0),
      puladasFormula: plano.resumo.puladasFormula + numero("puladasFormula", 0),
      resultado,
      erro: sucesso ? null : (erro ?? ERRO_SEM_CONFIRMACAO).slice(0, 300),
    },
  });
}

// O período do envio é registrado por turma, com a modalidade aplicada.

/** Destrava o modo completo com frase, senha e duração. */
export async function ativarModoCompleto(admin: { id: string }, entrada: unknown) {
  return ativarModoCompletoComum(admin, FINALIDADE, entrada);
}

/** Volta ao conservador; qualquer sessão pode encerrar a janela. */
export async function desativarModoCompleto(usuario: { id: string }) {
  return desativarModoCompletoComum(usuario, FINALIDADE);
}

/** Lista as cópias ocultas de uma aba. */
export async function listarCopias(entrada: unknown) {
  return listarCopiasComum(FINALIDADE, entrada);
}

/** Restaura uma cópia, com senha e frase; invalida o esquema salvo. */
export async function restaurarCopia(admin: { id: string }, entrada: unknown) {
  return restaurarCopiaComum(admin, FINALIDADE, entrada);
}

/** Cria uma aba nova com o cabeçalho mínimo, para uma turma sem aba. */
export async function criarAba(admin: { id: string }, entrada: unknown) {
  return criarAbaComum(admin, FINALIDADE, entrada);
}

/** Remove uma aba criada pela integração, no modo completo, com senha e frase. */
export async function removerAba(admin: { id: string }, entrada: unknown) {
  return removerAbaComum(admin, FINALIDADE, entrada);
}

/** Desliga a integração e apaga autorização Google e esquema. A planilha fica intacta. */
export async function desconectarIntegracao(admin: { id: string }) {
  return desconectar(admin, FINALIDADE);
}
