// Rascunhos de Chamada guardados na aba: chave, detecção, leitura, gravação e remoção.
import type { FaltaAluno } from "@/domain/frequencia";
import type { RevisaoJustificativaAntecipada } from "@/domain/justificativas-antecipadas";

export interface RascunhoChamada {
  versao: 3;
  faltas: FaltaAluno[];
  revisao: number;
  sabadoLetivo?: boolean;
  justificativasAntecipadas?: RevisaoJustificativaAntecipada[];
}

/** Sem rascunho legível, o motivo decide o aviso; "bloqueado" nunca apaga a cópia. */
export type LeituraDoRascunho = RascunhoChamada | "ausente" | "ilegivel" | "bloqueado";

function prefixo(usuarioId: string, referenciaSessao: string): string {
  return `frequencia:rascunho:sessao:${usuarioId}:${referenciaSessao}:`;
}

export function chaveRascunho(
  usuarioId: string,
  referenciaSessao: string | undefined,
  dia: string,
  turmaId: string,
): string | null {
  return referenciaSessao ? `${prefixo(usuarioId, referenciaSessao)}${dia}:${turmaId}` : null;
}

function ehRascunho(valor: unknown): valor is RascunhoChamada {
  return (
    typeof valor === "object" &&
    valor !== null &&
    "versao" in valor &&
    valor.versao === 3 &&
    "faltas" in valor &&
    Array.isArray(valor.faltas)
  );
}

function interpretar(bruto: string | null): RascunhoChamada | "ausente" | "ilegivel" {
  if (!bruto) return "ausente";
  try {
    const valor: unknown = JSON.parse(bruto);
    // Rascunho de uma versão anterior do aplicativo vale como ausente.
    return ehRascunho(valor) ? valor : "ausente";
  } catch {
    return "ilegivel";
  }
}

export function lerRascunho(chave: string | null): LeituraDoRascunho {
  if (!chave) return "ausente";
  try {
    const bruto = sessionStorage.getItem(chave);
    const lido = interpretar(bruto);
    // Só o conteúdo comprovadamente inútil é apagado.
    if (bruto && typeof lido === "string") sessionStorage.removeItem(chave);
    return lido;
  } catch {
    return "bloqueado";
  }
}

/** Devolve falso quando o navegador recusa a escrita; a cópia anterior continua guardada. */
export function gravarRascunho(chave: string, rascunho: RascunhoChamada): boolean {
  try {
    sessionStorage.setItem(chave, JSON.stringify(rascunho));
    return true;
  } catch {
    return false;
  }
}

export function removerRascunho(chave: string | null): boolean {
  try {
    if (chave) sessionStorage.removeItem(chave);
    return true;
  } catch {
    return false;
  }
}

/** Chave do primeiro rascunho desta aba que a Chamada consegue abrir, em qualquer dia. */
export function localizarRascunho(
  usuarioId: string,
  referenciaSessao: string | undefined,
  turmas: readonly { id: string }[],
): string | null {
  if (!referenciaSessao) return null;
  try {
    const inicio = prefixo(usuarioId, referenciaSessao);
    for (let indice = 0; indice < sessionStorage.length; indice++) {
      const chave = sessionStorage.key(indice);
      if (!chave?.startsWith(inicio)) continue;
      const { turmaId } = alvoDoRascunho(chave);
      // Sem a turma no cadastro, nenhuma tela recupera a cópia. A ilegível, a própria Chamada
      // avisa e descarta ao tentar abrir.
      if (
        turmas.some((turma) => turma.id === turmaId) &&
        typeof interpretar(sessionStorage.getItem(chave)) !== "string"
      )
        return chave;
    }
  } catch {
    // A pendência em memória ainda protege a sessão com armazenamento indisponível.
  }
  return null;
}

/** Dia e turma que a chave do rascunho traz no fim. */
export function alvoDoRascunho(chave: string): { dia: string; turmaId: string } {
  const [turmaId = "", dia = ""] = chave.split(":").reverse();
  return { dia, turmaId };
}
