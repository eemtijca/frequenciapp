// Deduplicação durável da agenda: uma produção por tipo e janela, mesmo após conclusão.
import { afterEach, describe, expect, it } from "vitest";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { chaveDeTrabalho, enfileirarTrabalho } from "@/application/fila-trabalhos";

const chaves = new Set<string>();

function chave(janela: string): string {
  const valor = chaveDeTrabalho("INDICADORES_ATUALIZAR", { janela });
  chaves.add(valor);
  return valor;
}

async function criar(janela: string) {
  return comTransacao((tx) =>
    enfileirarTrabalho(tx, {
      tipo: "INDICADORES_ATUALIZAR",
      payload: { janela },
      origem: "agenda",
    }),
  );
}

afterEach(async () => {
  if (chaves.size === 0) return;
  await banco().trabalho.deleteMany({
    where: { tipo: "INDICADORES_ATUALIZAR", chaveIdempotencia: { in: [...chaves] } },
  });
  chaves.clear();
});

describe("deduplicação durável da agenda", () => {
  it("devolve o mesmo trabalho depois de concluído na mesma janela", async () => {
    const janela = "2026-11-28T12:05:00.000Z";
    chave(janela);
    const primeiro = await criar(janela);
    expect(primeiro.existente).toBe(false);
    await banco().trabalho.update({
      where: { id: primeiro.id },
      data: { estado: "CONCLUIDO", concluidoEm: new Date() },
    });

    const repetido = await criar(janela);
    expect(repetido.id).toBe(primeiro.id);
    expect(repetido.existente).toBe(true);
    expect(await banco().trabalho.count({ where: { chaveIdempotencia: chave(janela) } })).toBe(1);
  });

  it("cria outro trabalho na janela seguinte", async () => {
    const janela = "2026-11-28T12:05:00.000Z";
    const seguinte = "2026-11-28T12:10:00.000Z";
    chave(janela);
    chave(seguinte);
    const primeiro = await criar(janela);
    const segundo = await criar(seguinte);
    expect(segundo.id).not.toBe(primeiro.id);
    expect(segundo.existente).toBe(false);
  });
});
