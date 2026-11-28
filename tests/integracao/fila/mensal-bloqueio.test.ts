// Preparo mensal global: um destino devolve o existente, outro destino recebe 409.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import {
  chaveDeTrabalho,
  enfileirarTrabalho,
  resolverTrabalho,
} from "@/application/fila-trabalhos";

const chaves = new Set<string>();
const turmaOriginalId = randomUUID();

function chave(payload: unknown): string {
  const valor = chaveDeTrabalho("PLANILHA_MENSAL_PREPARAR", payload);
  chaves.add(valor);
  return valor;
}

async function preparar(payload: Record<string, string>, autorId: string) {
  chave(payload);
  return comTransacao((tx) =>
    enfileirarTrabalho(tx, {
      tipo: "PLANILHA_MENSAL_PREPARAR",
      payload,
      origem: "admin",
      autorId,
    }),
  );
}

afterEach(async () => {
  if (chaves.size === 0) return;
  await banco().trabalho.deleteMany({
    where: { tipo: "PLANILHA_MENSAL_PREPARAR", chaveIdempotencia: { in: [...chaves] } },
  });
  chaves.clear();
});

describe("bloqueio global do preparo mensal", () => {
  it("devolve o mesmo trabalho para o mesmo destino e recusa outro destino", async () => {
    const autor1 = randomUUID();
    const autor2 = randomUUID();
    const primeiro = await preparar({ turmaOriginalId, mes: "2026-11", autorId: autor1 }, autor1);
    expect(primeiro.existente).toBe(false);

    const mesmoDestino = await preparar(
      { turmaOriginalId, mes: "2026-11", autorId: autor2 },
      autor2,
    );
    expect(mesmoDestino.id).toBe(primeiro.id);
    expect(mesmoDestino.existente).toBe(true);
    expect(
      await banco().trabalho.count({
        where: { tipo: "PLANILHA_MENSAL_PREPARAR", estado: { not: "CONCLUIDO" } },
      }),
    ).toBe(1);

    await expect(
      preparar({ turmaOriginalId: randomUUID(), mes: "2026-11", autorId: autor1 }, autor1),
    ).rejects.toMatchObject({ status: 409 });

    await banco().trabalho.update({
      where: { id: primeiro.id },
      data: {
        estado: "CONFERENCIA",
        erroCodigo: "google_recusou_antes_do_lote",
        reservaId: null,
        reservadoPor: null,
        reservadoAte: null,
      },
    });
    await expect(
      preparar({ turmaOriginalId: randomUUID(), mes: "2026-11", autorId: autor1 }, autor1),
    ).rejects.toMatchObject({ status: 409 });

    expect(
      await resolverTrabalho(primeiro.id, null, {
        resultado: "nao_aplicado",
        evidencia: "A planilha recusou a preparação antes de qualquer escrita.",
      }),
    ).toEqual({ estado: "FALHOU" });
    const liberado = await preparar(
      { turmaOriginalId: randomUUID(), mes: "2026-12", autorId: autor1 },
      autor1,
    );
    expect(liberado.existente).toBe(false);
  });
});
