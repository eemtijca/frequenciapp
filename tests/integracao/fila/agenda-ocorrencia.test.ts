// Um job realmente entregue pelo Redis expõe a ocorrência do scheduler no job.id.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Worker } from "bullmq";
import { ocorrenciaDoJobId } from "@/domain/trabalho";
import {
  FILA_TRABALHOS,
  PREFIXO_FILA,
  conexaoWorker,
  fecharFilas,
  filaDeTrabalhos,
} from "@/infra/fila/bullmq";

const recebidos: { id?: string; timestamp?: number; prevMillis?: unknown }[] = [];
let worker: Worker | null = null;

async function esperar(condicao: () => boolean, tempoMs = 15_000): Promise<void> {
  const limite = Date.now() + tempoMs;
  while (Date.now() < limite) {
    if (condicao()) return;
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
  throw new Error("O scheduler não entregou o job no prazo.");
}

beforeAll(async () => {
  await filaDeTrabalhos().removeJobScheduler("teste-ocorrencia");
  worker = new Worker(
    FILA_TRABALHOS,
    async (job) => {
      if (job.name === "teste-ocorrencia") {
        recebidos.push({
          id: job.id,
          timestamp: job.timestamp,
          prevMillis: (job.opts as { prevMillis?: unknown }).prevMillis,
        });
      }
      return { ok: true };
    },
    { connection: conexaoWorker(), prefix: PREFIXO_FILA, concurrency: 1 },
  );
  await filaDeTrabalhos().upsertJobScheduler(
    "teste-ocorrencia",
    { every: 1_000 },
    {
      name: "teste-ocorrencia",
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
});

afterAll(async () => {
  await filaDeTrabalhos()
    .removeJobScheduler("teste-ocorrencia")
    .catch(() => undefined);
  await worker?.close().catch(() => undefined);
  await fecharFilas();
});

describe("ocorrência do scheduler no Redis", () => {
  it("entrega job com a ocorrência no id", async () => {
    await esperar(() => recebidos.length > 0);
    const job = recebidos[0];
    expect(job?.id).toMatch(/^repeat:teste-ocorrencia:\d+$/);
    const ocorrencia = ocorrenciaDoJobId(job?.id);
    expect(ocorrencia.getTime()).toBe(Number(job?.id?.split(":").at(-1)));
    expect(job?.timestamp).toBeGreaterThan(0);
  });
});
