// Contrato, diagnóstico permitido e emissão dos eventos de acesso da API.
import { ErroHttp } from "@/infra/erros";
import { criarEscritorDeEventos, type EscritorDeEventos } from "@/infra/eventos-api-escritor";
import { idRequisicaoValido } from "@/infra/id-requisicao";
import { metodoDeMetrica, rotaDeMetrica } from "@/infra/metricas-rota";
import { ROTAS_DE_METRICA } from "@/infra/metricas-rotas";

export type OrigemDoEvento = "proxy" | "aplicacao";

export type EtapaDaFalha =
  | "proxy"
  | "roteamento"
  | "validacao"
  | "autenticacao"
  | "aplicacao"
  | "persistencia"
  | "dependencia"
  | "banco";

export type CategoriaDaFalha =
  | "requisicao_invalida"
  | "nao_autenticado"
  | "sem_permissao"
  | "nao_encontrado"
  | "conflito"
  | "limite_excedido"
  | "dependencia_indisponivel"
  | "servico_indisponivel"
  | "erro_interno"
  | "rota_bloqueada";

const CODIGOS_PERMITIDOS = new Set([
  "trava_ocupada",
  "INDICE_AUSENTE",
  "GOOGLE_RECONECTAR",
  "prisma_p2002",
  "prisma_p2003",
  "prisma_p2025",
  "prisma_p2034",
]);

const ROTULOS_CONHECIDOS = new Set(ROTAS_DE_METRICA.map((rota) => rota.rotulo));

export interface DiagnosticoDaFalha {
  etapa: EtapaDaFalha;
  categoria: CategoriaDaFalha;
  codigo?: string;
}

export interface EntradaDoEvento {
  origem: OrigemDoEvento;
  requestId: string;
  metodo: string;
  rota: string;
  status: number;
  duracaoSegundos: number;
  falha?: DiagnosticoDaFalha;
  agora?: Date;
}

export interface EventoDeAcesso {
  ts: string;
  origem: OrigemDoEvento;
  request_id: string;
  metodo: string;
  rota: string;
  status: number;
  duracao_s: number;
  etapa?: EtapaDaFalha;
  categoria?: CategoriaDaFalha;
  codigo?: string;
}

/** Normaliza o rótulo sem aceitar caminho livre vindo de cabeçalho ou proxy. */
export function rotaDeEvento(rota: string | null | undefined): string {
  if (!rota) return "desconhecida";
  if (rota === "desconhecida" || rota === "fora-da-api") return rota;
  if (ROTULOS_CONHECIDOS.has(rota)) return rota;
  if (rota.startsWith("/api/")) return rotaDeMetrica(rota);
  return "desconhecida";
}

function categoriaPorStatus(status: number): CategoriaDaFalha {
  if (status === 400 || status === 413 || status === 422) return "requisicao_invalida";
  if (status === 401) return "nao_autenticado";
  if (status === 403) return "sem_permissao";
  if (status === 404) return "nao_encontrado";
  if (status === 409) return "conflito";
  if (status === 429) return "limite_excedido";
  if (status === 502) return "dependencia_indisponivel";
  if (status === 503) return "servico_indisponivel";
  return "erro_interno";
}

function etapaPorStatus(status: number): EtapaDaFalha {
  if (status === 400 || status === 413 || status === 422) return "validacao";
  if (status === 401 || status === 403) return "autenticacao";
  if (status === 502 || status === 503) return "dependencia";
  return "aplicacao";
}

/** Converte exceções em diagnóstico de catálogo fechado, sem mensagem nem stack. */
export function diagnosticarErro(erro: unknown, statusFallback = 500): DiagnosticoDaFalha {
  if (erro instanceof ErroHttp) {
    const codigo = erro.codigo && CODIGOS_PERMITIDOS.has(erro.codigo) ? erro.codigo : undefined;
    return {
      etapa: etapaPorStatus(erro.status),
      categoria: categoriaPorStatus(erro.status),
      ...(codigo ? { codigo } : {}),
    };
  }

  const nome = erro instanceof Error ? erro.name : "";
  if (nome === "PrismaClientKnownRequestError" || nome === "PrismaClientValidationError") {
    const codigoBruto =
      typeof erro === "object" && erro !== null && "code" in erro
        ? (erro as { code?: unknown }).code
        : undefined;
    const codigo = typeof codigoBruto === "string" ? codigoBruto : "";
    if (codigo === "P2002") {
      return { etapa: "persistencia", categoria: "conflito", codigo: "prisma_p2002" };
    }
    if (codigo === "P2003") {
      return { etapa: "persistencia", categoria: "conflito", codigo: "prisma_p2003" };
    }
    if (codigo === "P2025") {
      return { etapa: "persistencia", categoria: "nao_encontrado", codigo: "prisma_p2025" };
    }
    if (codigo === "P2034") {
      return { etapa: "persistencia", categoria: "conflito", codigo: "prisma_p2034" };
    }
    if (nome === "PrismaClientValidationError") {
      return { etapa: "validacao", categoria: "requisicao_invalida" };
    }
    return { etapa: "banco", categoria: "servico_indisponivel" };
  }
  if (
    nome === "PrismaClientInitializationError" ||
    nome === "PrismaClientUnknownRequestError" ||
    nome === "PrismaClientRustPanicError" ||
    nome === "DriverAdapterError" ||
    erro instanceof AggregateError
  ) {
    return { etapa: "banco", categoria: "servico_indisponivel" };
  }

  return {
    etapa: statusFallback >= 500 ? "aplicacao" : etapaPorStatus(statusFallback),
    categoria: statusFallback >= 400 ? categoriaPorStatus(statusFallback) : "erro_interno",
  };
}

export function diagnosticoDeResposta(status: number): DiagnosticoDaFalha | undefined {
  if (status < 400) return undefined;
  return {
    etapa:
      status >= 500
        ? status === 502 || status === 503
          ? "dependencia"
          : "aplicacao"
        : etapaPorStatus(status),
    categoria: categoriaPorStatus(status),
  };
}

/** Monta o objeto final com apenas os campos permitidos pelo contrato. */
export function criarEventoDeAcesso(entrada: EntradaDoEvento): EventoDeAcesso {
  const duracao = Number.isFinite(entrada.duracaoSegundos)
    ? Math.max(0, Math.round(entrada.duracaoSegundos * 1000) / 1000)
    : 0;
  const status =
    Number.isInteger(entrada.status) && entrada.status >= 100 && entrada.status <= 599
      ? entrada.status
      : 500;
  const falha = status >= 400 ? (entrada.falha ?? diagnosticoDeResposta(status)) : undefined;
  const codigo = falha?.codigo && CODIGOS_PERMITIDOS.has(falha.codigo) ? falha.codigo : undefined;
  return {
    ts: (entrada.agora ?? new Date()).toISOString(),
    origem: entrada.origem === "proxy" ? "proxy" : "aplicacao",
    request_id: idRequisicaoValido(entrada.requestId) ? entrada.requestId : "invalido",
    metodo: metodoDeMetrica(entrada.metodo),
    rota: rotaDeEvento(entrada.rota),
    status,
    duracao_s: duracao,
    ...(falha ? { etapa: falha.etapa, categoria: falha.categoria } : {}),
    ...(codigo ? { codigo } : {}),
  };
}

const escritores = new Map<string, EscritorDeEventos>();

function escritorAtual(): EscritorDeEventos | null {
  const arquivo = process.env.LOGS_API_ARQUIVO?.trim();
  if (!arquivo || !arquivo.startsWith("/")) return null;
  let escritor = escritores.get(arquivo);
  if (!escritor) {
    escritor = criarEscritorDeEventos({
      arquivo,
      tamanhoMaximo: Number(process.env.LOGS_API_TAMANHO_MAX_BYTES) || undefined,
      arquivosMaximos: Number(process.env.LOGS_API_ARQUIVOS_MAXIMOS) || undefined,
      filaMaxima: Number(process.env.LOGS_API_FILA_MAXIMA) || undefined,
    });
    escritores.set(arquivo, escritor);
  }
  return escritor;
}

/** Emissão acessória: qualquer falha ou ausência de configuração é silenciosa. */
export function emitirEventoDeAcesso(entrada: EntradaDoEvento): void {
  try {
    const escritor = escritorAtual();
    if (!escritor) return;
    const evento = criarEventoDeAcesso(entrada);
    escritor.escrever(`${JSON.stringify(evento)}\n`);
  } catch {
    // O log nunca derruba nem atrasa a rota.
  }
}

/** Aguarda a fila dos escritores configurados; usado em testes e encerramento. */
export async function encerrarEscritoresDeEventos(): Promise<void> {
  await Promise.all([...escritores.values()].map((escritor) => escritor.encerrar()));
}
