// Fencing: a finalização por timeout e a gravação do vínculo disputam a mesma linha.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import pg from "pg";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { conferirReservaParaVinculo } from "@/application/fila-reserva";
import {
  chaveDeTrabalho,
  despacharTrabalhosPendentes,
  enfileirarTrabalho,
  reservarProximoTrabalho,
} from "@/application/fila-trabalhos";

const chaves = new Set<string>();
let cliente: pg.Client | null = null;

afterEach(async () => {
  if (chaves.size === 0) return;
  await banco().trabalho.deleteMany({
    where: { tipo: "EXPURGO_TRABALHOS", chaveIdempotencia: { in: [...chaves] } },
  });
  chaves.clear();
});

afterAll(async () => {
  await cliente?.end().catch(() => undefined);
});

describe("fencing da reserva", () => {
  it("não grava o vínculo quando o timeout vence a linha primeiro", async () => {
    const payload = { marcador: `fencing-${Date.now()}` };
    const chave = chaveDeTrabalho("EXPURGO_TRABALHOS", payload);
    chaves.add(chave);
    const criado = await comTransacao((tx) =>
      enfileirarTrabalho(tx, {
        tipo: "EXPURGO_TRABALHOS",
        payload,
        origem: "sistema",
      }),
    );
    await despacharTrabalhosPendentes(async () => undefined);
    const reservado = await reservarProximoTrabalho("worker-fencing");
    expect(reservado?.id).toBe(criado.id);
    expect(reservado?.reservaId).toBeTruthy();
    if (!reservado) throw new Error("Trabalho não reservado.");

    cliente = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await cliente.connect();
    await cliente.query("BEGIN");
    await cliente.query(
      `UPDATE trabalhos
       SET estado = 'CONFERENCIA',
           reserva_id = NULL,
           reservado_por = NULL,
           reservado_ate = NULL
       WHERE id = $1`,
      [criado.id],
    );

    const vinculo = comTransacao((tx) =>
      conferirReservaParaVinculo(tx, {
        id: reservado.id,
        reservaId: reservado.reservaId,
        reservadoAte: reservado.reservadoAte,
      }),
    );
    await new Promise((resolver) => setTimeout(resolver, 100));
    await cliente.query("COMMIT");

    await expect(vinculo).rejects.toMatchObject({ status: 409 });
    const estado = await banco().trabalho.findUnique({ where: { id: criado.id } });
    expect(estado?.estado).toBe("CONFERENCIA");
    expect(estado?.reservaId).toBeNull();
  });
});
