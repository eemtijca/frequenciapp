// Reserva vencida com orçamento esgotado não pode chamar o manipulador de novo.
import { afterEach, describe, expect, it, vi } from "vitest";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import {
  chaveDeTrabalho,
  despacharTrabalhosPendentes,
  enfileirarTrabalho,
  executarTrabalhos,
  recuperarTrabalhosVencidos,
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

describe("recuperação com orçamento esgotado", () => {
  it("marca FALHOU sem executar o manipulador", async () => {
    const payload = { marcador: `esgotado-${Date.now()}` };
    chave(payload);
    const criado = await comTransacao((tx) =>
      enfileirarTrabalho(tx, {
        tipo: "EXPURGO_TRABALHOS",
        payload,
        origem: "sistema",
        maxTentativas: 1,
      }),
    );
    await despacharTrabalhosPendentes(async () => undefined);
    const reservado = await reservarProximoTrabalho("worker-esgotado");
    expect(reservado?.id).toBe(criado.id);
    expect(reservado?.tentativas).toBe(1);
    await banco().trabalho.update({
      where: { id: criado.id },
      data: { reservadoAte: new Date(Date.now() - 1_000) },
    });

    await recuperarTrabalhosVencidos();
    const estado = await banco().trabalho.findUnique({ where: { id: criado.id } });
    expect(estado?.estado).toBe("FALHOU");
    expect(estado?.erroCodigo).toBe("tentativas_esgotadas");
    expect(estado?.resultado).toBe("tentativas_esgotadas");

    const manipulador = vi.fn(async () => ({
      situacao: "concluido" as const,
      resultado: "expurgado",
    }));
    await executarTrabalhos(
      { EXPURGO_TRABALHOS: manipulador },
      { limite: 1, workerId: "worker-esgotado" },
    );
    expect(manipulador).not.toHaveBeenCalled();
  });
});
