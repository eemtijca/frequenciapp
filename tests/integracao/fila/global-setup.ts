// Valida que o PostgreSQL e o Redis da rodada são exclusivos. Não cria nem limpa nada.
import pg from "pg";
import Redis from "ioredis";

function falhar(mensagem: string): never {
  throw new Error(`[fila-teste] ${mensagem}`);
}

export default async function globalSetup(): Promise<void> {
  if (process.env.FILA_AMBIENTE_SINTETICO !== "true")
    falhar("FILA_AMBIENTE_SINTETICO=true não está definido.");
  const runId = process.env.FILA_RUN_ID;
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  const prefixo = process.env.BULLMQ_PREFIX;
  if (!runId || !databaseUrl || !redisUrl || !prefixo)
    falhar("FILA_RUN_ID, DATABASE_URL, REDIS_URL e BULLMQ_PREFIX são obrigatórios.");

  const esperado = `fila_qa_${runId}`;
  const banco = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  if (banco !== esperado)
    falhar(`DATABASE_URL aponta para ${banco}, mas a rodada exige ${esperado}.`);

  const cliente = new pg.Client({ connectionString: databaseUrl });
  await cliente.connect();
  try {
    const atual = await cliente.query<{ banco: string }>("select current_database() as banco");
    if (atual.rows[0]?.banco !== esperado)
      falhar(`current_database() devolveu ${atual.rows[0]?.banco ?? "vazio"}.`);
    const marcador = await cliente.query<{ run_id: string }>(
      "select run_id from fila_ambiente_teste",
    );
    if (marcador.rowCount !== 1 || marcador.rows[0]?.run_id !== runId)
      falhar("O marcador PostgreSQL da rodada está ausente ou divergente.");
  } finally {
    await cliente.end();
  }

  const redis = new Redis(redisUrl);
  try {
    const marcador = await redis.get(`${prefixo}:ambiente`);
    if (marcador !== runId) falhar("O marcador Redis da rodada está ausente ou divergente.");
  } finally {
    redis.disconnect();
  }
}
