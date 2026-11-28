// Canário: tipo desabilitado não gasta tentativa e volta a ser publicado ao reabilitar.
import { afterEach, describe, expect, it, vi } from "vitest";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import {
  chaveDeTrabalho,
  despacharTrabalhosPendentes,
  enfileirarTrabalho,
  executarTrabalhos,
  reservarProximoTrabalho,
} from "@/application/fila-trabalhos";

const chaves = new Set<string>();

function chave(payload: unknown): string {
  const valor = chaveDeTrabalho("EXPURGO_TRABALHOS", payload);
  chaves.add(valor);
  return valor;
}

afterEach(async () => {
  if (chaves.size === 0) return;
  await banco().trabalho.deleteMany({
    where: { tipo: "EXPURGO_TRABALHOS", chaveIdempotencia: { in: [...chaves] } },
  });
  chaves.clear();
});

describe("canário da fila genérica", () => {
  it("mantém DISPONIVEL sem tentativa e republica ao reabilitar", async () => {
    const payload = { marcador: `canario-${Date.now()}` };
    chave(payload);
    const criado = await comTransacao((tx) =>
      enfileirarTrabalho(tx, {
        tipo: "EXPURGO_TRABALHOS",
        payload,
        origem: "sistema",
        prioridade: 1,
      }),
    );
    const publicado = vi.fn(async () => undefined);
    expect(
      await despacharTrabalhosPendentes(publicado, {
        tiposHabilitados: ["INDICADORES_ATUALIZAR"],
      }),
    ).toBe(0);
    const parado = await banco().trabalho.findUnique({ where: { id: criado.id } });
    expect(parado?.estado).toBe("PENDENTE");
    expect(parado?.tentativas).toBe(0);

    await banco().trabalho.update({
      where: { id: criado.id },
      data: { estado: "DISPONIVEL", despachadoEm: new Date() },
    });
    expect(await reservarProximoTrabalho("worker-canario", ["INDICADORES_ATUALIZAR"])).toBeNull();
    expect((await banco().trabalho.findUnique({ where: { id: criado.id } }))?.tentativas).toBe(0);

    expect(
      await despacharTrabalhosPendentes(publicado, {
        tiposHabilitados: ["EXPURGO_TRABALHOS"],
      }),
    ).toBeGreaterThanOrEqual(1);
    expect(publicado).toHaveBeenCalledWith(expect.objectContaining({ id: criado.id }));

    const manipulador = vi.fn(async () => ({
      situacao: "concluido" as const,
      resultado: "expurgado",
    }));
    await executarTrabalhos(
      { EXPURGO_TRABALHOS: manipulador },
      {
        limite: 1,
        workerId: "worker-canario",
        tiposHabilitados: ["EXPURGO_TRABALHOS"],
      },
    );
    expect(manipulador).toHaveBeenCalledOnce();
  });
});
