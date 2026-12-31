// Rascunho da Chamada guardado na aba: nenhuma falha do navegador apaga a cópia que ainda serve.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chaveRascunho,
  gravarRascunho,
  lerRascunho,
  removerRascunho,
  type RascunhoChamada,
} from "@/lib/rascunho-chamada";

const chave = chaveRascunho("conta", "R".repeat(43), "2026-11-23", "turma") ?? "";
const rascunho: RascunhoChamada = {
  versao: 3,
  faltas: [{ alunoId: "aluno", horarios: ["aula"] }],
  revisao: 3,
};

function recusar(nome = "SecurityError") {
  return vi.fn(() => {
    throw new DOMException("Falha sintética", nome);
  });
}

/** Armazenamento em memória; cada teste troca a operação que o navegador recusa. */
function simularArmazenamento(recusas: Partial<Storage> = {}, inicial?: string) {
  const copias = new Map(inicial === undefined ? [] : [[chave, inicial]]);
  const removeItem = vi.fn((item: string) => void copias.delete(item));
  vi.stubGlobal("sessionStorage", {
    getItem: (item: string) => copias.get(item) ?? null,
    setItem: (item: string, valor: string) => void copias.set(item, valor),
    removeItem,
    ...recusas,
  });
  return { copias, removeItem };
}

afterEach(() => vi.unstubAllGlobals());

describe("chave do rascunho", () => {
  it("separa conta, sessão, dia e turma", () => {
    expect(chave).toBe(`frequencia:rascunho:sessao:conta:${"R".repeat(43)}:2026-11-23:turma`);
  });

  it("não existe sem sessão, e nada é lido nem removido", () => {
    const { removeItem } = simularArmazenamento();
    expect(chaveRascunho("conta", undefined, "2026-11-23", "turma")).toBeNull();
    expect(lerRascunho(null)).toBe("ausente");
    expect(removerRascunho(null)).toBe(true);
    expect(removeItem).not.toHaveBeenCalled();
  });
});

describe("leitura do rascunho", () => {
  it("devolve o que foi gravado", () => {
    simularArmazenamento();
    expect(gravarRascunho(chave, rascunho)).toBe(true);
    expect(lerRascunho(chave)).toEqual(rascunho);
  });

  it("não apaga cópia recuperável se a leitura é bloqueada", () => {
    const { removeItem } = simularArmazenamento({ getItem: recusar() }, "cópia anterior");
    expect(lerRascunho(chave)).toBe("bloqueado");
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("descarta conteúdo ilegível e rascunho de versão anterior", () => {
    for (const [conteudo, situacao] of [
      ["{", "ilegivel"],
      [JSON.stringify({ ...rascunho, versao: 2 }), "ausente"],
    ] as const) {
      const { copias } = simularArmazenamento({}, conteudo);
      expect(lerRascunho(chave)).toBe(situacao);
      expect(copias.size).toBe(0);
    }
  });

  it("falha ao remover conteúdo comprovadamente inválido não derruba a chamada", () => {
    const removeItem = recusar();
    simularArmazenamento({ removeItem }, "{");
    expect(lerRascunho(chave)).toBe("bloqueado");
    expect(removeItem).toHaveBeenCalledExactlyOnceWith(chave);
  });
});

describe("gravação e remoção do rascunho", () => {
  it.each(["QuotaExceededError", "SecurityError"])("preserva a cópia anterior com %s", (nome) => {
    const { copias, removeItem } = simularArmazenamento(
      { setItem: recusar(nome) },
      "cópia anterior",
    );
    expect(gravarRascunho(chave, rascunho)).toBe(false);
    expect(copias.get(chave)).toBe("cópia anterior");
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("informa quando o navegador não remove a cópia", () => {
    simularArmazenamento({ removeItem: recusar() }, "cópia anterior");
    expect(removerRascunho(chave)).toBe(false);
  });
});
