// Tradução de falhas de trabalho para o desfecho seguro da fila. A mensagem
// técnica fica no log do servidor; o banco e a interface recebem uma frase curta.
import { ErroHttp } from "@/infra/erros";
import { evidenciaConclusivaDeNaoAplicado, type ResultadoDoTrabalho } from "@/domain/trabalho";

const RESUMO_VALIDACAO = "O trabalho precisa de correção antes de repetir.";
const RESUMO_INCERTO =
  "Não foi possível confirmar a operação. Confira o destino antes de resolver.";
const RESUMO_TEMPORARIO = "A operação falhou de forma temporária e será repetida.";

/**
 * O erro de domínio pode atravessar um limite de módulo do servidor. O status
 * numérico identifica o contrato sem depender da identidade da classe.
 */
function ehErroHttp(erro: unknown): erro is ErroHttp {
  return (
    erro instanceof ErroHttp ||
    (erro instanceof Error && typeof (erro as { status?: unknown }).status === "number")
  );
}

function semEfeitoExterno(erro: unknown): boolean {
  return (
    typeof erro === "object" &&
    erro !== null &&
    (erro as { semEfeitoExterno?: unknown }).semEfeitoExterno === true
  );
}

function registrarFalha(erro: unknown): void {
  if (ehErroHttp(erro)) {
    console.warn(`[trabalho] falha de domínio: ${erro.codigo ?? erro.status}`);
    return;
  }
  const nome = erro instanceof Error ? erro.name : "erro";
  const codigo =
    typeof (erro as { code?: unknown }).code === "string" &&
    /^[A-Z0-9_]+$/.test((erro as { code: string }).code)
      ? ` ${(erro as { code: string }).code}`
      : "";
  console.error(`[trabalho] falha inesperada: ${nome}${codigo}`);
}

/**
 * Falhas de validação não se repetem. Limite, conflito e indisponibilidade
 * podem ser tentados de novo. Em operação com efeito externo incerto, o
 * resultado vira conferência para não repetir uma escrita às cegas.
 */
export function resultadoDeErro(
  erro: unknown,
  opcoes: { incerto: boolean; resultado: string },
): ResultadoDoTrabalho {
  registrarFalha(erro);
  if (ehErroHttp(erro)) {
    if (erro.status === 400 || erro.status === 404 || erro.status === 422) {
      return {
        situacao: "falhou",
        resultado: "validacao",
        erroCodigo: erro.codigo ?? "validacao",
        erroResumo: RESUMO_VALIDACAO,
      };
    }
    if (erro.status === 409 && erro.codigo === "trava_ocupada") {
      return {
        situacao: "retentavel",
        resultado: opcoes.resultado,
        erroCodigo: "trava_ocupada",
        erroResumo: RESUMO_TEMPORARIO,
      };
    }
    if (erro.codigo === "GOOGLE_RECONECTAR") {
      return {
        situacao: "retentavel",
        resultado: opcoes.resultado,
        erroCodigo: "GOOGLE_RECONECTAR",
        erroResumo: RESUMO_TEMPORARIO,
      };
    }
    // Leitura ou recusa comprovadamente anterior ao primeiro lote não exige
    // conferência: não houve escrita externa a reconciliar.
    if (semEfeitoExterno(erro) || evidenciaConclusivaDeNaoAplicado(erro.codigo ?? null)) {
      return {
        situacao: "falhou",
        resultado: opcoes.resultado,
        erroCodigo: erro.codigo,
        // A mensagem de domínio já é pública e orienta a correção sem dado técnico.
        erroResumo: erro.message,
      };
    }
  }
  if (opcoes.incerto) {
    return {
      situacao: "conferencia",
      resultado: "sem_confirmacao",
      erroCodigo: ehErroHttp(erro) ? (erro.codigo ?? "efeito_incerto") : "efeito_incerto",
      erroResumo: RESUMO_INCERTO,
    };
  }
  return {
    situacao: "retentavel",
    resultado: opcoes.resultado,
    erroCodigo: ehErroHttp(erro) ? (erro.codigo ?? "falha_temporaria") : "falha_temporaria",
    erroResumo: RESUMO_TEMPORARIO,
  };
}
